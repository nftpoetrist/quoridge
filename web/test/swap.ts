// Swaps through the built site on local copies (forks) of QMS Testnet, against Qwap's real contracts and pools. Nothing
// reaches the real network. There are six, so that tests that change the prices, the time or the contracts, and tests
// that hold back the blocks, can run beside the others. Sepolia is not needed for a swap: the page only asks it for the time of its newest block, to
// see whether QMS Testnet has stopped. A stand-in answers that here, so that the test can stop the network.
// Run: npm run build && node test/swap.ts [folder for screenshots]
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { homedir } from 'node:os';
import { chromium, type Page } from 'playwright-core';
import { createPublicClient, decodeFunctionData, encodeFunctionData, erc20Abi, formatUnits, getAddress, http, maxUint256, pad, parseAbi, parseEther, parseUnits, toHex, type Address, type Hash } from 'viem';
import { generatePrivateKey, privateKeyToAddress } from 'viem/accounts';
import { chains } from '../../attester/src/testnet.ts';
import { ROUTER, routerAbi, tokenIds, tokens, type TokenId } from '../src/qwap.ts';
import { installWallet } from './fake-wallet.ts';
import { alike, colors, crowded, gone, jumps, moving, patient, places, steps, stillness, watchTurn } from './page.ts';

const shots = process.argv[2];
const PORT = 4192;
const QMS = '0x4c18', SEPOLIA = '0xaa36a7';
const url = `http://localhost:${PORT}/`;
const abi = parseAbi(['function owner() view returns (address)', 'function mint(address, uint256)']);
const raw = (id: TokenId, value: string) => parseUnits(value, tokens[id].decimals);
const children: ChildProcess[] = [];

async function createFork(port: number) {
  children.push(spawn(`${homedir()}/.foundry/bin/anvil`, ['--fork-url', chains.qmstestnet.rpcUrls[0]!, '--port', String(port), '--hardfork', 'osaka', '--block-time', '1',
    '--slots-in-an-epoch', '1', '--auto-impersonate', '--silent'], { stdio: 'inherit' }));
  const url = `http://127.0.0.1:${port}`;
  const client = createPublicClient({ transport: http(url, { retryCount: 60, retryDelay: 300, timeout: 60_000 }), pollingInterval: 200 });
  const rpc = (method: string, ...params: unknown[]): Promise<any> => client.request({ method, params } as any);
  const owner = await client.readContract({ address: tokens.USDC.address, abi, functionName: 'owner' });
  await rpc('anvil_setBalance', owner, toHex(parseEther('1')));
  const send = async (tx: Record<string, unknown>) => {
    const hash = await rpc('eth_sendTransaction', tx) as Hash;
    assert.equal((await client.waitForTransactionReceipt({ hash })).status, 'success', 'test setup: a transaction failed');
  };
  /** Somebody with this much of each token, out of nothing: the tokens' owner mints it. */
  async function person(funds: Partial<Record<TokenId, string>>) {
    const address = privateKeyToAddress(generatePrivateKey());
    await rpc('anvil_setBalance', address, toHex(parseEther(funds.QMS ?? '0')));
    await Promise.all(tokenIds.map((id) => (id === 'QMS' || !funds[id] ? undefined
      : send({ from: owner, to: tokens[id].address, data: encodeFunctionData({ abi, functionName: 'mint', args: [address, raw(id, funds[id])] }) }))));
    return address;
  }
  return {
    url, client, rpc, send, person,
    held: (id: TokenId, account: Address, blockNumber?: bigint) => (id === 'QMS' ? client.getBalance({ address: account, blockNumber })
      : client.readContract({ address: tokens[id].address, abi: erc20Abi, functionName: 'balanceOf', args: [account], blockNumber })),
    allowed: (id: TokenId, account: Address) => client.readContract({ address: tokens[id].address, abi: erc20Abi, functionName: 'allowance', args: [account, ROUTER] }),
    /** Somebody else sells a lot of QMS, so that QMS gets cheaper and what was quoted for it is not there any more. */
    moveThePrice: async () => {
      const whale = await person({ QMS: '100000' });
      await send({ from: whale, to: ROUTER, value: toHex(parseEther('30000')), gas: toHex(400_000), data: encodeFunctionData({ abi: routerAbi, functionName: 'swapExactETHForTokens', args: [0n, [tokens.QMS.address, tokens.USDC.address], whale, maxUint256] }) });
    },
    /** Transactions wait while no blocks are made. */
    mine: (on: boolean) => rpc('evm_setIntervalMining', on ? 1 : 0),
  };
}
type Fork = Awaited<ReturnType<typeof createFork>>;

/** `answer`: looks at each question to QMS Testnet first. It may answer it, wait, refuse it with 'fail', or leave it to the fork. */
interface Net { ahead: number; down: boolean; sepoliaDown?: boolean; answer?: (method: string, body: any) => unknown }
/** `ahead`: how far Sepolia is ahead of QMS Testnet in the eyes of the page, in seconds. */
interface Visit { page: Page; account: Address; sent: Hash[]; net: Net; before: (run: ((tx: any) => any) | undefined) => void }
let failed = 0, count = 0;
const lines: string[] = [];
async function test(fork: Fork, name: string, funds: Parameters<Fork['person']>[0], run: (visit: Visit) => Promise<void>, { chain = QMS, connect = true, faults = false, stored }: { chain?: string; connect?: boolean; faults?: boolean; stored?: (account: Address) => unknown[] } = {}) {
  if (process.env.ONLY && !new RegExp(process.env.ONLY).test(name)) return; // ONLY='price|limit' node test/swap.ts
  count++;
  const { client, rpc } = fork, started = Date.now();
  const account = await fork.person(funds);
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  patient(page);
  page.setDefaultTimeout(30_000);
  const problems: string[] = [];
  page.on('pageerror', (e) => problems.push(`page error: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error' && !faults) problems.push(`console: ${m.text()}`); });
  const net: Net = { ahead: 0, down: false };
  const sepolia = async (body: { id: number; method: string }) => {
    const result = body.method === 'eth_chainId' ? SEPOLIA : body.method === 'eth_blockNumber' ? '0x10'
      : body.method === 'eth_getBlockByNumber' ? { number: '0x10', transactions: [], timestamp: toHex(Number((await client.getBlock()).timestamp) + net.ahead) } : undefined;
    return { jsonrpc: '2.0', id: body.id, ...(result === undefined ? { error: { code: 3, message: 'execution reverted' } } : { result }) };
  };
  await context.route((target) => target.hostname !== 'localhost', async (route) => {
    const qms = new URL(route.request().url()).hostname.includes('qms'), body = route.request().postDataJSON();
    if (qms ? net.down : net.sepoliaDown) return route.abort();
    const headers = { 'access-control-allow-origin': '*', 'content-type': 'application/json' };
    const answer = qms && await net.answer?.(body.method, body);
    if (answer === 'fail') return route.abort();
    if (answer) return route.fulfill({ body: JSON.stringify({ jsonrpc: '2.0', id: body.id, result: answer }), headers });
    const reply = qms ? await fetch(fork.url, { method: 'POST', headers, body: JSON.stringify(body) }).then((r) => r.text(), () => '')
      : JSON.stringify(Array.isArray(body) ? await Promise.all(body.map(sepolia)) : await sepolia(body));
    await route.fulfill({ status: reply ? 200 : 502, body: reply, headers }).catch(() => {});
  });
  const sent: Hash[] = [];
  let before: ((tx: any) => any) | undefined;
  await context.exposeFunction('fakeSend', async (tx: any, on: string) => {
    assert.equal(on, QMS, 'sent on another network');
    const hash = await rpc('eth_sendTransaction', (await before?.(tx)) ?? tx) as Hash;
    sent.push(hash);
    return hash;
  });
  await page.addInitScript(installWallet, { chain, known: [SEPOLIA, QMS], kind: 'eip6963', A: account });
  // Only once, so that a reload finds what the page itself has stored.
  if (stored) await page.addInitScript((list) => { if (!localStorage.getItem('quoridge.swaps')) localStorage.setItem('quoridge.swaps', list); }, JSON.stringify(stored(account)));
  try {
    await page.goto(`${url}#swap`);
    if (connect) {
      await page.locator('.submit').click();
      await page.getByRole('dialog').getByText('Fake One').first().click();
      await page.locator('.account').waitFor();
    }
    await run({ page, account, sent, net, before: (run) => { before = run; } });
    assert.deepEqual(problems, []);
    lines.push(`ok    ${name} (${Math.round((Date.now() - started) / 1000)} s)`);
  } catch (error) {
    failed++;
    lines.push(`FAIL  ${name}\n      ${String((error as Error).stack ?? error).split('\n').slice(0, 9).join('\n      ')}\n      on screen: ${text(await page.locator('main').innerText().catch(() => ''))}`);
    if (shots) await page.screenshot({ path: `${shots}/fail-${name.replace(/\W+/g, '-').slice(0, 40)}.png` });
  }
  await context.close();
}

const text = (value: string) => value.replace(/\s+/g, ' ').trim();
const see = (page: Page, what: string | RegExp) => page.locator('main').getByText(what).first().waitFor();
const press = async (page: Page, label: string) => { await page.locator('.submit:enabled', { hasText: new RegExp(`^${label}$`) }).click(); };
const button = (page: Page, label: string) => page.locator('.submit', { hasText: new RegExp(`^${label}$`) }).waitFor();
const note = (page: Page, what: string | RegExp) => page.locator('#note', { hasText: what }).waitFor();
const amount = (page: Page, value: string) => page.fill('#amount', value);
const balance = (page: Page, side: 'left' | 'right', value: string) => page.locator(`.end.${side} .balance`).filter({ hasText: new RegExp(`^Balance ${value.replace('.', '\\.')}(Max)?$`) }).waitFor();
const saved = (page: Page): Promise<any[]> => page.evaluate(() => JSON.parse(localStorage.getItem('quoridge.swaps')!));
/** A swap an hour ago, as the page stores it. */
const old = (account: Address, n: number, more = {}) => ({ id: pad(toHex(n)), hash: pad(toHex(n)), sell: 'QMS', buy: 'USDC', amount: String(parseEther('1')), account, sentAt: Date.now() - 3_600_000, deadline: Math.floor(Date.now() / 1000) - 3000, ...more });
const STRANGER = '0x00000000000000000000000000000000000000b2';
const calls = (page: Page): Promise<string[]> => page.evaluate(() => (window as any).fake.state.calls.map((call: any) => call.method));
const reject = (page: Page, methods: Record<string, number>) => page.evaluate((m) => { (window as any).fake.reject = m; }, methods);
const shot = async (page: Page, name: string) => { if (shots) { await page.waitForTimeout(300); await page.screenshot({ path: `${shots}/${name}.png` }); } };
async function choose(page: Page, end: 'pay' | 'receive', id: TokenId) {
  await page.locator(`.end.${end === 'pay' ? 'left' : 'right'} .pick`).click();
  await page.locator(`#assets-${end} button`).filter({ has: page.locator('strong', { hasText: new RegExp(`^${id}$`) }) }).click();
}
const pair = async (page: Page) => (await page.locator('.route .pick strong').allInnerTexts()).map(text).join('>');
const fact = async (page: Page, name: string) => text(await page.locator('.facts div', { hasText: name }).locator('dd').innerText());
/** What is on the screen as an amount of a token, in its smallest unit. */
const shown = (id: TokenId, value: string) => raw(id, /^[\d.]+/.exec(value)![0]);
const output = async (page: Page, id: TokenId) => { await page.locator('.amount.both output:not(.none)').waitFor(); return shown(id, await page.locator('.amount.both output').innerText()); };
/** The whole card is above the strip and below the navbar: nobody has to scroll. */
async function fits(page: Page, sizes: [number, number][]) {
  for (const [width, height] of sizes) {
    await page.setViewportSize({ width, height });
    await page.evaluate(() => scrollTo(0, 0));
    const [bottom, strip, wide] = await page.evaluate(() => [document.querySelector('main .card')!.getBoundingClientRect().bottom, document.querySelector('.strip')!.getBoundingClientRect().top, document.documentElement.scrollWidth - innerWidth]);
    assert.ok(bottom! <= strip!, `at ${width}×${height} the card ends at ${bottom}, under the strip at ${strip}`);
    assert.ok(wide! <= 0, `at ${width}×${height} the page is ${wide} pixels too wide`);
  }
  await page.setViewportSize({ width: 1280, height: 800 });
}
/** Presses through a whole swap and compares what the page says with what happened on chain. */
async function swap({ client, held, allowed }: Fork, page: Page, sent: Hash[], account: Address, sell: TokenId, buy: TokenId, value: string) {
  await amount(page, value);
  const promised = await output(page, buy), minimum = shown(buy, await fact(page, 'Minimum received'));
  const first = sent.length;
  await press(page, sell === 'QMS' ? 'Swap' : 'Approve and swap');
  await see(page, 'Swap complete');
  assert.equal(sent.length - first, sell === 'QMS' ? 1 : 2, 'the number of confirmations');
  const hash = sent.at(-1)!;
  const [tx, receipt] = await Promise.all([client.getTransaction({ hash }), client.getTransactionReceipt({ hash })]);
  assert.equal(receipt.status, 'success');
  assert.equal(getAddress(tx.to!), ROUTER);
  const { functionName, args } = decodeFunctionData({ abi: routerAbi, data: tx.input });
  const [least, path, to, deadline] = (functionName === 'swapExactETHForTokens' ? args : args.slice(1)) as [bigint, Address[], Address, bigint];
  assert.equal(functionName === 'swapExactETHForTokens' ? tx.value : args[0], raw(sell, value), 'the amount');
  assert.equal(to, account, 'somebody else would receive it');
  assert.deepEqual([path[0], path.at(-1)], [tokens[sell].address, tokens[buy].address], 'the ends of the route');
  const mined = await client.getBlock({ blockNumber: receipt.blockNumber });
  assert.ok(deadline > mined.timestamp && deadline <= mined.timestamp + 600n, `the deadline is ${deadline - mined.timestamp} s after the block`);
  const fee = receipt.gasUsed * receipt.effectiveGasPrice;
  const change = async (id: TokenId) => (await held(id, account, receipt.blockNumber)) - (await held(id, account, receipt.blockNumber - 1n));
  assert.equal(-(await change(sell)) - (sell === 'QMS' ? fee : 0n), raw(sell, value), 'what was paid');
  const got = (await change(buy)) + (buy === 'QMS' ? fee : 0n);
  assert.ok(got >= least && least >= minimum, `${got} received, at least ${least} asked for, ${minimum} promised on the screen`);
  assert.ok(Math.abs(Number(got - promised)) / Number(promised) < 0.005, `${got} received, ${promised} on the screen`);
  // The card says what really arrived, cut and never rounded up.
  const said = shown(buy, await page.locator('.status .sum').innerText());
  assert.ok(said <= got && Number(got - said) / Number(got) < 0.001, `the card says ${said}, ${got} arrived`);
  if (sell !== 'QMS') assert.equal(await allowed(sell, account), 0n, 'something of the approval is left');
  return { tx, receipt, got, path: path.map((address) => tokenIds.find((id) => tokens[id].address === address)) };
}

const begin = Date.now();
const server = spawn(process.execPath, ['serve.ts'], { cwd: new URL('..', import.meta.url), env: { ...process.env, PORT: String(PORT) }, stdio: ['ignore', 'pipe', 'inherit'] });
children.push(server);
const [browser] = await Promise.all([chromium.launch({ channel: 'chrome' }), new Promise((resolve) => server.stdout.once('data', resolve))]);

/** All 20 pairs. */
async function everyPair(fork: Fork) {
  const amounts: Record<TokenId, string> = { QMS: '10', USDC: '25.5', USDT: '25.5', WETH: '0.01', WBTC: '0.0004' };
  const all = { QMS: '1000', USDC: '1000', USDT: '1000', WETH: '1', WBTC: '1' };
  await Promise.all([
    ...tokenIds.map((sell) => test(fork, `${sell} for each of the other four`, all, async ({ page, account, sent }) => {
      for (const buy of tokenIds.filter((id) => id !== sell)) {
        await choose(page, 'pay', sell);
        await choose(page, 'receive', buy);
        assert.equal(await pair(page), `${sell}>${buy}`);
        const { path, got, receipt } = await swap(fork, page, sent, account, sell, buy, amounts[sell]);
        // Direct or over QMS, and by the router's own numbers the other one was not better. The two can be nearly equal, and the
        // swaps beside this one move the pools between the page's last reading and the block: hence half a percent.
        const routes = [[sell, buy], ...(sell === 'QMS' || buy === 'QMS' ? [] : [[sell, 'QMS', buy]])] as TokenId[][];
        assert.ok(routes.some((r) => String(r) === String(path)), `an unknown route ${path}`);
        for (const other of routes.filter((r) => String(r) !== String(path))) {
          const best = (await fork.client.readContract({ address: ROUTER, abi: parseAbi(['function getAmountsOut(uint256, address[]) view returns (uint256[])']),
            functionName: 'getAmountsOut', args: [raw(sell, amounts[sell]), other.map((id) => tokens[id].address)], blockNumber: receipt.blockNumber - 1n })).at(-1)!;
          assert.ok(best <= got + got / 200n, `${path} gave ${got}, ${other} would have given ${best}`);
        }
        await press(page, 'New swap');
      }
      assert.equal(await page.locator('.transfers').count(), 0, 'a finished swap stays in the list');
    })),
  ]);
}

/** What does not disturb the others. */
async function sideBySide(fork: Fork) {
  const { client, held, allowed } = fork;
  await Promise.all([

    test(fork, 'QMS for USDC, from the first look to the token in the wallet', { QMS: '1000' }, async ({ page, account, sent }) => {
      await balance(page, 'left', '1000');
      await balance(page, 'right', '0');
      await note(page, /^1 QMS = 0\.\d+ USDC$/);
      await button(page, 'Enter an amount');
      await amount(page, '100');
      await output(page, 'USDC');
      assert.match(await fact(page, 'Price impact'), /^0\.0\d%$/);
      assert.equal(await fact(page, 'Route'), 'QMS → USDC, 0.3% fee');
      assert.match(await fact(page, 'Network fee'), /^(about 0\.\d+|<0\.00001) QMS$/);
      assert.equal(await fact(page, 'Max slippage'), '0.5%');
      assert.equal(await page.locator('.facts .high').count(), 0);
      await shot(page, 'swap-form');
      await fits(page, [[1280, 720], [390, 844]]);
      const { got, tx } = await swap(fork, page, sent, account, 'QMS', 'USDC', '100');
      assert.ok(tx.gas > 118_204n, `the gas limit ${tx.gas} is below the most a real swap needed`);
      assert.equal(await page.locator('.status a').getAttribute('href'), `https://testnet.qmsscan.io/tx/${tx.hash}`);
      await see(page, 'You paid 100 QMS. What you received is in your wallet');
      await shot(page, 'swap-done');
      await fits(page, [[1280, 720], [390, 844]]);
      await press(page, 'Show USDC in my wallet');
      await see(page, 'USDC added to your wallet');
      const { type, options } = await page.evaluate(() => (window as any).fake.state.asset);
      assert.deepEqual([type, options.address, options.symbol, options.decimals], ['ERC20', tokens.USDC.address, 'USDC', 6]);
      await press(page, 'New swap');
      assert.equal(await page.inputValue('#amount'), '');
      await page.waitForFunction(() => /^Balance 4\d\.\d/.test(document.querySelectorAll('.balance')[1]?.textContent ?? ''), null, { timeout: 5000 });
      assert.equal(text(await page.locator('.balance').nth(1).innerText()), `Balance ${formatUnits(got, 6).replace(/(\.\d{5})\d+$/, '$1').replace(/0+$/, '')}`);
      await page.getByRole('button', { name: 'Turn the pair around' }).click();
      assert.equal(await pair(page), 'USDC>QMS');
      assert.equal(await page.locator('.submit').innerText(), 'Enter an amount');
    }),

    test(fork, 'selling a token asks for exactly the amount first, and declining is explained', { QMS: '5', USDC: '40' }, async ({ page, account, sent }) => {
      await choose(page, 'pay', 'USDC'); // what the other end has: the pair turns around
      assert.equal(await pair(page), 'USDC>QMS');
      await balance(page, 'left', '40');
      await page.getByRole('button', { name: 'Max' }).click();
      assert.equal(await page.inputValue('#amount'), '40', 'a token can be sold in full');
      await amount(page, '12.25');
      await output(page, 'QMS');
      await reject(page, { eth_sendTransaction: 4001 });
      await press(page, 'Approve and swap');
      await note(page, 'You declined the request in your wallet');
      assert.equal(await allowed('USDC', account), 0n);
      // Approves, then declines the swap: the approval stays and is not asked for again.
      await reject(page, {});
      await page.evaluate(() => {
        const send = (window as any).fakeSend;
        (window as any).fakeSend = async (...args: unknown[]) => { const hash = await send(...args); (window as any).fake.reject = { eth_sendTransaction: 4001 }; return hash; };
      });
      await press(page, 'Approve and swap');
      await note(page, 'You declined the request in your wallet');
      assert.equal(await allowed('USDC', account), raw('USDC', '12.25'), 'not exactly the amount was approved');
      assert.equal(sent.length, 1);
      assert.equal(getAddress((await client.getTransaction({ hash: sent[0]! })).to!), tokens.USDC.address);
      await reject(page, {});
      await press(page, 'Swap');
      await see(page, 'Swap complete');
      assert.equal(sent.length, 2, 'asked for an approval again');
      assert.equal(await allowed('USDC', account), 0n);
      assert.equal(await held('USDC', account), raw('USDC', '27.75'));
      assert.equal(await page.locator('.submit', { hasText: 'in my wallet' }).count(), 0, 'QMS is a coin, not a token to add');
    }),

    test(fork, 'a price for everyone, before a wallet is connected', {}, async ({ page }) => {
      await note(page, /^1 QMS = 0\.\d+ USDC$/);
      await button(page, 'Connect wallet');
      await amount(page, '10');
      await output(page, 'USDC');
      assert.equal(await page.locator('.balance').count(), 0);
      await choose(page, 'receive', 'WBTC');
      await note(page, /^1 QMS = 0\.0000\d+ WBTC$/);
      await page.reload();
      assert.equal(await pair(page), 'QMS>USDC');
      assert.ok(!(await calls(page)).some((method) => /request|switch|send/i.test(method)), 'the wallet was opened');
    }, { connect: false }),

    test(fork, 'the wallet is asked to change networks only when Swap is pressed', { QMS: '100', USDC: '40' }, async ({ page, sent }) => {
      await balance(page, 'left', '100');
      await amount(page, '1');
      await output(page, 'USDC');
      assert.ok(!(await calls(page)).includes('wallet_switchEthereumChain'));
      await reject(page, { wallet_switchEthereumChain: 4001 });
      await press(page, 'Swap');
      await note(page, 'You declined the request in your wallet');
      assert.equal(sent.length, 0);
      await reject(page, {});
      await press(page, 'Swap');
      await see(page, 'Swap complete');
      const used = await calls(page);
      assert.ok(used.lastIndexOf('wallet_switchEthereumChain') < used.indexOf('eth_sendTransaction'), `asked in this order: ${used}`);
    }, { chain: SEPOLIA }),

    test(fork, 'too much, too little, and nothing for the fee are explained before the wallet opens', { USDC: '40' }, async ({ page }) => {
      await amount(page, '1');
      await note(page, 'You do not have enough QMS');
      await choose(page, 'pay', 'USDC');
      await balance(page, 'left', '40');
      await amount(page, '40.000001');
      await note(page, 'You do not have enough USDC');
      await amount(page, '10');
      await note(page, 'You need some QMS on QMS Testnet for the fees');
      assert.ok(await page.locator('.submit').isDisabled());
      await amount(page, '0.000001');
      await choose(page, 'receive', 'WBTC');
      await note(page, 'This amount is too small to swap');
      assert.ok(await page.locator('.submit').isDisabled());
      // Six decimals for USDC, eighteen for QMS.
      await amount(page, '');
      await page.locator('#amount').pressSequentially('1a,2345678');
      assert.equal(await page.inputValue('#amount'), '1.234567');
    }),

    test(fork, 'what was typed keeps as many decimals as the token has, and turning around takes the other amount', { QMS: '1' }, async ({ page }) => {
      await amount(page, '1.123456789123456789');
      await choose(page, 'receive', 'WBTC');
      await choose(page, 'pay', 'USDT');
      assert.equal(await page.inputValue('#amount'), '1.123456');
      assert.equal(await pair(page), 'USDT>WBTC');
      await output(page, 'WBTC');
      const other = await page.locator('.amount.both output').innerText();
      await page.getByRole('button', { name: 'Turn the pair around' }).click();
      assert.equal(await pair(page), 'WBTC>USDT');
      assert.equal(await page.inputValue('#amount'), other);
      // Both lists have all five, and the chosen one is marked.
      await page.locator('.end.left .pick').click();
      const list = page.locator('#assets-pay button');
      assert.deepEqual((await list.allInnerTexts()).map(text), ['QMS', 'USDC', 'USDT', 'WETH', 'WBTC'].map((id) => `${id} QMS Testnet`));
      assert.equal(text(await page.locator('#assets-pay [aria-current]').innerText()), 'WBTC QMS Testnet');
      await shot(page, 'swap-list');
      await page.keyboard.press('Escape');
      for (const width of [320, 375, 430, 768]) {
        await page.setViewportSize({ width, height: 800 });
        for (const end of ['left', 'right']) {
          await page.locator(`.end.${end} .pick`).click();
          assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `too wide at ${width}`);
          const box = (await page.locator(`.end.${end} .assets`).boundingBox())!;
          assert.ok(box.x >= 0 && box.x + box.width <= width, `the ${end} list leaves the screen at ${width}`);
          if (width === 375) await shot(page, `swap-list-${end}-375`);
          await page.keyboard.press('Escape');
        }
      }
    }),

    test(fork, 'a large amount is warned about, asked for twice, and refused when it is far too large', { QMS: '300000' }, async ({ page, sent }) => {
      await balance(page, 'left', '300000');
      await amount(page, '20000');
      await output(page, 'USDC');
      assert.match(await fact(page, 'Price impact'), /^3\.\d+%$/);
      assert.equal(await page.locator('.facts .high').count(), 1);
      await button(page, 'Swap');
      await amount(page, '40000');
      await note(page, /^You lose [67]\.\d+% because this amount moves the price$/);
      await press(page, 'Swap');
      await button(page, 'Swap anyway');
      assert.ok(!(await calls(page)).includes('eth_sendTransaction'));
      await shot(page, 'swap-impact');
      await amount(page, '41000');
      await button(page, 'Swap'); // another amount has to be confirmed again
      await amount(page, '200000');
      await note(page, /^Too much for the pools: it would move the price by 2\d\.\d+%$/);
      assert.ok(await page.locator('.submit').isDisabled());
      assert.equal(sent.length, 0);
    }),

    test(fork, 'Max leaves enough QMS for the fee', { QMS: '0.5' }, async ({ page, sent }) => {
      await balance(page, 'left', '0.5');
      await page.getByRole('button', { name: 'Max' }).click();
      const value = parseEther(await page.inputValue('#amount'));
      assert.ok(value > parseEther('0.499') && value < parseEther('0.5'), String(value));
      await press(page, 'Swap');
      await see(page, 'Swap complete');
      assert.equal((await client.getTransactionReceipt({ hash: sent[0]! })).status, 'success');
      await press(page, 'New swap');
      await amount(page, '0.0004999');
      await page.locator('#note.error').waitFor();
      assert.ok(await page.locator('.submit').isDisabled());
    }),

    test(fork, 'the slippage can be chosen and goes into the transaction', { QMS: '1', WETH: '1' }, async ({ page, sent }) => {
      await choose(page, 'pay', 'WETH');
      await choose(page, 'receive', 'USDT');
      await amount(page, '0.1');
      const promised = await output(page, 'USDT');
      assert.equal(await fact(page, 'Route'), 'WETH → QMS → USDT, 0.6% fee');
      await fits(page, [[1280, 720], [390, 844]]); // the longest route
      if (shots) { await page.setViewportSize({ width: 375, height: 812 }); await shot(page, 'swap-form-375'); await page.setViewportSize({ width: 1280, height: 800 }); }
      await page.locator('.tolerance > dd > button').click();
      assert.deepEqual((await page.locator('#tolerances button').allInnerTexts()).map(text), ['0.1%', '0.5%', '1%', '3%', '5%']);
      await shot(page, 'swap-slippage');
      await page.locator('#tolerances button', { hasText: /^3%$/ }).click();
      assert.ok(await gone(page.locator('#tolerances')));
      assert.equal(await fact(page, 'Max slippage'), '3%');
      const minimum = shown('USDT', await fact(page, 'Minimum received'));
      assert.ok(Math.abs(Number(minimum) / Number(promised) - 0.97) < 1e-4, `${minimum} of ${promised}`);
      await press(page, 'Approve and swap');
      await see(page, 'Swap complete');
      const { args } = decodeFunctionData({ abi: routerAbi, data: (await client.getTransaction({ hash: sent[1]! })).input });
      assert.ok(Math.abs(Number(args[1]) / Number(promised) - 0.97) < 1e-3, `at least ${args[1]} of ${promised}`);
      // Kept for the next swap.
      await press(page, 'New swap');
      await amount(page, '0.1');
      await output(page, 'USDT');
      assert.equal(await fact(page, 'Max slippage'), '3%');
    }),

    test(fork, 'the switch keeps both forms as they were, and the address remembers which one is open', { QMS: '1' }, async ({ page }) => {
      const mode = () => page.locator('.modes [aria-pressed="true"]').innerText();
      assert.equal(await mode(), 'Swap');
      await amount(page, '0.7');
      await choose(page, 'receive', 'WETH');
      await page.getByRole('button', { name: 'Bridge', exact: true }).first().click();
      assert.equal(await mode(), 'Bridge');
      assert.equal(new URL(page.url()).hash, '');
      assert.equal(await page.evaluate(() => document.activeElement?.textContent), 'Bridge', 'the focus was lost');
      await amount(page, '0.3');
      await page.locator('.modes button', { hasText: 'Swap' }).click();
      assert.equal(new URL(page.url()).hash, '#swap');
      assert.deepEqual([await page.inputValue('#amount'), await pair(page)], ['0.7', 'QMS>WETH']);
      await page.locator('.modes button', { hasText: 'Bridge' }).click();
      assert.equal(await page.inputValue('#amount'), '0.3');
      await page.reload();
      assert.equal(await mode(), 'Bridge');
      await page.evaluate(() => { location.hash = '#swap'; });
      await page.locator('.modes [aria-pressed="true"]', { hasText: 'Swap' }).waitFor();
      // A browser comes back to where it was, and on a busy computer the test tool may have scrolled to a button before.
      await page.evaluate(() => scrollTo({ top: 0, behavior: 'instant' }));
      await page.reload();
      assert.equal(await mode(), 'Swap');
      assert.equal(await page.evaluate(() => scrollY), 0);
    }, { faults: true }), // the stand-in for Sepolia knows nothing of the bridge

    test(fork, 'Qwap that cannot be reached is not shown as a missing pool, and comes back by itself', { QMS: '1' }, async ({ page, net }) => {
      await note(page, /^1 QMS = /);
      net.down = true;
      await page.reload();
      await note(page, 'Reading the price');
      await page.locator('#note', { hasText: 'Qwap cannot be reached right now. Trying again' }).waitFor({ timeout: 45_000 });
      net.down = false;
      await page.locator('#note', { hasText: /^1 QMS = / }).waitFor({ timeout: 45_000 });
    }, { faults: true }),

    test(fork, 'a network that has stopped is noticed, and nothing is sent', { QMS: '1000' }, async ({ page, net, sent }) => {
      await amount(page, '1');
      await output(page, 'USDC');
      await page.locator('.submit:enabled').waitFor();
      net.ahead = 170; // an unusually slow block is not a stop
      await page.waitForTimeout(500);
      net.ahead = 300;
      await page.locator('.submit').click(); // the form has not noticed yet, or just has
      await note(page, 'QMS Testnet is not producing blocks right now. Try again once it is back');
      assert.equal(sent.length, 0);
      await page.reload();
      await note(page, 'QMS Testnet is not producing blocks right now');
      await amount(page, '1');
      await output(page, 'USDC');
      assert.ok(await page.locator('.submit').isDisabled());
      await shot(page, 'swap-stopped');
      // The bridge says so too.
      await page.locator('.modes button', { hasText: 'Bridge' }).click();
      await note(page, 'QMS Testnet is not producing blocks right now');
      net.ahead = 0;
      await page.locator('.modes button', { hasText: 'Swap' }).click();
      await page.locator('.submit:enabled', { hasText: 'Swap' }).waitFor({ timeout: 30_000 });
    }, { faults: true }),
  ]);
}

/** What goes wrong around a swap: the wallet, the network, and what is stored. */
async function trouble(fork: Fork) {
  const { allowed } = fork;
  await Promise.all([
    ...([
      ['another account', (page) => page.evaluate((to) => { const { fake } = window as any; fake.state.accounts = [to]; fake.save(); fake.emit('accountsChanged', [to]); }, STRANGER)],
      ['another account, the first one still connected', (page, account) => page.evaluate((to) => { const { fake } = window as any; fake.state.accounts = to; fake.save(); fake.emit('accountsChanged', to); }, [STRANGER, account])],
      ['another network', (page) => page.evaluate((to) => { const { fake } = window as any; fake.state.chain = to; fake.save(); fake.emit('chainChanged', to); }, SEPOLIA)],
    ] as [string, (page: Page, account: Address) => Promise<void>][]).map(([what, change]) => test(fork, `the wallet goes to ${what} while an approval waits`, { QMS: '5', USDC: '40' }, async ({ page, account, sent, net }) => {
      await choose(page, 'pay', 'USDC');
      await amount(page, '10');
      await output(page, 'QMS');
      let go = () => {};
      const gate = new Promise<void>((resolve) => { go = resolve; });
      net.answer = async (method) => { if (method === 'eth_getTransactionReceipt') await gate; };
      await press(page, 'Approve and swap');
      await button(page, 'Approving USDC');
      await change(page, account);
      go();
      if (what === 'another network') {
        // The wallet is asked to come back, as before any swap.
        await see(page, 'Swap complete');
        assert.equal((await calls(page)).filter((method) => method === 'wallet_switchEthereumChain').length, 1);
        return;
      }
      await note(page, 'The account or network in your wallet changed, so the page stopped here. Look at the numbers, then try again');
      assert.equal((await calls(page)).filter((method) => method === 'eth_sendTransaction').length, 1, 'the swap was asked for');
      assert.equal(sent.length, 1);
    })),

    test(fork, 'a network that fails right after the approval is not taken for a wallet that refused', { QMS: '5', USDC: '40' }, async ({ page, account, sent, net }) => {
      await choose(page, 'pay', 'USDC');
      await amount(page, '10');
      await output(page, 'QMS');
      let mined = false;
      net.answer = (method) => { if (method === 'eth_getTransactionReceipt') mined = true; return mined && method === 'eth_call' ? 'fail' : undefined; };
      await press(page, 'Approve and swap');
      await page.locator('#note', { hasText: 'The approval went through, but then the network did not answer, so nothing was swapped. Try again in a moment' }).waitFor({ timeout: 60_000 });
      assert.equal(await allowed('USDC', account), raw('USDC', '10'));
      net.answer = undefined;
      await press(page, 'Swap');
      await see(page, 'Swap complete');
      assert.equal(sent.length, 2, 'asked for an approval again');
    }, { faults: true }),

    test(fork, 'a swap does not need Sepolia', { QMS: '5' }, async ({ page, net }) => {
      net.sepoliaDown = true;
      await page.reload();
      await amount(page, '1');
      await output(page, 'USDC');
      await press(page, 'Swap');
      await see(page, 'Swap complete');
    }, { faults: true }),

    test(fork, 'a fee that no block has ever asked for is not proposed to the wallet', { QMS: '50' }, async ({ page, net }) => {
      await amount(page, '1');
      await output(page, 'USDC');
      await page.locator('.submit:enabled').waitFor();
      net.answer = (method) => (method === 'eth_feeHistory' ? { oldestBlock: '0x1', baseFeePerGas: Array(11).fill('0x5f5e100'), gasUsedRatio: Array(10).fill(0.1), reward: Array(10).fill([toHex(10n ** 14n)]) } : undefined);
      await page.locator('.submit').click(); // the form has not noticed yet
      await note(page, 'The fee on QMS Testnet is unusually high right now, so nothing is sent. Try again later');
      assert.ok(!(await calls(page)).includes('eth_sendTransaction'));
      await page.reload();
      await note(page, 'The fee on QMS Testnet is unusually high right now');
      net.answer = undefined;
      await amount(page, '1');
      await page.locator('.submit:enabled', { hasText: 'Swap' }).waitFor({ timeout: 40_000 });
    }),

    test(fork, 'a swap the network does not know ends once its deadline has passed', { QMS: '5' }, async ({ page }) => {
      const entry = (n: number) => page.locator('.transfers button').nth(n);
      await entry(0).filter({ hasText: 'Expired' }).waitFor();
      await entry(1).filter({ hasText: 'Not found' }).waitFor();
      await entry(2).filter({ hasText: 'On its way' }).waitFor(); // its deadline is still to come
      await entry(1).click();
      await see(page, 'Swap not found');
      await see(page, "QMS Testnet does not know this transaction. Look at your wallet's activity to see what became of it");
      await press(page, 'New swap');
      assert.equal(await page.locator('.transfers li').count(), 2, 'it cannot be taken off the list');
      await entry(0).click();
      await see(page, 'The swap waited for more than 10 minutes, so it was called off. Your QMS did not move; at most the network fee was paid');
    }, { stored: (account) => [old(account, 1, { nonce: 0, deadline: 1_700_000_000 }), old(account, 2, { deadline: 1_700_000_000 }), old(account, 3, { nonce: 0, deadline: 4_000_000_000 })] }),

    test(fork, 'one entry that cannot be read does not cost the others, and an end without its amount is read again', { QMS: '5' }, async ({ page }) => {
      assert.deepEqual((await page.locator('.transfers li').allInnerTexts()).map(text), ['1 QMS to USDC Done', '1 QMS to USDC On its way', '1 QMS to USDC On its way']);
      await page.locator('.transfers button').nth(1).click();
      await see(page, 'Swap on its way');
      await press(page, 'New swap');
      await amount(page, '1');
      await output(page, 'USDC');
      await press(page, 'Swap');
      await see(page, 'Swap complete');
      assert.deepEqual((await saved(page)).slice(1).map((s) => s.id.at(-1)), ['1', '2', '3'], 'a good entry was deleted');
    }, { stored: (account) => [null, old(account, 1, { result: 'done', received: '7000000' }), old(account, 2, { result: 'done', deadline: 4_000_000_000 }), old(account, 3, { result: 'eaten', deadline: 4_000_000_000 }), old(account, 4, { hash: 7 }), old(account, 5, { amount: '<b>1</b>' })] }),

    test(fork, 'a swap of another account says whose it is', { QMS: '5' }, async ({ page }) => {
      assert.deepEqual((await page.locator('.transfers li').allInnerTexts()).map(text), ['1 QMS to USDC from 0x0000…00b2 Done', '1 QMS to USDC Failed']);
      await page.setViewportSize({ width: 320, height: 640 });
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth && [...document.querySelectorAll('.transfers button')].every((e) => e.scrollWidth <= e.clientWidth)), 'too wide for a small phone');
      await page.locator('.transfers').scrollIntoViewIfNeeded();
      await shot(page, 'swap-foreign-320');
      await page.locator('.transfers button').first().click();
      await see(page, 'You paid 1 QMS. What you received is in the account 0x0000…00b2');
    }, { stored: (account) => [old(STRANGER, 1, { result: 'done', received: '7000000' }), old(account, 2, { result: 'failed' })] }),

    test(fork, 'on a phone nothing covers anything, and everything can be hit', { QMS: '1234567.89123', USDC: '1234567.891234' }, async ({ page }) => {
      await balance(page, 'left', '1234567.89');
      await balance(page, 'right', '1234567.89');
      await amount(page, '1');
      await output(page, 'USDC');
      for (const width of [320, 360, 390, 539, 540, 768, 1280]) {
        assert.deepEqual(await crowded(page, width), []);
        const hit = await page.evaluate(() => document.querySelector('.tolerance > dd > button')!.getBoundingClientRect().height);
        assert.ok(hit >= 24, `at ${width} the slippage is only ${hit} pixels high`);
        if (width === 360) await shot(page, 'swap-360');
      }
    }),

    test(fork, 'turning the pair around moves both tokens in a line to the other end, and nothing jumps', { QMS: '18.59053', USDC: '1234.567' }, async ({ page }) => {
      await amount(page, '1');
      const promised = await output(page, 'USDC');
      await balance(page, 'left', '18.59053');
      await balance(page, 'right', '1234.567');
      // Under load the browser may still be scrolling to something that was clicked before.
      await page.evaluate(() => scrollTo({ top: 0, behavior: 'instant' }));
      await stillness(page);
      const start = await places(page);
      const turn = () => page.getByRole('button', { name: 'Turn the pair around' }).click();
      assert.deepEqual(await watchTurn(page, turn), []);
      assert.equal(await pair(page), 'USDC>QMS');
      // The balances came along at once, without being read again first.
      await balance(page, 'left', '1234.567');
      await balance(page, 'right', '18.59053');
      assert.equal(shown('USDC', await page.inputValue('#amount')), promised);
      // Pressed again and again it ends where it should, and without motion it simply changes.
      for (let i = 0; i < 5; i++) { await page.evaluate(() => (document.querySelector('.reverse') as HTMLElement).click()); await page.waitForTimeout(80); }
      assert.equal(await pair(page), 'QMS>USDC');
      await stillness(page);
      assert.deepEqual(await places(page), start);
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await turn();
      assert.equal(await moving(page), 0);
    }),

    test(fork, 'a swap has QMS on both sides of the page, the bridge Sepolia on the side it is on', {}, async ({ page }) => {
      const both = await colors(page);
      assert.ok(Math.abs(both.left - both.right) < 0.05, `a page that opens as a swap: ${JSON.stringify(both)}`);
      assert.equal(both.ends[0], both.ends[1]);
      await page.locator('.modes button', { hasText: 'Bridge' }).click();
      await page.waitForTimeout(1500);
      const bridge = await colors(page);
      assert.ok(bridge.left > bridge.right + 0.3, `the left half is not blue: ${JSON.stringify(bridge)}`);
      assert.notEqual(bridge.ends[0], bridge.ends[1]);
      // Only three pictures later the outer part of the left half is still on its way.
      await page.evaluate(async () => {
        const canvas = document.getElementById('grid') as HTMLCanvasElement, context = canvas.getContext('2d')!, read = context.getImageData.bind(context);
        (document.querySelectorAll('.modes button')[1] as HTMLElement).click();
        for (let i = 0; i < 3; i++) await new Promise(requestAnimationFrame);
        const now = read(0, 0, canvas.width, canvas.height);
        context.getImageData = ((x: number, y: number, width: number, height: number) => { const copy = new OffscreenCanvas(now.width, now.height).getContext('2d')!; copy.putImageData(now, 0, 0); return copy.getImageData(x, y, width, height); }) as typeof context.getImageData;
      });
      const between = await colors(page);
      await page.evaluate(() => { Reflect.deleteProperty((document.getElementById('grid') as HTMLCanvasElement).getContext('2d')!, 'getImageData'); });
      assert.ok(between.left > both.left + 0.05, `it changes at once: ${JSON.stringify(between)}`);
      await page.waitForTimeout(1500);
      assert.ok(alike(await colors(page), both));
      // The bridge keeps its direction meanwhile, also when it is the way back.
      await page.locator('.modes button', { hasText: 'Bridge' }).click();
      await page.getByRole('button', { name: 'Reverse direction' }).click();
      await page.locator('.modes button', { hasText: 'Swap' }).click();
      await page.waitForTimeout(1500);
      assert.ok(alike(await colors(page), both));
      await page.locator('.modes button', { hasText: 'Bridge' }).click();
      await page.waitForTimeout(1500);
      const back = await colors(page);
      assert.ok(back.right > back.left + 0.3, `the right half is not blue: ${JSON.stringify(back)}`);
      assert.deepEqual(back.ends, [...bridge.ends].reverse());
    }, { connect: false, faults: true }),

    test(fork, 'choosing the other form lets the card and its button glide to their new places', {}, async ({ page }) => {
      await amount(page, '1');
      await output(page, 'USDC');
      await stillness(page);
      for (const [n, other] of [[0, 'Bridge'], [1, 'Swap']] as const) {
        const seen = await steps(page, new Function(`document.querySelectorAll('.modes button')[${n}].click()`) as () => void, { height: ['main .card', 'height'], button: ['.submit', 'top'] });
        assert.equal(await page.locator('.modes [aria-pressed="true"]').innerText(), other);
        assert.deepEqual(jumps(seen, { height: 40, button: 10 }), [], `to ${other}`);
      }
      // The card of a swap takes the place of the form, and gives it back.
      const card: Parameters<typeof steps>[2] = { height: ['main .card', 'height'], button: ['main .submit', 'top'] };
      assert.deepEqual(jumps(await steps(page, () => (document.querySelector('.transfers button') as HTMLElement).click(), card), { height: 40, button: 20 }), [], 'to the card');
      await see(page, 'Swap complete');
      await stillness(page);
      assert.deepEqual(jumps(await steps(page, () => (document.querySelector('main .submit') as HTMLElement).click(), card), { height: 40, button: 20 }), [], 'back to the form');
    }, { connect: false, faults: true, stored: (account) => [{ id: `0x${'5'.repeat(64)}`, hash: `0x${'5'.repeat(64)}`, sell: 'QMS', buy: 'USDC', amount: '1000000000000000000', received: '490000', deadline: 1, account, sentAt: 1, result: 'done' }] }),

    test(fork, 'the card keeps its height while the balance of another token is read', { QMS: '100', USDC: '100' }, async ({ page, net }) => {
      const heights = async (act: () => Promise<unknown>) => {
        await stillness(page);
        await page.evaluate(() => { const seen: number[] = (window as any).seen = []; const look = () => { seen.push(Math.round(document.querySelector('main .card')!.getBoundingClientRect().height)); if ((window as any).seen === seen) requestAnimationFrame(look); }; look(); });
        await act();
        await page.waitForTimeout(1800);
        return page.evaluate(() => { const { seen } = window as any; (window as any).seen = []; return { first: seen[0], least: Math.min(...seen), most: Math.max(...seen), last: seen.at(-1) } as Record<'first' | 'least' | 'most' | 'last', number>; });
      };
      // Every balance takes a while, as on a slow connection.
      net.answer = async (method, body) => { if (method === 'eth_call' && /70a08231/.test(JSON.stringify(body))) await new Promise((done) => setTimeout(done, 700)); return undefined; };
      await choose(page, 'receive', 'USDT');
      await amount(page, '500');
      await note(page, 'You do not have enough QMS');
      const without = await heights(() => choose(page, 'pay', 'USDC'));
      await note(page, 'You do not have enough USDC');
      assert.ok(without.most <= without.first + 2, `it grows and shrinks again: ${JSON.stringify(without)}`);
      // With enough of both the rows stay.
      await choose(page, 'pay', 'QMS');
      await amount(page, '1');
      await page.locator('.submit:enabled').waitFor();
      const between = await heights(() => choose(page, 'pay', 'USDC'));
      await page.locator('.submit:enabled', { hasText: 'Approve and swap' }).waitFor();
      assert.ok(between.least >= between.first - 2 && between.most <= between.first + 2, `it does not keep its height: ${JSON.stringify(between)}`);
    }),

    test(fork, 'the focus follows from the form to the card and back', { QMS: '5' }, async ({ page }) => {
      const focus = () => page.evaluate(() => document.activeElement?.getAttribute('aria-label'));
      await amount(page, '1');
      await output(page, 'USDC');
      await page.locator('.submit:enabled').waitFor();
      await page.locator('#amount').press('Enter');
      await see(page, 'Swap complete');
      assert.equal(await focus(), 'Your swap');
      await page.keyboard.press('Tab');
      assert.match(await page.evaluate(() => document.activeElement!.textContent!), /^View/);
      await press(page, 'New swap');
      assert.equal(await focus(), 'Swap');
      await page.keyboard.press('Tab');
      assert.equal(await page.evaluate(() => document.activeElement!.textContent), 'Bridge');
    }),
  ]);
}

/** These change the pools, the time or the contracts, one after the other. */
async function disturbing(fork: Fork) {
  const { client, rpc, held, moveThePrice } = fork;
  await test(fork, 'a price that moves while the wallet is open is shown before anything is swapped', { QMS: '100', WETH: '1' }, async ({ page, sent, before }) => {
    await choose(page, 'receive', 'USDC');
    await choose(page, 'pay', 'WETH');
    await amount(page, '0.5');
    const promised = await output(page, 'USDC');
    before(async () => { before(undefined); await moveThePrice(); }); // while the approval is being confirmed
    await press(page, 'Approve and swap');
    await note(page, 'The price moved. Look at the new amount, then try again');
    assert.equal(sent.length, 1, 'the swap was sent at the old price');
    await page.waitForFunction((old) => { const now = document.querySelector('.amount.both output')!.textContent!; return now !== '0' && now !== old; }, formatUnits(promised, 6));
    assert.ok(await output(page, 'USDC') < promised);
    await press(page, 'Swap');
    await see(page, 'Swap complete');
  });

  await test(fork, 'a swap that is worth too little by the time of its block changes nothing', { QMS: '1000' }, async ({ page, account, sent, before }) => {
    await amount(page, '100');
    await output(page, 'USDC');
    before(async () => { before(undefined); await moveThePrice(); }); // after the last check, before the swap
    await press(page, 'Swap');
    await see(page, 'Nothing was swapped');
    await see(page, 'The swap was refused, most likely because the price moved further than your limit. Your QMS did not move; only the network fee was paid');
    await see(page, 'Failed on QMS Testnet');
    await shot(page, 'swap-failed');
    const receipt = await client.getTransactionReceipt({ hash: sent[0]! });
    assert.equal(receipt.status, 'reverted');
    assert.equal(await held('QMS', account), parseEther('1000') - receipt.gasUsed * receipt.effectiveGasPrice);
    await press(page, 'New swap');
    assert.equal(await page.locator('.transfers').count(), 0);
  });

  await test(fork, 'a swap that waits longer than its deadline is called off', { QMS: '1000' }, async ({ page, before }) => {
    await amount(page, '100');
    await output(page, 'USDC');
    before(async () => { before(undefined); await rpc('evm_increaseTime', 700); });
    await press(page, 'Swap');
    await see(page, 'Expired on QMS Testnet');
    await see(page, 'The swap waited for more than 10 minutes, so it was called off. Your QMS did not move');
  });

  await test(fork, 'a loss that grows after the warning has to be seen again', { QMS: '100000' }, async ({ page, sent }) => {
    await amount(page, '45000');
    await output(page, 'USDC');
    await press(page, 'Swap');
    await button(page, 'Swap anyway');
    const seen = await page.locator('#note').innerText();
    // Somebody buys a lot of QMS: the price is better, but the pool holds less of it.
    const whale = await fork.person({ QMS: '10', USDC: '300000' });
    await fork.send({ from: whale, to: tokens.USDC.address, data: encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [ROUTER, maxUint256] }) });
    await fork.send({ from: whale, to: ROUTER, gas: toHex(400_000), data: encodeFunctionData({ abi: routerAbi, functionName: 'swapExactTokensForETH', args: [raw('USDC', '80000'), 0n, [tokens.USDC.address, tokens.QMS.address], whale, maxUint256] }) });
    await button(page, 'Swap');
    assert.notEqual(await page.locator('#note').innerText(), seen);
    await press(page, 'Swap');
    await button(page, 'Swap anyway');
    assert.equal(sent.length, 0);
    await press(page, 'Swap anyway');
    await see(page, 'Swap complete');
  });

  const code = await client.getCode({ address: ROUTER });
  await test(fork, 'a router that is not the one this page knows gets nothing', { QMS: '10', USDC: '40' }, async ({ page, sent }) => {
    await choose(page, 'pay', 'USDC');
    await amount(page, '3');
    await output(page, 'QMS');
    await page.locator('.submit:enabled').waitFor();
    try {
      await rpc('anvil_setCode', ROUTER, '0x6001');
      await press(page, 'Approve and swap');
      await note(page, 'Qwap has changed on QMS Testnet, so swaps are closed here');
      await page.reload();
      await note(page, 'Qwap has changed on QMS Testnet, so swaps are closed here');
      await amount(page, '3');
      await output(page, 'USDC');
      assert.ok(await page.locator('.submit').isDisabled());
      assert.equal(sent.length, 0);
    } finally { await rpc('anvil_setCode', ROUTER, code); }
  });
}

/** These hold back the blocks, one after the other. */
async function holdingBlocks(fork: Fork) {
  const { client, rpc, send, mine } = fork;
  await test(fork, 'a waiting swap survives a reload, says when the network has stopped, and is found again', { QMS: '1000' }, async ({ page, net, sent }) => {
    await amount(page, '5');
    await output(page, 'USDC');
    await mine(false);
    try {
      await press(page, 'Swap');
      await see(page, 'Swap on its way');
      await see(page, 'Waiting for QMS Testnet');
      await shot(page, 'swap-waiting');
      await page.reload();
      assert.equal(await page.locator('.modes [aria-pressed="true"]').innerText(), 'Swap');
      net.ahead = 300;
      await page.locator('.transfers button', { hasText: /5 QMS to USDC\s*On its way/ }).click();
      await page.locator('.about', { hasText: 'QMS Testnet is not producing blocks right now. If that lasts for more than 10 minutes, the swap is called off and your QMS stays where it is' }).waitFor({ timeout: 30_000 });
      net.ahead = 0;
    } finally { await mine(true); }
    await see(page, 'Swap complete');
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('quoridge.swaps')!)[0].result), 'done');
    assert.equal((await client.getTransactionReceipt({ hash: sent[0]! })).status, 'success');
  });

  for (const speedUp of [true, false]) {
    for (const sell of ['QMS', 'USDC'] as const) {
      await test(fork, speedUp ? `${sell}: a swap sped up in the wallet is still followed` : `${sell}: a swap cancelled in the wallet is reported`, { QMS: '100', USDC: '40' }, async ({ page, account, sent }) => {
        if (sell === 'USDC') {
          await choose(page, 'pay', 'USDC');
          await send({ from: account, to: tokens.USDC.address, data: encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [ROUTER, raw('USDC', '3')] }) });
        }
        await amount(page, '3');
        await output(page, sell === 'QMS' ? 'USDC' : 'QMS');
        await page.locator('.submit:enabled', { hasText: /^Swap$/ }).waitFor({ timeout: 30_000 });
        await mine(false);
        try {
          await press(page, 'Swap');
          await see(page, 'Waiting for QMS Testnet');
          await page.waitForFunction(() => JSON.parse(localStorage.getItem('quoridge.swaps')!)[0].nonce !== undefined);
          const tx = await client.getTransaction({ hash: sent[0]! });
          await rpc('eth_sendTransaction', {
            from: account, to: speedUp ? tx.to : account, data: speedUp ? tx.input : '0x', value: speedUp ? toHex(tx.value) : '0x0', nonce: toHex(tx.nonce), gas: toHex(tx.gas),
            maxFeePerGas: toHex(tx.maxFeePerGas! * 3n + 2_000_000_000n), maxPriorityFeePerGas: toHex(tx.maxPriorityFeePerGas! * 3n + 1_000_000_000n),
          });
        } finally { await mine(true); }
        // Instead of waiting a minute.
        await page.evaluate(() => { const l = JSON.parse(localStorage.getItem('quoridge.swaps')!); l[0].sentAt -= 61_000; localStorage.setItem('quoridge.swaps', JSON.stringify(l)); });
        await page.reload();
        await page.locator('.transfers button').click();
        await see(page, speedUp ? 'Swap complete' : 'Cancelled on QMS Testnet');
        if (speedUp) assert.notEqual(await page.evaluate(() => JSON.parse(localStorage.getItem('quoridge.swaps')!)[0].hash), sent[0]);
        else await see(page, 'This transaction was replaced in your wallet, and nothing was swapped');
      });
    }
  }
}

/** However long ago it was, and whatever became of it: QMS Testnet stops for hours, and nobody keeps the page open. */
async function longAgo(fork: Fork) {
  const { client, rpc, mine } = fork;
  await test(fork, 'swaps replaced in the wallet are found 100 blocks and a quarter of an hour later', { QMS: '100' }, async ({ page, account, sent }) => {
    await mine(false);
    try {
      for (const value of ['1', '2', '3']) {
        await amount(page, value);
        await output(page, 'USDC');
        await press(page, 'Swap');
        await see(page, 'Waiting for QMS Testnet');
        await page.waitForFunction(() => JSON.parse(localStorage.getItem('quoridge.swaps')!)[0].nonce !== undefined);
        await press(page, 'New swap');
      }
      // Sped up, cancelled, and sped up in a way that fails on chain.
      const replacements = await Promise.all(sent.map(async (hash, i) => {
        const tx = await client.getTransaction({ hash }), copy = i !== 1;
        return await rpc('eth_sendTransaction', {
          from: account, to: copy ? tx.to : account, data: copy ? tx.input : '0x', value: copy ? toHex(tx.value) : '0x0', nonce: toHex(tx.nonce), gas: i === 2 ? toHex(60_000) : toHex(tx.gas),
          maxFeePerGas: toHex(tx.maxFeePerGas! * 3n + 2_000_000_000n), maxPriorityFeePerGas: toHex(tx.maxPriorityFeePerGas! * 3n + 1_000_000_000n),
        }) as Hash;
      }));
      await page.goto(`${url}docs`); // the bridge is closed meanwhile
      await rpc('evm_mine');
      assert.deepEqual(await Promise.all(replacements.map(async (hash) => (await client.getTransactionReceipt({ hash })).status)), ['success', 'success', 'reverted']);
      await Promise.all(Array.from({ length: 100 }, () => rpc('evm_mine'))); // a fork needs up to a second for each
      await page.evaluate(() => { const l = JSON.parse(localStorage.getItem('quoridge.swaps')!); for (const s of l) s.sentAt -= 900_000; localStorage.setItem('quoridge.swaps', JSON.stringify(l)); });
    } finally { await mine(true); }
    await page.goto(`${url}#swap`);
    await page.locator('.transfers', { hasText: /3 QMS to USDC\s*Failed.*2 QMS to USDC\s*Cancelled.*1 QMS to USDC\s*Done/ }).waitFor();
    assert.equal((await saved(page))[2].received !== undefined, true, 'without the amount that arrived');
  });
}

try {
  const forks = await Promise.all([8563, 8564, 8565, 8566, 8567, 8568].map(createFork));
  await Promise.all([everyPair(forks[0]!), sideBySide(forks[1]!), trouble(forks[2]!), disturbing(forks[3]!), holdingBlocks(forks[4]!), longAgo(forks[5]!)]);
} finally {
  await browser.close();
  for (const child of children) child.kill('SIGTERM');
}
console.log(lines.join('\n'));
console.log(`${count - failed}/${count} passed in ${Math.round((Date.now() - begin) / 1000)} s`);
process.exit(failed ? 1 : 0);
