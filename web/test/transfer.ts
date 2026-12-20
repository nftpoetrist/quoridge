// Sends real transfers through the built site on local copies (forks) of both networks, against
// the deployed contracts. Nothing reaches the real networks and the live services are not needed:
// this file stands in for the relayer and skips the signatures, which attester/test covers.
// Run: npm run build && node test/transfer.ts [folder for screenshots]
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { homedir } from 'node:os';
import { chromium, type Page } from 'playwright-core';
import { createPublicClient, erc20Abi, http, pad, parseAbi, parseEther, parseEventLogs, toHex, type Address, type Hash, type Hex } from 'viem';
import { generatePrivateKey, privateKeyToAddress } from 'viem/accounts';
import { dispatchAbi, parseMessage } from '../../attester/src/message.ts';
import { chains, coreAddress, readDeployment } from '../../attester/src/testnet.ts';
import { installWallet } from './fake-wallet.ts';

const shots = process.argv[2];
const PORT = 4191;
const routers = readDeployment().bridges.find((b) => b.id === 'ETH')!.routers;
const abi = parseAbi([
  'function interchainSecurityModule() view returns (address)', 'function modulesAndThreshold(bytes) view returns (address[], uint8)',
  'function paused() view returns (bool)', 'function owner() view returns (address)', 'function pause()', 'function unpause()',
  'function process(bytes,bytes) payable',
]);
const children: ChildProcess[] = [];
const net = (name: 'sepolia' | 'qmstestnet', port: number, rules: string, id: number) => {
  const url = `http://127.0.0.1:${port}`;
  children.push(spawn(`${homedir()}/.foundry/bin/anvil`, ['--fork-url', chains[name].rpcUrls[0]!, '--port', String(port), '--hardfork', rules,
    '--block-time', '1', '--slots-in-an-epoch', '1', '--auto-impersonate', '--silent'], { stdio: 'inherit' }));
  const client = createPublicClient({ transport: http(url, { retryCount: 60, retryDelay: 300 }), pollingInterval: 200 });
  const rpc = (method: string, ...params: unknown[]): Promise<any> => client.request({ method, params } as any);
  return { url, client, rpc, router: routers[name], mailbox: coreAddress(name, 'mailbox'), id: toHex(id) };
};
const sepolia = net('sepolia', 8561, 'amsterdam', 11155111);
const qms = net('qmstestnet', 8562, 'osaka', 19480);
type Net = typeof sepolia;
const byId = (id: string) => (id === sepolia.id ? sepolia : qms);
const coins = (n: Net, address: Address) => n.client.getBalance({ address });
const qeth = (address: Address) => qms.client.readContract({ address: qms.router, abi: erc20Abi, functionName: 'balanceOf', args: [address] });
async function person(sepoliaEth = '10', qmsCoins = '1') {
  const address = privateKeyToAddress(generatePrivateKey());
  await sepolia.rpc('anvil_setBalance', address, toHex(parseEther(sepoliaEth)));
  await qms.rpc('anvil_setBalance', address, toHex(parseEther(qmsCoins)));
  return address;
}

/** Does the relayer's job. The security module answers "yes" for the moment of the delivery. */
async function deliver(origin: Net, destination: Net, hash: Hash) {
  const receipt = await origin.client.waitForTransactionReceipt({ hash });
  const [log] = parseEventLogs({ abi: dispatchAbi, logs: receipt.logs });
  const module = await destination.client.readContract({ address: destination.router, abi, functionName: 'interchainSecurityModule' });
  const code = await destination.client.getCode({ address: module });
  const relayer = await person();
  await destination.rpc('anvil_setCode', module, '0x600160005260206000f3');
  const { request } = await destination.client.simulateContract({ account: relayer, address: destination.mailbox, abi, functionName: 'process', args: ['0x', log!.args.message] });
  const { encodeFunctionData } = await import('viem');
  const sent = await destination.rpc('eth_sendTransaction', { from: relayer, to: request.address, data: encodeFunctionData(request), gas: toHex(2_000_000) }) as Hash;
  assert.equal((await destination.client.waitForTransactionReceipt({ hash: sent })).status, 'success');
  await destination.rpc('anvil_setCode', module, code);
  return parseMessage(log!.args.message).id;
}

const server = spawn(process.execPath, ['serve.ts'], { cwd: new URL('..', import.meta.url), env: { ...process.env, PORT: String(PORT) }, stdio: ['ignore', 'pipe', 'inherit'] });
children.push(server);
const browser = await chromium.launch({ channel: 'chrome' });
let failed = 0, count = 0;

interface Visit { page: Page; sent: Hash[]; change: (edit: ((tx: any) => any) | undefined) => void }
async function test(name: string, account: Address, run: (visit: Visit) => Promise<void>) {
  count++;
  const context = await browser.newContext({ viewport: { width: 1280, height: 860 } });
  const page = await context.newPage();
  page.setDefaultTimeout(20_000);
  const problems: string[] = [];
  page.on('pageerror', (e) => problems.push(`page error: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error') problems.push(`console: ${m.text()}`); });
  // The site believes it talks to the real RPCs.
  await context.route((url) => url.hostname !== 'localhost', async (route) => {
    const host = new URL(route.request().url()).hostname;
    const target = host.includes('qms') ? qms : sepolia;
    const reply = await fetch(target.url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: route.request().postData()! }).catch(() => undefined);
    await route.fulfill({ status: reply ? 200 : 502, body: reply ? await reply.text() : '', headers: { 'access-control-allow-origin': '*', 'content-type': 'application/json' } }).catch(() => {});
  });
  const sent: Hash[] = [];
  let edit: ((tx: any) => any) | undefined;
  await context.exposeFunction('fakeSend', async (tx: any, chain: string) => {
    const hash = await byId(chain).rpc('eth_sendTransaction', edit ? edit(tx) : tx);
    sent.push(hash);
    return hash;
  });
  await page.addInitScript(installWallet, { chain: sepolia.id, known: [sepolia.id, qms.id], kind: 'eip6963', A: account });
  try {
    await page.goto(`http://localhost:${PORT}/`);
    await page.locator('.submit').click();
    await page.getByRole('dialog').getByText('Fake One').first().click();
    await page.locator('.account').waitFor();
    await run({ page, sent, change: (e) => { edit = e; } });
    assert.deepEqual(problems, []);
    console.log(`ok    ${name}`);
  } catch (error) {
    failed++;
    console.log(`FAIL  ${name}\n      ${String(error).split('\n').slice(0, 8).join('\n      ')}\n      on screen: ${(await page.locator('main').innerText().catch(() => '')).replace(/\s+/g, ' ')}`);
    if (shots) await page.screenshot({ path: `${shots}/fail-${count}.png` });
  }
  await context.close();
}
const see = (page: Page, text: string) => page.locator('main').getByText(text).first().waitFor();
const press = (page: Page, text: string) => page.locator('.submit', { hasText: text }).click();
const shot = async (page: Page, name: string) => { if (shots) await page.screenshot({ path: `${shots}/${name}.png` }); };
const amount = (page: Page, value: string) => page.fill('#amount', value);
const reverse = (page: Page) => page.getByRole('button', { name: 'Reverse direction' }).click();
const mine = async (on: boolean) => { await sepolia.rpc('evm_setIntervalMining', on ? 1 : 0); };
async function givenQeth(to: Address, value: string) { // out of nothing, only on the fork
  await qms.rpc('eth_sendTransaction', { from: holder, to: qms.router, data: (await import('viem')).encodeFunctionData({ abi: erc20Abi, functionName: 'transfer', args: [to, parseEther(value)] }) });
}
let holder: Address;

const begin = Date.now();
try {
  await Promise.all([sepolia.client.getBlockNumber(), qms.client.getBlockNumber()]);

  const a = await person();
  await test('there and back, with a reload on the way', a, async ({ page, sent }) => {
    await see(page, 'Balance 10');
    await amount(page, '1.5');
    await see(page, 'You receive 1.5 qETH');
    await see(page, 'Network fee');
    await shot(page, 'form');
    const facts = await page.locator('.facts').innerText();
    const vault = await coins(sepolia, sepolia.router);
    await press(page, 'Bridge');
    await see(page, 'Transfer on its way');
    const tx = await sepolia.client.getTransaction({ hash: sent[0]! });
    assert.equal(tx.to?.toLowerCase(), sepolia.router.toLowerCase());
    assert.equal(tx.value, parseEther('1.5'));
    assert.ok(tx.gas > 450_000n, `the gas limit ${tx.gas} is too small for a message that opens a new Merkle branch`);
    const shown = /(?:about |<)([\d.]+) SepoliaETH/.exec(facts)?.[1];
    const paid = await sepolia.client.waitForTransactionReceipt({ hash: sent[0]! });
    const cost = Number(paid.gasUsed * paid.effectiveGasPrice) / 1e18;
    // It may be less: the base fee falls in the empty blocks of a fork.
    assert.ok(cost < Number(shown) * 1.5, `paid ${cost}, but ${shown} was on screen`);
    assert.ok(tx.input.includes(pad(a).slice(2).toLowerCase()), 'the recipient is not the sender');
    await see(page, 'Sent on Sepolia');
    await page.locator('.count', { hasText: /[1-7] of 8/ }).waitFor();
    await shot(page, 'confirming');
    await page.reload();
    await page.locator('.transfers button', { hasText: 'On its way' }).click();
    await see(page, 'Signing and delivering');
    await shot(page, 'delivering');
    await deliver(sepolia, qms, sent[0]!);
    await see(page, 'Transfer complete');
    assert.equal(await page.locator('.steps a').count(), 2, 'no link to the delivery');
    assert.equal(await qeth(a), parseEther('1.5'));
    assert.equal(await coins(sepolia, sepolia.router) - vault, parseEther('1.5'));
    await shot(page, 'arrived');
    await press(page, 'Show qETH in my wallet');
    await see(page, 'qETH added to your wallet');
    const asset = await page.evaluate(() => (window as any).fake.state.asset);
    assert.equal(asset.options.address.toLowerCase(), qms.router.toLowerCase());

    await press(page, 'New transfer');
    assert.equal(await page.locator('.transfers').count(), 0, 'a finished transfer stays in the list');
    await reverse(page);
    await see(page, 'Balance 1.5');
    await page.getByRole('button', { name: 'Max' }).click();
    assert.equal(await page.inputValue('#amount'), '1.5');
    await amount(page, '0.4');
    const before = await coins(sepolia, a);
    await press(page, 'Bridge');
    await see(page, 'Signing and delivering');
    await deliver(qms, sepolia, sent[1]!);
    await see(page, 'Transfer complete');
    assert.equal(await coins(sepolia, a) - before, parseEther('0.4'));
    assert.equal(await qeth(a), parseEther('1.1'));
  });
  holder = a;

  const [declined, maxed, poor, contract, delegated, broke, tenth] = await Promise.all([person(), person('0.05'), person('10', '0'), person(), person(), person(), person()]);
  await givenQeth(poor, '0.1');
  await qms.rpc('anvil_setCode', contract, '0x6001');
  for (const n of [sepolia, qms]) await n.rpc('anvil_setCode', delegated, `0xef0100${'12'.repeat(20)}`);
  await Promise.all([
    test('declining in the wallet sends nothing', declined, async ({ page, sent }) => {
      await page.evaluate(() => { (window as any).fake.reject = { eth_sendTransaction: 4001 }; });
      await amount(page, '0.1');
      await press(page, 'Bridge');
      await see(page, 'You declined the request');
      assert.equal(sent.length, 0);
      assert.equal(await page.locator('.transfers').count(), 0);
      assert.equal(await page.inputValue('#amount'), '0.1');
      // An unknown error must not sound as if nothing happened.
      await page.evaluate(() => { (window as any).fake.reject = { eth_sendTransaction: -32603 }; });
      await press(page, 'Bridge');
      await see(page, 'Look at its activity before you try again');
    }),
    test('Max leaves enough for the fee', maxed, async ({ page, sent }) => {
      await page.getByRole('button', { name: 'Max' }).click();
      const value = parseEther(await page.inputValue('#amount'));
      assert.ok(value > parseEther('0.04') && value < parseEther('0.05'), String(value));
      await press(page, 'Bridge');
      await see(page, 'Sent on Sepolia');
      assert.equal((await sepolia.client.getTransactionReceipt({ hash: sent[0]! })).status, 'success');
      await press(page, 'New transfer');
      await amount(page, '0.049999');
      await see(page, 'You do not have enough');
    }),
    test('qETH without QMS for the fee is explained', poor, async ({ page }) => {
      await reverse(page);
      await see(page, 'Balance 0.1');
      await press(page, 'Switch to QMS Testnet');
      await amount(page, '0.05');
      await see(page, 'You need some QMS on QMS Testnet');
      assert.ok(await page.locator('.submit').isDisabled());
    }),
    test('a contract wallet on the other side is refused', contract, async ({ page, sent }) => {
      await amount(page, '0.1');
      await press(page, 'Bridge');
      await see(page, 'Smart contract wallets cannot use the bridge yet');
      assert.equal(sent.length, 0);
    }),
    test('an ordinary account with EIP-7702 is accepted', delegated, async ({ page }) => {
      await amount(page, '0.1');
      await press(page, 'Bridge');
      await see(page, 'Sent on Sepolia');
    }),
    test('a transaction that fails on chain is reported', broke, async ({ page, change }) => {
      change((tx) => ({ ...tx, gas: toHex(60_000) }));
      await amount(page, '0.1');
      await press(page, 'Bridge');
      await see(page, 'Failed on Sepolia');
      await shot(page, 'failed');
    }),
    test('the limit shows what is left, read from the chain', tenth, async ({ page }) => {
      await amount(page, '4.9');
      await see(page, 'SepoliaETH can be sent right now');
      await shot(page, 'limit');
      assert.ok(await page.locator('.submit').isDisabled());
    }),
  ]);

  // Transactions wait while no blocks are made, as on a busy network.
  let held = 2;
  const replaced = async () => { if (!--held) await mine(true); };
  const people = [await person(), await person()] as const;
  await Promise.all(([['a transfer sped up in the wallet is still followed', true], ['a transfer cancelled in the wallet is reported', false]] as const).map(([name, speedUp], i) => {
    const who = people[i]!;
    return test(name, who, async ({ page, sent }) => {
      await amount(page, '0.2');
      await see(page, 'Network fee');
      await mine(false);
      try {
        await press(page, 'Bridge');
        await see(page, 'Waiting for Sepolia');
        await page.waitForFunction(() => JSON.parse(localStorage.getItem('quoridge.transfers')!)[0].nonce !== undefined);
        const tx = await sepolia.client.getTransaction({ hash: sent[0]! });
        await sepolia.rpc('eth_sendTransaction', {
          from: who, to: speedUp ? tx.to : who, data: speedUp ? tx.input : '0x', value: speedUp ? toHex(tx.value) : '0x0', nonce: toHex(tx.nonce), gas: toHex(tx.gas),
          maxFeePerGas: toHex(tx.maxFeePerGas! * 3n + 2_000_000_000n), maxPriorityFeePerGas: toHex(tx.maxPriorityFeePerGas! * 3n + 1_000_000_000n),
        });
      } finally { await replaced(); }
      // Instead of waiting a minute.
      await page.evaluate(() => { const l = JSON.parse(localStorage.getItem('quoridge.transfers')!); l[0].sentAt -= 61_000; localStorage.setItem('quoridge.transfers', JSON.stringify(l)); });
      await page.reload();
      await page.locator('.transfers button').click();
      await see(page, speedUp ? 'Sent on Sepolia' : 'Cancelled on Sepolia');
      if (speedUp) assert.notEqual(await page.evaluate(() => JSON.parse(localStorage.getItem('quoridge.transfers')!)[0].hash), sent[0]);
    });
  }));

  const module = await qms.client.readContract({ address: qms.router, abi, functionName: 'interchainSecurityModule' });
  const [modules] = await qms.client.readContract({ address: module, abi, functionName: 'modulesAndThreshold', args: ['0x'] });
  const pausable = (await Promise.all(modules.map((address) => qms.client.readContract({ address, abi, functionName: 'paused' }).then(() => address, () => undefined)))).find(Boolean)!;
  await test('a pause that begins after the page was opened stops the transfer', await person(), async ({ page, sent }) => {
    await amount(page, '0.1');
    await see(page, 'Network fee');
    const owner = await qms.client.readContract({ address: pausable, abi, functionName: 'owner' });
    await qms.rpc('anvil_setBalance', owner, toHex(parseEther('1')));
    const hash = await qms.rpc('eth_sendTransaction', { from: owner, to: pausable, data: '0x8456cb59' as Hex }) as Hash;
    await qms.client.waitForTransactionReceipt({ hash });
    await press(page, 'Bridge').catch(() => {}); // the form may have noticed already
    await see(page, 'The bridge is paused');
    assert.equal(sent.length, 0);
  });
} finally {
  await browser.close();
  for (const child of children) child.kill('SIGTERM');
}
console.log(`${count - failed}/${count} passed in ${Math.round((Date.now() - begin) / 1000)} s`);
process.exit(failed ? 1 : 0);
