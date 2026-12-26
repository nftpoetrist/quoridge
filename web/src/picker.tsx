// One end of a form: the asset that is chosen there, and the list it is chosen from.
import { useMenu } from './menu.ts';

export const Icon = ({ id }: { id: string }) => <svg className="icon" aria-hidden="true"><use href={`#${id}`} /></svg>;
export const Chevron = () => <svg className="chevron" viewBox="0 0 12 12" aria-hidden="true"><path d="m2.5 4.5 3.5 3.5 3.5-3.5" /></svg>;

/** `icon` is a symbol in parts/symbols.html. One that is disabled stays in the list. */
export interface Option<Id extends string> { id: Id; symbol: string; title: string; icon: string; disabled?: boolean }

/** `line` stands under the chosen symbol. The icon is on the outer edge of the card: left at the left end, right at the right one. */
export function Picker<Id extends string>({ name, label, edge, line, options, chosen, choose, prepare, disabled }: {
  name: string; label: string; edge: 'left' | 'right'; line: string; options: Option<Id>[]; chosen: Id;
  choose: (id: Id) => void; prepare: (id: Id) => void; disabled: boolean;
}) {
  const { open, toggle, close, button, list } = useMenu();
  const id = `assets-${name}`;
  const now = options.find((option) => option.id === chosen)!;
  const mark = <Icon id={now.icon} />;
  const text = <span className="name"><strong>{now.symbol} <Chevron /></strong> <span className="line">{line}</span></span>;
  return (
    <>
      <button type="button" className="pick" ref={button} aria-expanded={open} aria-controls={id} disabled={disabled} onClick={toggle}>
        {edge === 'left' ? <>{mark}{text}</> : <>{text}{mark}</>}
      </button>
      <ul className="assets" id={id} ref={list} aria-label={label} hidden={!open}>
        {options.map((option) => (
          <li key={option.id}><button type="button" aria-current={option.id === chosen ? 'true' : undefined} disabled={option.disabled} onClick={() => { choose(option.id); close(); }}
            onPointerEnter={() => prepare(option.id)} onFocus={() => prepare(option.id)}>
            <Icon id={option.icon} />
            <span className="name"><strong>{option.symbol}</strong> {option.title}</span>
          </button></li>
        ))}
      </ul>
    </>
  );
}
