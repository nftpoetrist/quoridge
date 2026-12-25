// The moving pictures of the About section, one for each block of about.tsx. They come from the
// project's own films and are drawn live. A picture depends only on its time, so it can stop anywhere.
// They say nothing that the text beside them does not say; the sources are listed there.
import { C, blend, box, chance, circle, clamp, closing, course, ease, go, hexagon, line, mix, partly, road, square, type Pen, type Point, type Road } from './pen.ts';

export interface Scene {
  /** Seconds until it starts again. */
  length: number;
  /** The moment shown when nothing may move. */
  still: number;
  /** What is happening, for the text below the picture. */
  now: (t: number) => string;
  /** Whether nothing moves at this moment, so that the same picture need not be drawn again. */
  rests?: (t: number) => boolean;
  draw: (pen: Pen, t: number) => void;
}

/** Fades in at the start and out at the end, so that the beginning follows softly. */
const around = (t: number, length: number) => go(t, 0, 0.45, ease.soft) * (1 - go(t, length - 0.45, 0.45, ease.soft));
/** The name of the last mark that has passed. */
const last = (t: number, marks: readonly (readonly [number, string])[]) => marks.findLast(([at]) => t >= at)?.[1] ?? '';

/** A block with its pattern of points. solving: a miner still tries patterns. */
function block(pen: Pen, x: number, y: number, size: number, seed: number, { final = 0, solving = 0, t = 0, alpha = 1 } = {}) {
  pen.fill(square(x, y, size), blend(C.panel, C.violet, final * 0.95), alpha);
  pen.stroke(square(x, y, size), blend(C.edge, C.light, Math.max(final, 0.25)), { width: 1.5, alpha });
  for (let k = 0; k < 16; k++) {
    const on = chance(k + seed * 16 + (solving > 0 ? Math.floor(t * 9) * 7 : 0)) > 0.5;
    pen.fill(circle(x + ((k % 4) - 1.5) * size * 0.18, y + (Math.floor(k / 4) - 1.5) * size * 0.18, size * (on ? 0.055 : 0.032)), final > 0.5 ? '#fff' : on ? C.light : C.dim, alpha);
  }
}
/** The two parts of a QMS finality signature: ML-DSA-44 in violet, Ed25519 in blue. */
function bothParts(pen: Pen, x: number, y: number, r: number, t: number, at: number) {
  [C.light, C.blue].forEach((color, i) => {
    const s = go(t, at + i * 0.18, 0.35, ease.over), cx = x + (i - 0.5) * r * 2.7;
    if (s <= 0) return;
    pen.fill(circle(cx, y, r * s), C.bg);
    pen.stroke(circle(cx, y, r * s), color, { width: 1.5 });
    pen.tick(cx, y, r * 1.05, go(t, at + 0.1 + i * 0.18, 0.3), color);
  });
}
/** A signer. signed: how far its signature is. */
function signer(pen: Pen, x: number, y: number, r: number, color: string, signed: number) {
  pen.fill(hexagon(x, y, r), C.panel);
  pen.fill(hexagon(x, y, r * 0.9 * signed), color);
  pen.stroke(hexagon(x, y, r), blend(C.edge, color, Math.max(signed, 0.3)), { width: 1.5 });
  if (signed > 0.4) pen.tick(x, y, r * 0.72, clamp((signed - 0.4) / 0.6)); else pen.person(x, y, r * 0.86, C.dim);
}

// ---------- 1. from QMS Testnet to Sepolia ----------
// Leaving QMS: the coin is burned in a block, the block becomes final, both groups sign, the coin is released.
const CHAIN = { x: 200, y: 96, step: 82, size: 54 };
const LANE = { y: 214, rise: 57, split: 460, join: 850, end: 1066 };
const lanes = ([-1, 1] as const).map((side) => road([
  [CHAIN.x, CHAIN.y], [CHAIN.x, LANE.y], [LANE.split, LANE.y], [LANE.split + 36, LANE.y + side * LANE.rise],
  [LANE.join, LANE.y + side * LANE.rise], [LANE.join + 36, LANE.y], [LANE.end, LANE.y]], 34));
const upper = lanes[0]!, lower = lanes[1]!, MEET = upper.where(LANE.join + 12);
/** The trail of a transfer that nobody has signed yet. */
const GREY = '#8f88bd';
const SIGNERS = [580, 675, 770];
const BURNED = 1.5, BLOCKS = [2.3, 3.6], FINAL = 4.7, LEAVES = 5.6, SIGNS = [8.1, 9], JOINED = 10.4, ARRIVED = 11.5, RELEASED = 12.1;
const way: Point[] = [[LEAVES, 0], [6.9, upper.where(400)], [SIGNS[0]!, upper.where(SIGNERS[0]!)], [SIGNS[1]!, upper.where(SIGNERS[1]!)], [JOINED, upper.where(LANE.join + 38)], [ARRIVED, upper.length]];

export const path: Scene = {
  length: 15.4,
  still: 9.75,
  now: (t) => last(t, [[0, '0'], [BLOCKS[0]!, '1'], [6.6, '2'], [ARRIVED - 0.5, '3']]),
  draw(pen, t) {
    const s = course(t, way), p = upper.at(s), q = lower.at(s), one = clamp((p.x - LANE.join - 32) / 30); // one: how far the two are one again
    const look = course(t, [[1.6, 206], [3.8, 258], [LEAVES, 290], [6.9, 420], [SIGNS[0]!, 612], [SIGNS[1]!, 690], [JOINED, 870], [ARRIVED, 1050], [12.6, 1094]]);
    const down = course(t, [[1.6, 88], [3.8, 94], [LEAVES, 142], [6.9, 194], [SIGNS[0]!, LANE.y - 15]]);
    const near = mix(pen.w > 480 ? 1.4 : 1.15, 1, go(t, 3.9, 1.7));
    pen.group({ alpha: around(t, path.length), x: look, y: down, scale: near, move: [pen.w / 2 - look, pen.h / 2 - down] }, () => {
      // Not drawn before the camera comes near.
      pen.group({ alpha: go(t, 4.4, 0.9, ease.soft) }, () => pen.pave(lanes, 34));
      const color = go(t, SIGNS[0]!, 0.4);
      if (t > LEAVES && t < 13.4) lanes.forEach((lane, i) => {
        const own = i ? C.violet : C.blue, tail = 1 - go(t, ARRIVED, 1.4);
        // Where the roads meet, each trail takes its half.
        pen.trail(lane, s, Math.min(s, 150), 32, blend(GREY, own, color), tail, (at) => { const half = ease.soft(clamp((at - MEET) / 30)) / 2; return [(i ? 0.5 : -0.5) * half, 1 - half]; });
      });
      pen.group({ alpha: 1 - go(t, 7, 0.7) }, () => chain(pen, t));
      if (look > 420) sepolia(pen, t);
      if (look > 380 && look < 1000) {
        lanes.forEach((_, i) => {
          const side = i ? 1 : -1, own = i ? C.violet : C.blue, y = LANE.y + side * LANE.rise;
          SIGNERS.forEach((x, n) => {
            const at = SIGNS[n], signed = at ? go(t, at, 0.45, ease.over) : 0, my = y + side * 43;
            pen.stroke(line([x, y + side * 17], [x, my - side * 17]), at ? blend(C.edge, own, signed) : C.edge, { dash: closing(3, 4, clamp(signed)) });
            signer(pen, x, my, 18, own, signed);
            if (at) pen.pulse(x, y, t, at, 18, 46, own);
          });
        });
        const x = SIGNERS[1]!, alpha = go(t, 7, 0.6);
        pen.words('ECDSA', x, LANE.y - 9, { size: 17, color: C.blue, alpha });
        pen.words('ML-DSA-44', x, LANE.y + 23, { size: 17, color: C.light, alpha });
      }
      // The burned coin is gone. What travels is the message about it.
      if (t > LEAVES && t < ARRIVED + 0.3) {
        const message = (at: { x: number; y: number }, ring: string) => pen.traveller(at.x, at.y, 15, ring, () => {
          pen.stroke(hexagon(at.x, at.y, 7), ring, { width: 1.6 });
          pen.fill(circle(at.x, at.y, 2), ring);
        }, go(t, LEAVES, 0.3) * (1 - go(t, ARRIVED, 0.3)));
        if (p.x > LANE.split && one < 1) message(q, blend(blend(C.text, C.light, color), C.text, one));
        message(p, blend(blend(C.text, C.blue, color), C.text, one));
      }
      pen.pulse(LANE.join + 40, LANE.y, t, JOINED, 16, 70, C.light);
    });
    // The blocks leave at the top. They fade before they reach the title there.
    const { ctx } = pen, veil = ctx.createLinearGradient(0, 36, 0, 48);
    veil.addColorStop(0, '#000');
    veil.addColorStop(1, 'rgb(0 0 0 / 0)');
    ctx.save();
    ctx.globalCompositeOperation = 'destination-out';
    ctx.fillStyle = veil;
    ctx.fillRect(0, 0, pen.w, 48);
    ctx.restore();
  },
};
function chain(pen: Pen, t: number) {
  const { x: x0, y, step, size } = CHAIN, X = (n: number) => x0 + n * step, long = X(2) + 160;
  pen.stroke(line([x0 - 420, y], [long, y]), C.edge, { dash: [5, 5] });
  // Everything left of the line is final. It moves on when the block with the burn gets there.
  const edge = X(-0.5) + step * go(t, FINAL, 0.7);
  pen.fill(box(x0 - 420, y - 46, edge - x0 + 420, 92), C.violet, 0.09);
  pen.stroke(line([edge, y - 46], [edge, y + 46]), C.violet, { width: 1.6 });
  for (let n = -4; n <= 2; n++) {
    const born = n > 0 ? go(t, BLOCKS[n - 1]!, 0.5, ease.over) : 1, final = n < 0 ? 1 : n === 0 ? go(t, FINAL + 0.2, 0.4) : 0;
    if (born > 0) block(pen, X(n), y, size * mix(0.6, 1, born), n + 9, { final, t, solving: n > 0 ? 1 - (t - BLOCKS[n - 1]!) / 0.9 : 0, alpha: clamp(born) });
  }
  pen.words('Final', X(-1), y + 65, { size: 13, weight: 500, color: C.light, alpha: go(t, 0.2, 0.5) });
  for (let n = -4; n < 0; n++) bothParts(pen, X(n), y - size / 2 - 15, 8, 9, 0);
  bothParts(pen, x0, y - size / 2 - 15, 8, t, FINAL + 0.25);
  // The coin sinks into the block and is burned there.
  const fall = go(t, 0.55, BURNED - 0.55), gone = go(t, BURNED - 0.12, 0.4);
  if (gone < 1) pen.coin(x0, mix(y - 74, y, fall), 17 * (1 - 0.85 * gone) * go(t, 0.15, 0.4, ease.over), 'qms', 1 - gone);
  pen.pulse(x0, y, t, BURNED, 20, 74, C.light, 1.1);
  for (let k = 0; k < 14; k++) { // sparks
    const u = clamp((t - BURNED) / 0.9), a = chance(k) * 6.283, d = mix(16, 34 + 26 * chance(k + 40), ease.end(u));
    if (u > 0 && u < 1) pen.fill(circle(x0 + d * Math.cos(a), y + d * Math.sin(a), 1.7 * (1 - u)), C.light, 1 - u);
  }
}
function sepolia(pen: Pen, t: number) {
  const x = LANE.end + 76, y = LANE.y, open = go(t, ARRIVED + 0.1, 0.45, ease.over), out = go(t, RELEASED, 0.8, ease.over);
  pen.fill(circle(x, y, 76), blend(C.bg, C.blue, 0.13));
  pen.stroke(circle(x, y, 76), C.blue);
  pen.stroke(circle(x, y, 86), C.edge, { width: 1.1, dash: [5, 6], shift: -t * 8 });
  pen.coin(x, y, mix(25, 34, out), 'sepolia', mix(0.45, 1, open));
  pen.group({ alpha: 1 - go(t, RELEASED + 0.1, 0.4), x: x + 21, y: y + 21 }, () => pen.lock(x + 21, y + 20, 25, open, C.text, C.bg));
  pen.words('Sepolia', x, y + 58, { size: 13, weight: 500, color: C.muted });
  pen.pulse(x, y, t, RELEASED, 36, 118, C.blue, 1.2);
}

// ---------- 2. the four checks ----------
// One transfer in order, then three that are refused, each by another check. attester/test/e2e.ts makes
// all three. The gates stand in the order of the text; which contract is asked first does not matter.
const GATES = [C.blue, C.violet, C.light, C.light];
const RUNS = [
  { name: 'A valid transfer', end: 'Delivered', stop: 4, at: 0, long: 5.7 },
  { name: 'All classical keys stolen', end: 'Stopped by ML-DSA-44', stop: 1, at: 5.7, long: 4.3 },
  { name: 'Above the daily limit', end: 'Stopped by the daily limit', stop: 2, at: 10, long: 4.9 },
  { name: 'Deliveries paused', end: 'Halted by the emergency stop', stop: 3, at: 14.9, long: 5.5 },
];
const FIRST = 1.05, EACH = 0.62;
const straights = new Map<number, Road>();
const straight = (w: number, y: number) => { let r = straights.get(w); if (!r) straights.set(w, r = road([[-60, y], [w + 60, y]], 0)); return r; };
const running = (t: number) => RUNS.findLast(({ at }) => t >= at) ?? RUNS[0]!;

export const checks: Scene = {
  length: 20.4,
  still: 8.8,
  now(t) {
    const { stop, at } = running(t), passed = Math.floor((t - at - FIRST) / EACH) + 1;
    return passed <= 0 ? '' : passed > stop ? (stop === 4 ? 'pass4' : `pass${stop} stop${stop}`) : `pass${passed}`;
  },
  rests: (t) => { const { at, stop, long } = running(t), u = t - at; return u > FIRST + stop * EACH + (stop === 4 ? 1.3 : 0.95) && u < long - 0.4; },
  draw(pen, t) {
    const run = running(t), u = t - run.at, valid = run.stop === 4, y = 178, r = pen.w > 480 ? 22 : 19;
    const X = (i: number) => pen.w * (0.15 + 0.215 * i), hit = FIRST + run.stop * EACH, tall = 74, reach = 19;
    const way = straight(pen.w, y), show = go(u, 0, 0.3, ease.soft) * (1 - go(u, run.long - 0.35, 0.35, ease.soft));
    pen.pave([way], 40);
    const keys: Point[] = [[0.1, -30]];
    for (let i = 0; i < run.stop; i++) keys.push([FIRST + i * EACH, X(i)]);
    keys.push(valid ? [hit + 0.15, pen.w * 0.93] : [hit - 0.08, X(run.stop) - 31]);
    const back = u > hit ? 13 * ease.end(clamp((u - hit) / 0.5)) : 0, x = course(u, keys) - (valid ? 0 : back);
    // The first gate gives a valid transfer its blue trail, the second one adds the violet half.
    const half = valid ? go(u, FIRST + EACH, 0.35) / 2 : 0, tail = show * (valid ? 1 : 1 - 0.5 * go(u, hit, 0.8));
    pen.trail(way, x + 60, 170, 38, valid ? blend(GREY, C.blue, go(u, FIRST, 0.3)) : C.risk, tail, () => [-half / 2, 1 - half]);
    if (half > 0) pen.trail(way, x + 60, 170, 38, C.violet, tail, () => [(1 - half) / 2, half]);
    GATES.forEach((color, i) => {
      const when = FIRST + i * EACH, gate = X(i), stops = i === run.stop, reached = i <= run.stop;
      const lit = reached ? go(u, when - 0.2, 0.25) * show : 0, open = i < run.stop ? go(u, when - 0.3, 0.24, ease.end) * (1 - go(u, when + 0.28, 0.35)) : 0;
      const own = blend(blend(C.edge, color, 0.35 + 0.65 * lit), C.risk, stops ? lit : 0), near = clamp(1 - Math.abs(u - when) / 0.4) * lit;
      for (const side of [-1, 1]) pen.fill(box(gate + side * 14 - 2.5, y - tall / 2, 5, tall, 2.5), own);
      for (let k = -1; k <= 1; k++) for (const side of [-1, 1]) {
        const long = reach * (1 - open);
        if (long > 0.2) pen.fill(box(gate + k * 6.6 - 1, side < 0 ? y - reach : y + reach - long, 2, long, 1), own);
      }
      pen.stroke(line([gate, y - tall / 2 - 2], [gate, 92 + r]), own, { width: 1.2, dash: [3, 4] });
      pen.fill(hexagon(gate, 90, r + 3 * near), C.panel);
      pen.stroke(hexagon(gate, 90, r + 3 * near), own, { width: 1.6 });
      checkSign(pen, i, gate, 90, r, stops && lit > 0.5 ? C.risk : blend(C.muted, color === C.violet ? C.light : color, 0.35 + 0.65 * lit));
      const mark = go(u, when + 0.05, 0.35, ease.over) * show;
      if (reached && mark > 0) {
        const bx = stops ? gate : gate + r * 0.82, by = stops ? y : 90 - r * 0.72, br = stops ? 15 : 8.5;
        pen.fill(circle(bx, by, br * mark), stops ? C.risk : C.violet);
        if (stops) pen.cross(bx, by, 16, go(u, when + 0.12, 0.35), '#2a0f0b'); else pen.tick(bx, by, 8.5, go(u, when + 0.12, 0.3));
      }
      if (reached) pen.pulse(gate, y, u, when, 20, 58, stops ? C.risk : color);
    });
    const minted = valid ? go(u, hit, 0.4) : 0;
    pen.traveller(x, y, 16, valid ? C.text : C.risk, () => {
      if (!valid) return pen.coin(x, y, 10, 'false');
      pen.coin(x, y, 10, 'sepolia', 1 - minted);
      pen.coin(x, y, 10 + 1.5 * minted, 'qms', minted);
    }, show);
    if (valid) pen.pulse(x, y, u, hit + 0.15, 18, 60, C.light, 1.1);
    // What it is, then how it ends.
    const before = 1 - go(u, hit, 0.2), over = go(u, hit + 0.2, 0.3), size = pen.w > 480 ? 17 : 16;
    pen.words(run.name, pen.w / 2, 259, { size, alpha: show * before, color: valid ? C.text : '#ffa58c' });
    pen.words(run.end, pen.w / 2, 259, { size, alpha: show * over, color: valid ? C.text : '#ffa58c' });
  },
};
/** The same signs as in the list below the picture. */
function checkSign(pen: Pen, i: number, x: number, y: number, r: number, color: string) {
  if (i < 2) for (let k = 0; k < 3; k++) {
    const dot = circle(x + (k - 1) * r * 0.5, y, r * 0.17);
    pen.stroke(dot, color, { width: 1.3 });
    if (k < 2) pen.fill(dot, color);
  } else if (i === 2) {
    const p = new Path2D();
    p.arc(x, y + r * 0.12, r * 0.44, Math.PI * 0.85, Math.PI * 2.15);
    pen.stroke(p, color, { width: 1.7 });
    pen.stroke(line([x, y + r * 0.12], [x + r * 0.2, y - r * 0.14]), color, { width: 1.7 });
  } else for (const side of [-1, 1]) pen.stroke(line([x + side * r * 0.16, y - r * 0.26], [x + side * r * 0.16, y + r * 0.26]), color, { width: 2.4 });
}

// ---------- 3. what the post-quantum half costs ----------
// 55 by 44 points: one for each of the 2,420 bytes of an ML-DSA-44 signature. They stand in a lattice
// first, then line up as those bytes, then stand for the 36M gas of one block.
const COLS = 55, ROWS = 44, CELL = 4.3;
const BYTES = 4.6, GAS = 9.8, AGAIN = 14.6;
/** The points that stand for a delivery of 2,845,863 gas. */
const USED = Math.round((COLS * ROWS * 2_845_863) / 36_000_000);
const SHADES = Array.from({ length: 17 }, (_, i) => blend('#4f449a', '#b9a9ff', i / 16));

export const cost: Scene = {
  length: 16.4,
  still: 13,
  now: (t) => (t > GAS + 0.5 && t < AGAIN ? 'gas' : ''),
  rests: (t) => t > GAS + 1.65 && t < AGAIN - 0.35,
  draw(pen, t) {
    const { ctx, w, h } = pen, flat = go(t, BYTES, 1.4, clamp) - go(t, AGAIN, 1.5, clamp), wave = (t + cost.length - AGAIN) % cost.length;
    const left = w - COLS * CELL - (w > 480 ? 24 : 21), top = 49, step = 26, turn = -0.5 + wave * 0.05, cos = Math.cos(turn), sin = Math.sin(turn), tilt = 0.96, tc = Math.cos(tilt), ts = Math.sin(tilt);
    const gas = go(t, GAS, 1.6, clamp) * (1 - go(t, AGAIN - 0.3, 0.5, clamp)), shade: Path2D[] = [], lit = new Path2D();
    for (let j = 0; j < ROWS; j++) for (let i = 0; i < COLS; i++) {
      const v = ease.both(clamp(flat * 1.5 - 0.5 * chance(j * COLS + i)));
      const gx = (i - (COLS - 1) / 2 + (j - (ROWS - 1) / 2) / 2) * step, gy = (j - (ROWS - 1) / 2) * step * 0.866, z = 9 * Math.sin(i * 0.33 + wave * 1.3) * Math.cos(j * 0.29 - wave);
      const back = gx * sin + gy * cos, far = 520 - back * ts - z * tc;
      if (far < 60 && v === 0) continue;
      const k = 330 / Math.max(60, far), size = mix(Math.min(5, 0.7 + 2.1 * k), CELL * 0.72, v);
      const x = mix(w / 2 + (gx * cos - gy * sin) * k, left + (i + 0.14) * CELL, v), y = mix(h * 0.54 + (back * tc - z * ts) * k, top + (j + 0.14) * CELL, v);
      if (x < -4 || x > w + 4 || y < -4 || y > h + 4) continue;
      if (i * ROWS + (ROWS - 1 - j) < USED * clamp(gas * 1.6 - 0.6)) lit.rect(x, y, size, size); // the block fills from the left
      else {
        const glow = 0.5 + 0.5 * Math.sin(i * 0.5 - j * 0.35 - wave * 2.6), depth = clamp((k - 0.15) / 0.6), tone = gas >= 0.5 ? 0 : Math.round(16 * mix(depth * (0.3 + 0.7 * glow), 0.45 + 0.4 * glow, v));
        (shade[tone] ??= new Path2D()).rect(x, y, size, size);
      }
    }
    shade.forEach((p, i) => pen.fill(p, blend(SHADES[i]!, C.faint, clamp(gas * 2))));
    pen.fill(lit, C.light);
    // The words.
    const start = w > 480 ? 24 : 21, bytes = go(t, BYTES + 0.9, 0.5) * (1 - go(t, GAS - 0.1, 0.4)), price = go(t, GAS + 0.5, 0.5) * (1 - go(t, AGAIN - 0.1, 0.4)), big = w > 480 ? 24 : 21, small = w > 480 ? 14 : 13;
    const below = top + ROWS * CELL + 25; // every label stands on this line
    const pair = (x: number, y: number, a: string, b: string, alpha: number, color = C.text) => { pen.words(a, x, y, { size: big, align: 'left', alpha, color }); pen.words(b, x, y + 20, { size: small, weight: 500, align: 'left', color: C.muted, alpha }); };
    if (bytes > 0) {
      for (let k = 0; k < 65; k++) pen.fill(box(start + (k % 13) * CELL, top + (ROWS - 5 + Math.floor(k / 13)) * CELL, CELL * 0.72, CELL * 0.72), C.blue, bytes);
      pair(start, below, '65 bytes', 'ECDSA', bytes);
      pair(left, below, '2,420 bytes', 'One ML-DSA-44 signature', bytes);
    }
    pair(start, below, '8%', 'One delivery', price, C.light);
    pair(left, below, '36M gas', 'One QMS Testnet block', price);
    const intro = go(t, 0.5, 0.6) * (1 - go(t, BYTES - 0.2, 0.4));
    if (intro > 0) {
      const shadow = ctx.createLinearGradient(0, h - 120, 0, h);
      shadow.addColorStop(0, 'rgb(15 11 34 / 0)');
      shadow.addColorStop(1, 'rgb(15 11 34 / 0.95)');
      ctx.save();
      ctx.globalAlpha = intro;
      ctx.fillStyle = shadow;
      ctx.fillRect(0, h - 120, w, 120);
      ctx.restore();
      pair(start, h - 44, 'ML-DSA-44', 'Built on lattices, NIST standard FIPS 204', intro);
    }
  },
};

// ---------- 4. the open points ----------
// For each point the state today, then what it takes. The picture always says which of the two it shows.
const POINT = 5.5, TURN = 2.2;
/** When nothing moves in each of the four, in seconds from its start. In the second one the lights always blink. */
const QUIET: Point[][] = [[[1.1, TURN], [TURN + 2, POINT - 0.5]], [], [[TURN + 2, POINT - 0.5]], [[1.1, TURN], [TURN + 1.3, POINT - 0.5]]];
export const limits: Scene = {
  length: POINT * 4,
  still: 1.4,
  now: (t) => { const i = Math.min(3, Math.floor(t / POINT)); return `row${i} ${t - i * POINT < TURN + 0.3 ? 'today' : 'next'}`; },
  rests(t) { const i = Math.min(3, Math.floor(t / POINT)), u = t - i * POINT; return QUIET[i]!.some(([from, to]) => u > from && u < to); },
  draw(pen, t) {
    const i = Math.min(3, Math.floor(t / POINT)), u = t - i * POINT, next = go(u, TURN, 0.9), cx = pen.w / 2, cy = 142;
    pen.group({ alpha: around(u, POINT) }, () => POINTS[i]!(pen, u, next, cx, cy, pen.w > 480 ? 1 : 0.78));
    const today = 1 - go(u, TURN, 0.25), name = go(u, TURN + 0.25, 0.3);
    pen.words('Today', cx, 276, { size: 15, color: C.muted, alpha: around(u, POINT) * today });
    pen.words('What it takes', cx, 276, { size: 15, color: C.light, alpha: around(u, POINT) * name });
  },
};
const POINTS: ((pen: Pen, u: number, next: number, cx: number, cy: number, k: number) => void)[] = [
  // Twelve signers on the strings of one operator; then each one stands alone.
  (pen, u, next, cx, cy, k) => {
    for (let n = 0; n < 12; n++) {
      const a = (n / 12) * 2 * Math.PI + 0.26, x = cx + (192 + 10 * next) * k * Math.cos(a), y = cy + (86 + 5 * next) * Math.sin(a), color = n % 2 ? C.violet : C.blue, come = go(u, 0.1 + n * 0.04, 0.4);
      pen.stroke(partly([[cx, cy], [x, y]], come * (1 - next)), C.dim, { width: 1.3, alpha: 1 - next });
      pen.fill(hexagon(x, y, 17 * come), C.panel);
      pen.stroke(hexagon(x, y, 17 * come), blend(blend(C.edge, color, 0.55), color, next), { width: 1.6 });
      pen.person(x, y, 15, blend(C.dim, C.text, next), next);
      pen.fill(circle(x, y, 4 * come), color, 1 - next);
      pen.pulse(x, y, u, TURN + 0.5 + n * 0.03, 17, 32, color);
    }
    pen.group({ alpha: 1 - next }, () => { pen.fill(circle(cx, cy, 29), C.panel); pen.stroke(circle(cx, cy, 29), C.text, { width: 1.6 }); pen.person(cx, cy, 28, C.text); });
  },
  // One public door to the chain; then a node of our own, and the proof of finality is checked.
  (pen, u, next, cx, cy, k) => {
    const from = cx - 156 * k, to = cx + 178 * k, size = 46 * Math.min(1, k + 0.08), node = Math.min(1, k + 0.1);
    pen.stroke(line([from + 34, cy], [to - 30, cy]), blend(C.dim, C.light, next), { width: 1.6, dash: closing(5, 6, next), shift: -u * 14 });
    for (let n = 1; n >= 0; n--) block(pen, from - n * 58 * k, cy, size, n + 3, { final: 1, alpha: 1 - n * 0.55 });
    pen.group({ alpha: 1 - next }, () => {
      pen.fill(box(cx - 37, cy - 19, 74, 38, 19), C.panel);
      pen.stroke(box(cx - 37, cy - 19, 74, 38, 19), C.muted, { width: 1.5 });
      pen.words('RPC', cx, cy + 5, { size: 14, color: C.text });
    });
    pen.group({ alpha: next, x: cx, y: cy, scale: mix(0.7, 1, next) * node }, () => {
      pen.fill(box(cx - 36, cy - 40, 72, 80, 14), C.panel);
      pen.stroke(box(cx - 36, cy - 40, 72, 80, 14), C.light, { width: 1.6 });
      for (let n = 0; n < 3; n++) { pen.stroke(box(cx - 25, cy - 29 + n * 21, 50, 15, 5), C.edge); pen.fill(circle(cx - 17, cy - 21.5 + n * 21, 2.2), Math.floor(u * 4) % 3 === n ? C.text : C.light); pen.stroke(line([cx - 5, cy - 21.5 + n * 21], [cx + 17, cy - 21.5 + n * 21]), C.dim); }
    });
    pen.fill(hexagon(to, cy, 30), C.panel);
    pen.stroke(hexagon(to, cy, 30), blend(C.muted, C.light, next), { width: 1.6 });
    pen.fill(circle(to - 6, cy, 5.5), C.blue, 0.95);
    pen.fill(circle(to + 6, cy, 5.5), C.violet, 0.95);
    pen.words('QMS', from, cy + 50, { size: 13, weight: 500, color: C.muted });
    pen.words('Quoridge', to, cy + 50, { size: 13, weight: 500, color: C.muted });
    pen.words('Dedicated node', cx, cy + 62, { size: 13, weight: 500, color: C.muted, alpha: next });
    bothParts(pen, to, cy - 48, 9, u, TURN + 1.1);
  },
  // The verifier, drawn as an outline; then somebody else goes over all of it.
  (pen, u, _, cx, cy) => {
    const r = 84, sweep = mix(-r - 6, r + 6, go(u, TURN, 1.4, ease.soft)), looked = u > TURN;
    pen.fill(hexagon(cx, cy, r), C.panel);
    pen.stroke(hexagon(cx, cy, r), blend(C.dim, C.light, go(u, TURN + 1.2, 0.4)), { width: 1.8, dash: closing(6, 7, go(u, TURN + 1, 0.6)), shift: -Math.min(u, TURN + 1.6) * 6 });
    for (let j = -4; j <= 4; j++) for (let i = -5; i <= 5; i++) {
      const x = (i + (j & 1) / 2) * 15, y = j * 15 * 0.866;
      if (Math.hypot(x, y) > r * 0.76) continue;
      const seen = looked ? clamp((sweep - x) / 12) : 0;
      pen.fill(circle(cx + x, cy + y, mix(1.7, 2.7, seen)), blend(C.dim, C.light, seen), go(u, 0.1 + chance(i * 9 + j) * 0.5, 0.4));
    }
    if (looked && u < TURN + 1.45) {
      const high = Math.min(r * 0.92, (r * 0.87 - Math.abs(sweep)) * 1.73 + r * 0.5);
      if (high > 0) pen.stroke(line([cx + sweep, cy - high], [cx + sweep, cy + high]), C.text, { width: 1.6 });
    }
    const mark = go(u, TURN + 1.35, 0.4, ease.over);
    pen.fill(circle(cx + r * 0.72, cy + r * 0.64, 19 * mark), C.violet);
    pen.tick(cx + r * 0.72, cy + r * 0.64, 19, go(u, TURN + 1.5, 0.35));
  },
  // A wallet and the owner key, each with one ring; then a second kind of ring goes through the first.
  (pen, u, next, cx, cy, k) => {
    [-1, 1].forEach((side) => {
      const x = cx + side * 112 * Math.max(k, 0.9), r = 52 * Math.min(1, k + 0.08), second = go(u, TURN + (side + 1) * 0.12, 0.9), apart = 15 * k * second;
      const ring = (dx: number, color: string, from: number, to: number, width = 5) => { const p = new Path2D(); p.arc(x + dx, cy - 6, r, from, to); pen.stroke(p, color, { width }); };
      const turn = -Math.PI / 2;
      ring(-apart, C.blue, turn, turn + 2 * Math.PI * go(u, 0.1, 0.8));
      if (second > 0) {
        ring(apart, C.violet, turn, turn + 2 * Math.PI * second);
        // The blue ring passes over the violet one at the top and under it at the bottom.
        if (second === 1) { ring(-apart, C.bg, -1.42, -1.14, 8); ring(-apart, C.blue, -1.5, -1.06); }
      }
      if (side < 0) { // wallet
        pen.stroke(box(x - 17, cy - 19, 34, 26, 6), C.text, { width: 2 });
        pen.stroke(box(x + 5, cy - 11, 12, 10, 4), C.text, { width: 2 });
      } else { // key
        pen.stroke(circle(x - 9, cy - 6, 7.5), C.text, { width: 2 });
        pen.stroke(line([x - 1.5, cy - 6], [x + 18, cy - 6], [x + 18, cy]), C.text, { width: 2 });
        pen.stroke(line([x + 11, cy - 6], [x + 11, cy - 1]), C.text, { width: 2 });
      }
      pen.words(side < 0 ? 'Wallets' : 'Owner key', x, cy + 78, { size: 13, weight: 500, color: C.muted });
    });
    pen.words('ECDSA', cx, cy - 2, { size: 14, color: C.blue, alpha: 1 - go(u, TURN, 0.3) });
    ['Post-', 'quantum'].forEach((word, n) => pen.words(word, cx, cy - 10 + n * 17, { size: 14, color: C.light, alpha: go(u, TURN + 0.5, 0.4) }));
  },
];
