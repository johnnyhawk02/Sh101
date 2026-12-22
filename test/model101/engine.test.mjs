// Headless checks of the model101 engine. Run: node test/model101/engine.test.mjs
import assert from 'node:assert/strict';
import { dsp, make, render } from './load.mjs';
const { Circuit, VT } = dsp;
const S = { saw: .85, pulse: 0, sub: 0, noise: 0, cutoff: 1, reso: 0, vcfEnv: 0, vcfMod: 0, vcoMod: 0, kybd: .5, attack: 0, decay: .4, sustain: 1, release: .1, trig: 0, vcaMode: 1, level: .7, range: 1, pw: .3, pwmSrc: 1, glide: 0, glideMode: 0, accent: 0, accVcf: 0, tune: .5, lfoRate: .5, lfoWave: 0 };
const peak = (b) => b.reduce((m, v) => Math.max(m, Math.abs(v)), 0), rms = (b) => Math.sqrt(b.reduce((m, v) => m + v * v, 0) / b.length), finite = (b) => b.every(Number.isFinite);
const hz = (b) => { let c = 0, f = -1, l = 0; for (let i = 1; i < b.length; i++) if (b[i - 1] < 0 && b[i] >= 0) { const x = i - b[i] / (b[i] - b[i - 1]); if (f < 0) f = x; l = x; c++; } return (c - 1) * 48000 / (l - f); };
const cents = (a, b) => 1200 * Math.log2(a / b), fails = (p) => p.vcf.fails + p.cv.fails + p.env.fails + p.noi.fails;
const play = (q, n = 60, sec = 1, skip = .3) => { const [p, s] = make(); s({ type: 'clip', on: false }); s({ type: 'params', p: { ...S, ...q } }); render(p, .1); s({ type: 'noteOn', n }); render(p, skip); const b = render(p, sec); assert.ok(finite(b)); assert.equal(fails(p), 0, 'a network failed to converge'); return { p, s, b }; };

// solver: an RC charge and a diode clipper against their exact answers
{
  const c = new Circuit('rc'), u = c.V('in'); c.R('R', 'in', 'o', 1e3).C('C', 'o', 'gnd', 1e-6); const y = c.probe('o'); c.compile(1e-5, true);
  c.u[u] = 1; for (let i = 0; i < 100; i++) c.step(); assert.ok(Math.abs(c.y[y] - (1 - Math.exp(-0.995))) < 2e-3, `RC ${c.y[y]}`);
  const d = new Circuit('d'), w = d.V('in'); d.R('R', 'in', 'o', 1e3).diode('o', 'gnd'); const z = d.probe('o'); d.compile(1e-5, true);
  for (const v of [-5, 0.3, 1, 5, 14]) { d.u[w] = v; const x = d.step()[z], i = 2.5e-9 * (Math.exp(x / (1.75 * VT)) - 1); assert.ok(Math.abs((v - x) / 1e3 - i) < 1e-8, `diode at ${v} V`); }
}
// tuning: A4 = 442 Hz (service notes), five octaves, every oversampling rate
for (const n of [36, 48, 60, 69, 81]) assert.ok(Math.abs(cents(hz(play({}, n + 12).b), 442 * 2 ** ((n - 69) / 12))) < 2, `note ${n}`);
for (const os of [1, 4]) { const [p, s] = make(); s({ type: 'os', n: os }); s({ type: 'params', p: S }); s({ type: 'noteOn', n: 81 }); render(p, .3); const b = render(p, .5); assert.ok(Math.abs(cents(hz(b), 442)) < 2, `os ${os}`); assert.ok(Math.abs(20 * Math.log10(rms(b) / rms(play({}, 81).b))) < 1); }
// sub-oscillator one and two octaves down; bender +-1 octave
assert.ok(Math.abs(cents(hz(play({ saw: 0, sub: .8, subType: 0 }, 81).b), 221)) < 3); assert.ok(Math.abs(cents(hz(play({ saw: 0, sub: .8, subType: 1 }, 81).b), 110.5)) < 3);
{ const { p, s } = play({ bendVco: 1 }, 81); s({ type: 'param', id: 'lever', v: 1 }); render(p, .3); assert.ok(Math.abs(cents(hz(render(p, .5)), 884)) < 6); }
// filter: silent at low resonance, whistles near the top of the RES slider, KYBD full up tracks an octave per octave
assert.ok(rms(play({ saw: 0, reso: .7, cutoff: .7 }, 60, .5, 1).b) < 1e-3, 'no oscillation at RES 70%');
assert.ok(rms(play({ saw: 0, reso: 1, cutoff: .7 }, 60, .5, 1).b) > .05, 'self-oscillation at RES 100%');
{ const f = [60, 72].map((n) => hz(play({ saw: 0, reso: 1, cutoff: .5, kybd: 1 }, n, 1, 1.5).b)); assert.ok(Math.abs(cents(f[1], f[0]) - 1200) < 40, `KYBD tracking ${f}`); }
// envelope times against the service notes' specification: attack 1.5 ms - 4 s, sustain level, release to zero
for (const [v, lo, hi] of [[0, .5, 3], [1, 3000, 4500]]) { const [p, s] = make(); s({ type: 'params', p: { ...S, attack: v, vcaMode: 0 } }); render(p, .1); s({ type: 'noteOn', n: 60 }); let k = 0; const o = new Float32Array(128); while (!p.latch && k < 3000) { p.process([], [[o]]); k++; } const ms = k * 128 / 48; assert.ok(ms > lo && ms < hi, `attack ${v}: ${ms} ms`); }
{ const { p, s } = play({ vcaMode: 0, sustain: .5, decay: .2 }, 60, .2, 1.5); assert.ok(Math.abs(p.e1 - 5 - 2.58) < .15, `sustain ${p.e1}`); s({ type: 'noteOff', n: 60 }); render(p, 1); assert.ok(rms(render(p, .3)) < 1e-4, 'silent after release'); }
{ const { p, s } = play({ vcaMode: 0, sustain: 0, decay: .3, trig: 0 }, 60, .5, .5); const was = p.e1; s({ type: 'noteOn', n: 64 }); render(p, .05); assert.ok(p.e1 > was + 1, 'GATE+TRIG restarts the envelope on a legato key'); }
{ const { p, s } = play({ vcaMode: 0, sustain: 0, decay: .3, trig: 1 }, 60, .5, .5); const was = p.e1; s({ type: 'noteOn', n: 64 }); render(p, .05); assert.ok(p.e1 <= was, 'GATE alone does not'); }
// LFO 0.1 - 30 Hz
for (const [v, lo, hi] of [[0, .05, .15], [1, 28, 40]]) { const [p, s] = make(); s({ type: 'params', p: { ...S, lfoRate: v } }); let c = 0, l = 0; const o = new Float32Array(128); for (let i = 0; i < 375 * 30; i++) { p.process([], [[o]]); if (p.lsq && !l) c++; l = p.lsq; } assert.ok(c / 30 >= lo && c / 30 <= hi, `LFO ${v}: ${c / 30} Hz`); }
// level: the Straight sound peaks near -6 dBFS; everything up stays bounded; extreme part values stay finite
{ const db = 20 * Math.log10(peak(play({}).b)); assert.ok(db > -7.5 && db < -4.5, `Straight ${db}`); }
{ const [p, s] = make(); s({ type: 'params', p: { ...S, saw: 1, pulse: 1, sub: 1, noise: 1, reso: 1, cutoff: .6, level: 1, vcoMod: 1, vcfMod: 1, vcfEnv: 1, lfoRate: 1, lfoWave: 3 } }); s({ type: 'noteOn', n: 48 }); const b = render(p, 1.5); assert.ok(finite(b) && peak(b) <= 1 && fails(p) === 0);
  s({ type: 'bend', b: { C41: 2e-10, C48: 1.2e-9, C51: 5e-11, C59: 5e-7, R113: 3e3, C45: 1e-8, C9: 1e-8 } }); const e = render(p, 1.5); assert.ok(finite(e) && peak(e) <= 1); }
console.log('engine ok');

// keys and sequencer (same behaviour as Shyoy)
{ const [p, s] = make(); s({ type: 'params', p: { ...S, trig: 0 } }); s({ type: 'noteOn', n: 60 }); render(p, .1); s({ type: 'noteOn', n: 65 }); render(p, .1); const pt = p.pitchT; s({ type: 'noteOff', n: 60 }); assert.equal(p.trigN, 0); assert.equal(p.pitchT, pt); }
const on = (f) => Array.from({ length: 16 }, (_, i) => ({ on: true, o: 0, s: false, a: false, ...f(i) }));
const steps = (seq, n) => { const [p, s] = make(); s({ type: 'seq', seq: { bpm: 120, ...seq } }); s({ type: 'run', on: true }); const at = []; render(p, .03); for (let k = 0; k < n; k++) { at.push(p.gate ? p.pitchT : null); render(p, .125); } return at; };
const rel = (a) => a.map((v) => v === null ? null : v - a[0]);
assert.deepEqual(rel(steps({ steps: on((i) => ({ o: i % 3 })), len: { o: 3, on: 16, s: 16, a: 16 } }, 6)), [0, 12, 24, 0, 12, 24]);
assert.deepEqual(rel(steps({ steps: on((i) => ({ on: i !== 1 })), notes: [48, 52, 55] }, 6)), [0, null, 4, 7, 0, 4]);
assert.deepEqual(rel(steps({ steps: on((i) => ({ on: i !== 1 })), notes: [48, 52, 55], loop: 2, adv: 'step' }, 5)), [0, null, 0, 4, 0]);
assert.deepEqual(rel(steps({ steps: on((i) => ({ o: i % 3 })), cyc: 2 }, 5)), [0, 12, 0, 12, 0]);
console.log('keys and sequencer ok');
