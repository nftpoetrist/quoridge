// One transfer from the wallet to the other network.
import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useSwitchChain, useWatchAsset } from 'wagmi';
import { removeTransfer, updateTransfer, useTransfers } from './store.ts';
import { other, readProgress, short, sides, type Transfer } from './transfer.ts';
import { confirmations, contracts, qms } from './wallet.ts';

// Seconds. Measured on the real testnets: 112-146 from Sepolia, 22-112 from QMS.
const USUAL = { sepolia: 150, qms: 110 };
const LATE = 10 * 60;

const useProgress = (t: Transfer) => useQuery({
  queryKey: ['progress', t.hash, t.nonce], queryFn: () => readProgress(t), enabled: !t.result && !!contracts, refetchInterval: 4000, retry: 1,
  placeholderData: (old) => old, // learning the nonce changes the key; do not jump back meanwhile
});

/** Follows every unfinished transfer, also while the form is open. */
export function Followers() {
  return useTransfers().filter((t) => !t.result).map((t) => <Follower key={t.id} transfer={t} />);
}
function Follower({ transfer }: { transfer: Transfer }) {
  const { data } = useProgress(transfer);
  useEffect(() => { if (data?.learned) updateTransfer(transfer.id, data.learned); }, [data, transfer.id]);
  return null;
}

export const summary = (t: Transfer) => ({ arrived: 'Arrived', failed: 'Failed', cancelled: 'Cancelled' })[t.result!] ?? 'On its way';

export function Status({ transfer: t, close }: { transfer: Transfer; close: () => void }) {
  const { data, isError } = useProgress(t);
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (t.result) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [t.result]);

  const source = sides[t.from].chain, target = sides[other(t.from)];
  const step = data?.step ?? 'sending';
  const stopped = t.result === 'failed' || t.result === 'cancelled';
  const seconds = Math.max(0, (now - t.sentAt) / 1000);
  const left = USUAL[t.from] - seconds;

  const state = (done: boolean, current: boolean) => (done ? 'done' : current ? 'now' : undefined);
  const arrived = t.result === 'arrived';
  const about = arrived ? `It is in your wallet on ${target.chain.name}`
    : t.result === 'failed' ? `${source.name} rejected the transaction. Your ${sides[t.from].symbol} did not move; only the network fee was paid`
    : t.result === 'cancelled' ? 'This transaction was replaced in your wallet, and no transfer was sent'
    : isError ? 'The network cannot be reached right now. The transfer goes on without this page'
    : seconds > LATE && step === 'sending' ? `${source.name} has not included it yet. You can speed it up or cancel it in your wallet`
    : seconds > LATE ? 'This takes longer than usual. The services of the bridge may be offline. The transfer waits and continues when they are back'
    : `${left > 90 ? `About ${Math.round(left / 60)} minutes left` : left > 45 ? 'About a minute left' : left > 0 ? 'Less than a minute left' : 'Any moment now'}. You can close this page`;

  return (
    <div className="card">
      <div className="status">
        <h1>{arrived ? 'Transfer complete' : stopped ? 'Transfer not sent' : 'Transfer on its way'}</h1>
        <p className="sum">{short(BigInt(t.amount))} <small>{sides[t.from].symbol}</small></p>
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
              {arrived ? `Arrived on ${target.chain.name}` : step === 'delivering' ? 'Signing and delivering' : `Arrives on ${target.chain.name}`}
              {t.deliveryHash && <a href={`${target.chain.blockExplorers!.default.url}/tx/${t.deliveryHash}`} target="_blank" rel="noopener noreferrer">View<span className="visually-hidden"> on {target.chain.name}</span></a>}
            </li>
          </>}
        </ol>
        <p className={`about${stopped || isError || (!arrived && seconds > LATE) ? ' error' : ''}`} aria-live="polite">{about}</p>
      </div>
      <button type="button" className="submit" onClick={() => { if (t.result) removeTransfer(t.id); close(); }}>New transfer</button>
      {arrived && t.from === 'sepolia' && <ShowToken />}
    </div>
  );
}

/** Wallets do not show an unknown token by themselves. */
function ShowToken() {
  const { switchChainAsync } = useSwitchChain();
  const { watchAssetAsync } = useWatchAsset();
  const [state, setState] = useState<'idle' | 'asking' | 'added' | 'failed'>('idle');
  async function add() {
    setState('asking');
    try {
      await switchChainAsync({ chainId: qms.id }); // a wallet adds a token to the network it is on
      setState(await watchAssetAsync({ type: 'ERC20', options: { address: contracts!.qms.router, symbol: 'qETH', decimals: 18 } }) ? 'added' : 'failed');
    } catch { setState('failed'); }
  }
  return (
    <button type="button" className="submit quiet" disabled={state === 'asking' || state === 'added'} onClick={add}>
      {{ idle: 'Show qETH in my wallet', asking: 'Check your wallet', added: 'qETH added to your wallet', failed: 'Not added. Try again' }[state]}
    </button>
  );
}
