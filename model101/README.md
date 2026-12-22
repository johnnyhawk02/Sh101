# model101

A monosynth solved component by component from the SH-101 service notes. It is a separate app from Shyoy (`site/`): the panel,
sequencer, presets and MIDI started as a copy of Shyoy v0.61.0, and the sound engine is new.

## Engine (`js/dsp/`)

- `circuit.js`: the solver. A netlist goes in; every sample the whole network is solved (nodal analysis, trapezoidal
  capacitors, Newton's method on the transistors, diodes and transconductors).
- `netlists.js`: the circuits, with the schematic's part numbers: VCF (mixer pots, IR3109, resonance amplifier, VCA input),
  CV (all control voltage summers and pots), ENV, NOISE and OUT.
- `engine.js`: the AudioWorklet: CEM3340 ramp, 4013 dividers, LFO, keys, sequencer, and the glue between the networks.

Any part can be changed while it plays: `post({ type: 'part', id: 'C48', v: 1e-9 })`.

## What is not from the schematic

- Chips modelled at their pins, because their insides are not in the service notes: CEM3340, IR3109, BA662, 4013, op-amps (ideal).
- Estimates, marked `[est]` in the code: R137, R194 and the LFO square wave's load (printed without a value), the noise
  level, the size of the random LFO steps, the cutoff with 0 V on the IR3109's CV pin and its top frequency.
- The follower IC16b is drawn wired straight to IC16a's input, which could not latch. The latch is modelled as working.
- The CPU: key voltages and trigger pulses (1 ms) are generated directly. The power supply is taken as ideal rails.
- Accent is not on the original; it feeds the cutoff summer and the VCA for the sequencer's accent lane.

## Checks

- `npm run test:model101`: tuning, filter, envelope and LFO ranges, keys, sequencer.
- `npm run spice:model101`: exports the VCF netlist to ngspice and compares waveforms (needs ngspice).

Live at https://model101.johnnyhawk.org (Cloudflare Workers). Deploy: `npm run deploy:model101`.
