// Swap form: exchanges two assets on QMS Testnet through the pools of Qwap. Both ends are on the same network, what is
// paid on the left and what comes back on the right. panel.tsx then shows its card until it is done.
import { useConnectModal } from '@rainbow-me/rainbowkit';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { formatUnits, parseUnits } from 'viem';
import { useAccount, useSwitchChain } from 'wagmi';
import { getAccount } from 'wagmi/actions';
import { qms } from './chains.ts';
import { Entries } from './entries.tsx';
import { Fade } from './fade.tsx';
import { EVERY, explain, live, NO_WALLET, typed, useRows, useSteady, useStopped, WALLET_CHANGED, type FormProps } from './form.ts';
import { useMenu } from './menu.ts';
import { needsFee, noCoins, readGasPrice, Refusal, stoppedText } from './network.ts';
import { Pair } from './pair.tsx';
import { Chevron, type Option } from './picker.tsx';
import { useTurn } from './turn.ts';
import { minimumOf, poolFee, quote, spot } from './quote.ts';
import { isNative, tokenIds, tokens, type TokenId } from './qwap.ts';
import { awaitApproval, CHANGED, checkSwap, checkVenue, feeOf, HIGH_IMPACT, lossGrew, readHoldings, readReserves, REFUSED_IMPACT, send, VERY_HIGH_IMPACT, type Holdings, type Order, type Ready } from './swap.ts';
import { swapStore } from './store.ts';
import { swapSummary } from './swap-status.tsx';
import { fine, price, short } from './units.ts';
import { config } from './wallet.ts';

export interface SwapChoice {
  sell: TokenId;
  buy: TokenId;
  text: string;
  /** How much less than the quote a swap may give, in hundredths of a percent. */
  tolerance: number;
}
export const swapStart: SwapChoice = { sell: 'QMS', buy: 'USDC', text: '', tolerance: 50 };
const TOLERANCES = [10, 50, 100, 300, 500];

/** How often the pools are read, ms. A block takes about 8 seconds. */
const POOLS_EVERY = 10_000;
/** The line under every symbol. That all but QMS are test tokens of Qwap is said in the docs. */
const NETWORK = 'QMS Testnet';
const options: Option<TokenId>[] = tokenIds.map((id) => ({ id, symbol: id, title: NETWORK, icon: id.toLowerCase() }));
const amountOf = (value: bigint, id: TokenId) => fine(value, tokens[id].decimals);
const percent = (part: number) => (part < 0.0001 ? '<0.01%' : `${Number((part * 100).toFixed(2))}%`);

export function Swap({ connect, noWallet, onScreen, busy, setBusy, choice: { sell, buy, text, tolerance }, change, show }: FormProps<SwapChoice>) {
  const swaps = swapStore.use();
  const [failure, setFailure] = useState('');
  /** The loss that was on the screen when Swap was pressed for the first time. */
  const [warned, setWarned] = useState<number>();
  const [all, setAll] = useState(false);
  const { form, hold } = useTurn(sell, buy);
  const { address, chainId, status } = useAccount();
  const { openConnectModal } = useConnectModal();
  const { switchChainAsync } = useSwitchChain();
  const queries = useQueryClient();
  const stopped = useStopped() === 'qms';

  const venue = useQuery({
    queryKey: ['venue'], queryFn: checkVenue, staleTime: Infinity, retry: (count, error) => !(error instanceof Refusal) && count < 3,
    refetchInterval: ({ state }) => (state.status === 'error' ? EVERY : false),
  });
  const pools = useQuery({ queryKey: ['pools'], queryFn: readReserves, retry: 3, ...live, refetchInterval: POOLS_EVERY });
  const holdingsOf = (sell: TokenId, buy: TokenId) => ({ queryKey: ['holdings', sell, buy, address], queryFn: () => readHoldings(sell, buy, address!), retry: 3 });
  const held = useQuery({ ...holdingsOf(sell, buy), enabled: !!address, ...live });
  const gas = useQuery({ queryKey: ['gas'], queryFn: () => readGasPrice('qms'), retry: 1, ...live });
  const reserves = useSteady(pools, onScreen ? 'pools' : undefined), gasPrice = useSteady(gas, onScreen ? 'gas' : undefined);
  const holdings = useSteady(held, onScreen ? `${sell} ${buy} ${address}` : undefined);
  /** Reads what there is of another pair as soon as the pointer or the focus reaches the button for it. */
  const prepare = (sell: TokenId, buy: TokenId) => { if (address && sell !== buy) void queries.prefetchQuery({ ...holdingsOf(sell, buy), staleTime: EVERY / 2 }); };

  const { decimals } = tokens[sell];
  const amount = /\d/.test(text) ? parseUnits(text, decimals) : 0n;
  const found = reserves && amount ? quote(reserves, sell, buy, amount) : undefined;
  const rate = reserves && spot(reserves, sell, buy);
  const minimum = found && minimumOf(found.out, tolerance);
  const approve = !!holdings && holdings.allowed < amount;
  const fee = gasPrice && feeOf(gasPrice, found?.path ?? [sell, buy], approve);

  // Both are out of date once anything they were about changes.
  useEffect(() => { setFailure(''); setWarned(undefined); }, [chainId, address, sell, buy, text, tolerance]);

  // Only what the pools and the wallet say about this amount. Without a wallet it is still a quote.
  const badAmount = reserves && amount && !found ? `Qwap has no pool for ${sell} and ${buy} right now`
    : found && !minimum ? 'This amount is too small to swap'
    : found && found.impact >= REFUSED_IMPACT ? `Too much for the pools: it would move the price by ${percent(found.impact)}`
    : holdings && amount > holdings.token ? `You do not have enough ${sell}`
    : holdings && amount && !holdings.coins ? noCoins('qms')
    : holdings && amount && fee && holdings.coins < fee.most + (isNative(sell) ? amount : 0n) ? needsFee('qms', fee.most)
    : '';
  const costly = !!found && !badAmount && found.impact >= VERY_HIGH_IMPACT;
  const accepted = !!found && warned !== undefined && !lossGrew(warned, found.impact);
  const closed = venue.error instanceof Refusal ? CHANGED : stopped ? stoppedText('qms') : gas.error instanceof Refusal ? gas.error.message : '';
  const problem = noWallet ? NO_WALLET : failure || closed || badAmount
    || (costly ? `You lose ${percent(found.impact)} because this amount moves the price` : '')
    || (venue.isError || (pools.isError && !reserves) || (gas.isError && !gasPrice) ? 'Qwap cannot be reached right now. Trying again' : '');
  const note = problem || (rate ? `1 ${sell} = ${price(rate)} ${buy}` : reserves ? `Qwap has no pool for ${sell} and ${buy} right now` : 'Reading the price');

  const rows = useRows(!!minimum && !badAmount, !address || !!holdings || held.isError);

  async function checkNow(order: Order): Promise<Ready | undefined> {
    setBusy('checking');
    try {
      return await checkSwap(order);
    } catch (error) {
      setBusy(undefined);
      for (const key of ['pools', 'holdings', 'gas']) void queries.invalidateQueries({ queryKey: [key] });
      setFailure(error instanceof Refusal ? error.message : 'The swap could not be checked, so nothing was sent. Try again');
    }
  }
  /** What the wallet is asked next, once everything is in order and the wallet is on the right account and network. */
  async function prepareOrder(order: Order): Promise<Ready | undefined> {
    const ready = await checkNow(order);
    if (!ready) return;
    // Not what this render knew: the person may have changed the wallet while it was being asked or an approval waited.
    const { address: now, chainId } = getAccount(config);
    if (now !== order.account) { setBusy(undefined); return void setFailure(WALLET_CHANGED); }
    if (chainId === qms.id) return ready;
    // As on the bridge: the wallet is asked to change networks only once the person has pressed Swap.
    setBusy('network');
    try {
      await switchChainAsync({ chainId: qms.id });
    } catch (error) {
      setBusy(undefined);
      return void setFailure(explain(error, `Your wallet did not switch to ${qms.name}, so nothing was sent. Try it in the wallet itself`));
    }
    // Answering the wallet can take a while, so everything is read again right before it opens.
    return prepareOrder(order);
  }
  async function swap() {
    if (!address || !found || !minimum) return;
    if (costly && !accepted) return setWarned(found.impact);
    setFailure('');
    const order: Order = { sell, buy, amount, minimum, tolerance, impact: found.impact, account: address };
    let ready = await prepareOrder(order);
    if (!ready) return;
    if (ready.step === 'approve') {
      setBusy('approval');
      try {
        const hash = await send(ready);
        setBusy('approving');
        await awaitApproval(order, hash);
      } catch (error) {
        setBusy(undefined);
        return setFailure(error instanceof Refusal ? error.message : explain(error, 'Your wallet did not confirm the approval. Look at its activity before you try again'));
      } finally { void queries.invalidateQueries({ queryKey: ['holdings'] }); }
      ready = await prepareOrder(order);
      if (!ready) return;
    }
    // Only if the approval was taken back in the moment after it was seen.
    if (ready.step !== 'swap') { setBusy(undefined); return setFailure('The approval is gone again, so nothing was swapped. Try again'); }
    setBusy('wallet');
    try {
      const hash = await send(ready);
      swapStore.add({ id: hash, hash, sell, buy, amount: String(amount), deadline: Number(ready.deadline), account: address, sentAt: Date.now() });
      show(hash);
      change({ text: '' });
    } catch (error) {
      // Not knowing is dangerous here: the wallet may have sent it and then failed to answer.
      setFailure(explain(error, 'Your wallet did not confirm the swap. Look at its activity before you try again'));
    } finally { setBusy(undefined); }
  }

  const ready = !!minimum && !badAmount && !closed && !!holdings && !!fee && venue.isSuccess;
  const action = status === 'reconnecting' ? { label: 'Connecting' }
    : !address ? { label: 'Connect wallet', run: () => connect(openConnectModal) }
    : busy === 'checking' ? { label: 'Checking' }
    : busy === 'network' ? { label: `Switch to ${qms.name} in your wallet` }
    : busy === 'approval' ? { label: `Approve ${sell} in your wallet` }
    : busy === 'approving' ? { label: `Approving ${sell}` }
    : busy === 'wallet' ? { label: 'Confirm the swap in your wallet' }
    : !amount ? { label: 'Enter an amount' }
    : { label: costly && accepted ? 'Swap anyway' : approve ? 'Approve and swap' : 'Swap', run: ready ? swap : undefined };

  // QMS keeps twice the network fee, because the wallet may choose a higher one than we propose. A token can be sold in full.
  const max = !holdings ? 0n : !isNative(sell) ? holdings.token : (() => {
    const most = fee ? holdings.coins - 2n * fee.most : 0n;
    return most <= 0n ? 0n : most - (most % 10n ** 12n); // six decimals are enough here
  })();

  function submit(event: FormEvent) {
    event.preventDefault();
    void action.run?.();
  }
  /** Changes the pair. What was typed stays, as far as the token has decimals for it. */
  function pair(sell: TokenId, buy: TokenId, value = text) {
    const [whole = '', fraction] = value.split('.');
    hold();
    change({ sell, buy, text: fraction === undefined ? whole : `${whole}.${fraction.slice(0, tokens[sell].decimals)}` });
  }
  // Choosing what the other end has turns the pair around.
  const pay = (id: TokenId) => [id, id === buy ? sell : buy] as const;
  const receive = (id: TokenId) => [id === sell ? buy : sell, id] as const;

  if (!onScreen) return null;
  // Right after a turn the other order of the same pair has been read, and the two balances in it are just as new.
  const turned = queries.getQueryState<Holdings>(['holdings', buy, sell, address]);
  const seen = holdings ?? (turned?.data && Date.now() - turned.dataUpdatedAt < EVERY ? { token: turned.data.bought, bought: turned.data.token } : undefined);
  const balance = (value: bigint | undefined, id: TokenId) => address && { value, decimals: tokens[id].decimals, failed: held.isError && !holdings };
  return (
    <form onSubmit={submit} ref={form}>
      <h1 className="visually-hidden">Swap</h1>

      <Pair disabled={!!busy} max={max > 0n ? () => change({ text: formatUnits(max, decimals) }) : undefined}
        left={{ name: 'pay', label: 'Asset to pay with', role: 'You pay', line: NETWORK, options, chosen: sell, balance: balance(seen?.token, sell),
          choose: (id) => pair(...pay(id)), prepare: (id) => prepare(...pay(id)) }}
        right={{ name: 'receive', label: 'Asset to receive', role: 'You receive', line: NETWORK, options, chosen: buy, balance: balance(seen?.bought, buy),
          choose: (id) => pair(...receive(id)), prepare: (id) => prepare(...receive(id)) }}
        turn={{ label: 'Turn the pair around', run: () => pair(buy, sell, found?.out ? amountOf(found.out, buy) : ''), prepare: () => prepare(buy, sell) }} />

      <div className="amount both">
        <label className="visually-hidden" htmlFor="amount">Amount of {sell} to pay</label>
        <input id="amount" inputMode="decimal" autoComplete="off" placeholder="0" maxLength={24} aria-describedby="note" disabled={!!busy}
          aria-invalid={!!badAmount} value={text} onChange={(event) => { const next = typed(event.target.value, decimals); if (next !== undefined) change({ text: next }); }} />
        <output htmlFor="amount" aria-live="off" aria-label={`Amount of ${buy} you receive`} className={found?.out ? undefined : 'none'}>{found?.out ? amountOf(found.out, buy) : '0'}</output>
        {/* Read aloud only when it is a problem: the price changes with almost every block. */}
        <p id="note" role={problem ? 'alert' : undefined} className={problem && 'error'}><Fade of={problem || 'price'}>{note}</Fade></p>
      </div>

      {!!minimum && !badAmount && rows && (
        <dl className="facts">
          <div><dt>Minimum received</dt><dd>{amountOf(minimum, buy)} {buy}</dd></div>
          <div><dt>Price impact</dt><dd className={found.impact >= HIGH_IMPACT ? 'high' : undefined}>{percent(found.impact)}</dd></div>
          <div><dt>Route</dt><dd>{found.path.join(' → ')}, {percent(poolFee(found.path))} fee</dd></div>
          {fee && <div><dt>Network fee</dt><dd>{`about ${short(fee.likely)}`.replace('about <', '<')} QMS</dd></div>}
          <Tolerance value={tolerance} choose={(tolerance) => change({ tolerance })} disabled={!!busy} />
        </dl>
      )}

      <button type="submit" className="submit" disabled={!action.run}><Fade of={action.label} /></button>
      <p className="aside">Swaps run on <a href="https://testnet.qwap.xyz/" target="_blank" rel="noopener noreferrer">Qwap</a>, without Quoridge's hybrid signatures</p>

      <Entries label="Your swaps" all={all} setAll={setAll} disabled={!!busy} show={show}
        entries={swaps.map((s) => ({ id: s.id, text: `${amountOf(BigInt(s.amount), s.sell)} ${s.sell} to ${s.buy}`, account: s.account, state: swapSummary(s) }))} />
    </form>
  );
}

/** How far the price may move against the person before the swap is refused. */
function Tolerance({ value, choose, disabled }: { value: number; choose: (value: number) => void; disabled: boolean }) {
  const { open, toggle, close, button, list } = useMenu();
  const chosen = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (open) chosen.current?.focus(); }, [open]);
  return (
    <div className="tolerance">
      <dt id="tolerance">Max slippage</dt>
      <dd>
        <button type="button" className="text-button" ref={button} aria-expanded={open} aria-controls="tolerances" aria-describedby="tolerance" disabled={disabled} onClick={toggle}>{value / 100}% <Chevron /></button>
        <ul id="tolerances" ref={list} aria-labelledby="tolerance" hidden={!open}>
          {TOLERANCES.map((option) => (
            <li key={option}><button type="button" ref={option === value ? chosen : undefined} aria-current={option === value ? 'true' : undefined} onClick={() => { choose(option); close(); }}>{option / 100}%</button></li>
          ))}
        </ul>
      </dd>
    </div>
  );
}
