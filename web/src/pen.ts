// Drawing tools for the pictures in the About section: colors, easing, roads, coins and signs.
// Nothing here knows what the pictures are about. The scenes are in scenes.ts.
const TAU = Math.PI * 2;
export const C = {
  bg: '#0c091a', panel: '#17112f', road: '#1c1639', edge: '#443a78', faint: '#2a2350', dim: '#6a6496',
  text: '#f4f3fb', muted: '#a5a2c2', blue: '#46a6ff', violet: '#7a5cff', light: '#a794ff', risk: '#ff7a59',
};
export type Point = readonly [number, number];

export const clamp = (v: number) => Math.min(1, Math.max(0, v));
export const mix = (a: number, b: number, u: number) => a + (b - a) * u;
export const ease = { // the names say where the movement is slow
  both: (u: number) => (u < 0.5 ? 4 * u ** 3 : 1 - (-2 * u + 2) ** 3 / 2),
  soft: (u: number) => u * u * (3 - 2 * u),
  end: (u: number) => 1 - (1 - u) ** 4,
  over: (u: number) => 1 + 2.4 * (u - 1) ** 3 + 1.4 * (u - 1) ** 2,
};
/** From 0 to 1, starting at `at` and taking `long` seconds. */
export const go = (t: number, at: number, long = 0.6, shape = ease.both) => shape(clamp((t - at) / long));
/** The same "random" number for the same input, so that a picture never depends on the ones before. */
export const chance = (n: number) => { const x = Math.sin(n * 127.1 + 311.7) * 43758.5453; return x - Math.floor(x); };

const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const blends = new Map<string, string>();
/** A color between two others, in 64 steps, so that each one is worked out only once. */
export function blend(a: string, b: string, u: number) {
  const step = Math.round(clamp(u) * 64), key = `${a}${b}${step}`;
  let color = blends.get(key);
  if (!color) {
    const x = rgb(a), y = rgb(b);
    color = `#${x.map((v, i) => Math.round(mix(v, y[i]!, step / 64)).toString(16).padStart(2, '0')).join('')}`;
    blends.set(key, color);
  }
  return color;
}

/** A smooth course through [time, value] pairs that never turns back. */
export function course(t: number, keys: readonly Point[]) {
  const n = keys.length, first = keys[0]!, last = keys[n - 1]!;
  if (t <= first[0]) return first[1];
  if (t >= last[0]) return last[1];
  const slope = (i: number) => (keys[i + 1]![1] - keys[i]![1]) / (keys[i + 1]![0] - keys[i]![0]);
  const bend = (i: number) => {
    if (i === 0) return slope(0);
    if (i === n - 1) return slope(n - 2);
    const a = slope(i - 1), b = slope(i);
    return a * b <= 0 ? 0 : (2 * a * b) / (a + b);
  };
  let i = 0;
  while (t >= keys[i + 1]![0]) i++;
  const [t0, v0] = keys[i]!, [t1, v1] = keys[i + 1]!, h = t1 - t0, u = (t - t0) / h, s = ease.soft(u);
  return mix(v0, v1, s) + h * (bend(i) * u * (1 - u) ** 2 - bend(i + 1) * u * u * (1 - u));
}

// ---------- shapes ----------
export const circle = (x: number, y: number, r: number) => { const p = new Path2D(); p.arc(x, y, Math.max(0, r), 0, TAU); return p; };
export const box = (x: number, y: number, w: number, h: number, r = 0) => { const p = new Path2D(); p.roundRect(x, y, Math.max(0, w), Math.max(0, h), r); return p; };
/** A square around its middle. */
export const square = (x: number, y: number, size: number, r = size * 0.2) => box(x - size / 2, y - size / 2, size, size, r);
export const line = (...points: Point[]) => { const p = new Path2D(); points.forEach(([x, y], i) => (i ? p.lineTo(x, y) : p.moveTo(x, y))); return p; };
/** A hexagon with soft corners, the cell of the lattice. */
export function hexagon(x: number, y: number, r: number) {
  const p = new Path2D(), soft = 0.24, corner = (i: number): Point => { const a = Math.PI / 6 + (i * TAU) / 6; return [x + r * Math.cos(a), y + r * Math.sin(a)]; };
  for (let i = 0; i < 6; i++) {
    const c = corner(i), before = corner(i - 1), after = corner(i + 1);
    const a: Point = [mix(c[0], before[0], soft), mix(c[1], before[1], soft)];
    if (i) p.lineTo(...a); else p.moveTo(...a);
    p.quadraticCurveTo(...c, mix(c[0], after[0], soft), mix(c[1], after[1], soft));
  }
  p.closePath();
  return p;
}
/** Part of a line through points, from its beginning to the share u. */
export function partly(points: readonly Point[], u: number) {
  const part = [points[0]!], long = points.slice(1).map((b, i) => Math.hypot(b[0] - points[i]![0], b[1] - points[i]![1]));
  let left = long.reduce((a, b) => a + b, 0) * clamp(u);
  for (let i = 0; i < long.length && left > 0; i++) {
    const v = Math.min(1, left / long[i]!), a = points[i]!, b = points[i + 1]!;
    part.push([mix(a[0], b[0], v), mix(a[1], b[1], v)]);
    left -= long[i]!;
  }
  return line(...part);
}

/** A road through points with round bends. It is measured once and then asked for places and parts. */
export function road(points: readonly Point[], radius: number) {
  const toward = (a: Point, b: Point) => Math.atan2(b[1] - a[1], b[0] - a[0]);
  const list: Point[] = [points[0]!], angles = [toward(points[0]!, points[1]!)];
  for (let i = 1; i < points.length - 1; i++) {
    const p = points[i - 1]!, c = points[i]!, n = points[i + 1]!;
    const before = Math.hypot(c[0] - p[0], c[1] - p[1]), after = Math.hypot(n[0] - c[0], n[1] - c[1]), cut = Math.min(radius, before / 2, after / 2);
    const a: Point = [mix(c[0], p[0], cut / before), mix(c[1], p[1], cut / before)], b: Point = [mix(c[0], n[0], cut / after), mix(c[1], n[1], cut / after)];
    for (let k = 0; k <= 16; k++) { const u = k / 16, v = 1 - u; list.push([v * v * a[0] + 2 * u * v * c[0] + u * u * b[0], v * v * a[1] + 2 * u * v * c[1] + u * u * b[1]]); angles.push(toward([mix(a[0], c[0], u), mix(a[1], c[1], u)], [mix(c[0], b[0], u), mix(c[1], b[1], u)])); }
  }
  list.push(points[points.length - 1]!);
  angles.push(toward(points[points.length - 2]!, points[points.length - 1]!));
  const far = [0];
  for (let i = 1; i < list.length; i++) far.push(far[i - 1]! + Math.hypot(list[i]![0] - list[i - 1]![0], list[i]![1] - list[i - 1]![1]));
  const length = far[far.length - 1]!;
  const at = (s: number) => {
    const v = Math.min(length, Math.max(0, s));
    let i = 0, end = far.length - 1;
    while (end - i > 1) { const half = (i + end) >> 1; if (far[half]! <= v) i = half; else end = half; }
    const a = list[i]!, b = list[i + 1]!, u = (v - far[i]!) / (far[i + 1]! - far[i]! || 1);
    return { x: mix(a[0], b[0], u), y: mix(a[1], b[1], u), angle: mix(angles[i]!, angles[i + 1]!, u) };
  };
  /** The line beside the middle of the road, between two places. */
  const beside = (offset: number, from = 0, to = length) => {
    const n = Math.max(1, Math.ceil((to - from) / 5));
    return line(...Array.from({ length: n + 1 }, (_, i): Point => { const q = at(mix(from, to, i / n)); return [q.x - Math.sin(q.angle) * offset, q.y + Math.cos(q.angle) * offset]; }));
  };
  /** How far along the road a place is, for the first place with this x after `from`. */
  const where = (x: number, from = 0) => { let s = from; while (s < length && at(s).x < x) s += 1; return s; };
  const sides = new Map<number, Path2D>();
  /** The whole line beside the middle. Its shape never changes, so it is made once. */
  const side = (offset: number) => { let p = sides.get(offset); if (!p) sides.set(offset, p = beside(offset)); return p; };
  return { length, at, beside, side, where };
}
export type Road = ReturnType<typeof road>;

// ---------- the pen ----------
const ETH = new Path2D('M12 4.6 7.4 12.1 12 14.8l4.6-2.7zM7.4 13.6 12 19.6l4.6-6L12 16.3z'); // as in parts/symbols.html
/** The smallest text, in pixels of the page. Small screens show the pictures smaller, but not the words. */
const SMALLEST = 11.5;
/** A dashed line that closes: open at 0, one line at 1. */
export const closing = (long: number, gap: number, u: number) => (u < 1 ? [long, gap * (1 - u)] : undefined);
type Line = { width?: number; dash?: number[] | undefined; shift?: number; alpha?: number; cap?: CanvasLineCap };

export class Pen {
  readonly ctx: CanvasRenderingContext2D;
  /** The size of the picture in its own units, about one to a pixel. */
  readonly w: number;
  readonly h: number;
  /** Pixels of the page for one unit. */
  readonly unit: number;
  constructor(ctx: CanvasRenderingContext2D, w: number, h: number, unit: number) { this.ctx = ctx; this.w = w; this.h = h; this.unit = unit; }

  /** Draws with its own settings and puts the old ones back. Scales around (x, y). */
  group({ alpha = 1, x = 0, y = 0, scale = 1, move = [0, 0] }: { alpha?: number; x?: number; y?: number; scale?: number; move?: Point }, draw: () => void) {
    if (alpha <= 0.004) return;
    const { ctx } = this;
    ctx.save();
    ctx.globalAlpha *= clamp(alpha);
    ctx.translate(x + move[0], y + move[1]);
    ctx.scale(scale, scale);
    ctx.translate(-x, -y);
    draw();
    ctx.restore();
  }
  stroke(path: Path2D, color: string, { width = 1.5, dash, shift = 0, alpha = 1, cap = 'round' }: Line = {}) {
    if (alpha <= 0.004) return;
    const { ctx } = this;
    ctx.save();
    ctx.globalAlpha *= clamp(alpha);
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.lineCap = cap;
    ctx.lineJoin = 'round';
    if (dash) { ctx.setLineDash(dash); ctx.lineDashOffset = shift; }
    ctx.stroke(path);
    ctx.restore();
  }
  fill(path: Path2D, color: string, alpha = 1) {
    if (alpha <= 0.004) return;
    const { ctx } = this, before = ctx.globalAlpha;
    ctx.globalAlpha = before * clamp(alpha);
    ctx.fillStyle = color;
    ctx.fill(path);
    ctx.globalAlpha = before;
  }
  words(text: string, x: number, y: number, { size = 14, weight = 600, color = C.text, align = 'center' as CanvasTextAlign, alpha = 1 } = {}) {
    if (alpha <= 0.004) return;
    const { ctx } = this, real = Math.max(size, SMALLEST / this.unit);
    ctx.save();
    ctx.font = `${weight} ${real}px "Instrument Sans", sans-serif`;
    ctx.letterSpacing = `${-0.01 * real}px`;
    ctx.textAlign = align;
    ctx.globalAlpha *= clamp(alpha);
    ctx.fillStyle = color;
    ctx.fillText(text, x, y);
    ctx.restore();
  }

  // ---------- signs ----------
  /** The site's ETH coin: blue on Sepolia, violet on QMS. */
  coin(x: number, y: number, r: number, side: 'sepolia' | 'qms' | 'false', alpha = 1) {
    if (alpha <= 0.004 || r <= 0) return;
    const { ctx } = this;
    ctx.save();
    ctx.globalAlpha *= clamp(alpha);
    ctx.translate(x, y);
    ctx.scale(r / 11, r / 11);
    ctx.translate(-12, -12);
    ctx.fillStyle = { sepolia: C.blue, qms: C.violet, false: C.risk }[side];
    ctx.fill(circle(12, 12, 11));
    ctx.fillStyle = { sepolia: '#071426', qms: '#fff', false: '#2a0f0b' }[side];
    ctx.fill(ETH);
    ctx.restore();
  }
  tick(x: number, y: number, size: number, u: number, color = '#fff') {
    if (u > 0) this.stroke(partly([[x - size * 0.42, y + size * 0.04], [x - size * 0.1, y + size * 0.34], [x + size * 0.45, y - size * 0.32]], u), color, { width: size * 0.2 });
  }
  cross(x: number, y: number, size: number, u: number, color: string) {
    const k = size * 0.34;
    if (u > 0) this.stroke(partly([[x - k, y - k], [x + k, y + k]], u * 2), color, { width: size * 0.2 });
    if (u > 0.5) this.stroke(partly([[x + k, y - k], [x - k, y + k]], u * 2 - 1), color, { width: size * 0.2 });
  }
  /** open: how far the shackle is up. */
  lock(x: number, y: number, size: number, open: number, color: string, back: string) {
    const k = size / 24, up = 5 * open * k, p = new Path2D();
    p.moveTo(x - 5.5 * k, y - k - up);
    p.lineTo(x - 5.5 * k, y - 5.5 * k - up);
    p.arc(x, y - 5.5 * k - up, 5.5 * k, Math.PI, 0);
    p.lineTo(x + 5.5 * k, y - (1 + 3 * open) * k - up);
    this.stroke(p, color, { width: 2.6 * k });
    this.fill(box(x - 9 * k, y - k, 18 * k, 13 * k, 3 * k), color);
    this.fill(circle(x, y + 5.3 * k, 1.9 * k), back);
  }
  /** Head and shoulders. */
  person(x: number, y: number, size: number, color: string, alpha = 1) {
    const p = circle(x, y - size * 0.22, size * 0.24), body = new Path2D();
    body.arc(x, y + size * 0.5, size * 0.42, Math.PI, 0);
    body.closePath();
    this.fill(p, color, alpha);
    this.fill(body, color, alpha);
  }
  /** A light ring that runs outward once. */
  pulse(x: number, y: number, t: number, at: number, from: number, to: number, color: string, long = 0.9) {
    const u = (t - at) / long;
    if (u > 0 && u < 1) this.stroke(hexagon(x, y, mix(from, to, ease.end(u))), color, { width: 1.6 * (1 - u) + 0.3, alpha: (1 - u) ** 1.5 });
  }

  // ---------- roads ----------
  /** Edges first and surfaces after, so that roads that meet become one. */
  pave(roads: readonly Road[], width: number) {
    const dash = [5, 5];
    for (const r of roads) for (const side of [-1, 1]) this.stroke(r.side((side * width) / 2), C.edge, { width: 1.2, dash, cap: 'butt' });
    for (const r of roads) this.stroke(r.side(0), C.road, { width: width - 0.6, cap: 'butt' });
    for (const r of roads) this.stroke(r.side(0), C.edge, { width: 1.1, dash, alpha: 0.75, cap: 'butt' });
  }
  /** What a traveller leaves behind, strongest right behind it. `across` says for a place on the road where
      the trail lies and how wide it is, both as shares of the width, so that two of them can lie side by side. */
  trail(r: Road, s: number, long: number, width: number, color: string, alpha = 1, across: (at: number) => Point = () => [0, 1]) {
    const n = Math.ceil(long / 4);
    /** The two edges of the trail at one place. */
    const edges = (place: number): [Point, Point] => {
      const { x, y, angle } = r.at(place), [offset, share] = across(place), nx = -Math.sin(angle), ny = Math.cos(angle);
      const a = (offset - share / 2) * width - 0.2, b = (offset + share / 2) * width + 0.2;
      return [[x + nx * a, y + ny * a], [x + nx * b, y + ny * b]];
    };
    for (let i = 0; i < n; i++) {
      const from = Math.max(0, s - long + (long * i) / n), to = Math.min(r.length, s - long + (long * (i + 1)) / n + 0.8);
      if (to <= from) continue;
      const [a, b] = edges(from), [c, d] = edges(to);
      this.fill(line(a, b, d, c), blend(C.road, color, alpha * 0.86 * ((i + 1) / n) ** 1.7));
    }
  }
  /** What travels: a sign in a dark ring. */
  traveller(x: number, y: number, r: number, ring: string, draw: () => void, alpha = 1) {
    this.group({ alpha }, () => { this.fill(circle(x, y, r), C.bg); this.stroke(circle(x, y, r - 0.6), ring, { width: 1.5 }); draw(); });
  }
}
