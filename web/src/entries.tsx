// What was sent from this browser before, under a form: the last three, and all of them on request.
import type { Address } from 'viem';
import { useOwner } from './form.ts';
import { Chevron } from './picker.tsx';

/** `state` says how it stands. `prepare` runs as soon as the pointer or the focus reaches the entry. */
export interface Entry { id: string; text: string; account: Address; state: string; prepare?: () => void }
const FEW = 3;

/** `all` is kept by the form, so that the list is still open after a look at one of its entries. */
export function Entries({ label, entries, all, setAll, disabled, show }: { label: string; entries: Entry[]; all: boolean; setAll: (all: boolean) => void; disabled: boolean; show: (id: string) => void }) {
  const owner = useOwner();
  if (!entries.length) return null;
  const more = entries.length > FEW;
  return (
    <>
      <ul className={`transfers${more && all ? ' all' : ''}`} id="entries" aria-label={label}>
        {(all ? entries : entries.slice(0, FEW)).map(({ id, text, account, state, prepare }) => (
          <li key={id}><button type="button" disabled={disabled} onClick={() => show(id)} onPointerEnter={prepare} onFocus={prepare}>
            <span>{text}{owner(account) && <small> from {owner(account)}</small>}</span>
            <span>{state}</span>
          </button></li>
        ))}
      </ul>
      {more && <button type="button" className="more" aria-expanded={all} aria-controls="entries" onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show all ${entries.length}`} <Chevron /></button>}
    </>
  );
}
