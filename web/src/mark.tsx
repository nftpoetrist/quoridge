// The round mark of a check: empty while waiting, a turning arc while checking, then a tick drawn once.
export type MarkState = 'waiting' | 'checking' | 'ok' | 'bad';

export function Mark({ state }: { state: MarkState }) {
  return (
    <svg className={`pp-mark ${state}`} viewBox="0 0 20 20" aria-hidden="true">
      <circle className="pp-ring" cx="10" cy="10" r="8.25" />
      {state === 'bad' ? <path className="pp-tick" d="M10 5.8v5.2M10 13.6v.6" /> : <path className="pp-tick" d="M6.2 10.4l2.6 2.6 5-5.4" />}
    </svg>
  );
}
