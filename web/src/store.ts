// The transfers and swaps made in this browser. Kept in local storage, so closing the page does not lose them.
import { useSyncExternalStore } from 'react';
import { isAddress, isHash } from 'viem';
import { isAsset } from './assets.ts';
import type { Sent } from './network.ts';
import { tokenIds } from './qwap.ts';
import type { Swap } from './swap.ts';
import type { Transfer } from './transfer.ts';

/** A list under one key. `read` turns what was stored into an entry, or into nothing when this page cannot use it. */
function createStore<T extends Sent & { id: string }>(key: string, read: (stored: any) => T | undefined) {
  // One entry that cannot be read must not take the others with it: the next save would delete them for good.
  const one = (stored: unknown) => { try { return read(stored) ?? []; } catch { return []; } };
  function load(): T[] {
    try {
      return (JSON.parse(localStorage.getItem(key) ?? '[]') as unknown[]).flatMap(one);
    } catch { return []; }
  }
  let entries = load();
  let stored = true;
  const listeners = new Set<() => void>();
  const changed = () => listeners.forEach((listener) => listener());
  function save(change: (list: T[]) => T[]) {
    entries = change(stored ? load() : entries); // another tab may have added one
    try { localStorage.setItem(key, JSON.stringify(entries)); } catch { stored = false; } // full or off: followed until the page closes
    changed();
  }
  addEventListener('storage', (event) => {
    if (event.key !== key) return;
    entries = load();
    changed();
  });
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  };
  return {
    add: (entry: T) => save((list) => [entry, ...list]),
    update: (id: string, news: Partial<T>) => save((list) => list.map((entry) => (entry.id === id ? { ...entry, ...news } : entry))),
    remove: (id: string) => save((list) => list.filter((entry) => entry.id !== id)),
    use: () => useSyncExternalStore(subscribe, () => entries),
  };
}
const isSent = (t: Sent & { id: string }) => isHash(t.id) && isHash(t.hash) && isAddress(t.account) && Number.isFinite(t.sentAt);
const isAmount = (value: unknown) => typeof value === 'string' && /^\d+$/.test(value);
/** An end that this page does not know, or that lacks what belongs to it, is forgotten. It is then read from the chain again. */
const reopened = <T extends { result?: unknown }>(entry: T, known: boolean): T => (known ? entry : { ...entry, result: undefined });

export const transferStore = createStore<Transfer>('quoridge.transfers', (stored) => {
  // Stored before there was a choice of asset: the page sent nothing but SepoliaETH and qETH then.
  const t = { ...stored, asset: stored.asset ?? 'ETH' };
  return isAsset(t.asset) && isSent(t) && (t.from === 'sepolia' || t.from === 'qms') && isAmount(t.amount)
    ? reopened(t, ['arrived', 'failed', 'cancelled'].includes(t.result)) : undefined;
});
export const swapStore = createStore<Swap>('quoridge.swaps', (s) => (
  tokenIds.includes(s.sell) && tokenIds.includes(s.buy) && isSent(s) && isAmount(s.amount) && Number.isFinite(s.deadline)
    ? reopened(s, s.result === 'done' ? isAmount(s.received) : ['failed', 'expired', 'cancelled', 'lost'].includes(s.result)) : undefined
));
