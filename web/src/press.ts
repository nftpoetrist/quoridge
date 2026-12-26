// While one page glides over to the next (transition.css), the browser gives every press to the document itself instead of
// what is under it. This ends the movement at once and hands the press on, so that nobody who is quick has to press twice.
const moving = () => document.getAnimations().filter((move) => (move.effect as KeyframeEffect | null)?.pseudoElement?.startsWith('::view-transition'));

addEventListener('click', async (event) => {
  if (!event.isTrusted || event.target !== document.documentElement) return;
  const moves = moving();
  if (!moves.length) return;
  for (const move of moves) move.finish();
  const { clientX, clientY, ctrlKey, metaKey, shiftKey } = event;
  let found: Element | null = null;
  // The browser takes the pictures of the pages away a frame or two later.
  for (let frame = 0; frame < 10 && (!found || found === document.documentElement); frame++) {
    await new Promise(requestAnimationFrame);
    found = document.elementFromPoint(clientX, clientY);
  }
  found?.closest('a, button, summary')?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, clientX, clientY, ctrlKey, metaKey, shiftKey }));
});
