// The card changes its height softly: when rows come or go, when the other form is chosen, when a transfer takes the place
// of the form. What stays moves to its new place together with the edge of the card, and what is new fades in.
const TIMING = { duration: 420, easing: 'cubic-bezier(0.4, 0, 0.1, 1)', id: 'glide' };

export const still = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

/** The parts that move on their own, by what they are, so that the button of one form is the button of the next one too. */
function partsOf(card: HTMLElement) {
  const parts = new Map<string, HTMLElement>(), count = new Map<string, number>();
  for (const part of card.querySelectorAll<HTMLElement>(':scope > :not(form, .actions), form > *, .actions > *, .status > *')) {
    const name = part.classList[0] ?? part.tagName, n = count.get(name) ?? 0;
    count.set(name, n + 1);
    parts.set(`${name} ${n}`, part);
  }
  return parts;
}

/** Follows the card inside `place`, whichever it is at the moment. Returns what ends it. */
export function glide(place: HTMLElement) {
  /** The last layout, without any movement: the height, and how far each part is from the top of the card. */
  let last: { width: number; height: number; tops: Map<string, number> } | undefined;
  /** What moves at the moment. The first is the height, which goes from `from` to `last.height`. */
  let running: Animation[] = [], from = 0;

  function move() {
    const card = place.querySelector<HTMLElement>('.card');
    if (!card) return;
    const parts = partsOf(card);
    // Right in the middle of a movement the next one goes on from what is on the screen.
    const active = running.some((animation) => animation.playState !== 'finished');
    // Not read from the card, which may be another one by now.
    const height = active && last ? from + (last.height - from) * (running[0]!.effect!.getComputedTiming().progress ?? 1) : last?.height;
    const ahead = new Map<string, number>();
    if (active) for (const [name, part] of parts) ahead.set(name, new DOMMatrix(getComputedStyle(part).transform).f);
    for (const animation of running) animation.cancel();
    running = [];
    card.style.overflow = '';

    const box = card.getBoundingClientRect();
    const tops = new Map([...parts].map(([name, part]) => [name, part.getBoundingClientRect().top - box.top]));
    const before = last;
    last = { width: box.width, height: box.height, tops };
    // Also when the window has changed: then everything is simply where it belongs.
    if (!before || !height || before.width !== box.width || Math.abs(height - box.height) < 1 || still()) return;

    // An open list may reach out of the card, and one that closes still does.
    if (![...card.querySelectorAll('.assets, .tolerance ul')].some((list) => getComputedStyle(list).display !== 'none')) card.style.overflow = 'clip';
    from = height;
    const grow = card.animate({ height: [`${height}px`, `${box.height}px`] }, TIMING);
    grow.onfinish = () => { card.style.overflow = ''; };
    running = [grow];
    for (const [name, part] of parts) {
      const was = before.tops.get(name);
      if (was === undefined) { running.push(part.animate({ opacity: [0, 0, 1] }, TIMING)); continue; }
      const way = was + (ahead.get(name) ?? 0) - tops.get(name)!;
      if (Math.abs(way) >= 1) running.push(part.animate({ transform: [`translateY(${way}px)`, 'none'] }, TIMING));
    }
  }

  // What is inside the card is watched, not the card itself, whose height is what moves.
  let watched: Element[] = [];
  const sizes = new ResizeObserver(move);
  const watch = () => {
    const now = [...place.querySelectorAll('.card > *')];
    if (now.length === watched.length && now.every((part, i) => part === watched[i])) return;
    watched = now;
    sizes.disconnect();
    for (const part of now) sizes.observe(part);
  };
  const changes = new MutationObserver(watch);
  changes.observe(place, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] });
  watch();
  return () => { sizes.disconnect(); changes.disconnect(); };
}
