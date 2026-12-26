// One grid across the whole page: half of it is blue for Sepolia, half violet for QMS, with a clear
// line between them. The card is centered on that line, and each half has the color of the network
// that is on its side of the card: the sending one on the left. A swap has QMS on both sides.
// When that changes, the new color spreads from the middle to the edges.
// When the site opens, one ripple runs outward from behind the card, each half in its own color.
// After that, tiles glow only near the pointer.
import { fromDocs } from "./arrival.ts";

const TILE = 64; // px
const ROOM = 4 * TILE; // more than is needed, once the page has grown
const RADIUS = 200; // reach of the pointer, px
const EASE_MS = 70;
const SETTLED = 0.005;
// The opening, from the middle to the corners.
const OPENING_MS = 2600;
const RIPPLE_WIDTH = 300; // px
// A half changing its color: when the edge begins, after the middle, and how softly each part follows.
const TURN_DELAY_MS = 260;
const TURN_EASE_MS = 150;
const STEPS = 12; // parts of a half, each with a color of its own

const stage = document.querySelector(".stage");
const layers = ["tiles", "grid"].map((id) => document.getElementById(id));
const [tilesCtx, gridCtx] = layers.map((canvas) => canvas.getContext("2d"));
const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");

const css = getComputedStyle(document.documentElement);
const color = (name) => css.getPropertyValue(name).trim();
const BG = color("--bg");
const SIDES = [color("--sepolia"), color("--qms")];
/** `violet`: from 0, the color of Sepolia, to 1, the color of QMS. */
const mix = (violet, percent) => `color-mix(in oklab, ${BG}, color-mix(in oklab, ${SIDES[0]}, ${SIDES[1]} ${violet * 100}%) ${percent}%)`;
/** The same between two strengths, because violet needs a little more to look as bright as blue. */
const blend = (violet, blue, full) => mix(violet, blue + (full - blue) * violet);
const SHADES = 8;
const tileColors = Array.from({ length: SHADES + 1 }, (_, tint) => Array.from({ length: 41 }, (_, i) => mix(tint / SHADES, i)));

let width = 0;
let height = 0; // of the canvases, which may reach further down than the page
let ratio = 0;
let tiles = [];
let pointer = null;
let frame = 0;
let lastTime = 0;
let farthest = 0;
let left = 0;
let middle = 0;
// How violet each part of each half is, from the middle to the edge, and what it is turning into. Left, then right.
const tints = [0, 1].map((violet) => Array(STEPS + 1).fill(violet));
let goals = [0, 1];
let turning = Infinity; // ms since it began
let painted = false;
// The passport has its own movement, so the opening is skipped there.
let opening = fromDocs || document.body.classList.contains("passport-page") ? OPENING_MS : 0;

function layout() {
  const box = stage.getBoundingClientRect(), dpr = Math.min(devicePixelRatio || 1, 2);
  const same = box.width === width && dpr === ratio;
  // A card that is taller than the window takes the page along while it changes its height, with every frame. The
  // canvases have room for that, so they are not made anew each time.
  if (same && box.height <= height && height - box.height <= 2 * ROOM) return;
  height = Math.ceil(box.height) + (same && box.height > height ? ROOM : 0);
  width = box.width;
  ratio = dpr;
  for (const canvas of layers) {
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    canvas.style.height = `${height}px`;
    canvas.getContext("2d").setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  // A grid line runs through the exact middle, so no tile is half blue and half violet.
  middle = Math.round(width / 2) + 0.5;
  left = middle - Math.ceil(middle / TILE) * TILE;
  farthest = Math.hypot(width / 2, box.height / 2);
  // What glows under the pointer goes on glowing.
  const levels = new Map(tiles.map((tile) => [`${tile.x} ${tile.y}`, tile.level]));
  tiles = [];
  for (let x = left; x < width; x += TILE) {
    for (let y = 0.5; y < height; y += TILE) {
      const fromMiddle = Math.hypot(x + TILE / 2 - middle, y + TILE / 2 - box.height / 2);
      const side = x < middle ? 0 : 1;
      const part = Math.min(STEPS, Math.round((Math.abs(x + TILE / 2 - middle) / (width / 2)) * STEPS));
      tiles.push({ x, y, side, part, level: levels.get(`${x} ${y}`) ?? 0, fromMiddle });
    }
  }
  drawGrid();
  // New canvases are empty. Drawn right away, or whatever glows would be gone for one frame.
  cancelAnimationFrame(frame);
  frame = 0;
  if (!reducedMotion.matches) draw(performance.now());
}

function drawGrid() {
  const ctx = gridCtx;
  ctx.clearRect(0, 0, width, height);
  const stroke = ctx.createLinearGradient(0, 0, width, 0);
  const center = middle / width;
  tints.forEach((half, side) => half.forEach((violet, i) => stroke.addColorStop(center + ((side - center) * i) / STEPS, blend(violet, 32, 36))));
  ctx.strokeStyle = stroke;
  ctx.fillStyle = BG;
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let x = left; x <= width; x += TILE) {
    ctx.moveTo(x, 0);
    ctx.lineTo(x, height);
  }
  for (let y = 0.5; y <= height; y += TILE) {
    ctx.moveTo(0, y);
    ctx.lineTo(width, y);
  }
  ctx.stroke();
  ctx.beginPath();
  for (let x = left; x <= width + TILE; x += TILE) {
    if (x === middle) continue;
    for (let y = 0.5; y <= height + TILE; y += TILE) {
      ctx.moveTo(x + 4.5, y);
      ctx.arc(x, y, 4.5, 0, 2 * Math.PI);
    }
  }
  ctx.fill();
  ctx.stroke();

  // The border between the two networks: one edge in each color.
  tints.forEach(([violet], side) => {
    ctx.fillStyle = blend(violet, 85, 95);
    ctx.fillRect(middle - 1.5 * (1 - side), 0, 1.5, height);
  });
}

/** Moves the colors on. True while there is still something to see. */
function turn(elapsed) {
  turning += elapsed;
  const ease = 1 - Math.exp(-elapsed / TURN_EASE_MS);
  let moving = false;
  tints.forEach((half, side) => half.forEach((violet, i) => {
    const goal = goals[side];
    const late = turning < (i / STEPS) * TURN_DELAY_MS;
    if (!late) half[i] = Math.abs(goal - violet) < SETTLED ? goal : violet + (goal - violet) * ease;
    moving ||= half[i] !== goal;
  }));
  drawGrid();
  return moving;
}

/**
 * The network each half stands for, 'sepolia' or 'qms'. The first call sets the colors at once, for a page that opens that
 * way; later ones let them change softly. style.css does the same for the navbar and the ends of the card.
 */
export function paintSides(left, right) {
  Object.assign(stage.dataset, { left, right });
  const next = [left, right].map((network) => Number(network === "qms"));
  const changed = next.some((goal, side) => goal !== goals[side]), first = !painted;
  painted = true;
  if (first) requestAnimationFrame(() => stage.setAttribute("data-opened", ""));
  if (!changed) return;
  goals = next;
  turning = 0;
  if (!first && !reducedMotion.matches) return wake();
  tints.forEach((half, side) => half.fill(goals[side]));
  if (width) drawGrid(); // otherwise the first layout is still to come, and draws it
}

/** How bright the ripple makes a tile right now. It rises and falls softly and fades on its way out. */
function ripple(fromMiddle) {
  const progress = opening / OPENING_MS;
  const behind = (progress * (farthest + RIPPLE_WIDTH) - fromMiddle) / RIPPLE_WIDTH;
  return behind > 0 && behind < 1 ? Math.sin(Math.PI * behind) ** 2 * (1 - 0.4 * progress) : 0;
}

function draw(now) {
  const elapsed = lastTime ? Math.max(0, Math.min(now - lastTime, 50)) : 1000 / 60;
  lastTime = now;
  const ease = 1 - Math.exp(-elapsed / EASE_MS);
  // Counted in drawn time, so a busy start delays the ripple instead of skipping a part of it.
  opening = Math.min(opening + elapsed, OPENING_MS);
  let moving = opening < OPENING_MS;
  if (tints.some((half, side) => half.some((violet) => violet !== goals[side])) && turn(elapsed)) moving = true;
  tilesCtx.clearRect(0, 0, width, height);
  for (const tile of tiles) {
    const distance = pointer
      ? Math.hypot(pointer.x - tile.x - TILE / 2, pointer.y - tile.y - TILE / 2)
      : Infinity;
    const target = Math.max(0, 1 - distance / RADIUS) ** 2;
    tile.level += (target - tile.level) * ease;
    if (Math.abs(target - tile.level) > SETTLED) moving = true;
    const wave = opening < OPENING_MS ? ripple(tile.fromMiddle) : 0;
    const level = Math.max(tile.level, wave);
    if (level <= SETTLED) continue;
    const violet = tints[tile.side][tile.part];
    tilesCtx.fillStyle = tileColors[Math.round(violet * SHADES)][Math.round(35 * level)];
    tilesCtx.globalAlpha = 0.1 + Math.max(0.45 * tile.level, 0.85 * wave);
    tilesCtx.fillRect(tile.x, tile.y, TILE, TILE);
  }
  // Nothing runs after the opening while the pointer rests.
  frame = moving ? requestAnimationFrame(draw) : 0;
  if (!moving) lastTime = 0;
}

function wake() {
  if (!frame && !reducedMotion.matches) frame = requestAnimationFrame(draw);
}

addEventListener("pointermove", (event) => {
  const box = stage.getBoundingClientRect();
  pointer = { x: event.clientX - box.left, y: event.clientY - box.top };
  wake();
}, { passive: true });
document.documentElement.addEventListener("pointerleave", () => {
  pointer = null;
  wake();
});
// A page the browser had kept in its memory: the pointer has moved on since, and the opening is over.
addEventListener("pageshow", ({ persisted }) => {
  if (!persisted) return;
  pointer = null;
  opening = OPENING_MS;
  for (const tile of tiles) tile.level = 0;
  tilesCtx.clearRect(0, 0, width, height);
});
reducedMotion.addEventListener("change", () => { width = 0; layout(); });

new ResizeObserver(layout).observe(stage); // also fires once on start
