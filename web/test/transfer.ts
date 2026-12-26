// Sends real transfers through the built site on local copies (forks) of both networks, against
// the deployed contracts. Nothing reaches the real networks and the live services are not needed:
// this file stands in for the signers and the relayer, signing with the local keys of the bridge,
// so that the transfer passport checks real signatures.
// If the delivery fee is not on the real networks yet, it is put on the forks first, the way the
// deployment does it.
// Run: npm run build && node test/transfer.ts [folder for screenshots]
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { chromium, type Page } from 'playwright-core';
import { ml_dsa44 } from '@noble/post-quantum/ml-dsa.js';
import {
  bytesToHex, concatHex, createPublicClient, decodeAbiParameters, encodeAbiParameters, encodeDeployData, encodeFunctionData, encodePacked, erc20Abi, formatEther, getAddress, hexToBytes, http, keccak256, numberToHex, pad,
  parseAbi, parseEther, parseEventLogs, size, slice, toHex, type Address, type Hash, type Hex,
} from 'viem';
import { generatePrivateKey, privateKeyToAccount, privateKeyToAddress } from 'viem/accounts';
import { dispatchAbi, parseMessage } from '../../attester/src/message.ts';
import { asset } from '../../attester/src/assets.ts';
import { installFees, sender } from '../../attester/src/fees.ts';
import { pqKeyFromSeed, readSecretFile } from '../../attester/src/keys.ts';
import { chains, coreAddress, dir, feeChain, keyFile, other, readDeployment } from '../../attester/src/testnet.ts';
import { installWallet } from './fake-wallet.ts';
import { colors, jumps, patient, steps, stillness } from './page.ts';

const shots = process.argv[2];
/** The forks take PORT + 4370 and + 4371, so that parts of the tests can run at the same time: PORT=4201 ONLY='QMS' node test/transfer.ts */
const PORT = Number(process.env.PORT ?? 4191);
assert.ok(PORT + 4371 < 8600 || PORT + 4370 > 8612, 'the live signers listen on 8600 to 8612');
const deployment = readDeployment();
const routers = deployment.bridges.find((b) => b.id === 'ETH')!.routers;
/** The QMS coin: its vault on QMS Testnet, qQMS on Sepolia. */
const qmsRoute = deployment.bridges.find((b) => b.id === 'QMS')?.routers;
assert.ok(qmsRoute, 'the QMS route is not in the deployment');
const abi = parseAbi([
  'function interchainSecurityModule() view returns (address)', 'function modulesAndThreshold(bytes) view returns (address[], uint8)',
  'function paused() view returns (bool)', 'function owner() view returns (address)', 'function pause()', 'function unpause()',
  'function process(bytes,bytes) payable',
  'function moduleType() view returns (uint8)', 'function validatorsAndThreshold(bytes) view returns (address[], uint8)',
  'function attestation(uint32, bytes32) view returns (bytes)', 'function latestCheckpoint() view returns (bytes32, uint32)',
  'function hook() view returns (address)', 'function hooks(bytes) view returns (address[])',
  'function refillRate() view returns (uint256)', 'function setRefillRate(uint256) returns (uint256)',
  'function quoteTransferRemote(uint32, bytes32, uint256) view returns ((address token, uint256 amount)[])',
  'function dispatch(uint32, bytes32, bytes) payable returns (bytes32)', 'function preparedKeys() view returns (address[])',
]);
const children: ChildProcess[] = [];
const net = (name: 'sepolia' | 'qmstestnet', port: number, rules: string, id: number) => {
  const url = `http://127.0.0.1:${port}`;
  children.push(spawn(`${homedir()}/.foundry/bin/anvil`, ['--fork-url', chains[name].rpcUrls[0]!, '--port', String(port), '--hardfork', rules,
    '--block-time', '1', '--slots-in-an-epoch', '1', '--auto-impersonate', '--silent'], { stdio: 'inherit' }));
  const client = createPublicClient({ transport: http(url, { retryCount: 60, retryDelay: 300 }), pollingInterval: 200 });
  const rpc = (method: string, ...params: unknown[]): Promise<any> => client.request({ method, params } as any);
  return { name, url, client, rpc, router: routers[name], mailbox: coreAddress(name, 'mailbox'), hook: coreAddress(name, 'merkleTreeHook'), id: toHex(id) };
};
const sepolia = net('sepolia', PORT + 4370, 'amsterdam', 11155111);
const qms = net('qmstestnet', PORT + 4371, 'osaka', 19480);
type Net = typeof sepolia;
/** The delivery fee the router asks right now; the ETH route's unless another router is named. */
async function deliveryFee(from: Net, to: Net, account: Address, router = from.router) {
  const [quote] = await from.client.readContract({ address: router, abi, functionName: 'quoteTransferRemote', args: [Number(to.id), pad(account), 1n] });
  return quote!.amount;
}
/** What a transaction cost its sender: the balance just before its block and right after it. */
async function spent(n: Net, hash: Hash, account: Address) {
  const { blockNumber } = await n.client.waitForTransactionReceipt({ hash });
  const [before, after] = await Promise.all([blockNumber - 1n, blockNumber].map((block) => n.client.getBalance({ address: account, blockNumber: block })));
  return before! - after!;
}
const byId = (id: string) => (id === sepolia.id ? sepolia : qms);
const coins = (n: Net, address: Address) => n.client.getBalance({ address });
const qeth = (address: Address) => qms.client.readContract({ address: qms.router, abi: erc20Abi, functionName: 'balanceOf', args: [address] });
const qqms = (address: Address) => sepolia.client.readContract({ address: qmsRoute.sepolia, abi: erc20Abi, functionName: 'balanceOf', args: [address] });
async function person(sepoliaEth = '10', qmsCoins = '1') {
  const address = privateKeyToAddress(generatePrivateKey());
  await sepolia.rpc('anvil_setBalance', address, toHex(parseEther(sepoliaEth)));
  await qms.rpc('anvil_setBalance', address, toHex(parseEther(qmsCoins)));
  return address;
}

/** Does the work of two signers of each kind and of the relayer, with the bridge's own keys, as they do it live. */
async function deliver(origin: Net, destination: Net, hash: Hash) {
  const receipt = await origin.client.waitForTransactionReceipt({ hash });
  const [log] = parseEventLogs({ abi: dispatchAbi, logs: receipt.logs }).filter((l) => l.address.toLowerCase() === origin.mailbox.toLowerCase());
  const message = log!.args.message;
  const { id, origin: originDomain, destination: destinationDomain, recipient } = parseMessage(message);
  // Each asset's router has its own security module: the one the message is for.
  const ism = await destination.client.readContract({ address: getAddress(slice(recipient, 12)), abi, functionName: 'interchainSecurityModule' });
  const [modules] = await destination.client.readContract({ address: ism, abi, functionName: 'modulesAndThreshold', args: [message] });
  const parts: Hex[] = [];
  for (const module of modules) {
    const type = await destination.client.readContract({ address: module, abi, functionName: 'moduleType' });
    if (type === 5) { // Hyperlane's message-id multisig: a checkpoint of the origin's Merkle tree that holds the message
      const [validators] = await destination.client.readContract({ address: module, abi, functionName: 'validatorsAndThreshold', args: [message] });
      const [root, index] = await origin.client.readContract({ address: origin.hook, abi, functionName: 'latestCheckpoint', blockNumber: receipt.blockNumber });
      const hook = pad(origin.hook);
      const domainHash = keccak256(encodePacked(['uint32', 'bytes32', 'string'], [originDomain, hook, 'HYPERLANE']));
      const digest = keccak256(encodePacked(['bytes32', 'bytes32', 'uint32', 'bytes32'], [domainHash, root, index, id]));
      const signers = [0, 1].map((i) => privateKeyToAccount(readSecretFile(keyFile('ecdsa', origin.name, i))));
      const order = (a: Address) => validators.findIndex((v) => v.toLowerCase() === a.toLowerCase());
      assert.ok(signers.every((a) => order(a.address) >= 0), 'the local ECDSA keys are not the validators of this route');
      signers.sort((a, b) => order(a.address) - order(b.address));
      parts.push(concatHex([hook, root, numberToHex(index, { size: 4 }), ...await Promise.all(signers.map((a) => a.signMessage({ message: { raw: digest } })))]));
    } else if (type === 7) { // our post-quantum module: ML-DSA-44 over the attestation it defines
      const signed = hexToBytes(await destination.client.readContract({ address: module, abi, functionName: 'attestation', args: [destinationDomain, id] }));
      const signatures = [0, 1].map((i) => bytesToHex(ml_dsa44.sign(signed, pqKeyFromSeed(hexToBytes(readSecretFile(keyFile('pq', origin.name, i)))).secretKey)));
      parts.push(encodeAbiParameters([{ type: 'uint256[]' }, { type: 'bytes[]' }], [[0n, 1n], signatures]));
    } else parts.push('0x'); // the pause and the daily limit need no data, but must be asked
  }
  // Hyperlane's aggregation metadata: a start and an end offset for each module, then the parts.
  let at = modules.length * 8;
  const ranges = parts.map((part) => { const range = concatHex([numberToHex(at, { size: 4 }), numberToHex(at + size(part), { size: 4 })]); at += size(part); return range; });
  const relayer = await person();
  const sent = await destination.rpc('eth_sendTransaction', {
    from: relayer, to: destination.mailbox, data: encodeFunctionData({ abi, functionName: 'process', args: [concatHex([...ranges, ...parts]), message] }), gas: toHex(10_000_000),
  }) as Hash;
  assert.equal((await destination.client.waitForTransactionReceipt({ hash: sent })).status, 'success', 'the delivery was rejected');
  return id;
}

const server = spawn(process.execPath, ['serve.ts'], { cwd: new URL('..', import.meta.url), env: { ...process.env, PORT: String(PORT) }, stdio: ['ignore', 'pipe', 'inherit'] });
children.push(server);
const browser = await chromium.launch({ channel: 'chrome' });
let failed = 0, count = 0;

interface Visit { page: Page; sent: Hash[]; change: (edit: ((tx: any) => any) | undefined) => void }
async function test(name: string, account: Address, run: (visit: Visit) => Promise<void>) {
  if (process.env.ONLY && !new RegExp(process.env.ONLY).test(name)) return; // ONLY='Max|limit' runs only those tests
  count++;
  const context = await browser.newContext({ viewport: { width: 1280, height: 860 } });
  const page = await context.newPage();
  patient(page);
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
/** The card has turned into the transfer's passport, and every check passed in the browser. */
async function verified(page: Page) {
  await see(page, 'Transfer passport');
  await page.locator('.pp-seal', { hasText: 'Verified in your browser' }).waitFor({ timeout: 40_000 });
  assert.equal(await page.locator('.pp-checks li.ok').count(), 4, `checks: ${await page.locator('.pp-checks').innerText()}`);
  assert.equal(await page.locator('.pp-checks a').count(), 2, 'no links to the two transactions');
  assert.equal(await page.locator('.pp-badge').innerText(), 'Verified');
  assert.match(await page.locator('.pp-when').innerText(), /^Arrived on (Sepolia|QMS Testnet)( in \d+( min \d+)? s)? · \d+ \w+ 20\d\d, \d\d:\d\d$/);
  const shown = text(await page.locator('.passport').innerText());
  for (const line of ['2 of 3 ECDSA signers, 2 needed', '2 of 3 ML-DSA-44 signers, 2 needed', 'It required all 4 of its checks and recorded the delivery']) assert.ok(shown.includes(line), `missing "${line}" in ${shown}`);
}
const press = async (page: Page, text: string) => { await page.locator('.submit', { hasText: text }).click(); };
/** The whole card, its buttons included, is above the strip on a 1280×720 laptop window and a 390×844 phone: nobody has to scroll. */
async function fitsOnScreen(page: Page) {
  for (const [width, height] of [[1280, 720], [390, 844]] as const) {
    await page.setViewportSize({ width, height });
    await page.evaluate(() => scrollTo(0, 0));
    const [bottom, strip] = await page.evaluate(() => [document.querySelector('main .card')!.getBoundingClientRect().bottom, document.querySelector('.strip')!.getBoundingClientRect().top]);
    assert.ok(bottom! <= strip!, `at ${width}×${height} the card ends at ${bottom}, under the strip at ${strip}`);
  }
  await page.setViewportSize({ width: 1280, height: 860 });
}
const shot = async (page: Page, name: string) => { if (shots) await page.screenshot({ path: `${shots}/${name}.png` }); };
const amount = (page: Page, value: string) => page.fill('#amount', value);
const reverse = async (page: Page) => { await page.getByRole('button', { name: 'Reverse direction' }).click(); };
/** The end of the card that belongs to this network. The sending one is on the left. */
const endOf = (page: Page, chain: 'sepolia' | 'qms') => page.locator('.end', { has: page.locator(`#assets-${chain}`) });
/** The balance at the left end, which is what can be sent. */
const holds = (page: Page, value: string) => page.locator('.end.left .balance').filter({ hasText: new RegExp(`^Balance ${value.replace('.', '\\.')}(Max)?$`) }).waitFor();
/** Chooses an asset as a person does: open the list at one end, pick it by its symbol on that network. */
async function choose(page: Page, symbol: 'qETH' | 'QMS' | 'SepoliaETH' | 'qQMS') {
  const end = endOf(page, symbol === 'qETH' || symbol === 'QMS' ? 'qms' : 'sepolia');
  await end.locator('.pick').click();
  await end.locator('.assets button').filter({ has: page.locator('strong', { hasText: new RegExp(`^${symbol}$`) }) }).click();
  await end.locator('.pick strong', { hasText: new RegExp(`^${symbol}`) }).waitFor();
}
/** Waits until both fees have been read. */
const fees = (page: Page) => page.locator('.facts:not(:has(.reading))').waitFor();
const mine = async (on: boolean) => { await sepolia.rpc('evm_setIntervalMining', on ? 1 : 0); };
async function givenQeth(to: Address, value: string) { // out of nothing, only on the fork
  await qms.rpc('eth_sendTransaction', { from: holder, to: qms.router, data: encodeFunctionData({ abi: erc20Abi, functionName: 'transfer', args: [to, parseEther(value)] }) });
}
let holder: Address;
let arrivedThere = "0x" as Hash, waitingThere = "0x" as Hash, qmsArrived = "0x" as Hash;
const text = (value: string) => value.replace(/\s+/g, ' ').trim();

const begin = Date.now();
try {
  // A fork goes on from the time of the block it was made from. The two are brought to the same time, or the page would say that
  // a network has stopped whenever the real one stands still; and a day ahead, when the daily limits are full again, whatever
  // was sent on the real networks today.
  const forked = [sepolia, qms];
  const times = await Promise.all(forked.map(async (n) => (await n.client.getBlock()).timestamp));
  const tomorrow = (times[0]! > times[1]! ? times[0]! : times[1]!) + 86_400n;
  await Promise.all(forked.map(async (n, i) => { await n.rpc('evm_increaseTime', Number(tomorrow - times[i]!)); await n.rpc('evm_mine'); }));
  if (!deployment.fees) {
    const owner = deployment.deployer;
    const forks = { sepolia, qmstestnet: qms };
    for (const n of ['sepolia', 'qmstestnet'] as const) {
      await forks[n].rpc('anvil_setBalance', owner, toHex(parseEther('10')));
      await installFees({
        chain: { ...feeChain(n), rpcUrls: [forks[n].url] }, remote: { ...feeChain(other(n)), rpcUrls: [forks[other(n)].url] },
        s: sender(forks[n].url, owner), owner, keeper: owner, relayer: owner, routers: deployment.bridges.map((b) => b.routers[n]),
        recorded: {}, save: () => {}, log: () => {},
      });
    }
    console.log('The delivery fee is not live yet; put it on the forks');
  }

  // The same for the daily limits of assets.ts. A day passes, so that they are full.
  for (const { id, routers } of deployment.bridges) {
    const capacity = asset(id).dailyLimit * 10n ** 18n;
    for (const [from, to] of [[sepolia, qms], [qms, sepolia]] as const) {
      const hooks = await from.client.readContract({ address: await from.client.readContract({ address: routers[from.name], abi, functionName: 'hook' }), abi, functionName: 'hooks', args: ['0x'] });
      const security = await to.client.readContract({ address: routers[to.name], abi, functionName: 'interchainSecurityModule' });
      const [modules] = await to.client.readContract({ address: security, abi, functionName: 'modulesAndThreshold', args: ['0x'] });
      for (const [n, address] of [...hooks.map((h) => [from, h] as const), ...modules.map((m) => [to, m] as const)]) {
        const rate = await n.client.readContract({ address, abi, functionName: 'refillRate' }).catch(() => undefined); // only a limit has one
        if (rate === undefined || rate === capacity / 86_400n) continue;
        await n.client.waitForTransactionReceipt({ hash: await n.rpc('eth_sendTransaction', { from: deployment.deployer, to: address, data: encodeFunctionData({ abi, functionName: 'setRefillRate', args: [capacity] }) }) });
        console.log(`${id}: a limit on ${n.name} is not live yet; set it on the fork`);
      }
    }
  }
  await Promise.all(forked.map(async (n) => { await n.rpc('evm_increaseTime', 86_400); await n.rpc('evm_mine'); }));

  const a = await person();
  await test('there and back, with a reload on the way', a, async ({ page, sent }) => {
    await holds(page, '10');
    await amount(page, '1.5');
    await see(page, 'You receive 1.5 qETH');
    await fees(page);
    await shot(page, 'form');
    const facts = await page.locator('.facts').innerText();
    const fee = await deliveryFee(sepolia, qms, a);
    assert.ok(fee > 0n, 'no delivery fee');
    // Shown cut to five decimals, never more than it is.
    const shownFee = /Delivery fee\s*([\d.]+) SepoliaETH/.exec(facts)?.[1];
    assert.equal(shownFee, formatEther(fee).replace(/(\.\d{0,5})\d*$/, '$1').replace(/\.?0+$/, ''), `delivery fee on screen: ${facts}`);
    const vault = await coins(sepolia, sepolia.router);
    await press(page, 'Bridge');
    await see(page, 'Transfer on its way');
    const tx = await sepolia.client.getTransaction({ hash: sent[0]! });
    assert.equal(tx.to?.toLowerCase(), sepolia.router.toLowerCase());
    assert.equal(tx.value, parseEther('1.5') + fee + fee / 10n, 'the amount, the delivery fee and 10% of it in case the price rises');
    assert.ok(tx.gas > 450_000n, `the gas limit ${tx.gas} is too small for a message that opens a new Merkle branch`);
    const shown = /(?:about |<)([\d.]+) SepoliaETH/.exec(facts)?.[1];
    const paid = await sepolia.client.waitForTransactionReceipt({ hash: sent[0]! });
    assert.equal(await spent(sepolia, sent[0]!, a), parseEther('1.5') + fee + paid.gasUsed * paid.effectiveGasPrice, 'the extra 10% did not come back');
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
    await verified(page);
    assert.ok(text(await page.locator('.passport').innerText()).includes('1.5 qETH'), 'the amount is not on the passport');
    assert.equal(await page.locator('.pp-toast').count(), 0, 'a note for a card that is in sight');
    arrivedThere = sent[0]!;
    assert.equal(await qeth(a), parseEther('1.5'));
    assert.equal(await coins(sepolia, sepolia.router) - vault, parseEther('1.5'));
    await shot(page, 'arrived');
    await press(page, 'Show qETH in my wallet');
    await see(page, 'qETH added to your wallet');
    const asset = await page.evaluate(() => (window as any).fake.state.asset);
    assert.equal(asset.options.address.toLowerCase(), qms.router.toLowerCase());

    await press(page, 'New transfer');
    assert.equal(await page.locator('.transfers').count(), 0, 'a finished transfer stays in the list');
    // The wallet goes back to Sepolia, so Bridge has to ask it for QMS Testnet before sending.
    await page.evaluate((id) => { const f = (window as any).fake; f.state.chain = id; f.save(); f.emit('chainChanged', id); }, sepolia.id);
    await reverse(page);
    await holds(page, '1.5');
    await page.getByRole('button', { name: 'Max' }).click();
    assert.equal(await page.inputValue('#amount'), '1.5');
    await amount(page, '0.4');
    await fees(page);
    const before = await coins(sepolia, a);
    const feeBack = await deliveryFee(qms, sepolia, a);
    await press(page, 'Bridge');
    await see(page, 'Signing and delivering');
    // Away from the card, the arrival is told in a note.
    await page.evaluate(() => document.getElementById('about')!.scrollIntoView());
    await page.waitForFunction(() => document.querySelector('main .card')!.getBoundingClientRect().bottom < 0);
    const asked = await page.evaluate(() => (window as any).fake.state.calls.map((call: any) => call.method + (call.method === 'wallet_switchEthereumChain' ? call.params[0].chainId : '')));
    assert.ok(asked.lastIndexOf(`wallet_switchEthereumChain${qms.id}`) < asked.lastIndexOf('eth_sendTransaction') && asked.includes(`wallet_switchEthereumChain${qms.id}`), `asked in this order: ${asked}`);
    const back = await qms.client.waitForTransactionReceipt({ hash: sent[1]! });
    assert.equal(await spent(qms, sent[1]!, a), feeBack + back.gasUsed * back.effectiveGasPrice, 'paid in QMS: the delivery fee and the network fee');
    await deliver(qms, sepolia, sent[1]!);
    const note = page.locator('.pp-toast');
    await note.waitFor();
    assert.equal(text(await note.innerText()), '0.4 SepoliaETH arrived on Sepolia Its transfer passport is ready View ×');
    await shot(page, 'note');
    await note.getByRole('button', { name: 'View' }).click();
    await page.waitForFunction(() => { const r = document.querySelector('main .card')!.getBoundingClientRect(); return r.top >= 0 && r.top < innerHeight / 2; });
    assert.equal(await note.count(), 0);
    await verified(page);
    assert.ok(text(await page.locator('.passport').innerText()).includes('0.4 SepoliaETH Arrived on Sepolia'), 'the amount received is not on the passport');
    // The data behind the checks unrolls, and the buttons below it glide down and up again.
    await stillness(page);
    const data = () => ([...document.querySelectorAll('.pp-tools button')].find((button) => /the data/.test(button.textContent!)) as HTMLElement).click();
    for (const way of ['open', 'closed']) assert.deepEqual(jumps(await steps(page, data, { height: ['main .card', 'height'], button: ['main .submit', 'top'] }), { height: 100, button: 50 }), [], way);
    // The way back begins at QMS Testnet, so that is on the left: on the passport and in the colors behind it.
    assert.equal(text(await page.locator('.pp-lane').innerText()), 'QMS Testnet Sepolia');
    const { left, right } = await colors(page);
    assert.ok(right > left + 0.3, `the colors do not follow the way back: ${left}, ${right}`);
    await shot(page, 'passport');
    assert.equal(await coins(sepolia, a) - before, parseEther('0.4'));
    assert.equal(await qeth(a), parseEther('1.1'));
  });
  holder = a;

  const q = await person('1', '20');
  await test('QMS there and back: locked on QMS Testnet, minted as qQMS on Sepolia', q, async ({ page, sent }) => {
    await holds(page, '1');
    await choose(page, 'qQMS'); // at the Sepolia end; the other tests choose at the QMS Testnet end
    assert.equal(text(await endOf(page, 'qms').locator('.pick .name').innerText()), 'QMS QMS Testnet');
    assert.equal(await endOf(page, 'sepolia').locator('.pick use').getAttribute('href'), '#qqms');
    await see(page, '1 qQMS = 1 QMS');
    await holds(page, '0'); // qQMS on Sepolia
    await reverse(page);
    await holds(page, '20');
    assert.equal(await page.locator('#unit').innerText(), 'QMS');
    await amount(page, '2');
    await see(page, 'You receive 2 qQMS');
    await fees(page);
    const facts = text(await page.locator('.facts').innerText());
    assert.match(facts, /Network fee (about [\d.]+|<0\.00001) QMS Delivery fee (<0\.00001|[\d.]+) QMS/, `fees on screen: ${facts}`);
    const fee = await deliveryFee(qms, sepolia, q, qmsRoute.qmstestnet);
    const vault = await coins(qms, qmsRoute.qmstestnet);
    await shot(page, 'qms-form');
    await press(page, 'Bridge');
    await see(page, 'Transfer on its way');
    // The wallet was on Sepolia: Bridge asked it for QMS Testnet before sending.
    const asked = await page.evaluate(() => (window as any).fake.state.calls.map((call: any) => call.method + (call.method === 'wallet_switchEthereumChain' ? call.params[0].chainId : '')));
    assert.ok(asked.lastIndexOf(`wallet_switchEthereumChain${qms.id}`) < asked.lastIndexOf('eth_sendTransaction') && asked.includes(`wallet_switchEthereumChain${qms.id}`), `asked in this order: ${asked}`);
    const tx = await qms.client.getTransaction({ hash: sent[0]! });
    assert.equal(tx.to?.toLowerCase(), qmsRoute.qmstestnet.toLowerCase(), 'not sent to the QMS vault');
    assert.equal(tx.value, parseEther('2') + fee + fee / 10n, 'the amount, the delivery fee and 10% of it');
    const paid = await qms.client.waitForTransactionReceipt({ hash: sent[0]! });
    assert.equal(paid.status, 'success');
    assert.equal(await spent(qms, sent[0]!, q), parseEther('2') + fee + paid.gasUsed * paid.effectiveGasPrice, 'the extra 10% did not come back');
    assert.equal(await coins(qms, qmsRoute.qmstestnet) - vault, parseEther('2'), 'not locked in the vault');
    assert.ok(tx.input.includes(pad(q).slice(2).toLowerCase()), 'the recipient is not the sender');
    assert.equal(text(await page.locator('.status .sum').innerText()), '2 QMS');
    await see(page, 'Signing and delivering');
    await deliver(qms, sepolia, sent[0]!);
    await verified(page);
    assert.ok(text(await page.locator('.passport').innerText()).includes('2 qQMS Arrived on Sepolia'), 'the amount received is not on the passport');
    assert.equal(await qqms(q), parseEther('2'));
    qmsArrived = sent[0]!;
    await shot(page, 'qms-arrived');
    await press(page, 'Show qQMS in my wallet');
    await see(page, 'qQMS added to your wallet');
    const added = await page.evaluate(() => (window as any).fake.state);
    assert.equal(added.asset.options.address.toLowerCase(), qmsRoute.sepolia.toLowerCase());
    assert.equal(added.asset.options.symbol, 'qQMS');
    assert.equal(added.chain, sepolia.id, 'the token was added on another network');
    await fitsOnScreen(page); // with two buttons under it

    await press(page, 'New transfer');
    await see(page, '1 QMS = 1 qQMS'); // the choice and the direction are kept
    await reverse(page);
    await holds(page, '2');
    await page.getByRole('button', { name: 'Max' }).click();
    assert.equal(await page.inputValue('#amount'), '2', 'a token of the bridge can be sent in full');
    await amount(page, '0.5');
    await fees(page);
    const feeBack = await deliveryFee(sepolia, qms, q, qmsRoute.sepolia);
    const [before, vaultBefore] = await Promise.all([coins(qms, q), coins(qms, qmsRoute.qmstestnet)]);
    await press(page, 'Bridge');
    await see(page, 'Transfer on its way');
    const burn = await sepolia.client.getTransaction({ hash: sent[1]! });
    assert.equal(burn.to?.toLowerCase(), qmsRoute.sepolia.toLowerCase(), 'not sent to qQMS');
    assert.equal(burn.value, feeBack + feeBack / 10n, 'only the delivery fee travels as value');
    const back = await sepolia.client.waitForTransactionReceipt({ hash: sent[1]! });
    assert.equal(await spent(sepolia, sent[1]!, q), feeBack + back.gasUsed * back.effectiveGasPrice, 'paid in SepoliaETH: the delivery fee and the network fee');
    assert.equal(await qqms(q), parseEther('1.5'), 'not burned');
    await see(page, 'Signing and delivering');
    await page.evaluate(() => document.getElementById('about')!.scrollIntoView());
    await page.waitForFunction(() => document.querySelector('main .card')!.getBoundingClientRect().bottom < 0);
    await deliver(sepolia, qms, sent[1]!);
    const note = page.locator('.pp-toast');
    await note.waitFor();
    assert.equal(text(await note.innerText()), '0.5 QMS arrived on QMS Testnet Its transfer passport is ready View ×');
    await note.getByRole('button', { name: 'View' }).click();
    await verified(page);
    assert.ok(text(await page.locator('.passport').innerText()).includes('0.5 QMS Arrived on QMS Testnet'));
    assert.equal(await page.locator('.submit', { hasText: 'in my wallet' }).count(), 0, 'QMS is a coin, not a token to add');
    await fitsOnScreen(page);
    assert.equal(await page.locator('.pp-tools a', { hasText: 'Limits' }).getAttribute('href'), '/docs#passport');
    assert.equal(await coins(qms, q) - before, parseEther('0.5'));
    assert.equal(vaultBefore - await coins(qms, qmsRoute.qmstestnet), parseEther('0.5'), 'not paid out of the vault');
  });

  // The vault pays the coin out on arrival. If it holds less, the transfer would wait on QMS Testnet, so it is not sent.
  if (qmsArrived !== '0x') await test('QMS that its vault cannot pay out is not sent', q, async ({ page, sent }) => {
    const held = await coins(qms, qmsRoute.qmstestnet);
    await qms.rpc('anvil_setBalance', qmsRoute.qmstestnet, toHex(parseEther('0.1')));
    try {
      await choose(page, 'QMS');
      await holds(page, '1.5'); // qQMS
      await amount(page, '1');
      await fees(page);
      await press(page, 'Bridge');
      await see(page, 'QMS Testnet cannot pay this amount to your wallet right now');
      assert.equal(sent.length, 0);
    } finally { await qms.rpc('anvil_setBalance', qmsRoute.qmstestnet, toHex(held)); }
  });

  const [declined, maxed, poor, contract, delegated, broke, tenth, qmsMaxed, qmsLimit] = await Promise.all([
    person(), person('0.05'), person('10', '0'), person(), person(), person(), person('2000'), person('1', '0.05'), person('1', '600'),
  ]);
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
      await holds(page, '0.1');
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
    test('an ordinary account with EIP-7702 is accepted', delegated, async ({ page, sent }) => {
      await amount(page, '0.1');
      await press(page, 'Bridge');
      await see(page, 'Sent on Sepolia');
      waitingThere = sent[0]!;
    }),
    test('a transaction that fails on chain is reported', broke, async ({ page, change }) => {
      change((tx) => ({ ...tx, gas: toHex(60_000) }));
      await amount(page, '0.1');
      await press(page, 'Bridge');
      await see(page, 'Failed on Sepolia');
      await shot(page, 'failed');
    }),
    test('the limit shows what is left, read from the chain', tenth, async ({ page }) => {
      await amount(page, '1500');
      await page.locator('#note', { hasText: /^(You can send up to 999\.99999 SepoliaETH per day|Only 99\d(\.\d+)? SepoliaETH can be sent right now\. The daily limit refills over 24 hours)$/ }).waitFor();
      await shot(page, 'limit');
      assert.ok(await page.locator('.submit').isDisabled());
    }),
    test('Max on QMS leaves enough for the fees', qmsMaxed, async ({ page, sent }) => {
      await choose(page, 'QMS');
      await reverse(page);
      await holds(page, '0.05');
      await page.getByRole('button', { name: 'Max' }).click();
      const value = parseEther(await page.inputValue('#amount'));
      assert.ok(value > parseEther('0.04') && value < parseEther('0.05'), String(value));
      await press(page, 'Bridge');
      await see(page, 'Sent on QMS Testnet');
      assert.equal((await qms.client.getTransactionReceipt({ hash: sent[0]! })).status, 'success');
      await press(page, 'New transfer');
      await amount(page, '0.049999');
      await see(page, 'You do not have enough QMS');
    }),
    test('QMS has its own daily limit, read from the chain', qmsLimit, async ({ page }) => {
      await choose(page, 'QMS');
      await reverse(page);
      await holds(page, '600');
      await amount(page, '550');
      await page.locator('#note', { hasText: /^(You can send up to 499\.99999 QMS per day|Only 49\d(\.\d+)? QMS can be sent right now\. The daily limit refills over 24 hours)$/ }).waitFor();
      assert.ok(await page.locator('.submit').isDisabled());
    }),
  ]);

  await test('the balance follows a transfer as soon as it is sent', await person(), async ({ page, sent }) => {
    await holds(page, '10');
    const reverse = () => page.getByRole('button', { name: 'Reverse direction' }).click();
    await reverse();
    await holds(page, '0'); // qETH, read once and kept by the page
    await reverse();
    await holds(page, '10');
    await amount(page, '1.5');
    await fees(page);
    await press(page, 'Bridge');
    await see(page, 'Transfer on its way');
    await sepolia.client.waitForTransactionReceipt({ hash: sent[0]! });
    // Measured before the fix: the old balance, and its Max, for 11 s after the block.
    await press(page, 'New transfer');
    await page.waitForFunction(() => /^Balance 8\.\d/.test(document.querySelector('.balance')?.textContent ?? ''), null, { timeout: 3_000 });
    await deliver(sepolia, qms, sent[0]!);
    await page.locator('.pp-toast').waitFor();
    await page.waitForTimeout(1000);
    await page.evaluate(() => {
      (window as any).seenBalances = [];
      new MutationObserver(() => { const t = document.querySelector('.balance')?.textContent; const seen = (window as any).seenBalances; if (t && seen.at(-1) !== t) seen.push(t); })
        .observe(document.body, { subtree: true, childList: true, characterData: true });
    });
    await reverse();
    await page.waitForFunction(() => /^Balance 1\.5/.test(document.querySelector('.balance')?.textContent ?? ''));
    // Measured before the fix: "Balance 0" first.
    const seen: string[] = await page.evaluate(() => (window as any).seenBalances);
    assert.ok(seen.every((t) => /^Balance (1\.5|…)/.test(t)), `reversing showed an old balance: ${seen}`);
  });

  await test('a passport link checks the transfer for anyone, and wrong links are explained', a, async ({ page }) => {
    const open = async (query: string) => { await page.goto(`http://localhost:${PORT}/passport${query}`); };
    await open(`?from=sepolia&tx=${arrivedThere}`);
    await verified(page);
    assert.ok(text(await page.locator('.passport').innerText()).includes('1.5 qETH'));
    if (qmsArrived !== '0x') {
      await open(`?from=qms&tx=${qmsArrived}`);
      await verified(page);
      assert.ok(text(await page.locator('.passport').innerText()).includes('2 qQMS Arrived on Sepolia'));
    }
    await open(`?from=sepolia&tx=0x${'0'.repeat(64)}`);
    await see(page, 'No transaction with this hash on Sepolia');
    await page.getByRole('button', { name: 'Try again' }).waitFor();
    await open(`?from=qms&tx=${arrivedThere}`);
    await see(page, 'No transaction with this hash on QMS Testnet');
    await open('?from=sepolia');
    await see(page, 'This passport link is not complete');
    await open('');
    await see(page, 'Open a transfer from the bridge');
    const plain = await sepolia.rpc('eth_sendTransaction', { from: a, to: a, value: '0x1' }) as Hash;
    await sepolia.client.waitForTransactionReceipt({ hash: plain });
    await open(`?from=sepolia&tx=${plain}`);
    await see(page, 'No transfer of the bridge was sent in this transaction on Sepolia');
    await open(`?from=sepolia&tx=${waitingThere}`);
    await see(page, 'This transfer has not arrived on QMS Testnet yet');
  });

  // Sent above by an account with EIP-7702, and delivered only now.
  if (waitingThere !== '0x') await test('a transfer that arrives while Swap is open is told there, and opens as its passport', delegated, async ({ page }) => {
    await page.evaluate(([tx, account]) => {
      localStorage.setItem('quoridge.transfers', JSON.stringify([{ id: tx, hash: tx, asset: 'ETH', from: 'sepolia', amount: '100000000000000000', account, sentAt: Date.now() }]));
      location.hash = '#swap';
    }, [waitingThere, delegated]);
    await page.reload();
    const mode = (name: string) => page.locator('.modes [aria-pressed="true"]', { hasText: name });
    await mode('Swap').waitFor();
    assert.equal(await page.locator('.transfers').count(), 0, 'a transfer in the list of swaps');
    await deliver(sepolia, qms, waitingThere);
    await page.locator('.pp-toast', { hasText: '0.1 qETH arrived on QMS Testnet' }).getByRole('button', { name: 'View' }).click();
    await verified(page);
    await press(page, 'New transfer');
    await mode('Bridge').waitFor();
    assert.equal(new URL(page.url()).hash, '');
  });

  await test('an open passport does not start again when the list changes, also on a slow connection', a, async ({ page }) => {
    await page.route(/\/assets\/passport-.*\.js$/, async (route) => { await new Promise((r) => setTimeout(r, 1500)); await route.continue(); });
    await page.evaluate(([tx, account]) => localStorage.setItem('quoridge.transfers', JSON.stringify([{ id: tx, hash: tx, from: 'sepolia', amount: '1500000000000000000', account, sentAt: Date.now() - 60_000, result: 'arrived' }])), [arrivedThere, a]);
    await page.reload();
    await page.locator('.transfers button', { hasText: 'Arrived' }).click();
    await verified(page);
    await page.evaluate(() => { (document.querySelector('.pp-seal') as HTMLElement).dataset.first = '1'; });
    await page.evaluate(() => {
      const list = JSON.parse(localStorage.getItem('quoridge.transfers')!);
      list.push({ ...list[0], id: `0x${'1'.repeat(64)}`, hash: `0x${'1'.repeat(64)}`, result: 'failed' });
      localStorage.setItem('quoridge.transfers', JSON.stringify(list));
      dispatchEvent(new StorageEvent('storage', { key: 'quoridge.transfers' }));
    });
    await page.waitForTimeout(3000);
    assert.equal(await page.evaluate(() => (document.querySelector('.pp-seal') as HTMLElement | null)?.dataset.first), '1', 'the passport started its checks again');
  });

  await test('an arrival in the list opens straight as its passport, without the plain card first', a, async ({ page }) => {
    // Stored as the page did before there was a choice of asset: no asset, which means SepoliaETH. One with an asset the page
    // does not know is left out.
    await page.evaluate(([tx, account]) => localStorage.setItem('quoridge.transfers', JSON.stringify([
      { id: tx, hash: tx, from: 'sepolia', amount: '1500000000000000000', account, sentAt: Date.now() - 60_000, result: 'arrived' },
      { id: `0x${'2'.repeat(64)}`, hash: `0x${'2'.repeat(64)}`, asset: 'tUSD', from: 'sepolia', amount: '1', account, sentAt: Date.now() - 60_000 },
    ])), [arrivedThere, a]);
    const loaded = page.waitForResponse(/\/assets\/passport-.*\.js$/, { timeout: 10_000 });
    await page.reload();
    await loaded; // while the page is idle, with no pointer or focus on the entry
    await page.evaluate(() => {
      new MutationObserver(() => { if (document.querySelector('.status h1')?.textContent === 'Transfer complete') document.body.dataset.plain = '1'; })
        .observe(document.body, { subtree: true, childList: true, characterData: true });
    });
    assert.deepEqual((await page.locator('.transfers button').allInnerTexts()).map(text), ['1.5 SepoliaETH Arrived']);
    await page.locator('.transfers button', { hasText: 'Arrived' }).dispatchEvent('click');
    await verified(page);
    assert.equal(await page.evaluate(() => document.body.dataset.plain), undefined, 'the plain card showed before the passport');
  });

  // The passport's own checks, run here against the forks, with the delivery changed in ways an attacker or a broken RPC could.
  if (!process.env.ONLY || arrivedThere !== '0x') try { // needs the transfer of the first test
    count++;
    const keys = JSON.parse(readFileSync(`${dir}/pq-public-keys.json`, 'utf8'));
    Object.assign(globalThis, {
      __BRIDGE__: {
        rpcUrls: { sepolia: [sepolia.url], qms: [qms.url] }, confirmations: chains.sepolia.finality,
        contracts: {
          mailbox: { sepolia: sepolia.mailbox, qms: qms.mailbox },
          routers: { ETH: { sepolia: sepolia.router, qms: qms.router }, QMS: { sepolia: qmsRoute.sepolia, qms: qmsRoute.qmstestnet } },
        },
      },
      __PASSPORT__: {
        keys: { sepolia: keys.sepolia, qms: keys.qmstestnet },
        routes: { sepolia: deployment.routes.sepolia, qms: deployment.routes.qmstestnet },
        routers: deployment.bridges.map((b) => ({ sepolia: b.routers.sepolia, qms: b.routers.qmstestnet })),
      },
    });
    const P = await import('../src/passport.ts');
    const d = await P.findDelivery('sepolia', arrivedThere);
    const results = async (x: typeof d) => Promise.all([P.checkEcdsa, P.checkMlDsa, P.checkOrigin, P.checkAccepted].map((check) => check(x).then((r) => r.ok)));
    const flip = (h: Hex, at: number) => { const b = Buffer.from(h.slice(2), 'hex'); b[at]! ^= 1; return bytesToHex(b); };
    const changed = (type: number, change: (m: Hex) => Hex) => ({ ...d, modules: d.modules.map((m) => (m.type === type ? { ...m, metadata: change(m.metadata) } : m)) });
    assert.deepEqual(await results(d), [true, true, true, true], 'the real delivery');
    assert.deepEqual(d.symbols, ['SepoliaETH', 'qETH']);
    if (qmsArrived !== '0x') {
      const fromQms = await P.findDelivery('qms', qmsArrived);
      assert.deepEqual(fromQms.symbols, ['QMS', 'qQMS']);
      assert.equal(fromQms.amount, parseEther('2'));
      assert.deepEqual(await results(fromQms), [true, true, true, true], 'the real delivery of QMS');
    }
    assert.deepEqual(await results(changed(5, (m) => flip(m, 78))), [false, true, true, true], 'one ECDSA signature changed');
    assert.deepEqual(await results(changed(7, (m) => flip(m, size(m) - 200))), [true, false, true, true], 'one ML-DSA-44 signature changed');
    assert.deepEqual(await results({ ...d, id: flip(d.id, 5) }), [false, false, true, false], 'another message');
    assert.deepEqual(await results({ ...d, needed: 3 }), [true, true, true, false], 'a module that was not required');
    assert.equal((await P.checkOrigin({ ...d, origin: { ...d.origin, block: d.origin.block + 10_000n } })).detail, '0 blocks deep now; the signers wait for 8');
    // Data that cannot be right is a failed check, not one the network did not answer.
    const failure = (message: string) => (e: unknown) => e instanceof P.Explained && e.message === message;
    const [indexes, signatures] = decodeAbiParameters([{ type: 'uint256[]' }, { type: 'bytes[]' }], d.modules.find((m) => m.type === 7)!.metadata);
    await assert.rejects(P.checkMlDsa(changed(7, () => encodeAbiParameters([{ type: 'uint256[]' }, { type: 'bytes[]' }], [[indexes[0]!, 9n], signatures]))),
      failure('A post-quantum signature names a signer the module does not have'));
    await assert.rejects(P.checkMlDsa(changed(7, () => '0x1234')), failure('The post-quantum signatures are not in the delivery'));
    await assert.rejects(P.checkEcdsa(changed(5, () => '0x1234')), failure('The classical signatures are not in the delivery'));
    await assert.rejects(P.checkMlDsa({ ...d, modules: d.modules.map((m) => (m.type === 7 ? { ...m, address: qms.router } : m)) }),
      failure('The post-quantum module is not the one the bridge deployed'));
    const passport = (globalThis as any).__PASSPORT__;
    passport.keys.sepolia = [keys.sepolia[1], keys.sepolia[0], keys.sepolia[2]];
    assert.equal((await P.checkMlDsa(d)).ok, false, 'keys the contract does not hold');
    passport.keys.sepolia = keys.sepolia;
    await assert.rejects(P.findDelivery('sepolia', `0x${'0'.repeat(64)}`), (e) => e instanceof P.Explained && e.message === 'No transaction with this hash on Sepolia');
    console.log('ok    the checks reject changed signatures, other keys and a message that was not delivered');
  } catch (error) {
    failed++;
    console.log(`FAIL  the checks reject changed signatures, other keys and a message that was not delivered\n      ${String(error).split('\n').slice(0, 8).join('\n      ')}`);
  }

  // A forged passport. A stranger sends a message through the bridge's Mailbox to a contract of their own. That contract
  // names a security module that accepts everything and reports made-up checks: one validator, the stranger, and a
  // post-quantum module that lists the real keys but returns the attestation of the transfer above. The stranger delivers
  // it and replays that transfer's real ML-DSA-44 signatures. The bridge never signed this message.
  if (!process.env.ONLY || arrivedThere !== '0x') try {
    count++;
    const P = await import('../src/passport.ts');
    const real = await P.findDelivery('sepolia', arrivedThere);
    const pq = real.modules.find((m) => m.type === 7)!;
    const [indexes, signatures] = decodeAbiParameters([{ type: 'uint256[]' }, { type: 'bytes[]' }], pq.metadata);
    const signed = await qms.client.readContract({ address: pq.address, abi, functionName: 'attestation', args: [Number(qms.id), real.id] });
    const keys = await qms.client.readContract({ address: pq.address, abi, functionName: 'preparedKeys' });
    const stranger = await person();
    const validator = privateKeyToAccount(generatePrivateKey());
    const create = async (n: Net, name: string, args: unknown[] = []) => {
      const { abi: contractAbi, bytecode } = JSON.parse(readFileSync(new URL(`../../contracts/out/PassportForgery.sol/${name}.json`, import.meta.url), 'utf8'));
      const hash = await n.rpc('eth_sendTransaction', { from: stranger, data: encodeDeployData({ abi: contractAbi, bytecode: bytecode.object, args }) }) as Hash;
      return (await n.client.waitForTransactionReceipt({ hash })).contractAddress!;
    };
    const blank = await create(qms, 'FakeNullModule');
    const modules = [await create(qms, 'FakeMultisig', [validator.address]), await create(qms, 'FakePqModule', [signed, keys]), blank, blank];
    const recipient = await create(qms, 'FakeRecipient', [await create(qms, 'FakeAggregation', [modules])]);
    const body = concatHex([pad(stranger), numberToHex(parseEther('1000'), { size: 32 })]);
    const hash = await sepolia.rpc('eth_sendTransaction', {
      from: stranger, to: sepolia.mailbox, data: encodeFunctionData({ abi, functionName: 'dispatch', args: [Number(qms.id), pad(recipient), body] }),
    }) as Hash;
    const message = parseEventLogs({ abi: dispatchAbi, logs: (await sepolia.client.waitForTransactionReceipt({ hash })).logs })[0]!.args.message;
    const { id } = parseMessage(message);
    // The made-up validator signs a checkpoint the way the passport computes it.
    const hook = pad(sepolia.hook), root = keccak256('0x01'), index = 0;
    const domainHash = keccak256(encodePacked(['uint32', 'bytes32', 'string'], [Number(sepolia.id), hook, 'HYPERLANE']));
    const digest = keccak256(encodePacked(['bytes32', 'bytes32', 'uint32', 'bytes32'], [domainHash, root, index, id]));
    const parts: Hex[] = [
      concatHex([hook, root, numberToHex(index, { size: 4 }), await validator.signMessage({ message: { raw: digest } })]),
      encodeAbiParameters([{ type: 'uint256[]' }, { type: 'bytes[]' }], [indexes, signatures]), '0x', '0x',
    ];
    let at = parts.length * 8;
    const ranges = parts.map((part) => { const range = concatHex([numberToHex(at, { size: 4 }), numberToHex(at + size(part), { size: 4 })]); at += size(part); return range; });
    const delivered = await qms.rpc('eth_sendTransaction', {
      from: stranger, to: qms.mailbox, data: encodeFunctionData({ abi, functionName: 'process', args: [concatHex([...ranges, ...parts]), message] }), gas: toHex(3_000_000),
    }) as Hash;
    assert.equal((await qms.client.waitForTransactionReceipt({ hash: delivered })).status, 'success', 'test setup: the stranger could not deliver');
    await sepolia.rpc('anvil_mine', toHex(10)); // deep enough on Sepolia
    const verdict = await P.findDelivery('sepolia', hash).then(
      (x) => Promise.all([P.checkEcdsa, P.checkMlDsa, P.checkOrigin, P.checkAccepted].map((check) => check(x).then((r) => r.ok, (e) => String(e)))),
      (e) => e,
    );
    assert.ok(verdict instanceof P.Explained, `the passport checks of a message the bridge never signed: ${JSON.stringify(verdict)}`);
    assert.equal(verdict.message, 'No transfer of the bridge was sent in this transaction on Sepolia');
    console.log(`ok    a message the bridge never signed gets no passport: "${verdict.message}"`);
  } catch (error) {
    failed++;
    console.log(`FAIL  a message the bridge never signed gets no passport\n      ${String(error).split('\n').slice(0, 8).join('\n      ')}`);
  }

  // Transactions wait while no blocks are made, as on a busy network.
  let held = 2;
  const replaced = async () => { if (!--held) await mine(true); };
  const people = [await person(), await person()] as const;
  await Promise.all(([['a transfer sped up in the wallet is still followed', true], ['a transfer cancelled in the wallet is reported', false]] as const).map(([name, speedUp], i) => {
    const who = people[i]!;
    return test(name, who, async ({ page, sent }) => {
      await amount(page, '0.2');
      await fees(page);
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
      // As if nobody had looked for a quarter of an hour.
      await page.evaluate(() => { const l = JSON.parse(localStorage.getItem('quoridge.transfers')!); l[0].sentAt -= 900_000; localStorage.setItem('quoridge.transfers', JSON.stringify(l)); });
      await page.reload();
      await page.locator('.transfers button').click();
      await see(page, speedUp ? 'Sent on Sepolia' : 'Cancelled on Sepolia');
      if (speedUp) assert.notEqual(await page.evaluate(() => JSON.parse(localStorage.getItem('quoridge.transfers')!)[0].hash), sent[0]);
    });
  }));

  await test('a transfer the network does not know can be taken off the list, and one of another account says whose it is', await person(), async ({ page }) => {
    await page.evaluate(() => {
      const [a, b] = ['1', '2'].map((n) => `0x${n.padStart(64, '0')}`);
      const more = { asset: 'ETH', from: 'sepolia', amount: '100000000000000000', account: '0x00000000000000000000000000000000000000b2', sentAt: Date.now() - 3_600_000 };
      localStorage.setItem('quoridge.transfers', JSON.stringify([null, { ...more, id: a, hash: a, nonce: 0 }, { ...more, id: b, hash: b, result: 'failed' }]));
    });
    await page.reload();
    const entries = page.locator('.transfers button');
    await entries.first().filter({ hasText: /^0\.1 SepoliaETH from 0x0000…00b2\s*On its way$/ }).click();
    await see(page, 'Sepolia has not included it yet. You can speed it up or cancel it in your wallet');
    await press(page, 'Remove from the list');
    await entries.first().filter({ hasText: 'Failed' }).waitFor();
    assert.equal(await entries.count(), 1);
  });

  const module = await qms.client.readContract({ address: qms.router, abi, functionName: 'interchainSecurityModule' });
  const [modules] = await qms.client.readContract({ address: module, abi, functionName: 'modulesAndThreshold', args: ['0x'] });
  const pausable = (await Promise.all(modules.map((address) => qms.client.readContract({ address, abi, functionName: 'paused' }).then(() => address, () => undefined)))).find(Boolean)!;
  await test('a pause that begins after the page was opened stops the transfer', await person(), async ({ page, sent }) => {
    await amount(page, '0.1');
    await fees(page);
    const owner = await qms.client.readContract({ address: pausable, abi, functionName: 'owner' });
    await qms.rpc('anvil_setBalance', owner, toHex(parseEther('1')));
    const hash = await qms.rpc('eth_sendTransaction', { from: owner, to: pausable, data: '0x8456cb59' as Hex }) as Hash;
    await qms.client.waitForTransactionReceipt({ hash });
    await press(page, 'Bridge').catch(() => {}); // the form may have noticed already
    await see(page, 'The bridge is paused');
    assert.equal(sent.length, 0);
    // Each asset has its own emergency stop: QMS still goes.
    await choose(page, 'QMS');
    await reverse(page);
    await holds(page, '1');
    await amount(page, '0.1');
    await see(page, 'You receive 0.1 qQMS');
    await page.locator('.submit:enabled', { hasText: 'Bridge' }).waitFor();
  });
} finally {
  await browser.close();
  for (const child of children) child.kill('SIGTERM');
}
console.log(`${count - failed}/${count} passed in ${Math.round((Date.now() - begin) / 1000)} s`);
process.exit(failed ? 1 : 0);
