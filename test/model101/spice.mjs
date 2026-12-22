// Cross-check: writes the VCF netlist out as a SPICE deck, runs it in ngspice, and compares the waveforms with the engine's
// solver. Needs ngspice on the path. Run: node test/model101/spice.mjs
import { execFileSync } from 'node:child_process';
import { writeFileSync, readFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dsp } from './load.mjs';
const { netVCF, taper, VT } = dsp, dir = mkdtempSync(join(tmpdir(), 'sp-'));
const TEMP = VT / 8.617333262e-5 - 273.15;

function deck(c, u, drive, sec, step, out) {
  const n = (k) => k < 0 ? '0' : 'n' + k, L = ['* ' + c.name];
  for (const [id, p] of Object.entries(c.parts)) {
    if (p.k === 'R') L.push(`R${id} ${n(p.a)} ${n(p.b)} ${p.v}`);
    else if (p.k === 'C') L.push(`C${id} ${n(p.a)} ${n(p.b)} ${p.v}`);
    else { const x = taper(p.taper, p.pos); L.push(`R${id}a ${n(p.a)} ${n(p.w)} ${10 + p.v * (1 - x)}`, `R${id}b ${n(p.w)} ${n(p.b)} ${10 + p.v * x}`); }
  }
  c.srcs.forEach((k, i) => L.push(`V${i} ${n(k)} 0 ${i === drive.src ? drive.spice : u[i]}`));
  c.amps.forEach(([o, p, m], i) => L.push(`E${i} ${n(o)} 0 ${n(p)} ${n(m)} 1e6`));
  c.nl.forEach((e, i) => {
    const [a, b] = e.ctl[0];
    if (e.type === 'O') L.push(`B${i} 0 ${n(e.cur[0][1])} I=${e.iabc}*tanh((v(${n(a)})-v(${n(b)}))/${2 * VT})`.replace(/v\(0\)/g, '0'));
    else if (e.type === 'DD') L.push(`D${i}a ${n(a)} ${n(b)} DI`, `D${i}b ${n(b)} ${n(a)} DI`);
    else L.push(`Q${i} ${n(e.cur[0][0])} ${n(a)} ${n(b)} QN`);   // all NPN in this network
  });
  L.push('.model QN NPN(IS=1e-14 BF=300 BR=4)', '.model DI D(IS=2.5e-9 N=1.75)', `.options temp=${TEMP} tnom=${TEMP} reltol=1e-5 abstol=1e-13 vntol=1e-7 method=trap`,
    `.tran ${step} ${sec} 0 ${step / 4}`, '.control', 'run', 'set wr_singlescale', `wrdata ${dir}/o.txt ${out.map(([a, b]) => `v(${n(a)})-v(${n(b)})`).join(' ')}`, '.endc', '.end');
  return L.join('\n');
}
let worst = 0;
for (const [label, res, iabc, amp, hz] of [['low resonance', 0.3, 10e-6, 2, 220], ['high resonance', 0.75, 10e-6, 5, 220], ['self-oscillating, driven', 0.95, 15e-6, 5, 330]]) {
  const c = netVCF(), s = c.s, fs = 192000, sec = 0.12; c.compile(1 / fs, true);
  for (const k of ['saw', 'pul', 'sub', 'noi', 'v5']) c.u[s[k]] = 5; c.u[s.v14] = 14.4;
  c.turn('VR14', 0.85); c.turn('VR18', res); for (const o of c.otas) o.iabc = iabc; c.settle(2);
  writeFileSync(join(dir, 'd.cir'), deck(c, c.u, { src: s.saw, spice: `SIN(5 ${amp} ${hz})` }, sec, 1 / fs, [c.probes[c.y_.out], c.probes[c.y_.vca]]));
  execFileSync('ngspice', ['-b', join(dir, 'd.cir')], { stdio: 'pipe' });
  const sp = readFileSync(join(dir, 'o.txt'), 'utf8').trim().split('\n').map((l) => l.trim().split(/\s+/).map(Number)).filter((r) => r.length >= 3 && r.every(Number.isFinite));
  // the engine undoes the trapezoidal rule's frequency warping by raising the tail current by tan(w)/w (engine.js cvStep)
  { const fc = iabc * 560 / 68e3 / (1.0166 * 2 * VT * 2 * Math.PI * 240e-12), w = Math.PI * fc / fs; for (const o of c.otas) o.iabc = iabc * Math.tan(w) / w; }
  let k = 0, e = [0, 0], q = [0, 0], N = 0;
  for (let i = 1; i < sec * fs; i++) {
    const t = i / fs; c.u[s.saw] = 5 + amp * Math.sin(2 * Math.PI * hz * t); const y = c.step();
    while (k < sp.length - 2 && sp[k + 1][0] < t) k++;
    const a = sp[k], b = sp[k + 1], f = (t - a[0]) / (b[0] - a[0]);
    [y[c.y_.out], y[c.y_.vca]].forEach((v, j) => { const w = a[j + 1] + (b[j + 1] - a[j + 1]) * f; e[j] += (v - w) ** 2; q[j] += w * w; }); N++;
  }
  const r = e.map((x, j) => Math.sqrt(x / q[j]) * 100); worst = Math.max(worst, ...r);
  console.log(`${label}: difference from SPICE ${r[0].toFixed(2)}% at the filter output, ${r[1].toFixed(2)}% at the VCA input (output ${Math.sqrt(q[0] / N).toFixed(3)} V rms)`);
}
if (worst > 3) { console.error('solver and SPICE disagree'); process.exit(1); }
