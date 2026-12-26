// What a swap gives, worked out from the reserves of the pools with the arithmetic of Qwap's own contracts.
// Only arithmetic: nothing here asks a network. test/quote.ts compares it with the router.
import { tokens, type TokenId } from './qwap.ts';

/** The reserves of a pool seen from one side: what it holds of the token paid in, then of the token paid out. */
export type Reserves = Partial<Record<`${TokenId}/${TokenId}`, readonly [bigint, bigint]>>;

export interface Quote {
  path: TokenId[];
  /** What the swap gives at these reserves, the pool fee taken off. */
  out: bigint;
  /** How much worse the price gets by the swap itself, from 0 to 1, without the pool fee. */
  impact: number;
}

/** Every pool keeps 0.3% of what is paid in. */
const KEPT = 0.997;
export const poolFee = (path: TokenId[]) => 1 - KEPT ** (path.length - 1);

/** The pools along a path, or undefined if one is missing or empty. */
function along(reserves: Reserves, path: TokenId[]) {
  const found = path.slice(1).map((to, i) => reserves[`${path[i]!}/${to}`]);
  return found.every((pool) => !!pool && pool[0] > 0n && pool[1] > 0n) ? found as (readonly [bigint, bigint])[] : undefined;
}

/**
 * The direct pool, or two pools with QMS in the middle. Compared on 25 December 2026 with every other route over the five
 * tokens, see test/quote.ts: none is better by 1%, except for less than about 2 QMS over a pool with a few cents in it.
 * The direct pool alone would not do: for WETH/USDC it gave 22% of the better route.
 */
const routes = (sell: TokenId, buy: TokenId): TokenId[][] => [[sell, buy], ...(sell === 'QMS' || buy === 'QMS' ? [] : [[sell, 'QMS', buy] as TokenId[]])];

function follow(reserves: Reserves, path: TokenId[], amount: bigint): Quote | undefined {
  const found = along(reserves, path);
  if (!found) return undefined;
  let out = amount, kept = 1;
  for (const [paidIn, paidOut] of found) {
    const counted = out * 997n;
    kept *= Number(paidIn * 1000n) / Number(paidIn * 1000n + counted);
    out = (counted * paidOut) / (paidIn * 1000n + counted); // UniswapV2Library.getAmountOut
  }
  return { path, out, impact: 1 - kept };
}

/** The better route for an amount, or undefined if there is no pool for it. */
export function quote(reserves: Reserves, sell: TokenId, buy: TokenId, amount: bigint): Quote | undefined {
  return routes(sell, buy).map((path) => follow(reserves, path, amount)).reduce((best, next) => (next && (!best || next.out > best.out) ? next : best), undefined);
}

/**
 * What one whole token gives while the amount is too small to move the price, the pool fee taken off. Over the route that a
 * small but real amount takes, a ten thousandth of the pool: a nearly empty pool may name a better price that nobody gets.
 */
export function spot(reserves: Reserves, sell: TokenId, buy: TokenId): number | undefined {
  const deep = reserves[`${sell}/${sell === 'QMS' ? buy : 'QMS'}`]?.[0] ?? 0n;
  const path = quote(reserves, sell, buy, deep / 10_000n)?.path;
  return path && along(reserves, path)!.reduce((rate, [paidIn, paidOut]) => (rate * KEPT * Number(paidOut)) / Number(paidIn), 1) * 10 ** (tokens[sell].decimals - tokens[buy].decimals);
}

/** The least the swap may give. The tolerance is in hundredths of a percent. */
export const minimumOf = (out: bigint, tolerance: number) => (out * BigInt(10_000 - tolerance)) / 10_000n;
