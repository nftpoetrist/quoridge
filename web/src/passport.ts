// The transfer passport: checks one delivered transfer again, in the browser, from the two chains
// alone. No server of ours is asked. It accepts only a message from one of the bridge's routers to its
// counterpart, and checks the post-quantum signatures with the bridge's own module, over bytes it works
// out itself. The ML-DSA-44 public keys are published with the site and are only trusted once their
// hash matches the one the bridge contract keeps on chain.
import { shake256 } from '@noble/hashes/sha3.js';
import { ml_dsa44 } from '@noble/post-quantum/ml-dsa.js';
import {
  bytesToHex, decodeAbiParameters, decodeFunctionData, encodePacked, getAddress, hexToBigInt, hexToBytes, hexToNumber, keccak256, pad,
  parseAbi, parseEventLogs, recoverMessageAddress, size, slice, TransactionNotFoundError, TransactionReceiptNotFoundError,
  type Address, type Hash, type Hex,
} from 'viem';
import { encodeAttestation, type Route } from '../../attester/src/attestation.ts';
import { dispatchAbi, parseMessage } from '../../attester/src/message.ts';
import { offered, routerOf, symbol } from './assets.ts';
import { chainOf, confirmations, contracts, fromAny, missing, other, readOnly, type Side } from './chains.ts';

/** Filled in by vite.config.ts from the deployment. Public: everything in it is also on chain. */
declare const __PASSPORT__: {
  /** The signers' ML-DSA-44 public keys, by the network whose transfers they sign. */
  keys: Record<Side, Hex[]> | null;
  /** The PQ module that checks transfers from this network, and the route its signatures are bound to. */
  routes: Record<Side, Route & { ism: Address }>;
  /** The two routers of every asset. */
  routers: Record<Side, Address>[];
} | null;
const passport = __PASSPORT__;
const NOT_OURS = 'The receiving side does not have the checks this page knows';

const abi = parseAbi([
  'function process(bytes metadata, bytes message)',
  'function processedAt(bytes32) view returns (uint48)',
  'function delivered(bytes32) view returns (bool)',
  'event ProcessId(bytes32 indexed messageId)',
  'function interchainSecurityModule() view returns (address)',
  'function modulesAndThreshold(bytes) view returns (address[], uint8)',
  'function moduleType() view returns (uint8)',
  'function validatorsAndThreshold(bytes) view returns (address[], uint8)',
  'function threshold() view returns (uint8)',
  'function preparedKeys() view returns (address[])',
  'function attestation(uint32, bytes32) view returns (bytes)',
]);
// IInterchainSecurityModule.Types in Hyperlane core.
const MESSAGE_ID_MULTISIG = 5, CCIP_READ = 7;

/** An error whose message is written for the reader: the transfer is not there yet, or not one of the bridge. */
export class Explained extends Error {}

export interface Delivery {
  from: Side;
  to: Side;
  id: Hex;
  message: Hex;
  amount: bigint;
  /** Sent, then received. Empty for an asset the site does not list. */
  symbols: [string, string] | undefined;
  origin: { hash: Hash; block: bigint; time: number };
  delivery: { hash: Hash; block: bigint; time: number; ok: boolean };
  /** The security modules the receiving router asked for, each with its part of the delivery's metadata. */
  modules: { address: Address; type: number; metadata: Hex }[];
  needed: number;
}


/** Finds the transfer sent in `hash` and the transaction that delivered it. */
export async function findDelivery(from: Side, hash: Hash): Promise<Delivery> {
  const c = contracts;
  if (!c || !passport) throw new Explained('This site was built without a deployment');
  const to = other(from);
  const origin = readOnly(from), destination = readOnly(to);
  const receipt = await fromAny(from, (client) => client.getTransactionReceipt({ hash }).catch(missing(TransactionReceiptNotFoundError)));
  if (!receipt) throw new Explained(`No transaction with this hash on ${chainOf[from].name}`);
  const sent = parseEventLogs({ abi: dispatchAbi, logs: receipt.logs }).filter((log) => getAddress(log.address) === getAddress(c.mailbox[from]));
  const notOurs = `No transfer of the bridge was sent in this transaction on ${chainOf[from].name}`;
  if (sent.length !== 1) throw new Explained(notOurs);
  const message = sent[0]!.args.message;
  const { id, sender, recipient } = parseMessage(message);
  // Anybody can send a message through the Mailbox, to a contract that names a security module of its own.
  // Only a message from one of the bridge's routers to its counterpart is a transfer of the bridge.
  const same = (a: Hex, b: Address) => a.toLowerCase() === pad(b).toLowerCase();
  if (!passport.routers.some((pair) => same(sender, pair[from]) && same(recipient, pair[to]))) throw new Explained(notOurs);

  const mailbox = c.mailbox[to];
  const block = await fromAny(to, async (client) => BigInt(await client.readContract({ address: mailbox, abi, functionName: 'processedAt', args: [id] })) || undefined);
  if (!block) throw new Explained(`This transfer has not arrived on ${chainOf[to].name} yet`);
  const processed = await fromAny(to, async (client) => (await client.getContractEvents({ address: mailbox, abi, eventName: 'ProcessId', args: { messageId: id }, fromBlock: block, toBlock: block }))[0]);
  if (!processed) throw new Explained('The delivery transaction could not be found');
  const found = (value: unknown) => { if (!value) throw new Error('No RPC has the delivery transaction'); return value; };
  const [tx, delivered, originBlock, deliveryBlock] = await Promise.all([
    fromAny(to, (client) => client.getTransaction({ hash: processed.transactionHash }).catch(missing(TransactionNotFoundError))).then(found) as Promise<{ input: Hex }>,
    fromAny(to, (client) => client.getTransactionReceipt({ hash: processed.transactionHash }).catch(missing(TransactionReceiptNotFoundError))).then(found) as Promise<{ status: string }>,
    origin.getBlock({ blockNumber: receipt.blockNumber }),
    destination.getBlock({ blockNumber: block }),
  ]);
  // A delivery through another contract would carry its data differently; the bridge's relayer calls the Mailbox.
  const call = (() => { try { return decodeFunctionData({ abi, data: tx.input }); } catch { return undefined; } })();
  if (call?.functionName !== 'process' || call.args[1] !== message) throw new Explained('The delivery was not a direct call to the Mailbox');
  const metadata = call.args[0];

  // Hyperlane's aggregation metadata: a pair of 4-byte offsets per module, then the parts.
  const router = getAddress(slice(recipient, 12));
  const ism = await destination.readContract({ address: router, abi, functionName: 'interchainSecurityModule' });
  const [addresses, needed] = await destination.readContract({ address: ism, abi, functionName: 'modulesAndThreshold', args: [message] });
  const parts = addresses.map((_, i) => {
    try {
      const start = hexToNumber(slice(metadata, i * 8, i * 8 + 4, { strict: true })), end = hexToNumber(slice(metadata, i * 8 + 4, i * 8 + 8, { strict: true }));
      return start === end ? '0x' as Hex : slice(metadata, start, end, { strict: true });
    } catch { throw new Explained(NOT_OURS); }
  });
  const modules = await Promise.all(addresses.map(async (address, i) => (
    { address, type: await destination.readContract({ address, abi, functionName: 'moduleType' }), metadata: parts[i]! }
  )));

  // The asset is known by its pair of routers, which was checked above to be one of the bridge's.
  const listed = offered.find((asset) => {
    const mine = routerOf(asset, from), theirs = routerOf(asset, to);
    return !!mine && !!theirs && same(sender, mine) && same(recipient, theirs);
  });
  const body = slice(message, 77);
  return {
    from, to, id, message,
    amount: size(body) >= 64 ? hexToBigInt(slice(body, 32, 64)) : 0n, // TokenMessage: recipient, then amount
    symbols: listed ? [symbol(listed, from), symbol(listed, to)] : undefined,
    origin: { hash, block: receipt.blockNumber, time: Number(originBlock.timestamp) },
    delivery: { hash: processed.transactionHash, block, time: Number(deliveryBlock.timestamp), ok: delivered.status === 'success' },
    modules, needed,
  };
}

export interface Result { ok: boolean; detail: string; ms?: number; data?: Record<string, string[]> }

const only = (d: Delivery, type: number) => {
  const found = d.modules.filter((m) => m.type === type);
  if (found.length !== 1) throw new Explained(NOT_OURS);
  return found[0]!;
};

/** The classical half: validators sign a checkpoint of the origin chain's Merkle tree that contains the message. */
export async function checkEcdsa(d: Delivery): Promise<Result> {
  const m = only(d, MESSAGE_ID_MULTISIG);
  const { origin } = parseMessage(d.message);
  // Data the network did deliver, but that cannot be a checkpoint: a failed check, not an unanswered one.
  if (size(m.metadata) < 68) throw new Explained('The classical signatures are not in the delivery');
  const hook = slice(m.metadata, 0, 32), root = slice(m.metadata, 32, 64), index = hexToNumber(slice(m.metadata, 64, 68));
  // CheckpointLib.digest in Hyperlane core, then the "Ethereum Signed Message" prefix.
  const domainHash = keccak256(encodePacked(['uint32', 'bytes32', 'string'], [origin, hook, 'HYPERLANE']));
  const digest = keccak256(encodePacked(['bytes32', 'bytes32', 'uint32', 'bytes32'], [domainHash, root, index, d.id]));
  const [validators, threshold] = await readOnly(d.to).readContract({ address: m.address, abi, functionName: 'validatorsAndThreshold', args: [d.message] });
  const started = performance.now();
  const signers: Address[] = [];
  for (let at = 68; at + 65 <= size(m.metadata); at += 65) {
    // A signature that is not a point on the curve signs nothing, so it counts for no one.
    const signer = await recoverMessageAddress({ message: { raw: digest }, signature: slice(m.metadata, at, at + 65) }).catch(() => undefined);
    if (signer) signers.push(signer);
  }
  const ms = performance.now() - started;
  const known = signers.filter((s, i) => validators.includes(s) && signers.indexOf(s) === i);
  return {
    ok: known.length >= threshold, ms,
    detail: `${known.length} of ${validators.length} ECDSA signers, ${threshold} needed`,
    data: { 'ECDSA signers': known },
  };
}

/**
 * The post-quantum half: the bridge's own module, ML-DSA-44 over the attestation worked out here from the
 * route the module is bound to. The contract's own `attestation()` must give the same bytes.
 */
export async function checkMlDsa(d: Delivery): Promise<Result> {
  const m = only(d, CCIP_READ);
  const route = passport?.routes[d.from];
  if (!route) throw new Explained('This site was built without a deployment');
  if (getAddress(m.address) !== getAddress(route.ism)) throw new Explained('The post-quantum module is not the one the bridge deployed');
  const chain = readOnly(d.to);
  const keys = passport?.keys?.[d.from];
  if (!keys) throw new Explained('This site was built without the ML-DSA-44 public keys');
  let indexes: readonly bigint[], signatures: readonly Hex[];
  try {
    [indexes, signatures] = decodeAbiParameters([{ type: 'uint256[]' }, { type: 'bytes[]' }], m.metadata);
  } catch { throw new Explained('The post-quantum signatures are not in the delivery'); }
  const expected = bytesToHex(encodeAttestation(route, d.id));
  const [signed, pointers, threshold] = await Promise.all([
    chain.readContract({ address: m.address, abi, functionName: 'attestation', args: [parseMessage(d.message).destination, d.id] }),
    chain.readContract({ address: m.address, abi, functionName: 'preparedKeys' }),
    chain.readContract({ address: m.address, abi, functionName: 'threshold' }),
  ]);
  if (signed.toLowerCase() !== expected) throw new Explained('The post-quantum module signs other bytes than this page expects');
  if (indexes.length !== signatures.length || indexes.some((i) => i >= BigInt(pointers.length) || i >= BigInt(keys.length))) {
    throw new Explained('A post-quantum signature names a signer the module does not have');
  }
  const blobs = await Promise.all(indexes.map((i) => chain.getCode({ address: pointers[Number(i)]! })));
  let ms = 0;
  const good: string[] = [];
  for (const [j, index] of indexes.entries()) {
    const key = hexToBytes(keys[Number(index)]!);
    // The key the contract checks against starts with a zero byte, then tr = SHAKE256(public key, 64 bytes).
    const tr = blobs[j] && size(blobs[j]!) > 65 ? slice(blobs[j]!, 1, 65) : undefined;
    const sameKey = tr === bytesToHex(shake256(key, { dkLen: 64 }));
    const started = performance.now();
    const valid = sameKey && ml_dsa44.verify(hexToBytes(signatures[j]!), hexToBytes(expected), key);
    ms += performance.now() - started;
    if (valid && !good.includes(String(index))) good.push(String(index));
  }
  return {
    ok: good.length >= threshold && indexes.length === good.length, ms,
    detail: `${good.length} of ${pointers.length} ML-DSA-44 signers, ${threshold} needed`,
    data: { 'ML-DSA-44 signers': good.map((i) => `signer ${i}, key ${keys[Number(i)]!.slice(0, 10)}…`), 'Signature size': signatures.map((s) => `${size(s)} bytes`) },
  };
}

/** How far the origin block is behind the chain now. The signers wait for this before they sign. */
export async function checkOrigin(d: Delivery): Promise<Result> {
  const chain = readOnly(d.from);
  if (d.from === 'sepolia' && confirmations !== 'finalized') {
    // The newest block may come from an RPC that is a little behind the one that had the transaction.
    const head = await chain.getBlockNumber({ cacheTime: 0 });
    const deep = head > d.origin.block ? head - d.origin.block : 0n;
    return { ok: deep >= BigInt(confirmations), detail: `${deep.toLocaleString('en-US')} blocks deep now; the signers wait for ${confirmations}` };
  }
  const finalized = await chain.getBlock({ blockTag: 'finalized' });
  return { ok: finalized.number >= d.origin.block, detail: finalized.number >= d.origin.block ? 'In a finalized block, as its RPC reports' : 'Not finalized yet' };
}

/** The receiving contract ran every module and recorded the delivery. */
export async function checkAccepted(d: Delivery): Promise<Result> {
  const delivered = await readOnly(d.to).readContract({ address: contracts!.mailbox[d.to], abi, functionName: 'delivered', args: [d.id] });
  const all = d.needed === d.modules.length;
  const required = all ? `It required all ${d.modules.length} of its checks` : `It required only ${d.needed} of its ${d.modules.length} checks`;
  return { ok: delivered && d.delivery.ok && all, detail: `${required}${delivered ? ' and recorded the delivery' : ', but the delivery is not recorded'}` };
}
