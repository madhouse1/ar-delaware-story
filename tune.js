// Colour tuning panel. Open with ?tune (or press T). Values persist in localStorage; "Copy values" puts JSON on the clipboard.
import GUI from 'https://cdn.jsdelivr.net/npm/lil-gui@0.19/+esm';
const KEY = 'ar-de-colours-v3';   // v3: crash data is cool white, red is the only accent
export function initTune(T) {
  const hex = c => '#' + c.getHexString();
  const ctl = {};   // name -> { get, set }
  const bind = (name, color, after) => { ctl[name] = { get: () => hex(color), set: v => { color.set(v); after && after(); } }; };
  // night scene
  bind('haze', T.haze); bind('fog', T.fog, T.onFog); bind('skyTop', T.zen);
  // map
  bind('land', T.landHi); bind('neighbours', T.nbHi); bind('water', T.water, T.onWater); bind('borders', T.border);
  bind('heatLow', T.h0); bind('heatMid', T.h1); bind('heatHot', T.h2);
  bind('dotGlow', T.dotGlow); bind('dotCore', T.dotCore); bind('route', T.route);
  // Ognen's picks (2026-12-02) are the defaults
  const PICK = { haze: '#243552', fog: '#0c1031', skyTop: '#010204', land: '#050a24', neighbours: '#030612', water: '#030612', borders: '#97a4e7',
    heatLow: '#252d52', heatMid: '#7c89bf', heatHot: '#eef1ff', dotGlow: '#8f9cd4', dotCore: '#ffffff', route: '#ff3b3f' };
  for (const k in PICK) ctl[k].set(PICK[k]);
  const defaults = Object.fromEntries(Object.entries(ctl).map(([k, c]) => [k, c.get()]));
  const nums = { hazeStrength: 1, heatStrength: 1.2 };
  const numDefaults = { ...nums };
  try { const s = JSON.parse(localStorage.getItem(KEY) || '{}'); for (const k in s) { if (ctl[k]) ctl[k].set(s[k]); else if (k in nums) nums[k] = s[k]; } } catch (e) {}
  T.setNums(nums);
  const open = new URLSearchParams(location.search).has('tune');
  let gui = null;
  const build = () => {
    gui = new GUI({ title: 'Colours' });
    const state = Object.fromEntries(Object.entries(ctl).map(([k, c]) => [k, c.get()]));
    const save = () => localStorage.setItem(KEY, JSON.stringify({ ...state, ...nums }));
    const f1 = gui.addFolder('Road at night');
    for (const k of ['haze', 'fog', 'skyTop']) f1.addColor(state, k).onChange(v => { ctl[k].set(v); save(); });
    f1.add(nums, 'hazeStrength', 0, 3, .01).name('haze strength').onChange(() => { T.setNums(nums); save(); });
    const f2 = gui.addFolder('Map');
    for (const k of ['land', 'neighbours', 'water', 'borders', 'route']) f2.addColor(state, k).onChange(v => { ctl[k].set(v); save(); });
    const f3 = gui.addFolder('Crash glow');
    for (const k of ['heatLow', 'heatMid', 'heatHot', 'dotGlow', 'dotCore']) f3.addColor(state, k).onChange(v => { ctl[k].set(v); save(); });
    f3.add(nums, 'heatStrength', 0, 2, .01).name('heat strength').onChange(() => { T.setNums(nums); save(); });
    gui.add({ copy: () => navigator.clipboard.writeText(JSON.stringify({ ...state, ...nums }, null, 2)) }, 'copy').name('Copy values');
    gui.add({ reset: () => { localStorage.removeItem(KEY); for (const k in defaults) ctl[k].set(defaults[k]); Object.assign(nums, numDefaults); T.setNums(nums); gui.destroy(); build(); } }, 'reset').name('Reset');
  };
  if (open) build();
  addEventListener('keydown', e => { if (e.key.toLowerCase() !== 't' || e.target.closest('input,textarea')) return; if (gui) { gui.destroy(); gui = null; } else build(); });
}
