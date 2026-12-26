// One swap from the wallet to its end.
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { qms } from './chains.ts';
import { amountsChanged, useOwner, useStopped } from './form.ts';
import { followEvery } from './network.ts';
import { isNative, tokens } from './qwap.ts';
import { ShowToken } from './status.tsx';
import { swapStore } from './store.ts';
import { readSwap, type Swap } from './swap.ts';
import { fine } from './units.ts';

/** Seconds after which a swap takes longer than usual. 99 of 100 blocks came within 39 s of the one before. */
const LATE = 60;

/** `open`: for the card, not for the list. */
const useProgress = (s: Swap, open = false) => useQuery({ queryKey: ['swap', s.hash, s.nonce], queryFn: () => readSwap(s), enabled: !s.result, refetchInterval: () => followEvery(s.sentAt, open), retry: 1 });

/** Follows every unfinished swap, also while a form is open. */
export function SwapFollowers() {
  return swapStore.use().filter((s) => !s.result).map((s) => <Follower key={s.id} swap={s} />);
}
function Follower({ swap }: { swap: Swap }) {
  const { data } = useProgress(swap);
  const queries = useQueryClient();
  useEffect(() => {
    if (!data || !Object.keys(data).length) return;
    swapStore.update(swap.id, data);
    if (!data.result) return;
    amountsChanged(queries);
    // Once more a poll later, in case the RPC that answers is a block behind the one that saw the swap.
    setTimeout(() => amountsChanged(queries), 4000);
  }, [data, swap.id]);
  return null;
}

export const swapSummary = (s: Swap) => ({ done: 'Done', failed: 'Failed', expired: 'Expired', cancelled: 'Cancelled', lost: 'Not found' })[s.result!] ?? 'On its way';

export function SwapStatus({ swap: s, close }: { swap: Swap; close: () => void }) {
  const { isError } = useProgress(s, true);
  const halted = useStopped() === 'qms';
  const other = useOwner()(s.account);
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (s.result) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [s.result]);

  const amount = (value: string, id: Swap['sell']) => fine(BigInt(value), tokens[id].decimals);
  const done = s.result === 'done', lost = s.result === 'lost', stopped = !!s.result && !done;
  const late = !s.result && (now - s.sentAt) / 1000 > LATE;
  const kept = `Your ${s.sell} did not move; only the network fee was paid`;
  const about = done ? `You paid ${amount(s.amount, s.sell)} ${s.sell}. What you received is in ${other ? `the account ${other}` : 'your wallet'}`
    : s.result === 'failed' ? `The swap was refused, most likely because the price moved further than your limit. ${kept}`
    : s.result === 'expired' ? `The swap waited for more than 10 minutes, so it was called off. Your ${s.sell} did not move; at most the network fee was paid`
    : s.result === 'cancelled' ? 'This transaction was replaced in your wallet, and nothing was swapped'
    : lost ? `${qms.name} does not know this transaction. Look at your wallet's activity to see what became of it`
    : isError ? 'The network cannot be reached right now. The swap goes on without this page'
    : halted ? `${qms.name} is not producing blocks right now. If that lasts for more than 10 minutes, the swap is called off and your ${s.sell} stays where it is`
    : late ? `${qms.name} has not included it yet. You can speed it up or cancel it in your wallet`
    : 'This usually takes less than half a minute. You can close this page';
  return (
    <div className="card">
      <div className="status">
        <h1>{done ? 'Swap complete' : lost ? 'Swap not found' : stopped ? 'Nothing was swapped' : 'Swap on its way'}</h1>
        <p className="sum">{done ? amount(s.received!, s.buy) : amount(s.amount, s.sell)} <small>{done ? s.buy : `${s.sell} to ${s.buy}`}</small></p>
        <ol className="steps">
          <li className={stopped ? 'bad' : done ? 'done' : 'now'}>
            {done ? `Swapped on ${qms.name}` : stopped ? `${swapSummary(s)} on ${qms.name}` : `Waiting for ${qms.name}`}
            <a href={`${qms.blockExplorers.default.url}/tx/${s.hash}`} target="_blank" rel="noopener noreferrer">View<span className="visually-hidden"> on {qms.name}</span></a>
          </li>
        </ol>
        <p className={`about${!done && (stopped || isError || halted || late) ? ' error' : ''}`} aria-live="polite">{about}</p>
      </div>
      <div className="actions">
        <button type="button" className="submit" onClick={() => { if (s.result) swapStore.remove(s.id); close(); }}>New swap</button>
        {/* QMS is in every wallet already; a token is not, until it is added. */}
        {done && !isNative(s.buy) && <ShowToken side="qms" address={tokens[s.buy].address} name={s.buy} decimals={tokens[s.buy].decimals} />}
      </div>
    </div>
  );
}
