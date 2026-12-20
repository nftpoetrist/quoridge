// End-to-end test of the security layer on the local chains, using the real signer and
// gateway code. The relayer and the classical validators are stood in for by this file.
// Runs the same attacks for every asset, then tries to mix the assets up.
// Usage: node attester/test/e2e.ts [asset]
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  bytesToHex, concatHex, createPublicClient, createWalletClient, decodeAbiParameters, decodeErrorResult,
  encodeAbiParameters, encodeFunctionData, encodePacked, formatEther, hexToBytes, http, keccak256, numberToHex, pad,
  parseAbi, parseEther, parseEventLogs, size, toFunctionSelector, type Address, type Hex,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { ml_dsa44 } from '@noble/post-quantum/ml-dsa.js';
import { asset, assetIds, parseAssetId, type AssetId } from '../src/assets.ts';
import { encodeAttestation } from '../src/attestation.ts';
import { startGateway } from '../src/gateway.ts';
import { pqKeyFromSeed, readSecretFile } from '../src/keys.ts';
import { dispatchAbi, parseMessage } from '../src/message.ts';
import { startSigner, type RunningSigner, type SignerConfig } from '../src/signer.ts';
import { chains, coreAddress, dev, GATEWAY_PORT, keyFile, names, pairs, readDeployment, readRouters, SIGNERS, THRESHOLD, type ChainName } from './local.ts';

const abi = parseAbi([
  'function claim()', 'function approve(address,uint256) returns (bool)',
  'function balanceOf(address) view returns (uint256)', 'function totalSupply() view returns (uint256)',
  'function transferRemote(uint32,bytes32,uint256) payable returns (bytes32)', 'function hook() view returns (address)',
  'function dispatch(uint32,bytes32,bytes) payable returns (bytes32)',
  'function withdraw(uint256,address,address) returns (uint256)', 'function redeem(uint256,address,address) returns (uint256)',
  'function rebalance(uint32,uint256,address) payable',
  'function interchainSecurityModule() view returns (address)',
  'function modulesAndThreshold(bytes) view returns (address[],uint8)',
  'function validatorsAndThreshold(bytes) view returns (address[],uint8)',
  'function moduleType() view returns (uint8)', 'function pause()', 'function unpause()', 'function paused() view returns (bool)',
  'function root() view returns (bytes32)', 'function count() view returns (uint32)',
  'function process(bytes,bytes) payable',
  'function getOffchainVerifyInfo(bytes) view',
  'error OffchainLookup(address sender, string[] urls, bytes callData, bytes4 callbackFunction, bytes extraData)',
  'error Error(string)',
]);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const pass = (text: string) => console.log(`PASS  ${text}`);

const net = Object.fromEntries((Object.keys(chains) as ChainName[]).map((name) => {
  const transport = http(chains[name].rpc);
  return [name, {
    name, ...chains[name],
    client: createPublicClient({ transport, pollingInterval: 100, ccipRead: false }),
    wallet: createWalletClient({ account: dev, transport }),
    mailbox: coreAddress(name, 'mailbox'), hook: coreAddress(name, 'merkleTreeHook'),
  }];
})) as Record<ChainName, any>;

async function rpc(chain: ChainName, method: string, params: unknown[]): Promise<{ result?: any; error?: any }> {
  const res = await fetch(chains[chain].rpc, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  return await res.json() as any;
}
async function must(chain: ChainName, method: string, params: unknown[]) {
  const { result, error } = await rpc(chain, method, params);
  if (error) throw new Error(`${method}: ${JSON.stringify(error).slice(0, 300)}`);
  return result;
}
const read = (chain: ChainName, address: Address, functionName: string, args: unknown[] = []) =>
  net[chain].client.readContract({ address, abi, functionName, args });
async function write(chain: ChainName, address: Address, functionName: string, args: unknown[] = [], value = 0n) {
  const hash = await net[chain].wallet.writeContract({ chain: null, address, abi, functionName, args, value } as any);
  const receipt = await net[chain].client.waitForTransactionReceipt({ hash });
  assert.equal(receipt.status, 'success', `${functionName} failed`);
  return receipt;
}

// ---------- addresses ----------
const { routes, token } = readDeployment();
const routers = Object.fromEntries(assetIds.map((id) => [id, readRouters(id)])) as Record<AssetId, Record<ChainName, Address>>;
const selected = process.argv[2] ? [parseAssetId(process.argv[2])] : assetIds;

// ---------- signers and gateway ----------
const dataDir = mkdtempSync(join(tmpdir(), 'quoridge-e2e-'));
const indexes = [...Array(SIGNERS).keys()];
const portOf = (origin: ChainName, i: number) => 8600 + (origin === 'localqms' ? 10 : 0) + i;
const signerConfig = async (origin: ChainName, destination: ChainName, i: number): Promise<SignerConfig> => ({
  route: routes[origin], rpcUrls: [chains[origin].rpc], finality: 'finalized', seed: readSecretFile(keyFile('pq', origin, i)),
  paths: await Promise.all(assetIds.map(async (id) => ({
    originRouter: routers[id][origin], destinationRouter: routers[id][destination], startBlock: await net[origin].client.getBlockNumber(),
  }))),
  dataDir: join(dataDir, `${origin}-${i}`),
  port: portOf(origin, i), pollMs: 200, maxLogRange: 100n,
});

interface Parts { ecdsa?: Hex | undefined; pq?: Hex | undefined; rate?: boolean; pausable?: boolean }

/** Splits the aggregation into its four modules, whatever order it stores them in. */
async function modulesOf(id: AssetId, destination: ChainName) {
  const aggregation = await read(destination, routers[id][destination], 'interchainSecurityModule');
  const [addresses, threshold] = await read(destination, aggregation, 'modulesAndThreshold', ['0x']) as [Address[], number];
  const kinds = await Promise.all(addresses.map(async (address) => {
    const type = await read(destination, address, 'moduleType');
    if (type === 5) return 'ecdsa';
    if (type === 7) return 'pq';
    return (await read(destination, address, 'paused').then(() => true, () => false)) ? 'pausable' : 'rate';
  })) as (keyof Parts)[];
  return { addresses, threshold, kinds, at: (kind: keyof Parts) => addresses[kinds.indexOf(kind)]! };
}

function aggregate(kinds: (keyof Parts)[], parts: Parts): Hex {
  let offset = kinds.length * 8;
  const ranges: Hex[] = [];
  const bodies: Hex[] = [];
  for (const kind of kinds) {
    const part = parts[kind];
    if (part === undefined || part === false) { ranges.push(numberToHex(0, { size: 8 })); continue; }
    const body: Hex = part === true ? '0x' : part;
    ranges.push(concatHex([numberToHex(offset, { size: 4 }), numberToHex(offset + size(body), { size: 4 })]));
    bodies.push(body);
    offset += size(body);
  }
  return concatHex([...ranges, ...bodies]);
}

/** Classical validator signatures, in the format of Hyperlane's message-id multisig. */
async function ecdsaMetadata(origin: ChainName, destination: ChainName, messageId: Hex, keys: Hex[]): Promise<Hex> {
  const { at } = await modulesOf('tUSD', destination); // every route has the same validators, see testnet-check.ts
  const [validators] = await read(destination, at('ecdsa'), 'validatorsAndThreshold', ['0x']) as [Address[], number];
  const hook = pad(net[origin].hook as Address);
  const merkleRoot = await read(origin, net[origin].hook, 'root') as Hex;
  const index = Number(await read(origin, net[origin].hook, 'count')) - 1;
  const domainHash = keccak256(encodePacked(['uint32', 'bytes32', 'string'], [chains[origin].domain, hook, 'HYPERLANE']));
  const raw = keccak256(encodePacked(['bytes32', 'bytes32', 'uint32', 'bytes32'], [domainHash, merkleRoot, index, messageId]));
  const accounts = keys.map((k) => privateKeyToAccount(k));
  const order = (a: Address) => validators.findIndex((v) => v.toLowerCase() === a.toLowerCase());
  accounts.sort((a, b) => order(a.address) - order(b.address));
  const signatures = await Promise.all(accounts.map((a) => a.signMessage({ message: { raw } })));
  return concatHex([hook, merkleRoot, numberToHex(index, { size: 4 }), ...signatures]);
}

/** Follows the contract's own OffchainLookup instructions, as a Hyperlane relayer does. */
async function fetchPq(destination: ChainName, message: Hex): Promise<Hex | undefined> {
  const ism = routes[pairs.find(([, d]) => d === destination)![0]].ism;
  const { error } = await rpc(destination, 'eth_call', [{ to: ism, data: encodeFunctionData({ abi, functionName: 'getOffchainVerifyInfo', args: [message] }) }, 'latest']);
  const lookup = decodeErrorResult({ abi, data: error.data }).args as unknown as [Address, string[], Hex];
  const res = await fetch(lookup[1][0]!, { method: 'POST', body: JSON.stringify({ sender: lookup[0], data: lookup[2] }) });
  if (res.status === 404) return undefined;
  assert.equal(res.status, 200);
  return ((await res.json()) as { data: Hex }).data;
}
async function waitPq(destination: ChainName, message: Hex): Promise<Hex> {
  for (let i = 0; i < 150; i++) {
    const data = await fetchPq(destination, message);
    if (data) return data;
    await sleep(100);
  }
  throw new Error('No attestations after 15 seconds');
}

const transferArgs = (to: ChainName, amount: bigint, recipient = dev.address as Address) => [chains[to].domain, pad(recipient), amount];
/** A coin travels as the transaction's own value; a token is taken from the sender's balance. */
const valueOf = (id: AssetId, origin: ChainName, amount: bigint) => (asset(id).native && names[asset(id).home] === origin ? amount : 0n);
async function send(id: AssetId, origin: ChainName, destination: ChainName, amount: string, extra = 0n): Promise<{ message: Hex; block: bigint }> {
  const wei = parseEther(amount);
  const receipt = await write(origin, routers[id][origin], 'transferRemote', transferArgs(destination, wei), valueOf(id, origin, wei) + extra);
  const [log] = parseEventLogs({ abi: dispatchAbi, logs: receipt.logs });
  return { message: (log as any).args.message, block: receipt.blockNumber };
}
/** Simulates a call that must fail, and checks why it failed. */
async function refused(label: string, chain: ChainName, to: Address, functionName: string, args: unknown[], reason: string, from: Address = dev.address, value = 0n) {
  const { result, error } = await rpc(chain, 'eth_call', [{ from, to, value: numberToHex(value), data: encodeFunctionData({ abi, functionName, args } as any) }, 'latest']);
  assert.equal(result, undefined, `${label}: was accepted`);
  assert.ok(JSON.stringify(error).includes(reason), `${label}: wrong reason ${JSON.stringify(error).slice(0, 400)}`);
  pass(`refused: ${label} (${reason})`);
}
const processData = (metadata: Hex, message: Hex) => encodeFunctionData({ abi, functionName: 'process', args: [metadata, message] });

async function rejected(id: AssetId, label: string, destination: ChainName, message: Hex, parts: Parts, ...reasons: string[]) {
  const { kinds } = await modulesOf(id, destination);
  const { result, error } = await rpc(destination, 'eth_call', [
    { from: dev.address, to: net[destination].mailbox, data: processData(aggregate(kinds, parts), message) }, 'latest']);
  assert.equal(result, undefined, `${label}: was accepted`);
  const matches = (reason: string) =>
    /^\w+\(.*\)$/.test(reason)
      ? String(error.data).startsWith(toFunctionSelector(`function ${reason}`))
      : JSON.stringify(error).includes(reason);
  const reason = reasons.find(matches);
  assert.ok(reason, `${label}: wrong reason ${JSON.stringify(error).slice(0, 400)}`);
  pass(`rejected: ${label} (${reason.replace(/\(.*/, '')})`);
}
async function deliver(id: AssetId, destination: ChainName, message: Hex, parts: Parts): Promise<bigint> {
  const { kinds } = await modulesOf(id, destination);
  const receipt = await write(destination, net[destination].mailbox, 'process', [aggregate(kinds, parts), message]);
  return receipt.gasUsed;
}
/** What the vault holds beyond the minted tokens. Anyone can send coins to it by mistake, so it can be more than zero. */
async function surplus(id: AssetId): Promise<{ locked: bigint; extra: bigint }> {
  const home = names[asset(id).home], remote = names[1 - asset(id).home]!;
  const [locked, minted] = await Promise.all([
    asset(id).native ? net[home].client.getBalance({ address: routers[id][home] }) : read(home, token, 'balanceOf', [routers[id][home]]),
    read(remote, routers[id][remote], 'totalSupply'),
  ]) as [bigint, bigint];
  assert.ok(minted <= locked, `${id}: ${minted} minted but only ${locked} locked`);
  return { locked, extra: locked - minted };
}

/** Every valid signature for a message, whether or not it was ever sent: all keys are stolen. */
async function allKeysStolen(origin: ChainName, destination: ChainName, message: Hex): Promise<Parts> {
  const { id } = parseMessage(message);
  const pqIndexes = [...Array(THRESHOLD).keys()];
  return {
    pq: encodeAbiParameters([{ type: 'uint256[]' }, { type: 'bytes[]' }], [pqIndexes.map(BigInt), pqIndexes.map((i) =>
      bytesToHex(ml_dsa44.sign(encodeAttestation(routes[origin], id), pqKeyFromSeed(hexToBytes(readSecretFile(keyFile('pq', origin, i)))).secretKey)))]),
    ecdsa: await ecdsaMetadata(origin, destination, id, pqIndexes.map((i) => readSecretFile(keyFile('ecdsa', origin, i)))),
    rate: true, pausable: true,
  };
}
const forge = (origin: ChainName, sender: Address, destination: ChainName, recipient: Address, to: Address, amount: string): Hex =>
  concatHex(['0x03', numberToHex(4_000_000, { size: 4 }), numberToHex(chains[origin].domain, { size: 4 }), pad(sender),
    numberToHex(chains[destination].domain, { size: 4 }), pad(recipient), pad(to), numberToHex(parseEther(amount), { size: 32 })]);

const signers = new Map<string, RunningSigner>();
const start = async (origin: ChainName, destination: ChainName, i: number) => {
  signers.set(`${origin}-${i}`, await startSigner(await signerConfig(origin, destination, i)));
};
const stop = async (origin: ChainName, i: number) => {
  await signers.get(`${origin}-${i}`)?.stop();
  signers.delete(`${origin}-${i}`);
};
let gateway: { stop(): Promise<void> } | undefined;

async function scenario(id: AssetId): Promise<void> {
  // S is where the asset lives, Q is where it is minted.
  const S = names[asset(id).home], Q = names[1 - asset(id).home]!;
  const { native, limitOnSend } = asset(id);
  const qms = await modulesOf(id, Q);
  assert.equal(qms.threshold, 4);
  assert.deepEqual([...qms.kinds].sort(), ['ecdsa', 'pausable', 'pq', 'rate']);
  pass('the route requires all four checks');
  const begin = await surplus(id);
  const checkBacking = async (label: string) => {
    const { locked, extra } = await surplus(id);
    assert.equal(extra, begin.extra);
    pass(`${label}: minted equals locked (${formatEther(locked - extra)})`);
  };
  await checkBacking('before');

  // ---------- finality ----------
  if (native) {
    await refused('sending more than was paid', S, routers[id][S], 'transferRemote', transferArgs(Q, parseEther('2')), 'Native: amount exceeds msg.value', dev.address, parseEther('1'));
  }
  // Half a coin too much is paid on purpose; it must come back.
  const first = await send(id, S, Q, '40', native ? parseEther('0.5') : 0n);
  if (native) {
    assert.equal((await surplus(id)).locked - begin.locked, parseEther('40'));
    assert.equal(await net[S].client.getBalance({ address: await read(S, routers[id][S], 'hook') }), 0n);
    pass('an overpayment goes back to the sender');
  }
  await must(S, 'evm_setIntervalMining', [0]);
  const finalized = BigInt((await must(S, 'eth_getBlockByNumber', ['finalized', false])).number);
  assert.ok(finalized < first.block, 'test setup: the block is already final');
  await sleep(1500);
  assert.equal(await fetchPq(Q, first.message), undefined);
  pass('no signature while the block is not finalized');
  await must(S, 'evm_setIntervalMining', [1]);
  const pq = await waitPq(Q, first.message);
  pass('signed after finality');

  // ---------- attacks on a real, undelivered transfer ----------
  const { id: messageId } = parseMessage(first.message);
  const ecdsaKeys = indexes.map((i) => readSecretFile(keyFile('ecdsa', S, i)));
  const ecdsa = await ecdsaMetadata(S, Q, messageId, ecdsaKeys.slice(0, 2));
  const good: Parts = { ecdsa, pq, rate: true, pausable: true };
  const [signerIndexes, signatures] = decodeAbiParameters([{ type: 'uint256[]' }, { type: 'bytes[]' }], pq);
  const pqMeta = (i: readonly bigint[], s: readonly Hex[]) => encodeAbiParameters([{ type: 'uint256[]' }, { type: 'bytes[]' }], [i, s]);
  const outsider = pqKeyFromSeed(new Uint8Array(32).fill(9));
  const forged = bytesToHex(ml_dsa44.sign(encodeAttestation(routes[S], messageId), outsider.secretKey));
  const outsiderEcdsa = keccak256('0x1234');
  const body = first.message.slice(0, -64);
  const inflated = `${body}${numberToHex(parseEther('60'), { size: 32 }).slice(2)}` as Hex;

  await rejected(id, 'no post-quantum proof', Q, first.message, { ...good, pq: undefined }, '!threshold');
  await rejected(id, 'no classical proof', Q, first.message, { ...good, ecdsa: undefined }, '!threshold');
  await rejected(id, 'rate limit check left out', Q, first.message, { ...good, rate: false }, '!threshold');
  await rejected(id, 'pause check left out', Q, first.message, { ...good, pausable: false }, '!threshold');
  await rejected(id, 'only one post-quantum signature', Q, first.message, { ...good, pq: pqMeta(signerIndexes.slice(0, 1), signatures.slice(0, 1)) }, 'WrongAttestationCount()');
  await rejected(id, 'one post-quantum signer counted twice', Q, first.message, { ...good, pq: pqMeta([signerIndexes[0]!, signerIndexes[0]!], [signatures[0]!, signatures[0]!]) }, 'SignersNotAscending()');
  await rejected(id, 'post-quantum signature by an outsider', Q, first.message, { ...good, pq: pqMeta(signerIndexes, [signatures[0]!, forged]) }, 'InvalidAttestation(uint256)');
  await rejected(id, 'classical signature by an outsider', Q, first.message, { ...good, ecdsa: await ecdsaMetadata(S, Q, messageId, [ecdsaKeys[0]!, outsiderEcdsa]) }, '!threshold');
  await rejected(id, 'one classical signer counted twice', Q, first.message, { ...good, ecdsa: await ecdsaMetadata(S, Q, messageId, [ecdsaKeys[0]!, ecdsaKeys[0]!]) }, '!threshold');
  await rejected(id, 'amount changed from 40 to 60', Q, inflated, good, '!threshold', 'InvalidAttestation(uint256)');
  const inflatedEcdsa = await ecdsaMetadata(S, Q, keccak256(inflated), ecdsaKeys.slice(0, 2));
  await rejected(id, 'all classical keys stolen, amount changed', Q, inflated, { ...good, ecdsa: inflatedEcdsa }, 'InvalidAttestation(uint256)');

  // ---------- delivery ----------
  const gas = await deliver(id, Q, first.message, good);
  assert.ok(gas < 16_777_216n, 'over the per-transaction gas cap of EIP-7825');
  pass(`40 ${id} delivered with all proofs, ${gas} gas`);
  await checkBacking('after sending');
  await rejected(id, 'same message delivered again', Q, first.message, good, 'already delivered');

  // ---------- rate limit, then one signer down ----------
  await stop(S, 0);
  if (limitOnSend) {
    await refused('sending over the daily limit, so nothing gets stuck', S, routers[id][S], 'transferRemote', transferArgs(Q, parseEther('30')), 'RateLimitExceeded', dev.address, valueOf(id, S, parseEther('30')));
    await must(S, 'evm_increaseTime', [86_400]); // only the sending side refills
    await must(S, 'evm_mine', []);
  }
  const second = await send(id, S, Q, '30');
  const proof = async (o: ChainName, d: ChainName, message: Hex, keys: number[]): Promise<Parts> => ({
    pq: await waitPq(d, message),
    ecdsa: await ecdsaMetadata(o, d, parseMessage(message).id, keys.map((i) => readSecretFile(keyFile('ecdsa', o, i)))),
    rate: true, pausable: true,
  });
  let parts = await proof(S, Q, second.message, [1, 2]);
  pass('two of three signers are enough');
  await rejected(id, 'over the daily limit', Q, second.message, parts, 'RateLimitExceeded');
  await must(Q, 'evm_increaseTime', [86_400]);
  await must(Q, 'evm_mine', []);
  await deliver(id, Q, second.message, parts);
  pass('the waiting transfer arrives once the limit refills');

  // ---------- emergency stop, return trip ----------
  const back = await send(id, Q, S, '15');
  parts = await proof(Q, S, back.message, [0, 2]);
  const pausable = (await modulesOf(id, S)).at('pausable');
  await write(S, pausable, 'pause');
  await rejected(id, 'delivery while paused', S, back.message, parts, 'paused');
  await write(S, pausable, 'unpause');
  const gasBack = await deliver(id, S, back.message, parts);
  pass(`15 ${id} returned after unpausing, ${gasBack} gas`);
  await checkBacking('after returning');

  // ---------- two signers down, recovery ----------
  await stop(S, 1);
  const third = await send(id, S, Q, '5');
  await sleep(4000);
  assert.equal(await fetchPq(Q, third.message), undefined);
  pass('with two of three signers down, transfers wait');
  await start(S, Q, 0);
  await deliver(id, Q, third.message, await proof(S, Q, third.message, [0, 1]));
  pass('a restarted signer catches up and the transfer completes');
  assert.ok(await fetchPq(Q, second.message), 'restarted signer lost history');
  await start(S, Q, 1);
  await checkBacking('at the end');

  // ---------- the vault itself ----------
  if (native) {
    const outsiderAddress = pad('0xbad', { size: 20 });
    for (const functionName of ['withdraw', 'redeem']) {
      await refused(`an outsider takes coins with ${functionName}`, S, routers[id][S], functionName, [1n, outsiderAddress, outsiderAddress], 'more than max', outsiderAddress);
    }
    await refused('an outsider moves coins with rebalance', S, routers[id][S], 'rebalance', [chains[Q].domain, 1n, outsiderAddress], 'MCR: Only Rebalancer', outsiderAddress);
    // A contract that does not accept coins cannot receive a return transfer. Known limit:
    // the sender has to choose a recipient that can, the bridge cannot send it elsewhere.
    const closed = forge(Q, routers[id][Q], S, routers[id][S], net[S].hook, '1');
    await rejected(id, 'release to a contract that refuses coins', S, closed, await allKeysStolen(Q, S, closed), 'recipient may have reverted');
  }
}

/** No asset may be exchanged for another by writing to the wrong router. */
async function mixing(): Promise<void> {
  for (const [origin, destination] of pairs) {
    for (const from of assetIds) for (const to of assetIds) {
      if (from === to) continue;
      const message = forge(origin, routers[from][origin], destination, routers[to][destination], dev.address, '1');
      await rejected(to, `${from} router writes to the ${to} router on ${destination}, all keys stolen`, destination, message, await allKeysStolen(origin, destination, message), 'Enrolled router does not match sender');
    }
    const outsider = forge(origin, dev.address, destination, routers.ETH[destination], dev.address, '1');
    await rejected('ETH', `an outsider writes to the ETH router on ${destination}, all keys stolen`, destination, outsider, await allKeysStolen(origin, destination, outsider), 'Enrolled router does not match sender');

    // The same two messages for real: they are final on the origin chain, and nobody signs them.
    const body = concatHex([pad(dev.address), numberToHex(parseEther('1'), { size: 32 })]);
    const dispatched = (logs: any) => (parseEventLogs({ abi: dispatchAbi, logs })[0] as any).args.message as Hex;
    const args = [chains[destination].domain, pad(routers.QMS[destination]), body];
    const stranger = dispatched((await write(origin, net[origin].mailbox, 'dispatch', args)).logs);
    const router = routers.tUSD[origin];
    await must(origin, 'anvil_setBalance', [router, numberToHex(parseEther('1'))]);
    await must(origin, 'anvil_impersonateAccount', [router]);
    const hash = await must(origin, 'eth_sendTransaction', [{ from: router, to: net[origin].mailbox, data: encodeFunctionData({ abi, functionName: 'dispatch', args } as any) }]);
    await must(origin, 'anvil_stopImpersonatingAccount', [router]);
    const receipt = await net[origin].client.waitForTransactionReceipt({ hash });
    assert.equal(receipt.status, 'success');
    const crossed = dispatched(receipt.logs);
    const honest = await send('ETH', origin, destination, '1'); // sent later, so the signers have passed the other two
    const proof = await waitPq(destination, honest.message);
    assert.equal(await fetchPq(destination, stranger), undefined);
    assert.equal(await fetchPq(destination, crossed), undefined);
    pass(`${origin}: messages from outsiders and between assets are not signed, and signing goes on`);
    await deliver('ETH', destination, honest.message, {
      pq: proof, ecdsa: await ecdsaMetadata(origin, destination, parseMessage(honest.message).id, [0, 1].map((i) => readSecretFile(keyFile('ecdsa', origin, i)))), rate: true, pausable: true,
    });
  }
}

try {
  // Move past earlier runs: refills the rate limit and the token claim.
  for (const name of ['localsepolia', 'localqms'] as const) {
    await must(name, 'evm_increaseTime', [90_000]);
    await must(name, 'evm_mine', []);
  }
  await write('localsepolia', token, 'claim');
  await write('localsepolia', token, 'approve', [routers.tUSD.localsepolia, 2n ** 256n - 1n]);

  await Promise.all(pairs.flatMap(([o, d]) => indexes.map((i) => start(o, d, i))));
  gateway = await startGateway(pairs.map(([o]) => ({
    ...routes[o], threshold: THRESHOLD,
    signers: indexes.map((i) => ({ url: `http://127.0.0.1:${portOf(o, i)}`, publicKey: signers.get(`${o}-${i}`)!.publicKey })),
  })), GATEWAY_PORT);

  for (const id of selected) {
    console.log(`--- ${id}`);
    await scenario(id);
  }
  if (selected.length > 1) {
    console.log('--- mixing assets');
    await mixing();
  }
  console.log('All checks passed.');
} finally {
  await must('localsepolia', 'evm_setIntervalMining', [1]).catch(() => {});
  await gateway?.stop();
  await Promise.all([...signers.values()].map((s) => s.stop()));
}
