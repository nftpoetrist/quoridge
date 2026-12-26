// What the bridge form and the swap form share: how often they read, what a reading shows, and how they explain a wallet's error.
import { useQuery, type QueryClient } from '@tanstack/react-query';
import { useRef } from 'react';
import { isAddressEqual, type Address } from 'viem';
import { useAccount } from 'wagmi';
import type { Connect } from './navbar.tsx';
import { readPulse, stoppedSide } from './network.ts';

/** What the page is waiting for after a press. It also locks the switch between the two forms. */
export type Busy = 'checking' | 'network' | 'approval' | 'approving' | 'wallet' | undefined;

export interface FormProps<Choice> {
  connect: Connect;
  /** Whether a press on Connect found no wallet in this browser. */
  noWallet: boolean;
  /** False while a card stands in the place of the form. It goes on reading then, so that it is up to date when it comes back. */
  onScreen: boolean;
  busy: Busy;
  setBusy: (busy: Busy) => void;
  /** What was chosen and typed. Kept by the panel, so that it is still there after a look at the other form. */
  choice: Choice;
  change: (news: Partial<Choice>) => void;
  /** Shows the card of something that was sent. */
  show: (id: string) => void;
}
export const NO_WALLET = 'No wallet found. Install one such as MetaMask or Rabby, then reload this page';

export function explain(error: unknown, fallback: string) {
  // wagmi wraps some wallet errors in its own types, so look for the wallet's code in all causes.
  const codes: unknown[] = [], names: string[] = [];
  for (let e = error; e instanceof Object && codes.length < 10; e = (e as Error).cause) { codes.push((e as { code?: unknown }).code); names.push((e as Error).name); }
  if (codes.includes(4001)) return 'You declined the request in your wallet';
  if (codes.includes(-32002)) return 'Your wallet already has an open request. Open it to continue';
  if (names.some((name) => NOT_ASKED.includes(name))) return WALLET_CHANGED;
  return fallback;
}
/** Thrown by wagmi and viem before the wallet hears of the transaction, when it is on another account or network by then. */
const NOT_ASKED = ['ConnectorNotConnectedError', 'ConnectorAccountNotFoundError', 'ConnectorChainMismatchError', 'ChainMismatchError'];
export const WALLET_CHANGED = 'The account or network in your wallet changed, so the page stopped here. Look at the numbers, then try again';

export const EVERY = 15_000; // how often everything is read again, ms
const KEPT = 60_000; // how long the last reading stays on the screen while newer ones fail, ms

// Without a connection a reading has to fail like any other, not wait in silence, or the last one would stay for good.
export const live = { refetchInterval: EVERY, networkMode: 'always', refetchOnReconnect: true } as const;

/**
 * What a reading shows. A value that comes onto the screen has to be new: after reversing, choosing another asset or
 * closing a transfer, one from before is not shown and "…" stands there until it has been read again.
 * A value that is on the screen stays while it is read again, or it would blink every time an answer is slow, the
 * tab comes back or one reading fails. It goes once readings have failed for a while. Nothing is sent on the
 * strength of it: everything is read again right before.
 */
export function useSteady<T>(query: { isError: boolean; data: T | undefined; dataUpdatedAt: number; errorUpdatedAt: number }, key: string | undefined) {
  const shown = useRef<string>(undefined);
  // The time of the last failure is part of this so that every new failure renders, and so checks, again.
  const age = Math.max(Date.now(), query.errorUpdatedAt) - query.dataUpdatedAt;
  const fresh = !query.isError && age <= EVERY + 5_000;
  const stays = !!key && shown.current === key && !(query.isError && age > KEPT);
  const value = fresh || stays ? query.data : undefined;
  shown.current = value === undefined ? undefined : key;
  return value;
}

/**
 * After a transfer or a swap. What is on the screen is read again; everything else either form has read is forgotten, so
 * that an amount from before never comes back onto the screen. Of every asset: the fees were paid in the network's own
 * coin, which is also an asset.
 */
export function amountsChanged(queries: QueryClient) {
  for (const key of ['balances', 'room', 'fee', 'holdings', 'pools']) {
    queries.removeQueries({ queryKey: [key], type: 'inactive' });
    void queries.invalidateQueries({ queryKey: [key] });
  }
}

/** The account behind an entry of the list, shortened, if it is not the one that is connected. The list belongs to the browser, not to an account. */
export function useOwner() {
  const { address } = useAccount();
  return (account: Address) => (address && !isAddressEqual(address, account) ? `${account.slice(0, 6)}…${account.slice(-4)}` : '');
}

/** The network that has stopped producing blocks, if one has. Not knowing closes nothing: the check before sending asks again. */
export function useStopped() {
  const { data, isError } = useQuery({ queryKey: ['pulse'], queryFn: readPulse, retry: 1, ...live });
  return isError ? undefined : stoppedSide(data);
}

/**
 * Whether the rows under the amount are there. `known` is false while the balance of another asset is read: until then they
 * stay as they were, so that the card does not grow for a moment and shrink again.
 */
export function useRows(wanted: boolean, known: boolean) {
  const last = useRef(false);
  if (known) last.current = wanted;
  return last.current;
}

/** What was typed as an amount, or undefined for anything that is not a number of at most this many decimals. */
export function typed(value: string, decimals: number) {
  const next = value.trim().replace(',', '.');
  return new RegExp(`^\\d*\\.?\\d{0,${decimals}}$`).test(next) ? next : undefined;
}
