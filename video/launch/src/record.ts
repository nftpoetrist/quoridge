// Records the live site while it goes through two real transfers again: node video/launch/src/record.ts [take ...]
// Takes: form (QMS, from the first page to the wallet), follow (the same transfer until its passport is checked),
// eth (SepoliaETH, the form), ethpass (its passport), strip (the line at the bottom of the window).
//
// The page is https://quoridge.xyz as it is served, or another copy of the site in SITE. What it reads from the chains comes from replay.ts: the real answers
// for that moment. Its "wallet" holds no key; when the site asks it to send, it answers with the hash of the transaction
// that was really sent then, after checking that the site asked for exactly that transaction. Nothing is sent.
//
// The page's clock only moves when the recorder moves it, one picture at a time, so every picture is there at 60 per second
// and three times the usual size. Card, bar and background are taken as separate layers with a transparent background.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { past } from './replay.ts';

const root = fileURLToPath(new URL('..', import.meta.url)), project = join(root, '../..');
const { chromium } = createRequire(join(project, 'web/package.json'))('playwright-core');
const SITE = process.env.SITE ?? 'https://quoridge.xyz';
const VIEW = { width: 1280, height: 800 }, SCALE = 3, FPS = 60;
// Not in the repository: which transfers, and whose.
interface Real { hash: string; from: string; block: number; processedBlock: number; sent: number; arrived: number; amount: string; chain: string }
const real: { qms: Real; eth: Real } = JSON.parse(readFileSync(join(project, '.local/launch/transfers.json'), 'utf8'));

/** Every clock the page can see, moved only by __tick. */
function heldClock(start: number) {
  const w = window as any, realNow = performance.now.bind(performance), RealDate = Date;
  let v = 0, next = 1, begun: number | undefined;
  const jobs = new Map<number, { at: number; every?: number; run: () => void }>();
  let frames = new Map<number, FrameRequestCallback>();
  // Inside one piece of work, with everything it awaits, real time passes, so that what the passport measures is measured.
  const after = new MessageChannel(); after.port1.onmessage = () => { begun = undefined; };
  performance.now = () => {
    if (begun === undefined) { begun = realNow(); after.port2.postMessage(0); }
    return v + realNow() - begun;
  };
  w.Date = class extends RealDate { constructor(...a: any[]) { if (a.length) super(...(a as [any])); else super(start + v); } static now() { return start + v; } };
  const add = (run: any, ms: number, args: unknown[], every?: number) => { jobs.set(next, { at: v + Math.max(0, Number(ms) || 0), every, run: () => run(...args) }); return next++; };
  w.setTimeout = (run: any, ms = 0, ...args: unknown[]) => add(run, ms, args);
  w.setInterval = (run: any, ms = 0, ...args: unknown[]) => add(run, ms, args, Math.max(1, ms));
  w.clearTimeout = w.clearInterval = (id: number) => { jobs.delete(id); };
  w.requestAnimationFrame = (run: FrameRequestCallback) => { frames.set(next, run); return next++; };
  w.cancelAnimationFrame = (id: number) => { frames.delete(id); };
  w.requestIdleCallback = (run: any) => add(() => run({ didTimeout: false, timeRemaining: () => 20 }), 1, []);
  w.cancelIdleCallback = (id: number) => { jobs.delete(id); };

  const seen = new WeakMap<Animation, number>();
  let changed = true;
  new MutationObserver(() => { changed = true; }).observe(document, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['class', 'style', 'hidden', 'disabled', 'data-direction', 'aria-expanded', 'aria-current', 'value'] });
  /** Moves the time and returns how many jobs ran. With 0 it only runs what is already due. */
  w.__tick = (ms: number) => {
    const until = v + ms; let ran = 0;
    for (;;) {
      let due: [number, { at: number; every?: number; run: () => void }] | undefined;
      for (const entry of jobs) if (entry[1].at <= until && (!due || entry[1].at < due[1].at)) due = entry;
      if (!due || ran > 500) break;
      v = Math.max(v, due[1].at); ran++;
      if (due[1].every) due[1].at = v + due[1].every; else jobs.delete(due[0]);
      due[1].run();
    }
    v = until;
    if (ms) { const now = frames; frames = new Map(); for (const run of now.values()) run(v); }
    if (ms) for (const a of document.getAnimations()) {
      const at = seen.get(a);
      if (at === undefined || at === Infinity) continue;
      const end = Number(a.effect!.getComputedTiming().endTime), to = at + ms;
      changed = true;
      if (to >= end) { seen.set(a, Infinity); a.finish(); } else { seen.set(a, to); a.currentTime = to; }
    }
    return ran;
  };
  /** Stops animations that have just begun at their first picture. Says whether anything looks different. */
  w.__hold = () => {
    for (const a of document.getAnimations()) if (seen.get(a) === undefined) { a.pause(); a.currentTime = 0; seen.set(a, 0); changed = true; }
    const was = changed; changed = false; return was;
  };
}

/** A browser wallet without a key. */
function wallet({ address, chain }: { address: string; chain: string }) {
  const listeners: Record<string, Set<(v: unknown) => void>> = {};
  let allowed = false;
  const later = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  (window as any).ethereum = {
    on(name: string, f: any) { (listeners[name] ??= new Set()).add(f); }, removeListener(name: string, f: any) { listeners[name]?.delete(f); },
    async request({ method, params }: any) {
      const connect = async () => { await later(500); allowed = true; return [address]; };
      if (method === 'eth_chainId') return chain;
      if (method === 'eth_accounts') return allowed ? [address] : [];
      if (method === 'eth_requestAccounts') return connect();
      if (method === 'wallet_requestPermissions') { await connect(); return [{ parentCapability: 'eth_accounts', caveats: [{ type: 'restrictReturnedAccounts', value: [address] }] }]; }
      if (method === 'eth_sendTransaction') { await later(1500); return (window as any).__send(params[0]); }
      throw Object.assign(new Error(`Unsupported: ${method}`), { code: 4200 });
    },
  };
}

// The wallet's address and balance are nobody's business, so both are blurred. The text cursor blinks by the real clock.
const STYLE = `
  .account, .balance { filter: blur(7px); } input { caret-color: transparent; }
  html[data-layer], html[data-layer] body, html[data-layer] .stage, html[data-layer=card] .status-none { background: transparent !important; }
  html[data-layer] .strip, html[data-layer] .background, html[data-layer] #about { visibility: hidden !important; }
  html[data-layer=card] .navbar, html[data-layer=nav] main, html[data-layer=modal] .navbar, html[data-layer=modal] main { visibility: hidden !important; }
  html[data-layer=card] [data-rk]:has([role=dialog]), html[data-layer=nav] [data-rk]:has([role=dialog]) { visibility: hidden !important; }
  html[data-layer=card] main .card { box-shadow: inset 0 1px 0 rgb(255 255 255 / 0.06) !important; }
  html[data-layer=nav] .navbar { box-shadow: inset 0 1px 0 rgb(255 255 255 / 0.06) !important; }
  html[data-layer=modal] [role=dialog] { background: transparent !important; backdrop-filter: none !important; }
  html[data-bare] .navbar, html[data-bare] main, html[data-bare] .strip { visibility: hidden !important; }
`;
type Layer = 'back' | 'card' | 'nav' | 'modal';
const CLIP: Record<Layer, { x: number; y: number; width: number; height: number }> = {
  back: { x: 0, y: 0, ...VIEW }, card: { x: 370, y: 80, width: 540, height: 660 }, nav: { x: 70, y: 10, width: 1140, height: 240 }, modal: { x: 240, y: 100, width: 800, height: 600 },
};

async function open(name: string, transfer: Real, from: number, url: string, stored?: object) {
  const folder = join(root, 'footage', name);
  rmSync(folder, { recursive: true, force: true });
  let elapsed = 0; // ms since `from`
  const time = () => from + elapsed / 1000;
  const chain = transfer.chain === 'sepolia' ? 'sepolia' : 'qms';
  const answer = await past(chain === 'qms' ? { qms: transfer.block, sepolia: transfer.processedBlock } : { sepolia: transfer.block, qms: transfer.processedBlock }, time);
  const browser = await chromium.launch({ channel: 'chrome', args: ['--use-angle=metal', '--force-color-profile=srgb'] });
  const context = await browser.newContext({ viewport: VIEW, deviceScaleFactor: SCALE, timezoneId: 'UTC', locale: 'en-GB' });
  const page = await context.newPage();
  page.setDefaultTimeout(20_000);
  const problems: string[] = [];
  page.on('pageerror', (e: Error) => problems.push(e.message));
  page.on('console', (m: any) => { if (m.type() === 'error') problems.push(m.text()); });
  let waiting = 0;
  await context.route((u: URL) => u.origin !== new URL(SITE).origin, async (route: any) => {
    const request = route.request(), host = new URL(request.url()).hostname;
    if (request.method() !== 'POST') return route.abort();
    waiting++;
    try {
      const body = JSON.parse(request.postData()!), on = host.includes('qms') ? 'qms' : 'sepolia';
      const one = async (r: any) => ({ jsonrpc: '2.0', id: r.id, ...await answer(on, r.method, r.params) });
      const reply = Array.isArray(body) ? await Promise.all(body.map(one)) : await one(body);
      await route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(reply) });
    } catch (error) { problems.push(String(error)); await route.abort().catch(() => {}); } finally { waiting--; }
  });
  await context.exposeFunction('__send', async (tx: any) => {
    const { result } = await answer(chain, 'eth_getBlockByNumber', [`0x${transfer.block.toString(16)}`, true]);
    const sent = result.transactions.find((t: any) => t.hash === transfer.hash);
    const same = { to: tx.to.toLowerCase() === sent.to.toLowerCase(), data: tx.data.toLowerCase() === sent.input.toLowerCase(), from: tx.from.toLowerCase() === sent.from.toLowerCase(), value: BigInt(tx.value) === BigInt(sent.value) };
    console.log(`${name}: the site asks for the transaction that was really sent:`, same, same.value ? '' : `value ${BigInt(tx.value)} now, ${BigInt(sent.value)} then`);
    assert.ok(same.to && same.data && same.from);
    return transfer.hash;
  });
  await page.addInitScript(heldClock, from * 1000);
  await page.addInitScript(wallet, { address: transfer.from, chain: chain === 'qms' ? '0x4c18' : '0xaa36a7' });
  if (stored) await page.addInitScript((list: string) => { if (!localStorage.getItem('quoridge.transfers')) localStorage.setItem('quoridge.transfers', list); }, JSON.stringify([stored]));
  await page.goto(url, { waitUntil: 'load' });
  await page.addStyleTag({ content: STYLE });
  const cdp = await context.newCDPSession(page);
  // Also in this session: it takes the pictures, and without this they come at the plain size.
  await cdp.send('Emulation.setDeviceMetricsOverride', { ...VIEW, deviceScaleFactor: SCALE, mobile: false });

  /** Lets everything that is not waiting for the clock finish: answers from the chains, React, jobs that are due. */
  async function settle() {
    for (let quiet = 0; quiet < 2;) {
      const ran = await page.evaluate(() => new Promise<number>((resolve) => { const c = new MessageChannel(); c.port1.onmessage = () => resolve((window as any).__tick(0)); c.port2.postMessage(0); }));
      if (waiting) await new Promise((resolve) => setTimeout(resolve, 4));
      quiet = ran || waiting ? 0 : quiet + 1;
    }
  }
  let layers: Layer[] = ['card'], at = { x: 1010, y: 640 }, speed = 1;
  const count: Record<string, number> = {}, last: Record<string, number> = {};
  const track: { layers: Record<string, number>; pointer: [number, number]; time: number }[] = [], marks: Record<string, number> = {}, clicks: number[] = [], boxes: Record<string, number[]> = {};
  const save: Promise<void>[] = [];
  async function shoot(layer: Layer) {
    await page.evaluate((l: string) => { const d = document.documentElement; if (l === 'back') { delete d.dataset.layer; d.dataset.bare = ''; } else { delete d.dataset.bare; d.dataset.layer = l; } (window as any).__hold(); }, layer);
    await cdp.send('Emulation.setDefaultBackgroundColorOverride', layer === 'back' ? {} : { color: { r: 0, g: 0, b: 0, a: 0 } });
    const { data } = await cdp.send('Page.captureScreenshot', { format: layer === 'back' ? 'jpeg' : 'png', ...(layer === 'back' ? { quality: 95 } : {}), clip: { ...CLIP[layer], scale: 1 }, optimizeForSpeed: true });
    if (count[layer] === undefined) mkdirSync(join(folder, layer), { recursive: true });
    const i = (count[layer] = (count[layer] ?? -1) + 1);
    writeFileSync(join(folder, layer, `${String(i).padStart(4, '0')}.${layer === 'back' ? 'jpg' : 'png'}`), Buffer.from(data, 'base64'));
    last[layer] = i;
  }
  /** One picture of the film, 1/60 s later. */
  async function frame() {
    await page.evaluate((ms: number) => (window as any).__tick(ms), 1000 / FPS * speed);
    elapsed += 1000 / FPS * speed;
    await settle();
    const changed = await page.evaluate(() => (window as any).__hold());
    for (const layer of layers) if (changed || layer === 'back' || last[layer] === undefined) await shoot(layer);
    // The whole page again, so that the pointer finds what is under it.
    await page.evaluate(() => { const d = document.documentElement; delete d.dataset.layer; delete d.dataset.bare; });
    track.push({ layers: Object.fromEntries(layers.map((l) => [l, last[l]!])), pointer: [Math.round(at.x * 100) / 100, Math.round(at.y * 100) / 100], time: Math.round(elapsed) / 1000 });
  }
  const tools = {
    page, settle, frame,
    show: (...l: Layer[]) => { layers = l; }, fast: (factor: number) => { speed = factor; }, clock: time,
    /** Time that is not in the film. */
    async skip(seconds: number) { for (let left = seconds * 1000; left > 0; left -= 50) { await page.evaluate(() => (window as any).__tick(50)); elapsed += 50; await settle(); await page.evaluate(() => (window as any).__hold()); } },
    async run(seconds: number) { for (let i = 0; i < Math.round(seconds * FPS); i++) await frame(); },
    async until(selector: string, limit = 40, text?: string | RegExp) { const l = page.locator(selector, text ? { hasText: text } : undefined).first(); for (let i = 0; i < limit * FPS; i++) { if (await l.count() && await l.isVisible()) return; await frame(); } throw new Error(`Never seen: ${selector}\n${await page.locator('main').innerText()}`); },
    async move(selector: string, seconds: number, dx = 0.5, dy = 0.5) {
      const b = await page.locator(selector).first().boundingBox(); if (!b) throw new Error(`Not on the page: ${selector}`);
      await tools.to({ x: b.x + b.width * dx, y: b.y + b.height * dy }, seconds);
    },
    async to(to: { x: number; y: number }, seconds: number) {
      const begin = at, n = Math.round(seconds * FPS);
      // A hand does not move in a straight line; the bend is small and goes with the distance.
      const bend = Math.hypot(to.x - begin.x, to.y - begin.y) * 0.06, long = Math.hypot(to.x - begin.x, to.y - begin.y) || 1;
      for (let i = 1; i <= n; i++) {
        const u = i / n, e = u * u * u * (u * (6 * u - 15) + 10), side = Math.sin(Math.PI * e) * bend;
        at = { x: begin.x + (to.x - begin.x) * e - (to.y - begin.y) / long * side, y: begin.y + (to.y - begin.y) * e + (to.x - begin.x) / long * side };
        await page.mouse.move(at.x, at.y); await frame();
      }
    },
    async click(hold = 5) { clicks.push(track.length); await page.mouse.down(); for (let i = 0; i < hold; i++) await frame(); await page.mouse.up(); await frame(); },
    mark: (label: string) => { marks[label] = track.length; },
    async box(label: string, selector: string) { const b = await page.locator(selector).first().boundingBox(); if (b) boxes[label] = [b.x, b.y, b.width, b.height].map((v) => Math.round(v * 10) / 10); },
    async close() {
      await Promise.all(save);
      writeFileSync(join(folder, 'take.json'), JSON.stringify({ site: SITE, fps: FPS, scale: SCALE, view: VIEW, clip: CLIP, marks, clicks, boxes, track }));
      await browser.close();
      console.log(`${name}: ${track.length} pictures (${(track.length / FPS).toFixed(1)} s)`, count, marks, problems.length ? `\n  PROBLEMS ${[...new Set(problems)].slice(0, 5).join('\n  ')}` : '');
    },
  };
  return tools;
}

const takes: Record<string, () => Promise<void>> = {
  async form() {
    const t = await open('form', real.qms, real.qms.sent - 33, SITE);
    t.show('back', 'nav', 'card');
    await t.until('form.card'); t.mark('open'); await t.run(2.9);
    t.show('nav', 'card'); await t.box('connect', '.connect'); await t.box('faucet', '.faucets'); await t.box('card', 'form.card');
    await t.move('.connect', 0.8); t.mark('connect'); await t.click();
    t.show('nav', 'card', 'modal'); await t.page.getByRole('dialog').waitFor(); await t.box('dialog', '[role=dialog] [role=document]');
    await t.run(0.35); await t.move('[role=dialog] button[data-testid^="rk-wallet-option"]', 0.6); t.mark('wallet'); await t.click();
    await t.until('.account'); t.mark('connected'); await t.run(0.4); t.show('nav', 'card'); await t.run(0.2);
    t.show('card');
    await t.move('.end.right .pick', 0.7, 0.6, 0.5); t.mark('list'); await t.click(); await t.run(0.3); await t.box('list', '#assets-qms');
    await t.move('#assets-qms li:nth-child(2) button', 0.5, 0.45); await t.run(0.25); t.mark('chosen'); await t.click(); await t.run(0.4);
    await t.move('.reverse', 0.6, 0.5, 0.55); t.mark('flip'); await t.click(); await t.run(0.7); await t.box('route', '.route');
    await t.move('#amount', 0.6, 0.1, 0.55); t.mark('amount'); await t.click(); await t.run(0.25);
    await t.page.keyboard.type('1'); t.mark('typed'); await t.until('.facts');
    t.mark('facts'); await t.box('facts', '.facts'); for (const i of [1, 2, 3]) await t.box(`fact${i}`, `.facts div:nth-child(${i})`); await t.box('note', '#note'); await t.box('cardFull', 'form.card'); await t.box('submit', '.submit');
    console.log((await t.page.locator('form.card').innerText()).replace(/\n+/g, ' | ').replace(/Balance [\d.]+/, 'Balance …'));
    await t.run(1.5); await t.move('.submit', 0.8, 0.52, 0.5); await t.run(0.2); t.mark('bridge'); await t.click();
    await t.until('.submit', 20, 'Confirm in your wallet'); t.mark('confirm');
    await t.until('.status', 20); t.mark('sent'); await t.run(1.2);
    console.log('clock at the end, seconds from the real block:', (t.clock() - real.qms.sent).toFixed(1));
    await t.close();
  },
  async follow() {
    const r = real.qms, stored = { id: r.hash, hash: r.hash, asset: 'QMS', from: 'qms', amount: '1000000000000000000', account: r.from, sentAt: (r.sent - 5) * 1000 };
    const t = await open('follow', r, r.sent - 5.5, SITE, stored);
    // The wallet is not connected here; the card does not show it. It opens from the list, as after a reload.
    await t.settle(); await t.page.locator('.transfers button').first().waitFor(); await t.page.locator('.transfers button').first().click(); await t.settle();
    await t.page.locator('.status').waitFor(); await t.box('card', '.card');
    t.mark('waiting'); t.fast(3);
    await t.until('.steps li.done', 40, 'Sent on QMS Testnet'); t.mark('inBlock');
    await t.until('.steps li.now', 40, 'Signing and delivering'); t.mark('final');
    t.fast(3); await t.until('.pp-badge', 60); t.mark('passport'); t.fast(1); await t.box('passport', '.passport');
    for (const i of [1, 2, 3, 4]) { await t.until(`.pp-checks li:nth-child(${i}).ok`, 20); t.mark(`check${i}`); await t.box(`row${i}`, `.pp-checks li:nth-child(${i})`); }
    await t.until('.pp-badge.good', 20); t.mark('verified'); await t.box('seal', '.pp-seal'); await t.box('when', '.pp-when'); await t.box('badge', '.pp-badge'); await t.run(2.5);
    console.log((await t.page.locator('.passport').innerText()).replace(/\n+/g, ' | '));
    await t.close();
  },
  async eth() {
    const t = await open('eth', real.eth, real.eth.sent - 24, SITE);
    await t.skip(3.5); await t.page.locator('.connect').click(); await t.skip(0.5); await t.page.locator('[role=dialog] button[data-testid^="rk-wallet-option"]').first().click(); await t.skip(1.5);
    await t.page.mouse.move(1010, 640); await t.skip(0.5);
    await t.box('card', 'form.card'); t.mark('open'); await t.run(0.3);
    await t.move('#amount', 0.5, 0.1, 0.55); await t.click(); await t.run(0.1);
    t.mark('typed'); for (const key of '0.1') { await t.page.keyboard.type(key); await t.run(0.13); }
    await t.until('.facts'); t.mark('facts'); await t.box('cardFull', 'form.card'); await t.run(0.4);
    console.log((await t.page.locator('form.card').innerText()).replace(/\n+/g, ' | ').replace(/Balance [\d.]+/, 'Balance …'));
    await t.move('.submit', 0.5); t.mark('bridge'); await t.click(); await t.until('.status', 20); t.mark('sent'); await t.run(0.8);
    await t.close();
  },
  async ethpass() {
    const r = real.eth, stored = { id: r.hash, hash: r.hash, asset: 'ETH', from: 'sepolia', amount: '100000000000000000', account: r.from, sentAt: (r.sent - 6) * 1000 };
    const t = await open('ethpass', r, r.sent + 4, SITE, stored);
    await t.settle(); await t.page.locator('.transfers button').first().click(); await t.settle(); await t.box('card', '.card');
    t.mark('blocks'); t.fast(60); await t.until('.steps li.now', 60, 'Signing and delivering'); t.mark('signing');
    t.fast(20); await t.until('.pp-badge', 60); t.mark('passport'); t.fast(1.6); await t.box('passport', '.passport');
    await t.until('.pp-badge.good', 20); t.mark('verified'); await t.run(1.5);
    console.log((await t.page.locator('.passport').innerText()).replace(/\n+/g, ' | '));
    await t.close();
  },
  /** The strip at the bottom of the window with the links of QMS Network: one picture, it does not move. */
  async strip() {
    const browser = await chromium.launch({ channel: 'chrome', args: ['--force-color-profile=srgb'] }), page = await browser.newPage({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: SCALE });
    await page.goto(SITE, { waitUntil: 'load' }); await page.evaluate(() => document.fonts.ready);
    await page.addStyleTag({ content: 'html, body { background: transparent !important; } body > :not(.strip) { visibility: hidden !important; }' });
    mkdirSync(join(root, 'footage/strip'), { recursive: true });
    await page.locator('.strip').screenshot({ path: join(root, 'footage/strip/strip.png'), omitBackground: true }); await browser.close();
  },
};
const wanted = process.argv.slice(2);
await Promise.all((wanted.length ? wanted : Object.keys(takes)).map((name) => takes[name]!()));
