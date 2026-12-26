// What the tests of both forms measure on the page.
import type { Locator, Page } from 'playwright-core';

/** Where the words and icons of each token are, by its symbol. While they move, `at` stops them at this time. */
export const places = (page: Page, at?: number) => page.evaluate((at) => {
  for (const animation of document.getAnimations()) if (['turn', 'glide'].includes(animation.id) && at !== undefined) { animation.pause(); animation.currentTime = at; }
  return Object.fromEntries([...document.querySelectorAll('.end')].flatMap((end) => {
    const token = end.querySelector('.pick strong')!.textContent!.trim();
    return ['.icon', '.pick strong', '.pick .line', '.balance > span', '.balance > b'].map((part) => {
      const element = end.querySelector(part)!, range = document.createRange();
      range.selectNodeContents(element);
      const { left, top } = (part === '.icon' ? element : range).getBoundingClientRect();
      return [`${token} ${part}`, [Math.round(left), Math.round(top)]];
    });
  })) as Record<string, [number, number]>;
}, at);
export const moving = (page: Page) => page.evaluate(() => document.getAnimations().filter((animation) => animation.id === 'turn').length);
/** Waits until nothing moves any more, apart from what never ends. */
export const stillness = (page: Page) => page.waitForFunction(() => !document.getAnimations().some((move) => move.playState === 'running' && Number.isFinite(Number(move.effect?.getComputedTiming().endTime))));
/**
 * Makes every click wait until the page stands still, as a person does. To reach something that moves, the test tool
 * scrolls the page around, and what a test looks at next may then be out of sight.
 */
export function patient(page: Page) {
  const locator = Object.getPrototypeOf(page.locator('html')) as Locator & { patient?: true };
  if (locator.patient) return;
  const click = locator.click;
  locator.patient = true;
  locator.click = async function (this: Locator, options) { await this.waitFor(); await stillness(this.page()); return click.call(this, options); };
}

/** Turns the pair around and says what jumped, left its line or stayed behind. The movement is over afterwards. */
export async function watchTurn(page: Page, turn: () => Promise<unknown>) {
  const problems: string[] = [];
  await stillness(page);
  const start = await places(page);
  await turn();
  const first = await places(page, 0), half = await places(page, 200), end = await places(page, 640);
  for (const [name, [left, top]] of Object.entries(start)) {
    if (!first[name]) { problems.push(`${name} is gone`); continue; }
    if (Math.abs(first[name][0] - left) > 1 || Math.abs(first[name][1] - top) > 1) problems.push(`${name} jumps from ${left},${top} to ${first[name]}`);
    if ([half, end].some((places) => Math.abs(places[name]![1] - top) > 1)) problems.push(`${name} does not move in a line`);
    if (Math.abs(end[name]![0] - left) <= 100 || (half[name]![0] - left) * (end[name]![0] - left) <= 0) problems.push(`${name} does not move over`);
  }
  await page.evaluate(() => document.getAnimations().forEach((animation) => { if (['turn', 'glide'].includes(animation.id)) animation.finish(); }));
  return problems;
}

/** What does not fit in the two ends of the card at this width: words that leave their end, or lie over each other or under the button. */
export async function crowded(page: Page, width: number) {
  await page.setViewportSize({ width, height: 844 });
  return page.evaluate(() => {
    const problems: string[] = [];
    const box = (element: Element) => { const range = document.createRange(); range.selectNodeContents(element); return range.getBoundingClientRect(); };
    for (const end of document.querySelectorAll('.end')) {
      const outer = end.getBoundingClientRect(), button = document.querySelector('.reverse')!.getBoundingClientRect();
      const inside = [...end.querySelectorAll('.role, .pick strong, .pick .line, .balance > *')].map((element) => ({ name: element.textContent, box: box(element) }));
      inside.forEach(({ name, box }, i) => {
        if (box.left < outer.left + 8 || box.right > outer.right - 8 || box.bottom > outer.bottom) problems.push(`${name} leaves its end at ${innerWidth}`);
        const others = [...inside.slice(i + 1), { name: 'the button', box: button }];
        for (const other of others) if (Math.min(box.right, other.box.right) - Math.max(box.left, other.box.left) > 1 && Math.min(box.bottom, other.box.bottom) - Math.max(box.top, other.box.top) > 3) problems.push(`${name} is under ${other.name} at ${innerWidth}`);
      });
    }
    // The icons pass behind the button, so the three are on one line, and a symbol stays on one line with its arrow.
    const middles = [...document.querySelectorAll('.pick .icon, .reverse')].map((element) => { const { top, height } = element.getBoundingClientRect(); return top + height / 2; });
    if (Math.max(...middles) - Math.min(...middles) > 2) problems.push(`the icons and the button are not on one line at ${innerWidth}: ${middles}`);
    for (const strong of document.querySelectorAll('.pick strong')) if (strong.getBoundingClientRect().height > 32) problems.push(`${strong.textContent} takes two lines at ${innerWidth}`);
    if (document.documentElement.scrollWidth > innerWidth) problems.push(`the page is too wide at ${innerWidth}`);
    return problems;
  });
}

/** The color of each half of the page, in the lines of the background, and of the ends of the card. */
export async function colors(page: Page) {
  const { halves, ends } = await page.evaluate(() => {
    const canvas = document.getElementById('grid') as HTMLCanvasElement, middle = Math.floor(canvas.width / 2);
    /** How much green there is for each red: about 0.9 in the violet lines, about 1.5 in the blue ones. */
    const tone = (x: number) => { let red = 0, green = 0; const { data } = canvas.getContext('2d')!.getImageData(x, 0, 200, canvas.height); for (let i = 0; i < data.length; i += 4) { red += data[i]! * data[i + 3]!; green += data[i + 1]! * data[i + 3]!; } return Math.round((green / red) * 100) / 100; };
    return { halves: [tone(middle - 420), tone(middle + 220)], ends: [...document.querySelectorAll('.end')].map((end) => getComputedStyle(end).backgroundColor) };
  });
  return { left: halves[0]!, right: halves[1]!, ends };
}
type Colors = Awaited<ReturnType<typeof colors>>;
/** Not to the last digit: once pixels have been read, Chrome draws the canvas in another way, with slightly different edges. On the screen it is the same. */
export const alike = (a: Colors, b: Colors) => Math.abs(a.left - b.left) < 0.04 && Math.abs(a.right - b.right) < 0.04 && String(a.ends) === String(b.ends);

/** Whether it goes away. A list takes a moment to go back into its button. */
export const gone = (what: Locator) => what.waitFor({ state: 'hidden', timeout: 1000 }).then(() => true, () => false);

type Look = Record<string, [selector: string, read: 'top' | 'left' | 'height' | 'opacity']>;
/**
 * Does something on the page, stops everything that begins to move, and leads it to its end (or `until`, in ms) in small
 * steps, so that the result does not depend on how busy the computer is. For everything in `what` it returns where it was
 * before, how far it went, and the largest step on the way, the one from before to the first picture included.
 */
export async function steps(page: Page, act: () => void, what: Look, until?: number) {
  const seen = await page.evaluate(async ([act, what, until]) => {
    const values: Record<string, number[]> = Object.fromEntries(Object.keys(what).map((name) => [name, []]));
    const look = () => {
      for (const [name, [selector, read]] of Object.entries(what)) {
        const element = document.querySelector(selector);
        if (!element) continue;
        // Something that is not shown has no box, and is as good as see-through.
        const box = element.getBoundingClientRect();
        values[name]!.push(read === 'opacity' ? (box.width ? Number(getComputedStyle(element).opacity) : 0) : box[read]);
      }
    };
    const moves = () => document.getAnimations().filter((move) => move.playState !== 'finished' && Number.isFinite(Number(move.effect!.getComputedTiming().endTime)));
    look();
    (0, eval)(`(${act})()`);
    // Two pictures: the page corrects itself right before one is drawn.
    for (let i = 0; i < 2; i++) await new Promise((done) => requestAnimationFrame(() => setTimeout(done)));
    const all = moves();
    for (const move of all) move.pause();
    for (let t = 0; t <= (until ?? 700); t += 20) { for (const move of all) move.currentTime = t; look(); }
    if (until === undefined) for (const move of all) move.finish();
    return values;
  }, [String(act), what, until] as const);
  return Object.fromEntries(Object.entries(seen).map(([name, values]) => {
    const steps = values.slice(1).map((value, i) => Math.abs(value - values[i]!));
    return [name, { before: values[0]!, way: Math.abs(values.at(-1)! - values[0]!), step: Math.max(...steps), last: values.at(-1)! }];
  }));
}
/** What did not go at least this far, or went there with a jump. */
export const jumps = (seen: Awaited<ReturnType<typeof steps>>, least: Record<string, number>) =>
  Object.entries(least).flatMap(([name, way]) => (seen[name]!.way >= way && seen[name]!.step <= seen[name]!.way * 0.25 ? [] : [`${name}: ${JSON.stringify(seen[name])}`]));
