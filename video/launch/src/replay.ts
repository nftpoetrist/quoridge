// Answers the site's questions to both chains the way they stood at a moment in the past.
// Every answer comes from the real networks: "latest" is replaced by the block that was the newest at that moment, and a
// transaction that was not in a block yet is not there. Nothing is made up and nothing is sent.
// One thing is not recorded anywhere: when a QMS block became final. The newest block that is at least 2 blocks and 20
// seconds old counts as final, which is the short end of what was measured (docs/QMS-NETWORK.md: 2-3 blocks, 23-35 s).
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

type ChainName = 'sepolia' | 'qms';
// These two keep old state; the usual first RPC of the site only keeps about two days.
const SOURCES: Record<ChainName, string[]> = { sepolia: ['https://sepolia.gateway.tenderly.co', 'https://sepolia.drpc.org'], qms: ['https://rpc.testnet.qms.finance'] };
const cache = fileURLToPath(new URL('../.cache/rpc', import.meta.url));
mkdirSync(cache, { recursive: true });
const hex = (n: number) => `0x${n.toString(16)}`;

async function ask(chain: ChainName, method: string, params: unknown[]): Promise<{ result?: any; error?: any }> {
  const file = join(cache, `${createHash('sha256').update(JSON.stringify([chain, method, params])).digest('hex').slice(0, 32)}.json`);
  if (existsSync(file)) return JSON.parse(readFileSync(file, 'utf8'));
  let last: unknown;
  for (let round = 0; round < 4; round++) for (const url of SOURCES[chain]) {
    try {
      const reply = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: AbortSignal.timeout(15_000) });
      const { result, error } = await reply.json() as any;
      // A call that the contract refuses is an answer; a busy or pruned node is not.
      const refused = error && (error.code === 3 || /revert/i.test(error.message ?? ''));
      if (error && !refused) { last = error; continue; }
      const answer = error ? { error } : { result: result ?? null };
      if (result !== null || method === 'eth_call') writeFileSync(file, JSON.stringify(answer));
      return answer;
    } catch (error) { last = error; }
    await new Promise((resolve) => setTimeout(resolve, 300 * (round + 1)));
  }
  throw new Error(`${chain} ${method}: ${JSON.stringify(last) ?? last}`);
}

/** The blocks of a chain around a moment, so that a time can be turned into the block that was the newest then. */
async function blocks(chain: ChainName, near: number, before: number, after: number) {
  const list = await Promise.all(Array.from({ length: before + after + 1 }, async (_, i) => {
    const number = near - before + i, { result } = await ask(chain, 'eth_getBlockByNumber', [hex(number), false]);
    return { number, time: Number(result.timestamp) };
  }));
  return list;
}

export async function past(anchors: Record<ChainName, number>, clock: () => number) {
  const known = { sepolia: await blocks('sepolia', anchors.sepolia, 24, 24), qms: await blocks('qms', anchors.qms, 24, 36) };
  const newest = (chain: ChainName, time: number) => {
    const found = known[chain].filter((b) => b.time <= time).at(-1);
    if (!found || found === known[chain].at(-1)) throw new Error(`No blocks known for ${chain} at ${time}`);
    return found.number;
  };
  const final = (chain: ChainName) => Math.min(newest(chain, clock()) - 2, newest(chain, clock() - (chain === 'qms' ? 20 : 900)));
  const at = (chain: ChainName, tag: unknown) => (tag === undefined || tag === 'latest' || tag === 'pending' ? hex(newest(chain, clock())) : tag === 'finalized' || tag === 'safe' ? hex(final(chain)) : tag as string);
  const tagged: Record<string, number> = { eth_call: 1, eth_estimateGas: 1, eth_getBalance: 1, eth_getCode: 1, eth_getTransactionCount: 1, eth_getBlockByNumber: 0, eth_feeHistory: 1, eth_getStorageAt: 2 };

  return async function answer(chain: ChainName, method: string, params: any[] = []): Promise<{ result?: any; error?: any }> {
    if (method === 'eth_blockNumber') return { result: hex(newest(chain, clock())) };
    if (method === 'eth_chainId') return { result: chain === 'qms' ? '0x4c18' : '0xaa36a7' };
    if (method in tagged) {
      const args = [...params];
      args[tagged[method]!] = at(chain, args[tagged[method]!]);
      return ask(chain, method, args);
    }
    if (method === 'eth_getTransactionReceipt' || method === 'eth_getTransactionByHash') {
      const { result } = await ask(chain, method, params);
      return { result: result && Number(result.blockNumber) <= newest(chain, clock()) ? result : null };
    }
    if (method === 'eth_getLogs') return ask(chain, method, [{ ...params[0], fromBlock: at(chain, params[0].fromBlock), toBlock: at(chain, params[0].toBlock) }]);
    throw new Error(`Not answered in a replay: ${method}`);
  };
}
