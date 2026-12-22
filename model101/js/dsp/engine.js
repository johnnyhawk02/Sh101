// model101: the engine (AudioWorklet). circuit.js and netlists.js come before this file in the same module.
//
// The sound is the solution of the netlists in netlists.js, solved sample by sample:
//   VCF   mixer, IR3109, resonance amplifier and VCA input in one network, at 1x / 2x / 4x the sample rate
//   CV    all the control voltage summers, pots and followers, at half the sample rate
//   ENV   the envelope generator's transistors, at a quarter of it
//   NOISE, OUT  noise source and output stage
// Modelled at the level of their pins, not their insides, because the chips' own schematics are not in the service notes:
// the CEM3340 (its ramp, comparator and exponential converter), the IR3109's and BA662's transconductors, the 4013, the
// op-amps (ideal). The key CV, sequencer and trigger timing stand in for the CPU.
const F_A4 = 442;                         // service notes: A4 = 442 Hz
const OCT0 = 7.75 + 0.0532;               // CV sum at A4 on the trimmer settings (VR7)
const VTH = 10;                           // CEM3340 ramp, 0 to 10 V on a 15 V supply
const I_PER_HZ = 240e-12 * 2 * Math.PI * 2 * VT * 68000 / 560 * 1.0166;   // IR3109 tail current per hertz of cutoff, from C48, R114 and R115
const F_REF = 590, F_MAX = 30000;         // [est] cutoff with 0 V on the IR3109's CV pin (mid slider = the middle of the 10 Hz - 20 kHz spec), and where its current runs out
const OUT_GAIN = 1.32;                    // volts at the output jack to full scale: the Straight sound peaks near -6 dBFS
const SOFT_T = 0.6;                       // knee of the soft clipper, -4.4 dBFS
const NOISE_V = 2.5e-3;                   // [est] TR23's noise
const NZ_REST = 0.4;                      // IC12a's average output: its lower half is cut off at 0 V
function clamp(x, a, b) { return x < a ? a : x > b ? b : x; }
function softClip(x) {
  const a = x < 0 ? -x : x; if (a <= SOFT_T) return x;
  const y = SOFT_T + (1 - SOFT_T) * Math.tanh((a - SOFT_T) / (1 - SOFT_T));
  return x < 0 ? -y : y;
}
function biquadLP(fc, fs, q) {
  const w = 2 * Math.PI * fc / fs, cs = Math.cos(w), al = Math.sin(w) / (2 * q), a0 = 1 + al;
  return { b0: (1 - cs) / 2 / a0, b1: (1 - cs) / a0, b2: (1 - cs) / 2 / a0, a1: -2 * cs / a0, a2: (1 - al) / a0, z1: 0, z2: 0 };
}
function bq(f, x) { const y = f.b0 * x + f.z1; f.z1 = f.b1 * x - f.a1 * y + f.z2; f.z2 = f.b2 * x - f.a2 * y; return y; }


const POTS = {   // panel control -> [network, part]
  saw: ['vcf', 'VR14'], pulse: ['vcf', 'VR13'], sub: ['vcf', 'VR15'], noise: ['vcf', 'VR16'], reso: ['vcf', 'VR18'],
  cutoff: ['cv', 'VR17'], vcfEnv: ['cv', 'VR19'], vcfMod: ['cv', 'VR20'], kybd: ['cv', 'VR21'], vcoMod: ['cv', 'VR11'], pw: ['cv', 'VR12'],
  bendVco: ['cv', 'BVR4'], bendVcf: ['cv', 'BVR5'], lfoMod: ['cv', 'BVR6'], tune: ['cv', 'VR9'],
  attack: ['env', 'VR22'], sustain: ['env', 'VR24'], level: ['outN', 'BVR1'],
};
const OPEN = 1e12;

class Model101 extends AudioWorkletProcessor {
  constructor() {
    super();
    const fs = sampleRate; this.fs = fs; this.t = 0; this.soft = true;
    this.P = { range: 0, transpose: 0, pwmSrc: 1, subType: 0, trig: 0, vcaMode: 0, lfoWave: 0, lfoRate: 0.5, glide: 0, glideMode: 1, accent: 0.6, accVcf: 0, lever: 0, modPush: 0,
      decay: 0.4, release: 0.3, saw: 0.85, pulse: 0, sub: 0, noise: 0, reso: 0, cutoff: 1, vcfEnv: 0, vcfMod: 0, kybd: 0.5, vcoMod: 0, pw: 0.3, bendVco: 0.3, bendVcf: 0, lfoMod: 0.3, tune: 0.5, attack: 0, sustain: 1, level: 0.7 };
    this.sm = {}; this.moving = true;
    // the networks
    this.vcf = netVCF(); this.cv = netCV(); this.env = netENV(); this.noi = netNOISE(); this.outN = netOUT();
    const rails = (c) => { if ('v5' in c.s) c.u[c.s.v5] = V5; if ('v14' in c.s) c.u[c.s.v14] = V14; if ('v15' in c.s) c.u[c.s.v15] = V15; };
    this.setOS(2);
    this.cv.compile(2 / fs, true); this.env.compile(4 / fs, false); this.noi.compile(1 / fs, true);
    for (const c of [this.vcf, this.cv, this.env, this.noi, this.outN]) rails(c);
    // CEM3340 ramp, comparator, 4013
    this.C41 = 1e-9; this.C9 = 0.1e-6; this.C10 = 0.33e-6;
    this.vc = 0; this.cmp = 0; this.subC = 0; this.oSaw = 0; this.oPul = 5; this.oSub = 5; this.cSaw = this.cPul = this.cSub = 0;
    this.dV = 0; this.pwV = 2.5; this.iV = 0; this.iF = 0; this.iVn = 0; this.iFn = 0; this.lnf = 0;
    // LFO
    this.ltri = 5; this.lsq = 0; this.rnd = 0; this.nz = NZ_REST;
    // envelope logic
    this.trigN = 0; this.trigLen = Math.max(4, Math.round(0.001 * fs)); this.latch = false; this.e0 = V5; this.e1 = V5; this.gate = false;
    this.accOn = 0; this.accCap = 0; this.accBoost = 0;
    this.pitch = 48; this.pitchT = 48; this.glideCoef = 1;
    this.rng = 22222;
    this.keys = []; this.hold = false;
    this.seq = { steps: [], bpm: 120 }; this.running = false; this.stepIdx = 0; this.nextStepAt = 0; this.gateOffAt = -1; this.lastSlide = false; this.root = -1; this.laneAt = { o: 0, on: 0, s: 0, a: 0 };
    this.noteIdx = 0; this.shift = 0; this.cycN = 0;
    this.y = 0; this.meterAt = 0;
    this.controls(true); this.rest();
    this.port.onmessage = (e) => this.onMsg(e.data);
  }

  setOS(n) {
    n = n === 1 || n === 4 ? n : 2;
    const fs = this.fs; this.os = n; this.fso = fs * n; this.dto = 1 / this.fso;
    this.dec1 = biquadLP(0.42 * fs, this.fso, 0.5412); this.dec2 = biquadLP(0.42 * fs, this.fso, 1.3066);
    this.vcf.compile(this.dto, true); this.outN.compile(this.dto, true);
  }
  // charge the coupling capacitors to their resting voltages, as after the power has been on for a while
  rest() {
    const v = this.vcf, s = v.s, mean = 5;
    v.u[s.saw] = mean; v.u[s.pul] = 5.3; v.u[s.sub] = 7.2; v.u[s.noi] = NZ_REST; for (const o of v.otas) o.iabc = 20e-6; v.settle(2);
    this.noi.u[this.noi.s.n] = 0; this.noi.settle(20, 400);
    const e = this.env; e.u[e.s.cmp] = 0; e.u[e.s.rel] = 14.3; e.settle(5);
    const c = this.cv; this.cvInputs(); c.settle(1);
    this.outN.u[this.outN.s.vca] = V5; this.outN.settle(5);
  }

  // A whole new sound moves RES in one go, which shifts the DC levels round the resonance amplifier; on the hardware the
  // big coupling capacitors take seconds to follow, with a thump. After a preset load (not after moving the slider) they are
  // put straight to where they would end up.
  bias() {
    const c = this.vcf, { u, s } = c, keep = [c.vc, c.ic, c.z, c.v, c.i, c.y].map((a) => a.slice()), ia = c.otas.map((o) => o.iabc), dt = c.dt, it = c.maxIter;
    u[s.saw] = 5; u[s.pul] = 5.3; u[s.sub] = 7.2; u[s.noi] = NZ_REST; for (const o of c.otas) o.iabc = 20e-6;
    c.maxIter = 60; c.compile(100, false); for (let k = 0; k < 3; k++) c.stepLoops();
    const at = c.vc.slice(); [c.vc, c.ic, c.z, c.v, c.i, c.y].forEach((a, k) => a.set(keep[k])); c.maxIter = it;
    for (const id of ['C52', 'C53', 'C54']) { const k = c.caps.indexOf(c.parts[id]); c.vc[k] = at[k]; c.ic[k] = 0; }
    c.otas.forEach((o, k) => { o.iabc = ia[k]; }); c.compile(dt, true);
  }

  rand() { let x = this.rng; x ^= x << 13; x ^= x >>> 17; x ^= x << 5; this.rng = x >>> 0; return (this.rng / 2147483648) - 1; }

  onMsg(m) {
    switch (m.type) {
      case 'param': this.setParam(m.id, m.v); break;
      case 'params': for (const k in m.p) this.setParam(k, m.p[k]); this.jump = true; break;
      case 'part': this.setPart(m.id, m.v); break;   // change a component by its designator
      case 'bend': for (const k in m.b) this.setPart(k, m.b[k]); break;
      case 'noteOn': this.keyOn(m.n, m.acc); break;
      case 'noteOff': this.keyOff(m.n); break;
      case 'mode': if ('hold' in m) this.hold = !!m.hold; break;
      case 'seq': Object.assign(this.seq, m.seq); break;
      case 'run':
        if (m.on && !this.running) { this.running = true; this.stepIdx = 0; this.nextStepAt = this.t; this.lastSlide = false; this.root = -1; this.laneAt = { o: 0, on: 0, s: 0, a: 0 }; this.noteIdx = 0; this.shift = 0; this.cycN = 0; }
        else if (!m.on && this.running) { this.running = false; this.gateOff(); this.gateOffAt = -1; this.port.postMessage({ type: 'step', i: -1 }); }
        break;
      case 'panic': this.keys = []; this.gateOff(); break;
      case 'os': if ((m.n | 0) !== this.os) this.setOS(m.n | 0); break;
      case 'clip': this.soft = !!m.on; break;
    }
  }
  setPart(id, v) {
    if (!(v > 0)) return;
    if (id === 'C41' || id === 'C9' || id === 'C10') { this[id] = v; return; }
    for (const c of [this.vcf, this.cv, this.env, this.noi, this.outN]) if (id in c.parts) { c.set(id, v); this.moving = true; return; }
  }
  setParam(id, v) {
    const P = this.P;
    switch (id) {
      case 'range': P.range = v - 1; return;
      case 'transpose': P.transpose = (v | 0) - 1; return;
      case 'glide': P.glide = v < 0.01 ? 0 : taper('A', v) * 2e6 * this.C10; return;     // seconds: VR2 x C10
      case 'pwmSrc': case 'subType': case 'trig': case 'vcaMode': case 'lfoWave': case 'glideMode': P[id] = v | 0; this.moving = true; return;
      default: if (id in P && Number.isFinite(v)) { P[id] = v; this.moving = true; }
    }
  }
  // pots and switches into the networks; a moved pot glides there over a few milliseconds
  controls(now) {
    const P = this.P, sm = this.sm, k = now ? 1 : 0.3; let far = false;
    for (const id in POTS) {
      let x = sm[id]; const to = P[id]; if (x === undefined) x = to;
      x += (to - x) * k; if (Math.abs(to - x) < 1e-4) x = to; else far = true;
      sm[id] = x; const [net, part] = POTS[id]; this[net].turn(part, id === 'tune' ? 1 - x : x);
    }
    const e = this.env, c = this.cv, w = P.lfoWave, p = P.pwmSrc;
    e.set('VR23', 10 + 1e6 * taper('A', P.decay)); e.set('VR25', 10 + 1e6 * taper('A', P.release));
    c.set('RS2', w === 0 ? 47e3 : w === 1 ? 47e3 : w === 2 ? 33e3 : 1e3);            // R170, [est] TR5's load, R175, R172
    c.set('R176', p === 0 ? 82e3 : OPEN); c.set('R177', p === 0 ? 150e3 : OPEN); c.set('R178', p === 1 ? 120e3 : OPEN); c.set('R190', p === 2 ? 18e3 : OPEN);
    c.set('R197', P.vcaMode ? OPEN : 3.3e3); c.set('S6g', P.vcaMode ? 1 : OPEN);
    this.vcf.set('R181', 47e3);
    for (const n of [this.vcf, c, e, this.noi, this.outN]) if (n.dirty) n.compile();
    this.moving = far;
    if (this.jump && !far) { this.jump = false; if (!now) this.bias(); }
  }
  cvInputs() {
    const P = this.P, c = this.cv, u = c.u, s = c.s, w = P.lfoWave, tri = this.ltri - 5;
    u[s.lfo] = V5 + (w === 0 ? tri : w === 1 ? (this.lsq ? 5 : -5) : w === 2 ? this.rnd * 5 : this.nz - NZ_REST);
    u[s.env] = this.e1; u[s.key] = 2.75 + (this.pitch - 69) / 12; u[s.range] = P.range;
    this.lev = (this.lev || 0) + (P.lever - (this.lev || 0)) * 0.01; this.mp = (this.mp || 0) + (P.modPush - (this.mp || 0)) * 0.01;
    u[s.lever] = V5 + this.lev; u[s.modBus] = V5 + (c.y[c.y_.lfo] || 0) * this.mp;   // TR2, TR3 and IC2a: the mod switch
    u[s.acc] = V5 + this.accCap * P.accVcf * 1.4; u[s.gate] = this.gate ? V14 + 0.5 : 0;   // TR30 (its drop is the diode's)
  }
  cvStep() {
    this.cvInputs();
    const c = this.cv, y = c.step(), o = c.y_;
    const hz = F_A4 * Math.pow(2, -y[o.oct] - OCT0);
    this.dV = Math.min(hz * VTH * 1e-9, 570e-6) / this.C41 * this.dto;       // CEM3340: exponential current into C41 (570 uA at most)
    this.pwV = 2 * y[o.pw];
    const f = F_REF * Math.exp(-y[o.fc] / VT), fl = Math.min(f / Math.sqrt(Math.sqrt(1 + (f / F_MAX) ** 4)), this.fso * 0.42), w = Math.PI * fl / this.fso;
    this.iFn = fl * I_PER_HZ * Math.tan(w) / w;                              // tan: undoes the trapezoidal rule's frequency warping
    this.iVn = Math.max(0, y[o.iabc] / 1000) * (1 + this.accBoost * this.P.accent * 0.9);
  }
  envStep() {
    // TR32 and TR33: no gate, or a trigger pulse, turns TR31 on (release), holds the attack off and clears the latch
    const e = this.env, s = e.s, off = !this.gate || this.trigN > 0;
    if (off) this.latch = false; else if (this.e1 >= e.y[e.y_.thr] - 0.002) this.latch = true;   // IC16a, D34
    e.u[s.rel] = off ? V14 - 0.1 : V5; e.u[s.cmp] = this.latch ? 13 : 0.05;
    this.e0 = this.e1; this.eT = e.step()[e.y_.env];
    if (!off && !this.latch && this.eT > e.y[e.y_.thr]) this.latch = true;
  }

  setPitch(n, glideTime) {
    this.pitchT = n;
    if (glideTime > 0) this.glideCoef = 1 - Math.exp(-1 / (glideTime * this.fs));   // VR2 (2 Mohm) into C10
    else { this.glideCoef = 1; this.pitch = n; }
  }
  trigger(acc) { if (this.gate) this.trigN = this.trigLen; this.gate = true; this.accOn = acc ? 1 : 0; }
  gateOff() { if (this.gate) { this.gate = false; } }
  keyOn(n, acc) {
    n += this.P.transpose * 12;
    if (this.running) {   // a key played while the sequencer runs moves it to that note (the note the key plays)
      this.root = n - 12;
      const NL = this.seq.notes || []; if (NL.length) this.shift = n - this.P.transpose * 12 - NL[0];   // v0.47.0: the first recorded note plays the list as recorded
      // v0.43.1 (Johnny): a lane with RETRIG ticked starts again from its step 1 on the next step (GATE's also starts the note list again)
      const rt = this.seq.rt || {}; for (const k in this.laneAt) if (rt[k]) this.laneAt[k] = this.stepIdx;
      if (rt.on) this.noteIdx = 0;
      return;
    }
    const legato = this.keys.length > 0 && this.gate;
    this.keys = this.keys.filter(k => k !== n); this.keys.push(n);
    const gm = this.P.glideMode;
    this.setPitch(n - 12, gm === 2 || (gm === 1 && legato) ? this.P.glide : 0);
    if (!legato || this.P.trig === 0) this.trigger(!!acc);
  }
  keyOff(n) {
    n += this.P.transpose * 12;
    if (this.running) return;
    // Last-note priority: letting go of an older key while a newer one is held
    // changes nothing (no pitch move, no retrigger). Only releasing the sounding
    // key falls back to the newest key still held.
    const top = this.keys.length && this.keys[this.keys.length - 1] === n;
    this.keys = this.keys.filter(k => k !== n);
    if (this.keys.length) { if (!top) return; this.setPitch(this.keys[this.keys.length - 1] - 12, this.P.glideMode ? this.P.glide : 0); if (this.P.trig === 0) this.trigger(false); }
    else if (!this.hold) this.gateOff();
  }

  seqStep() {
    // v0.43.0 (Johnny: "a step length on the RHS for each lane"): octave, note, slide and accent each loop at their own length
    const S = this.seq, N = this.stepIdx, L = S.len || {}, n16 = Math.max(1, S.steps.length || 1);
    // v0.52.0 (Johnny): STEP CYCLE, every `cyc` steps all the lanes start again from their loop starts
    if (S.cyc > 0) { if (this.cycN >= S.cyc) { for (const k in this.laneAt) this.laneAt[k] = N; this.cycN = 0; } this.cycN++; }
    const A = S.st || {}, pos = {}; for (const k in this.laneAt) { const a = Math.max(0, Math.min(n16 - 1, A[k] | 0)), len = Math.max(1, Math.min(n16 - a, L[k] || n16)); pos[k] = a + ((N - this.laneAt[k]) % len + len) % len; }   // v0.43.9: each lane loops from its start step
    const lane = (k) => S.steps[pos[k]] || {};
    const st = { on: !!lane('on').on, o: lane('o').o, s: !!lane('s').s, a: !!lane('a').a }, i = N; let ni = -1; const dur = this.fs * 60 / S.bpm / 4;
    this.nextStepAt += dur;
    // v0.50.0 (Johnny: "a loop numbox"; "the next note ... incremented by either the gate seq or the next 1/16th beat"): the list plays
    // a count of `loop` advances (0 = as many as there are notes) going round the notes, and back to note 1 when it reaches LOOP
    // (Johnny: "if the loop is longer than the num of notes it just loops the notes and then resets at the loop num"); with adv 'step'
    // every 1/16 moves on to the next note, rests included, else only gates do
    const NL = S.notes || [], NN = NL.length, LP = S.loop > 0 ? S.loop : NN, byStep = S.adv === 'step';
    let nk = -1; if (NN && (st.on || byStep)) { const c = this.noteIdx % LP; this.noteIdx = c + 1; nk = c % NN; ni = nk; }
    if (!st.on) { this.gateOff(); this.gateOffAt = -1; this.lastSlide = false; }
    else {
      let base;
      if (nk >= 0) base = NL[nk] + this.shift + 12 * this.P.transpose - 12;   // v0.47.0: the next recorded note
      else base = this.root >= 0 ? this.root : 36 + 12 * this.P.transpose;
      const n = base + 12 * Math.max(0, Math.min(2, st.o | 0));   // v0.42.2: octave 0 = the current note, 1 and 2 above it
      if (this.lastSlide && this.gate) { this.setPitch(n, Math.max(this.P.glide, 0.015)); this.accOn = st.a ? 1 : 0; }   // v0.56.9 (Johnny: "can slide time of seq be linked to porta time?"): was a fixed 60 ms; now PORTA, 15 ms at least
      else { this.setPitch(n, this.P.glideMode === 2 ? this.P.glide : 0); this.trigger(!!st.a); }
      this.gateOffAt = st.s ? -1 : this.t + dur * 0.5; this.lastSlide = !!st.s;
    }
    this.port.postMessage({ type: 'step', i, p: pos, ni });
    this.stepIdx = (N + 1) % 720720;   // a count every lane length divides
  }

  process(inputs, outputs) {
    const out = outputs[0], L = out[0], R = out[1], n = L.length;
    const fs = this.fs, os = this.os, P = this.P, vcf = this.vcf, vu = vcf.u, vs = vcf.s, otas = vcf.otas, iy = vcf.y_.vca, oN = this.outN, nN = this.noi;
    const accUp = 1 - Math.exp(-1 / (0.02 * fs)), accDn = 1 - Math.exp(-1 / (0.15 * fs)), gateC = 1 - Math.exp(-1 / (0.0015 * fs));
    const nzOn = P.noise > 0 || this.sm.noise > 0 || P.lfoWave === 3;
    for (let j = 0; j < n; j++) {
      if (this.running) {
        if (this.t >= this.nextStepAt) this.seqStep();
        if (this.gateOffAt >= 0 && this.t >= this.gateOffAt) { this.gateOff(); this.gateOffAt = -1; }
      }
      const t = this.t++;
      if ((t & 63) === 0 && this.moving) this.controls(false);
      if (this.trigN > 0) this.trigN--;
      // LFO: IC3a integrates into C9 through R15 from the RATE pot; IC3b and TR5 flip at 0 V and +10 V
      {
        const x = taper('A', P.lfoRate), bot = 220 + 100e3 * x, top = 100e3 * (1 - x) + 10, i = 9 * bot / (bot + top) / (120e3 + bot * top / (bot + top));
        this.ltri += (this.lsq ? -1 : 1) * i / this.C9 / fs;
        if (this.ltri >= 10) { this.ltri = 20 - this.ltri; this.lsq = 1; }
        else if (this.ltri <= 0) { this.ltri = -this.ltri; this.lsq = 0; this.rnd = this.rand(); if (P.trig === 2 && this.gate) this.trigN = this.trigLen; }
      }
      this.pitch += (this.pitchT - this.pitch) * this.glideCoef;
      if (nzOn) { nN.u[nN.s.n] = NOISE_V * this.rand() * Math.sqrt(3 * fs / 48000); this.nz = clamp(nN.step()[0], 0, 13); }   // IC12a runs between 0 V and +14.4 V
      // envelope at a quarter of the rate, straight lines between
      if ((t & 3) === 0) { this.e1 = this.eT === undefined ? this.e1 : this.eT; this.envStep(); }
      const accT = this.accOn * clamp((this.e1 - V5) / 5.16, 0, 1);
      this.accCap += (accT - this.accCap) * (accT > this.accCap ? accUp : accDn);
      this.accBoost += (this.accOn * (this.gate ? 1 : 0) - this.accBoost) * gateC;
      if ((t & 1) === 0) { this.iF = this.iFn; this.iV = this.iVn; this.cvStep(); this.kF = (this.iFn - this.iF) / (2 * os); this.kV = (this.iVn - this.iV) / (2 * os); }

      let y = 0; const vpw = this.pwV, dV = this.dV, st = P.subType;
      vu[vs.noi] = this.nz;
      for (let o = 0; o < os; o++) {
        this.iF += this.kF; this.iV += this.kV;
        // CEM3340 ramp with its reset placed between samples (two-point band-limited step)
        const prev = this.vc; let ev = -1, evH = 0, evS = 0, dP = -1, evP = 0;
        this.vc += dV;
        if (this.vc >= VTH) {
          const d = clamp((this.vc - VTH) / dV, 0, 1), was = subLevel(st, this.subC);
          this.vc -= VTH; ev = d; evH = -VTH; this.subC = (this.subC + 1) & 3; evS = subLevel(st, this.subC) - was;   // TR41 clocks the 4013 as the ramp falls
        }
        const vc = this.vc, cmp = vc < vpw ? 1 : 0;
        if (cmp !== this.cmp) { dP = cmp ? (ev >= 0 ? ev : 0.5) : ev >= 0 ? 0.5 : clamp((vc - vpw) / dV, 0, 1); evP = (cmp ? -1 : 1) * PUL_AMP; this.cmp = cmp; }
        let a = this.oSaw + this.cSaw, b = this.oPul + this.cPul, c = this.oSub + this.cSub; this.cSaw = this.cPul = this.cSub = 0;
        if (ev >= 0) { const p = ev * ev * 0.5, q = (1 - ev) * (1 - ev) * 0.5; a += evH * p; this.cSaw = -evH * q; c += evS * p; this.cSub = -evS * q; }
        if (dP >= 0) { b += evP * dP * dP * 0.5; this.cPul = -evP * (1 - dP) * (1 - dP) * 0.5; }
        this.oSaw = vc; this.oPul = cmp ? PUL_LO : PUL_HI; this.oSub = subLevel(st, this.subC);   // TR24 inverts the pulse
        vu[vs.saw] = a; vu[vs.pul] = b; vu[vs.sub] = c;
        for (let k = 0; k < 4; k++) otas[k].iabc = this.iF;
        const vin = vcf.step()[iy];
        // BA662 into R140, its buffer, then the volume pot and output stage
        oN.u[0] = clamp(V5 + this.iV * Math.tanh(vin / (2 * VT)) * 47e3, 0.7, 13.6);
        const v = oN.step()[0];
        y = os > 1 ? bq(this.dec2, bq(this.dec1, v)) : v;
      }
      this.y = y;
      const g = y * OUT_GAIN, o = this.soft ? softClip(g) : clamp(g, -1, 1);
      L[j] = o; if (R) R[j] = o;
    }
    if (!Number.isFinite(this.y)) this.recover();
    return true;
  }
  // should a network ever fail to solve, put every capacitor back to rest instead of going silent for good
  recover() {
    for (const c of [this.vcf, this.cv, this.env, this.noi, this.outN]) { c.vc.fill(0); c.ic.fill(0); c.z.fill(0, 0, c.nc); c.v.fill(0); c.y.fill(0); }
    for (const f of [this.dec1, this.dec2]) f.z1 = f.z2 = 0;
    for (const c of [this.vcf, this.cv, this.env, this.noi, this.outN]) for (const [k, x] of [['v5', V5], ['v14', V14], ['v15', V15]]) if (k in c.s) c.u[c.s[k]] = x;
    this.e0 = this.e1 = this.eT = V5; this.y = 0; this.iF = this.iV = this.iFn = this.iVn = 0; this.rest();
  }
}
// pulse at the top of VR13: TR24 on (0 V) or off (R92 68k to +14.4 V against the pot to +5 V)
const PUL_LO = 0.05, PUL_HI = V14 - (V14 - V5) * 68 / 168, PUL_AMP = PUL_HI - PUL_LO;
// S5: one flip-flop, the second, or both through D38 and D39 (either high = high)
function subLevel(type, c) {
  if (type === 0) return c & 1 ? 0 : V14;
  if (type === 1) return c & 2 ? 0 : V14;
  return c === 3 ? V5 : V14 - 0.6;
}
registerProcessor('model101', Model101);
