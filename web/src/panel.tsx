// The card in the middle of the page: the bridge form, the swap form, or the card of one transfer or swap.
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Arrived } from './arrived.tsx';
import { symbol } from './assets.ts';
import { paintSides } from './background.js';
import { Bridge, bridgeStart } from './bridge.tsx';
import { chainOf, other, type Side } from './chains.ts';
import { amountsChanged, type Busy, type FormProps } from './form.ts';
import { glide, still } from './glide.ts';
import type { Connect } from './navbar.tsx';
import { preloadPassport, Status } from './status.tsx';
import { swapStore, transferStore } from './store.ts';
import { Swap, swapStart } from './swap-form.tsx';
import { SwapStatus } from './swap-status.tsx';
import type { Transfer } from './transfer.ts';
import { short } from './units.ts';

type Mode = 'bridge' | 'swap';
const modes: { id: Mode; label: string }[] = [{ id: 'bridge', label: 'Bridge' }, { id: 'swap', label: 'Swap' }];
// The address says which form is open, so that a link can lead to the swap and a reload stays there.
const SWAP = '#swap';
/** A link to another part of the page, such as #about, takes the place of #swap in the address. The browser's history remembers the form then. */
const opened = (): Mode => (location.hash === SWAP || history.state?.swap ? 'swap' : 'bridge');
const remember = (mode: Mode, address?: string) => history.replaceState({ ...history.state, swap: mode === 'swap' }, '', address);

export function Panel({ connect, noWallet }: { connect: Connect; noWallet: boolean }) {
  const [mode, setMode] = useState<Mode>(opened);
  const [busy, setBusy] = useState<Busy>();
  /** The transfer or swap whose card is open. */
  const [shown, show] = useState<string>();
  const [bridge, setBridge] = useState(bridgeStart);
  const [swap, setSwap] = useState(swapStart);
  const transfers = transferStore.use(), swaps = swapStore.use();
  const queries = useQueryClient();
  const transfer = transfers.find((t) => t.id === shown), exchange = swaps.find((s) => s.id === shown);

  // The page behind the card has the colors of the networks in front of it: the sending one on the left, the receiving one
  // on the right, and QMS on both sides for a swap. A transfer that is open has its own direction.
  const from = transfer?.from ?? bridge.from;
  const [left, right]: [Side, Side] = mode === 'swap' ? ['qms', 'qms'] : [from, other(from)];
  useLayoutEffect(() => paintSides(left, right), [left, right]);

  // The button that was pressed goes away with the form or the card it was on. The focus goes to what has taken its place,
  // so that a keyboard goes on from there and a screen reader says what it is.
  const place = useRef<HTMLDivElement>(null), before = useRef(shown);
  useEffect(() => {
    if (before.current === shown) return;
    before.current = shown;
    place.current?.focus({ preventScroll: true });
  }, [shown]);

  useEffect(() => glide(place.current!), []);
  // The other form has the same places, so only what stands in them comes in softly.
  const formShown = useRef(mode);
  useLayoutEffect(() => {
    if (formShown.current === mode) return;
    formShown.current = mode;
    if (!still()) for (const part of place.current!.querySelectorAll('.end > *, .amount > *')) part.animate({ opacity: [0, 1] }, { duration: 420, easing: 'ease-out' });
  }, [mode]);

  function choose(next: Mode) {
    setMode(next);
    remember(next, next === 'swap' ? SWAP : location.pathname + location.search);
  }
  // A link to the swap that is opened while the page is here already.
  useEffect(() => {
    const follow = () => {
      if (location.hash !== SWAP) remember(mode);
      else if (!busy) { setMode('swap'); show(undefined); }
    };
    addEventListener('hashchange', follow);
    return () => removeEventListener('hashchange', follow);
  }, [busy, mode]);

  // A finished transfer changes the balance.
  const finished = transfers.filter((t) => t.result).length;
  useEffect(() => amountsChanged(queries), [finished]);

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
  const passportListed = mode === 'bridge' && transfers.slice(0, 3).some((t) => t.result === 'arrived');
  useEffect(() => {
    if (!passportListed) return;
    if (typeof requestIdleCallback !== 'function') { const timer = setTimeout(preloadPassport, 2000); return () => clearTimeout(timer); }
    const idle = requestIdleCallback(preloadPassport, { timeout: 3000 });
    return () => cancelIdleCallback(idle);
  }, [passportListed]);
  function view(t: Transfer) {
    setArrival(undefined);
    if (!busy && transfers.some((x) => x.id === t.id)) { choose('bridge'); show(t.id); }
    document.querySelector('main')?.scrollIntoView({ block: 'start' });
  }

  const card = transfer ? <Status key={transfer.id} transfer={transfer} close={() => { show(undefined); amountsChanged(queries); }} />
    : exchange ? <SwapStatus key={exchange.id} swap={exchange} close={() => { show(undefined); amountsChanged(queries); }} />
    : undefined;
  const common: Omit<FormProps<never>, 'choice' | 'change'> = { connect, noWallet, onScreen: !card, busy, setBusy, show };
  return (
    <>
      {arrival && createPortal(
        <Arrived key={arrival.id} text={`${short(BigInt(arrival.amount))} ${symbol(arrival.asset, other(arrival.from))} arrived on ${chainOf[other(arrival.from)].name}`}
          onView={() => view(arrival)} onClose={() => setArrival(undefined)} />,
        document.body,
      )}
      <div className="place" ref={place} tabIndex={-1} role="group" aria-label={transfer ? 'Your transfer' : exchange ? 'Your swap' : mode === 'bridge' ? 'Bridge' : 'Swap'}>
        {card}
        {/* The form stays in place behind a card, empty and out of sight, because it goes on reading. */}
        <div className={card ? undefined : 'card'} hidden={!!card}>
          {!card && (
            <div className="modes" data-mode={mode} role="group" aria-label="Bridge or swap">
              {modes.map(({ id, label }) => <button type="button" key={id} aria-pressed={id === mode} disabled={!!busy} onClick={() => choose(id)}>{label}</button>)}
            </div>
          )}
          {mode === 'bridge'
            ? <Bridge {...common} choice={bridge} change={(news) => setBridge((old) => ({ ...old, ...news }))} />
            : <Swap {...common} choice={swap} change={(news) => setSwap((old) => ({ ...old, ...news }))} />}
        </div>
      </div>
    </>
  );
}

/** Whether enough of the card is on screen to see a change in it. */
function cardInSight() {
  const card = document.querySelector('main .card');
  if (!card || document.hidden) return !!card;
  const { top, bottom } = card.getBoundingClientRect();
  return Math.min(bottom, innerHeight) - Math.max(top, 0) > 160;
}
