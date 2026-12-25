// What stands in the scene: the two lands made of tiles, coins, panels with the site on them, the spans of the bridge.
import * as THREE from "three";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import { SVGLoader } from "three/addons/loaders/SVGLoader.js";

export const BLUE = 0x46a6ff, VIOLET = 0x7a5cff, BG = 0x0c091a;
const color = (hex) => new THREE.Color(hex);

/** Soft boxes in a dark studio, only to be reflected. */
export function studio(renderer) {
  const room = new THREE.Scene(); room.background = color(0x05040b);
  const box = (w, h, x, y, z, hex, power) => { const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ color: color(hex).multiplyScalar(power), side: THREE.DoubleSide })); m.position.set(x, y, z); m.lookAt(0, 0, 0); room.add(m); };
  box(9, 3, 0, 9, 3, 0xffffff, 7); box(2, 9, -9, 3, 2, 0x7cc0ff, 5); box(2, 9, 9, 3, 2, 0xa48cff, 5); box(10, 1, 0, 3, -10, 0xc9bcff, 3); box(5, 0.7, 2, 1.5, 9, 0xffffff, 3);
  const maker = new THREE.PMREMGenerator(renderer), { texture } = maker.fromScene(room, 0.03); maker.dispose();
  return texture;
}

/** One land: tiles of one unit with light under them. `glow` and `lift` are set per tile. */
export function land(side, mirror) {
  const X = 24, FROM = -30, ROWS = 46, group = new THREE.Group(), count = X * ROWS, sign = side === "blue" ? -1 : 1, tint = color(side === "blue" ? BLUE : VIOLET);
  const geometry = new RoundedBoxGeometry(0.965, 0.5, 0.965, 3, 0.07), glow = new THREE.InstancedBufferAttribute(new Float32Array(count), 1);
  geometry.setAttribute("glow", glow);
  const material = new THREE.MeshStandardMaterial({ color: color(BG).lerp(tint, 0.09), roughness: 0.4, metalness: 0.3, envMapIntensity: 0.13 });
  const shared = { mirror: { value: mirror.texture }, tint: { value: tint }, size: { value: new THREE.Vector2() }, shine: { value: 0.5 }, far: { value: 1 }, back: { value: color(BG) } };
  material.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, shared);
    s.vertexShader = s.vertexShader.replace("#include <common>", "#include <common>\nattribute float glow; varying float vGlow; varying vec3 vAt; varying vec3 vUp;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvGlow = glow; vUp = normal; vAt = (modelMatrix * instanceMatrix * vec4(position, 1.)).xyz;");
    s.fragmentShader = s.fragmentShader.replace("#include <common>", "#include <common>\nuniform sampler2D mirror; uniform vec3 tint, back; uniform vec2 size; uniform float shine, far; varying float vGlow; varying vec3 vAt; varying vec3 vUp;")
      .replace("#include <opaque_fragment>", `
        float top = smoothstep(.7, 1., vUp.y);
        outgoingLight += tint * vGlow * (.16 + .5 * (1. - top));
        vec2 at = gl_FragCoord.xy / size;
        float slope = pow(1. - clamp(dot(normalize(cameraPosition - vAt), vec3(0., 1., 0.)), 0., 1.), 2.);
        vec4 seen = texture2D(mirror, at + normal.xy * 0.);
        outgoingLight += seen.rgb * top * (.10 + .62 * slope) * shine;
        float gone = smoothstep(9., 27., length(vAt.xz * vec2(.85, 1.))) * far;
        outgoingLight = mix(outgoingLight, back, gone);
        #include <opaque_fragment>`);
  };
  const tiles = new THREE.InstancedMesh(geometry, material, count); tiles.receiveShadow = true; tiles.frustumCulled = false;
  const under = new THREE.Mesh(new THREE.PlaneGeometry(X, ROWS), new THREE.ShaderMaterial({
    uniforms: { tint: { value: tint }, power: { value: 1 }, back: shared.back, holes: { value: [new THREE.Vector3(), new THREE.Vector3()] } }, vertexShader: "varying vec3 at; void main(){ at = (modelMatrix * vec4(position, 1.)).xyz; gl_Position = projectionMatrix * viewMatrix * vec4(at, 1.); }",
    fragmentShader: "varying vec3 at; uniform vec3 tint, back; uniform float power; uniform vec3 holes[2]; void main(){ for (int i = 0; i < 2; i++) if (holes[i].z > 0. && abs(at.x - holes[i].x) < 1.5 && abs(at.z - holes[i].y) < 1.5) discard; float gone = smoothstep(7., 24., length(at.xz * vec2(.85, 1.))); gl_FragColor = vec4(mix(back + tint * power * .62, back, gone), 1.); }",
  }));
  under.rotation.x = -Math.PI / 2; under.position.set(sign * X / 2, -0.17, FROM + ROWS / 2 - 0.5);
  group.add(tiles, under);
  const m = new THREE.Matrix4(), cells = Array.from({ length: count }, (_, i) => ({ x: sign * ((i % X) + 0.5), z: FROM + Math.floor(i / X) }));
  /** rule(x, z) gives { lift, glow } for a tile. */
  group.userData.shape = (rule) => {
    cells.forEach((c, i) => { const { lift = 0, glow: g = 0, size = 1 } = rule(c.x, c.z); m.makeScale(size, size, size); m.setPosition(c.x, lift - 0.25 * size, c.z); tiles.setMatrixAt(i, m); glow.array[i] = g; });
    tiles.instanceMatrix.needsUpdate = true; glow.needsUpdate = true;
  };
  group.userData.shared = shared; group.userData.under = under.material.uniforms;
  return group;
}

/** The official QMS mark, as it is on https://qms.finance/icon.svg: shape and colour (#7a5cff) stay as they are. */
export const QMS_MARK = "M111.869 19.8867C111.869 21.2596 112.982 22.3719 114.354 22.3721H134.241C135.614 22.3721 136.729 21.2597 136.729 19.8867V0H243.624C246.37 0 248.596 2.225 248.597 4.9707V111.865H228.708C227.335 111.866 226.223 112.978 226.223 114.351V134.237C226.223 135.61 227.335 136.722 228.708 136.723H248.597V243.623C248.596 246.369 246.37 248.595 243.624 248.595H4.97266C2.22709 248.595 0.000348202 246.369 0 243.623V136.725H19.8877C21.2605 136.725 22.3749 135.612 22.375 134.239V114.352C22.3748 112.979 21.2605 111.865 19.8877 111.865H0V4.9707C0.000245447 2.22509 2.22703 0.000155267 4.97266 0H111.869V19.8867ZM114.354 226.217C112.982 226.217 111.869 227.329 111.869 228.702V248.59H136.729V228.702C136.728 227.329 135.614 226.217 134.241 226.217H114.354ZM54.4922 56.918V191.688H194.104V56.918H54.4922Z";
/** The file draws the notch at the bottom as a hole that ends 0.005 units above the edge, which looks open. Cut out of the outline it is open in 3D too. */
const QMS_SOLID = QMS_MARK.replace("M114.354 226.217C112.982 226.217 111.869 227.329 111.869 228.702V248.59H136.729V228.702C136.728 227.329 135.614 226.217 134.241 226.217H114.354Z", "").replace("H4.97266C2.22709", "H136.729V228.702C136.728 227.329 135.614 226.217 134.241 226.217H114.354C112.982 226.217 111.869 227.329 111.869 228.702V248.595H4.97266C2.22709");
const ink = {
  qms: () => new SVGLoader().parse(`<svg xmlns="http://www.w3.org/2000/svg"><path d="${QMS_SOLID}"/></svg>`).paths.flatMap((path) => path.toShapes()).map((shape) => {
    const g = new THREE.ExtrudeGeometry(shape, { depth: 9, bevelEnabled: true, bevelThickness: 2.2, bevelSize: 1.6, bevelOffset: -1.6, bevelSegments: 4, curveSegments: 10 }), k = 11.9 / 248.597;
    g.translate(-248.597 / 2, -248.595 / 2, 0); g.rotateX(Math.PI); g.scale(k, k, k); g.computeBoundingBox(); g.translate(0, 0, 0.7 - g.boundingBox.min.z); return g; // SVG counts y downwards
  }),
  eth: () => [[[12, 4.6], [7.4, 12.1], [12, 14.8], [16.6, 12.1]], [[7.4, 13.6], [12, 19.6], [16.6, 13.6], [12, 16.3]]].map((points) => {
    const shape = new THREE.Shape(points.map(([x, y]) => new THREE.Vector2((x - 12) * 1.04, (12 - y) * 1.04)));
    const g = new THREE.ExtrudeGeometry(shape, { depth: 0.35, bevelEnabled: true, bevelThickness: 0.22, bevelSize: 0.16, bevelOffset: -0.16, bevelSegments: 4 }); g.translate(0, 0, 0.7); return g;
  }),
};
/** A coin with the drawing the site uses for the asset. Radius 1. The QMS mark stands on a dark face, as on QMS's own site; the rim has the colour of the network. */
export function coin(face, hex, inkHex) {
  const dark = face === "qms";
  const group = new THREE.Group(), body = dark ? new THREE.MeshPhysicalMaterial({ color: color(BG).multiplyScalar(1.6), metalness: 0.1, roughness: 0.5, clearcoat: 0.22, clearcoatRoughness: 0.3, envMapIntensity: 0.3 }) : new THREE.MeshPhysicalMaterial({ color: color(hex), metalness: 0.62, roughness: 0.27, clearcoat: 0.9, clearcoatRoughness: 0.14, envMapIntensity: 1.25 });
  const edge = new THREE.MeshPhysicalMaterial({ color: color(hex).multiplyScalar(0.72), metalness: 0.85, roughness: 0.3, envMapIntensity: 1.3 });
  const rim = new THREE.MeshPhysicalMaterial({ color: color(hex), metalness: 0.7, roughness: 0.25, clearcoat: 0.9, clearcoatRoughness: 0.14, envMapIntensity: 1.25 });
  const print = dark ? new THREE.MeshPhysicalMaterial({ color: color(inkHex).multiplyScalar(0.4), emissive: color(inkHex), emissiveIntensity: 0.8, metalness: 0, roughness: 0.4, clearcoat: 0.35, clearcoatRoughness: 0.2, envMapIntensity: 0.4 }) : new THREE.MeshPhysicalMaterial({ color: color(inkHex), metalness: 0.15, roughness: 0.24, clearcoat: 1, clearcoatRoughness: 0.1, envMapIntensity: 1 });
  const profile = [[0, 0.72], [9.1, 0.72], [9.35, 0.8], [9.55, 1.15], [9.85, 1.3], [10.6, 1.3], [10.9, 1.12], [10.95, 0.85]].map(([x, y]) => new THREE.Vector2(x, y));
  for (const flip of [1, -1]) {
    const half = new THREE.Group(), disc = new THREE.Mesh(new THREE.LatheGeometry(profile.slice().reverse(), 160), body); disc.rotation.x = Math.PI / 2; half.add(disc);
    if (dark) { const lip = new THREE.Mesh(new THREE.TorusGeometry(10.2, 0.62, 24, 160), rim); lip.position.z = 1.0; half.add(lip); }
    for (const g of ink[face]()) half.add(new THREE.Mesh(g, print));
    if (flip < 0) half.rotation.y = Math.PI; group.add(half);
  }
  if (dark) { // only the ribbed side, so that its ends do not cover the face
    const side = new THREE.CylinderGeometry(10.95, 10.95, 1.7, 600, 1, true), at = side.attributes.position;
    for (let i = 0; i < at.count; i++) { const k = i % 601 % 4 < 2 ? 1 : 10.75 / 10.95; at.setX(i, at.getX(i) * k); at.setZ(i, at.getZ(i) * k); }
    const ribs = side.toNonIndexed(); ribs.computeVertexNormals(); ribs.rotateX(Math.PI / 2); group.add(new THREE.Mesh(ribs, edge));
  } else {
    const teeth = new THREE.Shape(), n = 150;
    for (let i = 0; i <= n * 4; i++) { const a = i / (n * 4) * 2 * Math.PI, r = 10.95 - (i % 4 < 2 ? 0 : 0.2); teeth[i ? "lineTo" : "moveTo"](Math.cos(a) * r, Math.sin(a) * r); }
    const band = new THREE.Mesh(new THREE.ExtrudeGeometry(teeth, { depth: 1.7, bevelEnabled: false }), edge); band.position.z = -0.85; group.add(band);
  }
  group.scale.setScalar(1 / 11); group.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
  const holder = new THREE.Group(); holder.add(group); holder.userData.materials = [body, edge, print, rim]; return holder;
}

export const PX = 1 / 64; // one tile of the site is 64 pixels, and one unit here
function rounded(w, h, r) { const s = new THREE.Shape(), x = -w / 2, y = -h / 2; s.moveTo(x + r, y); s.lineTo(x + w - r, y); s.absarc(x + w - r, y + r, r, -Math.PI / 2, 0); s.lineTo(x + w, y + h - r); s.absarc(x + w - r, y + h - r, r, 0, Math.PI / 2); s.lineTo(x + r, y + h); s.absarc(x + r, y + h - r, r, Math.PI / 2, Math.PI); s.lineTo(x, y + r); s.absarc(x + r, y + r, r, Math.PI, 1.5 * Math.PI); return s; }

/** A slab of glass with a layer of the site on its front. `clip` is where the layer was on the page. */
export function panel(renderer, clip, radius, thick = 0.16) {
  const group = new THREE.Group(), texture = new THREE.Texture(); texture.colorSpace = THREE.SRGBColorSpace; texture.anisotropy = 16; texture.generateMipmaps = true; texture.minFilter = THREE.LinearMipmapLinearFilter; texture.premultiplyAlpha = false; texture.flipY = false;
  const front = new THREE.Mesh(new THREE.PlaneGeometry(clip.width * PX, clip.height * PX), new THREE.MeshBasicMaterial({ map: texture, transparent: true, premultipliedAlpha: true, blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor, toneMapped: false }));
  const uv = front.geometry.attributes.uv; for (let i = 0; i < uv.count; i++) uv.setY(i, 1 - uv.getY(i));
  front.position.set((clip.x + clip.width / 2 - 640) * PX, (400 - clip.y - clip.height / 2) * PX, 0.012); front.renderOrder = 5;
  const glass = new THREE.MeshPhysicalMaterial({ color: 0x2b2358, metalness: 0.1, roughness: 0.2, clearcoat: 1, clearcoatRoughness: 0.15, envMapIntensity: 1.1 });
  const slab = new THREE.Mesh(new THREE.BufferGeometry(), glass); slab.castShadow = true; group.add(slab, front);
  const shapes = new Map();
  group.userData.fit = ([x, y, w, h]) => {
    const key = `${w | 0} ${h | 0}`;
    if (!shapes.has(key)) shapes.set(key, new THREE.ExtrudeGeometry(rounded(w * PX - 0.012, h * PX - 0.012, radius * PX), { depth: thick, bevelEnabled: true, bevelThickness: 0.012, bevelSize: 0.01, bevelSegments: 2, curveSegments: 24 }));
    slab.geometry = shapes.get(key); slab.position.set((x + w / 2 - 640) * PX, (400 - y - h / 2) * PX, -thick - 0.014);
  };
  group.userData.set = (bitmap) => { if (texture.image === bitmap) return; if (texture.image && (texture.image.width !== bitmap.width || texture.image.height !== bitmap.height)) texture.dispose(); texture.image = bitmap; texture.needsUpdate = true; };
  group.userData.fade = (a) => { front.material.color.setScalar(a); front.material.opacity = a; glass.transparent = a < 0.999; glass.opacity = a; group.visible = a > 0.003; slab.castShadow = a > 0.5; };
  group.userData.front = front; group.userData.slab = slab;
  return group;
}

/** A span of the bridge: two rails and a deck of tiles. */
export function span(hex) {
  const group = new THREE.Group(), deck = new THREE.MeshPhysicalMaterial({ color: color(BG).lerp(color(hex), 0.2), metalness: 0.45, roughness: 0.3, clearcoat: 0.6, envMapIntensity: 0.9 });
  const lit = new THREE.MeshBasicMaterial({ color: color(hex) });
  for (const x of [-0.5, 0.5]) for (const z of [-1, 0, 1]) { const m = new THREE.Mesh(new RoundedBoxGeometry(0.965, 0.26, 0.965, 3, 0.06), deck); m.position.set(x, -0.13, z); m.castShadow = m.receiveShadow = true; group.add(m); }
  for (const z of [-1.52, 1.52]) { const m = new THREE.Mesh(new RoundedBoxGeometry(1.94, 0.05, 0.05, 2, 0.02), lit); m.position.set(0, 0.02, z); group.add(m); }
  const glow = new THREE.Mesh(new THREE.PlaneGeometry(1.95, 2.95), new THREE.MeshBasicMaterial({ color: color(hex) })); glow.rotation.x = -Math.PI / 2; glow.position.y = -0.2; group.add(glow);
  group.userData = { lit, deck, glow: glow.material, tint: color(hex) }; return group;
}

/** A signer: a post that lights up when it has signed. */
export function signer(hex) {
  const group = new THREE.Group(), post = new THREE.Mesh(new RoundedBoxGeometry(0.42, 1.3, 0.42, 4, 0.1), new THREE.MeshPhysicalMaterial({ color: color(BG).lerp(color(hex), 0.22), metalness: 0.4, roughness: 0.28, clearcoat: 1, envMapIntensity: 1.1 }));
  post.position.y = 0.65; post.castShadow = true;
  const cap = new THREE.Mesh(new RoundedBoxGeometry(0.26, 0.26, 0.02, 3, 0.01), new THREE.MeshBasicMaterial({ color: color(hex) })); cap.position.set(0, 0.98, 0.215);
  group.add(post, cap); group.userData = { lit: cap.material, tint: color(hex) }; return group;
}
/** A QMS block: a slab with a lattice of its own. */
export function block(seed) {
  const group = new THREE.Group(), body = new THREE.MeshPhysicalMaterial({ color: color(BG).lerp(color(VIOLET), 0.24), metalness: 0.35, roughness: 0.3, clearcoat: 1, envMapIntensity: 1 });
  const m = new THREE.Mesh(new RoundedBoxGeometry(1.5, 1.5, 0.5, 4, 0.16), body); m.castShadow = true; group.add(m);
  const lit = new THREE.MeshBasicMaterial({ color: color(VIOLET) });
  for (let i = 0; i < 16; i++) { const big = Math.sin(seed * 91.7 + i * 47.3) > 0.1; const d = new THREE.Mesh(new THREE.CircleGeometry(big ? 0.088 : 0.045, 24), lit); d.position.set((i % 4 - 1.5) * 0.3, (1.5 - (i >> 2)) * 0.3, 0.253); group.add(d); }
  group.userData = { lit, tint: color(VIOLET) }; return group;
}
