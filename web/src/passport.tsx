// The transfer passport card. The checks run one after another, and each row turns only when its own
// check has really finished. Loaded only when a transfer has arrived, or on the passport page.
import './passport.css';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { Hash } from 'viem';
import { chainOf, other, type Side } from './chains.ts';
import { Fade } from './fade.tsx';
import { Mark, type MarkState } from './mark.tsx';
import { checkAccepted, checkEcdsa, checkMlDsa, checkOrigin, Explained, findDelivery, type Delivery, type Result } from './passport.ts';
import { short } from './units.ts';

const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
// Long enough to follow with the eye. The time measured is shown as it is.
const ROW_MS = 520;
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** `unread`: the check could not be done because the network did not answer, which says nothing against the transfer. */
interface Row { title: string; state: MarkState; detail?: string; ms?: number; link?: string; unread?: boolean }

const explorer = (side: Side) => chainOf[side].blockExplorers!.default.url;
const duration = (seconds: number) => (seconds < 60 ? `${seconds} s` : `${Math.floor(seconds / 60)} min ${seconds % 60} s`);
const date = (time: Date, year: boolean) => time.toLocaleString('en-GB', { day: 'numeric', month: 'short', ...(year ? { year: 'numeric' } : {}), hour: '2-digit', minute: '2-digit' });

/** The route as a line from the sending network to the receiving one, with one dot that travels it once. */
function Lane({ from, go }: { from: Side; go: boolean }) {
  const [start, end] = [from, other(from)].map((side) => (side === 'sepolia' ? 'Sepolia' : 'QMS Testnet'));
  return (
    <div className={`pp-lane${go ? ' pp-go' : ''}`} aria-hidden="true">
      <span className="pp-end">{start}</span>
      <span className="pp-track"><span className="pp-dot" /></span>
      <span className="pp-end">{end}</span>
    </div>
  );
}

/** `children` are the buttons below the card's panel, which differ between the bridge and the passport page. */
export function Passport({ from, hash, children }: { from: Side; hash: Hash; children?: ReactNode }) {
  const to = other(from);
  const [delivery, setDelivery] = useState<Delivery>();
  const [failure, setFailure] = useState<string>();
  const [attempt, setAttempt] = useState(0);
  const [rows, setRows] = useState<Row[]>([]);
  const [data, setData] = useState<Record<string, string[]>>({});
  const [raw, setRaw] = useState(false);
  const [copied, setCopied] = useState<'copied' | 'refused'>();
  const [checkedAt, setCheckedAt] = useState<Date>();
  const run = useRef(0);

  useEffect(() => {
    const id = ++run.current; // a later run (or React's second one in development) makes this one stop
    const live = () => run.current === id;
    const set = (i: number, row: Partial<Row>) => { if (live()) setRows((all) => all.map((r, j) => (j === i ? { ...r, ...row } : r))); };
    setFailure(undefined);
    setDelivery(undefined);
    setData({});
    setCheckedAt(undefined);
    setRows([
      { title: 'Classical signatures', state: 'waiting' },
      { title: 'Post-quantum signatures', state: 'waiting' },
      { title: `Sent on ${chainOf[from].name}`, state: 'waiting' },
      { title: `Accepted on ${chainOf[to].name}`, state: 'waiting' },
    ]);
    (async () => {
      let d: Delivery;
      try {
        d = await findDelivery(from, hash);
      } catch (error) {
        if (live()) setFailure(error instanceof Explained ? error.message : 'The networks cannot be reached right now');
        return;
      }
      if (!live()) return;
      setDelivery(d);
      const checks: [(d: Delivery) => Promise<Result>, string?][] = [
        [checkEcdsa], [checkMlDsa], [checkOrigin, `${explorer(from)}/tx/${d.origin.hash}`], [checkAccepted, `${explorer(to)}/tx/${d.delivery.hash}`],
      ];
      if (!calm()) await pause(700); // the dot travels the line first
      for (const [i, [check, link]] of checks.entries()) {
        set(i, { state: 'checking' });
        const begin = performance.now();
        let unread = false;
        const result = await check(d).catch((error): Result => {
          unread = !(error instanceof Explained);
          return { ok: false, detail: unread ? 'Could not be read from the network' : (error as Error).message };
        });
        if (!calm()) await pause(Math.max(0, ROW_MS - (performance.now() - begin)));
        set(i, { state: result.ok ? 'ok' : 'bad', detail: result.detail, ms: result.ms, link, unread });
        if (result.data && live()) setData((all) => ({ ...all, ...result.data }));
      }
      if (live()) setCheckedAt(new Date());
    })();
    return () => { run.current++; };
  }, [from, hash, to, attempt]);

  const finished = !!checkedAt;
  const took = delivery ? delivery.delivery.time - delivery.origin.time : 0;
  const verified = finished && rows.every((r) => r.state === 'ok');
  // Only checks that were done and failed make a transfer "not verified"; an unanswered one leaves it open.
  const failed = rows.some((r) => r.state === 'bad' && !r.unread);
  const incomplete = finished && !failed && rows.some((r) => r.unread);
  async function copy() {
    let result: 'copied' | 'refused' = 'copied';
    // Browsers allow it only on secure pages and with the page in focus.
    try { await navigator.clipboard.writeText(`${location.origin}/passport?from=${from}&tx=${hash}`); } catch { result = 'refused'; }
    setCopied(result);
    setTimeout(() => setCopied(undefined), 1600);
  }

  return (
    <div className={`card passport pp-from-${from}`}>
      <div className="status">
        <div className="pp-head">
          <h1>Transfer passport</h1>
          {delivery && <span className={`pp-badge${verified ? ' good' : ''}`}>{verified ? 'Verified' : incomplete ? 'Incomplete' : finished ? 'Not verified' : 'Checking'}</span>}
        </div>
        {delivery ? <>
          <p className="sum">{short(delivery.amount)} <small>{delivery.symbols?.[1] ?? 'tokens'}</small></p>
          {/* The two chains keep their own clocks, so a time that is not positive is left out. */}
          <p className="pp-when">Arrived on {chainOf[to].name}{took > 0 && ` in ${duration(took)}`} · {date(new Date(delivery.delivery.time * 1000), true)}</p>
        </> : !failure && <><p className="sum pp-loading">Reading the networks</p><p className="pp-when" aria-hidden="true">{'\u00a0'}</p></>}
        <Lane from={from} go={!!delivery} />
        {failure ? <>
          <p className="about error" role="alert">{failure}</p>
          <button type="button" className="text-button pp-retry" onClick={() => setAttempt(attempt + 1)}>Try again</button>
        </> : (
          <ul className="pp-checks" aria-live="polite">
            {rows.map((row) => (
              <li key={row.title} className={row.state}>
                <Mark state={row.state} />
                <div>
                  <span className="pp-title">{row.title}</span>
                  <span className="pp-detail">
                    {row.state === 'checking' ? 'Checking in your browser'
                      // The time stays on one line with the last word before it.
                      : row.ms !== undefined && row.state === 'ok' && row.detail ? `${row.detail.replace(/ (?=\S+$)/, '\u00a0')}\u00a0·\u00a0${row.ms < 1 ? '<1' : Math.round(row.ms)}\u00a0ms`
                      : row.detail ?? '\u00a0'}
                  </span>
                </div>
                {row.link && row.state !== 'checking' && <a href={row.link} target="_blank" rel="noopener noreferrer">View<span className="visually-hidden"> on {row.title.endsWith(chainOf[from].name) ? chainOf[from].name : chainOf[to].name}</span></a>}
              </li>
            ))}
          </ul>
        )}
        {incomplete && <button type="button" className="text-button pp-retry" onClick={() => setAttempt(attempt + 1)}>Try again</button>}
        {/* Its place is kept while the checks run, so that nothing below it moves when it appears. */}
        {/* One line, so that the whole card fits on a laptop screen. Its place is kept while the checks run, so that nothing below it moves when it appears. */}
        {(verified || (!failure && !finished)) && (
          <div className={`pp-seal${verified ? '' : ' pp-seal-space'}`} aria-hidden={verified ? undefined : true}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2.8l7.2 2.9v5.6c0 4.5-3 8.3-7.2 9.9-4.2-1.6-7.2-5.4-7.2-9.9V5.7z" /><path className="pp-seal-tick" d="M8.6 12.2l2.3 2.3 4.6-4.9" /></svg>
            <p><strong>Verified in your browser</strong> · {date(checkedAt ?? new Date(), false)} · without our servers</p>
          </div>
        )}
        {delivery && (
          <div className="pp-tools">
            <button type="button" className="text-button" onClick={copy}><Fade of={copied === 'copied' ? 'Link copied' : copied === 'refused' ? 'The browser did not allow copying' : 'Copy link'} /></button>
            <button type="button" className="text-button" onClick={() => setRaw(!raw)} aria-expanded={raw}><Fade of={raw ? 'Hide the data' : 'Show the data'} /></button>
            {/* What the checks rely on (public RPCs, keys that come with the site, one operator, QMS finality as reported) is in the docs. */}
            <a className="text-button" href="/docs#passport">Limits</a>
          </div>
        )}
        {raw && delivery && (
          <dl className="pp-raw">
            <div><dt>Message</dt><dd>{delivery.id}</dd></div>
            <div><dt>Sent on {chainOf[from].name}</dt><dd>{delivery.origin.hash}, block {delivery.origin.block.toString()}</dd></div>
            <div><dt>Delivered on {chainOf[to].name}</dt><dd>{delivery.delivery.hash}, block {delivery.delivery.block.toString()}</dd></div>
            {Object.entries(data).map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v.join(', ')}</dd></div>)}
          </dl>
        )}
      </div>
      {children}
    </div>
  );
}
