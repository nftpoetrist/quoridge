// While one page glides over to the next (transition.css), the browser gives every press to the document itself instead of
// what is under it. A press therefore ends the movement at once and is handed on, so that nobody who is quick has to press twice.
const root = document.documentElement;
const moving = () => document.getAnimations().filter((move) => (move.effect as KeyframeEffect | null)?.pseudoElement?.startsWith('::view-transition'));

/** Where the document itself was pressed, also just before the first frame. The movement may be over when the button is let go. */
let pressed: { x: number; y: number } | undefined;
addEventListener('pointerdown', (event) => {
  pressed = event.isTrusted && event.target === root ? { x: event.clientX, y: event.clientY } : undefined;
  if (pressed) for (const move of moving()) move.finish();
}, true);

addEventListener('click', async (event) => {
  if (!event.isTrusted || event.target !== root) return;
  const { clientX, clientY, ctrlKey, metaKey, shiftKey } = event, moves = moving();
  const held = pressed && Math.hypot(pressed.x - clientX, pressed.y - clientY) < 10;
  pressed = undefined;
  // The second half of a double click belongs to the page before.
  if ((!held && !moves.length) || event.detail > 1) return;
  for (const move of moves) move.finish();
  // The browser takes the pictures of the pages away a frame or two later.
  let found = document.elementFromPoint(clientX, clientY);
  for (let frame = 0; frame < 10 && (!found || found === root); frame++) {
    await new Promise(requestAnimationFrame);
    found = document.elementFromPoint(clientX, clientY);
  }
  const target = found?.closest<HTMLElement>('a, button, summary, input');
  if (target instanceof HTMLInputElement) target.focus();
  else target?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, clientX, clientY, ctrlKey, metaKey, shiftKey }));
});
