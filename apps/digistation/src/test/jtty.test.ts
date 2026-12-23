/**
 * File Name jtty.test.ts
 * DigiStation
 * Copyright (c) 2026 NA7KR
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program.  If not, see <https://www.gnu.org/licenses/>.
 */
/*
 * Part of : Tests – npm test
 * Purpose : Tests the JTTY modem.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  AtomKind, CallAction, LocKind, NumKind, ROLE_FIELD, ROLE_FULL,
  callAtom, classSectionAtom, controlAtom, crc12, crcOk, frameTones, grid4Atom, locAtom, normalizeJtty,
  numAtom, numTimeAtom, pack28, packAtom, packText, renderAtom, standardCall, tbccDecode, tbccEncode,
  text5Atom, unpack28, unpackAtom, unpackFrames, zoneLocAtom, ARRL_SECTIONS, JTTY_SYNC,
} from '../main/jtty';

const bits = (s: string) => [...s].map(Number);
const str = (b: number[] | null) => (b ? b.join('') : 'null');

// The representative vectors of lib/jtty/jtty_source_encoding.txt (WSJT-X v3.3.0-beta11)
const GOLDEN: [string, ReturnType<typeof callAtom>, boolean, string][] = [
  ['CQ K1ABC CQ', callAtom(CallAction.Cq, 'K1ABC'), true, '0000100110111101111000110101000001'],
  ['EXCH_NUM full SERIAL 123, more', numAtom(ROLE_FULL, NumKind.Serial, 123), false, '1000000000000001111011000000001000'],
  ['EXCH_NUM full SERIAL 123, EOM', numAtom(ROLE_FULL, NumKind.Serial, 123), true, '1000000000000001111011000000001001'],
  ['EXCH_LOC full STATE CA', locAtom(ROLE_FULL, LocKind.StateProvince, 'CA'), true, '1000000000000110111010000000011001'],
  ['ZONE_LOC3 05 NWT', zoneLocAtom(5, 'NWT'), true, '0000001011011110010000110100101001'],
  ['CLASS_SECTION 1D EMA', classSectionAtom(1, 'D', ARRL_SECTIONS.indexOf('EMA') + 1), true, '0010000010110001011000000000101001'],
  ['EXCH_NUM_TIME full 156 1749', numTimeAtom(ROLE_FULL, 156, 17 * 60 + 49), true, '1000000100111001000010110100111001'],
  ['CONTROL AGN?', controlAtom(0), true, '0000000000000000000000000001001001'],
  ['GRID4 field-only FN42', grid4Atom(ROLE_FIELD, 'FN42'), true, '0001001010000110011000000001001001'],
  ['TEXT5 HELLO', text5Atom('HELLO'), true, '0100010011100101010101010110001101'],
];

for (const [name, a, eom, want] of GOLDEN) {
  test(`source codec: ${name} packs to the specification's bits and back`, () => {
    const b = packAtom(a, eom);
    assert.equal(str(b), want);
    const d = unpackAtom(bits(want));
    assert.ok(d, 'unpacks');
    assert.equal(d!.eom, eom);
    assert.deepEqual(d!.atom, a);
  });
}

test('source codec: renderings', () => {
  const r = (b: string) => renderAtom(unpackAtom(bits(b))!.atom);
  assert.equal(r(GOLDEN[0][3]), 'CQ K1ABC CQ');
  assert.equal(r(GOLDEN[1][3]), '599 123');
  assert.equal(r(GOLDEN[3][3]), '599 CA');
  assert.equal(r(GOLDEN[4][3]), '599 05 NWT');
  assert.equal(r(GOLDEN[5][3]), '1D EMA');
  assert.equal(r(GOLDEN[6][3]), '599 156 1749');
  assert.equal(r(GOLDEN[7][3]), 'AGN?');
  assert.equal(r(GOLDEN[8][3]), 'FN42');
  assert.equal(r(GOLDEN[9][3]), 'HELLO');
  assert.equal(renderAtom(callAtom(CallAction.TuNow, 'JA6DEF')), 'TU NOW JA6DEF');
  assert.equal(renderAtom(callAtom(CallAction.CallAgn, 'JA6DEF')), 'JA6DEF AGN?');
  assert.equal(renderAtom(numAtom(ROLE_FULL, NumKind.Serial, 5)), '599 005');
});

test('source codec: invalid words are rejected (all-zero, reserved bit, unassigned family, bad call)', () => {
  assert.equal(unpackAtom(bits('0'.repeat(34))), null);
  const withReserved = GOLDEN[7][3].slice(0, 32) + '11';
  assert.equal(unpackAtom(bits(withReserved)), null);
  // family 101 (PROFILED, reserved): i2 = 10, family bits 28-30 = 101
  assert.equal(unpackAtom(bits('0'.repeat(27) + '101' + '10' + '01')), null);
  // i2.n2 = 1.2 is reserved
  assert.equal(unpackAtom(bits('0'.repeat(26) + '01' + '10' + '01' + '01')), null);
  assert.equal(packAtom(callAtom(CallAction.Call, 'K1ABC/P'), true), null);
  assert.equal(packAtom(callAtom(CallAction.Call, 'QU1ABC'), true), null);
  assert.equal(packAtom(grid4Atom(ROLE_FIELD, 'SS00'), true), null);
  assert.equal(packAtom(numAtom(ROLE_FULL, NumKind.CqZone, 41), true), null);
});

test('standard calls round-trip through pack28 / unpack28', () => {
  for (const c of ['K1ABC', 'KA1ABC', 'WB9XYZ', 'JA6DEF', 'NA7KR', 'G4ABC', '2E0ABC', 'VK2AB', 'K1A', '9A1AA']) {
    assert.ok(standardCall(c), c);
    assert.equal(unpack28(pack28(c)), c);
  }
  for (const c of ['K1ABCDE', 'CQ', '1AB', 'K1', 'ABC', 'K1ABC/P', 'Q1ABC', 'K1ABC9', 'KK1']) assert.ok(!standardCall(c), c);
});

test('text normalisation: upper case, single spaces, # for anything else, 80 characters', () => {
  assert.equal(normalizeJtty('  cq  k1abc   cq '), 'CQ K1ABC CQ');
  assert.equal(normalizeJtty('hi~there é'), 'HI THERE #');
  assert.equal(normalizeJtty('x'.repeat(100)).length, 80);
});

// Frame counts from lib/jtty/jtty_design.md
const FRAMES: [string, string, number][] = [
  ['unknown', 'CQ K1ABC CQ', 1], ['unknown', 'CQ KA1ABC CQ', 1], ['unknown', 'WB9XYZ', 1],
  ['unknown', 'WB9XYZ TU CQ KA1ABC CQ', 2], ['unknown', 'WB9XYZ 599 123', 2], ['unknown', '599 123', 1],
  ['unknown', '599 MA', 1], ['unknown', '599 FN42', 1], ['unknown', '1D EMA', 1], ['unknown', '599 001', 2],
  ['unknown', '599 05', 2], ['unknown', '599 BRUCE', 2], ['unknown', 'TU NOW JA6DEF 599 102', 2],
  ['unknown', 'JA6DEF AGN?', 1], ['unknown', 'TU KA1ABC CQ', 1], ['unknown', 'HELLO', 1],
  ['field-day', '599 001', 2], ['rtty-roundup', '599 001', 1], ['rtty-roundup', 'K1ABC 599 001', 2],
];
for (const [profile, text, n] of FRAMES) {
  test(`automatic packing (${profile}): "${text}" takes ${n} frame${n > 1 ? 's' : ''} and reads back the same`, () => {
    const p = packText(text, profile as 'unknown');
    assert.ok(p);
    assert.equal(p!.frames.length, n, p!.atoms.map(a => renderAtom(a)).join(' | '));
    assert.equal(unpackFrames(p!.frames).text, p!.text);
    assert.equal(p!.frames[n - 1][33], 1, 'EOM on the last frame');
    for (let i = 0; i < n - 1; i++) assert.equal(p!.frames[i][33], 0);
  });
}

test('automatic packing: RTTY Roundup writes serials with three digits', () => {
  assert.equal(packText('599 05', 'rtty-roundup')!.text, '599 005');
  assert.equal(packText('599 0123', 'rtty-roundup')!.text, '599 123');
  assert.equal(packText('599 05', 'unknown')!.text, '599 05');
});

test('automatic packing: the kinds chosen for typical messages', () => {
  const kinds = (t: string, p: 'unknown' | 'rtty-roundup' = 'unknown') => packText(t, p)!.atoms.map(a => [a.kind, a.subtype]);
  assert.deepEqual(kinds('CQ K1ABC CQ'), [[AtomKind.Call, CallAction.Cq]]);
  assert.deepEqual(kinds('599 123'), [[AtomKind.ExchNum, NumKind.Generic]]);
  assert.deepEqual(kinds('599 123', 'rtty-roundup'), [[AtomKind.ExchNum, NumKind.Serial]]);
  assert.deepEqual(kinds('599 MA', 'rtty-roundup'), [[AtomKind.ExchLoc, LocKind.StateProvince]]);
  assert.deepEqual(kinds('QSO B4'), [[AtomKind.Control, 14]]);
});

test('automatic packing: long text fills sixteen frames at most, and anything longer is refused', () => {
  const t = 'THE QUICK BROWN FOX JUMPS OVER THE LAZY DOG 0123456789 +-./?!"#$%,&*()_\'=[]{}<>';
  const p = packText(t);
  assert.ok(p && p.frames.length <= 16);
  assert.equal(unpackFrames(p!.frames).text, p!.text);
  assert.equal(packText(''), null);
  assert.equal(packText('   '), null);
});

test('CRC-12: appended bits make the register end at zero; one wrong bit is caught', () => {
  const payload = bits(GOLDEN[0][3]);
  const info = [...payload, ...crc12(payload)];
  assert.ok(crcOk(info));
  for (let i = 0; i < 46; i++) {
    const bad = info.slice(); bad[i] ^= 1;
    assert.ok(!crcOk(bad), `bit ${i}`);
  }
});

function energies(tones: number[], flip: number[] = []): number[][] {
  return tones.map((t, i) => [0, 1, 2, 3].map(k => (k === (flip.includes(i) ? (t + 1) % 4 : t) ? 1 : 0)));
}

test('tail-biting code: every golden payload decodes from its own tones, and from tones with errors', () => {
  for (const [, , , want] of GOLDEN) {
    const tones = tbccEncode(bits(want));
    assert.equal(tones.length, 46);
    assert.ok(tones.every(t => t >= 0 && t <= 3));
    assert.equal(str(tbccDecode(energies(tones))), want);
    assert.equal(str(tbccDecode(energies(tones, [3, 17, 30]))), want, 'three wrong tones');
  }
});

test('frame tones: 13 sync tones then 46 data tones per frame', () => {
  const p = packText('WB9XYZ 599 123')!;
  const t = frameTones(p.frames);
  assert.equal(t.length, 2 * 59);
  assert.deepEqual(t.slice(0, 13), JTTY_SYNC);
  assert.deepEqual(t.slice(59, 72), JTTY_SYNC);
});

// ------------------------------------------------------------------ receive

import { JttyDemodulator, jttyF0, jttyWave, type JttyFrameInfo } from '../main/jtty';

/** Random numbers that are the same at every run. */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}
function gauss(r: () => number) { return Math.sqrt(-2 * Math.log(r() + 1e-12)) * Math.cos(2 * Math.PI * r()); }

/** 12 kHz audio: lead silence/noise, the transmission, a tail; SNR in 2500 Hz as WSJT-X counts it */
function air(text: string, o: { hz?: number; snrDb?: number; lead?: number; seed?: number; trail?: number; profile?: 'unknown' } = {}) {
  const p = packText(text, o.profile ?? 'unknown')!;
  const amp = 0.3;
  const w = jttyWave(p.frames, jttyF0(o.hz ?? 1500), 12000, amp);
  const lead = Math.round((o.lead ?? 0.7) * 12000), trail = Math.round((o.trail ?? 0.5) * 12000);
  const out = new Float32Array(lead + w.length + trail);
  out.set(w, lead);
  if (o.snrDb !== undefined) {
    const sigma = Math.sqrt((amp * amp) / 2 / (10 ** (o.snrDb / 10)) * (6000 / 2500));
    const r = rng(o.seed ?? 1);
    for (let i = 0; i < out.length; i++) out[i] += sigma * gauss(r);
  }
  // scaled so the loudest sample (noise, at low SNR) fits 16 bits without clipping
  let peak = 0;
  for (const v of out) peak = Math.max(peak, Math.abs(v));
  const g = Math.min(32767, 30000 / peak);
  const pcm = new Int16Array(out.length);
  for (let i = 0; i < out.length; i++) pcm[i] = Math.round(out[i] * g);
  return { pcm, packed: p };
}

/** Runs audio through the receiver in pieces, as the sound card gives it. */
function listen(pcm: Int16Array, centerHz = 1500, chunk = 1200) {
  const got: JttyFrameInfo[] = [];
  const d = new JttyDemodulator({ centerHz }, f => got.push(f));
  for (let i = 0; i < pcm.length; i += chunk) d.push(pcm.subarray(i, i + chunk));
  return { got, text: got.map(f => f.text).join('') };
}

for (const [msg, lead] of [['CQ NA7KR CQ', 0.33], ['WB9XYZ 599 123', 1.0137], ['TU NOW JA6DEF 599 102', 0.5]] as [string, number][]) {
  test(`receive: "${msg}" decodes, any start time`, () => {
    const { pcm, packed } = air(msg, { lead });
    const { got, text } = listen(pcm);
    assert.equal(got.length, packed.frames.length);
    assert.equal(text, packed.text);
    assert.ok(got[got.length - 1].eom);
  });
}

test('receive: a long text message (many frames) comes through whole', () => {
  const msg = 'NAME KEVIN QTH SALEM OREGON RIG IS A HOME BREW 100W TNX FER QSO 73';
  const { pcm, packed } = air(msg, { snrDb: 0 });
  assert.equal(listen(pcm).text, packed.text);
});

test('receive: the signal 40 Hz off where we listen is still found and its frequency reported', () => {
  const { pcm, packed } = air('CQ NA7KR CQ', { hz: 1540 });
  const { got, text } = listen(pcm, 1500);
  assert.equal(text, packed.text);
  assert.ok(Math.abs(got[0].hz - 1540) < 2, `hz ${got[0].hz}`);
});

test('receive: copies at -14 dB SNR (2500 Hz) over several noise runs', () => {
  let ok = 0;
  for (let seed = 1; seed <= 6; seed++) {
    const { pcm, packed } = air('WB9XYZ 599 123', { snrDb: -14, seed, lead: 0.4 + seed * 0.13 });
    if (listen(pcm).text === packed.text) ok++;
  }
  assert.ok(ok >= 5, `${ok}/6`);
});

test('receive: noise alone prints nothing', () => {
  const r = rng(99);
  const pcm = new Int16Array(12000 * 30);
  for (let i = 0; i < pcm.length; i++) pcm[i] = Math.round(3000 * gauss(r));
  assert.equal(listen(pcm).got.length, 0);
});

test('keyboard engine: JTTY sends ended lines as frames that decode back, then unkeys', async () => {
  const { RttyEngine, RTTY_DEFAULTS } = await import('../main/rttyengine');
  const chunks: Float32Array[] = [];
  const ptt: boolean[] = [];
  const settings = { ...RTTY_DEFAULTS, mode: 'JTTY' as const, jttyHz: 1400 };
  const eng = new RttyEngine({
    settings: () => settings, audioStart: () => undefined, audioStop: () => undefined,
    stream: w => { chunks.push(w); }, streamStop: () => undefined, txLevel: () => 0.4,
    ptt: async on => { ptt.push(on); }, setSideband: async () => undefined,
  });
  let echo = '';
  eng.on('sent', (t: string) => { echo += t; });
  // a line being typed does not key the radio
  await eng.start();
  await eng.send('CQ NA7');
  assert.equal(eng.transmitting, false);
  const ended = new Promise(r => eng.once('tx-end', r));
  await eng.send('KR CQ\nWB9XYZ 599 123\n<RX>');
  await ended;
  assert.deepEqual(ptt, [true, false]);
  assert.equal(echo, 'CQ NA7KR CQ\nWB9XYZ 599 123\n');
  // what went to the sound card (48 kHz) decodes back at 12 kHz
  const all = new Float32Array(chunks.reduce((n, c) => n + c.length, 0));
  let k = 0; for (const c of chunks) { all.set(c, k); k += c.length; }
  // the first frame starts with the very first sample, as in a WSJT-X .wav
  const pcm = new Int16Array(Math.floor(all.length / 4) + 12000);
  for (let i = 0; i < all.length / 4 - 1; i++) pcm[i] = Math.round(((all[4 * i] + all[4 * i + 1] + all[4 * i + 2] + all[4 * i + 3]) / 4) * 30000);
  const got: JttyFrameInfo[] = [];
  const d = new JttyDemodulator({ centerHz: 1400 }, f => got.push(f));
  for (let i = 0; i < pcm.length; i += 1200) d.push(pcm.subarray(i, i + 1200));
  assert.equal(got.map(f => f.text + (f.eom ? '\n' : '')).join(''), 'CQ NA7KR CQ\nWB9XYZ 599 123\n');
  eng.stop();
});
