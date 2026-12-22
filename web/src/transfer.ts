// Sending a transfer and following it, without any interface. Everything is read from the two
// chains; the site has no server and does not ask the signers or the relayer.
import {
  BaseError, ContractFunctionRevertedError, ContractFunctionZeroDataError, erc20Abi, pad, parseAbi,
  parseEventLogs, TransactionNotFoundError, TransactionReceiptNotFoundError, zeroAddress, type Address, type Hash, type Hex,
} from 'viem';
import { getPublicClient, writeContract } from 'wagmi/actions';
import { dispatchAbi, parseMessage } from '../../attester/src/message.ts';
import { isCoin, routerOf, symbol } from './assets.ts';
import { chainOf, confirmations, contracts, fromAny, missing, other, type AssetId, type Side } from './chains.ts';
import { short } from './units.ts';
import { config } from './wallet.ts';

// Every amount has 18 decimals. Which coin pays for what follows from isCoin(): the asset on its home side
// travels as the value of the transaction; elsewhere the router is its token and only the fees are value.
const client = (side: Side) => getPublicClient(config, { chainId: chainOf[side].id });

const abi = parseAbi([
  'function transferRemote(uint32,bytes32,uint256) payable returns (bytes32)',
  'function hook() view returns (address)', 'function hooks(bytes) view returns (address[])', 'function hookType() view returns (uint8)',
  'function interchainSecurityModule() view returns (address)', 'function modulesAndThreshold(bytes) view returns (address[], uint8)',
  'function calculateCurrentLevel() view returns (uint256)', 'function maxCapacity() view returns (uint256)',
  'function quoteTransferRemote(uint32, bytes32, uint256) view returns ((address token, uint256 amount)[])',
  'function paused() view returns (bool)', 'function processedAt(bytes32) view returns (uint48)',
  'event ProcessId(bytes32 indexed messageId)',
  'event SentTransferRemote(uint32 indexed destination, bytes32 indexed recipient, uint256 amount)',
]);

/** A reason not to send that the user can understand. Nothing has been sent when this is thrown. */
export class Refusal extends Error {}

function needContracts() {
  if (!contracts) throw new Refusal('This copy of the site is not connected to a bridge');
  return contracts;
}
/** The asset's router on one side. Throws, and nothing is sent, for an asset this copy of the site was built without. */
function router(asset: AssetId, side: Side) {
  needContracts();
  const found = routerOf(asset, side);
  if (!found) throw new Refusal('This asset is not available on this copy of the site');
  return found;
}
function only<T>(found: T[]): T {
  if (found.length !== 1) throw new Error(`Expected one module, found ${found.length}`);
  return found[0]!;
}

// ---------- limits and pause ----------

/**
 * The same amount is counted twice: by a hook when it is sent and by a security module when it
 * arrives. What the second one refuses would wait on the other side, so both are read.
 */
export async function findModules(asset: AssetId, from: Side) {
  const origin = client(from), destination = client(other(from));
  const hook = await origin.readContract({ address: router(asset, from), abi, functionName: 'hook' });
  const hooks = await origin.readContract({ address: hook, abi, functionName: 'hooks', args: ['0x'] });
  const types = await Promise.all(hooks.map((address) => origin.readContract({ address, abi, functionName: 'hookType' })));
  const RATE_LIMITED = 10; // IPostDispatchHook.HookTypes

  const security = await destination.readContract({ address: router(asset, other(from)), abi, functionName: 'interchainSecurityModule' });
  const [modules] = await destination.readContract({ address: security, abi, functionName: 'modulesAndThreshold', args: ['0x'] });
  // The limit and the pause switch report the same type, so see which function each one has.
  const having = async (functionName: 'calculateCurrentLevel' | 'paused') => {
    const has = await Promise.all(modules.map((address) => destination.readContract({ address, abi, functionName }).then(() => true, (error) => {
      const reverted = error instanceof BaseError && error.walk((e) => e instanceof ContractFunctionRevertedError || e instanceof ContractFunctionZeroDataError);
      if (reverted) return false;
      throw error; // a broken RPC must not look like a missing module
    })));
    return only(modules.filter((_, i) => has[i]));
  };
  const [receiveLimit, pause] = await Promise.all([having('calculateCurrentLevel'), having('paused')]);
  return { sendLimit: only(hooks.filter((_, i) => types[i] === RATE_LIMITED)), receiveLimit, pause };
}
export type Modules = Awaited<ReturnType<typeof findModules>>;

export async function readRoom(from: Side, modules: Modules) {
  const origin = client(from), destination = client(other(from));
  const [send, receive, sendMax, receiveMax, paused] = await Promise.all([
    origin.readContract({ address: modules.sendLimit, abi, functionName: 'calculateCurrentLevel' }),
    destination.readContract({ address: modules.receiveLimit, abi, functionName: 'calculateCurrentLevel' }),
    origin.readContract({ address: modules.sendLimit, abi, functionName: 'maxCapacity' }),
    destination.readContract({ address: modules.receiveLimit, abi, functionName: 'maxCapacity' }),
    destination.readContract({ address: modules.pause, abi, functionName: 'paused' }),
  ]);
  const min = (a: bigint, b: bigint) => (a < b ? a : b);
  return { available: min(send, receive), capacity: min(sendMax, receiveMax), paused };
}
export type Room = Awaited<ReturnType<typeof readRoom>>;

export const tooMuch = (room: Room, asset: AssetId, from: Side) => (room.available < room.capacity
  ? `Only ${short(room.available)} ${symbol(asset, from)} can be sent right now. The daily limit refills over 24 hours`
  : `You can send up to ${short(room.capacity)} ${symbol(asset, from)} per day`);
export const PAUSED = 'The bridge is paused. Nothing can arrive right now';

// ---------- balance, fee, sending ----------

/** `token`: what can be sent of the asset. `coins`: the network's own coin, which pays the fees. The same on the asset's home side. */
export async function readBalances(asset: AssetId, from: Side, account: Address) {
  const coins = client(from).getBalance({ address: account });
  if (isCoin(asset, from)) { const value = await coins; return { token: value, coins: value }; }
  const token = client(from).readContract({ address: router(asset, from), abi: erc20Abi, functionName: 'balanceOf', args: [account] });
  return { token: await token, coins: await coins };
}

/**
 * The delivery fee pays for the delivery on the other network, in the coin of this one. The router
 * quotes it from the gas price stored on chain. The amount does not change it.
 * Read through the router, so it is zero while the bridge charges no fee.
 */
async function readDeliveryFee(asset: AssetId, from: Side, account: Address) {
  // The first entry is the delivery fee; the others are the amount itself and a fee this bridge does not have.
  const [quote] = await client(from).readContract({
    address: router(asset, from), abi, functionName: 'quoteTransferRemote', args: [chainOf[other(from)].id, pad(account), 1n],
  });
  if (!quote || quote.token !== zeroAddress) throw new Error('The delivery fee is not quoted in the network\'s own coin');
  return quote.amount;
}
/**
 * What is sent for the delivery fee: 10% more, in case the stored gas price rises before the
 * transaction is in a block. The contract returns what is not needed in the same transaction.
 */
export const withMargin = (deliveryFee: bigint) => deliveryFee + deliveryFee / 10n;

const call = (asset: AssetId, from: Side, account: Address, amount: bigint, deliveryFee: bigint) => ({
  address: router(asset, from), abi, functionName: 'transferRemote' as const,
  // Always to the sender's own address. A network's own coin travels as the value of the transaction.
  args: [chainOf[other(from)].id, pad(account), amount] as const,
  value: (isCoin(asset, from) ? amount : 0n) + withMargin(deliveryFee), account,
});

/**
 * The gas limit for the wallet is 1.5 times the estimate. Some messages open a new branch in the Mailbox's Merkle tree and
 * cost up to 39% more on Sepolia (304,224 and 422,541 measured). If somebody else's message gets in
 * first, a plain estimate runs out of gas on chain. Gas that is not used is not paid.
 */
const gasLimit = (estimate: bigint) => (estimate * 3n) / 2n;
/**
 * The fee settings for the wallet, what the network fee will likely be and the most it can be,
 * and the delivery fee. The bridge itself takes nothing more, and the amount does not change either.
 * The tip comes from what recent blocks really paid: all three Sepolia RPCs suggest a tip of 2 wei,
 * and a wallet that knows better then asks for several times the fee we showed.
 */
export async function readFee(asset: AssetId, from: Side, account: Address) {
  const delivery = await readDeliveryFee(asset, from, account);
  const [estimate, { baseFeePerGas, reward }] = await Promise.all([
    client(from).estimateContractGas(call(asset, from, account, 1n, delivery)), client(from).getFeeHistory({ blockCount: 10, rewardPercentiles: [50] }),
  ]);
  const gas = gasLimit(estimate);
  const tips = (reward ?? []).map(([tip = 0n]) => tip).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const maxPriorityFeePerGas = tips[Math.floor(tips.length / 2)] ?? 0n;
  const baseFee = baseFeePerGas.at(-1)!;
  const maxFeePerGas = 2n * baseFee + maxPriorityFeePerGas; // the base fee can double in about 6 blocks
  return { request: { gas, maxFeePerGas, maxPriorityFeePerGas }, likely: estimate * (baseFee + maxPriorityFeePerGas), fee: gas * maxFeePerGas, delivery };
}

/** Contracts have code. An ordinary account has none, or a pointer that begins with 0xef0100 (EIP-7702). */
const isContract = (code: Hex | undefined) => !!code && code !== '0x' && !code.toLowerCase().startsWith('0xef0100');

/** Reads everything again right before the wallet opens and returns the fees. Throws a Refusal if the transfer could fail or get stuck. */
export async function check(asset: AssetId, from: Side, amount: bigint, account: Address, modules: Modules) {
  const to = other(from);
  const origin = client(from), destination = client(to);
  const [originId, destinationId, room, balances, ...codes] = await Promise.all([
    origin.getChainId(), destination.getChainId(), readRoom(from, modules), readBalances(asset, from, account),
    origin.getCode({ address: account }), destination.getCode({ address: account }),
  ]);
  if (originId !== chainOf[from].id || destinationId !== chainOf[to].id) throw new Error('An RPC answers for another network');
  // The same address may belong to nobody, or to somebody else, on the other network.
  if (codes.some(isContract)) throw new Refusal('Smart contract wallets cannot use the bridge yet');
  if (room.paused) throw new Refusal(PAUSED);
  if (amount > room.available) throw new Refusal(tooMuch(room, asset, from));
  if (amount > balances.token) throw new Refusal(`You do not have enough ${symbol(asset, from)}`);
  if (!balances.coins) throw new Refusal(noCoins(from));
  const { request, fee, delivery } = await readFee(asset, from, account);
  if (balances.coins < fee + withMargin(delivery) + (isCoin(asset, from) ? amount : 0n)) throw new Refusal(needsFee(from, fee + withMargin(delivery)));
  // Sending a coin home pays it out of its vault. If the vault cannot pay it or the account cannot take it, it would be stuck.
  if (isCoin(asset, to)) {
    await destination.call({ account: router(asset, to), to: account, value: amount })
      .catch(() => { throw new Refusal(`${chainOf[to].name} cannot pay this amount to your wallet right now`); });
  }
  await origin.simulateContract(call(asset, from, account, amount, delivery));
  return { request, delivery };
}
export const noCoins = (from: Side) => `You need some ${chainOf[from].nativeCurrency.symbol} on ${chainOf[from].name} for the fees`;
export const needsFee = (from: Side, fees: bigint) => `Keep about ${short(fees)} ${chainOf[from].nativeCurrency.symbol} for the fees`;

export const send = (asset: AssetId, from: Side, amount: bigint, account: Address, checked: Awaited<ReturnType<typeof check>>): Promise<Hash> =>
  writeContract(config, { ...call(asset, from, account, amount, checked.delivery), ...checked.request, chainId: chainOf[from].id });

// ---------- following ----------

export interface Transfer {
  /** The first hash. Stays the same when the transaction is replaced. */
  id: Hash;
  hash: Hash;
  /** Transfers stored before there was a choice have none; store.ts reads them as ETH, which they all were. */
  asset: AssetId;
  from: Side;
  /** In the smallest unit, as text so that it can be stored. */
  amount: string;
  account: Address;
  sentAt: number;
  /** Known once the network has seen the transaction; finds a replacement with a higher fee. */
  nonce?: number;
  /** The end of it. Absent while the transfer is on its way. */
  result?: 'arrived' | 'failed' | 'cancelled';
  deliveryHash?: Hash;
}
export interface Progress {
  step: 'sending' | 'confirming' | 'delivering';
  /** Blocks on top of the transaction; only on Sepolia, where the signers count them. */
  blocks?: number;
  /** What to remember about the transfer. */
  learned?: Partial<Transfer>;
}

/** Where the transfer is right now. It starts from zero every time, so a reload loses nothing. */
export async function readProgress(t: Transfer): Promise<Progress> {
  const c = needContracts();
  const origin = client(t.from), destination = client(other(t.from));
  // Asked of each RPC: one that has pruned an old receipt answers "nothing", which would leave the transfer waiting forever.
  const receipt = await fromAny(t.from, (rpc) => rpc.getTransactionReceipt({ hash: t.hash }).catch(missing(TransactionReceiptNotFoundError)));
  if (!receipt) return { step: 'sending', learned: await findReplacement(t) };
  if (receipt.status === 'reverted') return { step: 'sending', learned: { result: 'failed' } };

  const sent = parseEventLogs({ abi: dispatchAbi, logs: receipt.logs }).filter((log) => log.address.toLowerCase() === c.mailbox[t.from].toLowerCase());
  // A replacement that does something else, for example a cancellation, has no message.
  if (!sent.length) return { step: 'sending', learned: { result: 'cancelled' } };
  const { id } = parseMessage(only(sent).args.message);

  const mailbox = c.mailbox[other(t.from)];
  const block = BigInt(await destination.readContract({ address: mailbox, abi, functionName: 'processedAt', args: [id] }));
  if (block) {
    const logs = await destination.getContractEvents({ address: mailbox, abi, eventName: 'ProcessId', args: { messageId: id }, fromBlock: block, toBlock: block }).catch(() => []);
    return { step: 'delivering', learned: { result: 'arrived', deliveryHash: logs[0]?.transactionHash } };
  }
  if (t.from === 'sepolia' && confirmations !== 'finalized') {
    const blocks = Number((await origin.getBlockNumber({ cacheTime: 0 })) - receipt.blockNumber);
    return { step: blocks < confirmations ? 'confirming' : 'delivering', blocks: Math.max(0, Math.min(blocks, confirmations)) };
  }
  const finalized = await origin.getBlock({ blockTag: 'finalized' });
  return { step: finalized.number < receipt.blockNumber ? 'confirming' : 'delivering' };
}

/** In the wallet a waiting transaction can be sped up or cancelled. It then has another hash but the same nonce. */
async function findReplacement(t: Transfer): Promise<Partial<Transfer> | undefined> {
  const origin = client(t.from);
  const tx = await fromAny(t.from, (rpc) => rpc.getTransaction({ hash: t.hash }).catch(missing(TransactionNotFoundError)));
  if (tx) return t.nonce === undefined ? { nonce: tx.nonce } : undefined;
  // RPCs behind one address can disagree for a moment, so wait before believing that it is gone.
  if (t.nonce === undefined || Date.now() - t.sentAt < 60_000) return undefined;
  if (await origin.getTransactionCount({ address: t.account }) <= t.nonce) return undefined;
  const latest = await origin.getBlockNumber({ cacheTime: 0 });
  const logs = await origin.getContractEvents({
    address: router(t.asset, t.from), abi, eventName: 'SentTransferRemote', args: { recipient: pad(t.account) },
    fromBlock: latest > 95n ? latest - 95n : 0n, toBlock: latest, // the QMS RPC allows 100 blocks
  });
  for (const { transactionHash } of logs) {
    const found = await origin.getTransaction({ hash: transactionHash });
    if (found.nonce === t.nonce && found.from.toLowerCase() === t.account.toLowerCase()) return { hash: transactionHash };
  }
  // Replaced by something that is not a transfer, or longer ago than we can search.
  return Date.now() - t.sentAt < 10 * 60_000 ? { result: 'cancelled' } : undefined;
}
