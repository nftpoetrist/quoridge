// The camera of the film: every picture is the average of many, each taken a little later, from a slightly different place
// in the lens and with the light a little moved. That gives real motion blur, depth of field, soft shadows and smooth edges.
import * as THREE from "three";
import { UnrealBloomPass } from "three/addons/postprocessing/UnrealBloomPass.js";
import { FullScreenQuad } from "three/addons/postprocessing/Pass.js";

const halton = (i, b) => { let f = 1, r = 0; for (i += 1; i > 0; i = Math.floor(i / b)) { f /= b; r += f * (i % b); } return r; };
const vertex = "varying vec2 v; void main(){ v = uv; gl_Position = vec4(position.xy, 0., 1.); }";

export function lens(canvas, width, height, samples) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, preserveDrawingBuffer: true, powerPreference: "high-performance" });
  renderer.setPixelRatio(1); renderer.setSize(width, height, false);
  renderer.toneMapping = THREE.NoToneMapping; renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFShadowMap; renderer.autoClear = true;
  const target = (w, h, type = THREE.HalfFloatType, depth = true) => new THREE.WebGLRenderTarget(w, h, { type, depthBuffer: depth, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter });
  const single = target(width, height), sum = target(width, height, THREE.HalfFloatType, false), mirror = target(width >> 1, height >> 1);
  const bloom = new UnrealBloomPass(new THREE.Vector2(width / 2, height / 2), 0.32, 0.7, 1.02);
  const add = new FullScreenQuad(new THREE.ShaderMaterial({
    uniforms: { map: { value: single.texture }, weight: { value: 1 } }, vertexShader: vertex, depthTest: false, depthWrite: false, transparent: true,
    blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor, blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.OneFactor,
    fragmentShader: "varying vec2 v; uniform sampler2D map; uniform float weight; void main(){ gl_FragColor = vec4(min(texture2D(map, v).rgb, vec3(6.)) * weight, weight); }",
  }));
  const grade = new FullScreenQuad(new THREE.ShaderMaterial({
    uniforms: { map: { value: new URLSearchParams(location.search).get('show') === 'mirror' ? mirror.texture : sum.texture }, seed: { value: 0 }, light: { value: 1 }, edge: { value: 0.5 } }, vertexShader: vertex, depthTest: false, depthWrite: false,
    // Colours stay as they are up to 0.8 and bend softly above, so the site keeps its own colours. Grain hides steps in the dark.
    fragmentShader: `varying vec2 v; uniform sampler2D map; uniform float seed, light, edge;
      float dice(vec2 p){ vec3 q = fract(vec3(p.xyx) * .1031); q += dot(q, q.yzx + 33.33 + seed); return fract((q.x + q.y) * q.z); }
      void main(){
        vec3 c = texture2D(map, v).rgb;
        vec2 d = v - .5; c *= 1. - edge * smoothstep(.32, .95, length(d * vec2(1.05, .92)) * 1.25);
        c = mix(c, .8 + .2 * (1. - exp(-(c - .8) / .2)), step(.8, c)) * light;
        c = mix(c * 12.92, 1.055 * pow(max(c, 0.), vec3(1. / 2.4)) - .055, step(.0031308, c));
        c += (dice(gl_FragCoord.xy) + dice(gl_FragCoord.xy + 71.) - 1.) * .011;
        gl_FragColor = vec4(c, 1.);
      }`,
  }));
  const spots = Array.from({ length: samples }, (_, i) => {
    const r = Math.sqrt(halton(i, 2)), a = 2 * Math.PI * halton(i, 3);
    return { x: r * Math.cos(a), y: r * Math.sin(a), px: halton(i, 5) - 0.5, py: halton(i, 7) - 0.5, when: (halton(i, 2) + 0.5 / samples) % 1 - 0.5, lx: halton(i, 7) - 0.5, ly: halton(i, 3) - 0.5 };
  });
  const above = [new THREE.Plane(new THREE.Vector3(0, -1, 0), 0.02)]; // what is under the floor is not reflected in it
  const right = new THREE.Vector3(), up = new THREE.Vector3(), home = new THREE.Vector3();

  /** pose(t) puts everything in its place; look() says focus distance, aperture and light. */
  function shoot({ scene, camera, floor, actors, light, pose, t, shutter = 0.5 / 60, look, seed }) {
    renderer.setRenderTarget(sum); renderer.setClearColor(0, 0); renderer.clear();
    for (const s of spots) {
      pose(t + s.when * shutter * 2);
      const { focus, aperture, bg } = look;
      camera.updateMatrixWorld(); camera.updateProjectionMatrix();
      right.setFromMatrixColumn(camera.matrixWorld, 0); up.setFromMatrixColumn(camera.matrixWorld, 1);
      home.copy(camera.position);
      const dx = s.x * aperture, dy = s.y * aperture, p = camera.projectionMatrix.elements;
      camera.position.addScaledVector(right, dx).addScaledVector(up, dy); camera.updateMatrixWorld();
      p[8] += -p[0] * dx / focus + s.px * 2 / width; p[9] += -p[5] * dy / focus + s.py * 2 / height;
      camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
      light.position.copy(light.userData.at).add(new THREE.Vector3(s.lx * 5, 0, s.ly * 5));
      renderer.setClearColor(bg, 1);
      if (floor.visible) { // what the floor reflects: the same things upside down, seen by the same camera
        floor.visible = false; actors.scale.y = -1; actors.updateMatrixWorld(true); const shadows = renderer.shadowMap.autoUpdate; renderer.shadowMap.autoUpdate = false;
        renderer.setClearColor(0, 0); renderer.setRenderTarget(mirror); renderer.clear(); const back = scene.background; scene.background = null; renderer.clippingPlanes = above; renderer.render(scene, camera); renderer.clippingPlanes = []; scene.background = back;
        renderer.shadowMap.autoUpdate = shadows; floor.visible = true; actors.scale.y = 1; actors.updateMatrixWorld(true); renderer.setClearColor(bg, 1);
      }
      renderer.setRenderTarget(single); renderer.clear(); renderer.render(scene, camera);
      renderer.setRenderTarget(sum); renderer.autoClear = false; add.material.uniforms.weight.value = 1 / samples; add.render(renderer); renderer.autoClear = true;
      camera.position.copy(home);
    }
    pose(t); camera.updateMatrixWorld(); camera.updateProjectionMatrix();
    renderer.autoClear = false; bloom.strength = look.bloom ?? 0.3; bloom.render(renderer, null, sum, 0, false);
    grade.material.uniforms.seed.value = seed % 97 / 9.7; grade.material.uniforms.light.value = look.light; grade.material.uniforms.edge.value = look.edge ?? 0.5;
    renderer.setRenderTarget(null); grade.render(renderer); renderer.autoClear = true;
  }
  return { renderer, shoot, mirror };
}
