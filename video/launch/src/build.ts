// Makes the film. See README.md.
//   node video/launch/src/build.ts                 music, picture, file
//   node video/launch/src/build.ts still 12 40.5   single pictures at these seconds, in .cache/stills
//   node video/launch/src/build.ts sound | picture | join
// The picture is made in 24 parts of 2.5 seconds; PARTS=8,9 makes only those again.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url)), cache = join(root, '.cache'), web = join(root, '../../web');
const FPS = 60, SECONDS = 60, WORKERS = Number(process.env.WORKERS ?? 3), SCALE = Number(process.env.SCALE ?? 1), SAMPLES = Number(process.env.SAMPLES ?? 12), EVERY = Number(process.env.EVERY ?? 1);
const output = join(root, process.env.OUT ?? 'quoridge-first-transfer.mp4');
const run = (command: string, args: string[]) => new Promise<void>((resolve, reject) => spawn(command, args, { stdio: ['ignore', 'inherit', 'inherit'] }).on('exit', (code) => (code ? reject(new Error(`${command} failed`)) : resolve())));

async function studio() {
  const { chromium } = createRequire(join(web, 'package.json'))('playwright-core');
  const browser = await chromium.launch({ channel: 'chrome', args: ['--use-angle=metal', '--force-color-profile=srgb', '--ignore-gpu-blocklist'] });
  const type: Record<string, string> = { html: 'text/html; charset=utf-8', js: 'text/javascript', css: 'text/css', json: 'application/json', woff2: 'font/woff2', svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg' };
  const page = async () => {
    const p = await (await browser.newContext({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: SCALE })).newPage();
    p.on('pageerror', (error: Error) => { console.error(error); process.exitCode = 1; });
    p.on('console', (m: any) => { if (m.type() === 'error' || m.type() === 'warning') console.log('page:', m.text().slice(0, 600)); });
    await p.route('http://localhost/**', (route: any) => {
      const { pathname } = new URL(route.request().url());
      const file = pathname.startsWith('/fonts/') || pathname === '/logo.svg' ? join(web, 'public', pathname) : pathname.startsWith('/three/') ? join(root, 'node_modules', pathname) : pathname.startsWith('/footage/') ? join(root, pathname) : join(root, 'src', pathname);
      return existsSync(file) ? route.fulfill({ body: readFileSync(file), contentType: type[pathname.split('.').at(-1)!] }) : route.fulfill({ status: 404, body: '' });
    });
    await p.goto(`http://localhost/film.html?scale=${SCALE}&samples=${SAMPLES}${process.env.QUERY ?? ''}`); await p.waitForFunction('window.seek', null, { timeout: 30_000 });
    const cdp = await p.context().newCDPSession(p); await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1920, height: 1080, deviceScaleFactor: SCALE, mobile: false });
    return { page: p, cdp };
  };
  return { browser, page };
}
async function stills(times: number[]) {
  mkdirSync(join(cache, 'stills'), { recursive: true });
  const { browser, page } = await studio(), queue = [...times];
  await Promise.all(Array.from({ length: Math.min(WORKERS, times.length) }, async () => {
    const { page: p } = await page();
    for (let t; (t = queue.shift()) !== undefined;) { await p.evaluate((s: number) => (window as any).seek(s), t); await p.screenshot({ path: join(cache, 'stills', `${t.toFixed(2).padStart(5, '0')}.png`) }); }
  }));
  await browser.close();
}
async function picture() {
  mkdirSync(cache, { recursive: true });
  const { browser, page } = await studio(), total = SECONDS * FPS / EVERY, parts = 24, size = Math.ceil(total / parts), queue = process.env.PARTS ? process.env.PARTS.split(',').map(Number) : Array.from({ length: parts }, (_, i) => i), begin = Date.now(); let done = 0;
  await Promise.all(Array.from({ length: WORKERS }, async () => {
    const { page: p, cdp } = await page();
    for (let part; (part = queue.shift()) !== undefined;) {
      const encoder = spawn('ffmpeg', ['-y', '-v', 'error', '-f', 'image2pipe', '-framerate', String(FPS / EVERY), '-c:v', 'png', '-i', '-', '-c:v', 'libx264rgb', '-preset', 'ultrafast', '-qp', '0', join(cache, `part-${part}.mkv`)], { stdio: ['pipe', 'ignore', 'inherit'] });
      const closed = new Promise<void>((resolve, reject) => encoder.on('exit', (code) => (code ? reject(new Error('encoder failed')) : resolve())));
      for (let i = part * size; i < Math.min(total, (part + 1) * size); i++) {
        await p.evaluate((s: number) => (window as any).seek(s), i * EVERY / FPS);
        const { data } = await cdp.send('Page.captureScreenshot', { format: 'png', optimizeForSpeed: true });
        if (!encoder.stdin.write(Buffer.from(data, 'base64'))) await new Promise((resolve) => encoder.stdin.once('drain', resolve));
        if (++done % 300 === 0) console.log(`${done} of ${total} pictures, ${(done / ((Date.now() - begin) / 1000)).toFixed(1)} per second`);
      }
      encoder.stdin.end(); await closed;
    }
  }));
  await browser.close(); writeFileSync(join(cache, 'parts.txt'), Array.from({ length: parts }, (_, i) => `file 'part-${i}.mkv'`).join('\n'));
}
async function joinUp() {
  const music = join(root, 'audio/music.wav'), sound = existsSync(music) ? ['-i', music, '-map', '0:v', '-map', '1:a', '-c:a', 'aac', '-b:a', '320k'] : [];
  await run('ffmpeg', ['-y', '-v', 'error', '-f', 'concat', '-safe', '0', '-i', join(cache, 'parts.txt'), ...sound, '-vf', 'scale=out_color_matrix=bt709:out_range=tv,format=yuv420p', '-c:v', 'libx264', '-preset', process.env.PRESET ?? 'slow', '-crf', process.env.CRF ?? '16', '-profile:v', 'high', '-aq-mode', '3', '-g', String(FPS * 2 / EVERY),
    '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv', '-movflags', '+faststart', '-map_metadata', '-1', '-metadata', 'title=Quoridge: your first transfer', output]);
  console.log(output, `${(statSync(output).size / 1e6).toFixed(1)} MB`);
}
const sound = () => run('uv', ['run', '--no-project', '--python', '3.11', '--with', 'numpy==2.3.5', '--with', 'scipy==1.16.3', join(root, 'src/music.py')]);

const [step, ...rest] = process.argv.slice(2);
if (step === 'still') await stills(rest.map(Number));
else { if (!step || step === 'sound') await sound(); if (!step || step === 'picture') await picture(); if (!step || step === 'picture' || step === 'join') await joinUp(); }
