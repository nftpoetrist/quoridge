// The film: one camera, one minute. Everything is a function of the second it is asked for, so any picture can be drawn alone.
import * as THREE from "three";
import { lens } from "./lens.js";
import { studio, land, coin, panel, span, signer, block, PX, BG, BLUE, VIOLET, QMS_MARK } from "./things.js";

const ask = new URLSearchParams(location.search), SCALE = Number(ask.get("scale") ?? 1), SAMPLES = Number(ask.get("samples") ?? 12);
const W = 1920, H = 1080, canvas = document.getElementById("scene"), hud = document.getElementById("hud");
canvas.width = W * SCALE; canvas.height = H * SCALE;

// ---------------------------------------------------------------- time
const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v)), mix = (a, b, u) => a + (b - a) * u;
const ease = {
  both: (x) => (x < 0.5 ? 16 * x ** 5 : 1 - (-2 * x + 2) ** 5 / 2), soft: (x) => x * x * (3 - 2 * x), end: (x) => 1 - (1 - x) ** 4, start: (x) => x ** 3, line: (x) => x,
  over: (x) => 1 + 2.5 * (x - 1) ** 3 + 1.5 * (x - 1) ** 2,
};
/** From 0 to 1, beginning at `at`, over `long` seconds. */
const go = (t, at, long = 0.6, shape = "both") => ease[shape](clamp((t - at) / long));
const there = (t, from, to, rise = 0.4, fall = 0.35) => go(t, from, rise, "soft") * (1 - go(t, to - fall, fall, "soft"));
/** Straight lines through (second, value) points. */
const along = (t, points) => { if (t <= points[0][0]) return points[0][1]; for (let i = 1; i < points.length; i++) if (t <= points[i][0]) { const [a, x] = points[i - 1], [b, y] = points[i]; return mix(x, y, (t - a) / (b - a)); } return points.at(-1)[1]; };
/** A smooth way through (second, [numbers]) points, without stopping at them. */
function path(points) {
  const n = points.length, slope = points.map(([t, v], i) => v.map((_, k) => (i === 0 || i === n - 1 || points[i][2] ? 0 : (points[i + 1][1][k] - points[i - 1][1][k]) / (points[i + 1][0] - points[i - 1][0]))));
  return (t) => {
    if (t <= points[0][0]) return points[0][1]; if (t >= points[n - 1][0]) return points[n - 1][1];
    let i = 0; while (t > points[i + 1][0]) i++;
    const [a, p] = points[i], [b, q] = points[i + 1], d = b - a, u = (t - a) / d, u2 = u * u, u3 = u2 * u;
    return p.map((v, k) => (2 * u3 - 3 * u2 + 1) * v + (u3 - 2 * u2 + u) * d * slope[i][k] + (-2 * u3 + 3 * u2) * q[k] + (u3 - u2) * d * slope[i + 1][k]);
  };
}

// ---------------------------------------------------------------- the recordings of the site
const take = Object.fromEntries(await Promise.all(["form", "follow", "ethpass"].map(async (n) => [n, await (await fetch(`/footage/${n}/take.json`)).json()])));
const F = take.form.marks, L = take.follow.marks, E = take.ethpass.marks;
// Which picture of a recording is on screen at which second.
const formAt = [[4.0, 0], [6.9, 174], [9.9, 174], [11.0, F.connect], [12.0, F.wallet], [12.95, F.connected + 30], [13.3, 350], [14.25, F.list], [15.25, F.chosen], [15.7, F.chosen + 25], [16.75, F.flip], [17.3, F.flip + 36], [18.25, F.amount], [18.5, F.typed], [18.75, F.typed + 12], [21.6, F.bridge - 60], [22.5, F.bridge], [22.62, F.confirm + 2], [24.0, F.sent], [25.2, F.sent + 60]];
const followAt = [[26, 110], [26.6, L.inBlock], [29.75, L.final], [36.5, L.passport - 4], [37.86, L.passport - 4], [37.9, L.passport + 16], [39.5, L.check1], [41.0, L.check4], [43.5, L.check4 + 148]];
const ethAt = [[45.9, E.passport], [47.2, E.verified], [48.6, E.verified + 84]];
const cache = new Map(), bounds = new Map();
async function picture(name, layer, at) {
  const track = take[name].track, i = track[clamp(Math.round(at), 0, track.length - 1)].layers[layer]; if (i === undefined) return null;
  const file = `/footage/${name}/${layer}/${String(i).padStart(4, "0")}.${layer === "back" ? "jpg" : "png"}`;
  if (!cache.has(file)) {
    cache.set(file, (async () => {
      const bitmap = await createImageBitmap(await (await fetch(file)).blob(), { premultiplyAlpha: "premultiply" });
      if (layer === "card") { // how tall the card is in this picture
        const c = new OffscreenCanvas(1, bitmap.height / 3), x = c.getContext("2d"); x.drawImage(bitmap, 90, 0, 3, bitmap.height, 0, 0, 1, bitmap.height / 3);
        const d = x.getImageData(0, 0, 1, c.height).data; let a = 0, b = c.height - 1; while (a < b && d[a * 4 + 3] < 200) a++; while (b > a && d[b * 4 + 3] < 200) b--;
        bounds.set(bitmap, [390, take[name].clip.card.y + a, 500, b - a + 1]);
      }
      return bitmap;
    })());
    if (cache.size > 90) { const [old, value] = cache.entries().next().value; cache.delete(old); value.then((b) => { if (!keep.has(b)) b.close(); }); }
  }
  return cache.get(file);
}
const keep = new Set();

// ---------------------------------------------------------------- the scene
const { renderer, shoot, mirror } = lens(canvas, W * SCALE, H * SCALE, SAMPLES);
const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(28, W / H, 0.3, 140);
scene.environment = studio(renderer);
const light = new THREE.DirectionalLight(0xffffff, 1.5); light.castShadow = true; light.shadow.mapSize.set(2048, 2048); light.shadow.bias = -0.0006; light.shadow.normalBias = 0.03;
Object.assign(light.shadow.camera, { left: -16, right: 16, top: 16, bottom: -16, near: 1, far: 60 }); light.userData.at = new THREE.Vector3(); scene.add(light, light.target);
const floor = new THREE.Group(), actors = new THREE.Group(); scene.add(floor, actors);
const blue = land("blue", mirror), violet = land("violet", mirror); floor.add(blue, violet);
for (const l of [blue, violet]) l.userData.shared.size.value.set(W * SCALE, H * SCALE);

const page = new THREE.Group(), pageMap = new THREE.Texture(); pageMap.colorSpace = THREE.SRGBColorSpace; pageMap.generateMipmaps = true; pageMap.minFilter = THREE.LinearMipmapLinearFilter; pageMap.anisotropy = 16; pageMap.flipY = false;
const pageFront = new THREE.Mesh(new THREE.PlaneGeometry(20, 12.5), new THREE.MeshBasicMaterial({ map: pageMap, transparent: true, side: THREE.DoubleSide })); { const uv = pageFront.geometry.attributes.uv; for (let i = 0; i < uv.count; i++) uv.setY(i, 1 - uv.getY(i)); } pageFront.position.y = 6.25; page.add(pageFront); scene.add(page);

const clip = take.form.clip, nav = panel(renderer, clip.nav, 22), card = panel(renderer, clip.card, 26), modal = panel(renderer, clip.modal, 22), second = panel(renderer, clip.card, 26);
nav.userData.fit([80, 20, 1120, 64]); modal.userData.slab.visible = false; actors.add(nav, card, modal, second);
const INK = 0xffffff, NIGHT = 0x0a1c36;
const heroCoin = coin("qms", VIOLET, VIOLET), qms = coin("qms", VIOLET, VIOLET), qqms = coin("qms", BLUE, VIOLET), eth = coin("eth", BLUE, NIGHT), qeth = coin("eth", VIOLET, INK); actors.add(heroCoin, qms, qqms, eth, qeth);
const LAV = 0xa794ff, spans = [BLUE, VIOLET, LAV, LAV].map(span), posts = [0, 1, 2, 3, 4, 5].map((i) => signer(i < 3 ? BLUE : VIOLET)), chain = Array.from({ length: 7 }, (_, i) => block(i + 3)); actors.add(...spans, ...posts, ...chain);
const packet = new THREE.Group(), core = new THREE.Mesh(new THREE.SphereGeometry(0.2, 40, 30), new THREE.MeshBasicMaterial({ color: 0xffffff }));
const ring = (hex, r) => new THREE.Mesh(new THREE.TorusGeometry(r, 0.035, 20, 96), new THREE.MeshBasicMaterial({ color: hex })), ringA = ring(BLUE, 0.4), ringB = ring(VIOLET, 0.54); packet.add(core, ringA, ringB); actors.add(packet);
const beams = [0, 1, 2, 3].map((i) => { const m = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.018, 1, 10), new THREE.MeshBasicMaterial({ color: i < 2 ? BLUE : VIOLET, transparent: true })); actors.add(m); return m; });

// ---------------------------------------------------------------- where things are
const LAND = 26, SPAN = [32, 33, 34, 35], SIGN = [30.5, 30.75, 31.25, 31.5], MINT = 36.5, SECOND = 44;
const gap = (t) => 4 * go(t, LAND + 0.05, 1.15, "end") * (1 - go(t, 50.1, 1.75));
const eye = path([
  [8.5, [0, 6.875, 22.56, 0, 6.875, 0], 1], [10.2, [-3.6, 7.6, 24.0, 0.1, 4.75, 0]], [13.0, [-2.2, 6.9, 23.0, 0.1, 4.5, 0]], [15.4, [1.5, 6.0, 21.4, 0.05, 3.75, 0]], [18.0, [2.6, 5.8, 22.4, -0.1, 3.75, 0]], [21.4, [0.6, 5.4, 21.8, -0.12, 3.65, 0]], [23.6, [-1.2, 5.0, 21.2, 0, 3.6, 0]],
  [25.0, [4.6, 4.5, 18.0, 2.6, 3.0, 0.2]], [26.0, [10.2, 3.5, 13.2, 5.9, 0.9, 0.5]], [27.2, [14.6, 3.9, 11.6, 9.2, 0.35, 0.4]], [29.0, [13.6, 3.9, 14.0, 9.9, 0.9, -1.2]], [30.6, [9.4, 4.0, 12.2, 6.0, 0.7, 0.2]], [32.0, [6.6, 4.9, 13.4, 3.4, 0.35, 0.1]], [34.0, [1.2, 5.4, 14.6, 0.1, 0.15, 0]], [35.6, [-4.0, 4.4, 13.4, -4.0, 0.3, 0]],
  [37.0, [-7.0, 2.7, 10.4, -9.4, 1.25, 0.4]], [38.7, [-7.6, 5.4, 19.4, -9.45, 4.95, -3.2]], [41.0, [-9.6, 5.5, 20.4, -9.5, 5.0, -3.2]], [43.6, [-11.0, 5.4, 19.8, -9.5, 5.0, -3.2]], [45.7, [-1.6, 6.4, 30.5, -0.2, 3.2, -1]], [49.7, [1.5, 6.6, 29.2, 0.1, 3.15, -1]], [52.0, [0, 27, 13.5, 0, 0.2, -1.2]], [60.0, [0, 30.5, 11.5, 0, 0.2, -1.2], 1],
]);
const look = { focus: 20, aperture: 0.1, bg: new THREE.Color(BG), light: 1, bloom: 0.3, edge: 0.5 };
const drop = (t, at, high, floorY) => { const u = clamp((t - at + 0.62) / 0.62); return mix(high, floorY, u * u); };

/** Everything that moves, at one moment. Called many times for each picture. */
function pose(t) {
  const hook = t < 4, g = gap(t), fell = go(t, 8.55, 1.35), flat = t < 8.55;
  // the camera
  if (hook) {
    const u = t / 4, a = mix(-0.62, 0.16, ease.soft(u)); camera.position.set(Math.sin(a) * 3.5, 40.45 - 0.35 * u, Math.cos(a) * 3.5 + 0.25 - 0.5 * u); camera.lookAt(mix(0.72, 0.62, u), 40, 0);
    look.focus = 2.85; look.aperture = 0.055; look.bloom = 0.22;
  } else {
    const [x, y, z, a, b, c] = eye(t); camera.position.set(x, y, z);
    const hit = Math.max(0, t - LAND), shake = t > LAND ? Math.exp(-hit * 5) * 0.1 : 0; camera.position.x += Math.sin(hit * 47) * shake; camera.position.y += Math.sin(hit * 61 + 1) * shake;
    camera.lookAt(a, b, c); look.focus = camera.position.distanceTo(new THREE.Vector3(a, b, c));
    look.aperture = flat ? 0 : along(t, [[8.6, 0], [10.5, 0.2], [23.5, 0.2], [25.5, 0.1], [26.5, 0.085], [31, 0.085], [34, 0.1], [36.8, 0.07], [38.8, 0.22], [43.6, 0.22], [45.5, 0.12], [50, 0.12], [52, 0.05]]); look.bloom = flat ? 0.06 : along(t, [[8.6, 0.06], [10, 0.16], [25, 0.18], [26, 0.34], [37.5, 0.34], [38.7, 0.16], [44, 0.18], [52, 0.3]]);
  }
  look.light = along(t, [[0, 0], [0.7, 1], [3.72, 1], [3.94, 0], [4, 0.2], [4.35, 1], [51.2, 1], [52.6, 0.94], [58.9, 0.94], [59.8, 0]]); look.edge = flat ? 0.12 : 0.5;
  // the light comes from the side of whatever is looked at
  const at = hook ? [0, 40, 0] : [clamp(eye(t)[3], -10, 10), 0, 0]; light.target.position.set(...at); light.userData.at.set(at[0] - 5, at[1] + 17, at[2] + 9); light.target.updateMatrixWorld();
  // the page: first a flat picture of the site, then its background lies down and becomes the two lands
  for (const p of [nav, card]) { const m = p.userData.slab.material, u = go(t, 8.9, 1.1, "soft"); m.envMapIntensity = 1.1 * u; m.specularIntensity = u; m.clearcoat = Math.max(0.001, u); } // no shine while it is still a flat page
  page.visible = t >= 4 && t < 10.6; page.rotation.x = -Math.PI / 2 * fell; page.position.y = fell > 0 ? 0.015 * fell : 0; pageFront.material.opacity = 1 - go(t, 9.55, 0.9, "soft");
  floor.visible = t > 9.0; blue.position.x = -g; violet.position.x = g;
  const lift = flat ? 0.05 : 0; const shown = go(t, 7.1, 0.5, "soft");
  // the bar and the wallet window
  nav.position.set(0, mix(6.25, 3.05, fell) + 5 * go(t, 13.15, 0.9, "start"), mix(lift, -0.9, fell)); nav.rotation.x = 0; nav.userData.fade((t < 4 ? 0 : shown) * (1 - go(t, 13.35, 0.55, "soft")));
  const cardY = mix(6.25, 3.78, fell);
  modal.position.set(0, cardY + 0.1, 1.7); modal.userData.fade(t > 10.8 && t < 13.05 ? 1 : 0);
  // the card with the form; when the coin has left it, it goes
  const formOut = go(t, 25.05, 0.85, "start"), pass = go(t, 38.0, 0.85, "over"), passOut = go(t, 49.7, 0.9, "start");
  if (t < 37.9) {
    card.position.set(-3.5 * formOut, cardY + 1.5 * formOut, mix(lift, 0, fell) - 5 * formOut); card.rotation.set(0, 0.7 * formOut, 0); card.scale.setScalar(1); card.userData.fade((t < 4 ? 0 : shown) * (1 - go(t, 25.3, 0.55, "soft")));
    const press = there(t, F && 22.45, 22.8, 0.08, 0.2); card.position.z -= 0.18 * press;
  } else {
    const wide = go(t, 43.75, 1.5); card.position.set(mix(-9.5, -8.7, wide), mix(4.8, 4.2, wide) - 2.2 * (1 - go(t, 38, 0.8, "end")) - 9 * passOut, mix(-3.2, -2.6, wide)); card.rotation.set(0, mix((1 - pass) * -1.45, 0.3, wide), 0); card.scale.setScalar(mix(0.25, 1, go(t, 37.95, 0.75, "end")) * mix(1, 0.86, wide)); card.userData.fade(go(t, 37.95, 0.2, "soft"));
  }
  const flip = go(t, 46.0, 0.85, "over"); second.position.set(8.7, 4.2 - 2.2 * (1 - go(t, 46, 0.8, "end")) - 9 * passOut, -2.6); second.rotation.set(0, mix(1.45, -0.3, flip), 0); second.scale.setScalar(mix(0.25, 0.86, go(t, 45.95, 0.75, "end"))); second.userData.fade(go(t, 45.95, 0.2, "soft"));
  // coins
  heroCoin.visible = hook; heroCoin.position.set(0, 40, 0); heroCoin.rotation.set(0.12 * Math.sin(t * 0.9), -0.5 + t * 0.36 + 9 * go(t, 3.1, 0.95, "start"), -0.16); heroCoin.scale.setScalar(1);
  const born = go(t, 24.15, 0.55, "over"); qms.visible = t > 24.15 && t < 44; // out of the QMS icon of the card, up, and down on the violet land
  const fallTo = go(t, 24.7, 1.3, "line"), sink = go(t, 26.55, 0.9), vaultX = 5.5 + g;
  if (t < LAND) { qms.position.set(mix(3.3, 5.5, ease.soft(fallTo)), mix(5.3, 0.14, fallTo ** 2.6) + 1.5 * Math.sin(Math.PI * Math.min(1, fallTo * 1.25)) * (1 - fallTo), mix(0.7, 0.5, fallTo)); qms.rotation.set(-Math.PI / 2 * go(t, 24.8, 1.2, "soft"), 2 * Math.PI * go(t, 24.3, 1.65, "soft"), 0); }
  else { qms.position.set(vaultX, 0.14 + 0.3 * Math.max(0, Math.sin((t - LAND) * 9)) * Math.exp(-(t - LAND) * 6) - 0.6 * sink, 0.5); qms.rotation.set(-Math.PI / 2, 0, 0); }
  qms.scale.setScalar(Math.max(0.001, mix(0.3, 1.18, born)));
  const mint = go(t, MINT, 1.0, "over"), gone = go(t, 37.75, 0.4, "start"); qqms.visible = t > MINT && t < 38.15; qqms.position.set(-5.5 - g, mix(-1, 1.75, mint) + 1.6 * gone, mix(0.5, -1.4, gone)); qqms.rotation.set(0, 5 * (1 - go(t, MINT, 1.3, "end")) + 0.25 + (t - MINT) * 0.35 + 1.4 * gone, 0); qqms.scale.setScalar(1.35 * mix(1, 0.4, gone));
  eth.visible = t > 43.9 && t < 49.9; const ethSink = go(t, 44.75, 0.6); eth.position.set(-4.5 - g, drop(t, 44.5, 11, 0.14) - 0.6 * ethSink, 2.5); eth.rotation.set(-Math.PI / 2 * go(t, 43.9, 0.6, "soft"), 0, 0); eth.scale.setScalar(1.18);
  const mintB = go(t, 45.4, 0.7, "over"), goneB = go(t, 45.78, 0.35, "start"); qeth.visible = t > 45.4 && t < 46.12; qeth.position.set(8.7, mix(-1, 1.9, mintB) + 1.2 * goneB, mix(2.5, -1.6, goneB)); qeth.rotation.set(0, 4 * (1 - mintB) - 1.4 * goneB, 0); qeth.scale.setScalar(1.25 * mix(1, 0.4, goneB));
  // the end: one coin on each land, on both sides of the words
  if (t > 52.6) [[qqms, -1, 53.0], [qms, 1, 53.25]].forEach(([c, side, at]) => { const u = go(t, at, 1.1, "over"); c.visible = t > at; c.position.set(side * 10.1, mix(-1.4, 2.1, u) + 0.12 * Math.sin((t - at) * 1.5), 0.2); c.rotation.set(-1.02 + 0.06 * Math.sin(t * 1.1 + side), side * -0.3 + 5 * side * (1 - go(t, at, 1.5, "end")) + 0.22 * Math.sin((t - at) * 0.9), 0); c.scale.setScalar(1.5); });
  // behind the last words the light goes down on the lands, and the violet of the QMS mark stays as it is
  { const u = go(t, 51.2, 1.4); light.intensity = mix(1.5, 0.45, u); scene.environmentIntensity = mix(1, 0.55, u); }
  for (const c of [qms, qqms]) { const [face, , print] = c.userData.materials, u = go(t, 51.2, 1.4); print.emissiveIntensity = 0.8 * mix(1, 1.22, u); face.envMapIntensity = 0.3 * (1 - 0.9 * u); print.envMapIntensity = 0.4 * (1 - 0.9 * u); face.specularIntensity = print.specularIntensity = 1 - 0.9 * u; face.clearcoat = 0.22 * (1 - 0.95 * u); print.clearcoat = 0.35 * (1 - 0.95 * u); }
  // QMS blocks behind the vault: one after another, the older ones final
  chain.forEach((b, i) => { const on = 27.5 + i * 0.25, up = go(t, on, 0.55, "over"), final = go(t, on + 1.0, 0.3, "soft") * (i < 6 ? 1 : 0); b.visible = t > on && t < 44; b.position.set(3.2 + g + i * 1.85, mix(-1.2, 0.86, up), -4.2); b.scale.setScalar(1); b.userData.lit.color.copy(b.userData.tint).multiplyScalar(mix(0.42, 1.55, final)); });
  // signers: two of three in each group
  posts.forEach((p, i) => { const group = i < 3 ? 0 : 1, k = i % 3, up = go(t, 29.55 + k * 0.09 + group * 0.18, 0.55, "over"), signs = k < 2 ? go(t, SIGN[group * 2 + k], 0.18, "soft") : 0; p.visible = t > 29.5 && t < 44; p.position.set(0.55 + g + k * 1.12, mix(-1.5, 0, up), group ? 2.65 : -1.65); p.userData.lit.color.copy(p.userData.tint).multiplyScalar(mix(0.22, 2.1, signs)); });
  // the message: it leaves the vault, is signed twice and moves on only when the next span holds
  const px = along(t, [[29.7, 5.5 + g], [30.35, 1.67 + g], [31.85, 1.67 + g]]), way = [[32.3, 3.1], [33.3, 1.1], [34.3, -0.9], [35.3, -2.9]];
  let x = px, dir = -1; if (t > 31.85) { x = 1.67 + 4; for (const [when, to] of way) x = mix(x, to, go(t, when, 0.45)); x = mix(x, -5.5 - g, go(t, 35.6, 0.85, "soft")); }
  const back = t > SECOND; if (back) { x = mix(-4.5 - g, 8.7, go(t, 44.85, 0.6, "soft")); }
  packet.visible = (t > 29.7 && t < MINT + 0.05) || (back && t > 44.85 && t < 45.42); packet.position.set(x, 0.62 + 0.06 * Math.sin(t * 5), back ? mix(2.5, 0.2, there(t, 44.85, 45.45, 0.2, 0.2)) : 0.5);
  const a = back ? 1 : go(t, SIGN[1], 0.4, "over"), b = back ? 1 : go(t, SIGN[3], 0.4, "over"); ringA.scale.setScalar(Math.max(0.001, a)); ringB.scale.setScalar(Math.max(0.001, b)); ringA.rotation.set(t * 2.1, t * 1.3, 0); ringB.rotation.set(-t * 1.5, t * 2.0, 0.6); packet.scale.setScalar(Math.max(0.001, back ? 1.1 : go(t, 29.7, 0.3, "over")));
  beams.forEach((m, i) => { const from = posts[i < 2 ? i : i + 1].position, live = there(t, SIGN[i], SIGN[i] + 0.7, 0.08, 0.5); m.visible = live > 0.01; if (!m.visible) return; const p = new THREE.Vector3(from.x, 0.98, from.z), q = packet.position.clone(), d = q.clone().sub(p); m.position.copy(p).addScaledVector(d, 0.5); m.scale.set(1, d.length(), 1); m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.normalize()); m.material.opacity = live; m.material.color.setHex(i < 2 ? BLUE : VIOLET).multiplyScalar(2); });
  // the four spans
  spans.forEach((s, i) => { const u = go(t, SPAN[i] - 0.5, 0.5, "start"), down = go(t, 49.9, 0.7, "start"), flash = Math.exp(-Math.max(0, t - SPAN[i]) * 2.6) * (t >= SPAN[i]); s.visible = t > SPAN[i] - 0.5 && t < 50.7; s.position.set(3 - 2 * i, mix(-5, 0, u) - 6 * down, 0); s.rotation.set(0, 0, (1 - u) * (i % 2 ? 0.5 : -0.5)); s.userData.lit.color.copy(s.userData.tint).multiplyScalar(0.95 + 2.6 * flash); s.userData.glow.color.copy(s.userData.tint).multiplyScalar(0.35 + 2.2 * flash); });
}

/** Tiles: waves, the vault, the place where the new coin comes out. Once per picture. */
function tiles(t) {
  if (t <= 9) return;
  const g = gap(t), wave = (d, age, speed, width) => { const x = (age * speed - d) / width; return x > 0 && x < 1 ? Math.sin(Math.PI * x) ** 2 : 0; };
  const waves = [[0, 0, 9.45, 11, 4, 0.12, 0.55], [5.5, 0.5, LAND, 13, 3.4, 0.55, 1.5], [-5.5, 0.5, MINT - 0.05, 12, 3.2, 0.42, 1.5], [-4.5, 2.5, 44.5, 13, 3, 0.35, 1.1], [4.7, 2.5, 45.5, 13, 3, 0.35, 1.1], [0, -1, 51.95, 15, 5, 0.5, 1.5], [-10, 0, 53.0, 9, 3, 0.3, 1], [10, 0, 53.25, 9, 3, 0.3, 1], [0, 0.5, 56, 11, 4, 0.2, 0.7]];
  const near = ({ x, z }, cx, cz) => Math.abs(x - cx) < 1.4 && Math.abs(z - cz) < 1.4;
  const rule = (x, z) => {
    let lift = 0, glow = 0.02 + 0.05 * Math.max(0, Math.sin(x * 12.9 + z * 78.2 + t * 0.6)) ** 6, size = 1;
    if (t < 11.5) size = clamp((t - 9.3) * 1.9 - Math.max(0, z + 1) * 0.07 - Math.max(0, Math.abs(x) - 9) * 0.05) || 0.0001; // around the page the land grows outwards
    for (const [cx, cz, at, speed, width, high, bright] of waves) { if (t < at || t > at + 4) continue; const d = Math.hypot(x - cx, z - cz), w = wave(d, t - at, speed, width) * Math.exp(-(t - at) * 0.9); lift += w * high; glow += w * bright; }
    const vault = go(t, 26.55, 0.9) * (1 - go(t, 49.9, 1)); if (vault && near({ x, z }, 5.5, 0.5)) { lift -= 0.62 * vault; glow += 0.7 * vault; }
    const pad = there(t, 36.05, 38.6, 0.4, 0.6); if (pad && near({ x, z }, -5.5, 0.5)) { lift += 0.18 * pad; glow += 1.3 * pad; }
    const vaultB = go(t, 44.75, 0.6) * (1 - go(t, 49.9, 1)); if (vaultB && near({ x, z }, -4.5, 2.5)) { lift -= 0.62 * vaultB; glow += 0.7 * vaultB; }
    return { lift, glow, size };
  };
  blue.userData.shape(rule); violet.userData.shape(rule);
  for (const l of [blue, violet]) { l.userData.under.power.value = go(t, 9.6, 1, "soft") * along(t, [[24, 0.85], [26, 1.5], [38, 1.1], [51.2, 1.25], [52.6, 0.6]]); l.userData.shared.shine.value = go(t, 9.8, 0.8, "soft") * along(t, [[43.6, 0.75], [44.6, 0.24], [49.8, 0.24], [52, 0.6]]); l.userData.shared.far.value = 1 - 0.35 * go(t, 50.5, 1.4); }
  const open = (at) => (t > at && t < 50.8 ? 1 : 0); violet.userData.under.holes.value[0].set(5.5 + g, 0.5, open(26.55)); blue.userData.under.holes.value[0].set(-4.5 - g, 2.5, open(44.75));
}

// ---------------------------------------------------------------- words and lines over the picture
const items = [];
const element = (cls, html = "", tag = "div") => { const e = document.createElement(tag); e.className = cls; e.innerHTML = html; hud.append(e); return e; };
const show = (e, x, y, o, more = "") => { e.style.opacity = o; e.style.visibility = o > 0.002 ? "" : "hidden"; e.style.transform = `translate(${x}px, ${y}px) ${more}`; };
/** Words that rise one after another. A part in *stars* is violet. */
function words(cls, text, x, y, from, to, { step = 0.055, rise = 26 } = {}) {
  const e = element(cls, text.split("\n").map((line) => `<span class="line">${line.split(/(\*[^*]+\*)/).filter(Boolean).map((part) => { const strong = part[0] === "*", inner = part.replaceAll("*", "").split(/(?<= )/).map((w) => `<span class="w">${w}</span>`).join(""); return strong ? `<em>${inner}</em>` : inner; }).join("")}</span>`).join("")), all = [...e.querySelectorAll(".w")];
  items.push((t) => { const on = t > from - 0.05 && t < to + 0.05; show(e, x, y, on ? 1 - go(t, to - 0.3, 0.3, "soft") : 0); if (on) all.forEach((w, i) => { const u = go(t, from + i * step, 0.62, "end"); w.style.opacity = u; w.style.transform = `translateY(${(1 - u) * rise}px)`; }); });
  return e;
}
const wires = document.createElementNS("http://www.w3.org/2000/svg", "svg"); wires.setAttribute("class", "wires"); hud.append(wires);
const line = (color) => { const p = document.createElementNS("http://www.w3.org/2000/svg", "path"); p.setAttribute("fill", "none"); p.setAttribute("stroke", color); p.setAttribute("stroke-width", "2"); p.setAttribute("stroke-linecap", "round"); const c = document.createElementNS("http://www.w3.org/2000/svg", "circle"); c.setAttribute("r", "5"); c.setAttribute("fill", color); wires.append(p, c); return (a, b, u, o) => { const m = mix(a[0], b[0], 0.45), long = Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]); p.setAttribute("d", `M${a[0]} ${a[1]}L${m} ${a[1]}L${mix(a[0], b[0], 0.62)} ${b[1]}L${b[0]} ${b[1]}`); p.setAttribute("stroke-dasharray", `${long * 1.2 * u} ${long * 3}`); p.setAttribute("opacity", o * 0.9); c.setAttribute("cx", a[0]); c.setAttribute("cy", a[1]); c.setAttribute("opacity", o); }; };
const screen = (v) => { const p = v.clone().project(camera); return [(p.x + 1) / 2 * W, (1 - p.y) / 2 * H]; };
/** A point of the page, given in its pixels, on the panel that shows it. */
const onPanel = (p, px, py) => p.localToWorld(new THREE.Vector3((px - 640) * PX, (400 - py) * PX, 0.02));
/** A label at the side, tied to a point in the scene. */
function note(html, from, to, anchor, [x, y], { color = "#a794ff", side = "left", cls = "" } = {}) {
  const e = element(`note ${cls}`, html), draw = line(color);
  items.push((t) => { const o = there(t, from, to, 0.3, 0.3), u = go(t, from + 0.12, 0.6, "end"); show(e, x + (side === "left" ? 1 : -1) * 22 * (1 - u), y, o * u); if (o <= 0.002) return draw([0, 0], [0, 0], 0, 0); const h = e.offsetHeight, w = e.offsetWidth; draw(screen(anchor(t)), [side === "left" ? x : x + w, y + h / 2], go(t, from, 0.5), o); });
}
/** A label that hangs over something that moves. */
function tag(html, from, to, anchor, color, up = 120, aside = 0) {
  const e = element("note tag", html), draw = line(color);
  items.push((t) => { const o = there(t, from, to, 0.25, 0.3); show(e, 0, 0, 0); if (o <= 0.002) return draw([0, 0], [0, 0], 0, 0); const [x, y] = screen(anchor(t)), u = go(t, from, 0.5, "end"), w = e.offsetWidth, h = e.offsetHeight; show(e, x - w / 2 + aside, y - up - h + 16 * (1 - u), o * u); draw([x, y], [x, y - up], 1, 0); wires.lastChild.setAttribute("opacity", 0); });
}
const V = (x, y, z) => new THREE.Vector3(x, y, z);

// opening
for (const [text, from, to] of [["Got test\nQMS?", 0.45, 2.1], ["Take it to\n*Sepolia.*", 2.05, 3.8]]) Object.assign(words("big", text, 1172, 400, from, to, { rise: 44 }).style, { textAlign: "left", width: "auto", fontSize: "128px" });
const logo = element("logo", '<img src="/logo.svg" alt=""><span>Quoridge</span>'), name = logo.lastChild;
const veil = element("", ""); veil.style.cssText = "width:1500px;height:760px;background:radial-gradient(closest-side, rgb(12 9 26 / .96), rgb(12 9 26 / .75) 45%, transparent)"; hud.insertBefore(veil, logo);
items.push((t) => {
  const on = go(t, 4.0, 0.55, "end"), fly = go(t, 6.5, 0.95), w = logo.offsetWidth, h = logo.offsetHeight;
  // It ends exactly on the wordmark of the real bar, on a page that is 1.5 times as large here. There the mark is 30 px high and the name 20 px, 11 px apart: the name shrinks a little more than the mark.
  const s = mix(1, 45 / 101.7, fly), end = t < 30, x0 = (W - w) / 2, y0 = 425;
  name.style.transform = end ? `translateX(${8.1 * fly}px) scale(${mix(1, 30 / 118 / (45 / 101.7), fly)})` : "";
  if (end) { show(logo, mix(x0, 99 * 1.5 - 0.7, fly), mix(y0 + 26 * (1 - on), 52 * 1.5 - 1 - h * s / 2, fly), on * (1 - go(t, 7.42, 0.2, "soft")) * (t >= 4 ? 1 : 0), `scale(${s * mix(0.94, 1, on)})`); show(veil, 210, 200, there(t, 4.0, 7.2, 0.3, 0.7)); }
  else { const e = go(t, 52, 0.6, "end"); show(logo, x0, 268 + 30 * (1 - e), e * (1 - go(t, 59.2, 0.6, "soft")), `scale(1)`); show(veil, 210, 130, go(t, 51.8, 0.8, "soft")); }
});
const strip = element("", '<img src="/footage/strip/strip.png" alt="" style="display:block;width:1920px;height:66px">'); // the bottom of the window, there as long as the page stands
items.push((t) => show(strip, 0, 1014 + 80 * go(t, 8.5, 0.6, "start"), go(t, 7.1, 0.5, "soft") * (t < 9.2 ? 1 : 0)));
words("sub centre", "A test bridge between QMS Testnet and Sepolia", 0, 592, 4.6, 6.55).style.fontSize = "33px";

// the steps along the top
const names = ["Connect", "Choose", "Amount", "Bridge", "Verify"], when = [10.1, 13.3, 17.5, 22.1, 38.2, 43.9];
const rail = element("rail", names.map((n, i) => `<div class="step"><i></i><b>${i + 1}</b><span>${n}</span></div>`).join("")), steps = [...rail.children].map((e) => ({ e, i: e.children[0], b: e.children[1] }));
items.push((t) => {
  const o = there(t, 9.95, 43.95, 0.5, 0.4); show(rail, 0, mix(-10, 34, go(t, 9.95, 0.6, "end")), o);
  steps.forEach((s, k) => { const now = there(t, when[k], when[k + 1], 0.25, 0.25), done = t >= when[k + 1]; s.i.style.transform = `scaleX(${clamp((t - when[k]) / (when[k + 1] - when[k]))})`; s.i.style.opacity = done ? 0.0 : now; s.e.style.color = now > 0.3 ? "#fff" : done ? "#cfcce6" : "#7f7aa3"; s.b.textContent = done ? "✓" : k + 1; s.b.style.background = done ? "#7a5cff" : now > 0.3 ? "rgb(255 255 255 / .2)" : "rgb(255 255 255 / .08)"; });
});

// what is done at each step, on the left
const say = (title, text, from, to, y = 430) => { words("mid", title, 96, y, from, to, { step: 0.05 }); words("sub", text, 98, y + 64 * title.split("\n").length + 20, from + 0.25, to, { step: 0.022, rise: 14 }); };
say("Connect\n*your wallet.*", "No account. No sign-up.", 10.3, 13.3); say("Choose\n*what to send.*", "QMS or SepoliaETH,\nin either direction.", 13.55, 17.45); say("See the fees\n*before you send.*", "Both are paid in QMS\nwhen you send from QMS.", 17.75, 22.1); say("Press Bridge.\n*Then confirm.*", "One transaction,\nsigned in your wallet.", 22.2, 24.1);
say("Check it\n*yourself.*", "Your browser verifies\nthe signatures again,\nwithout our servers.", 38.75, 43.75);
note("<strong>No test coins yet?</strong><span>Both faucets are in this menu</span>", 10.45, 13.0, () => onPanel(nav, 988, 74), [1500, 392]);
note("<strong>Pick QMS</strong><span>The coin of QMS Testnet</span>", 14.55, 16.0, () => onPanel(card, 872, 462), [1478, 560]);
note("<strong>Flip the direction</strong><span>From QMS Testnet to Sepolia</span>", 16.5, 17.6, () => onPanel(card, 857, 296), [1478, 380]);
note("<strong>1 QMS becomes 1 qQMS</strong><span>Always 1:1, no pool, no price</span>", 18.95, 22.2, () => onPanel(card, 868, 412), [1478, 372]);
note("<strong>Every fee is on the screen</strong><span>Network fee and delivery fee</span>", 19.35, 22.2, () => onPanel(card, 870, 486), [1478, 536]);
note("<strong>An estimate of the time</strong><span>This one took 38 seconds</span>", 19.75, 22.2, () => onPanel(card, 870, 524), [1478, 700]);

// on the way: title below, the real card and the real clock at the side
const tell = (title, text, from, to) => { words("mid", title, 96, 858, from, to, { step: 0.045 }); words("sub", text, 98, 940, from + 0.18, to, { step: 0.018, rise: 12 }); };
tell("Locked *on QMS Testnet.*", "Your QMS goes into the vault contract.", 26.35, 28.1); tell("Final *on QMS.*", "The bridge waits until QMS has finalized the block.", 28.2, 30.05); tell("Signed *twice.*", "Classical ECDSA and post-quantum ML-DSA-44. Both are required.", 30.2, 32.0); tell("Four checks. *All must pass.*", "Each one holds a part of the bridge.", 32.05, 36.4); tell("Minted *on Sepolia.*", "1 qQMS, backed by the QMS in the vault.", 36.55, 38.2);
const live = element("live", "", "canvas"); live.width = 432 * SCALE; live.height = 306 * SCALE; const pen = live.getContext("2d");
const clockBox = element("clock", "<strong></strong><span>real time</span>"), clockText = clockBox.firstChild;
items.push((t) => {
  const o = there(t, 26.2, 37.86, 0.45, 0.3), u = go(t, 26.2, 0.6, "end"); show(live, 1404 + 30 * (1 - u), 742, o);
  if (o > 0.002 && now.card) { const k = 432 / 500; pen.setTransform(1, 0, 0, 1, 0, 0); pen.clearRect(0, 0, live.width, live.height); pen.drawImage(now.card, 20 * 3, (223.3 - 80) * 3, 500 * 3, 353.5 * 3, 0, 0, 432 * SCALE, 353.5 * k * SCALE); }
  // Seconds since the block that holds the transfer, as recorded on both chains.
  const real = clamp(-5.5 + along(t, followAt) * 0.05, 0, 38); clockText.textContent = t >= 36.5 ? "38 s" : `${Math.floor(real)} s`; show(clockBox, 98, 150, o);
});
words("small", "Sped up. The transfer took 38 seconds from block to block.", 100, 254, 26.6, 38.1, { step: 0.01, rise: 6 });
tag("<strong>1 QMS</strong><span>locked</span>", 26.85, 28.3, () => V(5.5 + gap(now.t), 0, 0.5), "#a794ff", -10, -250);
tag("<strong>Finalized</strong><span>ML-DSA-44 and Ed25519</span>", 28.8, 30.15, () => V(3.2 + 4 + 2 * 1.85, 1.6, -4.2), "#a794ff", 44);
tag("<strong>2 of 3 ECDSA</strong><span>classical</span>", 30.45, 32.0, () => V(5.67, 1.4, -1.65), "#46a6ff", 70); tag("<strong>2 of 3 ML-DSA-44</strong><span>post-quantum</span>", 31.15, 32.15, () => V(4.55, 0.7, 2.65), "#7a5cff", -40, -190);
const CHECKS = [["2 of 3 ECDSA signatures", "2 of 3 ECDSA"], ["2 of 3 ML-DSA-44 signatures", "2 of 3 ML-DSA-44"], ["Below the daily limit", "Daily limit"], ["Emergency stop is off", "Emergency stop"]];
CHECKS.forEach(([, name], i) => tag(`<strong>${name}</strong>`, SPAN[i] - 0.05, SPAN[i] + 1.35, () => V(3 - 2 * i, 0, -1.5), "#a794ff", 96));
const list = element("checks", CHECKS.map(([text]) => `<div><svg viewBox="0 0 20 20"><circle cx="10" cy="10" r="9"/><path d="m6 10.3 2.7 2.7L14 7.6"/></svg>${text}</div>`).join("")), rows = [...list.children].map((e) => ({ e, c: e.querySelector("circle"), p: e.querySelector("path") }));
items.push((t) => { const o = there(t, 31.95, 37.9, 0.4, 0.3); show(list, 98, 318, o); rows.forEach((r, i) => { const u = go(t, SPAN[i], 0.3, "end"); r.e.style.color = u > 0.5 ? "#f4f3fb" : "#7f7aa3"; r.c.setAttribute("fill", u > 0.02 ? ["#46a6ff", "#7a5cff", "#7a5cff", "#7a5cff"][i] : "none"); r.c.setAttribute("stroke", u > 0.02 ? "none" : "#5d5685"); r.p.setAttribute("stroke-dashoffset", 14 * (1 - u)); }); });
note("<strong>2 classical signatures</strong><span>ECDSA, checked again</span>", 39.5, 43.7, () => onPanel(card, 850, 300), [1478, 330]); note("<strong>2 post-quantum signatures</strong><span>ML-DSA-44, checked again</span>", 40.0, 43.7, () => onPanel(card, 850, 354), [1478, 480]); note("<strong>Recorded on both chains</strong><span>Open either one from here</span>", 41.0, 43.7, () => onPanel(card, 862, 430), [1478, 630]);

// the other way, and the end
words("big", "Works *both ways.*", 0, 92, 44.75, 49.9).style.fontSize = "92px";
const mark = (size) => `<path transform="translate(${12 - size / 2} ${12 - size / 2}) scale(${size / 248.597})" d="${QMS_MARK}" fill="#7a5cff"/>`; // as on the site
const symbol = { qms: `<svg viewBox="0 0 24 24">${mark(19)}</svg>`, qqms: `<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="10.35" fill="#0c091a" stroke="#46a6ff" stroke-width="1.3"/>${mark(12.16)}</svg>`, eth: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="11" fill="#46a6ff"/><path d="M12 4.6 7.4 12.1 12 14.8l4.6-2.7zM7.4 13.6 12 19.6l4.6-6L12 16.3z" fill="#071426"/></svg>', qeth: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="11" fill="#7a5cff"/><path d="M12 4.6 7.4 12.1 12 14.8l4.6-2.7zM7.4 13.6 12 19.6l4.6-6L12 16.3z" fill="#fff"/></svg>' };
const both = '<svg class="way" viewBox="0 0 24 24" fill="none" stroke="#a794ff" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M4 9h15m0 0-4-4M20 15H5m0 0 4 4"/></svg>';
const pairs = element("pairs", `<div class="pair">${symbol.qms}QMS${both}${symbol.qqms}qQMS</div><div class="pair">${symbol.eth}SepoliaETH${both}${symbol.qeth}qETH</div>`);
items.push((t) => { const o = there(t, 44.9, 49.9, 0.4, 0.3); show(pairs, 0, 372 + 16 * (1 - go(t, 44.9, 0.6, "end")), o); });
const under = (html, x, from) => { const e = element("result", html); items.push((t) => show(e, x - e.offsetWidth / 2, 896 + 18 * (1 - go(t, from, 0.6, "end")), there(t, from, 49.9, 0.4, 0.3))); };
under("<strong>38 s</strong><span>1 QMS to 1 qQMS</span>", 372, 45.0); under("<strong>2 min 6 s</strong><span>0.1 SepoliaETH to 0.1 qETH</span>", 1548, 47.0);
words("small centre", "Two real testnet transfers from 22 December 2026", 0, 1022, 46.6, 49.8, { step: 0.01, rise: 6 });
words("big", "Make your *first transfer.*", 0, 432, 52.55, 59.6, { rise: 40 });
const url = element("url", "quoridge.xyz"); items.push((t) => { const u = go(t, 53.5, 0.6, "over"); show(url, (W - url.offsetWidth) / 2, 622, clamp(u) * (1 - go(t, 59.2, 0.6, "soft")), `scale(${mix(0.9, 1, u)})`); });
const calm = element("", ""); calm.style.cssText = "width:1000px;height:300px;background:radial-gradient(closest-side, rgb(12 9 26 / .94), rgb(12 9 26 / .82) 55%, transparent)"; items.push((t) => show(calm, 460, 738, go(t, 54.4, 0.6, "soft") * (1 - go(t, 59.2, 0.6, "soft"))));
words("sub centre", "Testnets only. Test coins have no real value.\nThe code is open source and has not been audited.", 0, 846, 54.6, 59.6, { step: 0.015, rise: 10 });
words("small", "A real transfer from 22 December 2026, replayed on quoridge.xyz", 98, 1022, 10.4, 25.6, { step: 0.01, rise: 6 }); words("small", "A real transfer from 22 December 2026, replayed on quoridge.xyz", 98, 1022, 38.9, 43.8, { step: 0.01, rise: 6 });

// the pointer
const pointer = element("", '<svg width="38" height="44" viewBox="0 0 19 22"><path d="M2 1.6v16.2l4.3-3.9 2.8 6.3 2.9-1.3-2.8-6.1 5.8-.5z" fill="#fff" stroke="#0c091a" stroke-width="1.3" stroke-linejoin="round"/></svg>'); const tap = element("", ""); tap.style.cssText = "width:76px;height:76px;border:3px solid #fff;border-radius:50%";
items.push((t) => {
  const f = along(t, formAt), track = take.form.track, i = Math.floor(clamp(f, 0, track.length - 1)), p = track[i].pointer, q = track[Math.min(i + 1, track.length - 1)].pointer, x = mix(p[0], q[0], f - i), y = mix(p[1], q[1], f - i);
  // From one panel to the next while the hand moves.
  const at = [[card, 0]], step = (panel, a, b) => { const u = ease.soft(clamp((f - a) / (b - a))); at.push([panel, u]); }; step(nav, 176, F.connect - 4); step(modal, F.connect + 20, F.wallet - 6); step(card, 352, F.list - 6);
  let s = screen(onPanel(card, x, y)); for (const [panel, u] of at.slice(1)) { const n = screen(onPanel(panel, x, y)); s = [mix(s[0], n[0], u), mix(s[1], n[1], u)]; }
  const o = there(t, 9.6, 23.4, 0.4, 0.4); let press = 0, age = 9; for (const c of take.form.clicks) { const d = (f - c) / 60; if (d >= -0.05 && d < 0.6) { press = Math.max(press, 1 - Math.abs(d) / 0.12); age = Math.max(0, d); } }
  show(pointer, s[0] - 4, s[1] - 3, o, `scale(${1 - 0.14 * clamp(press)})`); show(tap, s[0] - 38, s[1] - 38, o * (age < 0.5 ? 0.75 * (1 - age / 0.5) : 0), `scale(${mix(0.25, 1.15, ease.end(clamp(age / 0.5)))})`);
});

// ---------------------------------------------------------------- one picture
const now = { t: 0, card: null };
document.fonts.load("600 40px 'Instrument Sans'"); await document.fonts.ready; await Promise.all([...document.images].map((i) => i.decode()));
window.seek = async (t) => {
  now.t = t; const f = along(t, formAt), wants = [];
  const form = t < 26, frames = t >= 4 && form ? await Promise.all([picture("form", "card", f), t < 13.95 ? picture("form", "nav", Math.min(f, 379)) : null, t < 7 ? picture("form", "back", Math.min(f, 172)) : t < 10.6 ? picture("form", "back", 172) : null, t > 10.8 && t < 13.05 ? picture("form", "modal", clamp(f, F.connect + 6, F.connected + 26)) : null]) : !form ? [await picture("follow", "card", along(t, followAt))] : [];
  const [c, n, b, m] = frames; now.card = c; if (c) { card.userData.set(c); card.userData.fit(bounds.get(c)); } if (n) nav.userData.set(n); if (b && pageMap.image !== b) { pageMap.image = b; pageMap.needsUpdate = true; } if (m) modal.userData.set(m);
  if (t > 45.9) { const s = await picture("ethpass", "card", along(t, ethAt)); second.userData.set(s); second.userData.fit(bounds.get(s)); }
  keep.clear(); for (const x of [c, n, b, m]) if (x) keep.add(x);
  tiles(t); shoot({ scene, camera, floor, actors, light, pose, t, look, seed: Math.round(t * 60) });
  camera.updateMatrixWorld(); actors.updateMatrixWorld(true); for (const item of items) item(t);
  renderer.getContext().finish();
};
