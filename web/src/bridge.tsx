// Bridge form: connects a wallet, checks and sends a transfer. panel.tsx then shows its card until it arrives.
// The network that is sent from is on the left. Turning the direction around moves both ends to the other side, and the
// colors of the page with them. The asset can be chosen at either end: each end lists what the asset is called on its own
// network, and the other end follows.
// The page opens with SepoliaETH, written the way MetaMask writes it so that nobody takes it for real ETH.
// QMS can be chosen too: it is locked on QMS Testnet and minted as qQMS on Sepolia.
import { useConnectModal } from '@rainbow-me/rainbowkit';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type FormEvent } from 'react';
import { formatUnits, parseUnits, type Address } from 'viem';
import { useAccount, useSwitchChain } from 'wagmi';
import { available, icon, isCoin, offered, routerOf, symbol, title } from './assets.ts';
import { chainOf, other, type AssetId, type Side } from './chains.ts';
import { Entries } from './entries.tsx';
import { Fade } from './fade.tsx';
import { EVERY, explain, live, NO_WALLET, typed, useRows, useSteady, useStopped, type FormProps } from './form.ts';
import { needsFee, noCoins, Refusal, stoppedText } from './network.ts';
import { Pair, type End } from './pair.tsx';
import type { Option } from './picker.tsx';
import { preloadPassport, summary } from './status.tsx';
import { transferStore } from './store.ts';
import { check, findModules, PAUSED, readBalances, readFee, readRoom, send, tooMuch, withMargin, type Modules } from './transfer.ts';
import { useTurn } from './turn.ts';
import { short } from './units.ts';

// What is read, always under a key that starts with what it is, then the asset and the side, so that one asset
// never shows another's numbers.
const modulesOf = (asset: AssetId, from: Side) => ({ queryKey: ['modules', asset, from], queryFn: () => findModules(asset, from), retry: 3, staleTime: Infinity });
const roomOf = (asset: AssetId, from: Side, modules: Modules | undefined) => ({ queryKey: ['room', asset, from, modules], queryFn: () => readRoom(from, modules!), retry: 3 });
const balancesOf = (asset: AssetId, from: Side, address: Address | undefined) => ({ queryKey: ['balances', asset, from, address], queryFn: () => readBalances(asset, from, address!), retry: 3 });
const feeOf = (asset: AssetId, from: Side, address: Address | undefined) => ({ queryKey: ['fee', asset, from, address], queryFn: () => readFee(asset, from, address!), retry: 1 });

/** Everything the form needs to know about sending this asset from this side, read through our own RPCs on whatever network the wallet is. */
function useBridgeState(asset: AssetId, from: Side, onScreen: boolean) {
  const { address } = useAccount();
  const queries = useQueryClient();
  const to = other(from);
  const deployed = !!routerOf(asset, from);
  const modules = useQuery({ ...modulesOf(asset, from), enabled: deployed, refetchInterval: ({ state }) => (state.status === 'error' ? EVERY : false) });
  const rooms = useQuery({ ...roomOf(asset, from, modules.data), enabled: !!modules.data, ...live });
  const held = useQuery({ ...balancesOf(asset, from, address), enabled: !!address && deployed, ...live });
  // What there is on the other side is only shown.
  const heldThere = useQuery({ ...balancesOf(asset, to, address), enabled: !!address && !!routerOf(asset, to), ...live });
  const funded = !!held.data && held.data.token > 0n && held.data.coins > 0n;
  const fees = useQuery({ ...feeOf(asset, from, address), enabled: funded, ...live });
  const key = onScreen ? `${asset} ${from} ${address}` : undefined;
  const room = useSteady(rooms, key), balances = useSteady(held, key), balancesThere = useSteady(heldThere, key), fee = useSteady(fees, key);
  return {
    modules: modules.data, room, balances, balancesThere, feeFailed: fees.isError && !fee, fee: fee?.fee, likelyFee: fee?.likely, delivery: fee?.delivery,
    balanceFailed: !deployed || (held.isError && !balances), balanceThereFailed: !routerOf(asset, to) || (heldThere.isError && !balancesThere),
    bridgeFailed: !deployed || modules.isError || (rooms.isError && !room),
    refresh: () => { for (const key of ['modules', 'room', 'balances']) void queries.invalidateQueries({ queryKey: [key] }); },
    // Reads another asset or side as soon as the pointer or the focus reaches the button for it, so that its numbers are
    // there when it is pressed. What was read a moment ago is not read again, and a failure shows once it is chosen.
    prepare: async (asset: AssetId, from: Side) => {
      if (!routerOf(asset, from)) return;
      const staleTime = EVERY / 2;
      try {
        await Promise.all([
          queries.fetchQuery(modulesOf(asset, from)).then((found) => queries.prefetchQuery({ ...roomOf(asset, from, found), staleTime })),
          address && queries.fetchQuery({ ...balancesOf(asset, from, address), staleTime })
            .then(({ token, coins }) => (token && coins ? queries.prefetchQuery({ ...feeOf(asset, from, address), staleTime }) : undefined)),
        ]);
      } catch { /* shown by the form, if it is still so then */ }
    },
  };
}

export interface BridgeChoice { asset: AssetId; from: Side; text: string }
export const bridgeStart: BridgeChoice = { asset: available[0] ?? offered[0]!, from: 'sepolia', text: '' };

/**
 * The assets as they are called on one network: SepoliaETH and qQMS on Sepolia, qETH and QMS on QMS Testnet. Each
 * entry is one pair, so choosing at one end also sets the other. One that is not deployed stays disabled.
 */
const options = (side: Side): Option<AssetId>[] => offered.map((id) => ({ id, symbol: symbol(id, side), title: title(id, side), icon: icon(id, side), disabled: !available.includes(id) }));
const lists = { sepolia: options('sepolia'), qms: options('qms') };

const Reading = () => <span className="reading">…</span>;

export function Bridge({ connect, noWallet, onScreen, busy, setBusy, choice: { asset, from, text }, change, show }: FormProps<BridgeChoice>) {
  const transfers = transferStore.use();
  const [failure, setFailure] = useState('');
  const [all, setAll] = useState(false);
  const { address, chainId, status } = useAccount();
  const { openConnectModal } = useConnectModal();
  const { switchChainAsync } = useSwitchChain();
  const stopped = useStopped();
  const { modules, room, balances, balancesThere, fee, feeFailed, likelyFee, delivery, balanceFailed, balanceThereFailed, bridgeFailed, refresh, prepare } = useBridgeState(asset, from, onScreen);

  const source = chainOf[from], to = other(from);
  const sent = symbol(asset, from), received = symbol(asset, to);
  const { form, hold } = useTurn(sent, received);
  // Sent as the value of the transaction, together with the fees, or a token of the bridge.
  const coin = isCoin(asset, from);
  const amount = /\d/.test(text) ? parseUnits(text, 18) : 0n;
  // Both fees are paid in the coin of the sending network.
  const fees = fee === undefined || delivery === undefined ? undefined : fee + withMargin(delivery);
  const coinsNeeded = fees === undefined ? undefined : fees + (coin ? amount : 0n);

  // A failure is out of date once anything it was about changes.
  useEffect(() => setFailure(''), [chainId, address, asset, from, text]);

  // The limit is mentioned only when it matters.
  const badAmount = room && amount > room.available ? tooMuch(room, asset, from)
    : balances && amount > balances.token ? `You do not have enough ${sent}`
    : balances && amount && coinsNeeded !== undefined && balances.coins < coinsNeeded ? needsFee(from, fees!)
    : balances && amount && !balances.coins ? noCoins(from)
    : '';
  const closed = room?.paused ? PAUSED : stopped ? stoppedText(stopped) : '';
  const problem = noWallet ? NO_WALLET : failure || closed || badAmount || (bridgeFailed ? 'The bridge cannot be reached right now. Trying again' : '');
  const note = problem || (amount ? `You receive ${formatUnits(amount, 18)} ${received}` : `1 ${sent} = 1 ${received}`);

  const rows = useRows(!!amount && !badAmount, !address || !!balances || balanceFailed);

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
      transferStore.add({ id: hash, hash, asset, from, amount: String(amount), account: address, sentAt: Date.now() });
      show(hash);
      change({ text: '' });
    } catch (error) {
      // Not knowing is dangerous here: the wallet may have sent it and then failed to answer.
      setFailure(explain(error, 'Your wallet did not confirm the transfer. Look at its activity before you try again'));
    } finally { setBusy(undefined); }
  }

  const ready = !!amount && !badAmount && !!room && !closed && !!balances && !!modules;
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

  if (!onScreen) return null;
  const end = (side: Side, role: string, held: typeof balances, failed: boolean): End<AssetId> => ({
    name: side, label: `Asset on ${chainOf[side].name}`, role, line: chainOf[side].name, options: lists[side], chosen: asset,
    balance: address && { value: held?.token, decimals: 18, failed },
    choose: (asset) => { hold(); change({ asset }); }, prepare: (option) => void prepare(option, from),
  });
  return (
    <form onSubmit={submit} ref={form}>
      <h1 className="visually-hidden">Bridge</h1>

      <Pair disabled={!!busy} max={max > 0n ? () => change({ text: formatUnits(max, 18) }) : undefined}
        left={end(from, 'From', balances, balanceFailed)} right={end(to, 'To', balancesThere, balanceThereFailed)}
        turn={{ label: 'Reverse direction', run: () => { hold(); change({ from: to }); }, prepare: () => void prepare(asset, to) }} />

      <div className="amount">
        <label htmlFor="amount">Amount</label>
        <div className="amount-row">
          <input id="amount" inputMode="decimal" autoComplete="off" placeholder="0" maxLength={24} aria-describedby="note" disabled={!!busy}
            aria-invalid={!!badAmount} value={text} onChange={(event) => { const next = typed(event.target.value, 18); if (next !== undefined) change({ text: next }); }} />
          <span id="unit">{sent}</span>
        </div>
        <p id="note" aria-live="polite" className={problem && 'error'}><Fade of={problem || (amount ? 'amount' : 'rate')}>{note}</Fade></p>
      </div>

      {/* There while the fees are read, so that the card keeps its height when the direction is turned around. */}
      {!!amount && !!address && rows && !balanceFailed && !badAmount && !closed && !feeFailed && (
        <dl className="facts">
          <div><dt>Network fee</dt><dd>{likelyFee === undefined ? <Reading /> : <Fade of="known">{`about ${short(likelyFee)}`.replace('about <', '<')} {source.nativeCurrency.symbol}</Fade>}</dd></div>
          {delivery !== 0n && <div><dt>Delivery fee</dt><dd>{delivery === undefined ? <Reading /> : <Fade of="known">{short(delivery)} {source.nativeCurrency.symbol}</Fade>}</dd></div>}
          <div><dt>Time</dt><dd>about 2 minutes</dd></div>
        </dl>
      )}

      <button type="submit" className="submit" disabled={!action.run}><Fade of={action.label} /></button>

      <Entries label="Your transfers" all={all} setAll={setAll} disabled={!!busy} show={show}
        entries={transfers.map((t) => ({ id: t.id, text: `${short(BigInt(t.amount))} ${symbol(t.asset, t.from)}`, account: t.account, state: summary(t), prepare: t.result === 'arrived' ? preloadPassport : undefined }))} />
    </form>
  );
}
