// Bridge form: connects a wallet, checks and sends a transfer, then shows it until it arrives.
// Networks never change sides. Only the direction does.
// Sepolia's own coin is the only open asset. It is written the way MetaMask writes it, so that
// nobody takes it for real ETH. QMS is in the asset list but disabled.
import { useConnectModal } from '@rainbow-me/rainbowkit';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { createPortal } from 'react-dom';
import { formatUnits, parseUnits, type Address } from 'viem';
import { useAccount, useSwitchChain } from 'wagmi';
import { Arrived } from './arrived.tsx';
import { useMenu } from './menu.ts';
import type { Connect } from './navbar.tsx';
import { addTransfer, useTransfers } from './store.ts';
import { preloadPassport, Status, summary } from './status.tsx';
import { check, findModules, needsFee, noCoins, other, PAUSED, readBalances, readFee, readRoom, Refusal, send, sides, tooMuch, withMargin, type Modules, type Transfer } from './transfer.ts';
import { contracts, type Side } from './chains.ts';
import { short } from './units.ts';

function explain(error: unknown, fallback: string) {
  // wagmi wraps some wallet errors in its own types, so look for the wallet's code in all causes.
  const codes: unknown[] = [];
  for (let e = error; e instanceof Object && codes.length < 10; e = (e as Error).cause) codes.push((e as { code?: unknown }).code);
  if (codes.includes(4001)) return 'You declined the request in your wallet';
  if (codes.includes(-32002)) return 'Your wallet already has an open request. Open it to continue';
  return fallback;
}

/** Everything the form needs to know about the sending side, read through our own RPCs on whatever network the wallet is. */
function useBridgeState(from: Side) {
  const { address } = useAccount();
  const queries = useQueryClient();
  const refetchInterval = 15_000;
  const modules = useQuery({
    queryKey: ['modules', from], queryFn: () => findModules(from), enabled: !!contracts, staleTime: Infinity,
    refetchInterval: ({ state }) => (state.status === 'error' ? refetchInterval : false),
  });
  const room = useQuery({ queryKey: ['room', from, modules.data], queryFn: () => readRoom(from, modules.data!), enabled: !!modules.data, refetchInterval });
  const balances = useQuery({ queryKey: ['balances', from, address], queryFn: () => readBalances(from, address!), enabled: !!address && !!contracts, refetchInterval });
  const funded = !!balances.data && balances.data.token > 0n && balances.data.coins > 0n;
  const fee = useQuery({ queryKey: ['fee', from, address], queryFn: () => readFee(from, address!), enabled: funded, refetchInterval, retry: 1 });
  // An old value is not shown: not once a later read failed, nor when it is older than the polling explains, as when the
  // other direction comes back after a while or the tab was in the background. "…" is shown until it has been read again.
  const fresh = <T,>(query: { isError: boolean; data: T | undefined; dataUpdatedAt: number }) =>
    (query.isError || Date.now() - query.dataUpdatedAt > refetchInterval + 5_000 ? undefined : query.data);
  return {
    modules: modules.data, room: fresh(room), balances: fresh(balances), fee: fresh(fee)?.fee, likelyFee: fresh(fee)?.likely, delivery: fresh(fee)?.delivery,
    balanceFailed: balances.isError || !contracts, bridgeFailed: modules.isError || room.isError || !contracts,
    // Balances are read again on both sides, also the one not on screen, so that reversing shows the new value at once.
    refresh: () => { for (const key of ['modules', 'room', 'balances']) void queries.invalidateQueries({ queryKey: [key], refetchType: key === 'balances' ? 'all' : 'active' }); },
    reread: () => { for (const key of ['balances', 'room', 'fee']) void queries.invalidateQueries({ queryKey: [key, from] }); },
  };
}

export function Bridge({ connect, noWallet }: { connect: Connect; noWallet: boolean }) {
  const transfers = useTransfers();
  const [shown, setShown] = useState<string>();
  const [from, setFrom] = useState<Side>('sepolia');
  const [text, setText] = useState('');
  const [busy, setBusy] = useState<'checking' | 'network' | 'wallet'>();
  const [failure, setFailure] = useState('');
  const { address, chainId, status } = useAccount();
  const { openConnectModal } = useConnectModal();
  const { switchChainAsync } = useSwitchChain();
  const { modules, room, balances, fee, likelyFee, delivery, balanceFailed, bridgeFailed, refresh, reread } = useBridgeState(from);

  const source = sides[from];
  const target = sides[other(from)];
  const amount = /\d/.test(text) ? parseUnits(text, 18) : 0n;
  // Both fees are paid in the coin of the sending network.
  const fees = fee === undefined || delivery === undefined ? undefined : fee + withMargin(delivery);
  const coinsNeeded = fees === undefined ? undefined : fees + (from === 'sepolia' ? amount : 0n);

  // A failure is out of date once anything it was about changes.
  useEffect(() => setFailure(''), [chainId, address, from, text]);
  // A finished transfer changes the balance.
  const arrived = transfers.filter((t) => t.result).length;
  useEffect(refresh, [arrived]);

  // A transfer seen on its way while this page is open gets a note when it arrives, unless its card is open and in sight.
  const waiting = useRef(new Set<string>());
  const [arrival, setArrival] = useState<Transfer>();
  useEffect(() => {
    for (const t of transfers) {
      if (!t.result) { waiting.current.add(t.id); continue; }
      if (!waiting.current.delete(t.id) || t.result !== 'arrived') continue;
      preloadPassport();
      if (shown !== t.id || !cardInSight()) setArrival(t);
    }
  }, [transfers]);
  // An arrived transfer in the list opens as its passport. Its code is loaded while the page is idle (or when the
  // pointer or focus reaches the entry), so that the first click does not show the plain card for a moment.
  const passportListed = transfers.slice(0, 3).some((t) => t.result === 'arrived');
  useEffect(() => {
    if (!passportListed) return;
    if (typeof requestIdleCallback !== 'function') { const timer = setTimeout(preloadPassport, 2000); return () => clearTimeout(timer); }
    const idle = requestIdleCallback(preloadPassport, { timeout: 3000 });
    return () => cancelIdleCallback(idle);
  }, [passportListed]);
  function view(t: Transfer) {
    setArrival(undefined);
    if (!busy && transfers.some((x) => x.id === t.id)) setShown(t.id);
    document.querySelector('main')?.scrollIntoView({ block: 'start' });
  }
  const toast = arrival && createPortal(
    <Arrived key={arrival.id} text={`${short(BigInt(arrival.amount))} ${sides[other(arrival.from)].symbol} arrived on ${sides[other(arrival.from)].chain.name}`}
      onView={() => view(arrival)} onClose={() => setArrival(undefined)} />,
    document.body,
  );

  // The limit is mentioned only when it matters.
  const badAmount = room && amount > room.available ? tooMuch(room, from)
    : balances && amount > balances.token ? `You do not have enough ${source.symbol}`
    : balances && amount && coinsNeeded !== undefined && balances.coins < coinsNeeded ? needsFee(from, fees!)
    : balances && amount && !balances.coins ? noCoins(from)
    : '';
  const problem = noWallet ? 'No wallet found. Install one such as MetaMask or Rabby, then reload this page'
    : failure || (room?.paused ? PAUSED : '') || badAmount
    || (bridgeFailed ? 'The bridge cannot be reached right now. Trying again' : '');
  const note = problem || (amount ? `You receive ${formatUnits(amount, 18)} ${target.symbol}` : `1 ${source.symbol} = 1 ${target.symbol}`);

  async function checkNow(account: Address, found: Modules) {
    setBusy('checking');
    try {
      return await check(from, amount, account, found);
    } catch (error) {
      setBusy(undefined);
      refresh();
      setFailure(error instanceof Refusal ? error.message : 'The transfer could not be checked, so nothing was sent. Try again');
    }
  }
  async function bridge() {
    if (!address || !modules) return;
    setFailure('');
    let checked = await checkNow(address, modules);
    if (!checked) return;
    // The wallet is asked to change networks only here, once the person has pressed Bridge and
    // everything else is in order, as Uniswap, Across and LI.FI do. Never on loading or reversing.
    if (chainId !== source.chain.id) {
      setBusy('network');
      try {
        await switchChainAsync({ chainId: source.chain.id });
      } catch (error) {
        setBusy(undefined);
        return setFailure(explain(error, `Your wallet did not switch to ${source.chain.name}, so nothing was sent. Try it in the wallet itself`));
      }
      // Answering the wallet can take a while, so everything is read again right before it opens.
      checked = await checkNow(address, modules);
      if (!checked) return;
    }
    setBusy('wallet');
    try {
      const hash = await send(from, amount, address, checked);
      addTransfer({ id: hash, hash, from, amount: String(amount), account: address, sentAt: Date.now() });
      setShown(hash);
      setText('');
    } catch (error) {
      // Not knowing is dangerous here: the wallet may have sent it and then failed to answer.
      setFailure(explain(error, 'Your wallet did not confirm the transfer. Look at its activity before you try again'));
    } finally { setBusy(undefined); }
  }

  const ready = !!amount && !badAmount && !!room && !room.paused && !!balances && !!modules;
  const action = status === 'reconnecting' ? { label: 'Connecting' }
    : !address ? { label: 'Connect wallet', run: () => connect(openConnectModal) }
    : busy === 'checking' ? { label: 'Checking' }
    : busy === 'network' ? { label: `Switch to ${source.chain.name} in your wallet` }
    : busy === 'wallet' ? { label: 'Confirm in your wallet' }
    : !amount ? { label: 'Enter an amount' }
    : { label: 'Bridge', run: ready ? bridge : undefined };

  // Keeps twice the network fee, because the wallet may choose a higher one than we propose, and the delivery fee.
  const max = !balances || !room ? 0n : (() => {
    const left = from === 'qms' ? balances.token : fees === undefined ? 0n : balances.coins - fee! - fees;
    const most = left < room.available ? left : room.available;
    return from === 'qms' || most <= 0n ? most : most - (most % 10n ** 12n); // six decimals are enough here
  })();

  function submit(event: FormEvent) {
    event.preventDefault();
    void action.run?.();
  }
  function changeAmount(value: string) {
    const next = value.trim().replace(',', '.');
    // Anything that is not a number is rejected as typed.
    if (/^\d*\.?\d{0,18}$/.test(next)) setText(next);
  }

  const open = transfers.find((t) => t.id === shown);
  if (open) return <>{toast}<Status key={open.id} transfer={open} close={() => { setShown(undefined); reread(); }} /></>;

  return (
    <>{toast}<form className="card" data-direction={from === 'sepolia' ? 'out' : 'back'} onSubmit={submit}>
      <h1 className="visually-hidden">Bridge</h1>

      <div className="route">
        <div className="end sepolia">
          <span className="role">{from === 'sepolia' ? 'From' : 'To'}</span>
          <Icon id="eth" />
          <span className="name"><strong>SepoliaETH</strong> Sepolia</span>
        </div>
        <div className="end qms">
          <span className="role">{from === 'qms' ? 'From' : 'To'}</span>
          <AssetPicker />
        </div>
        <button type="button" className="reverse" aria-label="Reverse direction" disabled={!!busy} onClick={() => setFrom(other(from))}>
          <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M3.5 10h13m0 0L11 4.5M16.5 10 11 15.5" /></svg>
        </button>
      </div>

      <div className="amount">
        <div className="amount-head">
          <label htmlFor="amount">Amount</label>
          {address && (
            <span className="balance">
              {balanceFailed ? 'Balance unavailable' : balances ? `Balance ${short(balances.token)}` : 'Balance …'}
              {max > 0n && <button type="button" className="text-button" disabled={!!busy} onClick={() => setText(formatUnits(max, 18))}>Max</button>}
            </span>
          )}
        </div>
        <div className="amount-row">
          <input id="amount" inputMode="decimal" autoComplete="off" placeholder="0" maxLength={24} aria-describedby="note" disabled={!!busy}
            aria-invalid={!!badAmount} value={text} onChange={(event) => changeAmount(event.target.value)} />
          <span id="unit">{source.symbol}</span>
        </div>
        <p id="note" aria-live="polite" className={problem && 'error'}>{note}</p>
      </div>

      {ready && likelyFee !== undefined && (
        <dl className="facts">
          <div><dt>Network fee</dt><dd>{`about ${short(likelyFee)}`.replace('about <', '<')} {source.chain.nativeCurrency.symbol}</dd></div>
          {!!delivery && <div><dt>Delivery fee</dt><dd>{short(delivery)} {source.chain.nativeCurrency.symbol}</dd></div>}
          <div><dt>Time</dt><dd>about 2 minutes</dd></div>
        </dl>
      )}

      <button type="submit" className="submit" disabled={!action.run}>{action.label}</button>

      {transfers.length > 0 && (
        <ul className="transfers" aria-label="Your transfers">
          {transfers.slice(0, 3).map((t) => (
            <li key={t.id}><button type="button" disabled={!!busy} onClick={() => setShown(t.id)}
              onPointerEnter={t.result === 'arrived' ? preloadPassport : undefined} onFocus={t.result === 'arrived' ? preloadPassport : undefined}>
              <span>{short(BigInt(t.amount))} {sides[t.from].symbol}</span>
              <span>{summary(t)}</span>
            </button></li>
          ))}
        </ul>
      )}
    </form></>
  );
}

/** Whether enough of the bridge card is on screen to see a change in it. */
function cardInSight() {
  const card = document.querySelector('main .card');
  if (!card || document.hidden) return !!card;
  const { top, bottom } = card.getBoundingClientRect();
  return Math.min(bottom, innerHeight) - Math.max(top, 0) > 160;
}

const Icon = ({ id }: { id: string }) => <svg className="icon" aria-hidden="true"><use href={`#${id}`} /></svg>;

/** qETH is the only choice for now, so choosing it just closes the list. */
function AssetPicker() {
  const { open, toggle, close, button, list } = useMenu();
  return (
    <>
      <button type="button" className="pick" ref={button} aria-expanded={open} aria-controls="assets" onClick={toggle}>
        <span className="name"><strong>qETH <svg className="chevron" viewBox="0 0 12 12" aria-hidden="true"><path d="m2.5 4.5 3.5 3.5 3.5-3.5" /></svg></strong> QMS Testnet</span>
        <Icon id="qeth" />
      </button>
      <ul className="assets" id="assets" ref={list} aria-label="Asset on QMS Testnet" hidden={!open}>
        <li><button type="button" aria-current="true" onClick={close}>
          <Icon id="qeth" />
          <span className="name"><strong>qETH</strong> Quoridge Sepolia ETH</span>
        </button></li>
        <li><button type="button" disabled>
          <Icon id="qms" />
          <span className="name"><strong>QMS</strong> QMS Testnet</span>
        </button></li>
      </ul>
    </>
  );
}
