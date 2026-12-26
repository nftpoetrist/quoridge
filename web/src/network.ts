// What the bridge and the swap share when they talk to a network. No interface here.
import { isAddressEqual, parseGwei, TransactionNotFoundError, type Address, type Hash } from 'viem';
import { getPublicClient } from 'wagmi/actions';
import { chainOf, fromAny, missing, other, type Side } from './chains.ts';
import { short } from './units.ts';
import { config } from './wallet.ts';

export const client = (side: Side) => getPublicClient(config, { chainId: chainOf[side].id });

/** A reason not to send that the user can understand. Nothing has been sent when this is thrown. */
export class Refusal extends Error {}

// ---------- is the network running? ----------

/** The time of the newest block on each network, in seconds. */
export type Pulse = Record<Side, number>;
export async function readPulse(): Promise<Pulse> {
  const [sepolia, qms] = await Promise.all((['sepolia', 'qms'] as const).map((side) => client(side).getBlock()));
  return { sepolia: Number(sepolia!.timestamp), qms: Number(qms!.timestamp) };
}
/**
 * The same for a swap, which needs nothing from Sepolia. If Sepolia does not answer within a few seconds, the clock of this
 * computer stands in for it: a wrong one can then hide a stop, and the swap's own deadline protects the amount.
 */
export async function readQmsPulse(): Promise<Pulse> {
  const clock = () => Math.floor(Date.now() / 1000);
  const [sepolia, qms] = await Promise.all([
    Promise.race([client('sepolia').getBlock().then((block) => Number(block.timestamp)), new Promise<number>((resolve) => setTimeout(() => resolve(clock()), 5000))]).catch(clock),
    client('qms').getBlock().then((block) => Number(block.timestamp)),
  ]);
  return { sepolia, qms };
}
/**
 * How far one network may fall behind the other before it counts as stopped, in seconds. Read on 25 December 2026: the
 * longest gap in ordinary running was 52 s on QMS Testnet (2,394 blocks) and 24 s on Sepolia; the six times QMS
 * Testnet stopped within those 21 hours took 30 minutes or more.
 */
const STOPPED_AFTER = 180;
/**
 * The network that has stopped producing blocks, if one has. Each is measured against the other, never against the
 * clock of this computer: a wrong clock must not close the page.
 */
export const stoppedSide = (pulse: Pulse | undefined): Side | undefined => pulse && (['sepolia', 'qms'] as const).find((side) => pulse[other(side)] - pulse[side] > STOPPED_AFTER);
export const stoppedText = (side: Side) => `${chainOf[side].name} is not producing blocks right now. Try again once it is back`;

// ---------- fees ----------

/**
 * The gas limit for the wallet is 1.5 times the estimate. Some messages open a new branch in the Mailbox's Merkle tree and
 * cost up to 39% more on Sepolia (304,224 and 422,541 measured). If somebody else's message gets in
 * first, a plain estimate runs out of gas on chain. Gas that is not used is not paid.
 */
export const gasLimit = (estimate: bigint) => (estimate * 3n) / 2n;
/**
 * The most this page proposes for a unit of gas. On 25 December 2026 no block of either network paid more than 1.5 gwei
 * (3,100 blocks read). An RPC that names far more is wrong or lying, and the wallet would really pay it.
 */
const HIGHEST_GAS_PRICE = parseGwei('100');
export const feeTooHigh = (side: Side) => `The fee on ${chainOf[side].name} is unusually high right now, so nothing is sent. Try again later`;
/**
 * The fee settings for the wallet, and what a unit of gas will likely cost.
 * The tip comes from what recent blocks really paid: all three Sepolia RPCs suggest a tip of 2 wei,
 * and a wallet that knows better then asks for several times the fee we showed.
 */
export async function readGasPrice(side: Side) {
  const { baseFeePerGas, reward } = await client(side).getFeeHistory({ blockCount: 10, rewardPercentiles: [50] });
  const tips = (reward ?? []).map(([tip = 0n]) => tip).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const maxPriorityFeePerGas = tips[Math.floor(tips.length / 2)] ?? 0n;
  const baseFee = baseFeePerGas.at(-1)!;
  const maxFeePerGas = 2n * baseFee + maxPriorityFeePerGas; // the base fee can double in about 6 blocks
  if (maxFeePerGas > HIGHEST_GAS_PRICE) throw new Refusal(feeTooHigh(side));
  return { likely: baseFee + maxPriorityFeePerGas, maxPriorityFeePerGas, maxFeePerGas };
}
export type GasPrice = Awaited<ReturnType<typeof readGasPrice>>;

export const noCoins = (from: Side) => `You need some ${chainOf[from].nativeCurrency.symbol} on ${chainOf[from].name} for the fees`;
export const needsFee = (from: Side, fees: bigint) => `Keep about ${short(fees)} ${chainOf[from].nativeCurrency.symbol} for the fees`;

// ---------- following ----------

/**
 * How often to ask what became of something that was sent, in ms. Nearly everything ends within ten minutes; what is older
 * may wait for days, and asking for that at the same pace would use up what the public RPCs allow. `open`: its card is on
 * the screen. In steps, because every new value makes the timer begin again.
 */
export function followEvery(sentAt: number, open = false) {
  const minutes = (Date.now() - sentAt) / 60_000;
  const pause = minutes < 10 ? 4_000 : minutes < 60 ? 15_000 : minutes < 24 * 60 ? 60_000 : 300_000;
  return open ? Math.min(pause, 15_000) : pause;
}

/** What has to be remembered about a transaction to find it again. */
export interface Sent {
  hash: Hash;
  account: Address;
  sentAt: number;
  /** Known once the network has seen the transaction; finds a replacement with a higher fee. */
  nonce?: number;
}
/**
 * What became of a transaction that has no receipt.
 * - `nonce`: the network knows it, and this is its nonce.
 * - `hash`: its nonce was used by this other transaction: sped up, cancelled or something else in the wallet. The receipt says which.
 * - `cancelled`: its nonce was used up without a transaction of its own (EIP-7702 allows that).
 * - `gone`: the network does not know it, and up to the block of this time (in seconds) its nonce was not used either.
 * Nothing while it simply waits.
 */
export type Trace = { nonce: number } | { hash: Hash } | { result: 'cancelled' } | { gone: number } | undefined;
export async function trace(side: Side, t: Sent): Promise<Trace> {
  const tx = await fromAny(side, (rpc) => rpc.getTransaction({ hash: t.hash }).catch(missing(TransactionNotFoundError)));
  if (tx) return t.nonce === undefined ? { nonce: tx.nonce } : undefined;
  // RPCs behind one address can disagree for a moment, so wait before believing that it is gone.
  if (Date.now() - t.sentAt < 60_000) return undefined;
  const { number, timestamp } = await client(side).getBlock();
  if (t.nonce === undefined || !await used(side, t.account, t.nonce, number)) return { gone: Number(timestamp) };
  const hash = await findByNonce(side, t.account, t.nonce, number);
  return hash ? { hash } : { result: 'cancelled' };
}
const used = async (side: Side, address: Address, nonce: number, blockNumber: bigint) => await client(side).getTransactionCount({ address, blockNumber }) > nonce;
/**
 * The transaction that used a nonce, however long ago and whatever it did: the count of an account only grows, so the
 * block in which it passed the nonce is found by halving. The RPCs of both networks answer for at least 10,000 blocks
 * back (measured on 25 December 2026). Searching the events of a contract would miss a transaction that failed.
 */
async function findByNonce(side: Side, account: Address, nonce: number, latest: bigint): Promise<Hash | undefined> {
  let after = latest, before = latest;
  for (let step = 64n; before > 0n; step *= 4n) {
    before = before > step ? before - step : 0n;
    if (before === 0n || !await used(side, account, nonce, before)) break;
    after = before;
  }
  while (after - before > 1n) {
    const middle = (after + before) / 2n;
    if (await used(side, account, nonce, middle)) after = middle; else before = middle;
  }
  const { transactions } = await client(side).getBlock({ blockNumber: after, includeTransactions: true });
  return transactions.find((tx) => tx.nonce === nonce && isAddressEqual(tx.from, account))?.hash;
}
