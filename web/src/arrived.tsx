// The note in the corner when a transfer arrives while its card is out of sight.
import { useEffect, useRef, useState } from 'react';
import { Mark } from './mark.tsx';

const SHOWN_MS = 9000;

/** Stays while the pointer or the keyboard is on it, and counts only while the page is in view. */
export function Arrived({ text, onView, onClose }: { text: string; onView: () => void; onClose: () => void }) {
  const [held, setHeld] = useState(false);
  const [visible, setVisible] = useState(!document.hidden);
  // The parent may render often; its newest close is used without starting the count again.
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const follow = () => setVisible(!document.hidden);
    document.addEventListener('visibilitychange', follow);
    return () => document.removeEventListener('visibilitychange', follow);
  }, []);
  useEffect(() => {
    if (held || !visible) return;
    const timer = setTimeout(() => close.current(), SHOWN_MS);
    return () => clearTimeout(timer);
  }, [held, visible]);
  return (
    <div className="pp-toast" role="status" onMouseEnter={() => setHeld(true)} onMouseLeave={() => setHeld(false)} onFocus={() => setHeld(true)} onBlur={() => setHeld(false)}>
      <Mark state="ok" />
      <div>
        <strong>{text}</strong>
        <span>Its transfer passport is ready</span>
      </div>
      <button type="button" className="text-button" onClick={onView}>View</button>
      <button type="button" className="pp-close" onClick={onClose} aria-label="Close">×</button>
    </div>
  );
}
