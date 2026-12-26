// Changes the daily limits with testnet-limits.ts on local copies (forks) of both networks, against the
// deployed contracts, and then uses and attacks the bridge with the new limits. Sends nothing to the real
// networks and does not need the live services: this file signs with the bridge's own keys.
// Usage: node attester/test/limits.ts [Sepolia transaction of an ETH transfer that waits for the limit]
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  bytesToHex, concatHex, createPublicClient, encodeAbiParameters, encodeFunctionData, encodePacked, erc20Abi, formatEther, hexToBytes, http,
  keccak256, numberToHex, pad, parseAbi, parseEther, parseEventLogs, size, toHex, type Address, type Hash, type Hex,
} from 'viem';
import { generatePrivateKey, privateKeyToAccount, privateKeyToAddress } from 'viem/accounts';
import { ml_dsa44 } from '@noble/post-quantum/ml-dsa.js';
import { asset } from '../src/assets.ts';
import { pqKeyFromSeed, readSecretFile } from '../src/keys.ts';
import { dispatchAbi, parseMessage } from '../src/message.ts';
import { chains, coreAddress, dir, keyFile, names, other, pairs, readDeployment, registry, root, type ChainName } from '../src/testnet.ts';

const abi = parseAbi([
  'function hook() view returns (address)', 'function hooks(bytes) view returns (address[])', 'function hookType() view returns (uint8)',
  'function interchainSecurityModule() view returns (address)', 'function modulesAndThreshold(bytes) view returns (address[], uint8)',
  'function moduleType() view returns (uint8)', 'function validatorsAndThreshold(bytes) view returns (address[], uint8)',
  'function attestation(uint32, bytes32) view returns (bytes)', 'function latestCheckpoint() view returns (bytes32, uint32)',
  'function owner() view returns (address)', 'function transferOwnership(address)', 'function pause()', 'function unpause()', 'function paused() view returns (bool)',
  'function DURATION() view returns (uint256)', 'function refillRate() view returns (uint256)', 'function filledLevel() view returns (uint256)',
  'function lastUpdated() view returns (uint256)', 'function calculateCurrentLevel() view returns (uint256)', 'function setRefillRate(uint256) returns (uint256)',
  'function process(bytes,bytes) payable', 'function delivered(bytes32) view returns (bool)',
  'function transferRemote(uint32,bytes32,uint256) payable returns (bytes32)',
  'function quoteTransferRemote(uint32,bytes32,uint256) view returns ((address token, uint256 amount)[])',
]);
const DAY = 86_400n;
const pass = (text: string) => console.log(`PASS  ${text}`);
const d = readDeployment();
const eth = d.bridges.find((b) => b.id === 'ETH')!.routers;
const target = (asset('ETH').dailyLimit * 10n ** 18n) / DAY;
assert.ok(asset('ETH').dailyLimit === 1000n, 'this file tests the change to 1000');

const children: ChildProcess[] = [];
const fork = (name: ChainName, port: number, rules: string) => {
  const url = `http://127.0.0.1:${port}`;
  children.push(spawn(`${homedir()}/.foundry/bin/anvil`, ['--fork-url', chains[name].rpcUrls[0]!, '--port', String(port), '--hardfork', rules,
    '--auto-impersonate', '--silent'], { stdio: 'inherit' }));
  const client = createPublicClient({ transport: http(url, { retryCount: 60, retryDelay: 300 }), pollingInterval: 200 });
  const rpc = (method: string, ...params: unknown[]): Promise<any> => client.request({ method, params } as any);
  const read = (address: Address, functionName: string, args: unknown[] = []): Promise<any> => client.readContract({ address, abi, functionName, args } as any);
  const simulate = (from: Address, address: Address, functionName: string, args: unknown[] = [], value = 0n) =>
    client.simulateContract({ account: from, address, abi, functionName, args, value } as any);
  const write = async (from: Address, address: Address, functionName: string, args: unknown[] = [], value = 0n) => {
    const hash = await rpc('eth_sendTransaction', { from, to: address, value: toHex(value), gas: toHex(12_000_000), data: encodeFunctionData({ abi, functionName, args } as any) }) as Hash;
    // Asked for directly: viem looks again only after a new block, and on a fork no other block follows.
    let receipt = await client.getTransactionReceipt({ hash }).catch(() => undefined);
    for (let i = 0; !receipt && i < 200; i++) { await new Promise((r) => setTimeout(r, 100)); receipt = await client.getTransactionReceipt({ hash }).catch(() => undefined); }
    assert.ok(receipt, `${functionName} is in no block after 20 seconds`);
    assert.equal(receipt.status, 'success', `${functionName} failed`);
    return receipt;
  };
  return { name, url, client, rpc, read, simulate, write };
};
const net = { sepolia: fork('sepolia', 8571, 'amsterdam'), qmstestnet: fork('qmstestnet', 8572, 'osaka') };
const refused = async (label: string, call: Promise<unknown>, reason: string) => {
  const error = await call.then(() => undefined, (e: Error) => e);
  assert.ok(error, `${label}: was accepted`);
  assert.ok(error.message.includes(reason), `${label}: wrong reason ${error.message.slice(0, 500)}`);
  pass(`refused: ${label} (${reason})`);
};
const person = async () => {
  const address = privateKeyToAddress(generatePrivateKey());
  for (const n of names) await net[n].rpc('anvil_setBalance', address, toHex(parseEther('5000')));
  return address;
};

interface Limit { chain: ChainName; id: string; side: 'sending' | 'receiving'; origin: ChainName; address: Address }
async function findLimits(): Promise<Limit[]> {
  const found: Limit[] = [];
  for (const b of d.bridges) for (const [origin, destination] of pairs) {
    const o = net[origin], t = net[destination];
    for (const h of await o.read(await o.read(b.routers[origin], 'hook'), 'hooks', ['0x']) as Address[]) {
      if (await o.read(h, 'hookType') === 10) found.push({ chain: origin, id: b.id, side: 'sending', origin, address: h });
    }
    const [modules] = await t.read(await t.read(b.routers[destination], 'interchainSecurityModule'), 'modulesAndThreshold', ['0x']);
    for (const m of modules) if (await t.read(m, 'DURATION').catch(() => 0n)) found.push({ chain: destination, id: b.id, side: 'receiving', origin, address: m });
  }
  return found;
}
const stateOf = (l: Limit) => Promise.all(['refillRate', 'filledLevel', 'lastUpdated', 'owner'].map((f) => net[l.chain].read(l.address, f))).then(String);

/** The proofs of a delivery. `without` leaves one out; `signers` lets fewer keys sign. */
async function metadata(origin: ChainName, message: Hex, o: { without?: 'ecdsa' | 'pq' | 'rate' | 'pause'; signers?: number[] } = {}): Promise<Hex> {
  const from = net[origin], to = net[other(origin)];
  const { id, origin: originDomain, destination } = parseMessage(message);
  const [modules] = await to.read(await to.read(eth[other(origin)], 'interchainSecurityModule'), 'modulesAndThreshold', [message]) as [Address[]];
  const keys = o.signers ?? [0, 1];
  const parts: (Hex | undefined)[] = [];
  for (const m of modules) {
    const type = await to.read(m, 'moduleType');
    if (type === 5) {
      const [validators] = await to.read(m, 'validatorsAndThreshold', [message]) as [Address[]];
      const hook = coreAddress(origin, 'merkleTreeHook');
      const [merkleRoot, index] = await from.read(hook, 'latestCheckpoint') as [Hex, number];
      const domainHash = keccak256(encodePacked(['uint32', 'bytes32', 'string'], [originDomain, pad(hook), 'HYPERLANE']));
      const raw = keccak256(encodePacked(['bytes32', 'bytes32', 'uint32', 'bytes32'], [domainHash, merkleRoot, index, id]));
      const order = (a: Address) => validators.findIndex((v) => v.toLowerCase() === a.toLowerCase());
      const signers = keys.map((i) => privateKeyToAccount(readSecretFile(keyFile('ecdsa', origin, i)))).sort((a, b) => order(a.address) - order(b.address));
      parts.push(o.without === 'ecdsa' ? undefined
        : concatHex([pad(hook), merkleRoot, numberToHex(index, { size: 4 }), ...await Promise.all(signers.map((s) => s.signMessage({ message: { raw } })))]));
    } else if (type === 7) {
      const signed = hexToBytes(await to.read(m, 'attestation', [destination, id]));
      parts.push(o.without === 'pq' ? undefined : encodeAbiParameters([{ type: 'uint256[]' }, { type: 'bytes[]' }], [keys.map(BigInt),
        keys.map((i) => bytesToHex(ml_dsa44.sign(signed, pqKeyFromSeed(hexToBytes(readSecretFile(keyFile('pq', origin, i)))).secretKey)))]));
    } else {
      const kind = await to.read(m, 'DURATION').then(() => 'rate', () => 'pause');
      parts.push(o.without === kind ? undefined : '0x');
    }
  }
  let at = modules.length * 8;
  const ranges = parts.map((p) => {
    if (p === undefined) return numberToHex(0, { size: 8 });
    const range = concatHex([numberToHex(at, { size: 4 }), numberToHex(at + size(p), { size: 4 })]);
    at += size(p);
    return range;
  });
  return concatHex([...ranges, ...parts.filter((p) => p !== undefined)]);
}
const mailbox = (n: ChainName) => coreAddress(n, 'mailbox');
const attempt = async (origin: ChainName, message: Hex, o?: Parameters<typeof metadata>[2]) =>
  net[other(origin)].simulate(helper, mailbox(other(origin)), 'process', [await metadata(origin, message, o), message]);
const deliver = async (origin: ChainName, message: Hex) => net[other(origin)].write(helper, mailbox(other(origin)), 'process', [await metadata(origin, message), message]);
const messageOf = async (n: ChainName, hash: Hash) => {
  const [log] = parseEventLogs({ abi: dispatchAbi, logs: (await net[n].client.getTransactionReceipt({ hash })).logs })
    .filter((l) => l.address.toLowerCase() === mailbox(n).toLowerCase());
  return log!.args.message;
};
/** What the site sends: the amount, and the delivery fee the router asks for. */
const transfer = async (from: ChainName, who: Address, amount: bigint) => {
  const args = [chains[other(from)].domain, pad(who), amount];
  const [quote] = await net[from].read(eth[from], 'quoteTransferRemote', args) as { amount: bigint }[];
  return { args, value: quote!.amount + (from === 'sepolia' ? amount : 0n) };
};
const send = async (from: ChainName, who: Address, amount: bigint) => {
  const { args, value } = await transfer(from, who, amount);
  return messageOf(from, (await net[from].write(who, eth[from], 'transferRemote', args, value)).transactionHash);
};
const trySending = async (from: ChainName, who: Address, amount: bigint) => {
  const { args, value } = await transfer(from, who, amount);
  return net[from].simulate(who, eth[from], 'transferRemote', args, value);
};
/** A message nobody sent, as somebody with stolen keys would make it. */
const forge = (origin: ChainName, to: Address, amount: bigint) => concatHex(['0x03', numberToHex(4_000_000_000n, { size: 4 }), numberToHex(chains[origin].domain, { size: 4 }),
  pad(eth[origin]), numberToHex(chains[other(origin)].domain, { size: 4 }), pad(eth[other(origin)]), pad(to), numberToHex(amount, { size: 32 })]);
const later = async (seconds: bigint) => { for (const n of names) { await net[n].rpc('evm_increaseTime', Number(seconds)); await net[n].rpc('evm_mine'); } };
const vault = () => net.sepolia.client.getBalance({ address: eth.sepolia });
const qeth = (who: Address) => net.qmstestnet.client.readContract({ address: eth.qmstestnet, abi: erc20Abi, functionName: 'balanceOf', args: [who] });
const supply = () => net.qmstestnet.client.readContract({ address: eth.qmstestnet, abi: erc20Abi, functionName: 'totalSupply' });

// The tool runs as it will run for real: as its own process, with a key that owns the limits, asking for a typed yes.
// On the copies the owner hands the limits to a key made here, so the real one is not needed.
const settings = mkdtempSync(join(tmpdir(), 'quoridge-limits-'));
const key = generatePrivateKey();
const keeper = privateKeyToAddress(key);
mkdirSync(join(settings, 'registry'));
cpSync(`${registry}/chains`, join(settings, 'registry/chains'), { recursive: true });
writeFileSync(join(settings, 'state.json'), JSON.stringify({ ...JSON.parse(readFileSync(`${dir}/state.json`, 'utf8')), deployer: keeper }));
const rpcs = { QUORIDGE_RPC_SEPOLIA: net.sepolia.url, QUORIDGE_RPC_QMSTESTNET: net.qmstestnet.url };
function run(script: string, args: string[], extra: Record<string, string>, answer = ''): Promise<{ code: number | null; out: string }> {
  return new Promise((resolve) => {
    const child = spawn('node', [`${root}attester/src/${script}.ts`, ...args], { env: { ...process.env, ...extra }, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    for (const s of [child.stdout, child.stderr]) s.on('data', (text) => { out += text; });
    child.stdin.end(answer);
    child.on('exit', (code) => resolve({ code, out }));
  });
}
const tool = (args: string[], answer?: string, extra: Record<string, string> = {}) => run('testnet-limits', args, { ...rpcs, QUORIDGE_DIR: settings, HYP_KEY: key, ...extra }, answer);
const nonces = () => Promise.all(names.map((n) => net[n].client.getTransactionCount({ address: keeper })));
const planned = (out: string) => [...out.matchAll(/^  \d\. (.*)$/gm)].map((m) => m[1]);

let helper: Address;
try {
  helper = await person();
  const limits = await findLimits();
  const ofEth = limits.filter((l) => l.id === 'ETH');
  assert.deepEqual([limits.length, ofEth.length], [10, 4]);
  const wiring = () => Promise.all(names.flatMap((n) => d.bridges.flatMap((b) => ['hook', 'interchainSecurityModule'].map((f) => net[n].read(b.routers[n], f))))).then(String);
  const codes = () => Promise.all(limits.map((l) => net[l.chain].client.getCode({ address: l.address }))).then(String);
  const [wiredBefore, codeBefore] = [await wiring(), await codes()];

  // ---------- before ----------
  // Put the copies back to 5, so that this test keeps working after the real change.
  for (const l of ofEth) await net[l.chain].write(d.deployer, l.address, 'setRefillRate', [parseEther('5')]);
  const waitingHash = process.argv[2] as Hash | undefined;
  const real = waitingHash ? await messageOf('sepolia', waitingHash) : undefined;
  if (real) {
    await refused(`the real waiting transfer of ${formatEther(BigInt(`0x${real.slice(-64)}`))}, with the limit of 5`, attempt('sepolia', real), 'RateLimitExceeded');
  }
  const a = await person();
  await refused('sending 6 with the limit of 5', trySending('sepolia', a, parseEther('6')), 'RateLimitExceeded');
  const whole = await vault();
  assert.ok(whole > parseEther('5'), 'the vault holds too little for this test');
  await refused(`all keys stolen, the whole vault of ${formatEther(whole)} at once, with the limit of 5`, attempt('qmstestnet', forge('qmstestnet', helper, whole)), 'RateLimitExceeded');

  // ---------- who may change it ----------
  for (const l of ofEth) {
    for (const who of [helper, eth[l.chain], mailbox(l.chain), privateKeyToAddress(readSecretFile(keyFile('ecdsa', l.origin, 0)))]) {
      await assert.rejects(net[l.chain].simulate(who, l.address, 'setRefillRate', [parseEther('1000')]), /caller is not the owner/);
    }
  }
  pass('strangers, the router, the Mailbox and a signer cannot change any of the four limits');

  // ---------- the tool ----------
  for (const l of limits) await net[l.chain].write(d.deployer, l.address, 'transferOwnership', [keeper]);
  for (const n of names) await net[n].rpc('anvil_setBalance', keeper, toHex(parseEther('1')));
  const untouched = await Promise.all(limits.filter((l) => l.id !== 'ETH').map(stateOf));
  const levels = await Promise.all(ofEth.map((l) => net[l.chain].read(l.address, 'filledLevel')));
  const none = await nonces();
  const order = ['ETH, Sepolia -> QMS Testnet, receiving', 'ETH, QMS Testnet -> Sepolia, receiving', 'ETH, Sepolia -> QMS Testnet, sending', 'ETH, QMS Testnet -> Sepolia, sending'];

  const plan = await tool(['--plan'], '', { HYP_KEY: '' });
  assert.equal(plan.code, 0, plan.out);
  assert.deepEqual(planned(plan.out), order);
  for (const l of ofEth) assert.ok(plan.out.includes(l.address), 'a contract is missing in the plan');
  for (const [label, result, says] of [
    ['no key', await tool([], 'yes\n', { HYP_KEY: '' }), 'HYP_KEY is not set'],
    ['the key of somebody else', await tool([], 'yes\n', { HYP_KEY: generatePrivateKey() }), 'not the owner'],
    ['the answer "no"', await tool([], 'no\n'), 'Nothing was sent'],
    ['the answer "y"', await tool([], 'y\n'), 'Nothing was sent'],
    ['--local with a real network', await tool(['--local'], '', { QUORIDGE_RPC_SEPOLIA: 'https://example.invalid' }), '--local is only for'],
    ['the two networks mixed up', await tool([], 'yes\n', { QUORIDGE_RPC_SEPOLIA: net.qmstestnet.url }), 'serves chain'],
  ] as const) {
    assert.equal(result.code, 1, `${label}: ${result.out}`);
    assert.ok(result.out.includes(says), `${label}: ${result.out}`);
    assert.ok(!result.out.includes(key), 'the key was printed');
  }
  assert.deepEqual(await nonces(), none, 'something was sent');
  pass('the plan names the four contracts, receiving sides first; without the right key and a typed "yes" nothing is sent');

  // A run that broke off after its first transaction
  const snapshots = await Promise.all(names.map((n) => net[n].rpc('evm_snapshot')));
  const first = ofEth.find((l) => l.side === 'receiving' && l.chain === 'qmstestnet')!;
  await net[first.chain].write(keeper, first.address, 'setRefillRate', [parseEther('1000')]);
  const rest = await tool([], 'yes\n');
  assert.equal(rest.code, 0, rest.out);
  assert.deepEqual(planned(rest.out), order.slice(1));
  // From too high a limit it goes down, and then the sending side comes first.
  for (const l of ofEth) await net[l.chain].write(keeper, l.address, 'setRefillRate', [parseEther('2000')]);
  const down = await tool([], 'yes\n');
  assert.equal(down.code, 0, down.out);
  assert.deepEqual(planned(down.out), [order[2], order[3], order[0], order[1]]);
  for (const l of ofEth) assert.equal(await net[l.chain].read(l.address, 'refillRate'), target);
  for (const [i, n] of names.entries()) assert.equal(await net[n].rpc('evm_revert', snapshots[i]), true);
  pass('an interrupted run is finished by the next one; lowering starts at the sending sides');

  const done = await tool([], 'yes\n');
  assert.equal(done.code, 0, done.out);
  assert.deepEqual(await nonces(), none.map((n) => n + 2), 'not exactly two transactions on each network');
  for (const line of done.out.match(/Set: .*(?=, 0x)/g)!) console.log(`      ${line}`);
  for (const [i, l] of ofEth.entries()) {
    assert.equal(await net[l.chain].read(l.address, 'refillRate'), target);
    assert.equal(await net[l.chain].read(l.address, 'filledLevel'), levels[i], 'the level was changed');
  }
  assert.deepEqual(await Promise.all(limits.filter((l) => l.id !== 'ETH').map(stateOf)), untouched, 'QMS or tUSD changed');
  assert.deepEqual([await wiring(), await codes()], [wiredBefore, codeBefore], 'the routers or the code changed');
  const again = await tool([], 'yes\n');
  assert.deepEqual([again.code, (await tool(['--plan'])).code], [0, 3], again.out);
  assert.deepEqual(await nonces(), none.map((n) => n + 2), 'a repeated run sent transactions');
  pass('four transactions set the four limits; QMS, tUSD, the routers and all code are as before; a repeated run sends nothing');

  for (const l of limits) await net[l.chain].write(keeper, l.address, 'transferOwnership', [d.deployer]);
  const check = await run('testnet-check', [], rpcs);
  assert.equal(check.code, 0, check.out);
  assert.equal(check.out.match(/^PASS  ETH, .* limit 1000 per day/gm)?.length, 2, check.out);
  pass('testnet-check finds the whole deployment as intended, with 1000 per day in both directions');

  // ---------- using it ----------
  if (real) {
    await deliver('sepolia', real);
    pass('the real waiting transfer arrives after the change');
    await refused('delivering it a second time', attempt('sepolia', real), 'already delivered');
  }
  await later(DAY);
  const [heldBefore, mintedBefore] = [await vault(), await supply()];
  const most = target * DAY;
  await refused('sending 1000, which is a little over the rounded limit', trySending('sepolia', a, parseEther('1000')), 'RateLimitExceeded');
  const there = await send('sepolia', a, most);
  await refused('sending 2 more right after it', trySending('sepolia', a, parseEther('2')), 'RateLimitExceeded');
  for (const without of ['ecdsa', 'pq', 'rate', 'pause'] as const) await refused(`delivery without the ${without} check`, attempt('sepolia', there, { without }), '!threshold');
  await assert.rejects(attempt('sepolia', there, { signers: [0] }), 'one signer of each kind was enough');
  pass('refused: one signer of each kind');
  const changed = `${there.slice(0, -64)}${numberToHex(most - 1n, { size: 32 }).slice(2)}` as Hex;
  await assert.rejects(net.qmstestnet.simulate(helper, mailbox('qmstestnet'), 'process', [await metadata('sepolia', there), changed]), 'a changed amount was accepted');
  pass('refused: the same signatures with another amount');
  const gasThere = (await deliver('sepolia', there)).gasUsed;
  assert.equal(await qeth(a), most);
  assert.deepEqual([await vault() - heldBefore, await supply() - mintedBefore], [most, most]);
  pass(`${formatEther(most)} went to QMS Testnet at once, locked and minted alike, ${gasThere} gas`);
  await refused('delivering it a second time', attempt('sepolia', there), 'already delivered');

  const back = await send('qmstestnet', a, most);
  const stop = await stopOf('sepolia');
  await net.sepolia.write(d.deployer, stop, 'pause');
  await refused('delivery while the owner has paused the route', attempt('qmstestnet', back), 'paused');
  await net.sepolia.write(d.deployer, stop, 'unpause');
  const coinsBefore = await net.sepolia.client.getBalance({ address: a });
  await deliver('qmstestnet', back);
  assert.equal(await net.sepolia.client.getBalance({ address: a }) - coinsBefore, most);
  assert.deepEqual([await vault(), await supply(), await qeth(a)], [heldBefore, mintedBefore, 0n]);
  pass('all of it came back: the vault and the supply are as before; the pause still stops everything');

  // ---------- what the higher limit no longer stops ----------
  await later(DAY);
  const loot = await vault();
  const theft = forge('qmstestnet', helper, loot);
  await refused('the whole vault with every ECDSA key but no ML-DSA key', attempt('qmstestnet', theft, { without: 'pq' }), '!threshold');
  await refused('the whole vault with every ML-DSA key but no ECDSA key', attempt('qmstestnet', theft, { without: 'ecdsa' }), '!threshold');
  await attempt('qmstestnet', theft);
  console.log(`KNOWN with two stolen keys of each kind, the whole vault of ${formatEther(loot)} can be taken in one message; the limit of 5 refused that`);
  const print = forge('sepolia', helper, most);
  await attempt('sepolia', print);
  await refused('more than the limit even with all keys', attempt('sepolia', forge('sepolia', helper, most + 1n)), 'RateLimitExceeded');
  console.log(`KNOWN with two stolen keys of each kind, up to ${formatEther(most)} qETH without backing can be minted at once`);

  // ---------- back to 5 ----------
  for (const l of ofEth) await net[l.chain].write(d.deployer, l.address, 'setRefillRate', [parseEther('5')]);
  await refused('sending 6 after the owner went back to 5', trySending('sepolia', a, parseEther('6')), 'RateLimitExceeded');
  await refused('the whole vault after the owner went back to 5', attempt('qmstestnet', theft), 'RateLimitExceeded');
  console.log('All limit tests passed.');
} finally {
  for (const c of children) c.kill();
  rmSync(settings, { recursive: true, force: true });
}

/** The pause switch of the ETH route that protects what arrives on this chain. */
async function stopOf(n: ChainName): Promise<Address> {
  const [modules] = await net[n].read(await net[n].read(eth[n], 'interchainSecurityModule'), 'modulesAndThreshold', ['0x']) as [Address[]];
  for (const m of modules) if (await net[n].read(m, 'paused').then(() => true, () => false)) return m;
  throw new Error('no pause switch');
}
