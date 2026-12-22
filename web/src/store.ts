// The transfers made in this browser. Kept in local storage, so closing the page does not lose them.
import { useSyncExternalStore } from 'react';
import { isAddress, isHash } from 'viem';
import { isAsset } from './assets.ts';
import type { Transfer } from './transfer.ts';

const KEY = 'quoridge.transfers';
function load(): Transfer[] {
  try {
    const list = JSON.parse(localStorage.getItem(KEY) ?? '[]') as (Omit<Transfer, 'asset'> & { asset?: unknown })[];
    return list
      // Stored before there was a choice of asset: the page sent nothing but SepoliaETH and qETH then.
      .map((t) => ({ ...t, asset: t.asset ?? 'ETH' }))
      .filter((t): t is Transfer => isAsset(t.asset) && isHash(t.id) && isHash(t.hash) && isAddress(t.account) && (t.from === 'sepolia' || t.from === 'qms') && /^\d+$/.test(t.amount) && Number.isFinite(t.sentAt));
  } catch { return []; }
}
let transfers = load();
let stored = true;
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((listener) => listener());
function save(change: (list: Transfer[]) => Transfer[]) {
  transfers = change(stored ? load() : transfers); // another tab may have added one
  try { localStorage.setItem(KEY, JSON.stringify(transfers)); } catch { stored = false; } // full or off: followed until the page closes
  changed();
}
addEventListener('storage', (event) => {
  if (event.key !== KEY) return;
  transfers = load();
  changed();
});

export const addTransfer = (t: Transfer) => save((list) => [t, ...list]);
export const updateTransfer = (id: string, news: Partial<Transfer>) => save((list) => list.map((t) => (t.id === id ? { ...t, ...news } : t)));
export const removeTransfer = (id: string) => save((list) => list.filter((t) => t.id !== id));
export const useTransfers = () => useSyncExternalStore((listener) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}, () => transfers);
