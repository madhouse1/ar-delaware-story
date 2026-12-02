// Lower-page experiments: scroll-scrubbed data interludes + the search console. Plain script, no deps.
(() => {
  const RM = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
  const ease = t => t < .5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
  // progress of an element through the viewport: 0 when its top hits 85% of the screen, 1 when its centre reaches 45%
  const prog = el => { const r = el.getBoundingClientRect(); return RM ? 1 : clamp((innerHeight * .85 - r.top) / (innerHeight * .85 - (innerHeight * .45 - r.height / 2))); };
  const rnd = (s => () => (s = (s * 16807) % 2147483647) / 2147483647)(42);

  function setup(cv) { const d = Math.min(devicePixelRatio, 2), w = cv.clientWidth, h = cv.clientHeight; cv.width = w * d; cv.height = h * d; const g = cv.getContext('2d'); g.setTransform(d, 0, 0, d, 0, 0); return { g, w, h }; }
  const dot = (g, x, y, r, c, glow) => { if (glow) { g.shadowColor = c; g.shadowBlur = glow; } g.fillStyle = c; g.beginPath(); g.arc(x, y, r, 0, 7); g.fill(); g.shadowBlur = 0; };

  // ---- 1. After dark: 625 crash dots; 333 switch on as you scroll
  const dark = document.querySelector('#i-dark');
  const darkOrder = Array.from({ length: 625 }, (_, i) => i).sort(() => rnd() - .5).slice(0, 333);
  const darkRank = new Map(darkOrder.map((v, i) => [v, i]));
  function drawDark(k) {
    const cv = dark.querySelector('canvas'), { g, w } = setup(cv), n = 25, s = w / n, lit = Math.round(333 * ease(k));
    for (let i = 0; i < 625; i++) { const x = (i % n + .5) * s, y = ((i / n | 0) + .5) * s, r = darkRank.get(i);
      if (r !== undefined && r < lit) dot(g, x, y, s * .22, '#ff3b3f', 10); else dot(g, x, y, s * .16, 'rgba(160,175,220,.22)'); }
    dark.querySelector('.inter-big').textContent = Math.round(53 * ease(k)) + '%';
    dark.style.setProperty('--glow', 1 - .8 * k);
  }
  // ---- 2. Deadliest hour: 24-hour ring, a hand sweeps round and stops on 9p–10p
  const hour = document.querySelector('#i-hour');
  function drawHour(k) {
    const cv = hour.querySelector('canvas'), { g, w } = setup(cv), c = w / 2, R = w * .4, e = ease(k), hand = 21.5 * e;
    for (let hIdx = 0; hIdx < 24; hIdx++) {
      const a0 = (hIdx / 24) * Math.PI * 2 - Math.PI / 2 + .02, a1 = ((hIdx + 1) / 24) * Math.PI * 2 - Math.PI / 2 - .02, passed = hand >= hIdx + .5, hot = hIdx === 21;
      g.lineWidth = hot && passed ? w * .07 : w * .045; g.lineCap = 'butt';
      g.strokeStyle = hot && passed ? '#ff3b3f' : passed ? 'rgba(190,205,255,.55)' : 'rgba(160,175,220,.14)';
      if (hot && passed) { g.shadowColor = '#ff3b3f'; g.shadowBlur = 24; }
      g.beginPath(); g.arc(c, c, R, a0, a1); g.stroke(); g.shadowBlur = 0;
    }
    g.fillStyle = 'rgba(141,152,181,.8)'; g.font = `600 ${Math.max(10, w * .022)}px "IBM Plex Mono", monospace`; g.textAlign = 'center'; g.textBaseline = 'middle';
    [['12a', 0], ['6a', 6], ['12p', 12], ['6p', 18]].forEach(([t, hh]) => { const a = hh / 24 * Math.PI * 2 - Math.PI / 2; g.fillText(t, c + Math.cos(a) * R * .78, c + Math.sin(a) * R * .78); });
    const a = hand / 24 * Math.PI * 2 - Math.PI / 2; g.strokeStyle = '#eaeef7'; g.lineWidth = 2; g.beginPath(); g.moveTo(c, c); g.lineTo(c + Math.cos(a) * R * .62, c + Math.sin(a) * R * .62); g.stroke();
    dot(g, c, c, 5, '#eaeef7');
  }
  // ---- 3. Pedestrians: 672 deaths; the 140 pedestrians fall in red
  const ped = document.querySelector('#i-ped');
  const pedSet = new Set(Array.from({ length: 672 }, (_, i) => i).sort(() => rnd() - .5).slice(0, 140));
  const pedDelay = Array.from({ length: 672 }, () => rnd() * .55);
  function drawPed(k) {
    const cv = ped.querySelector('canvas'), { g, w, h } = setup(cv), cols = 28, rows = 24, s = w / cols;
    for (let i = 0; i < 672; i++) { const x = (i % cols + .5) * s, y0 = ((i / cols | 0) + .5) * s;
      if (pedSet.has(i)) { const t = ease(clamp((k - pedDelay[i]) / .45)); if (t <= 0) continue; dot(g, x, y0 - (1 - t) * h * .6, s * .24, `rgba(255,59,63,${t})`, 8); }
      else dot(g, x, y0, s * .17, 'rgba(160,175,220,.24)'); }
    ped.querySelector('.inter-big').textContent = Math.round(140 * ease(k));
  }
  const inters = [[dark, drawDark], [hour, drawHour], [ped, drawPed]].filter(([el]) => el);

  // ---- search console: types the three fields, runs a search bar, loops while on screen
  const sc = document.querySelector('.sc');
  if (sc) {
    const ins = [...sc.querySelectorAll('.sc-in')], bar = sc.querySelector('.sc-bar i'); let run = false, busy = false;
    const wait = ms => new Promise(r => setTimeout(r, ms));
    async function loop() {
      if (busy) return; busy = true;
      while (run) {
        ins.forEach(e => { e.textContent = ''; e.classList.remove('typing'); }); bar.style.transition = 'none'; bar.style.width = '0'; sc.classList.remove('searching');
        await wait(600);
        for (const e of ins) { e.classList.add('typing'); for (const ch of e.dataset.v) { e.textContent += ch; await wait(55 + Math.random() * 60); } await wait(250); e.classList.remove('typing'); }
        sc.classList.add('searching'); await wait(50); bar.style.transition = 'width 2.4s cubic-bezier(.4,.1,.2,1)'; bar.style.width = '100%';
        await wait(3400);
      }
      busy = false;
    }
    if (RM) { ins.forEach(e => e.textContent = e.dataset.v); bar.style.width = '100%'; }
    else new IntersectionObserver(es => es.forEach(e => { run = e.isIntersecting; if (run) loop(); }), { threshold: .3 }).observe(sc);
  }

  // ---- read more toggles
  document.querySelectorAll('.rm-btn').forEach(b => b.addEventListener('click', () => {
    const el = document.getElementById(b.getAttribute('aria-controls')), open = !el.classList.contains('open');
    el.classList.toggle('open', open); b.setAttribute('aria-expanded', open); b.textContent = open ? 'Read less' : 'Read more';
  }));

  let raf = 0;
  const frame = () => { raf = 0; inters.forEach(([el, fn]) => { const r = el.getBoundingClientRect(); if (r.bottom > -50 && r.top < innerHeight + 50) fn(prog(el)); }); };
  const req = () => { if (!raf) raf = requestAnimationFrame(frame); };
  addEventListener('scroll', req, { passive: true });
  addEventListener('resize', () => { inters.forEach(([el, fn]) => fn(prog(el))); req(); });
  const init = () => inters.forEach(([el, fn]) => fn(prog(el)));
  if (document.readyState === 'complete') init(); else addEventListener('load', init);
  setTimeout(init, 1500); setTimeout(init, 4000);   // the form iframe and fonts change page height after load
})();
