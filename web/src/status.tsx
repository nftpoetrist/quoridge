// One transfer from the wallet to the other network.
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Component, lazy, Suspense, useEffect, useRef, useState, type ReactNode } from 'react';
import { useAccount, useSwitchChain, useWatchAsset } from 'wagmi';
import type { Address } from 'viem';
import { isCoin, routerOf, symbol } from './assets.ts';
import { chainOf, confirmations, contracts, other, type Side } from './chains.ts';
import { Fade } from './fade.tsx';
import { amountsChanged, useOwner, useStopped } from './form.ts';
import { followEvery } from './network.ts';
import { transferStore } from './store.ts';
import { readProgress, type Transfer } from './transfer.ts';
import { short } from './units.ts';

// Seconds. Measured on the real testnets, block to block without a delay: 95-167 from Sepolia, 29-112 from QMS.
const USUAL = { sepolia: 150, qms: 110 };
const LATE = 10 * 60;

/** `open`: for the card, not for the list. */
const useProgress = (t: Transfer, open = false) => useQuery({
  queryKey: ['progress', t.hash, t.nonce], queryFn: () => readProgress(t), enabled: !t.result && !!contracts, refetchInterval: () => followEvery(t.sentAt, open), retry: 1,
  placeholderData: (old) => old, // learning the nonce changes the key; do not jump back meanwhile
});

/** Follows every unfinished transfer, also while the form is open. */
export function Followers() {
  return transferStore.use().filter((t) => !t.result).map((t) => <Follower key={t.id} transfer={t} />);
}
function Follower({ transfer }: { transfer: Transfer }) {
  const { data, dataUpdatedAt } = useProgress(transfer);
  const queries = useQueryClient();
  const reads = useRef(0);
  useEffect(() => { if (data?.learned) transferStore.update(transfer.id, data.learned); }, [data, transfer.id]);
  // Once the transaction is in a block, the balance, the room left today and the fee are out of date. They are read
  // again then, and once more a poll later, in case the RPC that answers them is a block behind the one that saw it.
  useEffect(() => {
    if (!data || data.step === 'sending' || reads.current >= 2) return;
    reads.current++;
    amountsChanged(queries);
  }, [dataUpdatedAt]);
  return null;
}

// The passport and its ML-DSA code load only once a transfer is about to arrive, so the bridge stays light.
type PassportModule = typeof import('./passport.tsx');
let passport: PassportModule | undefined;
const loadPassport = () => import('./passport.tsx').then((module) => (passport = module));
export const preloadPassport = () => { if (!passport) void loadPassport().catch(() => {}); };
const LazyPassport = lazy(() => loadPassport().then((module) => ({ default: module.Passport })));

/** Shows the plain card if the passport cannot be loaded or drawn. */
class Fallback extends Component<{ plain: ReactNode; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() { return this.state.failed ? this.props.plain : this.props.children; }
}

export const summary = (t: Transfer) => ({ arrived: 'Arrived', failed: 'Failed', cancelled: 'Cancelled' })[t.result!] ?? 'On its way';

export function Status({ transfer: t, close }: { transfer: Transfer; close: () => void }) {
  const { data, isError } = useProgress(t, true);
  const halted = useStopped();
  const owner = useOwner()(t.account);
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (t.result) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [t.result]);

  const to = other(t.from);
  const source = chainOf[t.from], target = chainOf[to];
  const step = data?.step ?? 'sending';
  const stopped = t.result === 'failed' || t.result === 'cancelled';
  const seconds = Math.max(0, (now - t.sentAt) / 1000);
  const left = USUAL[t.from] - seconds;

  const state = (done: boolean, current: boolean) => (done ? 'done' : current ? 'now' : undefined);
  const arrived = t.result === 'arrived';
  // Once arrived, the card becomes the transfer's passport; loaded already, it appears at once. The choice is
  // kept: switching from the lazy component to the loaded one later would start the checks again.
  const chosen = useRef<typeof LazyPassport | PassportModule['Passport']>(undefined);
  if (arrived && !chosen.current) chosen.current = passport?.Passport ?? LazyPassport;
  const Passport = chosen.current ?? LazyPassport;
  useEffect(() => { if (step === 'delivering') preloadPassport(); }, [step]);
  const about = arrived ? `It is in ${owner ? `the account ${owner}` : 'your wallet'} on ${target.name}`
    : t.result === 'failed' ? `${source.name} rejected the transaction. Your ${symbol(t.asset, t.from)} did not move; only the network fee was paid`
    : t.result === 'cancelled' ? 'This transaction was replaced in your wallet, and no transfer was sent'
    : isError ? 'The network cannot be reached right now. The transfer goes on without this page'
    : halted ? `${chainOf[halted].name} is not producing blocks right now. The transfer waits and continues once it is back`
    : seconds > LATE && step === 'sending' ? `${source.name} has not included it yet. You can speed it up or cancel it in your wallet`
    : seconds > LATE ? 'This takes longer than usual. The daily limit may be used up, or the services offline. The transfer waits and continues by itself'
    : `${left > 90 ? `About ${Math.round(left / 60)} minutes left` : left > 45 ? 'About a minute left' : left > 0 ? 'Less than a minute left' : 'Any moment now'}. You can close this page`;

  const token = isCoin(t.asset, to) ? undefined : routerOf(t.asset, to);
  // Side by side on a wide screen when there are two, so that the card stays within a laptop screen.
  // The network does not have it after a long time. It may never come, so the entry can be taken off the list.
  const forgotten = !!data && step === 'sending' && !t.result && seconds > LATE;
  const buttons = <div className="actions">
    <button type="button" className="submit" onClick={() => { if (t.result) transferStore.remove(t.id); close(); }}>New transfer</button>
    {/* A network's own coin is already in the wallet; the bridge's token is not, until it is added. */}
    {forgotten && <button type="button" className="submit quiet" onClick={() => { transferStore.remove(t.id); close(); }}>Remove from the list</button>}
    {arrived && token && <ShowToken side={to} address={token} name={symbol(t.asset, to)} decimals={18} />}
  </div>;
  const plain = (
    <div className="card">
      <div className="status">
        <h1>{arrived ? 'Transfer complete' : stopped ? 'Transfer not sent' : 'Transfer on its way'}</h1>
        <p className="sum">{short(BigInt(t.amount))} <small>{symbol(t.asset, t.from)}</small></p>
        <ol className="steps">
          <li className={stopped ? 'bad' : state(arrived || step !== 'sending', true)}>
            {t.result === 'failed' ? `Failed on ${source.name}` : t.result === 'cancelled' ? `Cancelled on ${source.name}` : arrived || step !== 'sending' ? `Sent on ${source.name}` : `Waiting for ${source.name}`}
            <a href={`${source.blockExplorers!.default.url}/tx/${t.hash}`} target="_blank" rel="noopener noreferrer">View<span className="visually-hidden"> on {source.name}</span></a>
          </li>
          {!stopped && <>
            <li className={state(arrived || step === 'delivering', step === 'confirming')}>
              {arrived || step === 'delivering' ? 'Confirmed' : t.from === 'sepolia' ? 'Waiting for blocks' : 'Waiting for finality'}
              {step === 'confirming' && !arrived && data?.blocks !== undefined && <span className="count">{data.blocks} of {confirmations}</span>}
            </li>
            <li className={state(arrived, step === 'delivering')}>
              {arrived ? `Arrived on ${target.name}` : step === 'delivering' ? 'Signing and delivering' : `Arrives on ${target.name}`}
              {t.deliveryHash && <a href={`${target.blockExplorers!.default.url}/tx/${t.deliveryHash}`} target="_blank" rel="noopener noreferrer">View<span className="visually-hidden"> on {target.name}</span></a>}
            </li>
          </>}
        </ol>
        <p className={`about${stopped || isError || (!arrived && (halted || seconds > LATE)) ? ' error' : ''}`} aria-live="polite">{about}</p>
      </div>
      {buttons}
    </div>
  );
  if (!arrived) return plain;
  return (
    <Fallback key={t.id} plain={plain}>
      <Suspense fallback={plain}><Passport from={t.from} hash={t.hash}>{buttons}</Passport></Suspense>
    </Fallback>
  );
}

/** Wallets do not show an unknown token by themselves. `side` is the network the token is on. */
export function ShowToken({ side, address, name, decimals }: { side: Side; address: Address; name: string; decimals: number }) {
  const { chainId } = useAccount();
  const { switchChainAsync } = useSwitchChain();
  const { watchAssetAsync } = useWatchAsset();
  const [state, setState] = useState<'idle' | 'asking' | 'added' | 'failed'>('idle');
  const chain = chainOf[side];
  async function add() {
    setState('asking');
    try {
      // A wallet adds a token to the network it is on. Some wallets refuse a switch to the network they are already on.
      if (chainId !== chain.id) await switchChainAsync({ chainId: chain.id });
      setState(await watchAssetAsync({ type: 'ERC20', options: { address, symbol: name, decimals } }) ? 'added' : 'failed');
    } catch { setState('failed'); }
  }
  return (
    <button type="button" className="submit quiet" disabled={state === 'asking' || state === 'added'} onClick={add}>
      <Fade of={{ idle: `Show ${name} in my wallet`, asking: 'Check your wallet', added: `${name} added to your wallet`, failed: 'Not added. Try again' }[state]} />
    </button>
  );
}
