// Compares our quotes with Qwap's own router, read only, on the real QMS Testnet or on a fork.
// Run: node test/quote.ts [rpc]
import assert from 'node:assert/strict';
import { createPublicClient, http, keccak256, parseAbi } from 'viem';
import { chains } from '../../attester/src/testnet.ts';
import { FACTORY, poolAbi, pools, ROUTER, ROUTER_CODE, tokenIds, tokens, WQMS, type TokenId } from '../src/qwap.ts';
import { minimumOf, quote, spot, type Reserves } from '../src/quote.ts';

const multicallAddress = '0xcA11bde05977b3631167028862bE2a173976CA11';
const client = createPublicClient({ transport: http(process.argv[2] ?? chains.qmstestnet.rpcUrls[0]!) });
const abi = parseAbi([
  'function getPair(address, address) view returns (address)', 'function factory() view returns (address)', 'function WQMS() view returns (address)',
  'function getAmountsOut(uint256, address[]) view returns (uint256[])', 'function symbol() view returns (string)', 'function decimals() view returns (uint8)',
]);
let count = 0;
const ok = (name: string) => { count++; console.log(`ok    ${name}`); };

const blockNumber = await client.getBlockNumber();
const [code, pairs, held, names, decimals, own] = await Promise.all([
  client.getCode({ address: ROUTER, blockNumber }),
  client.multicall({ multicallAddress, blockNumber, allowFailure: false, contracts: pools.map((p) => ({ address: FACTORY, abi, functionName: 'getPair', args: [tokens[p.tokens[0]].address, tokens[p.tokens[1]].address] }) as const) }),
  client.multicall({ multicallAddress, blockNumber, allowFailure: false, contracts: pools.map((p) => ({ address: p.address, abi: poolAbi, functionName: 'getReserves' }) as const) }),
  client.multicall({ multicallAddress, blockNumber, allowFailure: false, contracts: tokenIds.map((id) => ({ address: tokens[id].address, abi, functionName: 'symbol' }) as const) }),
  client.multicall({ multicallAddress, blockNumber, allowFailure: false, contracts: tokenIds.map((id) => ({ address: tokens[id].address, abi, functionName: 'decimals' }) as const) }),
  client.multicall({ multicallAddress, blockNumber, allowFailure: false, contracts: [{ address: ROUTER, abi, functionName: 'factory' }, { address: ROUTER, abi, functionName: 'WQMS' }] }),
]);
assert.equal(keccak256(code!), ROUTER_CODE);
assert.deepEqual(own, [FACTORY, WQMS]);
ok('the router is the one we know, with the factory and WQMS we know');
assert.deepEqual(pools.map((p) => p.address), pairs);
ok(`the addresses of all ${pools.length} pools, worked out here, are the factory's`);
assert.deepEqual(names, tokenIds.map((id) => (id === 'QMS' ? 'WQMS' : id)));
assert.deepEqual(decimals, tokenIds.map((id) => tokens[id].decimals));
ok('every token has the name and the decimals we give it');

const reserves: Reserves = {};
pools.forEach(({ tokens: [a, b] }, i) => { const [x, y] = held[i]!; reserves[`${a}/${b}`] = [x, y]; reserves[`${b}/${a}`] = [y, x]; });

// From dust to more than a pool holds, for every pair, over every route of up to three pools.
const swaps = tokenIds.flatMap((sell) => tokenIds.filter((buy) => buy !== sell).map((buy) => [sell, buy] as const));
const through = (sell: TokenId, buy: TokenId) => {
  const middle = tokenIds.filter((id) => id !== sell && id !== buy);
  return [[sell, buy], ...middle.map((m) => [sell, m, buy]), ...middle.flatMap((m) => middle.filter((n) => n !== m).map((n) => [sell, m, n, buy]))];
};
const sizes = (sell: TokenId) => { const pool = reserves[`${sell}/${sell === 'QMS' ? 'USDC' : 'QMS'}`]![0]; return [1n, 12_345n, pool / 1_000_000n, pool / 100_000n, pool / 10_000n + 7n, pool / 100n, pool / 7n, pool * 3n]; };
/** Whether a pool holds at least a ten thousandth of what the pool with QMS holds of the same token, about 58 QMS. */
const isReal = (a: TokenId, b: TokenId) => ([a, b] as const).every((id, i) => reserves[`${a}/${b}`]![i]! * 10_000n >= reserves[`${id}/${id === 'QMS' ? 'USDC' : 'QMS'}`]![0]);
const asked = swaps.flatMap(([sell, buy]) => sizes(sell).flatMap((amount) => through(sell, buy).map((path) => ({ sell, buy, amount, path }))));
const answers: ({ status: string; result?: readonly bigint[] })[] = [];
const PART = 350; // one answer per call must stay within what the RPC lets a call use
await Promise.all(Array.from({ length: Math.ceil(asked.length / PART) }, async (_, part) => {
  const mine = asked.slice(part * PART, (part + 1) * PART);
  const got = await client.multicall({ multicallAddress, blockNumber, batchSize: 0, contracts: mine.map(({ amount, path }) => ({ address: ROUTER, abi, functionName: 'getAmountsOut', args: [amount, path.map((id) => tokens[id as TokenId].address)] }) as const) });
  got.forEach((answer, i) => { answers[part * PART + i] = answer as { status: string; result?: readonly bigint[] }; });
}));
let compared = 0, shortfall = 0, worst = '';
for (const [sell, buy] of swaps) for (const amount of sizes(sell)) {
  const theirs = asked.flatMap((a, i) => (a.sell === sell && a.buy === buy && a.amount === amount ? [{ path: a.path, out: answers[i]!.status === 'success' ? answers[i]!.result!.at(-1)! : 0n }] : []));
  const ours = quote(reserves, sell, buy, amount)!;
  const same = theirs.find(({ path }) => path.join() === ours.path.join())!;
  assert.equal(ours.out, same.out, `${amount} ${sell} -> ${buy} over ${ours.path}: we say ${ours.out}, the router ${same.out}`);
  // A pool with a few cents in it can name any price. What it can give is just as little, so for a small amount only routes
  // over real pools count. At block 214412 USDT/WBTC held 0.06 USDT, and going over it gave 45% more for 1 QMS and nothing
  // more for 2. From about 6 QMS on every route counts.
  const large = amount >= sizes(sell)[3]!;
  const best = theirs.filter(({ path }) => large || path.slice(1).every((to, i) => isReal(path[i]!, to))).reduce((a, b) => (b.out > a.out ? b : a));
  const lost = best.out ? 1 - Number(ours.out) / Number(best.out) : 0;
  // Amounts worth something: a millionth of the pool is about half a QMS.
  if (amount >= sizes(sell)[2]! && ours.impact < 0.15 && lost > shortfall) { shortfall = lost; worst = `${amount} ${sell} -> ${buy}: ${best.path.join(' > ')} gives ${(lost * 100).toFixed(3)}% more than ${ours.path.join(' > ')}`; }
  compared++;
}
ok(`${compared} quotes for ${swaps.length} pairs equal the router's to the last digit`);
assert.ok(!isReal('USDC', 'WETH') && isReal('USDC', 'USDT') && isReal('WETH', 'WBTC'), 'the depth of the pools has changed: look at the routes again');
// A longer way round may win by a hair now and then. It must never be worth much below the price impact we refuse.
assert.ok(shortfall < 0.01, `a route we do not look at is better by more than 1%: ${worst}`);
ok(`no other route over the five tokens is better by 1%, nearly empty pools aside (${worst || 'none is better at all'})`);

for (const [sell, buy] of swaps) {
  const amount = reserves[`${sell}/${sell === 'QMS' ? 'USDC' : 'QMS'}`]![0] / 10_000n;
  const found = quote(reserves, sell, buy, amount)!, rate = spot(reserves, sell, buy)!;
  const got = Number(found.out) / 10 ** tokens[buy].decimals, given = Number(amount) / 10 ** tokens[sell].decimals;
  // What the price impact says is lost is what is missing against the price of a tiny swap.
  assert.ok(Math.abs(1 - got / (given * rate) - found.impact) < 1e-3, `${sell} -> ${buy}: impact ${found.impact}, missing ${1 - got / (given * rate)}`);
}
ok('the price impact is exactly what a swap loses against the price of a tiny one');

assert.equal(minimumOf(1_000_000n, 50), 995_000n);
assert.equal(minimumOf(1n, 50), 0n);
assert.equal(minimumOf(999n, 0), 999n);
assert.equal(quote({}, 'QMS', 'USDC', 1n), undefined);
assert.equal(quote({ 'QMS/USDC': [0n, 0n] }, 'QMS', 'USDC', 1n), undefined);
assert.equal(spot({}, 'QMS', 'USDC'), undefined);
assert.equal(quote({ 'WETH/QMS': [1000n, 1000n], 'QMS/USDC': [1000n, 1000n] }, 'WETH', 'USDC', 10n)?.path.join(), 'WETH,QMS,USDC');
ok('no pool, an empty pool and a missing direct pool are handled, and the minimum is rounded down');
console.log(`${count} checks passed at block ${blockNumber}`);
