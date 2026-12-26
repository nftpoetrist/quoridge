// A pair that is turned around: what belongs to a token moves in a straight line to the other end, and the two pass each
// other behind the button in the middle. Only position and opacity change, so the browser can run it on its own.
import { useLayoutEffect, useRef } from 'react';
import { still } from './glide.ts';

const TIMING = { duration: 480, easing: 'cubic-bezier(0.6, 0, 0.2, 1)', id: 'turn' };
/**
 * What moves, at each end, and from where to where on its way it is out of sight. The icons stay in sight: they are behind
 * the button when they meet. The words wait until the icon has gone past them, the numbers only until they have met.
 */
const PARTS = {
  icon: { left: '.left .pick .icon', right: '.right .pick .icon' },
  symbol: { left: '.left .pick strong', right: '.right .pick strong', hidden: [0.2, 0.8] },
  line: { left: '.left .pick .line', right: '.right .pick .line', hidden: [0.2, 0.8] },
  label: { left: '.left .balance > span', right: '.right .balance > span', hidden: [0.3, 0.7] },
  held: { left: '.left .balance > b', right: '.right .balance > b', hidden: [0.3, 0.7] },
  amount: { left: 'input', right: 'output', hidden: [0.3, 0.7] },
} satisfies Record<string, { left: string; right: string; hidden?: [number, number] }>;
type Part = { left: string; right: string; hidden?: [number, number] };
const parts = Object.entries(PARTS) as [string, Part][];

/** Where the text itself begins, not its box, which is as wide as there is room. An icon and a field begin with their box. */
function leftOf(element: Element) {
  if (!element.textContent) return element.getBoundingClientRect().left;
  const range = document.createRange();
  range.selectNodeContents(element);
  return range.getBoundingClientRect().left;
}

/** `form` goes on the element around it all. `hold` has to be called right before the pair changes. */
export function useTurn(left: string, right: string) {
  const form = useRef<HTMLFormElement>(null);
  const before = useRef<{ places: Map<string, { left: number; opacity: string }>; words: Map<string, string>; turned: string } | undefined>(undefined);
  const ends = [['left', left], ['right', right]] as const;

  function hold() {
    // Also right in the middle of a turn: the next one goes on from what is on the screen.
    const places = new Map<string, { left: number; opacity: string }>(), words = new Map<string, string>();
    for (const [end, token] of ends) for (const [name, part] of parts) {
      const element = form.current?.querySelector(part[end]);
      if (!element) continue;
      places.set(`${token} ${name}`, { left: leftOf(element), opacity: getComputedStyle(element).opacity });
      words.set(`${end} ${name}`, element.textContent);
    }
    before.current = { places, words, turned: `${right} ${left}` };
  }

  useLayoutEffect(() => {
    const was = before.current;
    before.current = undefined;
    if (!was || !form.current || still()) return;
    for (const animation of form.current.getAnimations({ subtree: true })) if (animation.id === TIMING.id) animation.cancel();
    const turned = was.turned === `${left} ${right}`;
    for (const [end, token] of ends) for (const [name, { hidden, ...part }] of parts) {
      const element = form.current.querySelector(part[end]), from = was.places.get(`${token} ${name}`);
      if (!element) continue;
      // Another token has come to this end, from the list. Words that are the same for both stay as they are.
      if (!from) {
        if (name !== 'amount' && (name === 'icon' || was.words.get(`${end} ${name}`) !== element.textContent)) element.animate({ opacity: [0, 1] }, { ...TIMING, duration: 240, easing: 'ease-out' });
        continue;
      }
      const way = from.left - leftOf(element);
      if (!turned || Math.abs(way) < 1) continue;
      // The offsets are parts of the way, not of the time.
      element.animate([
        { transform: `translateX(${way}px)`, opacity: from.opacity },
        ...(hidden ?? []).map((offset) => ({ opacity: 0, offset })),
        { transform: 'none', opacity: 1 },
      ], TIMING);
    }
    if (!turned) return;
    form.current.querySelector('.reverse svg')?.animate({ transform: ['rotate(-180deg)', 'none'] }, TIMING);
    // These stay where they are. Max comes back once the balance beside it stands still.
    form.current.querySelector('.balance .text-button')?.animate([{ opacity: 0 }, { opacity: 0, offset: 0.75 }, {}], { ...TIMING, duration: 640, easing: 'linear' });
    for (const element of form.current.querySelectorAll('#note, #unit')) element.animate({ opacity: [0, 0, 1] }, TIMING);
  }, [left, right]);

  return { form, hold };
}
