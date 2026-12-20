// End-to-end test of the security layer on the local chains, using the real signer and
// gateway code. The relayer and the classical validators are stood in for by this file.
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  bytesToHex, concatHex, createPublicClient, createWalletClient, decodeAbiParameters, decodeErrorResult,
  encodeAbiParameters, encodeFunctionData, encodePacked, hexToBytes, http, keccak256, numberToHex, pad,
  parseAbi, parseEther, parseEventLogs, size, toFunctionSelector, type Address, type Hex,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { readFileSync } from 'node:fs';
import { ml_dsa44 } from '@noble/post-quantum/ml-dsa.js';
import { encodeAttestation } from '../src/attestation.ts';
import { startGateway } from '../src/gateway.ts';
import { pqKeyFromSeed, readSecretFile } from '../src/keys.ts';
import { dispatchAbi, parseMessage } from '../src/message.ts';
import { startSigner, type RunningSigner, type SignerConfig } from '../src/signer.ts';
import { chains, coreAddress, dev, GATEWAY_PORT, keyFile, pairs, readDeployment, root, SIGNERS, THRESHOLD, type ChainName } from './local.ts';

const abi = parseAbi([
  'function claim()', 'function approve(address,uint256) returns (bool)',
  'function balanceOf(address) view returns (uint256)', 'function totalSupply() view returns (uint256)',
  'function transferRemote(uint32,bytes32,uint256) payable returns (bytes32)',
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
async function write(chain: ChainName, address: Address, functionName: string, args: unknown[] = []) {
  const hash = await net[chain].wallet.writeContract({ chain: null, address, abi, functionName, args } as any);
  const receipt = await net[chain].client.waitForTransactionReceipt({ hash });
  assert.equal(receipt.status, 'success', `${functionName} failed`);
  return receipt;
}

// ---------- addresses ----------
const config = readFileSync(`${root}hyperlane/registry/deployments/warp_routes/tUSD/local-config.yaml`, 'utf8');
const entry = (chain: ChainName) => config.split(/^  - /m).find((part) => part.includes(`chainName: ${chain}`))!;
const field = (chain: ChainName, name: string) => new RegExp(`(?:^|\\s)${name}: "(0x[0-9a-fA-F]{40})"`).exec(entry(chain))![1] as Address;
const router = { localsepolia: field('localsepolia', 'addressOrDenom'), localqms: field('localqms', 'addressOrDenom') };
const token = field('localsepolia', 'collateralAddressOrDenom');
const { routes } = readDeployment();

// ---------- signers and gateway ----------
const dataDir = mkdtempSync(join(tmpdir(), 'quoridge-e2e-'));
const indexes = [...Array(SIGNERS).keys()];
const portOf = (origin: ChainName, i: number) => 8600 + (origin === 'localqms' ? 10 : 0) + i;
const signerConfig = async (origin: ChainName, destination: ChainName, i: number): Promise<SignerConfig> => ({
  route: routes[origin], rpcUrls: [chains[origin].rpc], finality: 'finalized', seed: readSecretFile(keyFile('pq', origin, i)),
  originRouter: router[origin], destinationRouter: router[destination],
  startBlock: await net[origin].client.getBlockNumber(), dataDir: join(dataDir, `${origin}-${i}`),
  port: portOf(origin, i), pollMs: 200, maxLogRange: 100n,
});

interface Parts { ecdsa?: Hex | undefined; pq?: Hex | undefined; rate?: boolean; pausable?: boolean }

/** Splits the aggregation into its four modules, whatever order it stores them in. */
async function modulesOf(destination: ChainName) {
  const aggregation = await read(destination, router[destination], 'interchainSecurityModule');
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
  const { at } = await modulesOf(destination);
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
  const ism = (await modulesOf(destination)).at('pq');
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

async function send(origin: ChainName, destination: ChainName, amount: string): Promise<{ message: Hex; block: bigint }> {
  const receipt = await write(origin, router[origin], 'transferRemote', [chains[destination].domain, pad(dev.address), parseEther(amount)]);
  const [log] = parseEventLogs({ abi: dispatchAbi, logs: receipt.logs });
  return { message: (log as any).args.message, block: receipt.blockNumber };
}
const processData = (metadata: Hex, message: Hex) => encodeFunctionData({ abi, functionName: 'process', args: [metadata, message] });

async function rejected(label: string, destination: ChainName, message: Hex, parts: Parts, ...reasons: string[]) {
  const { kinds } = await modulesOf(destination);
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
async function deliver(destination: ChainName, message: Hex, parts: Parts): Promise<bigint> {
  const { kinds } = await modulesOf(destination);
  const receipt = await write(destination, net[destination].mailbox, 'process', [aggregate(kinds, parts), message]);
  return receipt.gasUsed;
}
async function checkBacking(label: string) {
  const [locked, minted] = await Promise.all([read('localsepolia', token, 'balanceOf', [router.localsepolia]), read('localqms', router.localqms, 'totalSupply')]);
  assert.equal(minted, locked);
  pass(`${label}: minted equals locked (${Number(locked) / 1e18})`);
}

const signers = new Map<string, RunningSigner>();
const start = async (origin: ChainName, destination: ChainName, i: number) => {
  signers.set(`${origin}-${i}`, await startSigner(await signerConfig(origin, destination, i)));
};
const stop = async (origin: ChainName, i: number) => {
  await signers.get(`${origin}-${i}`)?.stop();
  signers.delete(`${origin}-${i}`);
};
let gateway: { stop(): Promise<void> } | undefined;

try {
  // Move past earlier runs: refills the rate limit and the token claim.
  for (const name of ['localsepolia', 'localqms'] as const) {
    await must(name, 'evm_increaseTime', [90_000]);
    await must(name, 'evm_mine', []);
  }
  await write('localsepolia', token, 'claim');
  await write('localsepolia', token, 'approve', [router.localsepolia, 2n ** 256n - 1n]);

  await Promise.all(pairs.flatMap(([o, d]) => indexes.map((i) => start(o, d, i))));
  gateway = await startGateway(pairs.map(([o]) => ({
    ...routes[o], threshold: THRESHOLD,
    signers: indexes.map((i) => ({ url: `http://127.0.0.1:${portOf(o, i)}`, publicKey: signers.get(`${o}-${i}`)!.publicKey })),
  })), GATEWAY_PORT);

  const S = 'localsepolia', Q = 'localqms';
  const qms = await modulesOf(Q);
  assert.equal(qms.threshold, 4);
  assert.deepEqual([...qms.kinds].sort(), ['ecdsa', 'pausable', 'pq', 'rate']);
  pass('the route requires all four checks');
  await checkBacking('before');

  // ---------- finality ----------
  const first = await send(S, Q, '40');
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
  const { id } = parseMessage(first.message);
  const ecdsaKeys = indexes.map((i) => readSecretFile(keyFile('ecdsa', S, i)));
  const ecdsa = await ecdsaMetadata(S, Q, id, ecdsaKeys.slice(0, 2));
  const good: Parts = { ecdsa, pq, rate: true, pausable: true };
  const [signerIndexes, signatures] = decodeAbiParameters([{ type: 'uint256[]' }, { type: 'bytes[]' }], pq);
  const pqMeta = (i: readonly bigint[], s: readonly Hex[]) => encodeAbiParameters([{ type: 'uint256[]' }, { type: 'bytes[]' }], [i, s]);
  const outsider = pqKeyFromSeed(new Uint8Array(32).fill(9));
  const forged = bytesToHex(ml_dsa44.sign(encodeAttestation(routes[S], id), outsider.secretKey));
  const outsiderEcdsa = keccak256('0x1234');
  const body = first.message.slice(0, -64);
  const inflated = `${body}${numberToHex(parseEther('60'), { size: 32 }).slice(2)}` as Hex;

  await rejected('no post-quantum proof', Q, first.message, { ...good, pq: undefined }, '!threshold');
  await rejected('no classical proof', Q, first.message, { ...good, ecdsa: undefined }, '!threshold');
  await rejected('rate limit check left out', Q, first.message, { ...good, rate: false }, '!threshold');
  await rejected('pause check left out', Q, first.message, { ...good, pausable: false }, '!threshold');
  await rejected('only one post-quantum signature', Q, first.message, { ...good, pq: pqMeta(signerIndexes.slice(0, 1), signatures.slice(0, 1)) }, 'WrongAttestationCount()');
  await rejected('one post-quantum signer counted twice', Q, first.message, { ...good, pq: pqMeta([signerIndexes[0]!, signerIndexes[0]!], [signatures[0]!, signatures[0]!]) }, 'SignersNotAscending()');
  await rejected('post-quantum signature by an outsider', Q, first.message, { ...good, pq: pqMeta(signerIndexes, [signatures[0]!, forged]) }, 'InvalidAttestation(uint256)');
  await rejected('classical signature by an outsider', Q, first.message, { ...good, ecdsa: await ecdsaMetadata(S, Q, id, [ecdsaKeys[0]!, outsiderEcdsa]) }, '!threshold');
  await rejected('one classical signer counted twice', Q, first.message, { ...good, ecdsa: await ecdsaMetadata(S, Q, id, [ecdsaKeys[0]!, ecdsaKeys[0]!]) }, '!threshold');
  await rejected('amount changed from 40 to 60', Q, inflated, good, '!threshold', 'InvalidAttestation(uint256)');
  const inflatedEcdsa = await ecdsaMetadata(S, Q, keccak256(inflated), ecdsaKeys.slice(0, 2));
  await rejected('all classical keys stolen, amount changed', Q, inflated, { ...good, ecdsa: inflatedEcdsa }, 'InvalidAttestation(uint256)');

  // ---------- delivery ----------
  const gas = await deliver(Q, first.message, good);
  assert.ok(gas < 16_777_216n, 'over the per-transaction gas cap of EIP-7825');
  pass(`40 tUSD delivered with all proofs, ${gas} gas`);
  await checkBacking('after sending');
  await rejected('same message delivered again', Q, first.message, good, 'already delivered');

  // ---------- rate limit, then one signer down ----------
  await stop(S, 0);
  const second = await send(S, Q, '30');
  const proof = async (o: ChainName, d: ChainName, message: Hex, keys: number[]): Promise<Parts> => ({
    pq: await waitPq(d, message),
    ecdsa: await ecdsaMetadata(o, d, parseMessage(message).id, keys.map((i) => readSecretFile(keyFile('ecdsa', o, i)))),
    rate: true, pausable: true,
  });
  let parts = await proof(S, Q, second.message, [1, 2]);
  pass('two of three signers are enough');
  await rejected('over the daily limit', Q, second.message, parts, 'RateLimitExceeded');
  await must(Q, 'evm_increaseTime', [86_400]);
  await must(Q, 'evm_mine', []);
  await deliver(Q, second.message, parts);
  pass('the waiting transfer arrives once the limit refills');

  // ---------- emergency stop, return trip ----------
  const back = await send(Q, S, '15');
  parts = await proof(Q, S, back.message, [0, 2]);
  const pausable = (await modulesOf(S)).at('pausable');
  await write(S, pausable, 'pause');
  await rejected('delivery while paused', S, back.message, parts, 'paused');
  await write(S, pausable, 'unpause');
  const gasBack = await deliver(S, back.message, parts);
  pass(`15 tUSD returned after unpausing, ${gasBack} gas`);
  await checkBacking('after returning');

  // ---------- two signers down, recovery ----------
  await stop(S, 1);
  const third = await send(S, Q, '5');
  await sleep(4000);
  assert.equal(await fetchPq(Q, third.message), undefined);
  pass('with two of three signers down, transfers wait');
  await start(S, Q, 0);
  await deliver(Q, third.message, await proof(S, Q, third.message, [0, 1]));
  pass('a restarted signer catches up and the transfer completes');
  assert.ok(await fetchPq(Q, second.message), 'restarted signer lost history');
  await checkBacking('at the end');
  console.log('All checks passed.');
} finally {
  await must('localsepolia', 'evm_setIntervalMining', [1]).catch(() => {});
  await gateway?.stop();
  await Promise.all([...signers.values()].map((s) => s.stop()));
}
