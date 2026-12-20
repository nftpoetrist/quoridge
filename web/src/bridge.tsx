// Bridge form: connects a wallet, checks and sends a transfer, then shows it until it arrives.
// Networks never change sides. Only the direction does.
// Sepolia's own coin is the only open asset. It is written the way MetaMask writes it, so that
// nobody takes it for real ETH. QMS is in the asset list but disabled.
import { useConnectModal } from '@rainbow-me/rainbowkit';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type FormEvent } from 'react';
import { formatUnits, parseUnits } from 'viem';
import { useAccount, useSwitchChain } from 'wagmi';
import { useMenu } from './menu.ts';
import type { Connect } from './navbar.tsx';
import { addTransfer, useTransfers } from './store.ts';
import { Status, summary } from './status.tsx';
import { check, findModules, needsFee, noCoins, other, PAUSED, readBalances, readFee, readRoom, Refusal, send, short, sides, tooMuch } from './transfer.ts';
import { contracts, type Side } from './wallet.ts';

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
  // An old value is not shown once a later read failed.
  const fresh = <T,>(query: { isError: boolean; data: T | undefined }) => (query.isError ? undefined : query.data);
  return {
    modules: modules.data, room: fresh(room), balances: fresh(balances), fee: fresh(fee)?.fee, likelyFee: fresh(fee)?.likely,
    balanceFailed: balances.isError || !contracts, bridgeFailed: modules.isError || room.isError || !contracts,
    refresh: () => { for (const key of ['modules', 'room', 'balances']) void queries.invalidateQueries({ queryKey: [key] }); },
  };
}

export function Bridge({ connect, noWallet }: { connect: Connect; noWallet: boolean }) {
  const transfers = useTransfers();
  const [shown, setShown] = useState<string>();
  const [from, setFrom] = useState<Side>('sepolia');
  const [text, setText] = useState('');
  const [busy, setBusy] = useState<'checking' | 'wallet'>();
  const [failure, setFailure] = useState('');
  const { address, chainId, status } = useAccount();
  const { openConnectModal } = useConnectModal();
  const { switchChainAsync, isPending: switching } = useSwitchChain();
  const { modules, room, balances, fee, likelyFee, balanceFailed, bridgeFailed, refresh } = useBridgeState(from);

  const source = sides[from];
  const target = sides[other(from)];
  const amount = /\d/.test(text) ? parseUnits(text, 18) : 0n;
  const wrongNetwork = !!address && chainId !== source.chain.id;
  const coinsNeeded = fee === undefined ? undefined : fee + (from === 'sepolia' ? amount : 0n);

  // A failure is out of date once anything it was about changes.
  useEffect(() => setFailure(''), [chainId, address, from, text]);
  // A finished transfer changes the balance.
  const arrived = transfers.filter((t) => t.result).length;
  useEffect(refresh, [arrived]);

  // The limit is mentioned only when it matters.
  const badAmount = room && amount > room.available ? tooMuch(room, from)
    : balances && amount > balances.token ? `You do not have enough ${source.symbol}`
    : balances && amount && coinsNeeded !== undefined && balances.coins < coinsNeeded ? needsFee(from, fee!)
    : balances && amount && !balances.coins ? noCoins(from)
    : '';
  const problem = noWallet ? 'No wallet found. Install one such as MetaMask or Rabby, then reload this page'
    : failure || (room?.paused ? PAUSED : '') || badAmount
    || (bridgeFailed ? 'The bridge cannot be reached right now. Trying again' : '');
  const note = problem || (amount ? `You receive ${formatUnits(amount, 18)} ${target.symbol}` : `1 ${source.symbol} = 1 ${target.symbol}`);

  async function changeNetwork() {
    setFailure('');
    await switchChainAsync({ chainId: source.chain.id })
      .catch((error) => setFailure(explain(error, 'Your wallet could not switch the network. Try it in the wallet itself')));
  }
  async function bridge() {
    if (!address || !modules) return;
    setFailure('');
    setBusy('checking');
    let fees: Awaited<ReturnType<typeof check>>;
    try {
      fees = await check(from, amount, address, modules);
    } catch (error) {
      setBusy(undefined);
      refresh();
      return setFailure(error instanceof Refusal ? error.message : 'The transfer could not be checked, so nothing was sent. Try again');
    }
    setBusy('wallet');
    try {
      const hash = await send(from, amount, address, fees);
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
    : switching ? { label: 'Check your wallet' }
    : busy === 'checking' ? { label: 'Checking' }
    : busy === 'wallet' ? { label: 'Confirm in your wallet' }
    : wrongNetwork ? { label: `Switch to ${source.chain.name}`, run: changeNetwork }
    : !amount ? { label: 'Enter an amount' }
    : { label: 'Bridge', run: ready ? bridge : undefined };

  // Keeps twice the fee, because the wallet may choose a higher one than we propose.
  const max = !balances || !room ? 0n : (() => {
    const left = from === 'qms' ? balances.token : fee === undefined ? 0n : balances.coins - 2n * fee;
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
  if (open) return <Status transfer={open} close={() => setShown(undefined)} />;

  return (
    <form className="card" data-direction={from === 'sepolia' ? 'out' : 'back'} onSubmit={submit}>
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
          <div><dt>Time</dt><dd>about 2 minutes</dd></div>
        </dl>
      )}

      <button type="submit" className="submit" disabled={!action.run}>{action.label}</button>

      {transfers.length > 0 && (
        <ul className="transfers" aria-label="Your transfers">
          {transfers.slice(0, 3).map((t) => (
            <li key={t.id}><button type="button" disabled={!!busy} onClick={() => setShown(t.id)}>
              <span>{short(BigInt(t.amount))} {sides[t.from].symbol}</span>
              <span>{summary(t)}</span>
            </button></li>
          ))}
        </ul>
      )}
    </form>
  );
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
