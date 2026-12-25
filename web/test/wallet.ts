// Tests the built site in Chrome with a fake wallet and fake RPC answers. No real network, no keys.
// Run: npm run build && npm test   (add a folder to save screenshots)
import { spawn } from 'node:child_process';
import { request } from 'node:http';
import { decodeFunctionData, encodeFunctionResult, multicall3Abi, parseAbi, toHex, type Address, type Hex } from 'viem';
import { installWallet } from './fake-wallet.ts';
import { chromium, type BrowserContext, type Page } from 'playwright-core';

const port = 4190;
const url = `http://localhost:${port}/`;
const shots = process.argv[2];
const A = '0x1111111111111111111111111111111111111111';
const B = '0x2222222222222222222222222222222222222222';
const SEPOLIA = '0xaa36a7';
const QMS = '0x4c18';

interface Options {
  chain?: string; known?: string[]; kind?: 'eip6963' | 'legacy' | 'two' | 'none';
  /** Broken RPC hosts. */
  down?: RegExp;
  /** The network, which the test can change while it runs: how long the n-th answer takes, and whether any comes. */
  net?: { delay: (n: number) => number; off?: boolean };
  /** The test presses Bridge, so the wallet is asked to send (and refuses). */
  sends?: boolean;
}

const ETH = 1_234_567_890_000_000_000n; // 1.23456789
const QETH = 600_000_000_000_000n; // 0.0006
const LIMIT = 4_999_999_999_999_968_000n; // what the real contracts hold instead of 5
// Made-up contracts: a hook with a limit, and a security module with a limit and a pause switch.
const at = (n: number) => `0x${String(n).padStart(40, '0')}` as Address;
const abi = parseAbi([
  'function hook() view returns (address)', 'function hooks(bytes) view returns (address[])', 'function hookType() view returns (uint8)',
  'function interchainSecurityModule() view returns (address)', 'function modulesAndThreshold(bytes) view returns (address[], uint8)',
  'function calculateCurrentLevel() view returns (uint256)', 'function maxCapacity() view returns (uint256)', 'function paused() view returns (bool)',
  'function balanceOf(address) view returns (uint256)', 'function getEthBalance(address) view returns (uint256)',
  'function quoteTransferRemote(uint32, bytes32, uint256) view returns ((address token, uint256 amount)[])',
  'function transferRemote(uint32, bytes32, uint256) payable returns (bytes32)',
]);
function contract(to: string, data: Hex | undefined): Hex | undefined {
  if (!data || data === '0x') return '0x'; // coins paid to an ordinary account
  if (data.startsWith('0x82ad56cb')) { // wagmi bundles reads on Sepolia through Multicall3
    const { args } = decodeFunctionData({ abi: multicall3Abi, data });
    return encodeFunctionResult({ abi: multicall3Abi, functionName: 'aggregate3', result: (args![0] as unknown as { target: Address; callData: Hex }[]).map((c) => {
      const returnData = contract(c.target, c.callData);
      return { success: !!returnData, returnData: returnData ?? '0x' };
    }) });
  }
  const { functionName } = decodeFunctionData({ abi, data });
  const limit = to.endsWith('2') || to.endsWith('4');
  const result = {
    hook: at(1), hooks: [at(2), at(3)], hookType: limit ? 10 : 3, interchainSecurityModule: at(9), modulesAndThreshold: [[at(4), at(5), at(6)], 3],
    calculateCurrentLevel: limit ? LIMIT : undefined, maxCapacity: LIMIT, paused: to.endsWith('5') ? false : undefined, balanceOf: QETH, getEthBalance: ETH,
    quoteTransferRemote: [{ token: `0x${'0'.repeat(40)}`, amount: 400_000_000_000_000n }], // a delivery fee of 0.0004
    transferRemote: `0x${'ab'.repeat(32)}`,
  }[functionName];
  return result === undefined ? undefined : encodeFunctionResult({ abi, functionName, result } as any);
}
function answer(body: { method: string; id: number; params: any[] }, qms: boolean) {
  const answers: Record<string, () => unknown> = {
    eth_chainId: () => (qms ? QMS : SEPOLIA), eth_blockNumber: () => '0x10', eth_getBalance: () => toHex(ETH), eth_estimateGas: () => toHex(300_000),
    eth_gasPrice: () => toHex(1_000_000_000), eth_feeHistory: () => ({ oldestBlock: '0x7', baseFeePerGas: ['0x3b9aca00', '0x3b9aca00'], gasUsedRatio: [0.5], reward: [['0x3b9aca00']] }), eth_call: () => contract(body.params[0].to, body.params[0].data ?? body.params[0].input),
    eth_getCode: () => '0x',
    eth_getBlockByNumber: () => ({ number: '0x10', baseFeePerGas: toHex(1_000_000_000), transactions: [], timestamp: '0x1' }),
  };
  const result = answers[body.method]?.();
  if (result !== undefined) return { jsonrpc: '2.0', id: body.id, result };
  return { jsonrpc: '2.0', id: body.id, error: body.method === 'eth_call' ? { code: 3, message: 'execution reverted', data: '0x' } : { code: -32601, message: `not faked: ${body.method}` } };
}

let failed = 0;
const lines: string[] = [];
const browser = await chromium.launch({ channel: 'chrome' });
const server = spawn(process.execPath, [new URL('../serve.ts', import.meta.url).pathname.replaceAll('%20', ' ')], { env: { ...process.env, PORT: String(port) }, stdio: ['ignore', 'pipe', 'inherit'] });
await new Promise((resolve) => server.stdout.once('data', resolve));

async function test(name: string, options: Options, run: (page: Page, is: (what: string, ok: unknown) => void, context: BrowserContext) => Promise<void>) {
  if (process.env.ONLY && !new RegExp(process.env.ONLY).test(name)) return; // ONLY='balance|docs' npm test
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  const problems: string[] = [];
  const is = (what: string, ok: unknown) => { if (!ok) problems.push(what); };
  const hosts = new Set<string>();
  let answered = 0;
  page.on('request', (request) => { if (request.url().startsWith('http')) hosts.add(new URL(request.url()).hostname); });
  page.on('pageerror', (error) => problems.push(`page error: ${error.message}`));
  page.on('console', (message) => { if (message.type() === 'error' && !options.down && !options.net) problems.push(`console: ${message.text()}`); });
  await context.route((target) => target.hostname !== 'localhost', async (route) => {
    const host = new URL(route.request().url()).hostname;
    if (options.down?.test(host) || options.net?.off) return route.abort();
    if (options.net) await new Promise((done) => setTimeout(done, options.net!.delay(answered++)));
    const body = route.request().postDataJSON();
    const qms = host.includes('qms');
    await route.fulfill({ json: Array.isArray(body) ? body.map((b) => answer(b, qms)) : answer(body, qms), headers: { 'access-control-allow-origin': '*' } });
  });
  await page.addInitScript(installWallet, { chain: options.chain ?? SEPOLIA, known: options.known ?? ['0x1', SEPOLIA], kind: options.kind ?? 'eip6963', A });
  try {
    await page.goto(url);
    await run(page, is, context);
    const used = await calls(page);
    const asks = used.filter((call) => (options.sends ? /sign/i : /sign|send/i).test(call));
    is(`asked the wallet for ${asks}`, !asks.length);
    const foreign = [...hosts].filter((host) => !/^(localhost|rpc\.testnet\.qms\.finance|ethereum-sepolia-rpc\.publicnode\.com|sepolia\.drpc\.org|sepolia\.gateway\.tenderly\.co)$/.test(host));
    is(`talked to ${foreign}`, !foreign.length);
  } catch (error) {
    problems.push(String(error).split('\n').slice(0, 4).join(' '));
  }
  if (problems.length) failed++;
  lines.push(`${problems.length ? 'FAIL' : 'ok  '} ${name}${problems.map((p) => `\n       ${p}`).join('')}`);
  await context.close();
}

const submit = (page: Page) => page.locator('.submit');
const wait = (page: Page, text: string) => page.locator('.submit', { hasText: text }).waitFor();
const note = (page: Page, text: string) => page.locator('#note', { hasText: text }).waitFor();
const calls = (page: Page): Promise<string[]> => page.evaluate(() => (window as any).fake.state.calls.map((call: any) => call.method));
const balance = (page: Page, text: string) => page.locator('.amount-head span', { hasText: text }).waitFor();
const shot = async (page: Page, name: string) => { if (shots) { await page.waitForTimeout(400); await page.screenshot({ path: `${shots}/${name}.png` }); } };
async function connect(page: Page, wallet = 'Fake One') {
  await submit(page).click();
  await page.getByRole('dialog').getByText(wallet).first().click();
}

const outage: NonNullable<Options['net']> = { delay: () => 20 };
const cut: NonNullable<Options['net']> = { delay: () => 20 };
await Promise.all([
  test('no wallet: says so and opens no window', { kind: 'none' }, async (page, is) => {
    await page.locator('.connect').click();
    await note(page, 'No wallet found');
    is('an empty window opened', await page.getByRole('dialog').count() === 0);
    await shot(page, 'no-wallet');
  }),
  test('loading the page does not open the wallet', {}, async (page, is) => {
    await wait(page, 'Connect wallet');
    await page.waitForTimeout(500);
    is('the wallet was opened', !(await calls(page)).some((m) => /request/i.test(m)));
  }),
  test('connect, balance and amounts', {}, async (page, is) => {
    await page.locator('.connect').click();
    await page.getByRole('dialog').waitFor();
    await shot(page, 'choose');
    await page.getByRole('dialog').getByText('Fake One').first().click();
    await balance(page, 'Balance 1.23456');
    is('address is not shown', (await page.locator('.account').textContent()) === '0x1111…1111');
    await wait(page, 'Enter an amount');
    is('button is open without an amount', await submit(page).isDisabled());
    await page.fill('#amount', '1.2');
    await note(page, 'You receive 1.2 qETH');
    await page.locator('.submit:enabled', { hasText: 'Bridge' }).waitFor();
    await shot(page, 'connected');
    await page.fill('#amount', '1.24');
    await note(page, 'You do not have enough SepoliaETH');
    await page.fill('#amount', '5.000000000000000001');
    await note(page, 'You can send up to 4.99999 SepoliaETH per day');
    await page.fill('#amount', '');
    await page.locator('#amount').pressSequentially('1a,5e');
    is('letters were accepted', (await page.inputValue('#amount')) === '1.5');
    await page.fill('#amount', '.');
    await note(page, '1 SepoliaETH = 1 qETH');
  }),
  test('QMS can be chosen, and the Sepolia end, the unit, the balance and the note follow', {}, async (page, is) => {
    await connect(page);
    await balance(page, 'Balance 1.23456');
    const sepoliaEnd = () => page.locator('.end.sepolia .pick .name').innerText().then((t) => t.replace(/\s+/g, ' '));
    is('the page does not open with SepoliaETH', (await sepoliaEnd()) === 'SepoliaETH Sepolia');
    await page.locator('.end.qms .pick').click();
    const options = page.locator('#assets-qms button');
    is('wrong asset list', String(await options.allInnerTexts().then((all) => all.map((t) => t.replace(/\s+/g, ' ')))) === 'qETH Quoridge Sepolia ETH,QMS QMS Testnet');
    is('QMS is not open', await options.nth(1).isEnabled());
    await options.nth(1).click();
    is('the list stayed open', await page.locator('#assets-qms').isHidden());
    await note(page, '1 qQMS = 1 QMS');
    is(`the Sepolia end shows ${await sepoliaEnd()}`, (await sepoliaEnd()) === 'qQMS Sepolia');
    is('wrong icons', await page.locator('.end.sepolia .pick use').getAttribute('href') === '#qqms' && await page.locator('.end.qms .pick use').getAttribute('href') === '#qms');
    is('wrong unit', (await page.locator('#unit').innerText()) === 'qQMS');
    await balance(page, 'Balance 0.0006'); // the token's balanceOf
    await page.locator('.end.qms .pick').click();
    is('QMS is not marked as chosen', await options.nth(1).getAttribute('aria-current') === 'true' && await options.nth(0).getAttribute('aria-current') === null);
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Reverse direction' }).click();
    await note(page, '1 QMS = 1 qQMS');
    await balance(page, 'Balance 1.23456'); // the coin itself
    await page.fill('#amount', '1.2');
    await note(page, 'You receive 1.2 qQMS');
    await page.locator('.submit:enabled', { hasText: 'Bridge' }).waitFor();
    await page.fill('#amount', '1.24');
    await note(page, 'You do not have enough QMS');
    await page.fill('#amount', '5.000000000000000001');
    await note(page, 'You can send up to 4.99999 QMS per day'); // the fake RPC has one limit for everything
    await shot(page, 'qms');
    await page.locator('.end.qms .pick').click();
    await options.nth(0).click();
    await note(page, 'You can send up to 4.99999 qETH per day');
    is('the Sepolia end did not go back', (await sepoliaEnd()) === 'SepoliaETH Sepolia');
  }),
  test('the Sepolia end has the same list, and choosing there sets the QMS Testnet end too', {}, async (page, is) => {
    await connect(page);
    await balance(page, 'Balance 1.23456');
    const end = (side: string) => page.locator(`.end.${side} .pick .name`).innerText().then((t) => t.replace(/\s+/g, ' '));
    is(`wrong ends ${await end('sepolia')} | ${await end('qms')}`, (await end('sepolia')) === 'SepoliaETH Sepolia' && (await end('qms')) === 'qETH QMS Testnet');
    await page.locator('.end.sepolia .pick').click();
    const options = page.locator('#assets-sepolia button');
    is('wrong asset list', String(await options.allInnerTexts().then((all) => all.map((t) => t.replace(/\s+/g, ' ')))) === 'SepoliaETH Sepolia,qQMS Quoridge QMS');
    is('wrong icons in the list', String(await page.locator('#assets-sepolia use').evaluateAll((all) => all.map((u) => u.getAttribute('href')))) === '#eth,#qqms');
    is('SepoliaETH is not marked as chosen', await options.nth(0).getAttribute('aria-current') === 'true');
    // The entry under the pointer lights up, the chosen one too, and the chosen one keeps its ring either way.
    const look = (n: number) => options.nth(n).evaluate((e) => new Promise<string>((done) => setTimeout(() => done(`${getComputedStyle(e).backgroundColor}|${getComputedStyle(e).boxShadow}`), 200)));
    const [chosen, other] = [await look(0), await look(1)];
    await options.nth(1).hover();
    const hovered = await look(1);
    is(`the entry under the pointer does not change: ${other} -> ${hovered}`, hovered !== other && hovered.split('|')[0] !== chosen.split('|')[0]);
    await options.nth(0).hover();
    const chosenHovered = await look(0);
    is(`the chosen entry does not change under the pointer: ${chosen} -> ${chosenHovered}`, chosenHovered.split('|')[0] !== chosen.split('|')[0] && chosenHovered.split('|')[1] === chosen.split('|')[1]);
    is('the other entry stays lit after the pointer left', (await look(1)) === other);
    // Opening one list closes the other.
    await page.locator('.end.qms .pick').click();
    is('both lists are open', await page.locator('#assets-sepolia').isHidden() && await page.locator('#assets-qms').isVisible());
    await page.locator('.end.sepolia .pick').click();
    await options.nth(1).click();
    is('the list stayed open', await page.locator('#assets-sepolia').isHidden());
    await note(page, '1 qQMS = 1 QMS');
    is(`wrong ends ${await end('sepolia')} | ${await end('qms')}`, (await end('sepolia')) === 'qQMS Sepolia' && (await end('qms')) === 'QMS QMS Testnet');
    is('wrong icons', await page.locator('.end.sepolia .pick use').getAttribute('href') === '#qqms' && await page.locator('.end.qms .pick use').getAttribute('href') === '#qms');
    await page.locator('.end.qms .pick').click();
    is('the QMS Testnet list does not show QMS as chosen', await page.locator('#assets-qms button').nth(1).getAttribute('aria-current') === 'true');
    await page.keyboard.press('Escape');
    is('Escape did not close the list', await page.locator('#assets-qms').isHidden());
    await shot(page, 'sepolia-list');
    await page.setViewportSize({ width: 375, height: 800 });
    await page.locator('.end.sepolia .pick').click();
    is('too wide at 375', await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await shot(page, 'sepolia-list-375');
  }),
  test('the pointer stays an arrow over text, a hand over what can be clicked, and a text cursor only in the amount', {}, async (page, is) => {
    const cursor = (selector: string) => page.locator(selector).first().evaluate((e) => getComputedStyle(e).cursor);
    await page.locator('#note').waitFor();
    for (const selector of ['#note', '.amount-head label', '#about p', '.strip-name']) is(`${selector}: ${await cursor(selector)}`, (await cursor(selector)) === 'default');
    for (const selector of ['.end.sepolia .pick', '.connect', '.strip nav a']) is(`${selector}: ${await cursor(selector)}`, (await cursor(selector)) === 'pointer');
    is('the amount has no text cursor', (await cursor('#amount')) === 'text');
    await page.goto(`${url}docs.html`);
    for (const selector of ['.prose p', '.prose h2', '.prose td', '.prose code']) is(`docs ${selector}: ${await cursor(selector)}`, (await cursor(selector)) === 'default');
  }),
  test('declining to connect leaves the site disconnected', {}, async (page, is) => {
    await page.evaluate(() => { const f = (window as any).fake; f.reject = { eth_requestAccounts: 4001, wallet_requestPermissions: 4001 }; });
    await connect(page);
    await page.getByRole('dialog').getByRole('button', { name: /retry/i }).waitFor();
    is('connected anyway', await page.locator('.account').count() === 0);
    await page.evaluate(() => { (window as any).fake.reject = {}; });
    await page.getByRole('dialog').getByRole('button', { name: /retry/i }).click();
    await page.locator('.account').waitFor();
  }),
  test('a wallet on another network is asked to use Sepolia', { chain: '0x1' }, async (page) => {
    await connect(page);
    await wait(page, 'Enter an amount');
  }),
  test('QMS is added to a wallet that does not know it, only when Bridge is pressed', { sends: true }, async (page, is) => {
    await connect(page);
    await balance(page, '1.23456');
    await page.getByRole('button', { name: 'Reverse direction' }).click();
    await balance(page, 'Balance 0.0006');
    await wait(page, 'Enter an amount');
    await page.waitForTimeout(300);
    is('reversing alone asked the wallet to change networks', !(await calls(page)).some((m) => /switch|add/i.test(m)));
    await page.evaluate(() => { (window as any).fake.reject = { eth_sendTransaction: 4001 }; });
    await page.fill('#amount', '0.0001');
    await page.locator('.submit:enabled', { hasText: 'Bridge' }).click();
    await note(page, 'You declined the request');
    const used = await calls(page);
    is(`asked in this order: ${used}`, used.includes('wallet_addEthereumChain') && used.indexOf('wallet_addEthereumChain') < used.indexOf('eth_sendTransaction'));
    is('sent on another network', await page.evaluate(() => (window as any).fake.state.chain) === QMS);
    const added = await page.evaluate(() => (window as any).fake.state.calls.find((call: any) => call.method === 'wallet_addEthereumChain').params[0]);
    is(`wrong network details ${JSON.stringify(added)}`, added.chainId === QMS && added.nativeCurrency.symbol === 'QMS' && added.nativeCurrency.decimals === 18
      && added.rpcUrls[0] === 'https://rpc.testnet.qms.finance' && added.blockExplorerUrls[0] === 'https://testnet.qmsscan.io');
  }),
  test('declining the network change is explained and sends nothing', { known: [SEPOLIA, QMS], sends: true }, async (page, is) => {
    await connect(page);
    await page.locator('.account').waitFor();
    await page.getByRole('button', { name: 'Reverse direction' }).click();
    await balance(page, 'Balance 0.0006');
    await page.fill('#amount', '0.0001');
    await page.evaluate(() => { (window as any).fake.reject = { wallet_switchEthereumChain: 4001 }; });
    await page.locator('.submit:enabled', { hasText: 'Bridge' }).click();
    await note(page, 'You declined the request');
    await page.evaluate(() => { (window as any).fake.reject = { wallet_switchEthereumChain: -32002 }; });
    await page.locator('.submit:enabled', { hasText: 'Bridge' }).click();
    await note(page, 'already has an open request');
    is('sent after a declined switch', !(await calls(page)).includes('eth_sendTransaction'));
    await page.evaluate(() => { (window as any).fake.reject = { eth_sendTransaction: 4001 }; });
    await page.locator('.submit:enabled', { hasText: 'Bridge' }).click();
    await page.waitForFunction(() => (window as any).fake.state.calls.some((call: any) => call.method === 'eth_sendTransaction'));
    is('switched', await page.evaluate(() => (window as any).fake.state.chain) === QMS);
  }),
  test('changes made inside the wallet are followed', { known: ['0x1', SEPOLIA], sends: true }, async (page, is) => {
    await connect(page);
    await page.locator('.account').waitFor();
    await page.evaluate((b) => { const f = (window as any).fake; f.state.accounts = [b]; f.save(); f.emit('accountsChanged', [b]); }, B);
    await page.locator('.account', { hasText: '0x2222…2222' }).waitFor();
    await page.evaluate(() => { const f = (window as any).fake; f.state.chain = '0x1'; f.save(); f.emit('chainChanged', '0x1'); });
    await page.fill('#amount', '0.1');
    await page.evaluate(() => { (window as any).fake.reject = { wallet_switchEthereumChain: 4001 }; });
    await page.locator('.submit:enabled', { hasText: 'Bridge' }).click();
    await note(page, 'You declined the request');
    const asked = await page.evaluate(() => (window as any).fake.state.calls.filter((call: any) => call.method === 'wallet_switchEthereumChain').at(-1)?.params[0].chainId);
    is(`asked to switch to ${asked}`, asked === SEPOLIA);
    await page.evaluate(() => { const f = (window as any).fake; f.state.allowed = false; f.save(); f.emit('accountsChanged', []); }); // locked
    await wait(page, 'Connect wallet');
  }),
  test('reload keeps the connection silently, disconnect ends it', {}, async (page, is) => {
    await connect(page);
    await page.locator('.account').waitFor();
    await page.evaluate(() => { const f = (window as any).fake; f.state.calls = []; f.save(); });
    await page.reload();
    await page.locator('.account').waitFor();
    is('the wallet was opened on reload', !(await calls(page)).some((m) => /request/i.test(m)));
    await page.locator('.account').click();
    await page.getByRole('dialog').waitFor();
    await shot(page, 'account');
    await page.getByRole('dialog').getByRole('button', { name: /disconnect/i }).click();
    await wait(page, 'Connect wallet');
    await page.reload();
    await wait(page, 'Connect wallet');
    await page.waitForTimeout(500);
    is('connected again by itself', await page.locator('.account').count() === 0);
  }),
  test('an old wallet without EIP-6963 works', { kind: 'legacy' }, async (page) => {
    await connect(page, 'Browser Wallet');
    await page.locator('.account').waitFor();
  }),
  test('two wallets are both offered', { kind: 'two' }, async (page, is) => {
    await submit(page).click();
    await page.getByRole('dialog').getByText('Fake Two').first().waitFor();
    is('first wallet is missing', await page.getByRole('dialog').getByText('Fake One').count() > 0);
    is('extra Browser Wallet', await page.getByRole('dialog').getByText('Browser Wallet').count() === 0);
  }),
  test('one dead Sepolia RPC does not hide the balance', { down: /publicnode/ }, async (page) => {
    await connect(page);
    await balance(page, '1.23456');
  }),
  test('the balance line stands still: Max keeps its place and a known balance never blinks', { net: { delay: (n) => [60, 700, 250, 1100, 120, 450][n % 6]! } }, async (page, is) => {
    // Writes down every state of the line that was on the screen, once per frame.
    const watch = () => page.evaluate(() => {
      const w = window as any;
      w.seen = [];
      const look = () => {
        const line = document.querySelector('.balance'), max = line?.querySelector('button');
        if (line) {
          const state = `${line.firstChild!.textContent === 'Balance ' ? line.textContent!.replace('Max', '') : line.firstChild!.textContent} | Max ${max ? `at ${Math.round(max.getBoundingClientRect().left)}${max.disabled ? ' waiting' : ''}` : 'missing'}`;
          if (w.seen.at(-1) !== state) w.seen.push(state);
        }
        w.frame = requestAnimationFrame(look);
      };
      cancelAnimationFrame(w.frame);
      look();
    });
    const seen = (): Promise<string[]> => page.evaluate(() => (window as any).seen);
    const max = page.locator('.balance button:enabled');
    /** The tab was in the background for a while, and is opened again. */
    const comeBack = (seconds: number) => page.evaluate((ms) => { const now = Date.now; Date.now = () => now() + ms; document.dispatchEvent(new Event('visibilitychange', { bubbles: true })); }, seconds * 1000);
    await connect(page);
    await page.locator('.balance').waitFor();
    await watch();
    await max.waitFor();
    await page.waitForTimeout(500);
    const first = await seen();
    is(`Max was not there from the start or moved: ${first.join(', ')}`, new Set(first.map((s) => s.match(/Max (at \d+|missing)/)![1])).size === 1 && !first[0]!.includes('missing'));
    is(`it took more than two steps: ${first.join(', ')}`, first.length <= 3);
    await watch();
    await comeBack(3600);
    await page.waitForTimeout(4000);
    is(`it changed when the tab came back: ${(await seen()).join(', ')}`, (await seen()).length === 1);
  }),
  test('a short outage does not hide the balance, a long one does', { net: outage }, async (page, is) => {
    const wentBy = (seconds: number) => page.evaluate((ms) => { const now = Date.now; Date.now = () => now() + ms; document.dispatchEvent(new Event('visibilitychange', { bubbles: true })); }, seconds * 1000);
    await connect(page);
    await balance(page, 'Balance 1.23456');
    await page.locator('.balance button:enabled').waitFor();
    outage.off = true;
    await wentBy(20);
    await page.waitForTimeout(12_000); // all retries have failed
    is(`the balance went away: ${await page.locator('.balance').textContent()}`, (await page.locator('.balance').textContent()) === 'Balance 1.23456Max');
    await wentBy(120);
    await page.locator('.balance', { hasText: 'Balance unavailable' }).waitFor({ timeout: 25_000 });
    is('Max can be pressed without a balance', !await page.locator('.balance button:enabled').count());
    outage.off = false;
    await wentBy(20);
    await balance(page, 'Balance 1.23456');
  }),
  test('without a connection the last balance does not stay for good', { net: cut }, async (page, is) => {
    await connect(page);
    await balance(page, 'Balance 1.23456');
    cut.off = true;
    await page.context().setOffline(true);
    await page.evaluate(() => { const now = Date.now; Date.now = () => now() + 120_000; document.dispatchEvent(new Event('visibilitychange', { bubbles: true })); });
    await page.locator('.balance', { hasText: 'Balance unavailable' }).waitFor({ timeout: 25_000 });
    is('Max can be pressed without a balance', !await page.locator('.balance button:enabled').count());
    cut.off = false;
    await page.context().setOffline(false);
    await balance(page, 'Balance 1.23456');
  }),
  test('a balance that cannot be read is not shown as zero', { down: /./ }, async (page) => {
    page.setDefaultTimeout(45_000);
    await connect(page);
    await balance(page, 'Balance unavailable');
  }),
  test('the faucet button offers both networks', {}, async (page, is) => {
    const button = page.getByRole('button', { name: 'Faucet', exact: true });
    const links = page.locator('#faucets a');
    is('the list is open from the start', !(await links.first().isVisible()));
    await button.click();
    is('wrong faucets', String(await links.evaluateAll((all) => all.map((a) => (a as HTMLAnchorElement).href))) === 'https://sepolia-faucet.pk910.de/,https://faucet.testnet.qms.finance/');
    await links.last().click({ trial: true }); // nothing covers it
    await shot(page, 'faucets');
    await page.keyboard.press('Escape');
    is('Escape does not close it', !(await links.first().isVisible()));
    await button.click();
    await page.locator('#note').click();
    is('a click elsewhere does not close it', !(await links.first().isVisible()));
  }),
  test('the strip with the QMS links stays in view', {}, async (page, is) => {
    const strip = page.locator('.strip');
    const links = await strip.locator('a').evaluateAll((all) => all.map((a) => (a as HTMLAnchorElement).href));
    is(`wrong links ${links}`, String(links) === 'https://qms.finance/,https://docs.qms.finance/,https://x.com/QMSnetwork,https://discord.com/invite/qmsnetwork');
    is('it is not named QMS Network', (await strip.locator('.strip-name').textContent()) === 'QMS Network');
    is('QMS Testnet is not on the left, or the QMS links not on the right', await strip.locator('nav').evaluate((nav) => {
      const [first, last, box] = [nav.firstElementChild!, nav.lastElementChild!, nav.getBoundingClientRect()];
      return first.textContent === 'QMS Testnet' && first.getBoundingClientRect().left === box.left && last.getBoundingClientRect().right === box.right;
    }));
    for (const y of [0, 900, 1e6]) {
      await page.evaluate((top) => scrollTo({ top, behavior: 'instant' }), y);
      is(`it moved at ${y}`, (await strip.boundingBox())!.y === 800 - 44);
      await strip.locator('a').first().click({ trial: true }); // nothing covers it
    }
    is('it covers the end of the page', await page.locator('.limits').evaluate((e) => e.getBoundingClientRect().bottom) < 756);
    await page.evaluate(() => scrollTo({ top: 0, behavior: 'instant' }));
    await page.locator('.connect').click();
    await page.getByRole('dialog').waitFor();
    is('it lies over the wallet window', await page.evaluate(() => !document.elementFromPoint(640, 780)?.closest('.strip')));
  }),
  test('About is below the bridge, and its button scrolls there', {}, async (page, is, context) => {
    await connect(page);
    await balance(page, '1.23456');
    await page.fill('#amount', '1.2');
    const title = page.getByRole('heading', { name: 'Two kinds of signatures' });
    const start = await page.evaluate(() => ({ scrolled: scrollY, top: document.getElementById('about')!.getBoundingClientRect().top }));
    is(`it does not start below the first screen: ${JSON.stringify(start)}`, start.top + start.scrolled >= 800);
    await shot(page, 'bridge');
    await page.getByRole('link', { name: 'About' }).click();
    await page.waitForFunction(() => Math.abs(document.getElementById('about')!.getBoundingClientRect().top) < 2);
    is('the title is not visible', await title.isVisible());
    is('it left the page', new URL(page.url()).pathname === '/');
    await shot(page, 'about');
    is('the amount was lost', await page.inputValue('#amount') === '1.2');
    is('the wallet was lost', (await page.locator('.account').textContent()) === '0x1111…1111');
    const direct = await context.newPage();
    await direct.goto(`${url}#about`);
    await direct.waitForFunction(() => Math.abs(document.getElementById('about')!.getBoundingClientRect().top) < 2);
  }),
  test('the pictures of About move only on the screen, stop with their button, and stand still with reduced motion', {}, async (page, is) => {
    const ids = ['path', 'checks', 'cost', 'limits'];
    const card = (id: string) => page.locator(`section:has(#about-${id}) .film`);
    const picture = (id: string) => card(id).locator('canvas').evaluate((canvas: HTMLCanvasElement) => canvas.toDataURL());
    const moves = async (id: string) => { const before = await picture(id); await page.waitForTimeout(500); return before !== await picture(id); };
    // The scenes have quiet moments of up to three seconds.
    const goes = async (id: string) => { for (let i = 0; i < 8; i++) if (await moves(id)) return true; return false; };
    const show = async (id: string) => { await card(id).evaluate((e) => e.scrollIntoView({ block: 'center', behavior: 'instant' })); await page.waitForTimeout(300); };
    for (const id of ids) {
      await show(id);
      is(`${id} does not move`, await goes(id));
      is(`${id} is described nowhere`, ((await card(id).locator('canvas').getAttribute('aria-label')) ?? '').length > 80);
      const others = ids.filter((other) => other !== id);
      is(`more than ${id} moves`, !(await Promise.all(others.map(moves))).some(Boolean));
      await card(id).getByRole('button', { name: 'Pause' }).click();
      is(`${id} cannot be stopped`, !await moves(id));
      await card(id).getByRole('button', { name: 'Play' }).click();
      is(`${id} does not go on`, await goes(id));
    }
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.reload();
    for (const id of ids) {
      await show(id);
      is(`${id} moves with reduced motion`, !await moves(id));
      is(`${id} is empty with reduced motion`, await card(id).locator('canvas').evaluate((canvas: HTMLCanvasElement) => canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data.some((value) => value > 0)));
      await shot(page, `about-${id}`);
      await card(id).getByRole('button', { name: 'Play' }).click();
      is(`${id} cannot be started with reduced motion`, await goes(id));
    }
  }),
  test('the ripple of the opening runs once, ends, and stays away after the docs or with reduced motion', {}, async (page, is) => {
    const lit = () => page.evaluate(() => {
      const canvas = document.getElementById('tiles') as HTMLCanvasElement;
      return canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data.some((value) => value > 0);
    });
    await page.reload();
    await page.waitForTimeout(700);
    is('there is no ripple', await lit());
    await page.waitForTimeout(4000);
    is('the ripple does not end', !(await lit()));
    await page.getByRole('link', { name: 'Docs', exact: true }).click();
    await page.getByRole('link', { name: 'Open bridge' }).click();
    await page.locator('.card').waitFor();
    await page.waitForTimeout(700);
    is('it plays again after the docs', !(await lit()));
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.reload();
    await page.waitForTimeout(700);
    is('it ignores reduced motion', !(await lit()));
  }),
  test('moving between the bridge and the docs is animated and never shows an empty page', {}, async (page, is) => {
    await page.addInitScript(() => addEventListener('pagereveal', (event) => {
      (window as any).first = { animated: !!(event as any).viewTransition, ready: !!document.querySelector('.card, .prose'), navbar: !!document.querySelector('.navbar') };
    }));
    for (const [link, target] of [['Docs', '.prose'], ['Open bridge', '.card'], ['Docs', '.prose'], ['Open bridge', '.card']] as const) {
      await page.getByRole('link', { name: link, exact: true }).click();
      await page.locator(target).waitFor();
      const first = await (await page.waitForFunction(() => (window as any).first)).jsonValue(); // set with the first frame
      is(`first frame after ${link}: ${JSON.stringify(first)}`, first?.animated && first.ready && first.navbar);
      await page.waitForTimeout(500);
    }
  }),
  test('the docs open from the navbar, and every entry leads to its section', {}, async (page, is, context) => {
    await page.getByRole('link', { name: 'Docs', exact: true }).click();
    await page.getByRole('heading', { name: 'Quoridge Docs' }).waitFor();
    const entries = page.locator('.contents a');
    const sections = await page.locator('.prose section').evaluateAll((all) => all.map((s) => `#${s.id}`));
    is('contents and sections differ', String(await entries.evaluateAll((all) => all.map((a) => (a as HTMLAnchorElement).hash))) === String(sections));
    for (const id of ['#trust', '#measurements', '#overview']) {
      await page.locator(`.contents a[href="${id}"]`).click();
      await page.locator(`.contents a[href="${id}"][aria-current]`).waitFor();
      is(`${id} is not in view`, await page.locator(`${id} :is(h1, h2)`).evaluate((h) => { const { top, bottom } = h.getBoundingClientRect(); return top < innerHeight && bottom > 0; }));
    }
    is('a placeholder was not filled in', !/<!-- (part|contracts)/.test(await page.content()));
    const addresses = await page.locator('.addresses a').evaluateAll((all) => all.map((a) => (a as HTMLAnchorElement).href));
    // Four per network (a router of each coin, the Mailbox, the PQ module), five once the delivery fee is live
    const half = addresses.length / 2;
    is(`wrong address links ${addresses}`, [8, 10].includes(addresses.length) && new Set(addresses).size === addresses.length
      && addresses.every((href, i) => href.startsWith(i < half ? 'https://sepolia.etherscan.io/address/0x' : 'https://testnet.qmsscan.io/address/0x')));
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.locator('.copy').first().click();
    await page.locator('.copy.copied').waitFor();
    is('wrong address copied', addresses[0]!.endsWith(await page.evaluate(() => navigator.clipboard.readText())));
    await shot(page, 'docs');
    for (const width of [320, 375, 768, 1023]) {
      await page.setViewportSize({ width, height: 800 });
      is(`too wide at ${width}`, await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    }
    is('/docs does not work', (await page.request.get(`${url}docs`)).status() === 200);
    await page.getByRole('link', { name: 'Open bridge' }).click();
    await wait(page, 'Connect wallet');
  }),
  test('other pages cannot frame the site, and paths stay inside dist', {}, async (page, is) => {
    const response = await page.request.get(url);
    is('no frame protection', response.headers()['content-security-policy']?.includes("frame-ancestors 'none'"));
    for (const path of ['..%2fserve.ts', '%2e%2e/package.json', 'package.json', 'assets']) {
      is(`${path} is served`, (await page.request.get(url + path)).status() === 404);
    }
    // Sent as they are: a browser or fetch would clean these up first.
    const raw = (path: string) => new Promise<unknown>((resolve) => {
      request({ port, host: '127.0.0.1', path }, (reply) => { reply.resume(); resolve(reply.statusCode); }).on('error', (e) => resolve(e.message)).end();
    });
    for (const path of ['//', '//[', '/../serve.ts', '/../../.gitignore', '/%', '/%00.js', 'http://']) {
      const status = await raw(path);
      is(`${path} answered ${status}`, status === 404);
    }
    is('the server stopped', await raw('/') === 200);
    await wait(page, 'Connect wallet');
  }),
]);

console.log(lines.join('\n'));
console.log(`${lines.length - failed}/${lines.length} passed`);
server.kill();
await browser.close();
process.exit(failed ? 1 : 0);
