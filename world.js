// Baked night-road world (Blender → GLB) placed inside the km-scale story scene.
// Blender coords (metres): x = right of the driver, y = north along US-13, z = up. glTF: (x, z, -y).
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { Reflector } from 'three/addons/objects/Reflector.js';

const KM = 0.001;
const GROUND = /^(Road_NB|Road_SB|Median|VergeR|VergeL|EdgeL|EdgeR|LaneNB|LaneSB|EdgeL_SB|EdgeR_SB|Rumble)/;
const ROAD = /^(Road_NB|Road_SB)/;
const MARK = /^(EdgeL|EdgeR|LaneNB|LaneSB|EdgeL_SB|EdgeR_SB|Rumble)/;

export async function loadWorld({ scene, renderer, origin, dir, onProgress, reduced }) {
  const [meta, atlasMeta] = await Promise.all([fetch('world/world.json').then(r => r.json()), fetch('world/trees_atlas.json').then(r => r.json())]);
  const draco = new DRACOLoader().setDecoderPath('https://cdn.jsdelivr.net/npm/three@0.170.0/examples/jsm/libs/draco/gltf/');
  const loader = new GLTFLoader().setDRACOLoader(draco);
  const tl = new THREE.TextureLoader();
  const loadTex = (u, srgb) => new Promise(res => tl.load(u, t => { if (srgb) t.colorSpace = THREE.SRGBColorSpace; res(t); }));
  const [gltf, carGltf, lmBase, lmHaz, atlas] = await Promise.all([
    new Promise((res, rej) => loader.load('world/world.glb', res, e => onProgress?.(e.loaded / (e.total || 2e6)), rej)),
    new Promise((res, rej) => loader.load('world/car.glb', res, undefined, rej)),
    loadTex('world/lm_base.webp'), loadTex('world/lm_hazard.webp'), loadTex('world/trees_atlas.webp', true),
  ]);
  for (const t of [lmBase, lmHaz]) { t.flipY = false; t.channel = 1; t.colorSpace = THREE.NoColorSpace; t.generateMipmaps = true; t.anisotropy = 4;
    const f = meta.lm_crop || 0; t.repeat.set(1, 1 / (1 - f)); t.offset.set(0, -f / (1 - f)); }   // the start of the world is trimmed: rows before the cut were dropped

  // ---------- placement: Blender (0,0,0) at `origin`, Blender +Y along `dir`
  const group = new THREE.Group();
  group.position.copy(origin); group.position.y += .0006;   // sit 60 cm above the map slab (hidden at ground level anyway)
  group.rotation.y = Math.atan2(-dir.x, -dir.z);
  group.scale.setScalar(KM);
  scene.add(group);
  group.add(gltf.scene);
  group.updateMatrixWorld(true);
  const B = (x, y, z) => new THREE.Vector3(x, z, -y);                       // Blender → group-local
  const toWorld = (x, y, z, out = new THREE.Vector3()) => out.copy(B(x, y, z)).applyMatrix4(group.matrixWorld);

  // ---------- edge fade: the world dissolves into the fog near its borders, so from the air there is no hard end
  const eo = toWorld(0, 0, 0), ex = toWorld(1, 0, 0).sub(eo), ey = toWorld(0, 1, 0).sub(eo);
  const EU = { uEO: { value: eo }, uEX: { value: ex.divideScalar(ex.lengthSq()) }, uEY: { value: ey.divideScalar(ey.lengthSq()) },
    uEXt: { value: new THREE.Vector4(meta.extent.x[0], meta.extent.x[1], meta.extent.y[0], meta.extent.y[1]) }, uWorldA: { value: 1 }, uFrame: { value: 0 } };
  const faded = new WeakSet();
  const edgeFade = m => {
    if (!m || faded.has(m)) return; faded.add(m);
    const prev = m.onBeforeCompile, prevKey = m.customProgramCacheKey?.bind(m);
    m.onBeforeCompile = (sh, r) => {
      prev?.call(m, sh, r);
      Object.assign(sh.uniforms, EU);
      sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vEdgeW;')
        .replace('#include <project_vertex>', `#include <project_vertex>
          vec4 ewp = vec4(transformed, 1.);
          #ifdef USE_INSTANCING
            ewp = instanceMatrix * ewp;
          #endif
          vEdgeW = (modelMatrix * ewp).xyz;`);
      sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vEdgeW; uniform vec3 uEO, uEX, uEY; uniform vec4 uEXt; uniform float uWorldA, uFrame;')
        .replace('#include <clipping_planes_fragment>', `#include <clipping_planes_fragment>
          {   // dithered dissolve: what is really behind (fog, sky, the map) shows through, so there is no colour seam
            vec3 dw = vEdgeW - uEO; float bx = dot(dw, uEX), by = dot(dw, uEY);
            float e = smoothstep(uEXt.w, uEXt.w - 520., by) * smoothstep(uEXt.z, uEXt.z + 90., by)
                    * smoothstep(uEXt.y, uEXt.y - 60., abs(bx)) * uWorldA;
            float ign = fract(52.9829189 * fract(dot(gl_FragCoord.xy + uFrame * vec2(5.588, 4.112), vec2(.06711056, .00583715))));
            if (e < .999 && e <= ign) discard;
          }`);
    };
    m.customProgramCacheKey = () => (prevKey ? prevKey() : '') + '|edge';
    m.needsUpdate = true;
  };

  // ---------- shared uniforms
  const U = {
    uTime: { value: 0 }, uHaz: { value: 1 }, uLmScale: { value: .55 },
    uGainBase: { value: meta.lm.base_gain }, uGainHaz: { value: meta.lm.hazard_gain },
    tHaz: { value: lmHaz }, tReflect: { value: null }, uReflMat: { value: new THREE.Matrix4() }, uReflInv: { value: new THREE.Matrix4() }, uWet: { value: 1 },
  };

  // ---------- wet-road reflections (planar mirror at road level, half resolution)
  const reflector = new Reflector(new THREE.PlaneGeometry(1, 1), {
    textureWidth: Math.floor(innerWidth * .5 * Math.min(devicePixelRatio, 1.5)), textureHeight: Math.floor(innerHeight * .5 * Math.min(devicePixelRatio, 1.5)), clipBias: .00001,
  });
  reflector.rotation.x = -Math.PI / 2; reflector.position.set(origin.x, .0006 + .00002, origin.z);   // the road surface (group lift + road z)
  reflector.material.colorWrite = false; reflector.material.depthWrite = false;   // render-to-texture only
  reflector.renderOrder = -5; reflector.frustumCulled = false;
  scene.add(reflector);
  U.tReflect.value = reflector.getRenderTarget().texture;
  U.uReflMat.value = reflector.material.uniforms.textureMatrix.value;
  reflector.updateMatrixWorld(true); U.uReflInv.value.copy(reflector.matrixWorld).invert();   // textureMatrix expects mirror-local coords

  // ---------- material pass
  const hazardMats = [], tailMats = [], headMats = [], reflMats = [];
  const carPaint = { Stopped: 0x30343b, Ahead1: 0x3a0b0b, Ahead2: 0x1e2228, On1: 0x2a2c30, On2: 0x15181d };
  const groundMeshes = [];
  gltf.scene.traverse(o => {
    if (!o.isMesh) return;
    const m = o.material; const name = o.name;
    if (GROUND.test(name) || GROUND.test(m.name)) {
      groundMeshes.push(o);
      if (!o.geometry.attributes.uv1 && o.geometry.attributes.uv) o.geometry.setAttribute('uv1', o.geometry.attributes.uv);
      m.lightMap = lmBase; m.lightMapIntensity = 1;
      if (ROAD.test(name)) { m.color.setRGB(.33, .33, .35); m.roughness = 1; m.metalness = 0; }
      else if (!MARK.test(name)) { m.color.multiplyScalar(.55); m.roughness = 1; }
      if (MARK.test(name)) { m.polygonOffset = true; m.polygonOffsetFactor = -2; m.polygonOffsetUnits = -2; }
      patchGround(m, ROAD.test(name), U);
      o.receiveShadow = true;
    }
    const mn = m.name || '';
    if (/_Hazard/.test(mn)) { m.toneMapped = false; hazardMats.push(m); }
    else if (/_Tail/.test(mn)) { m.emissiveIntensity = 3; tailMats.push(m); }
    else if (/_Head/.test(mn)) { m.emissiveIntensity = 6; headMats.push(m); }
    else if (/Reflector/.test(mn)) { m.emissiveIntensity = .9; reflMats.push(m); }
    else if (/FlareM/.test(mn)) { m.emissiveIntensity = 8; }
    else if (/SignWhite/.test(mn)) { m.emissiveIntensity = .15; }
  });

  // ---------- cars: one small sedan (car.glb) cloned for every car; lamps are built here
  const carRoots = {};
  const lampGeo = new THREE.BoxGeometry(1, 1, 1);
  const lampMat = (hex, k) => new THREE.MeshBasicMaterial({ color: new THREE.Color(hex).multiplyScalar(k), toneMapped: false });
  const tailM = lampMat(0xff1a10, 3), headM = lampMat(0xfff0dc, 4), hazM = lampMat(0xffa030, 1);
  hazardMats.push(hazM);
  for (const [k, c] of Object.entries(meta.cars)) {
    const root = new THREE.Group(); root.position.copy(B(c.pos[0], c.pos[1], 0)); root.rotation.y = c.rot; group.add(root); carRoots[k] = root;
    const body = carGltf.scene.clone(true);
    body.traverse(o => { if (!o.isMesh) return; const m = o.material;
      const paint = /body|paint/i.test(m.name || '');
      o.material = paint ? new THREE.MeshPhysicalMaterial({ map: m.map, normalMap: m.normalMap, color: new THREE.Color(carPaint[k]).multiplyScalar(2.2), roughness: .45, metalness: .5, clearcoat: 1, clearcoatRoughness: .06 })
                         : m.clone();
      o.castShadow = true; });
    root.add(body);
    const W = c.width, L = c.len, H = c.height;
    const lamp = (mat, x, y, z, sx, sy, sz) => { const l = new THREE.Mesh(lampGeo, mat); l.position.copy(B(x, y, z)); l.scale.set(sx, sz, sy); root.add(l); };
    const headOn = k.startsWith('On');
    for (const sx of [-1, 1]) {
      if (headOn) lamp(headM, sx * W * .34, L / 2 + .015, H * .48, W * .2, .03, .1);
      else lamp(tailM, sx * W * .36, -L / 2 - .015, H * .56, W * .2, .03, .11);
      if (c.hazard_local) { lamp(hazM, sx * W * .44, -L / 2 - .02, H * .56, .12, .03, .1); lamp(hazM, sx * W * .44, L / 2 + .02, H * .5, .12, .03, .08); }
    }
  }

  // ---------- trees: cross-quad impostors (2 side views per plant variant, grid atlas)
  const treeMat = new THREE.MeshStandardMaterial({ map: atlas, alphaTest: .45, side: THREE.DoubleSide, roughness: 1, metalness: 0, color: new THREE.Color(.5, .55, .6) });
  treeMat.onBeforeCompile = sh => {
    sh.fragmentShader = sh.fragmentShader.replace('#include <map_fragment>', `#include <map_fragment>
      diffuseColor.rgb *= mix(.5, 1.0, smoothstep(.0, .3, vTreeH));`).replace('#include <common>', '#include <common>\nvarying float vTreeH;');
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nattribute float aTreeH; varying float vTreeH;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvTreeH = aTreeH;');
  };
  const cellUV = i => { const r = Math.floor(i / atlasMeta.cols), c = i % atlasMeta.cols;
    return [c / atlasMeta.cols, 1 - (r + 1) / atlasMeta.rows, 1 / atlasMeta.cols, 1 / atlasMeta.rows]; };
  const byVar = {};
  for (const t of meta.trees) (byVar[t[0]] ||= []).push(t);
  const dummy = new THREE.Object3D();
  for (const [key, list] of Object.entries(byVar)) {
    const v = atlasMeta.variants[key]; if (!v) continue;
    const g = crossQuad(v.w, v.h, cellUV(v.cells[0]), cellUV(v.cells[1]));
    const im = new THREE.InstancedMesh(g, treeMat, list.length);
    list.forEach(([, x, y, r, s], i) => {
      dummy.position.copy(B(x, y, groundZ(x, y) - .05)); dummy.rotation.set(0, r, 0); dummy.scale.setScalar(s); dummy.updateMatrix(); im.setMatrixAt(i, dummy.matrix);
    });
    im.frustumCulled = false; group.add(im);
  }

  // ---------- light glows (sprites) + light cones
  group.traverse(o => { if (o.isMesh) (Array.isArray(o.material) ? o.material : [o.material]).forEach(edgeFade); });
  const glowTex = glowTexture();
  const glows = [];
  function glow(colorHex, sizeM, parent, local, intensity = 1) {
    const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex, color: new THREE.Color(colorHex).multiplyScalar(intensity), blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, toneMapped: false, fog: false }));
    s.scale.setScalar(sizeM); s.position.copy(local); parent.add(s); glows.push(s); return s;
  }
  const hazGlows = [];
  const sm = meta.cars.Stopped;
  if (carRoots.Stopped && sm.hazard_local) sm.hazard_local.forEach(([x, y, z]) => hazGlows.push(glow(0xffa030, 1.6, carRoots.Stopped, B(x, y, z), 1.4)));
  for (const k of ['Ahead1', 'Ahead2', 'Stopped']) {
    const c = meta.cars[k], r = carRoots[k]; if (!r) continue;
    for (const sx of [-1, 1]) glow(0xff2014, 1.3, r, B(sx * c.width * .36, -c.len / 2 - .05, c.height * .56), .9);
  }
  for (const k of ['On1', 'On2']) {
    const c = meta.cars[k], r = carRoots[k]; if (!r) continue;
    for (const sx of [-1, 1]) glow(0xfff0dc, 5.5, r, B(sx * c.width * .34, c.len / 2 + .05, c.height * .48), 1.6);
  }
  const flareGlow = glow(0xff3a18, 3.2, group, B(meta.flare[0], meta.flare[1], .3), 1.4);

  // headlights: two spots (one casts shadows), attached later to the camera each frame
  const heads = [-.7, .7].map((sx, i) => {
    const l = new THREE.SpotLight(0xfff0dc, 0, .16, THREE.MathUtils.degToRad(22), .65, 2);
    if (i === 0) { l.castShadow = true; l.shadow.mapSize.set(1024, 1024); l.shadow.camera.near = .0005; l.shadow.camera.far = .14; l.shadow.bias = -.00002; l.shadow.normalBias = .00002; }
    scene.add(l, l.target); return { l, sx };
  });
  renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  const beam = beamMesh(); scene.add(beam);
  { // the camera-attached beam and rain must not appear in the mirror
    const orig = reflector.onBeforeRender.bind(reflector);
    reflector.onBeforeRender = (...args) => { const bv = beam.visible; beam.visible = false; scene.userData.inMirror = true; orig(...args); scene.userData.inMirror = false; beam.visible = bv; };
  }

  // ---------- per-frame
  const tmp = new THREE.Vector3(), fwd = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0);
  const anim = { Ahead1: [meta.cars.Ahead1.pos[1], .0155], Ahead2: [meta.cars.Ahead2.pos[1], .0175], On1: [meta.cars.On1.pos[1], -.031], On2: [meta.cars.On2.pos[1], -.031] };
  const HEAD_I = +(new URLSearchParams(location.search).get('head') ?? .0009);
  function update(t, cam, ground /*0..1*/, roadY /*metres travelled*/) {
    U.uTime.value = t;
    // hazards: 1.5 Hz, ~55% duty, soft edges like real bulbs
    const ph = (t * 1.5) % 1, haz = ph < .55 ? smoothPulse(ph / .55) : 0;
    U.uHaz.value = haz;
    hazM.color.setRGB(1, .63, .19).multiplyScalar(.04 + 7 * haz);
    hazGlows.forEach(g => g.material.opacity = haz);
    flareGlow.material.opacity = .75 + .25 * Math.sin(t * 21) * Math.sin(t * 6.3);
    // traffic (metres along Blender Y; loops inside the world)
    for (const [k, [y0, v]] of Object.entries(anim)) {
      const r = carRoots[k]; if (!r) continue;
      const span = meta.extent.y[1] - meta.extent.y[0] - 50; let y = y0 + v * 1000 * t;
      y = meta.extent.y[0] + ((((y - meta.extent.y[0]) % span) + span) % span);
      if (k.startsWith('Ahead')) y = Math.max(y, roadY + 60 + (k === 'Ahead2' ? 180 : 0));
      const p = B(meta.cars[k].pos[0], y, 0); r.position.copy(p);
    }
    // headlights follow the camera
    cam.getWorldDirection(fwd);
    heads.forEach(({ l, sx }, i) => {
      l.intensity = ground * HEAD_I * (i === 0 ? 1 : .8);
      tmp.crossVectors(fwd, up).normalize();
      l.position.copy(cam.position).addScaledVector(tmp, sx * .0007).addScaledVector(up, -.0006);
      l.target.position.copy(l.position).addScaledVector(fwd, .05).addScaledVector(up, -.0045);
    });
    beam.visible = ground > .02;
    beam.position.copy(heads[0].l.position).lerp(heads[1].l.position, .5);
    beam.lookAt(tmp.copy(beam.position).addScaledVector(fwd, 1).addScaledVector(up, -.06));
    beam.material.uniforms.uA.value = ground * .3;
    reflector.visible = ground > .02;
    U.uWet.value = ground;
    glows.forEach(g => g.visible = ground > .01);
    // the world dissolves as we climb (gone by ~900 m), and frees the GPU once it is gone
    const wa = 1 - Math.min(1, Math.max(0, (cam.position.y - .12) / .75));
    EU.uWorldA.value = wa * wa * (3 - 2 * wa); EU.uFrame.value = (EU.uFrame.value + 1) % 64;
    group.visible = wa > 0;
  }

  function groundZ(x, y) {   // matches world.py verge_z
    const a = Math.abs(x);
    const ditch = 11.5 < a && a < 18.5 ? -.7 * Math.sin(Math.PI * Math.min(1, Math.max(0, (a - 11.5) / 7))) ** 2 : 0;
    const roll = .35 * Math.sin(y * .011 + x * .043) * Math.min(1, Math.max(0, (a - 22) / 30));
    return -.06 + ditch + roll;
  }

  return { group, meta, toWorld, update, reflector, groundMeshes };
}

// ---------- ground shader patch: decoded lightmaps + hazard map + wet puddles + planar reflections
const REFL_K = (+(new URLSearchParams(location.search).get('refl') ?? 1.7)).toFixed(3);
function patchGround(m, isRoad, U) {
  m.onBeforeCompile = sh => {
    Object.assign(sh.uniforms, U);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWPos; varying vec4 vRefl; uniform mat4 uReflMat, uReflInv;')
      .replace('#include <worldpos_vertex>', '#include <worldpos_vertex>\nvec4 wp4 = modelMatrix * vec4(transformed, 1.0); vWPos = wp4.xyz; vRefl = uReflMat * uReflInv * wp4;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
        varying vec3 vWPos; varying vec4 vRefl;
        uniform sampler2D tHaz, tReflect; uniform float uHaz, uGainBase, uGainHaz, uLmScale, uWet, uTime;
        float h21(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
        float vnoise(vec2 p){ vec2 i = floor(p), f = fract(p); f = f*f*(3.-2.*f);
          return mix(mix(h21(i), h21(i+vec2(1,0)), f.x), mix(h21(i+vec2(0,1)), h21(i+vec2(1,1)), f.x), f.y); }
        float fbm(vec2 p){ float a = .5, s = 0.; for (int i = 0; i < 4; i++){ s += a * vnoise(p); p *= 2.03; a *= .5; } return s; }
        float wetMask(){ vec2 p = vWPos.xz * 1000.;            // metres
          float puddles = smoothstep(.52, .6, fbm(p * .11));
          return ${isRoad ? 'max(puddles, .35)' : '.0'}; }`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
        float wet = wetMask() * uWet;
        roughnessFactor = mix(clamp(roughnessFactor * ${isRoad ? '.75' : '1.'}, .25, 1.), .04, wet * ${isRoad ? '1.' : '0.'});
        diffuseColor.rgb *= mix(1., ${isRoad ? '.42' : '.8'}, wet);       // wet asphalt goes dark; the light lives in its reflections`)
      .replace('vec3 lightMapIrradiance = lightMapTexel.rgb * lightMapIntensity;', `
        vec3 lmB = lightMapTexel.rgb; lmB = lmB * lmB / uGainBase;
        vec3 lmH = texture2D(tHaz, vLightMapUv).rgb; lmH = lmH * lmH / uGainHaz;
        vec3 lightMapIrradiance = (lmB + lmH * uHaz * .9) * uLmScale * lightMapIntensity;`)
      .replace('#include <opaque_fragment>', isRoad ? `
        {
          vec2 ruv = vRefl.xy / vRefl.w;
          vec3 nrm = normalize(normal);
          ruv += nrm.xz * .035 * (1. - wet * .8);          // rough asphalt smears the reflection, puddles keep it sharp
          ruv.y += (fbm(vWPos.xz * 1000. * vec2(.6, .06) + uTime * .2) - .5) * .012 * (1. - wet);
          // wet asphalt stretches reflections vertically (anisotropic glints); puddles stay sharper
          float spread = mix(.05, .012, wet);
          vec3 refl = vec3(0.); float wsum = 0.;
          for (int i = 0; i < 9; i++) {
            float o = (float(i) - 4.) / 4.;
            float wgt = exp(-o * o * 2.);
            vec3 sm = texture2D(tReflect, ruv + vec2(o * spread * .06, o * spread)).rgb;
            refl += min(sm, vec3(6.)) * wgt; wsum += wgt;
          }
          refl /= wsum;
          refl = (any(isnan(refl)) || any(isinf(refl))) ? vec3(0.) : refl;
          float fres = pow(1. - clamp(dot(normalize(cameraPosition - vWPos), vec3(0., 1., 0.)), 0., 1.), 3.);
          refl *= mix(.35, 1., fres);
          float k = mix(.12, .9, wet) * uWet * ${REFL_K};
          outgoingLight += refl * k;
        }
        #include <opaque_fragment>` : '#include <opaque_fragment>');
  };
  m.customProgramCacheKey = () => 'ground' + (isRoad ? 'R' : 'G');
}

function crossQuad(w, h, c0, c1) {
  const g = new THREE.BufferGeometry(); const P = [], UV = [], UV1 = [], I = [];
  [[c0, 0], [c1, Math.PI / 2]].forEach(([[u, v, du, dv], a], q) => {
    const cx = Math.cos(a) * w / 2, cz = -Math.sin(a) * w / 2, b = q * 4;
    P.push(-cx, 0, -cz, cx, 0, cz, cx, h, cz, -cx, h, -cz);
    UV.push(u, v, u + du, v, u + du, v + dv, u, v + dv);
    UV1.push(0, 0, 1, 1);
    I.push(b, b + 1, b + 2, b, b + 2, b + 3);
  });
  g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(UV, 2));
  g.setAttribute('aTreeH', new THREE.Float32BufferAttribute(UV1, 1)); g.setIndex(I);
  g.computeVertexNormals(); return g;
}

function smoothPulse(x) { return Math.min(1, x * 8) * Math.min(1, (1 - x) * 5); }

function glowTexture() {
  const c = document.createElement('canvas'); c.width = c.height = 128; const x = c.getContext('2d');
  const g = x.createRadialGradient(64, 64, 0, 64, 64, 64);
  g.addColorStop(0, 'rgba(255,255,255,1)'); g.addColorStop(.08, 'rgba(255,255,255,.85)'); g.addColorStop(.25, 'rgba(255,255,255,.22)'); g.addColorStop(.6, 'rgba(255,255,255,.04)'); g.addColorStop(1, 'rgba(255,255,255,0)');
  x.fillStyle = g; x.fillRect(0, 0, 128, 128);
  // horizontal anamorphic streak
  const s = x.createLinearGradient(0, 64, 128, 64); s.addColorStop(0, 'rgba(255,255,255,0)'); s.addColorStop(.5, 'rgba(255,255,255,.35)'); s.addColorStop(1, 'rgba(255,255,255,0)');
  x.fillStyle = s; x.fillRect(0, 62, 128, 4);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
}

function beamMesh() {
  // a soft volumetric cone for our headlights (length 90 m, km units)
  const L = .09, R = .022;
  const g = new THREE.ConeGeometry(R, L, 48, 1, true); g.translate(0, -L / 2, 0); g.rotateX(-Math.PI / 2);
  const m = new THREE.ShaderMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
    uniforms: { uA: { value: 1 } },
    vertexShader: `varying vec3 vP; varying vec3 vN; varying vec3 vV; void main(){ vP = position; vec4 mv = modelViewMatrix * vec4(position,1.); vN = normalize(normalMatrix * normal); vV = normalize(-mv.xyz); gl_Position = projectionMatrix * mv; }`,
    fragmentShader: `varying vec3 vP; varying vec3 vN; varying vec3 vV; uniform float uA;
      void main(){ float along = clamp(-vP.z / ${L.toFixed(3)}, 0., 1.);
        float edge = pow(abs(dot(vN, vV)), 1.6);
        float a = edge * (1. - along) * smoothstep(0., .08, along) * .07 * uA;
        gl_FragColor = vec4(vec3(1., .93, .8) * a, a); }` });
  const mesh = new THREE.Mesh(g, m); mesh.frustumCulled = false; mesh.renderOrder = 6; return mesh;
}
