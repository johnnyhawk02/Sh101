// model101: Panel definitions: bend-board component values, the synth rack layout and the effect units.
// Shyoy's bend bridges are not in model101: every node is part of a solved network, so there is nothing to inject into from outside
const NODES = [], INJ = [], NODE_NAME = {}, INJ_NAME = {}, NODE_COLOR = {};
const ohms = r => r >= 1e6 ? (r / 1e6).toFixed(r < 1e7 ? 1 : 0) + 'M' : r >= 1e3 ? (r / 1e3).toFixed(r < 1e4 ? 1 : 0) + 'k' : r.toFixed(0) + 'Ω';
const farads = c => c >= 1e-6 ? (c * 1e6).toFixed(c < 1e-5 ? 2 : 1) + 'µF' : c >= 1e-9 ? (c * 1e9).toFixed(c < 1e-8 ? 2 : 1) + 'nF' : (c * 1e12).toFixed(0) + 'pF';
const secs = t => t >= 1e-3 ? (t * 1e3).toFixed(t < 1e-2 ? 2 : 1) + 'ms' : (t * 1e6).toFixed(1) + 'µs';
// Component values on the bend board, by schematic designator: each one is that part in the engine's netlists
// (js/dsp/netlists.js; C41, C9 and C10 in engine.js).
const part = (id, label, nom, fmt, span = 5) => ({ id, label, min: nom / span, max: nom * span, log: true, nom, fmt });
const BEND = [
  { grp: 'VCO', items: [part('C41', 'C41 ramp', 1e-9, farads), part('C10', 'C10 porta', 0.33e-6, farads)] },
  { grp: 'VCF', items: [part('C48', 'C48', 240e-12, farads), part('C47', 'C47', 240e-12, farads), part('C50', 'C50', 240e-12, farads), part('C51', 'C51', 240e-12, farads),
    part('R113', 'R113 reso', 15e3, ohms), part('R129', 'R129 reso', 5.6e3, ohms), part('R136', 'R136 reso', 15e3, ohms, 3), part('C45', 'C45 in', 10e-6, farads, 1000)] },
  { grp: 'Envelope & LFO', items: [part('C59', 'C59 env', 4.7e-6, farads, 10), part('C58', 'C58 rel', 10e-6, farads, 10), part('C9', 'C9 LFO', 0.1e-6, farads, 10)] },
];
const BEND_ITEMS = BEND.flatMap(g => g.items);
const toNorm = (b, x) => b.log ? Math.log(x / b.min) / Math.log(b.max / b.min) : (x - b.min) / (b.max - b.min);
const fromNorm = (b, v) => b.log ? b.min * Math.pow(b.max / b.min, v) : b.min + (b.max - b.min) * v;
const stockBend = () => Object.fromEntries(BEND_ITEMS.map(b => [b.id || b.sw, b.sw ? b.nom : toNorm(b, b.nom)]));
function bendPhysical(bn) {
  const o = {};
  for (const b of BEND_ITEMS) { if (b.sw) o[b.sw] = bn[b.sw] | 0; else o[b.id] = fromNorm(b, bn[b.id]); }
  return o;
}
const bridgeR = v => 10e6 * Math.pow(1e-4, v);
const NOTE = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

const ms = (s) => s < 1 ? (s * 1000).toFixed(s < 0.01 ? 1 : 0) + 'ms' : s.toFixed(2) + 's';
const pct = v => Math.round(v * 100);
// Readouts. The controls are the real pots' positions, so these turn a position into what the circuit then does.
const potA = v => (Math.pow(32.111, v) - 1) / 31.111;                          // audio taper, 15% at half travel
const atkS = v => (280 + 1e6 * potA(v)) * 4.7e-6 * 0.8;                        // C59 through VR22 up to IC16a's threshold
const decS = v => (230 + 1e6 * potA(v)) * 4.7e-6 * 2.3;                        // C59 through VR23 or VR25, to a tenth
const CUT_HZ = [2.21, 7.12, 20.6, 55.4, 144, 368, 957, 2590, 7510, 24200, 30000];   // VR17 at each tenth of its travel, KYBD at 0
const cutHz = v => { const x = Math.min(9.999, v * 10), i = x | 0; return CUT_HZ[i] * Math.pow(CUT_HZ[i + 1] / CUT_HZ[i], x - i); };
const lfoHz = v => { const b = 220 + 1e5 * potA(v), t = 1e5 * (1 - potA(v)) + 10; return 9 * b / (b + t) / (120e3 + b * t / (b + t)) / 0.1e-6 / 20; };
const RACK = [
  { id: 'lfo', name: 'LFO', sub: 'tri / sq / s&h / noise', items: [
    { f: 'lfoRate', label: 'Rate', def: .5, fmt: v => { const hz = lfoHz(v); return hz < 10 ? hz.toFixed(2) + 'Hz' : hz.toFixed(1) + 'Hz'; } },
    { s: 'lfoWave', label: 'Wave', opts: ['Tri', 'Square', 'Random', 'Noise'], def: 0 } ] },
  { id: 'vco', name: 'VCO', sub: 'CEM3340', items: [
    { s: 'range', label: 'Range', opts: ["16'", "8'", "4'", "2'"], def: 1 },
    { f: 'tune', label: 'Tune', def: .5, fmt: v => ((v - .5) * 100).toFixed(0) + 'c' },
    { f: 'vcoMod', label: 'Mod', def: 0, fmt: pct },
    { f: 'pw', label: 'PW', def: .3, fmt: v => (50 - v * 48.6).toFixed(0) + '%' },
    { s: 'pwmSrc', label: 'PWM', opts: ['LFO', 'Man', 'Env'], def: 1 } ] },   // v0.57.0: Drift gone (Johnny: "get rid of it")
  { id: 'mix', name: 'Source mix', sub: 'VR13-VR16', items: [
    { f: 'saw', label: 'Saw', def: .8, fmt: pct }, { f: 'pulse', label: 'Pulse', def: 0, fmt: pct },
    { f: 'sub', label: 'Sub', def: .4, fmt: pct }, { f: 'noise', label: 'Noise', def: 0, fmt: pct },
    { s: 'subType', label: 'Sub', opts: ['−1 sq', '−2 sq', '−2 25%'], def: 0 } ] },
  { id: 'vcf', name: 'VCF', sub: 'IR3109', items: [
    { f: 'cutoff', label: 'Cutoff', def: .35, fmt: v => { const hz = cutHz(v); return hz < 1000 ? hz.toFixed(hz < 10 ? 1 : 0) + 'Hz' : (hz / 1000).toFixed(1) + 'k'; } },
    { f: 'reso', label: 'Reso', def: .6, fmt: pct },
    { f: 'vcfEnv', label: 'Env', def: .5, fmt: pct },
    { f: 'vcfMod', label: 'Mod', def: 0, fmt: pct },
    { f: 'kybd', label: 'Kybd', def: .5, fmt: pct },
    { f: 'accVcf', label: 'Acc', def: 0, fmt: v => v < .005 ? 'off' : pct(v) } ] },
  { id: 'env', name: 'Envelope', sub: 'TR31-TR37', items: [
    { f: 'attack', label: 'A', def: 0, fmt: v => ms(atkS(v)) },
    { f: 'decay', label: 'D', def: .4, fmt: v => ms(decS(v)) },
    { f: 'sustain', label: 'S', def: 0, fmt: pct },
    { f: 'release', label: 'R', def: .3, fmt: v => ms(decS(v)) },
    { s: 'trig', label: 'Trig', opts: ['Gate+trig', 'Gate', 'LFO'], def: 0 } ] },
  { id: 'vca', name: 'VCA', sub: 'BA662', items: [
    { s: 'vcaMode', label: 'Mode', opts: ['Env', 'Gate'], def: 0 },
    { f: 'level', label: 'Level', def: .7, fmt: pct } ] },
  { id: 'perf', name: 'Perform', sub: 'glide · accent', items: [
    { f: 'glide', label: 'Porta', def: .3, fmt: v => v < .01 ? 'off' : ms(potA(v) * 2e6 * 0.33e-6 * 5) },
    { s: 'glideMode', label: 'Porta', opts: ['Off', 'Auto', 'On'], def: 1 },
    { f: 'accent', label: 'Accent', def: .6, fmt: pct } ] },
];
const BENDER = [
  { f: 'bendVco', label: 'VCO', def: .3, fmt: v => '±' + (v * 12).toFixed(1) + 'st' },
  { f: 'bendVcf', label: 'VCF', def: 0, fmt: v => '±' + (v * 2).toFixed(1) + 'oct' },
  { f: 'lfoMod', label: 'LFO mod', def: .3, fmt: pct } ];

