// model101: the circuit solver. A netlist (resistors, capacitors, op-amps, transistors, diodes, OTAs) goes in with the
// designators of the schematic; compile() turns it into matrices; step() solves the whole network for one time step.
//
// Method: modified nodal analysis with companion models for the capacitors (trapezoidal, or backward Euler), the linear part
// eliminated once per component change (the "nodal DK" method), and Newton's method on the nonlinear parts at every step:
//     v = p + K i(v)      v: the junction / OTA input voltages, i(v): the device currents, p: everything already known
// Nothing in a network is a filter formula or an envelope curve: those come out of the parts.
const VT = 0.025865;                      // kT/q at 27 C
const GMIN = 1e-12;

class Circuit {
  constructor(name) {
    this.name = name; this.nodes = { gnd: -1 }; this.nn = 0;
    this.parts = {}; this.caps = []; this.srcs = []; this.amps = []; this.nl = []; this.probes = [];
    this.nv = 0; this.ni = 0; this.vt = VT; this.maxIter = 24; this.iters = 0; this.fails = 0; this.dirty = true;
  }
  n(name) { if (!(name in this.nodes)) this.nodes[name] = this.nn++; return this.nodes[name]; }
  R(id, a, b, v) { this.parts[id] = { k: 'R', a: this.n(a), b: this.n(b), v }; return this; }
  C(id, a, b, v) { const c = { k: 'C', a: this.n(a), b: this.n(b), v }; this.parts[id] = c; this.caps.push(c); return this; }
  // a pot is two resistors: top-wiper and wiper-bottom (10 ohm of end resistance); taper 'A' = audio, 15% at half travel
  pot(id, top, wip, bot, v, taper, pos) {
    this.parts[id] = { k: 'P', v, taper, pos: pos || 0, a: this.n(top), w: this.n(wip), b: this.n(bot) }; return this;
  }
  // a voltage source from a node to ground (a rail, or a signal from another section's low-impedance output)
  V(node) { this.srcs.push(this.n(node)); return this.srcs.length - 1; }
  // ideal op-amp: the output drives whatever makes the two inputs equal
  opamp(out, plus, minus) { this.amps.push([this.n(out), this.n(plus), this.n(minus)]); return this; }
  _nl(type, ctl, cur, o) { const e = { type, ctl, cur, iv: this.nv, ii: this.ni, ...o }; this.nl.push(e); this.nv += ctl.length; this.ni += cur.length; return e; }
  // currents are listed [from, to]: the current leaves the first node and enters the second
  npn(c, b, e, o) { c = this.n(c); b = this.n(b); e = this.n(e); this._nl('Q', [[b, e], [b, c]], [[c, e], [b, e]], { is: 1e-14, bf: 200, br: 4, ...o }); return this; }
  pnp(c, b, e, o) { c = this.n(c); b = this.n(b); e = this.n(e); this._nl('Q', [[e, b], [c, b]], [[e, c], [e, b]], { is: 1e-14, bf: 200, br: 4, ...o }); return this; }
  // a transistor that never saturates where it sits: the collector junction stays reverse biased and is left out
  npnA(c, b, e, o) { c = this.n(c); b = this.n(b); e = this.n(e); this._nl('A', [[b, e]], [[c, e], [b, e]], { is: 1e-14, bf: 200, ...o }); return this; }
  pnpA(c, b, e, o) { c = this.n(c); b = this.n(b); e = this.n(e); this._nl('A', [[e, b]], [[e, c], [e, b]], { is: 1e-14, bf: 200, ...o }); return this; }
  diode(a, k, o) { a = this.n(a); k = this.n(k); this._nl('D', [[a, k]], [[a, k]], { is: 2.5e-9, nf: 1.75, ...o }); return this; }
  diodePair(a, k, o) { a = this.n(a); k = this.n(k); this._nl('DD', [[a, k]], [[a, k]], { is: 2.5e-9, nf: 1.75, ...o }); return this; }
  // transconductance pair with tail current `iabc` (set per step): sources iabc * tanh((plus - minus) / 2Vt) into `out`
  ota(out, plus, minus) { const g = this.n('gnd'); return this._nl('O', [[this.n(plus), this.n(minus)]], [[g, this.n(out)]], { iabc: 0 }); }
  probe(a, b) { this.probes.push([this.n(a), b === undefined ? -1 : this.n(b)]); return this.probes.length - 1; }

  set(id, v) { const p = this.parts[id]; if (p && p.v !== v) { p.v = v; this.dirty = true; } }
  turn(id, pos) { const p = this.parts[id]; if (p && Math.abs(p.pos - pos) > 1e-5) { p.pos = pos; this.dirty = true; } }

  // build (or rebuild, keeping the charges on the capacitors) the reduced matrices
  compile(dt, trap = true) {
    if (dt) { this.dt = dt; this.trap = trap; }
    const { nn, caps, srcs, amps, nl, probes } = this, ns = srcs.length, na = amps.length, N = nn + ns + na;
    const nc = caps.length, nz = nc + ns + this.ni, W = N + nz, M = this.M || (this.M = Array.from({ length: N }, () => new Float64Array(W)));
    for (let i = 0; i < N; i++) M[i].fill(0);
    const g = (a, b, y) => { if (a >= 0) M[a][a] += y; if (b >= 0) M[b][b] += y; if (a >= 0 && b >= 0) { M[a][b] -= y; M[b][a] -= y; } };
    for (let i = 0; i < nn; i++) M[i][i] += GMIN;
    for (const id in this.parts) {
      const p = this.parts[id];
      if (p.k === 'R') g(p.a, p.b, 1 / p.v);
      else if (p.k === 'C') { p.g = (this.trap ? 2 : 1) * p.v / this.dt; g(p.a, p.b, p.g); }
      else { const x = taper(p.taper, p.pos); g(p.a, p.w, 1 / (10 + p.v * (1 - x))); g(p.w, p.b, 1 / (10 + p.v * x)); }
    }
    srcs.forEach((n, k) => { M[n][nn + k] += 1; M[nn + k][n] += 1; M[nn + k][N + nc + k] = 1; });
    amps.forEach(([o, p, m], k) => { const r = nn + ns + k; M[o][r] += 1; if (p >= 0) M[r][p] += 1; if (m >= 0) M[r][m] -= 1; });
    // right-hand sides: capacitor history currents, sources, device currents
    caps.forEach((c, k) => { if (c.a >= 0) M[c.a][N + k] += 1; if (c.b >= 0) M[c.b][N + k] -= 1; });
    for (const e of nl) e.cur.forEach(([a, b], k) => { const z = N + nc + ns + e.ii + k; if (a >= 0) M[a][z] -= 1; if (b >= 0) M[b][z] += 1; });
    // Gauss-Jordan with partial pivoting
    for (let c = 0; c < N; c++) {
      let p = c, best = Math.abs(M[c][c]);
      for (let r = c + 1; r < N; r++) { const v = Math.abs(M[r][c]); if (v > best) { best = v; p = r; } }
      if (!(best > 1e-18)) throw new Error(this.name + ': singular network');
      if (p !== c) { const t = M[p]; M[p] = M[c]; M[c] = t; }
      const P = M[c], d = 1 / P[c]; for (let k = c; k < W; k++) P[k] *= d;
      for (let r = 0; r < N; r++) { if (r === c) continue; const R = M[r], f = R[c]; if (f !== 0) for (let k = c; k < W; k++) R[k] -= f * P[k]; }
    }
    const row = (a, b, out, o) => { for (let k = 0; k < nz; k++) out[o + k] = (a >= 0 ? M[a][N + k] : 0) - (b >= 0 ? M[b][N + k] : 0); };
    if (!this.z) {
      this.nc = nc; this.ns = ns; this.nz = nz;
      this.z = new Float64Array(nz); this.u = this.z.subarray(nc, nc + ns); this.i = this.z.subarray(nc + ns);
      this.v = new Float64Array(this.nv); this.p = new Float64Array(this.nv); this.F = new Float64Array(this.nv);
      this.Dg = new Float64Array(this.ni * this.nv); this.J = new Float64Array(this.nv * this.nv);
      this.Hv = new Float64Array(this.nv * nz); this.Hc = new Float64Array(nc * nz); this.Hy = new Float64Array(probes.length * nz);
      this.y = new Float64Array(probes.length); this.vc = new Float64Array(nc); this.ic = new Float64Array(nc); this.gc = new Float64Array(nc);
    }
    let o = 0; for (const e of nl) for (const [a, b] of e.ctl) { row(a, b, this.Hv, o); o += nz; }
    caps.forEach((c, k) => { row(c.a, c.b, this.Hc, k * nz); this.gc[k] = c.g; this.z[k] = c.g * this.vc[k] + (this.trap ? this.ic[k] : 0); });
    probes.forEach(([a, b], k) => row(a, b, this.Hy, k * nz));
    this.dirty = false; return this;
  }

  // device currents and their slopes at the junction voltages v
  _devices() {
    const { nl, v, i, Dg, nv } = this, vt = this.vt;
    for (let n = 0; n < nl.length; n++) {
      const e = nl[n], a = e.iv, k = e.ii;
      switch (e.type) {
        case 'O': { const q = 1 / (2 * vt), t = Math.tanh(v[a] * q); i[k] = e.iabc * t; Dg[k * nv + a] = e.iabc * q * (1 - t * t) + 1e-15; break; }
        case 'A': { const x = e.is * Math.exp(v[a] / vt), b = 1 / e.bf; i[k] = x - e.is; i[k + 1] = i[k] * b; Dg[k * nv + a] = x / vt; Dg[(k + 1) * nv + a] = x / vt * b + GMIN; break; }
        case 'Q': {
          const f = e.is * Math.exp(v[a] / vt), r = e.is * Math.exp(v[a + 1] / vt), bf = 1 / e.bf, br = 1 / e.br;
          i[k] = f - r - (r - e.is) * br; i[k + 1] = (f - e.is) * bf + (r - e.is) * br;
          // the base-collector current enters at the base and leaves at the collector, so it is folded into both branches
          Dg[k * nv + a] = f / vt; Dg[k * nv + a + 1] = -r / vt * (1 + br); Dg[(k + 1) * nv + a] = f / vt * bf + GMIN; Dg[(k + 1) * nv + a + 1] = r / vt * br + GMIN; break;
        }
        case 'D': { const w = 1 / (vt * e.nf), x = e.is * Math.exp(v[a] * w); i[k] = x - e.is; Dg[k * nv + a] = x * w + GMIN; break; }
        case 'DD': { const w = 1 / (vt * e.nf), x = Math.exp(v[a] * w), y = 1 / x; i[k] = e.is * (x - y); Dg[k * nv + a] = e.is * w * (x + y); break; }
      }
    }
  }

  // one time step, written as loops: used while settling and whenever the unrolled version below meets a bad pivot
  stepLoops() {
    const { nz, nv, ni, z, p, v, i, F, J, Dg, Hv } = this, nl0 = nz - ni;
    for (let r = 0, o = 0; r < nv; r++, o += nz) { let s = 0; for (let k = 0; k < nl0; k++) s += Hv[o + k] * z[k]; p[r] = s; }
    if (nv) {
      let it = 0;
      for (; it < this.maxIter; it++) {
        this._devices();
        // F = v - p - K i;  J = 1 - K dI/dV
        for (let r = 0; r < nv; r++) {
          const o = r * nz + nl0; let s = v[r] - p[r]; for (let k = 0; k < ni; k++) s -= Hv[o + k] * i[k]; F[r] = s;
          for (let c = 0; c < nv; c++) J[r * nv + c] = r === c ? 1 : 0;
        }
        for (let n = 0; n < this.nl.length; n++) {
          const e = this.nl[n], a0 = e.iv, a1 = a0 + e.ctl.length, k1 = e.ii + e.cur.length;
          for (let k = e.ii; k < k1; k++) for (let a = a0; a < a1; a++) { const d = Dg[k * nv + a]; if (d !== 0) for (let r = 0; r < nv; r++) J[r * nv + a] -= Hv[r * nz + nl0 + k] * d; }
        }
        solve(J, F, nv);
        // damped update: a forward junction may not climb faster than its exponential allows
        let big = 0;
        for (let n = 0; n < this.nl.length; n++) {
          const e = this.nl[n];
          for (let c = 0; c < e.ctl.length; c++) {
            const a = e.iv + c, old = v[a]; let nw = old - F[a];
            if (e.type !== 'O') {
              const w = this.vt * (e.nf || 1), vcrit = w * Math.log(w / (1.414 * e.is));
              if (e.type === 'DD') { const lim = Math.max(Math.abs(old), vcrit * 0.8) + 2 * w; nw = nw > lim ? lim : nw < -lim ? -lim : nw; }
              else if (nw > vcrit && nw - old > 2 * w) nw = old > 0 ? old + w * (1 + Math.log(Math.max(1, (nw - old) / w))) : w * Math.log(Math.max(nw / w, 1));
            }
            v[a] = nw; const d = Math.abs(nw - old); if (d > big) big = d;
          }
        }
        if (big < 2e-6) { it++; break; }
      }
      this.iters += it; if (it >= this.maxIter) this.fails++;
      this._devices();
    }
    const { nc, Hc, vc, ic, gc, trap, Hy, y } = this;
    for (let r = 0, o = 0; r < y.length; r++, o += nz) { let s = 0; for (let k = 0; k < nz; k++) s += Hy[o + k] * z[k]; y[r] = s; }
    for (let r = 0, o = 0; r < nc; r++, o += nz) { let s = 0; for (let k = 0; k < nz; k++) s += Hc[o + k] * z[k]; vc[r] = s; }
    for (let r = 0; r < nc; r++) { ic[r] = gc[r] * vc[r] - z[r]; z[r] = trap ? 2 * gc[r] * vc[r] - z[r] : gc[r] * vc[r]; }
    return y;
  }
  // one time step. The first call writes this network's own straight-line version of stepLoops() (same sums, no loops, the
  // small linear system eliminated in place), which runs about twice as fast
  step() { return (this.fast || (this.fast = this._unroll()))(this) ? this.y : this.stepLoops(); }
  _unroll() {
    const { nz, nv, ni, nc, nl } = this, nl0 = nz - ni, o = [], R = (n) => [...Array(n).keys()];
    const F = (x) => Number(x).toPrecision(17);
    o.push('const z=c.z,v=c.v,Hv=c.Hv,Hc=c.Hc,Hy=c.Hy,y=c.y,vc=c.vc,ic=c.ic,gc=c.gc,i=c.i,vt=c.vt,rt=1/vt,nl=c.nl;');
    R(nl0).forEach((k) => o.push(`const z${k}=z[${k}];`));
    R(ni).forEach((k) => o.push(`let i${k}=0;`));
    if (nv) {
      R(nv).forEach((r) => { o.push(`const p${r}=${R(nl0).map((k) => `Hv[${r * nz + k}]*z${k}`).join('+')};let v${r}=v[${r}];`); R(ni).forEach((k) => o.push(`const k${r}_${k}=Hv[${r * nz + nl0 + k}];`)); });
      nl.forEach((e, n) => { if (e.type === 'O') o.push(`const t${n}=nl[${n}].iabc;`); });
      const dev = nl.map((e, n) => {
        const a = e.iv, k = e.ii;
        if (e.type === 'O') return `{const t=Math.tanh(v${a}*0.5*rt);i${k}=t${n}*t;d${k}_${a}=t${n}*0.5*rt*(1-t*t)+1e-15;}`;
        if (e.type === 'A') return `{const x=${F(e.is)}*Math.exp(v${a}*rt);i${k}=x-${F(e.is)};i${k + 1}=i${k}*${F(1 / e.bf)};d${k}_${a}=x*rt;d${k + 1}_${a}=x*rt*${F(1 / e.bf)}+${GMIN};}`;
        if (e.type === 'Q') return `{const f=${F(e.is)}*Math.exp(v${a}*rt),r=${F(e.is)}*Math.exp(v${a + 1}*rt);i${k}=f-r-(r-${F(e.is)})*${F(1 / e.br)};i${k + 1}=(f-${F(e.is)})*${F(1 / e.bf)}+(r-${F(e.is)})*${F(1 / e.br)};` +
          `d${k}_${a}=f*rt;d${k}_${a + 1}=-r*rt*${F(1 + 1 / e.br)};d${k + 1}_${a}=f*rt*${F(1 / e.bf)}+${GMIN};d${k + 1}_${a + 1}=r*rt*${F(1 / e.br)}+${GMIN};}`;
        const w = `rt*${F(1 / e.nf)}`;
        if (e.type === 'D') return `{const x=${F(e.is)}*Math.exp(v${a}*${w});i${k}=x-${F(e.is)};d${k}_${a}=x*${w}+${GMIN};}`;
        return `{const x=Math.exp(v${a}*${w}),q=1/x;i${k}=${F(e.is)}*(x-q);d${k}_${a}=${F(e.is)}*${w}*(x+q);}`;
      }).join('\n');
      nl.forEach((e) => R(e.cur.length).forEach((k) => R(e.ctl.length).forEach((a) => o.push(`let d${e.ii + k}_${e.iv + a}=0;`))));
      o.push('let it=0,ok=false;for(;it<c.maxIter;){it++;', dev);
      const own = R(nv).map((a) => nl.find((e) => a >= e.iv && a < e.iv + e.ctl.length));
      R(nv).forEach((r) => {
        o.push(`let b${r}=v${r}-p${r}-(${R(ni).map((k) => `k${r}_${k}*i${k}`).join('+')});`);
        R(nv).forEach((a) => { const e = own[a]; o.push(`let j${r}_${a}=${r === a ? 1 : 0}-(${R(e.cur.length).map((k) => `k${r}_${e.ii + k}*d${e.ii + k}_${a}`).join('+')});`); });
      });
      R(nv).forEach((q) => {
        o.push(`if(!(Math.abs(j${q}_${q})>1e-4))return false;const q${q}=1/j${q}_${q};`);
        for (let r = q + 1; r < nv; r++) { o.push(`{const f=j${r}_${q}*q${q};`); for (let k = q + 1; k < nv; k++) o.push(`j${r}_${k}-=f*j${q}_${k};`); o.push(`b${r}-=f*b${q};}`); }
      });
      for (let r = nv - 1; r >= 0; r--) { let s = `b${r}`; for (let k = r + 1; k < nv; k++) s += `-j${r}_${k}*b${k}`; o.push(`b${r}=(${s})*q${r};`); }
      o.push('let big=0,w,d;');
      R(nv).forEach((a) => {
        const e = own[a];
        o.push(`w=v${a}-b${a};`);
        if (e.type !== 'O') {
          const w = this.vt * (e.nf || 1), vc = w * Math.log(w / (1.414 * e.is));
          if (e.type === 'DD') o.push(`{const m=Math.max(Math.abs(v${a}),${F(vc * 0.8)})+${F(2 * w)};w=w>m?m:w<-m?-m:w;}`);
          else o.push(`if(w>${F(vc)}&&w-v${a}>${F(2 * w)})w=v${a}>0?v${a}+${F(w)}*(1+Math.log(Math.max(1,(w-v${a})/${F(w)}))):${F(w)}*Math.log(Math.max(w/${F(w)},1));`);
        }
        o.push(`d=Math.abs(w-v${a});v${a}=w;if(d>big)big=d;`);
      });
      // the last step's correction is smaller than 10 uV, and Newton squares the error each time, so what is left is far below that
      o.push('if(big<1e-5){ok=true;break;}}c.iters+=it;if(!ok)c.fails++;', dev);
      R(nv).forEach((a) => o.push(`v[${a}]=v${a};`)); R(ni).forEach((k) => o.push(`i[${k}]=i${k};`));
    }
    const sum = (H, r) => [...R(nl0).map((k) => `${H}[${r * nz + k}]*z${k}`), ...R(ni).map((k) => `${H}[${r * nz + nl0 + k}]*i${k}`)].join('+');
    R(this.y.length).forEach((r) => o.push(`y[${r}]=${sum('Hy', r)};`));
    R(nc).forEach((r) => o.push(`{const x=${sum('Hc', r)},g=gc[${r}]*x;vc[${r}]=x;ic[${r}]=g-z${r};z[${r}]=${this.trap ? `2*g-z${r}` : 'g'};}`));
    o.push('return true;');
    return new Function('c', o.join('\n'));
  }
  // find the resting state: long backward-Euler steps, then back to the working step
  settle(sec = 1, steps = 200) {
    const dt = this.dt, tr = this.trap, m = this.maxIter; this.maxIter = 100;
    this.compile(sec / steps, false); for (let k = 0; k < steps; k++) this.stepLoops();
    this.compile(sec * 100, false); this.stepLoops(); this.stepLoops();
    this.ic.fill(0); this.maxIter = m; this.compile(dt, tr); this.fails = 0; this.iters = 0; return this;
  }
}
const TAPER_B = (1 / 0.15 - 1) ** 2;
function taper(t, x) { x = x < 0 ? 0 : x > 1 ? 1 : x; return t === 'A' ? (Math.pow(TAPER_B, x) - 1) / (TAPER_B - 1) : x; }
// in-place Gaussian elimination, partial pivoting; the answer replaces b
function solve(A, b, n) {
  for (let c = 0; c < n; c++) {
    let p = c, m = Math.abs(A[c * n + c]);
    for (let r = c + 1; r < n; r++) { const v = Math.abs(A[r * n + c]); if (v > m) { m = v; p = r; } }
    if (p !== c) { for (let k = c; k < n; k++) { const t = A[c * n + k]; A[c * n + k] = A[p * n + k]; A[p * n + k] = t; } const t = b[c]; b[c] = b[p]; b[p] = t; }
    const d = 1 / A[c * n + c];
    for (let r = c + 1; r < n; r++) { const f = A[r * n + c] * d; if (f === 0) continue; for (let k = c + 1; k < n; k++) A[r * n + k] -= f * A[c * n + k]; b[r] -= f * b[c]; }
  }
  for (let r = n - 1; r >= 0; r--) { let s = b[r]; for (let k = r + 1; k < n; k++) s -= A[r * n + k] * b[k]; b[r] = s / A[r * n + r]; }
}
