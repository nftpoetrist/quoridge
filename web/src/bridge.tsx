// Bridge form: connects a wallet, checks and sends a transfer, then shows it until it arrives.
// Networks never change sides. Only the direction does, and the asset, which can be chosen at either end: each end
// lists what the asset is called on its own network, and the other end follows.
// The page opens with SepoliaETH, written the way MetaMask writes it so that nobody takes it for real ETH.
// QMS can be chosen too: it is locked on QMS Testnet and minted as qQMS on Sepolia.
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
import { check, findModules, needsFee, noCoins, PAUSED, readBalances, readFee, readRoom, Refusal, send, tooMuch, withMargin, type Modules, type Transfer } from './transfer.ts';
import { available, icon, isCoin, offered, routerOf, symbol, title } from './assets.ts';
import { chainOf, other, type AssetId, type Side } from './chains.ts';
import { short } from './units.ts';

function explain(error: unknown, fallback: string) {
  // wagmi wraps some wallet errors in its own types, so look for the wallet's code in all causes.
  const codes: unknown[] = [];
  for (let e = error; e instanceof Object && codes.length < 10; e = (e as Error).cause) codes.push((e as { code?: unknown }).code);
  if (codes.includes(4001)) return 'You declined the request in your wallet';
  if (codes.includes(-32002)) return 'Your wallet already has an open request. Open it to continue';
  return fallback;
}

/**
 * Everything the form needs to know about sending this asset from this side, read through our own RPCs on whatever
 * network the wallet is. Every key starts with what it reads, then the asset and the side, so that one asset never
 * shows another's numbers.
 */
function useBridgeState(asset: AssetId, from: Side) {
  const { address } = useAccount();
  const queries = useQueryClient();
  const refetchInterval = 15_000;
  const deployed = !!routerOf(asset, from);
  const modules = useQuery({
    queryKey: ['modules', asset, from], queryFn: () => findModules(asset, from), enabled: deployed, staleTime: Infinity,
    refetchInterval: ({ state }) => (state.status === 'error' ? refetchInterval : false),
  });
  const room = useQuery({ queryKey: ['room', asset, from, modules.data], queryFn: () => readRoom(from, modules.data!), enabled: !!modules.data, refetchInterval });
  const balances = useQuery({ queryKey: ['balances', asset, from, address], queryFn: () => readBalances(asset, from, address!), enabled: !!address && deployed, refetchInterval });
  const funded = !!balances.data && balances.data.token > 0n && balances.data.coins > 0n;
  const fee = useQuery({ queryKey: ['fee', asset, from, address], queryFn: () => readFee(asset, from, address!), enabled: funded, refetchInterval, retry: 1 });
  // An old value is not shown: not once a later read failed, nor when it is older than the polling explains, as when the
  // other direction comes back after a while or the tab was in the background. "…" is shown until it has been read again.
  const fresh = <T,>(query: { isError: boolean; data: T | undefined; dataUpdatedAt: number }) =>
    (query.isError || Date.now() - query.dataUpdatedAt > refetchInterval + 5_000 ? undefined : query.data);
  return {
    modules: modules.data, room: fresh(room), balances: fresh(balances), fee: fresh(fee)?.fee, likelyFee: fresh(fee)?.likely, delivery: fresh(fee)?.delivery,
    balanceFailed: balances.isError || !deployed, bridgeFailed: modules.isError || room.isError || !deployed,
    // Balances are read again on both sides and for every asset, also those not on screen, so that reversing or
    // choosing another asset shows the new value at once.
    refresh: () => { for (const key of ['modules', 'room', 'balances']) void queries.invalidateQueries({ queryKey: [key], refetchType: key === 'balances' ? 'all' : 'active' }); },
    // Every asset: the fees of any transfer are paid in the network's own coin, which is also an asset on its home side.
    reread: () => { for (const key of ['balances', 'room', 'fee']) void queries.invalidateQueries({ queryKey: [key] }); },
  };
}

export function Bridge({ connect, noWallet }: { connect: Connect; noWallet: boolean }) {
  const transfers = useTransfers();
  const [shown, setShown] = useState<string>();
  const [asset, setAsset] = useState<AssetId>(available[0] ?? offered[0]!);
  const [from, setFrom] = useState<Side>('sepolia');
  const [text, setText] = useState('');
  const [busy, setBusy] = useState<'checking' | 'network' | 'wallet'>();
  const [failure, setFailure] = useState('');
  const { address, chainId, status } = useAccount();
  const { openConnectModal } = useConnectModal();
  const { switchChainAsync } = useSwitchChain();
  const { modules, room, balances, fee, likelyFee, delivery, balanceFailed, bridgeFailed, refresh, reread } = useBridgeState(asset, from);

  const source = chainOf[from];
  const sent = symbol(asset, from), received = symbol(asset, other(from));
  // Sent as the value of the transaction, together with the fees, or a token of the bridge.
  const coin = isCoin(asset, from);
  const amount = /\d/.test(text) ? parseUnits(text, 18) : 0n;
  // Both fees are paid in the coin of the sending network.
  const fees = fee === undefined || delivery === undefined ? undefined : fee + withMargin(delivery);
  const coinsNeeded = fees === undefined ? undefined : fees + (coin ? amount : 0n);

  // A failure is out of date once anything it was about changes.
  useEffect(() => setFailure(''), [chainId, address, asset, from, text]);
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
    <Arrived key={arrival.id} text={`${short(BigInt(arrival.amount))} ${symbol(arrival.asset, other(arrival.from))} arrived on ${chainOf[other(arrival.from)].name}`}
      onView={() => view(arrival)} onClose={() => setArrival(undefined)} />,
    document.body,
  );

  // The limit is mentioned only when it matters.
  const badAmount = room && amount > room.available ? tooMuch(room, asset, from)
    : balances && amount > balances.token ? `You do not have enough ${sent}`
    : balances && amount && coinsNeeded !== undefined && balances.coins < coinsNeeded ? needsFee(from, fees!)
    : balances && amount && !balances.coins ? noCoins(from)
    : '';
  const problem = noWallet ? 'No wallet found. Install one such as MetaMask or Rabby, then reload this page'
    : failure || (room?.paused ? PAUSED : '') || badAmount
    || (bridgeFailed ? 'The bridge cannot be reached right now. Trying again' : '');
  const note = problem || (amount ? `You receive ${formatUnits(amount, 18)} ${received}` : `1 ${sent} = 1 ${received}`);

  async function checkNow(account: Address, found: Modules) {
    setBusy('checking');
    try {
      return await check(asset, from, amount, account, found);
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
    if (chainId !== source.id) {
      setBusy('network');
      try {
        await switchChainAsync({ chainId: source.id });
      } catch (error) {
        setBusy(undefined);
        return setFailure(explain(error, `Your wallet did not switch to ${source.name}, so nothing was sent. Try it in the wallet itself`));
      }
      // Answering the wallet can take a while, so everything is read again right before it opens.
      checked = await checkNow(address, modules);
      if (!checked) return;
    }
    setBusy('wallet');
    try {
      const hash = await send(asset, from, amount, address, checked);
      addTransfer({ id: hash, hash, asset, from, amount: String(amount), account: address, sentAt: Date.now() });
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
    : busy === 'network' ? { label: `Switch to ${source.name} in your wallet` }
    : busy === 'wallet' ? { label: 'Confirm in your wallet' }
    : !amount ? { label: 'Enter an amount' }
    : { label: 'Bridge', run: ready ? bridge : undefined };

  // A coin keeps twice the network fee, because the wallet may choose a higher one than we propose, and the delivery fee.
  // A token of the bridge can be sent in full: the fees are paid in the network's own coin.
  const max = !balances || !room ? 0n : (() => {
    const left = !coin ? balances.token : fees === undefined ? 0n : balances.coins - fee! - fees;
    const most = left < room.available ? left : room.available;
    return !coin || most <= 0n ? most : most - (most % 10n ** 12n); // six decimals are enough here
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
          <AssetPicker side="sepolia" asset={asset} choose={setAsset} disabled={!!busy} />
        </div>
        <div className="end qms">
          <span className="role">{from === 'qms' ? 'From' : 'To'}</span>
          <AssetPicker side="qms" asset={asset} choose={setAsset} disabled={!!busy} />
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
          <span id="unit">{sent}</span>
        </div>
        <p id="note" aria-live="polite" className={problem && 'error'}>{note}</p>
      </div>

      {ready && likelyFee !== undefined && (
        <dl className="facts">
          <div><dt>Network fee</dt><dd>{`about ${short(likelyFee)}`.replace('about <', '<')} {source.nativeCurrency.symbol}</dd></div>
          {!!delivery && <div><dt>Delivery fee</dt><dd>{short(delivery)} {source.nativeCurrency.symbol}</dd></div>}
          <div><dt>Time</dt><dd>about 2 minutes</dd></div>
        </dl>
      )}

      <button type="submit" className="submit" disabled={!action.run}>{action.label}</button>

      {transfers.length > 0 && (
        <ul className="transfers" aria-label="Your transfers">
          {transfers.slice(0, 3).map((t) => (
            <li key={t.id}><button type="button" disabled={!!busy} onClick={() => setShown(t.id)}
              onPointerEnter={t.result === 'arrived' ? preloadPassport : undefined} onFocus={t.result === 'arrived' ? preloadPassport : undefined}>
              <span>{short(BigInt(t.amount))} {symbol(t.asset, t.from)}</span>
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

/**
 * The assets as they are called on one network: SepoliaETH and qQMS on Sepolia, qETH and QMS on QMS Testnet. Each
 * entry is one pair, so choosing at one end also sets the other. One that is not deployed stays disabled.
 */
function AssetPicker({ side, asset, choose, disabled }: { side: Side; asset: AssetId; choose: (asset: AssetId) => void; disabled: boolean }) {
  const { open, toggle, close, button, list } = useMenu();
  const network = chainOf[side].name, id = `assets-${side}`;
  // The icon stands on the outer edge of the card: left on Sepolia, right on QMS Testnet.
  const mark = <Icon id={icon(asset, side)} />;
  const name = <span className="name"><strong>{symbol(asset, side)} <svg className="chevron" viewBox="0 0 12 12" aria-hidden="true"><path d="m2.5 4.5 3.5 3.5 3.5-3.5" /></svg></strong> {network}</span>;
  return (
    <>
      <button type="button" className="pick" ref={button} aria-expanded={open} aria-controls={id} disabled={disabled} onClick={toggle}>
        {side === 'sepolia' ? <>{mark}{name}</> : <>{name}{mark}</>}
      </button>
      <ul className="assets" id={id} ref={list} aria-label={`Asset on ${network}`} hidden={!open}>
        {offered.map((option) => (
          <li key={option}><button type="button" aria-current={option === asset ? 'true' : undefined} disabled={!available.includes(option)} onClick={() => { choose(option); close(); }}>
            <Icon id={icon(option, side)} />
            <span className="name"><strong>{symbol(option, side)}</strong> {title(option, side)}</span>
          </button></li>
        ))}
      </ul>
    </>
  );
}
