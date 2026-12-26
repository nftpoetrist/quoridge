// The note in the corner when a transfer arrives while its card is out of sight.
import { useEffect, useRef, useState } from 'react';
import { Mark } from './mark.tsx';

const SHOWN_MS = 9000;
const LEAVES_MS = 200; // as in style.css

/** Stays while the pointer or the keyboard is on it, and counts only while the page is in view. */
export function Arrived({ text, onView, onClose }: { text: string; onView: () => void; onClose: () => void }) {
  const [held, setHeld] = useState(false);
  const [visible, setVisible] = useState(!document.hidden);
  /** What happens once the note has gone. */
  const [leaving, leave] = useState<'close' | 'view'>();
  // The parent may render often; what it wants now is used without starting the count again.
  const then = useRef({ close: onClose, view: onView });
  then.current = { close: onClose, view: onView };
  useEffect(() => {
    if (!leaving) return;
    const timer = setTimeout(() => then.current[leaving](), LEAVES_MS);
    return () => clearTimeout(timer);
  }, [leaving]);
  useEffect(() => {
    const follow = () => setVisible(!document.hidden);
    document.addEventListener('visibilitychange', follow);
    return () => document.removeEventListener('visibilitychange', follow);
  }, []);
  useEffect(() => {
    if (held || !visible) return;
    const timer = setTimeout(() => leave('close'), SHOWN_MS);
    return () => clearTimeout(timer);
  }, [held, visible]);
  return (
    <div className={`pp-toast${leaving ? ' leaving' : ''}`} role="status" onMouseEnter={() => setHeld(true)} onMouseLeave={() => setHeld(false)} onFocus={() => setHeld(true)} onBlur={() => setHeld(false)}>
      <Mark state="ok" />
      <div>
        <strong>{text}</strong>
        <span>Its transfer passport is ready</span>
      </div>
      <button type="button" className="text-button" onClick={() => leave('view')}>View</button>
      <button type="button" className="pp-close" onClick={() => leave('close')} aria-label="Close">×</button>
    </div>
  );
}
