// loads the engine's files (one shared scope, as the AudioWorklet does) into Node
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
globalThis.sampleRate = 48000;
let Proc; globalThis.AudioWorkletProcessor = class { constructor() { this.port = { postMessage: () => {}, onmessage: null }; } };
globalThis.registerProcessor = (_, c) => { Proc = c; };
const f = join(mkdtempSync(join(tmpdir(), 'm101-')), 'engine.mjs');
writeFileSync(f, ['circuit', 'netlists', 'engine'].map((n) => readFileSync(new URL(`../../model101/js/dsp/${n}.js`, import.meta.url), 'utf8')).join('\n') + '\nexport { Circuit, taper, VT, netVCF, netCV, netENV, netNOISE, netOUT };');
export const dsp = await import(f);
export const make = () => { const p = new Proc(); return [p, (m) => p.port.onmessage({ data: m })]; };
export function render(p, sec) { const o = new Float32Array(Math.ceil(48000 * sec / 128) * 128); for (let i = 0; i < o.length; i += 128) p.process([], [[o.subarray(i, i + 128)]]); return o; }
