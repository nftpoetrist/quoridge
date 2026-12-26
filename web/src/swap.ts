// Swapping on Qwap and following a swap, without any interface. The wallet calls Qwap's router directly; the bridge,
// its signers and its limits have no part in it. Everything happens on QMS Testnet.
import { BaseError, encodeFunctionData, erc20Abi, ExecutionRevertedError, isAddressEqual, keccak256, maxUint256, multicall3Abi, parseAbi, parseEventLogs, TransactionReceiptNotFoundError, type Address, type Hash } from 'viem';
import { sendTransaction } from 'wagmi/actions';
import { fromAny, missing, qms } from './chains.ts';
import { client, gasLimit, needsFee, noCoins, readGasPrice, readQmsPulse, Refusal, stoppedSide, stoppedText, trace, type GasPrice, type Sent } from './network.ts';
import { minimumOf, quote, type Quote, type Reserves } from './quote.ts';
import { isNative, poolAbi, pools, ROUTER, ROUTER_CODE, routerAbi, tokenIds, tokens, WQMS, wqmsAbi, type TokenId } from './qwap.ts';
import { config } from './wallet.ts';

/** Multicall3: several reads in one request, all from the same block. */
const multicallAddress = qms.contracts.multicall3.address;
const tokenAbi = parseAbi(['function symbol() view returns (string)', 'function decimals() view returns (uint8)']);

// Price impact, from 0 to 1. The thresholds of Uniswap's own interface.
export const HIGH_IMPACT = 0.03, VERY_HIGH_IMPACT = 0.05, REFUSED_IMPACT = 0.15;
/** Whether a loss is so much larger than the one that was seen that it has to be seen again. The pools change a little with every block. */
export const lossGrew = (seen: number, now: number) => now >= VERY_HIGH_IMPACT && now > seen + 0.01;
/** How long a swap may wait for its block, in seconds. The longest ordinary gap between two blocks was 52 s. */
const DEADLINE = 600;

// ---------- reading ----------

export const CHANGED = 'Qwap has changed on QMS Testnet, so swaps are closed here';
/** Refuses unless the contracts are the ones this page was written for. */
async function checkRouter() {
  const code = await client('qms').getCode({ address: ROUTER });
  if (!code || keccak256(code) !== ROUTER_CODE) throw new Refusal(CHANGED);
}
/** The router and the tokens, once when the form opens. The router is checked again before every swap. */
export async function checkVenue() {
  const [, ...found] = await Promise.all([
    checkRouter(),
    client('qms').multicall({ multicallAddress, contracts: tokenIds.map((id) => ({ address: tokens[id].address, abi: tokenAbi, functionName: 'symbol' }) as const) }),
    client('qms').multicall({ multicallAddress, contracts: tokenIds.map((id) => ({ address: tokens[id].address, abi: tokenAbi, functionName: 'decimals' }) as const) }),
  ]);
  const [symbols, decimals] = found;
  if (tokenIds.some((id, i) => symbols[i]!.result !== (isNative(id) ? 'WQMS' : id) || decimals[i]!.result !== tokens[id].decimals)) throw new Refusal(CHANGED);
  return true;
}

/** What every pool holds, in one request. A pool that is missing or empty is left out. */
export async function readReserves(): Promise<Reserves> {
  const held = await client('qms').multicall({ multicallAddress, contracts: pools.map(({ address }) => ({ address, abi: poolAbi, functionName: 'getReserves' }) as const) });
  const reserves: Reserves = {};
  let failure: unknown;
  pools.forEach(({ tokens: [a, b] }, i) => {
    const { result, error } = held[i]!;
    if (!result) { failure = error; return; }
    reserves[`${a}/${b}`] = [result[0], result[1]];
    reserves[`${b}/${a}`] = [result[1], result[0]];
  });
  // viem reports a network that does not answer as a failure of every call, which must not look like pools that are gone.
  if (failure && !Object.keys(reserves).length) throw failure;
  return reserves;
}

export interface Holdings {
  /** What there is of the token to be sold, and of the one to be bought. */
  token: bigint;
  bought: bigint;
  /** QMS, which pays the network fee. The same as `token` when QMS is sold. */
  coins: bigint;
  /** What the router may take of the token to be sold. QMS needs no approval. */
  allowed: bigint;
}
export async function readHoldings(sell: TokenId, buy: TokenId, account: Address): Promise<Holdings> {
  const held = (id: TokenId) => ({ address: tokens[id].address, abi: erc20Abi, functionName: 'balanceOf', args: [account] }) as const;
  // The coin stands in the list whatever is chosen, so asking for WQMS in its place costs nothing and is not looked at.
  const [coins, sold, bought, allowed] = await client('qms').multicall({ multicallAddress, allowFailure: false, contracts: [
    { address: multicallAddress, abi: multicall3Abi, functionName: 'getEthBalance', args: [account] }, held(sell), held(buy),
    { address: tokens[sell].address, abi: erc20Abi, functionName: 'allowance', args: [account, ROUTER] },
  ] });
  return { coins, token: isNative(sell) ? coins : sold, bought: isNative(buy) ? coins : bought, allowed: isNative(sell) ? maxUint256 : allowed };
}

// ---------- fees ----------

/**
 * What the RPC estimates for an approval, a swap over one pool and over two, rounded up: 46,639, 132,969 and 161,152 at most,
 * read for all pairs on 25 December 2026 for an account that never had the token. Only for what the page shows and keeps
 * back; the transaction gets an estimate of its own.
 */
const APPROVAL_GAS = 50_000n, SWAP_GAS = [135_000n, 165_000n];
export function feeOf(price: GasPrice, path: TokenId[], approve: boolean) {
  const gas = (SWAP_GAS[path.length - 2] ?? SWAP_GAS.at(-1)!) + (approve ? APPROVAL_GAS : 0n);
  return { likely: gas * price.likely, most: gasLimit(gas) * price.maxFeePerGas };
}

// ---------- sending ----------

export interface Order {
  sell: TokenId;
  buy: TokenId;
  amount: bigint;
  /** The least the page has promised. What is sent never asks for less. */
  minimum: bigint;
  /** In hundredths of a percent. */
  tolerance: number;
  /** The price impact that was on the screen, from 0 to 1. */
  impact: number;
  account: Address;
}

/** The transaction of a swap. What comes back always goes to the sender's own address. */
function swapCall({ sell, buy, amount, account }: Order, route: TokenId[], minimum: bigint, deadline: bigint) {
  const path = route.map((id) => tokens[id].address);
  const data = isNative(sell) ? encodeFunctionData({ abi: routerAbi, functionName: 'swapExactETHForTokens', args: [minimum, path, account, deadline] })
    : encodeFunctionData({ abi: routerAbi, functionName: isNative(buy) ? 'swapExactTokensForETH' : 'swapExactTokensForTokens', args: [amount, minimum, path, account, deadline] });
  return { account, to: ROUTER, data, value: isNative(sell) ? amount : 0n };
}
/** Exactly the amount, and only for the router: nothing is left over that somebody could use later. */
const approveCall = ({ sell, amount, account }: Order) => ({
  account, to: tokens[sell].address, data: encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [ROUTER, amount] }), value: 0n,
});
type Call = ReturnType<typeof swapCall>;

const MOVED = 'The price moved. Look at the new amount, then try again';
/** The gas limit for a transaction. The estimate runs all of it, so what would fail on chain fails here. */
async function limitFor(call: Call) {
  try {
    return gasLimit(await client('qms').estimateGas(call));
  } catch (error) {
    const refused = error instanceof BaseError && error.walk((e) => e instanceof ExecutionRevertedError);
    if (!refused) throw error; // the network did not answer
    throw new Refusal(refused.message.includes('INSUFFICIENT_OUTPUT_AMOUNT') ? MOVED : 'This swap would fail right now, so nothing was sent. Try again in a moment');
  }
}

/** What is ready to be confirmed in the wallet: the approval if there has to be one first, otherwise the swap. */
export type Ready = { request: Call & { gas: bigint } & Omit<GasPrice, 'likely'> } & ({ step: 'approve' } | { step: 'swap'; quote: Quote; deadline: bigint });

/**
 * Reads everything again right before the wallet opens. Throws a Refusal if the swap could fail, or would give less than
 * the page has promised.
 */
export async function checkSwap(order: Order): Promise<Ready> {
  const { sell, buy, amount, account, tolerance } = order;
  const [id, pulse, , reserves, held, { likely: _, ...price }] = await Promise.all([
    client('qms').getChainId(), readQmsPulse(), checkRouter(), readReserves(), readHoldings(sell, buy, account), readGasPrice('qms'),
  ]);
  if (id !== qms.id) throw new Error('An RPC answers for another network');
  if (stoppedSide(pulse) === 'qms') throw new Refusal(stoppedText('qms'));
  const now = quote(reserves, sell, buy, amount);
  if (!now || now.impact >= REFUSED_IMPACT) throw new Refusal('Qwap cannot take this amount right now');
  if (now.out < order.minimum || lossGrew(order.impact, now.impact)) throw new Refusal(MOVED);
  if (amount > held.token) throw new Refusal(`You do not have enough ${sell}`);
  if (!held.coins) throw new Refusal(noCoins('qms'));
  const prepare = async (call: Call) => {
    const gas = await limitFor(call);
    const most = gas * price.maxFeePerGas;
    if (held.coins < call.value + most) throw new Refusal(needsFee('qms', most));
    return { ...call, ...price, gas };
  };
  if (held.allowed < amount) return { step: 'approve', request: await prepare(approveCall(order)) };
  // Never below what was promised, and closer when the price has got better in the meantime.
  const closer = minimumOf(now.out, tolerance);
  // From the time of the newest block: the clock of this computer may be wrong.
  const deadline = BigInt(pulse.qms + DEADLINE);
  return { step: 'swap', quote: now, deadline, request: await prepare(swapCall(order, now.path, closer > order.minimum ? closer : order.minimum, deadline)) };
}

export const send = ({ request }: Ready): Promise<Hash> => sendTransaction(config, { ...request, chainId: qms.id });

/** Waits until the router may take the amount. The wallet lets a person lower it, speed the transaction up or cancel it. */
export async function awaitApproval(order: Order, hash: Hash) {
  // Follows a replacement by itself.
  const { status } = await client('qms').waitForTransactionReceipt({ hash, timeout: 180_000, pollingInterval: 2000 }).catch(() => {
    throw new Refusal('The approval has not gone through yet, so nothing was swapped. Look at it in your wallet');
  });
  if (status === 'success') {
    // The next answer may come from an RPC node that is a block behind.
    let answered = false;
    for (let tries = 0; tries < 8; tries++) {
      const held = await readHoldings(order.sell, order.buy, order.account).catch(() => undefined);
      if (held && held.allowed >= order.amount) return;
      answered ||= !!held;
      await new Promise((resolve) => setTimeout(resolve, 1500));
    }
    if (!answered) throw new Refusal('The approval went through, but then the network did not answer, so nothing was swapped. Try again in a moment');
  }
  throw new Refusal(`Qwap was not allowed to use this much ${order.sell}, so nothing was swapped`);
}

// ---------- following ----------

export interface Swap extends Sent {
  /** The first hash. Stays the same when the transaction is replaced. */
  id: Hash;
  sell: TokenId;
  buy: TokenId;
  /** What is sold, in the smallest unit, as text so that it can be stored. */
  amount: string;
  /** In seconds. A block after this refuses the swap. */
  deadline: number;
  /** The end of it. Absent while the swap waits for its block. `lost`: the network never knew it, so the page cannot tell. */
  result?: 'done' | 'failed' | 'expired' | 'cancelled' | 'lost';
  /** What really arrived, read from the transaction. */
  received?: string;
}

/** What there is to learn about a swap that has not ended. Nothing while it waits. */
export async function readSwap(s: Swap): Promise<Partial<Swap>> {
  const receipt = await fromAny('qms', (rpc) => rpc.getTransactionReceipt({ hash: s.hash }).catch(missing(TransactionReceiptNotFoundError)));
  if (!receipt) {
    const found = await trace('qms', s);
    if (!found || !('gone' in found)) return found ?? {};
    // After its deadline neither the swap nor a sped up copy of it can happen any more. Without the nonce nobody can say
    // whether the wallet has replaced it before.
    return found.gone <= s.deadline ? {} : { result: s.nonce === undefined ? 'lost' : 'expired' };
  }
  if (receipt.status === 'reverted') {
    const block = await client('qms').getBlock({ blockNumber: receipt.blockNumber });
    return { result: Number(block.timestamp) > s.deadline ? 'expired' : 'failed' };
  }
  const received = isNative(s.buy)
    // The router unwraps exactly what it pays out.
    ? parseEventLogs({ abi: wqmsAbi, logs: receipt.logs }).filter((log) => isAddressEqual(log.address, WQMS) && isAddressEqual(log.args.src, ROUTER)).map((log) => log.args.wad)
    : parseEventLogs({ abi: erc20Abi, eventName: 'Transfer', logs: receipt.logs }).filter((log) => isAddressEqual(log.address, tokens[s.buy].address) && isAddressEqual(log.args.to, s.account)).map((log) => log.args.value);
  // A replacement that does something else, for example a cancellation, brings nothing in.
  if (!received.length) return { result: 'cancelled' };
  return { result: 'done', received: String(received.reduce((sum, value) => sum + value, 0n)) };
}
