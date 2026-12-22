// model101: the synth's circuits as netlists, traced from the service notes (synth board OPH177-2, control board
// OPH177-1, bender board OPH178-1). Designators are the schematic's. [est] marks a part whose value is not printed on the
// drawing or a level set inside an IC. Rails: +15 V, +14.4 V (behind TR3), +5 V (the audio and CV reference), 0 V.
const V15 = 15, V14 = 14.4, V5 = 5;

// VCF and the VCA's input: source mixer pots, IR3109, resonance amplifier. Solved as one network at the oversampled rate,
// because the resonance loop runs through all of it.
function netVCF() {
  const c = new Circuit('VCF');
  const s = { saw: c.V('saw'), pul: c.V('pulTop'), sub: c.V('subQ'), noi: c.V('noise'), v5: c.V('5'), v14: c.V('14') };
  c.pot('VR13', 'pulTop', 'pulW', '5', 100e3, 'B').R('R110', 'pulW', 'mix', 680e3);
  c.pot('VR14', 'saw', 'sawW', '5', 100e3, 'B').R('R111', 'sawW', 'mix', 470e3);
  c.R('R181', 'subQ', 'subTop', 47e3).pot('VR15', 'subTop', 'subW', '5', 100e3, 'B').R('R112', 'subW', 'mix', 820e3);
  c.pot('VR16', 'noise', 'noiW', '5', 100e3, 'B').R('R109', 'noiW', 'mix', 150e3);
  c.C('C45', 'mix', 'in1', 10e-6);
  // IR3109: four stages, each an OTA into its capacitor and a buffer; 68k feedback and 68k coupling into 560 ohm
  const otas = [];
  const stage = (k, rin, rfb, cap, inn, out) => {
    c.R(rin, inn, '5', 560).R(rfb, out, inn, 68e3).C(cap, 'c' + k, '5', 240e-12);
    otas.push(c.ota('c' + k, '5', inn)); c.opamp(out, 'c' + k, out);
  };
  stage(1, 'R115', 'R114', 'C48', 'in1', 'o1'); c.R('R117', 'o1', 'in2', 68e3);
  stage(2, 'R116', 'R118', 'C47', 'in2', 'o2'); c.R('R119', 'o2', 'in3', 68e3);
  stage(3, 'R120', 'R121', 'C50', 'in3', 'o3'); c.R('R124', 'o3', 'in4', 68e3);
  stage(4, 'R123', 'R122', 'C51', 'in4', 'out');
  // resonance: VR18 from the filter output to 0 V, TR26 inverts, TR27 drives the loop, D30/D31 limit it
  c.pot('VR18', 'out', 'resW', 'gnd', 100e3, 'B');
  c.npn('tc', 'resW', 'te', { bf: 300 }).R('R131', 'te', 'gnd', 10e3).R('R136', 'tc', 'v54', 15e3).R('R135', '14', 'v54', 1e3).C('C54', 'v54', 'gnd', 10e-6);
  c.npnA('v54', 'tc', 'te2', { bf: 300 }).R('R137', 'te2', 'gnd', 10e3);   // R137 [est]: printed without a value
  c.C('C52', 'te2', 'c52', 10e-6).R('R129', 'c52', 'dio', 5.6e3).diodePair('dio', '5').R('R113', 'dio', 'in1', 15e3);
  // VCA input: the filter output and the resonance follower, summed (this keeps the bass up as resonance rises)
  c.R('R130', 'out', 'sum', 150e3).R('R132', 'te', 'sum', 150e3).C('C53', 'sum', 'vin', 10e-6).R('R139', 'vin', '5', 1e3);
  c.y_ = { vca: c.probe('vin', '5'), out: c.probe('out', '5'), res: c.probe('te2') };
  c.s = s; c.otas = otas; return c;
}

// Control voltages: LFO buffer and depth pots, VCO CV summers, pulse width follower, VCF CV summer with its thermistor
// network, VCA control transistor.
function netCV() {
  const c = new Circuit('CV');
  const s = { v5: c.V('5'), v14: c.V('14'), v15: c.V('15'), lfo: c.V('lfoSrc'), env: c.V('env'), key: c.V('key'), range: c.V('range'),
    lever: c.V('lever'), modBus: c.V('modBus'), acc: c.V('accV'), gate: c.V('gateSrc') };
  // S2 waveform -> IC18a
  c.R('RS2', 'lfoSrc', 'lfoIn', 47e3).R('R188', 'lfoIn', '5', 47e3).opamp('lfo', 'lfoIn', 'lfo');
  // VCO modulation: VR11 depth, bender board IC3a, IC12b, into the CEM3340's summing pin 15
  c.pot('VR11', 'lfo', 'vmW', '5', 100e3, 'A').R('BR1', 'vmW', 'b3m', 150e3).R('BR2', 'modW', 'b3m', 150e3);
  c.pot('BVR6', 'modBus', 'modW', '5', 100e3, 'A');
  c.pot('BVR4', 'lever', 'blW', '5', 100e3, 'B').R('BR4', 'blW', 'b3m', 100e3).R('BR3', 'b3o', 'b3m', 100e3).opamp('b3o', '5', 'b3m');
  c.pot('VR9', '5', 'tuW', 'gnd', 100e3, 'B').R('R90', 'tuW', 'c12m', 4.7e6).R('R91', 'b3o', 'c12m', 100e3).R('R89', 'c12o', 'c12m', 100e3).C('C35', 'c12o', 'c12m', 680e-12).opamp('c12o', '5', 'c12m');
  c.R('R103', 'c12o', 'p15', 100e3).R('R104', 'key', 'p15', 100e3).R('R99', 'range', 'p15', 100e3).R('Rscale', 'p15', 'cem', 100e3).opamp('cem', 'gnd', 'p15');
  // pulse width: S4 picks R176+R177 (LFO), R178 (manual) or R190 (envelope); an open contact is 1 Tohm
  c.R('R176', 'lfo', 'pwT', 1e12).R('R177', '14', 'pwT', 1e12).R('R178', '14', 'pwT', 120e3).R('R190', 'env', 'pwT', 1e12);
  c.pot('VR12', 'pwT', 'pwW', '5', 100e3, 'B').npnA('14', 'pwW', 'pwE').R('R96', 'pwE', 'pw', 100e3).R('R94', 'pw', 'gnd', 100e3 + 31.3e3).C('C37', 'pw', 'gnd', 0.01e-6);
  // VCF CV: IC18b sums everything into R192, then R128, TH1 and R125 scale it for the IR3109
  c.R('R187', '15', 'f6', 680e3).pot('VR17', '15', 'frW', 'gnd', 100e3, 'B').R('R186', 'frW', 'f6', 200e3);
  c.pot('BVR5', 'lever', 'bfW', '5', 100e3, 'B').R('R185', 'bfW', 'f6', 100e3).R('R184', 'modW', 'f6', 220e3);
  c.pot('VR19', 'env', 'feW', '5', 100e3, 'B').R('R189', 'feW', 'f6', 100e3).pot('VR20', 'lfo', 'fmW', '5', 100e3, 'A').R('R191', 'fmW', 'f6', 100e3);
  c.R('VR8', 'key', 'kyT', 35.2e3).pot('VR21', 'kyT', 'kyW', 'gnd', 100e3, 'B').pnpA('gnd', 'kyW', 'kyE').R('R194', '15', 'kyE', 47e3).R('R193', 'kyE', 'f6', 150e3);   // VR8 trimmed as in the service notes (F5 = twice F4 with KYBD up); R194 [est]
  c.R('Racc', 'accV', 'f6', 100e3);                                   // the sequencer's accent, not on the original: 5 V = no effect
  c.R('R192', 'fo', 'f6', 33e3).opamp('fo', '5', 'f6');
  c.R('R128', 'fo', 'fx', 4.7e3).R('R127', 'fx', 'fc', 5.6e3).R('R126', 'fx', 'th', 1.8e3).R('TH1', 'th', 'fc', 1000).R('R125', 'fc', '5', 820);
  // VCA control: S6 picks the envelope (R196/R197) or the gate (TR30, R142, C57); TR28 turns it into the BA662's current
  c.R('R196', '14', 'env3', 120e3).R('R196b', 'env', 'env3', 1);
  c.diode('gateSrc', 'gT').R('R142', 'gT', 'gN', 12e3).R('R41', 'gN', '5', 33e3).C('C57', 'gN', 'gnd', 0.047e-6);
  c.R('R197', 'env3', 's6', 3.3e3).R('S6g', 'gN', 's6', 1e12);
  c.R('R133', 's6', 'e28', 12e3).pnpA('col28', '5', 'e28').R('Riabc', 'col28', 'gnd', 1000);
  c.y_ = { oct: c.probe('cem'), pw: c.probe('pw'), fc: c.probe('fc', '5'), iabc: c.probe('col28'), lfo: c.probe('lfo', '5') };
  c.s = s; return c;
}

// Envelope: C59 is charged through TR34 and VR22, discharged to the sustain level through TR35-TR37 and VR23, and to +5 V
// through TR31 and VR25. IC16a is the attack comparator, latched through D34.
function netENV() {
  const c = new Circuit('ENV');
  const s = { v5: c.V('5'), v14: c.V('14'), cmp: c.V('cmp'), rel: c.V('t33') };
  c.C('C59', 'cap', 'gnd', 4.7e-6);
  c.R('R156', 'cmp', 'x', 47e3).diode('t33', 'x').R('R155', 'x', 'b34', 10e3).R('R154', 'b34', '14', 10e3).pnp('k34', 'b34', '14').R('R141', 'k34', 'atk', 270).pot('VR22', 'atk', 'atW', 'cap', 1e6, 'A').R('VR22s', 'atW', 'atk', 1);
  c.R('R157', 't33', 'b31', 47e3).npn('k31', 'b31', 'e31').C('C58', 'e31', 'gnd', 10e-6).R('R163', 'e31', '5', 47).R('R148', 'k31', 'rl', 220).R('VR25', 'rl', 'cap', 1e6);
  c.R('R158', '14', 'thr', 82e3).pot('VR24', 'thr', 'suW', '5', 100e3, 'B').npnA('14', 'suW', 'e37').R('R166', 'e37', 'gnd', 33e3).pnpA('gnd', 'e37', 'e36');
  c.R('R159', 'cmp', 'b35', 33e3).R('R165', 'b35', 'e36', 10e3).npn('k35', 'b35', 'e36').R('R164', 'k35', 'dc', 150).R('VR23', 'dc', 'cap', 1e6);
  c.y_ = { env: c.probe('cap'), thr: c.probe('thr') }; c.s = s; return c;
}

// Noise: TR23's base-emitter junction in breakdown, TR22, IC12a
function netNOISE() {
  const c = new Circuit('NOISE');
  const s = { v14: c.V('14'), n: c.V('nz') };
  c.R('Rz', 'nz', 'e23', 4.7e3).R('R84', '14', 'e23', 1e6).C('C34', 'e23', 'b22', 10e-6).R('R85', 'k22', 'b22', 470e3).R('R83', '14', 'k22', 47e3).npn('k22', 'b22', 'gnd', { bf: 300 });   // Rz [est]
  c.C('C33', 'k22', 'a', 10e-6).C('C31', 'a', 'gnd', 0.01e-6).R('R87', 'a', 'gnd', 47e3).R('R88', 'm', 'gnd', 10e3).R('R86', 'o', 'm', 220e3).C('C32', 'o', 'm', 240e-12).opamp('o', 'a', 'm');
  c.y_ = { out: c.probe('o') }; c.s = s; return c;
}

// Volume pot, IC1a follower and the output jack network of the bender and jack boards
function netOUT() {
  const c = new Circuit('OUT');
  const s = { vca: c.V('vca'), v5: c.V('5') };
  c.pot('BVR1', 'vca', 'vw', '5', 100e3, 'A').opamp('f', 'vw', 'f').C('BC2', 'f', 'j', 2.2e-6).R('JR30', 'j', 'gnd', 100e3).R('JR29', 'j', 'k', 2.2e3).C('JC12', 'k', 'gnd', 0.001e-6).R('JR28', 'k', 'q', 1e3).R('Rload', 'q', 'gnd', 100e3);
  c.y_ = { out: c.probe('q') }; c.s = s; return c;
}
