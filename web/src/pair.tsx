// The two ends of a form and the button that turns them around. What is given is on the left, what comes back on the
// right, on the bridge as in a swap. Each end says what the wallet holds of its token. See turn.ts for the movement.
import type { ReactNode } from 'react';
import { Picker, type Option } from './picker.tsx';
import { held } from './units.ts';

export interface End<Id extends string> {
  /** Of the list, which gets the id `assets-<name>`. */
  name: string; label: string;
  role: string;
  /** The network, under the symbol. */
  line: string;
  options: Option<Id>[]; chosen: Id;
  choose: (id: Id) => void; prepare: (id: Id) => void;
  /** Missing without a wallet. A `value` that is not known yet leaves a quiet bar. */
  balance?: { value?: bigint; decimals: number; failed: boolean };
}

export function Pair<Id extends string>({ left, right, max, turn, disabled }: {
  left: End<Id>; right: End<Id>; disabled: boolean;
  /** Fills in all that can be given, once that is known. */
  max?: () => void;
  turn: { label: string; run: () => void; prepare: () => void };
}) {
  const end = (edge: 'left' | 'right', { role, balance, ...picker }: End<Id>, more?: ReactNode) => (
    <div className={`end ${edge}`}>
      <span className="role">{role}</span>
      <Picker {...picker} edge={edge} disabled={disabled} />
      {balance && (
        <div className="balance">
          <span>Balance</span> {balance.failed ? <b key="failed" className="failed">unavailable</b>
            : balance.value === undefined ? <b key="reading" className="reading">…</b>
            : <b key="known">{held(balance.value, balance.decimals)}</b>}
          {more}
        </div>
      )}
    </div>
  );
  return (
    <div className="route">
      {/* Max is always there, so that nothing moves when the last number it needs has been read. */}
      {end('left', left, <button type="button" className="text-button" disabled={!max || disabled} onClick={max}>Max</button>)}
      {end('right', right)}
      <button type="button" className="reverse" aria-label={turn.label} disabled={disabled} onClick={turn.run} onPointerEnter={turn.prepare} onFocus={turn.prepare}>
        <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M3.5 6.6h13m0 0-3.4-3.4M16.5 6.6l-3.4 3.4M16.5 13.4h-13m0 0L6.9 10M3.5 13.4l3.4 3.4" /></svg>
      </button>
    </div>
  );
}
