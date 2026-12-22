// Every .sld slider shows its value as lit LCD segments: --v (0..1) drives the track fill in shyoy.css. The value setter
// is wrapped per slider so values set from code (preset loads, saved looks) light the right segments too.
for (const el of document.querySelectorAll('.sld input[type=range]')) {
  const d = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
  const fill = () => { const lo = +el.min || 0, hi = +el.max || 100; el.style.setProperty('--v', (d.get.call(el) - lo) / (hi - lo)); };
  Object.defineProperty(el, 'value', { get() { return d.get.call(el); }, set(v) { d.set.call(el, v); fill(); }, configurable: true });
  el.addEventListener('input', fill); fill();
}
// model101: Faders, dials and switches, and the synth rack built from them.
// ---------- UI: faders ----------
const ui = {};
// called with (id) whenever a fader or dial is moved by hand; the performance strip (strip.js) uses it to keep both copies in step
const onMove = [];
// Every fader and dial registers under its key (its param id; 'b:' + id on the bend board), so the 3D panel can move
// it through the app's own setter (v0.40.0: the per-control step sequencers that used this are gone)
const ctlRegs = {};   // key -> [{ el, paint, get, set }]
function ctlReg(key, el, c) { (ctlRegs[key] = (ctlRegs[key] || []).filter(r => r.el.isConnected)).push({ el, ...c }); }
function fader(def, mount) {
  const id = def.f, store = def.bend ? state.bend : null;
  const get = () => (def.bend ? state.bend : state.params)[id];
  const el = document.createElement('div'); el.className = 'fdr' + (def.bend ? ' bend' : '');
  el.innerHTML = `<div class="track" role="slider" tabindex="0" id="f-${id}" aria-label="${def.label}" aria-valuemin="0" aria-valuemax="100"><div class="fill"></div><div class="sqm"></div><div class="ticks"></div><div class="cap"></div></div><label for="f-${id}">${def.label}</label><output></output>`;
  const tr = el.querySelector('.track'), cap = el.querySelector('.cap'), out = el.querySelector('output');
  const key = def.bend ? 'b:' + id : id;
  // paint: what the fader shows
  const paint = (v) => {
    cap.style.top = (9 + (1 - v) * (112 - 18)) + 'px'; tr.style.setProperty('--v', v);
    tr.setAttribute('aria-valuenow', Math.round(v * 100)); const t = def.fmt(v); out.textContent = t; tr.setAttribute('aria-valuetext', t);
    if (def.bend) out.classList.toggle('off', Math.abs(v - def.def) > 0.004);
  };
  const set = (v, send = true) => {
    v = Math.max(0, Math.min(1, v));
    (def.bend ? state.bend : state.params)[id] = v; paint(v);
    if (send) { if (def.bend) post({ type: 'bend', b: bendPhysical(state.bend) }); else post({ type: 'param', id, v }); save(); if (!def.bend) for (const h of onMove) h(id); }
  };
  const fromY = (e) => { const r = tr.getBoundingClientRect(); return 1 - (e.clientY - r.top) / r.height; };
  let drag = null;
  tr.addEventListener('pointerdown', e => {
    if (e.button !== 0) return;
    tr.setPointerCapture(e.pointerId); boot();
    const cr = cap.getBoundingClientRect();
    if (e.clientY >= cr.top - 4 && e.clientY <= cr.bottom + 4) drag = { y: e.clientY, v: get() };
    else { set(fromY(e)); drag = { y: e.clientY, v: get() }; }
  });
  tr.addEventListener('pointermove', e => { if (!drag) return; const r = tr.getBoundingClientRect(); set(drag.v - (e.clientY - drag.y) / r.height * (e.shiftKey ? .2 : 1)); });
  tr.addEventListener('pointerup', () => drag = null); tr.addEventListener('pointercancel', () => drag = null);
  tr.addEventListener('dblclick', () => set(def.def));
  tr.addEventListener('wheel', e => { e.preventDefault(); set(get() - Math.sign(e.deltaY) * (e.shiftKey ? .005 : .02)); }, { passive: false });
  tr.addEventListener('keydown', e => {
    const st = e.shiftKey ? .1 : .01;
    if (e.key === 'ArrowUp' || e.key === 'ArrowRight') { set(get() + st); e.preventDefault(); }
    else if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') { set(get() - st); e.preventDefault(); }
    else if (e.key === 'Home') set(0); else if (e.key === 'End') set(1);
  });
  mount.appendChild(el);
  (def.bend ? bui : ui)[id] = v => set(v, false);
  set(get(), false);
  // the step sequencer's value heard, a marker across the track (null: none)
  const mod = (v) => { tr.classList.toggle('sq', v != null); if (v != null) tr.style.setProperty('--m', v); };
  ctlReg(key, el, { paint, mod, target: tr, cancel: () => { drag = null; }, get, set });
}
// A dial (the 303 app's look): a ring of wedge segments lit up to the value, readout above, label below.
// Vertical drag (Shift = fine), arrows / Page keys, Home/End, double-click resets.
const DIAL_A0 = -150, DIAL_SWEEP = 300, DIAL_SEGS = 24, DIAL_RI = 17.5, DIAL_RO = 28.5, DIAL_GAP = 2.6;
const dialSeg = (i) => {
  const w = DIAL_SWEEP / DIAL_SEGS, a0 = DIAL_A0 + i * w + DIAL_GAP / 2, a1 = DIAL_A0 + (i + 1) * w - DIAL_GAP / 2;
  const pt = (deg, r) => { const t = (deg - 90) * Math.PI / 180; return `${(32 + r * Math.cos(t)).toFixed(2)} ${(32 + r * Math.sin(t)).toFixed(2)}`; };
  return `M${pt(a0, DIAL_RO)}A${DIAL_RO} ${DIAL_RO} 0 0 1 ${pt(a1, DIAL_RO)}L${pt(a1, DIAL_RI)}A${DIAL_RI} ${DIAL_RI} 0 0 0 ${pt(a0, DIAL_RI)}Z`;
};
const DIAL_ALL = Array.from({ length: DIAL_SEGS }, (_, i) => dialSeg(i));
const DIAL_LIT = DIAL_ALL.map((_, i) => DIAL_ALL.slice(0, i + 1).join(''));
function dial(def, mount) {
  const id = def.f, get = () => state.params[id];
  const el = document.createElement('div'); el.className = 'dial';
  el.innerHTML = `<output></output><div class="knob" role="slider" tabindex="0" id="f-${id}" aria-label="${def.label}" aria-valuemin="0" aria-valuemax="100">` +
    `<svg viewBox="0 0 64 64" aria-hidden="true"><path class="trk" d="${DIAL_ALL.join('')}"/><path class="arc" d=""/><path class="sqm" d=""/></svg></div><label for="f-${id}">${def.label}</label>`;
  const kn = el.querySelector('.knob'), arc = el.querySelector('.arc'), out = el.querySelector('output');
  const paint = (v) => {
    const n = Math.round(v * DIAL_SEGS); arc.setAttribute('d', n ? DIAL_LIT[n - 1] : '');
    kn.setAttribute('aria-valuenow', Math.round(v * 100)); const t = def.fmt(v); out.textContent = t; kn.setAttribute('aria-valuetext', t);
  };
  const set = (v, send = true) => {
    v = Math.max(0, Math.min(1, v));
    state.params[id] = v; paint(v);
    if (send) { post({ type: 'param', id, v }); save(); for (const h of onMove) h(id); }
  };
  let drag = null;
  const end = () => { drag = null; el.classList.remove('active'); };
  kn.addEventListener('pointerdown', e => { if (e.button !== 0) return; kn.setPointerCapture(e.pointerId); boot(); drag = { y: e.clientY, v: get(), id: e.pointerId }; el.classList.add('active'); });
  kn.addEventListener('pointermove', e => {
    if (!drag || e.pointerId !== drag.id) return;
    if (e.pointerType === 'mouse' && !(e.buttons & 1)) { end(); return; }
    set(drag.v + (drag.y - e.clientY) / fitK() / (e.shiftKey ? 600 : 160));
  });
  kn.addEventListener('pointerup', end); kn.addEventListener('pointercancel', end); kn.addEventListener('lostpointercapture', end);
  kn.addEventListener('dblclick', () => set(def.def));
  kn.addEventListener('keydown', e => {
    const d = { ArrowUp: .02, ArrowRight: .02, ArrowDown: -.02, ArrowLeft: -.02, PageUp: .1, PageDown: -.1 }[e.key];
    if (d) { e.preventDefault(); set(get() + (e.shiftKey ? d / 4 : d)); }
    else if (e.key === 'Home') set(0); else if (e.key === 'End') set(1);
  });
  mount.appendChild(el);
  ui[id] = v => set(v, false);
  set(get(), false);
  // the step sequencer's value heard: a pointer across the ring (null: none)
  const sqm = el.querySelector('.sqm');
  const mod = (v) => {
    if (v == null) { sqm.setAttribute('d', ''); return; }
    const a = (DIAL_A0 + v * DIAL_SWEEP - 90) * Math.PI / 180, c = Math.cos(a), s = Math.sin(a), w = 2.1;
    const p = (r, d) => `${(32 + r * c - d * s).toFixed(2)} ${(32 + r * s + d * c).toFixed(2)}`;
    sqm.setAttribute('d', `M${p(13, -w)}L${p(35, -w)}L${p(35, w)}L${p(13, w)}Z`);
  };
  ctlReg(id, el, { paint, mod, target: kn, cancel: end, get, set });
}
const bui = {};
function switcher(def, mount) {
  const id = def.s, bucket = () => def.bend ? state.bend : state.params;
  const el = document.createElement('div'); el.className = 'sw'; el.setAttribute('role', 'group'); el.setAttribute('aria-label', def.label);
  el.innerHTML = `<span class="lab">${def.label}</span>` + def.opts.map((o, i) => `<button data-i="${i}" id="s-${id}-${i}"><span class="led"></span>${o}</button>`).join('');
  const btns = [...el.querySelectorAll('button')];
  const set = (v, send = true) => {
    bucket()[id] = v; btns.forEach((b, i) => b.setAttribute('aria-pressed', i === v ? 'true' : 'false'));
    if (send) { if (def.bend) post({ type: 'bend', b: bendPhysical(state.bend) }); else post({ type: 'param', id, v: def.val ? def.val(v) : v }); save(); }
    if (def.onSet) def.onSet(v);
  };
  btns.forEach(b => b.addEventListener('click', () => { boot(); set(+b.dataset.i); }));
  mount.appendChild(el);
  (def.bend ? bui : ui)[id] = v => set(v, false);
  set(bucket()[id], false);
}
const rack = document.getElementById('rack');
for (const m of RACK) {
  const sec = document.createElement('section'); sec.className = 'mod'; sec.setAttribute('aria-label', m.name);
  sec.innerHTML = `<h2>${m.name}<small>${m.sub}</small></h2><div class="ctrls"></div>`;
  // v0.23.0: spare width goes to each module by what it holds (a switch column is about 1.6 faders wide), so the
  // faders sit at an even pitch across a row instead of one sparse module (the VCA) taking an equal share
  sec.style.flexGrow = m.items.reduce((n, it) => n + (it.f ? 1 : 1.6), 0).toFixed(1);
  const c = sec.querySelector('.ctrls');
  for (const it of m.items) it.f ? fader(it, c) : switcher(it, c);
  rack.appendChild(sec);
}
for (const b of BENDER) fader(b, document.getElementById('benderSlot'));
switcher({ s: 'transpose', label: 'Transpose', opts: ['Low', 'Mid', 'High'], def: 1 }, document.getElementById('trSw'));
// ---------- type menus (the 303 app's drawTypeMenu; the performance strip's dial menus): a button showing the current choice and ▾, a menu below it with
// a ✓ by the current one. Arrow keys move, Enter picks, Escape or a click outside closes. Picking switches at once.
function typeMenu(el, pick) {
  el.innerHTML = `<button type="button" class="rm-btn" aria-haspopup="menu" aria-expanded="false" aria-label="${el.dataset.label}"></button><div class="fn-menu" role="menu" hidden></div>`;
  const btn = el.firstElementChild, menu = el.lastElementChild;
  const open = (on) => {
    menu.hidden = !on; btn.setAttribute('aria-expanded', on);
    if (on) (menu.querySelector('[aria-checked=true]') || menu.querySelector('button')).focus();
  };
  btn.onclick = () => { for (const m of document.querySelectorAll('.tmenu .fn-menu:not([hidden])')) if (m !== menu) m.parentElement.firstElementChild.click(); open(menu.hidden); };
  menu.addEventListener('click', (e) => { const b = e.target.closest('button[data-t]'); if (!b) return; open(false); boot(); pick(+b.dataset.t); btn.focus(); });
  menu.addEventListener('keydown', (e) => {
    const bs = [...menu.querySelectorAll('button')], j = bs.indexOf(document.activeElement);
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); open(false); btn.focus(); }
    else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); e.stopPropagation(); bs[(j + (e.key === 'ArrowDown' ? 1 : -1) + bs.length) % bs.length].focus(); }
  });
  document.addEventListener('pointerdown', (e) => { if (!menu.hidden && !el.contains(e.target)) open(false); });
}
function setTypeItems(el, names) {
  el.lastElementChild.innerHTML = names.map((n, i) => `<button type="button" role="menuitemradio" aria-checked="false" data-t="${i}">${n}</button>`).join('');
}
function drawTypeMenu(el, t) {
  const items = el.querySelectorAll('.fn-menu button');
  for (const b of items) b.setAttribute('aria-checked', +b.dataset.t === t);
  if (items[t]) el.firstElementChild.textContent = items[t].textContent;
}
