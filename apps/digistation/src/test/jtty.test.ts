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
