// One grid across the whole page: the left half is blue for Sepolia, the right half violet
// for QMS, with a clear line between them. The bridge card is centered on that line.
// When the site opens, one ripple runs outward from behind the card, each half in its own color.
// After that, tiles glow only near the pointer.
import { fromDocs } from "./arrival.ts";

const TILE = 64; // px
const RADIUS = 200; // reach of the pointer, px
const EASE_MS = 70;
const SETTLED = 0.005;
// The opening, from the middle to the corners.
const OPENING_MS = 2600;
const RIPPLE_WIDTH = 300; // px

const stage = document.querySelector(".stage");
const layers = ["tiles", "grid"].map((id) => document.getElementById(id));
const [tilesCtx, gridCtx] = layers.map((canvas) => canvas.getContext("2d"));
const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");

const css = getComputedStyle(document.documentElement);
const color = (name) => css.getPropertyValue(name).trim();
const BG = color("--bg");
const SIDES = [color("--sepolia"), color("--qms")];
const mix = (side, percent) => `color-mix(in oklab, ${BG}, ${SIDES[side]} ${percent}%)`;
const tileColors = SIDES.map((_, side) => Array.from({ length: 41 }, (_, i) => mix(side, i)));

let width = 0;
let height = 0;
let tiles = [];
let pointer = null;
let frame = 0;
let lastTime = 0;
let farthest = 0;
// The passport has its own movement, so the opening is skipped there.
let opening = fromDocs || document.body.classList.contains("passport-page") ? OPENING_MS : 0;

function layout() {
  ({ width, height } = stage.getBoundingClientRect());
  const dpr = Math.min(devicePixelRatio || 1, 2);
  for (const canvas of layers) {
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    canvas.getContext("2d").setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  // A grid line runs through the exact middle, so no tile is half blue and half violet.
  const middle = Math.round(width / 2) + 0.5;
  const left = middle - Math.ceil(middle / TILE) * TILE;
  farthest = Math.hypot(width / 2, height / 2);
  tiles = [];
  for (let x = left; x < width; x += TILE) {
    for (let y = 0.5; y < height; y += TILE) {
      const fromMiddle = Math.hypot(x + TILE / 2 - middle, y + TILE / 2 - height / 2);
      tiles.push({ x, y, side: x < middle ? 0 : 1, level: 0, fromMiddle });
    }
  }
  drawGrid(left, middle);
  wake();
}

function drawGrid(left, middle) {
  const ctx = gridCtx;
  const stroke = ctx.createLinearGradient(0, 0, width, 0);
  stroke.addColorStop(0, mix(0, 32));
  stroke.addColorStop(middle / width, mix(0, 32));
  stroke.addColorStop(middle / width, mix(1, 36));
  stroke.addColorStop(1, mix(1, 36));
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
  for (let x = left; x <= width + TILE; x += TILE) {
    if (x === middle) continue;
    for (let y = 0.5; y <= height + TILE; y += TILE) {
      ctx.beginPath();
      ctx.arc(x, y, 4.5, 0, 2 * Math.PI);
      ctx.fill();
      ctx.stroke();
    }
  }

  // The border between the two networks: one edge in each color.
  ctx.fillStyle = mix(0, 85);
  ctx.fillRect(middle - 1.5, 0, 1.5, height);
  ctx.fillStyle = mix(1, 95);
  ctx.fillRect(middle, 0, 1.5, height);
}

/** How bright the ripple makes a tile right now. It rises and falls softly and fades on its way out. */
function ripple(fromMiddle) {
  const progress = opening / OPENING_MS;
  const behind = (progress * (farthest + RIPPLE_WIDTH) - fromMiddle) / RIPPLE_WIDTH;
  return behind > 0 && behind < 1 ? Math.sin(Math.PI * behind) ** 2 * (1 - 0.4 * progress) : 0;
}

function draw(now) {
  const elapsed = lastTime ? Math.min(now - lastTime, 50) : 1000 / 60;
  lastTime = now;
  const ease = 1 - Math.exp(-elapsed / EASE_MS);
  // Counted in drawn time, so a busy start delays the ripple instead of skipping a part of it.
  opening = Math.min(opening + elapsed, OPENING_MS);
  let moving = opening < OPENING_MS;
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
    tilesCtx.fillStyle = tileColors[tile.side][Math.round(35 * level)];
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
reducedMotion.addEventListener("change", layout);

new ResizeObserver(layout).observe(stage); // also fires once on start
