// Delaware crash story · chapter 1 (night road) → chapter 3 (3D state map)
// Units: kilometres. x = east, z = south, y = up. Land surface at y = 0.
import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { loadWorld } from './world.js';
import { initTune } from './tune.js';
// Scene units are km: three clamps light falloff at max(d^decay, 0.01), which flattens every local light at this scale.
// Horizon-glow fog: far geometry fades into the same sodium glow the sky has at the horizon, so ground and sky meet with no seam.
// HGLOW(h) must match the sky shader below.
const HGLOW = `vec3 HGLOW(float h){ return uHaze * (h > 0. ? exp(-h * 18.) : exp(h * 55.)); }`;
const HAZE = { value: new THREE.Color(.084, .035, .0175) };   // horizon glow colour, shared by the sky and every fogged material
THREE.ShaderChunk.fog_pars_vertex += '\n#ifdef USE_FOG\n varying vec3 vFogDir;\n#endif';
THREE.ShaderChunk.fog_vertex += '\n#ifdef USE_FOG\n vFogDir = transpose(mat3(viewMatrix)) * mvPosition.xyz;\n#endif';
THREE.ShaderChunk.fog_pars_fragment += `\n#ifdef USE_FOG\n varying vec3 vFogDir; uniform vec3 uHaze; ${HGLOW}\n#endif`;
THREE.ShaderChunk.fog_fragment = THREE.ShaderChunk.fog_fragment.replace('mix( gl_FragColor.rgb, fogColor, fogFactor )', 'mix( gl_FragColor.rgb, fogColor + HGLOW(normalize(vFogDir).y), fogFactor )');
THREE.ShaderChunk.lights_pars_begin = THREE.ShaderChunk.lights_pars_begin.replace('max( pow( lightDistance, decayExponent ), 0.01 )', 'max( pow( lightDistance, decayExponent ), 1e-9 )');

const REDUCED = matchMedia('(prefers-reduced-motion: reduce)').matches;
const WIPE_T = +(new URLSearchParams(location.search).get('wt') ?? -1);   // debug: freeze the wiper clock
const CAB = new URLSearchParams(location.search).get('cab') !== '0';   // driver's-seat view (screen-space cockpit pass)
const $ = (s, r = document) => r.querySelector(s);
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const lerp = (a, b, t) => a + (b - a) * t;
const smooth = (a, b, v) => { const t = clamp((v - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const easeIO = t => (t < .5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

// ---------- renderer ----------
const canvas = $('#scene');
let renderer;
try {
  renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
} catch (e) { console.warn('WebGL unavailable, poster fallback', e); }
if (renderer) start(); else initDomOnly();

async function start() {
  document.body.classList.replace('no-webgl', 'webgl');
  renderer.setPixelRatio(Math.min(devicePixelRatio, 1.75));
  renderer.setSize(innerWidth, innerHeight);
  renderer.toneMapping = THREE.AgXToneMapping;
  renderer.toneMappingExposure = 1.35;

  const data = await (await fetch('data/scene.json')).json();

  const scene = new THREE.Scene();
  const FOG_COL = new THREE.Color(0x0b1228);
  scene.background = new THREE.Color(0x04060d);
  scene.fog = new THREE.FogExp2(FOG_COL, 1.2);
  const camera = new THREE.PerspectiveCamera(48, innerWidth / innerHeight, 0.0002, 30);

  // ---------- lights ----------
  const hemi = new THREE.HemisphereLight(0x2a3d7a, 0x020308, 0.7); scene.add(hemi);
  const moon = new THREE.DirectionalLight(0x8ca9e8, 0.6); moon.position.set(-60, 120, -40); scene.add(moon);

  // ---------- sky dome (follows camera) ----------
  const sky = new THREE.Mesh(new THREE.SphereGeometry(1, 32, 16), new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false, depthTest: false, fog: false,
    uniforms: { uCity: { value: 1 }, uFog: { value: FOG_COL }, uBelow: { value: 1 }, uHorK: { value: 1 }, uSoft: { value: .02 }, uHaze: HAZE, uZen: { value: new THREE.Color(.004, .006, .014) } },
    vertexShader: `varying vec3 vD; void main(){ vD = normalize(position); vec4 p = projectionMatrix * modelViewMatrix * vec4(position,1.); gl_Position = p.xyww; }`,
    fragmentShader: `varying vec3 vD; uniform float uCity, uBelow, uHorK, uSoft; uniform vec3 uFog, uHaze, uZen;
      float h21x(vec2 p){ return fract(sin(dot(p, vec2(127.1,311.7)))*43758.5453); }
      ${HGLOW}
      void main(){
        float h = vD.y;
        vec3 zen = uZen, hor = uFog * uHorK;
        vec3 c = mix(hor, zen, smoothstep(0., .42, h));
        // faint sodium glow from Dover. At ground level it hugs the treeline; from the air it lifts off the horizon
        // and starts from the fog colour, so the far ground (fully fogged) meets the sky with no seam.
        c = (h > 0. ? c : uFog * uBelow) + HGLOW(h) * (h > 0. ? mix(1., uCity, smoothstep(0., .3, h)) : 1.);
        gl_FragColor = vec4(c, 1.);
      }`
  }));
  sky.renderOrder = -10; sky.frustumCulled = false; scene.add(sky);

  // environment: the sky itself, so the wet asphalt reflects the horizon glow
  { const envScene = new THREE.Scene(); const es = sky.clone(); es.material = sky.material; es.scale.setScalar(10); envScene.add(es);
    const pm = new THREE.PMREMGenerator(renderer); scene.environment = pm.fromScene(envScene, 0, .1, 100).texture; scene.environmentIntensity = 1.4; }

  // ---------- map: Delaware flat in its real surroundings (water, neighbouring land, DE land, county lines)
  const MAP = await (await fetch('data/map.json')).json();
  const flat = (rings, y) => { const g = new THREE.ShapeGeometry(rings.map(r => new THREE.Shape(r.map(([x, z]) => new THREE.Vector2(x, -z)))), 1);
    g.rotateX(-Math.PI / 2); g.translate(0, y, 0); return g; };
  const slab = new THREE.Mesh(flat(data.outline, -.002), new THREE.MeshBasicMaterial({ color: 0x0a0f1f }));   // 2 m under the baked road, no polygon offset (it pushed the land behind the water at map tilts)
  scene.add(slab);
  const WATER = 0x03060e, LAND_LO = new THREE.Color(0x070b17), LAND_HI = new THREE.Color(0x1d2a56), NB_LO = new THREE.Color(0x04070f), NB_HI = new THREE.Color(0x0c1330), WATER_C = new THREE.Color(WATER);
  // the surroundings melt into the water away from Delaware, so no clip edge or box ever shows
  const edgeFade = mat => { mat.onBeforeCompile = sh => {
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec2 vEW;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvEW = (modelMatrix * vec4(position, 1.)).xz;');
    sh.uniforms.uWaterC = { value: WATER_C }; sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec2 vEW; uniform vec3 uWaterC;')
      .replace('#include <fog_fragment>', 'gl_FragColor.rgb = mix(gl_FragColor.rgb, uWaterC, smoothstep(38., 88., length(vec2(vEW.x - 3., vEW.y / 1.55))));\n#include <fog_fragment>'); }; return mat; };
  const neighbours = new THREE.Mesh(flat(MAP.land, -.12), edgeFade(new THREE.MeshBasicMaterial({ color: 0x0c1330 }))); scene.add(neighbours);
  const context = new THREE.Mesh(new THREE.PlaneGeometry(2000, 2000), new THREE.MeshBasicMaterial({ color: WATER }));   // the bay and the ocean
  context.rotation.x = -Math.PI / 2; context.position.y = -.3; scene.add(context);
  const ringLines = (rings, mat, y) => rings.forEach(r => scene.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints([...r, r[0]].map(([x, z]) => new THREE.Vector3(x, y, z))), mat)));
  const borderMat = new THREE.LineBasicMaterial({ color: 0x9fb6ee, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, fog: false });
  ringLines(data.outline, borderMat, .004);
  const coastMat = new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, depthTest: false, fog: false });
  MAP.land.forEach(r => { const pts = [...r, r[0]], v = [], col = [];
    for (const [x, z] of pts) { const k = .23 * (1 - THREE.MathUtils.smoothstep(Math.hypot(x - 3, z / 1.55), 38, 80)); v.push(x, -.1, z); col.push(k * .9, k, k * 1.6); }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(v, 3)); g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3)); scene.add(new THREE.Line(g, coastMat)); });
  const countyMat = new THREE.LineBasicMaterial({ color: 0x8ea3d8, transparent: true, opacity: 0, depthWrite: false, depthTest: false, fog: false });
  Object.values(MAP.counties).forEach(c => ringLines(c.rings, countyMat, .005));

  // ---------- road network (lines) ----------
  const WAVE = { uRadius: { value: 0 }, uCenter: { value: new THREE.Vector2(-7.5, 4) } };
  // NEAR: while the camera climbs, the road network lights up around the car and spreads with altitude
  const NEAR = { uCar: { value: new THREE.Vector2() }, uNearR: { value: 0 }, uNearA: { value: 0 } };
  const lineMat = col => new THREE.ShaderMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    uniforms: { ...WAVE, ...NEAR, uColor: { value: new THREE.Color(col) }, opacity: { value: 0 } },
    vertexShader: `varying vec2 vP; void main(){ vP = position.xz; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }`,
    fragmentShader: `uniform vec3 uColor; uniform float opacity, uRadius, uNearR, uNearA; uniform vec2 uCenter, uCar; varying vec2 vP;
      void main(){ float d = distance(vP, uCenter); float on = max(smoothstep(uRadius, uRadius - 6., d), smoothstep(uNearR, uNearR * .25, distance(vP, uCar)) * uNearA); float front = smoothstep(14., 0., abs(uRadius - d)) * step(d, uRadius + 2.);
        vec3 c = uColor * on + vec3(1., .55, .5) * front * 1.4 * (1. - step(150., uRadius)); gl_FragColor = vec4(c * opacity, opacity * max(on, front)); }` });
  const roadMats = [lineMat(0x7d93d6), lineMat(0x40569c), lineMat(0x24336a)];
  const roadBase = [.85, .7, .55];
  for (let c = 0; c < 3; c++) {
    const v = [];
    for (const r of data.roads) if (r.c === c) for (let i = 0; i < r.p.length - 1; i++) v.push(r.p[i][0], .006, r.p[i][1], r.p[i + 1][0], .006, r.p[i + 1][1]);
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(v, 3));
    const l = new THREE.LineSegments(g, roadMats[c]); l.renderOrder = 2; scene.add(l);
  }

  // ---------- crash points ----------
  const N = data.crashes.length;
  const cPos = new Float32Array(N * 3), cSeed = new Float32Array(N), cFat = new Float32Array(N), cOn = new Float32Array(N).fill(1), cYear = new Float32Array(N);
  data.crashes.forEach(([x, z, y, f], i) => {
    cPos.set([x, .03, z], i * 3); cYear[i] = y; cFat[i] = f;
    cSeed[i] = (y - 2020) / 5 * .7 + Math.random() * .3;             // older years appear first
  });
  const pGeo = new THREE.BufferGeometry();
  pGeo.setAttribute('position', new THREE.BufferAttribute(cPos, 3));
  pGeo.setAttribute('aSeed', new THREE.BufferAttribute(cSeed, 1));
  pGeo.setAttribute('aFat', new THREE.BufferAttribute(cFat, 1));
  const onAttr = new THREE.BufferAttribute(cOn, 1); onAttr.setUsage(THREE.DynamicDrawUsage); pGeo.setAttribute('aOn', onAttr);
  const pMat = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    uniforms: { ...WAVE, uTime: { value: 0 }, uProj: { value: 1 }, uSize: { value: 1 }, uFade: { value: 1 }, uGlowC: { value: new THREE.Color(1, .3, .12) }, uCoreC: { value: new THREE.Color(1, .86, .7) } },
    vertexShader: `attribute float aSeed, aFat, aOn; uniform float uRadius, uTime, uProj, uSize, uFade; uniform vec2 uCenter; varying float vA;
      void main(){
        vec4 mv = modelViewMatrix * vec4(position, 1.);
        float r = smoothstep(0., 7., uRadius - distance(position.xz, uCenter) - aSeed * 4.);
        float pop = 1. + .9 * (1. - r) * r * 4.;                          // overshoot as it lands
        float pulse = 1. + .18 * sin(uTime * 2.2 + aSeed * 60.);
        float s = uSize * (1. + .35 * (aFat - 1.)) * r * pop * pulse * mix(.45, 1., aOn);
        gl_PointSize = clamp(s * uProj / -mv.z, 0., 80.);
        gl_Position = projectionMatrix * mv;
        vA = r * mix(.05, 1., aOn) * uFade;
      }`,
    fragmentShader: `varying float vA; uniform vec3 uGlowC, uCoreC;
      void main(){
        float d = length(gl_PointCoord - .5) * 2.;
        float core = smoothstep(.32, .0, d), glow = exp(-d * d * 5.) * .75 * (1. - smoothstep(.55, 1., d));
        vec3 c = uGlowC * (glow * .9 + core * 1.6) + uCoreC * core * 1.6;
        float a = (core + glow) * vA; if (a < .004) discard;
        gl_FragColor = vec4(c * vA, a);
      }`
  });
  const points = new THREE.Points(pGeo, pMat); points.renderOrder = 4; points.frustumCulled = false; scene.add(points);

  // ---------- heat: crash density as light (deaths-weighted Gaussian field), one texture per filter, crossfaded
  const cCounty = MAP.attrs.map(a => a[0]), cUS13 = MAP.attrs.map(a => a[1]);
  const NC = MAP.county_names.indexOf('New Castle');
  const FOCUS = { all: () => true, us13: i => cUS13[i] === 1, nc: i => cCounty[i] === NC, south: i => cCounty[i] !== NC };
  const HB = { x0: -34, x1: 40, z0: -82, z1: 82 }, HW = 296, HH = 656, SIG = 1.15;   // km box, px, sigma km
  const kmPx = HW / (HB.x1 - HB.x0);
  const fields = {};
  function heatField(keep) {
    const f = new Float32Array(HW * HH), s = SIG * kmPx, R = Math.ceil(s * 3);
    data.crashes.forEach(([x, z, , d], i) => { if (!keep(i)) return;
      const cx = (x - HB.x0) * kmPx, cy = (z - HB.z0) * kmPx;
      for (let yy = Math.max(0, Math.floor(cy - R)); yy < Math.min(HH, cy + R); yy++)
        for (let xx = Math.max(0, Math.floor(cx - R)); xx < Math.min(HW, cx + R); xx++) {
          const dx = xx - cx, dy = yy - cy; f[yy * HW + xx] += d * Math.exp(-(dx * dx + dy * dy) / (2 * s * s)); } });
    return f;
  }
  const raw = { all: heatField(() => true) };
  for (const y of [2020, 2021, 2022, 2023, 2024]) raw[y] = heatField(i => cYear[i] === y);
  let hMax = 0; for (const v of raw.all) hMax = Math.max(hMax, v);
  for (const [k, f] of Object.entries(raw)) {                       // one shared scale, so a single year really is dimmer
    const u8 = new Uint8Array(HW * HH); for (let i = 0; i < f.length; i++) u8[i] = Math.round(255 * Math.pow(Math.min(1, f[i] / (hMax * .55)), .7));
    const tx = new THREE.DataTexture(u8, HW, HH, THREE.RedFormat); tx.magFilter = tx.minFilter = THREE.LinearFilter; tx.needsUpdate = true; fields[k] = tx;
  }
  const heatMat = new THREE.ShaderMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    uniforms: { ...WAVE, tA: { value: fields.all }, tB: { value: fields.all }, uMix: { value: 0 }, uA: { value: 0 }, uH0: { value: new THREE.Color(.45, .03, .06) }, uH1: { value: new THREE.Color(1, .24, .07) }, uH2: { value: new THREE.Color(1, .78, .45) } },
    vertexShader: `varying vec2 vUv, vP; void main(){ vUv = uv; vP = position.xz; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }`,
    fragmentShader: `uniform sampler2D tA, tB; uniform vec3 uH0, uH1, uH2; uniform float uMix, uA, uRadius; uniform vec2 uCenter; varying vec2 vUv, vP;
      void main(){
        float v = mix(texture2D(tA, vUv).r, texture2D(tB, vUv).r, uMix) * smoothstep(uRadius, uRadius - 8., distance(vP, uCenter));
        vec3 c = mix(uH0, uH1, smoothstep(.2, .6, v));
        c = mix(c, uH2, smoothstep(.65, 1., v));
        float a = smoothstep(.1, .75, v) * uA;
        gl_FragColor = vec4(c * a * .7, a);
      }` });
  const heatGeo = new THREE.PlaneGeometry(HB.x1 - HB.x0, HB.z1 - HB.z0); heatGeo.rotateX(-Math.PI / 2);
  { const uv = heatGeo.attributes.uv; for (let i = 0; i < uv.count; i++) uv.setY(i, 1 - uv.getY(i)); }   // row 0 = z0 (north)
  const heat = new THREE.Mesh(heatGeo, heatMat); heat.position.set((HB.x0 + HB.x1) / 2, .012, (HB.z0 + HB.z1) / 2); heat.renderOrder = 3; scene.add(heat);
  let heatKey = 'all';

  // the five roads the live page ranks, lit together in the "Roads" step
  const ROUTES = { 'US-13': ['US 13'], 'SR-1': ['DE 1', 'DE 1 Toll'], 'I-95': ['I 95'], 'I-495': ['I 495'], 'US-113': ['US 113'] };
  const routeOf = r => Object.keys(ROUTES).find(k => ROUTES[k].includes(r.r.split(';')[0].trim()));
  const us13Mat = lineMat(0xff3b3f), routePts = {};
  { const v = []; for (const r of data.roads) { const k = routeOf(r); if (!k) continue; (routePts[k] ||= []).push(...r.p);
      for (let i = 0; i < r.p.length - 1; i++) v.push(r.p[i][0], .008, r.p[i][1], r.p[i + 1][0], .008, r.p[i + 1][1]); }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(v, 3)); const l = new THREE.LineSegments(g, us13Mat); l.renderOrder = 5; scene.add(l); }

  // ---------- the night road: baked Blender world (metres), placed on a straight run of US-13 heading north into Dover
  const R0 = new THREE.Vector3(-7.522, 0, 4.042);
  const RD = new THREE.Vector3(-6.971 - -7.522, 0, 2.535 - 4.042).normalize();
  const W = await loadWorld({ scene, renderer, origin: R0, dir: RD, reduced: REDUCED });
  const LANE_X = W.meta.lane * 1.5;   // right-lane centre, Blender x (m)

  // rain (streaks around the camera)
  const RAIN_N = REDUCED ? 0 : 6000, RB = .04;
  const rainGeo = new THREE.BufferGeometry(); { const v = new Float32Array(RAIN_N * 6), s = new Float32Array(RAIN_N * 2), e = new Float32Array(RAIN_N * 2);
    for (let i = 0; i < RAIN_N; i++) { const x = (Math.random() - .5) * RB, y = Math.random() * .02, z = (Math.random() - .5) * RB, sd = Math.random();
      v.set([x, y, z, x, y, z], i * 6); s[i * 2] = s[i * 2 + 1] = sd; e[i * 2] = 0; e[i * 2 + 1] = 1; }
    rainGeo.setAttribute('position', new THREE.BufferAttribute(v, 3)); rainGeo.setAttribute('aSeed', new THREE.BufferAttribute(s, 1)); rainGeo.setAttribute('aEnd', new THREE.BufferAttribute(e, 1)); }
  const rainMat = new THREE.ShaderMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    uniforms: { uT: { value: 0 }, uC: { value: new THREE.Vector3() }, uF: { value: new THREE.Vector3(0, 0, -1) }, uA: { value: 1 } },
    vertexShader: `attribute float aSeed, aEnd; uniform float uT; uniform vec3 uC, uF; varying float vE, vLit;
      void main(){ vec3 p = position; p.y = mod(p.y - uT * (.011 + aSeed * .005) - aSeed, .02) - .006;
        p.x = mod(p.x - uC.x + ${RB / 2}, ${RB}) - ${RB / 2}; p.z = mod(p.z - uC.z + ${RB / 2}, ${RB}) - ${RB / 2};
        vec3 d = p; float dist = length(d);
        vLit = smoothstep(.86, .975, dot(normalize(d + vec3(0., .0012, 0.)), normalize(uF + vec3(0., -.05, 0.)))) * smoothstep(.022, .004, dist);
        p.y -= aEnd * (.0005 + aSeed * .0004); p.z -= aEnd * .00012;
        vE = aEnd; gl_Position = projectionMatrix * viewMatrix * vec4(p + uC, 1.); }`,
    fragmentShader: `uniform float uA; varying float vE, vLit;
      void main(){ float a = (.035 + vLit * .9) * uA * (1. - vE * .85); gl_FragColor = vec4(vec3(.8, .84, .95) * a, a); }` });
  const rain = new THREE.LineSegments(rainGeo, rainMat); rain.frustumCulled = false; if (RAIN_N) scene.add(rain);

  // ---------- post ----------
  const composer = new EffectComposer(renderer);
  composer.addPass(new RenderPass(scene, camera));
  const bloom = new UnrealBloomPass(new THREE.Vector2(innerWidth, innerHeight), .85, .55, .62);
  // UnrealBloom's blur uses sigma = kernel radius, truncated at 1σ, which is nearly a box filter → square halos. Use a real Gaussian.
  bloom.separableBlurMaterials.forEach(m => { const R = m.defines.KERNEL_RADIUS, sg = R / 2.4;
    m.uniforms.gaussianCoefficients.value = Array.from({ length: R }, (_, i) => Math.exp(-.5 * i * i / (sg * sg))); });
  composer.addPass(bloom); composer.addPass(new OutputPass());
  const finish = new ShaderPass({   // film finish: lens fringing, vignette, grain (after tone mapping)
    uniforms: { tDiffuse: { value: null }, uT: { value: 0 }, uCA: { value: 1 }, uGrain: { value: .055 }, uRes: { value: new THREE.Vector2(innerWidth, innerHeight) } },
    vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.); }`,
    fragmentShader: `uniform sampler2D tDiffuse; uniform float uT, uCA, uGrain; uniform vec2 uRes; varying vec2 vUv;
      float h(vec2 p){ return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
      void main(){
        vec2 c = vUv - .5; float r2 = dot(c, c);
        vec2 off = c * r2 * .012 * uCA;
        vec3 col = vec3(texture2D(tDiffuse, vUv - off).r, texture2D(tDiffuse, vUv).g, texture2D(tDiffuse, vUv + off).b);
        col *= mix(1., .55, smoothstep(.12, .62, r2 * 1.6));                       // vignette
        float g = h(vUv * uRes + fract(uT * 61.7) * 100.) - .5;
        col += g * uGrain * (1.1 - dot(col, vec3(.33)));                          // grain, stronger in the shadows
        gl_FragColor = vec4(col, 1.);
      }` });

  // ---------- cockpit (?cab=1): no geometry. One screen-space pass draws the A-pillars, roof, mirror, dash and
  // wheel rim as silhouettes, rain drops that refract the scene behind them, and a tandem wiper sweep.
  const cab = new ShaderPass({
    uniforms: { tDiffuse: { value: null }, uT: { value: 0 }, uA: { value: 0 }, uRise: { value: 0 }, uM: { value: new THREE.Vector2() },
                uRes: { value: new THREE.Vector2(innerWidth, innerHeight) } },
    vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.); }`,
    fragmentShader: `uniform sampler2D tDiffuse; uniform float uT, uA, uRise; uniform vec2 uM, uRes; varying vec2 vUv;
      float h1(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
      vec2 h2(vec2 p){ return fract(sin(vec2(dot(p, vec2(127.1, 311.7)), dot(p, vec2(269.5, 183.3)))) * 43758.5453); }
      float sbox(vec2 p, vec2 b, float r){ vec2 q = abs(p) - b + r; return length(max(q, 0.)) + min(max(q.x, q.y), 0.) - r; }
      // one layer of drops; returns lens offset in xy, coverage in z. 'since' = seconds since a wiper cleared this pixel
      vec3 dropLayer(vec2 p, float S, float slide, float since, float seed, float dens){
        vec2 q = p * S; q.y += uT * slide * h1(vec2(floor(q.x), seed));
        vec2 id = floor(q), f = fract(q) - .5, r2 = h2(id + seed);
        vec2 c = (r2 - .5) * .6;
        float rad = .07 + .16 * pow(h1(id + seed + 3.), 2.);
        float live = step(dens, h1(id + seed + 7.)) * step(h1(id + seed + 11.) * 5., since);   // density, regrow after a wipe
        vec2 d = (f - c) * vec2(1., 1.15);
        float L = length(d), m = smoothstep(rad, rad * .75, L) * live;
        return vec3(d / rad * m, m);
      }
      // eased stroke: blade position u (0 rest → 1 top) and its speed, for time ts into the cycle
      float wipeU(float ts, float D){ return ts < D ? .5 - .5 * cos(3.14159 * ts / D) : ts < 2. * D ? .5 + .5 * cos(3.14159 * (ts - D) / D) : 0.; }
      float wipeV(float ts, float D){ return ts < D ? 1.5708 / D * sin(3.14159 * ts / D) : ts < 2. * D ? -1.5708 / D * sin(3.14159 * (ts - D) / D) : 0.; }
      // one tandem wiper: metal arm + rubber blade with a lit spine, motion blur, a water bead pushed ahead of the blade.
      // since = seconds since this blade last cleared p; rr = radius from the pivot that cleared it (for arc streaks)
      void wiper(vec2 p, vec2 piv, float R, float ts, float D, float P, float px, inout float since, inout float rr, inout float blade, inout float spine, inout float bead){
        vec2 d = p - piv; float ang = atan(d.y, d.x), r = length(d);
        float a0 = 3.0, a1 = .62, span = a0 - a1;
        float uw = wipeU(ts, D), vw = wipeV(ts, D);
        float aw = a0 - span * uw; vec2 dir = vec2(cos(aw), sin(aw)), nrm = vec2(-dir.y, dir.x);
        float along = dot(d, dir), perp = dot(d, nrm);
        float bw = r * span * abs(vw) * .0022;                         // ~half a frame of travel → motion blur width
        float o = .012, th = .009, ta = .0048;   // blade/arm thickness
        float inB = step(R * .1, along) * step(along, R * .99), inA = step(0., along) * step(along, R * .6);
        float b = (1. - smoothstep(th + bw, th + bw + px, abs(perp - o))) * mix(1., th / (th + bw), smoothstep(th, th + bw, abs(perp - o) + th * .6)) * inB;
        float a = (1. - smoothstep(ta + bw, ta + bw + px, abs(perp))) * mix(1., ta / (ta + bw), smoothstep(ta, ta + bw, abs(perp) + ta * .6)) * inA;
        float knuckle = (1. - smoothstep(0., px, length(max(abs(vec2(along - R * .55, perp - o * .5)) - vec2(.028, .013), 0.)) - .0035)) * th / (th + bw);
        blade = max(blade, max(max(b, a), knuckle));
        spine = max(spine, smoothstep(px * 1.2, 0., abs(perp - o - th * .55 * sign(vw + 1e-4))) * inB * th / (th + bw));
        float ahead = (perp - o) * -sign(vw) - th;                     // distance in front of the moving blade
        bead = max(bead, exp(-max(ahead, 0.) / .013) * step(-.001, ahead) * inB * smoothstep(.2, 1.2, abs(vw)));
        float u = (a0 - ang) / span;
        if (r > R * .99 || r < R * .1 || u < 0. || u > 1.) return;
        float tu = D * acos(1. - 2. * u) / 3.14159, td = D + D * acos(2. * u - 1.) / 3.14159;
        float s = ts > td ? ts - td : ts > tu ? ts - tu : ts + P - td;
        if (s < since) { since = s; rr = r; }
      }
      void main(){
        vec3 scene = texture2D(tDiffuse, vUv).rgb; vec3 amb0 = texture2D(tDiffuse, vec2(.5, .45)).rgb;
        if (uA <= 0.001) { gl_FragColor = vec4(scene, 1.); return; }
        float asp = uRes.x / uRes.y, px = 1.5 / uRes.y;
        vec2 p = (vUv - .5) * vec2(asp, 1.) + uM * vec2(.012, -.008);   // cockpit parallax against the mouse look
        // leaving the car: push forward through the windshield. Everything (frame, glass, drops, wipers) scales out from the vanishing point
        float zoom = 1. + uRise * uRise * 6.; p = vec2(0., -.03) + (p - vec2(0., -.03)) / zoom;
        vec2 ip = p;
        float hw = asp * .5, wx = -min(.26, asp * .27);                // steering column sits left of centre (US)

        // ---- windshield / side windows
        float P = 5.5, D = .62, ts = mod(uT + 1.5, P), blade = 0., spine = 0., bead = 0., since = 99., rr = 0.;
        wiper(p, vec2(-.5, -.64), 1.04, ts, D, P, px, since, rr, blade, spine, bead);
        wiper(p, vec2(.28, -.64), .99, mod(ts - .04, P), D, P, px, since, rr, blade, spine, bead);   // passenger blade trails a touch
        float kk = clamp(asp / 1.6, .45, 1.);
        float xL = mix(-hw - .03, -hw + .23 * kk, (ip.y + .32) / .82), xR = mix(hw + .02, hw - .1 * kk, (ip.y + .3) / .8);
        float side = 1. - smoothstep(xL - .085 * kk - px, xL - .085 * kk + px, ip.x) + smoothstep(xR + .05 * kk - px, xR + .05 * kk + px, ip.x);
        if (side > .5) since = 99.;
        vec3 l1 = dropLayer(p + vec2(3.1, 0.), 24., .0, since, 1., .5), l2 = dropLayer(p, 52., .0, since, 2., .45), l3 = dropLayer(p, 11., .03, since, 3., .88);
        vec2 off = l1.xy * .016 + l2.xy * .008 + l3.xy * .03; float cov = max(max(l1.z, l2.z), l3.z);
        float film = smoothstep(.0, 3.5, since) * .9;                  // water sheet blurs the view until the next wipe
        vec2 tx = vec2(1. / uRes.x, 1. / uRes.y) * (1. + film * 2.5);
        vec3 blur = (texture2D(tDiffuse, vUv + tx * vec2(1.5, .5)).rgb + texture2D(tDiffuse, vUv - tx * vec2(1.5, .5)).rgb +
                     texture2D(tDiffuse, vUv + tx * vec2(-.5, 1.5)).rgb + texture2D(tDiffuse, vUv - tx * vec2(-.5, 1.5)).rgb) * .25;
        vec3 glass = mix(scene, blur, film * .7);
        vec3 lens = texture2D(tDiffuse, vUv - off * vec2(1. / asp, 1.) * 1.4).rgb;     // drops are tiny inverted lenses
        float edge = smoothstep(.55, 1., length(l1.xy + l2.xy + l3.xy));
        glass = mix(glass, lens * mix(1.05, .45, edge), cov * .85);
        glass += cov * smoothstep(.6, .95, dot(normalize(off + 1e-5), vec2(-.5, .85))) * smoothstep(.3, .8, length(l1.xy + l2.xy + l3.xy)) * (.004 + dot(amb0, vec3(.07)));          // a glint on the top-left of each drop
        glass *= side > .5 ? .55 : .9;                                                 // tinted side glass, slight windshield loss
        // fresh wipe: thin arcs of leftover water (concentric to the pivot) that evaporate in about a second
        float streak = step(.93, h1(vec2(floor(rr * 520.), 7.))) * exp(-since * 4.) * (1. - side);
        glass = mix(glass, blur * 1.1 + .002, streak * .3);
        // the bead of water riding ahead of the blade refracts what's behind it
        vec3 beadC = texture2D(tDiffuse, vUv + vec2(0., .012)).rgb * 1.3 + .01;
        glass = mix(glass, beadC, bead * .75 * (1. - side));
        vec3 rubber = vec3(.004, .005, .007) + (amb0 * .5 + .012) * spine;
        glass = mix(glass, rubber, blade * .97);

        // ---- cabin silhouette (screen-locked)
        float roof = smoothstep(-px, px, ip.y - (.425 - .09 * ip.x * ip.x));
        float dash = smoothstep(-px, px, (-.29 + .06 * exp(-pow((ip.x - wx) / .2, 2.)) + .012 * ip.x) - ip.y);
        float pilL = smoothstep(px, -px, abs(ip.x - (xL - .042 * kk)) - .043 * kk);
        float pilR = smoothstep(px, -px, abs(ip.x - (xR + .025 * kk)) - .025 * kk);
        vec2 mc = ip - vec2(.1, .335);
        float mirror = smoothstep(px, -px, sbox(mc, vec2(.095, .028), .022));
        mirror = max(mirror, smoothstep(px, -px, sbox(ip - vec2(.1, .385), vec2(.007, .03), .004)));
        float rimD = abs(length((ip - vec2(wx, -.86)) * vec2(1., 1.08)) - .53) - .022;
        float rim = smoothstep(px, -px, rimD) * smoothstep(-.5, -.42, ip.y + 0.);
        float body = max(max(max(roof, dash), max(pilL, pilR)), max(mirror, rim));
        // lit by the night outside: an ambient lift and a faint edge catch along the dash and pillars
        vec3 amb = texture2D(tDiffuse, vec2(.5, .58)).rgb;
        vec3 cabin = vec3(.006, .007, .010) + amb * .05;
        float dashEdge = smoothstep(.012, .0, abs(ip.y - (-.29 + .06 * exp(-pow((ip.x - wx) / .2, 2.)) + .012 * ip.x) + .006));
        cabin += (amb * .35 + .01) * dashEdge * .35 * dash;
        cabin += amb * .18 * mirror * smoothstep(.02, -.01, sbox(mc, vec2(.085, .02), .016));
        float rimTop = smoothstep(.016, 0., abs(length((ip - vec2(wx, -.86)) * vec2(1., 1.08)) - .545)) * step(ip.y, -.29 + .2);
        cabin += (amb * .45 + .006) * rimTop * rim;           // mirror shows a dim smear of road
        // instrument glow inside the binnacle
        vec2 g = ip - vec2(wx, -.36);
        cabin += (vec3(.9, .45, .12) * exp(-dot(g - vec2(-.07, 0.), g - vec2(-.07, 0.)) * 900.) + vec3(.25, .5, .9) * exp(-dot(g - vec2(.07, 0.), g - vec2(.07, 0.)) * 900.)) * .09 * dash * (1. - rim);
        // veiling reflection of the dash on the glass, just above it
        glass += vec3(.012, .014, .02) * smoothstep(.12, 0., ip.y + .29) * (1. - body);

        vec3 col = mix(glass, cabin, body);
        float a = uA * (1. - smoothstep(.45, 1., uRise));
        gl_FragColor = vec4(mix(scene, col, a), 1.);
      }` });
  cab.enabled = CAB;
  composer.addPass(cab);
  composer.addPass(finish);
  { const q = new URLSearchParams(location.search); if (q.has('nofinish')) finish.enabled = false; if (q.has('nobloom')) bloom.enabled = false; }

  // ---------- labels: towns, counties, repeat-crash intersections. Each step shows only the ones it talks about
  const labels = $('#labels');
  const mkLabel = (cls, html, x, z) => { const el = document.createElement('span'); el.className = cls; el.innerHTML = cls.startsWith('xing') ? html.replace('<i></i>', '<i></i><em>') + '</em>' : `<em>${html}</em>`; labels.appendChild(el); return { el, v: new THREE.Vector3(x, 0, z), on: 0 }; };
  const LEFT = new Set(['Newark', 'Seaford', 'Middletown']);
  const towns = Object.fromEntries(Object.entries(data.towns).map(([n, [x, z]]) => [n, mkLabel('town' + (LEFT.has(n) ? ' l' : ''), n, x, z)]));
  const counties = Object.fromEntries(Object.entries(MAP.counties).map(([n, c]) => [n, mkLabel('county', `${n}<small>County</small>`, Math.max(...c.rings.flat().filter(q => Math.abs(q[1] - c.c[1]) < 6).map(q => q[0])) + 9, c.c[1])]));
  const xings = MAP.intersections.map((i, n) => mkLabel(i.name.startsWith('US-40') ? 'xing l' : 'xing', `<i></i>${n + 1}. ${i.name}<small>${i.crashes} crashes · ${i.deaths} deaths</small>`, i.p[0], i.p[1]));
  const RLAB = { 'US-13': [.62, 'r'], 'SR-1': [.55, 'r'], 'I-95': [.5, 'l'], 'I-495': [.5, 'r'], 'US-113': [.5, 'r'] };   // where along the route, which side
  const routeLabels = Object.entries(routePts).map(([k, pts]) => { const s = [...pts].sort((a, b) => a[1] - b[1]), q = s[Math.floor(s.length * RLAB[k][0])];
    return mkLabel('route' + (RLAB[k][1] === 'l' ? ' l' : ''), k, q[0], q[1]); });
  const SHOW = {
    state: [towns.Wilmington, towns.Dover, towns.Georgetown, counties['New Castle'], counties.Kent, counties.Sussex],
    xing:  [...xings],
    roads: [...routeLabels],
    when:  [],
    people: [],
    vehicles: [],
    facts: [towns.Wilmington, towns.Dover, towns.Georgetown],
  };
  const allLabels = [...Object.values(towns), ...Object.values(counties), ...xings, ...routeLabels];

  // ---------- camera poses: fit a box of the map to the screen, leaving the text column free
  const tmpV = new THREE.Vector3();
  function fit(cx, cz, H, tilt, sx) {
    const portrait = innerWidth / innerHeight < .9, asp = innerWidth / innerHeight;
    const fy = Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2);
    if (portrait) { sx = .5; H = Math.max(H, H * .45 / asp); cz += H * .16; }           // phones: centred, card sits below
    const dist = H / 2 / fy, W = 2 * dist * fy * asp, a = THREE.MathUtils.degToRad(tilt);
    const tgt = new THREE.Vector3(cx - (sx - .5) * W, 0, cz);
    return { pos: tgt.clone().add(new THREE.Vector3(0, Math.cos(a) * dist, Math.sin(a) * dist)), tgt };
  }
  function mapPose(name) {
    if (name === 'xing')  return fit(-13, -16, 112, 16, .64);
    if (name === 'roads') return fit(2, 0, 176, 28, .64);
    if (name === 'when')  return fit(3, 0, 178, 18, .64);
    if (name === 'people') return fit(3, 0, 176, 24, .66);
    if (name === 'vehicles') return fit(3, 0, 176, 20, .66);
    if (name === 'facts') return fit(3, 0, 176, 16, .66);
    return fit(3, 0, 178, 22, .64);
  }
  // ---------- units: in the "When / People / Vehicles" steps the crash dots leave the map and become the chart.
  // One dot = one crash (hours), one person (injuries) or one vehicle (body types). Counts are the live page's.
  const HOURS = [22, 25, 19, 15, 10, 18, 21, 24, 16, 12, 14, 12, 18, 19, 28, 30, 31, 47, 44, 29, 43, 49, 38, 39];   // 623 crashes with a known time
  const PEOPLE = [['Killed', 672], ['Serious injury', 156], ['Minor injury', 275], ['Possible injury', 58]];
  const VEHICLES = [['Car', 424], ['SUV', 224], ['Pickup truck', 119], ['Motorcycle or moped', 97], ['Large truck', 67], ['Van', 27], ['Bus', 4]];
  const CHARTS = new Set(['when', 'people', 'vehicles']);
  const U = 1161;
  const uPos = new Float32Array(U * 3), uCol = new Float32Array(U * 3), uSz = new Float32Array(U), uAl = new Float32Array(U);
  const cur = { x: new Float32Array(U), y: new Float32Array(U), s: new Float32Array(U), a: new Float32Array(U), r: new Float32Array(U), g: new Float32Array(U), b: new Float32Array(U) };
  const uRand = Float32Array.from({ length: U }, () => Math.random());
  const uGeo = new THREE.BufferGeometry();
  for (const [n, arr, k] of [['position', uPos, 3], ['aCol', uCol, 3], ['aSize', uSz, 1], ['aA', uAl, 1]]) { const at = new THREE.BufferAttribute(arr, k); at.setUsage(THREE.DynamicDrawUsage); uGeo.setAttribute(n, at); }
  const uMat = new THREE.ShaderMaterial({ transparent: true, depthTest: false, depthWrite: false, blending: THREE.AdditiveBlending,
    vertexShader: `attribute vec3 aCol; attribute float aSize, aA; varying vec3 vC; varying float vA;
      void main(){ vC = aCol; vA = aA; gl_Position = vec4(position, 1.); gl_PointSize = aSize; }`,
    fragmentShader: `varying vec3 vC; varying float vA;
      void main(){ float d = length(gl_PointCoord - .5) * 2.; float core = smoothstep(.62, .3, d), glow = exp(-d * d * 4.) * .3;
        float a = (core + glow) * vA; if (a < .004) discard; gl_FragColor = vec4(vC * (core * 1.15 + glow), a); }` });
  const units = new THREE.Points(uGeo, uMat); units.frustumCulled = false; units.renderOrder = 10; units.visible = false; scene.add(units);
  const RED_C = [1.1, .12, .16], BLOCK_C = [.9, .93, 1.05], HOME_C = [.92, .95, 1.1], NIGHT_C = [1.1, .12, .16], DAY_C = [.5, .56, .76], PEAK_C = [1.8, .3, .34];   // data is cool white; red marks the point of each chart
  const chartEl = document.createElement('div'); chartEl.id = 'chart'; chartEl.setAttribute('aria-hidden', 'true'); document.body.appendChild(chartEl);
  // unit order for the flights: crashes sorted west → east, so the dots sweep across rather than criss-cross
  const order = [...Array(N).keys()].sort((a, b) => cPos[a * 3] - cPos[b * 3]);
  let layouts = {};
  function area() {
    const W = innerWidth, H = innerHeight;
    return innerWidth / innerHeight < .9 ? { x0: W * .07, x1: W * .93, y0: H * .13, y1: H * .47, port: true } : { x0: W * .47, x1: W * .93, y0: H * .2, y1: H * .8, port: false };
  }
  function blank() { return { x: new Float32Array(U).fill(NaN), y: new Float32Array(U), col: new Float32Array(U * 3), s: 6, labels: '' }; }
  function hourLayout() {
    const A = area(), L = blank(), colW = (A.x1 - A.x0) / 24, max = Math.max(...HOURS);
    const s = Math.min(colW * .8, (A.y1 - A.y0 - 40) / max); L.s = s * .92;
    const base = A.y1 - 26; let u = 0;
    HOURS.forEach((n, h) => { const night = h >= 18 || h < 6, c = h === 21 ? PEAK_C : night ? NIGHT_C : DAY_C;
      for (let k = 0; k < n; k++, u++) { const i = order[u]; L.x[i] = A.x0 + (h + .5) * colW; L.y[i] = base - (k + .5) * s; L.col.set(c, i * 3); } });
    const ax = (h, t) => `<span class="cx" style="left:${A.x0 + h * colW}px;top:${base + 8}px">${t}</span>`;
    L.labels = `<p class="ch-cap" style="left:${A.x0}px;top:${A.y0 - 30}px">Each dot is one fatal crash, by hour of day</p>`
      + ax(0, '12a') + ax(6, '6a') + ax(12, '12p') + ax(18, '6p') + ax(24, '12a')
      + `<span class="cpeak" style="left:${A.x0 + 21.5 * colW}px;top:${base - 49 * s - 12}px">9p–10p · 49</span>`
      + `<span class="cband" style="left:${A.x0 + 18 * colW}px;width:${6 * colW}px;top:${base + 26}px">6 PM – midnight</span>`
      + `<span class="cband" style="left:${A.x0}px;width:${6 * colW}px;top:${base + 26}px">midnight – 6 AM</span>`;
    return L;
  }
  function blockLayout(groups, rows, cap, colorOf) {
    const A = area(), L = blank(); rows = A.port ? Math.round(rows * 1.5) : rows;
    const gap = 1.6, cols = groups.reduce((t, [, n]) => t + Math.ceil(n / rows), 0) + gap * (groups.length - 1);
    const s = Math.min((A.x1 - A.x0) / cols, (A.y1 - A.y0 - 70) / rows); L.s = s * .62;
    const top = Math.max(A.y0 + 46, (A.y0 + A.y1) / 2 - rows * s / 2), labs = []; let x = A.x0, u = 0;
    groups.forEach(([name, n], gi) => { const c = colorOf(gi);
      for (let k = 0; k < n; k++, u++) { const i = u < N ? order[u] : u; L.x[i] = x + (Math.floor(k / rows) + .5) * s; L.y[i] = top + (k % rows + .5) * s; L.col.set(c, i * 3); }
      labs.push(`<span class="cg${gi % 2 ? ' lo' : ''}" style="left:${x}px;top:${gi % 2 ? top + rows * s + 10 : top - 50}px"><b>${n}</b>${name}</span>`);
      x += (Math.ceil(n / rows) + gap) * s; });
    L.labels = `<p class="ch-cap" style="left:${A.x0}px;top:${top - 84}px">${cap}</p>` + labs.join('');
    return L;
  }
  function buildLayouts() {
    layouts = {
      when: hourLayout(),
      people: blockLayout(PEOPLE, 24, 'Each dot is one person in these fatal crashes', gi => [RED_C, BLOCK_C, [.6, .66, .82], [.42, .48, .62]][gi]),
      vehicles: blockLayout(VEHICLES, 20, 'Each dot is one vehicle in these fatal crashes', gi => gi === 0 ? BLOCK_C : gi === 3 ? RED_C : [.56, .64, .82]),
    };
    if (layouts[uTo]) chartEl.innerHTML = layouts[uTo].labels;
  }
  let uTo = 'home', uT0 = -10, uInit = false, chartK = 0;
  const from = { x: new Float32Array(U), y: new Float32Array(U), s: new Float32Array(U), a: new Float32Array(U), r: new Float32Array(U), g: new Float32Array(U), b: new Float32Array(U) }, prog = new Float32Array(U).fill(1);
  const ease = x => x < .5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
  buildLayouts();
  const projHome = (i, out) => { const k = i < N ? i : i % N; tmpU.set(cPos[k * 3], cPos[k * 3 + 1], cPos[k * 3 + 2]).project(camera);
    out.x = (tmpU.x * .5 + .5) * innerWidth; out.y = (-tmpU.y * .5 + .5) * innerHeight; out.d = camera.position.distanceTo(tmpU.set(cPos[k * 3], cPos[k * 3 + 1], cPos[k * 3 + 2])); return out; };
  const tmpU = new THREE.Vector3(), hp = {};
  function updateUnits(dt, want) {
    if (want !== uTo) { uTo = want; uT0 = t; chartEl.classList.remove('on'); if (layouts[want]) chartEl.innerHTML = layouts[want].labels;
      for (const k in from) from[k].set(cur[k]); prog.fill(0); }   // each flight starts from wherever the dot is now
    const L = layouts[uTo], fy = innerHeight / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2)), dpr = renderer.getPixelRatio();
    let err = 0;
    for (let i = 0; i < U; i++) {
      projHome(i, hp);
      const homeS = clamp(pMat.uniforms.uSize.value * fy / hp.d * .55, 1.5, 14);
      let tx, ty, ts, ta, tc;
      if (L && !isNaN(L.x[i])) { tx = L.x[i]; ty = L.y[i]; ts = L.s; ta = 1; tc = L.col.subarray(i * 3, i * 3 + 3); }
      else { tx = hp.x; ty = hp.y; ts = homeS; ta = i < N && (!year || cYear[i] === year) ? 1 : 0; tc = HOME_C; }
      if (!uInit) { cur.x[i] = tx; cur.y[i] = ty; cur.s[i] = ts; cur.a[i] = ta; cur.r[i] = tc[0]; cur.g[i] = tc[1]; cur.b[i] = tc[2]; }
      // a fixed-length flight (staggered start) toward the LIVE target: once it lands it is locked to the target, so no trailing while the camera moves
      if (t - uT0 > uRand[i] * .45) prog[i] = Math.min(1, prog[i] + dt / .9);
      const e = ease(prog[i]);
      cur.x[i] = from.x[i] + (tx - from.x[i]) * e; cur.y[i] = from.y[i] + (ty - from.y[i]) * e; cur.s[i] = from.s[i] + (ts - from.s[i]) * e;
      cur.a[i] = from.a[i] + (ta - from.a[i]) * e; cur.r[i] = from.r[i] + (tc[0] - from.r[i]) * e; cur.g[i] = from.g[i] + (tc[1] - from.g[i]) * e; cur.b[i] = from.b[i] + (tc[2] - from.b[i]) * e;
      if (prog[i] < 1) err = 1e3;
      uPos[i * 3] = cur.x[i] / innerWidth * 2 - 1; uPos[i * 3 + 1] = 1 - cur.y[i] / innerHeight * 2; uPos[i * 3 + 2] = 0;
      uCol[i * 3] = cur.r[i]; uCol[i * 3 + 1] = cur.g[i]; uCol[i * 3 + 2] = cur.b[i]; uSz[i] = cur.s[i] * dpr; uAl[i] = cur.a[i];
    }
    uInit = true;
    for (const k of ['position', 'aCol', 'aSize', 'aA']) uGeo.attributes[k].needsUpdate = true;
    const active = uTo !== 'home' || err > 0;   // home + landed: hand back to the real map points
    units.visible = active;
    pMat.uniforms.uFade.value = active ? 0 : 1;   // same spot, same size: swap in one frame
    if (L && t - uT0 > .9) chartEl.classList.add('on');
    chartK += ((L ? 1 : 0) - chartK) * Math.min(1, dt * 3);
  }
  const EYE_X = CAB ? LANE_X - .38 : LANE_X, EYE_Z = CAB ? 1.18 : 1.28;
  const groundAt = s => ({ pos: W.toWorld(EYE_X, s, EYE_Z), tgt: W.toWorld(EYE_X - .15, s + 120, .5) });
  const DRIVE_M = 115, START_M = 260;   // ends ~35 m behind the stopped car (Blender y = 420)

  // ---------- state / scroll ----------
  const mapSec = $('#delaware'), drive = $('.drive'), hero = $('#night');
  const heroCopy = $('.hero-copy'), crumbs = $('.hero .crumbs'), shade = $('.hero-shade'), h1 = $('.h1'), bar = $('.progress i');
  const grSec = $('.get-report');
  let pose = 'state', year = 0, mouseX = 0, mouseY = 0;
  addEventListener('pointermove', e => { mouseX = e.clientX / innerWidth - .5; mouseY = e.clientY / innerHeight - .5; });

  const steps = [...document.querySelectorAll('.step')];
  const io = new IntersectionObserver(es => es.forEach(e => {
    if (e.isIntersecting) { steps.forEach(s => s.classList.toggle('on', s === e.target)); pose = e.target.dataset.pose; }
  }), { rootMargin: '-45% 0px -45% 0px' });
  steps.forEach(s => io.observe(s));
  initYears(y => { year = y; });

  const cntC = $('#count-crashes'), cntD = $('#count-deaths'); let lastC = -1;
  const camPos = new THREE.Vector3(), camTgt = new THREE.Vector3();
  { const g = groundAt(START_M); camPos.copy(g.pos); camTgt.copy(g.tgt); }   // start where the drive starts, no rush-in on load
  const desPos = new THREE.Vector3(), desTgt = new THREE.Vector3();
  const clock = new THREE.Clock(); let t = 0, hazeTick = 0;
  const HAZE_BASE = HAZE.value.clone(), hazeK = { v: 1 }, heatK = { v: 1 };
  initTune({ haze: HAZE_BASE, fog: FOG_COL, zen: sky.material.uniforms.uZen.value, onFog: () => {},
    landHi: LAND_HI, nbHi: NB_HI, water: WATER_C, onWater: () => context.material.color.copy(WATER_C), border: borderMat.color,
    h0: heatMat.uniforms.uH0.value, h1: heatMat.uniforms.uH1.value, h2: heatMat.uniforms.uH2.value,
    dotGlow: pMat.uniforms.uGlowC.value, dotCore: pMat.uniforms.uCoreC.value, route: us13Mat.uniforms.uColor.value,
    setNums: n => { hazeK.v = n.hazeStrength; heatK.v = n.heatStrength; } });

  function frame() {
    requestAnimationFrame(frame);
    if (document.hidden) return;
    const dt = Math.min(clock.getDelta(), .05); t += dt;
    HAZE.value.copy(HAZE_BASE).multiplyScalar(hazeK.v);
    const runway = hero.offsetHeight + drive.offsetHeight;
    const p = clamp(scrollY / runway, 0, 1);
    const docP = scrollY / (document.documentElement.scrollHeight - innerHeight);
    bar.style.width = (docP * 100).toFixed(2) + '%';

    // DOM: hero text out
    const copyA = 1 - smooth(.04, .16, p), h1A = 1 - smooth(.28, .4, p);   // hero text is pinned; these fades decide when it leaves
    for (const el of [heroCopy, crumbs, shade]) { el.style.opacity = copyA; el.style.visibility = copyA > 0 ? 'visible' : 'hidden'; }
    h1.style.visibility = h1A > 0 ? 'visible' : 'hidden';
    h1.style.opacity = h1A;   // H1 rides along until the climb starts
    const rectTop = mapSec.getBoundingClientRect().top;
    const mapIn = rectTop < innerHeight * .62;   // the copy rises in while the camera is still landing on the map
    mapSec.classList.toggle('in', mapIn);
    if (rectTop > -innerHeight * .2) { steps.forEach((s, i) => s.classList.toggle('on', i === 0)); pose = 'state'; }
    const repIn = grSec && grSec.getBoundingClientRect().top < innerHeight * .5;
    { const first = $('.compare') || grSec; document.body.classList.toggle('scrolled-past', !!first && first.getBoundingClientRect().top < -innerHeight * .1); }


    // camera path
    const push = smooth(.32, .44, p);                     // through the windshield, then climb
    const rise = easeIO(Math.min(1, 1.12 * clamp((p - .44) / .56, 0, 1)));
    const sNow = Math.min(START_M + DRIVE_M * clamp(p / .34, 0, 1) + (REDUCED ? 0 : Math.min(t, 40) * .3), 372) + push * 9;   // stop short of the road flare (y 394)
    const g = groundAt(sNow);
    const eyeY = g.pos.y;
    const sway = REDUCED ? 0 : 1 - rise;
    g.pos.y += Math.sin(t * 1.7) * .000012 * sway; g.pos.x += Math.sin(t * .6) * .00003 * sway;
    g.tgt.x += mouseX * .004 * sway; g.tgt.y -= mouseY * .002 * sway;
    const mp = mapPose(p >= 1 ? pose : 'state');
    if (rise <= 0) { desPos.copy(g.pos); desTgt.copy(g.tgt); }
    else {
      // bezier: climb along the road, then swing back to the tilted overview
      const P0 = g.pos, P1 = W.toWorld(LANE_X, sNow + 3000, 2500), P2 = mp.pos.clone().add(new THREE.Vector3(0, 40, -60)), P3 = mp.pos;
      const u = rise, iu = 1 - u;
      desPos.set(0, 0, 0).addScaledVector(P0, iu * iu * iu).addScaledVector(P1, 3 * iu * iu * u).addScaledVector(P2, 3 * iu * u * u).addScaledVector(P3, u * u * u);
      const lookAhead = W.toWorld(LANE_X, sNow + 120 + rise * 30000, 0);
      desTgt.lerpVectors(lookAhead, mp.tgt, smooth(.1, .75, rise));
    }
    if (p >= 1 && !REDUCED) { const s = desPos.distanceTo(desTgt) / 200; desPos.x += (mouseX * 6 + Math.sin(t * .08) * 3) * s; desPos.z += mouseY * 4 * s; }
    const k = 1 - Math.exp(-dt * (rise > 0 && rise < 1 ? 7 : lerp(3.2, 8, smooth(.002, .05, Math.abs(camPos.y - desPos.y)))));   // catch up fast when scrolled back down from the air
    camPos.lerp(desPos, k); camTgt.lerp(desTgt, k);
    camera.position.copy(camPos); camera.lookAt(camTgt);

    const alt = Math.max(camPos.y, .0008);
    camera.near = clamp(alt * .12, .00015, 8); camera.far = clamp(alt * 40 + 25, 25, 3000); camera.updateProjectionMatrix();
    sky.position.copy(camPos); sky.scale.setScalar(camera.far * .9);

    // atmosphere: thick fog low, almost none high
    const hi = smooth(.002, 25, alt);
    scene.fog.density = clamp(.3 / alt, .0018, 7.5);
    sky.material.uniforms.uCity.value = 1 - smooth(0, .2, hi);
    bloom.strength = lerp(.9, .45, hi); bloom.threshold = lerp(.78, .85, hi); bloom.radius = lerp(.6, .4, hi);
    const ground = 1 - smooth(.01, .3, alt);
    W.update(t, camera, ground, sNow);
    slab.visible = alt > .03; context.visible = alt > .03;
    scene.environmentIntensity = lerp(.16, 1.4, hi);
    hemi.intensity = lerp(.12, .7, hi); moon.intensity = lerp(.08, .6, hi);
    finish.uniforms.uT.value = t; finish.uniforms.uCA.value = lerp(1.4, .6, hi);
    rainMat.uniforms.uT.value = t; rainMat.uniforms.uC.value.copy(camPos); camera.getWorldDirection(rainMat.uniforms.uF.value); rainMat.uniforms.uA.value = ground * (1 - smooth(.3, .5, p)) * (CAB ? lerp(.35, 1, smooth(.02, .2, rise)) : 1);
    cab.uniforms.uT.value = WIPE_T >= 0 ? WIPE_T : t; cab.uniforms.uM.value.set(mouseX, mouseY);
    cab.uniforms.uRise.value = Math.max(push, smooth(.0004, .006, Math.abs(camPos.y - eyeY)));
    cab.uniforms.uA.value = 1;   // cabin waits until the camera is actually back in the seat (fast scroll-back)
    rain.visible = ground * (1 - smooth(.3, .5, p)) > .01;
    sky.material.uniforms.uBelow.value = 1 - hi * .7;
    sky.material.uniforms.uSoft.value = .02 + .3 * smooth(.004, .6, alt) * (1 - hi); sky.material.uniforms.uHorK.value = lerp(1, .3, smooth(0, .25, hi));

    // map layers
    const mapA = smooth(.05, 4, alt), inMap = p >= 1;
    const focus = 'all', roadsOn = inMap && pose === 'roads';
    NEAR.uCar.value.set(camTgt.x, camTgt.z); NEAR.uNearR.value = .4 + alt * 2.2; NEAR.uNearA.value = smooth(.015, .4, alt) * (1 - smooth(20, 60, alt));
    roadMats.forEach((m, i) => m.uniforms.opacity.value = roadBase[i] * Math.max(mapA, NEAR.uNearA.value * .9) * (roadsOn ? .3 : .8) * (1 - chartK));
    us13Mat.uniforms.opacity.value += ((roadsOn ? 1 : 0) * mapA - us13Mat.uniforms.opacity.value) * Math.min(1, dt * 4);
    // land stays night-dark low down and only turns map-blue high up (no flat blue wash mid-climb)
    const look = smooth(6, 70, alt);
    slab.material.color.lerpColors(LAND_LO, LAND_HI, look).lerp(WATER_C, chartK); neighbours.material.color.lerpColors(NB_LO, NB_HI, look).lerp(WATER_C, chartK);   // charts own the screen: the map dissolves into the night
    WAVE.uRadius.value = REDUCED ? (p > .5 ? 400 : 0) : lerp(0, 175, smooth(.42, .97, p));
    borderMat.opacity = mapA * .5 * (1 - chartK); coastMat.opacity = mapA * .5 * (1 - chartK); countyMat.opacity = mapA * (pose === 'state' || pose === 'facts' ? .22 : .1) * (1 - chartK);
    neighbours.visible = slab.visible;
    // heat: crossfade to the field for the current focus / year
    const want = focus !== 'all' ? focus : (year || 'all');
    if (want !== heatKey && heatMat.uniforms.uMix.value <= 0) { heatMat.uniforms.tB.value = fields[want]; heatKey = want; heatMat.uniforms.uMix.value = .0001; }
    if (heatMat.uniforms.uMix.value > 0) { heatMat.uniforms.uMix.value = Math.min(1, heatMat.uniforms.uMix.value + dt * 2.5);
      if (heatMat.uniforms.uMix.value >= 1) { heatMat.uniforms.tA.value = heatMat.uniforms.tB.value; heatMat.uniforms.uMix.value = 0; } }
    heatMat.uniforms.uA.value = mapA * lerp(.3, .95, smooth(40, 170, camPos.distanceTo(camTgt))) * (roadsOn ? .45 : 1) * smooth(15, 70, alt) * (1 - chartK) * heatK.v;   // no red wash while still climbing   // close-ups lean on the dots, not the glow
    pMat.uniforms.uTime.value = t;
    pMat.uniforms.uProj.value = renderer.getPixelRatio() * innerHeight / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2));
    pMat.uniforms.uSize.value = clamp(alt * .0048, .03, .9);
    const keep = FOCUS[focus];
    let shownC = 0, shownD = 0;
    for (let i = 0; i < N; i++) { const tg = ((!year || cYear[i] === year) && keep(i)) ? 1 : 0; cOn[i] += (tg - cOn[i]) * Math.min(1, dt * 6);
      if (Math.hypot(cPos[i * 3] - WAVE.uCenter.value.x, cPos[i * 3 + 2] - WAVE.uCenter.value.y) + cSeed[i] * 4 < WAVE.uRadius.value && (!year || cYear[i] === year)) { shownC++; shownD += cFat[i]; } }
    onAttr.needsUpdate = true;
    if (shownC !== lastC) { lastC = shownC; cntC.textContent = shownC; cntD.textContent = shownD; }

    updateUnits(dt, inMap && CHARTS.has(pose) ? pose : 'home');
    // labels: project, fade in/out per step
    labels.style.opacity = smooth(.9, 1, p);
    const show = new Set(inMap ? SHOW[pose] || SHOW.state : []);
    if (p > .85) for (const lb of allLabels) {
      lb.on += ((show.has(lb) ? 1 : 0) - lb.on) * Math.min(1, dt * 5);
      tmpV.copy(lb.v).project(camera);
      lb.el.style.opacity = lb.on.toFixed(3);
      lb.el.style.transform = `translate(${((tmpV.x * .5 + .5) * innerWidth).toFixed(1)}px, ${((-tmpV.y * .5 + .5) * innerHeight).toFixed(1)}px)`;
      lb.el.style.visibility = tmpV.z < 1 && lb.on > .01 ? 'visible' : 'hidden';
    }

    if ((++hazeTick & 31) === 1) scene.traverse(o => { for (const mt of [].concat(o.material || [])) if (mt.fog !== false && !mt.userData.haze) {
      mt.userData.haze = 1; const prev = mt.onBeforeCompile; mt.onBeforeCompile = function (sh, r) { prev && prev.call(this, sh, r); sh.uniforms.uHaze = HAZE; }; mt.needsUpdate = true; } });
    composer.render();
  }
  const dbg = new URLSearchParams(location.search);
  history.scrollRestoration = 'manual';
  if (dbg.has('s')) { const go = () => scrollTo(0, +dbg.get('s')); go(); setTimeout(go, 300); setTimeout(go, 1200); }
  if (dbg.has('pose')) setTimeout(() => { pose = dbg.get('pose'); }, 50);
  if (dbg.has('year')) document.querySelector(`.years [data-year="${dbg.get('year')}"]`)?.click();
  frame();

  addEventListener('resize', () => {
    camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix();
    renderer.setSize(innerWidth, innerHeight); composer.setSize(innerWidth, innerHeight); bloom.resolution.set(innerWidth, innerHeight); finish.uniforms.uRes.value.set(innerWidth, innerHeight); cab.uniforms.uRes.value.set(innerWidth, innerHeight); buildLayouts();
  });
  window.__story = { scene, camera, data, renderer, W, cab };
}

// ---------- shared DOM bits ----------
const YEAR_TEXT = {
  0: ['Fatal crashes, 2020–2024', '625 crashes and 672 deaths on the map.'],
  2020: ['Fatal crashes, 2020', '103 fatal crashes and 115 deaths.'],
  2021: ['Fatal crashes, 2021', '131 fatal crashes and 135 deaths.'],
  2022: ['Fatal crashes, 2022', '142 fatal crashes and 161 deaths.'],
  2023: ['Fatal crashes, 2023', '128 fatal crashes and 135 deaths.'],
  2024: ['Fatal crashes, 2024', 'FARS records 121 fatal crashes and 126 deaths in Delaware.'],
};
function initYears(onChange) {
  const btns = [...document.querySelectorAll('.years button')];
  btns.forEach(b => b.addEventListener('click', () => {
    const y = +b.dataset.year;
    btns.forEach(x => x.setAttribute('aria-pressed', String(x === b)));
    const [l, txt] = YEAR_TEXT[y]; $('.yc-label').textContent = l; $('.yc-text').textContent = txt;
    onChange(y);
  }));
}
function initDomOnly() { initYears(() => {}); document.querySelector('.map-chapter').classList.add('in'); }

// ---------- textures ----------
function noiseTex(size, lo, hi, streaky = false) {
  const c = document.createElement('canvas'); c.width = c.height = size; const x = c.getContext('2d');
  const img = x.createImageData(size, size);
  for (let i = 0; i < size * size; i++) {
    const px = i % size, py = (i / size) | 0;
    let v = Math.random();
    if (streaky) v = .5 * v + .5 * (.5 + .5 * Math.sin(px * .9 + Math.sin(py * .05) * 3)); // tyre-polished bands
    const g = (lo + (hi - lo) * v) * 255; img.data.set([g, g, g, 255], i * 4);
  }
  x.putImageData(img, 0, 0);
  if (!streaky) { x.globalAlpha = .25; x.filter = 'blur(6px)'; x.drawImage(c, 0, 0); }
  const t = new THREE.CanvasTexture(c); if (!streaky) t.colorSpace = THREE.SRGBColorSpace; return t;
}
function dotTexture() {
  const c = document.createElement('canvas'); c.width = c.height = 32; const x = c.getContext('2d');
  const g = x.createRadialGradient(16, 16, 0, 16, 16, 16); g.addColorStop(0, '#fff'); g.addColorStop(.4, 'rgba(255,255,255,.5)'); g.addColorStop(1, 'rgba(255,255,255,0)');
  x.fillStyle = g; x.fillRect(0, 0, 32, 32); return new THREE.CanvasTexture(c);
}
function streakTexture() {
  const c = document.createElement('canvas'); c.width = 64; c.height = 512; const x = c.getContext('2d');
  const g = x.createRadialGradient(32, 0, 0, 32, 0, 512);
  g.addColorStop(0, 'rgba(255,255,255,1)'); g.addColorStop(.25, 'rgba(255,255,255,.35)'); g.addColorStop(1, 'rgba(255,255,255,0)');
  x.fillStyle = g; x.fillRect(0, 0, 64, 512);
  const h = x.createLinearGradient(0, 0, 64, 0); h.addColorStop(0, 'rgba(0,0,0,1)'); h.addColorStop(.5, 'rgba(0,0,0,0)'); h.addColorStop(1, 'rgba(0,0,0,1)');
  x.globalCompositeOperation = 'destination-out'; x.fillStyle = h; x.fillRect(0, 0, 64, 512);
  return new THREE.CanvasTexture(c);
}

// ---------- Get your report: reveal + count-up once, when it scrolls in
{
  const sec = document.querySelector('.get-report');
  if (sec) {
    const fmt = (v, d, s) => (v < 0 ? '-' : '') + Math.abs(v).toFixed(d) + s;
    const run = () => sec.querySelectorAll('[data-count]').forEach(el => {
      const to = +el.dataset.count, d = +el.dataset.dec, s = el.dataset.suf, t0 = performance.now(), dur = 1400;
      if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
      const tick = now => { const k = Math.min(1, (now - t0) / dur), e = 1 - Math.pow(1 - k, 3); el.textContent = fmt(to * e, d, s); if (k < 1) requestAnimationFrame(tick); };
      requestAnimationFrame(tick);
    });
    new IntersectionObserver((es, o) => es.forEach(e => { if (e.isIntersecting) { sec.classList.add('in'); run(); o.disconnect(); } }), { threshold: .2 }).observe(sec);
  }
}

// ---------- comparison bars: reveal once
{
  const sec = document.querySelector('.compare');
  if (sec) new IntersectionObserver((es, o) => es.forEach(e => { if (e.isIntersecting) { sec.classList.add('in'); o.disconnect(); } }), { threshold: .25 }).observe(sec);
}

// ---------- closing road: perspective centre dashes + edge reflectors streaming toward the viewer (SVG, vanishing point 720,250)
{
  const grp = document.querySelector('.cl-move');
  if (grp) {
    const NS = 'http://www.w3.org/2000/svg', RM = matchMedia('(prefers-reduced-motion: reduce)').matches;
    const VX = 720, VY = 250, SPAN = 270, HALF = 840, ZN = 1, PER = 2.2, LEN = .9, N = 18;
    const mk = (tag, at) => { const e = document.createElementNS(NS, tag); for (const k in at) e.setAttribute(k, at[k]); grp.appendChild(e); return e; };
    const dashes = Array.from({ length: N }, () => mk('line', { stroke: '#cfd8f5', 'stroke-linecap': 'round' }));
    const refl = Array.from({ length: N * 2 }, (_, i) => mk('circle', { fill: i % 2 ? '#ff3b3f' : '#cfd8f5' }));
    let on = false, raf = 0; const t0 = performance.now();
    const frame = now => {
      const off = ((now - t0) / 1000 * 1.6) % PER;
      for (let i = 0; i < N; i++) {
        const z = ZN + i * PER - off + PER, d1 = ZN / z, d2 = ZN / (z + LEN), a = Math.min(1, d1 * 3) * Math.min(1, (z - ZN * .4) / .6);
        const e = dashes[i]; e.setAttribute('x1', VX); e.setAttribute('x2', VX); e.setAttribute('y1', VY + SPAN * d1); e.setAttribute('y2', VY + SPAN * d2);
        e.setAttribute('stroke-width', (6 * d1).toFixed(2)); e.setAttribute('stroke-opacity', (.38 * Math.max(0, a)).toFixed(3));
        const zr = ZN + i * PER * 1.5 - off * 1.5 + PER * 1.5, dr = ZN / zr, ar = Math.min(1, dr * 3) * .7;
        for (const s of [0, 1]) { const c = refl[i * 2 + s]; c.setAttribute('cx', VX + (s ? 1 : -1) * HALF * 1.06 * dr); c.setAttribute('cy', VY + SPAN * dr - 5 * dr); c.setAttribute('r', (3.2 * dr + .4).toFixed(2)); c.setAttribute('fill-opacity', ar.toFixed(3)); }
      }
      if (on && !RM) raf = requestAnimationFrame(frame);
    };
    frame(t0 + 400);
    new IntersectionObserver(es => es.forEach(e => { on = e.isIntersecting; cancelAnimationFrame(raf); if (on && !RM) raf = requestAnimationFrame(frame); })).observe(grp.closest('svg'));
  }
}

// ---------- report-required section: reveal once
{
  const sec = document.querySelector('.req');
  if (sec) new IntersectionObserver((es, o) => es.forEach(e => { if (e.isIntersecting) { sec.classList.add('in'); o.disconnect(); } }), { threshold: .2 }).observe(sec);
}

// ---------- traffic cameras: reveal once, crash dots pop in one by one
{
  const sec = document.querySelector('.cams');
  if (sec) {
    const place = () => sec.querySelectorAll('.cam-ring').forEach(r => { const R = r.clientWidth / 2; r.style.setProperty('--r', R + 'px'); });
    sec.querySelectorAll('.cam').forEach((cam, ci) => { const ds = cam.querySelectorAll('.cam-ring i');
      const P = 4.8, ph = ci * 1.37;                         // each camera sweeps on its own phase
      const fr = cam.querySelector('.cam-frame'); fr.style.setProperty('--ph', ph + 's');
      const sc = document.createElement('span'); sc.className = 'cam-scan'; fr.appendChild(sc);
      ds.forEach((d, i) => { const a = i / ds.length * 360; d.style.setProperty('--a', a + 'deg'); d.style.transitionDelay = (.5 + ci * .08 + i * .03) + 's';
        d.style.animationDelay = (a / 360 * P - ph - P * 4) + 's'; }); });
    place(); addEventListener('resize', place);
    new IntersectionObserver((es, o) => es.forEach(e => { if (e.isIntersecting) { sec.classList.add('in'); o.disconnect(); } }), { threshold: .2 }).observe(sec);
  }
}

// ---------- crash records: county chips + search + 10-row pages
{
  const sec = document.querySelector('.recs');
  if (sec) {
    const rows = [...sec.querySelectorAll('tbody tr')], input = sec.querySelector('.recs-search input'), chips = [...sec.querySelectorAll('.recs-chips button')];
    const pages = sec.querySelector('.recs-pages'), prev = sec.querySelector('[data-page="prev"]'), next = sec.querySelector('[data-page="next"]');
    const count = sec.querySelector('.recs-count'), empty = sec.querySelector('.recs-empty'), SIZE = 10;
    let county = '', page = 0;
    const render = () => {
      const q = input.value.trim().toLowerCase();
      const hit = rows.filter(r => (!county || r.dataset.county === county) && (!q || r.textContent.toLowerCase().includes(q)));
      const n = Math.max(1, Math.ceil(hit.length / SIZE)); page = Math.min(page, n - 1);
      rows.forEach(r => r.hidden = true); hit.slice(page * SIZE, page * SIZE + SIZE).forEach(r => r.hidden = false);
      empty.hidden = hit.length > 0;
      count.textContent = hit.length ? `Showing ${page * SIZE + 1}–${Math.min(hit.length, page * SIZE + SIZE)} of ${hit.length}` : '';
      pages.innerHTML = ''; for (let i = 0; i < n; i++) { const b = document.createElement('button'); b.type = 'button'; b.textContent = i + 1; b.className = i === page ? 'on' : ''; b.onclick = () => { page = i; render(); }; pages.appendChild(b); }
      prev.disabled = page === 0; next.disabled = page >= n - 1;
    };
    prev.onclick = () => { page--; render(); }; next.onclick = () => { page++; render(); };
    input.addEventListener('input', () => { page = 0; render(); });
    chips.forEach(b => b.onclick = () => { chips.forEach(x => x.classList.toggle('on', x === b)); county = b.dataset.county; page = 0; render(); });
    render();
    new IntersectionObserver((es, o) => es.forEach(e => { if (e.isIntersecting) { sec.classList.add('in'); o.disconnect(); } }), { threshold: .1 }).observe(sec);
  }
}

// ---------- FAQ accordion
document.querySelectorAll('.faq-item button').forEach(b => b.addEventListener('click', () => {
  const it = b.closest('.faq-item'), open = !it.classList.contains('open');
  it.classList.toggle('open', open); b.setAttribute('aria-expanded', open);
}));
