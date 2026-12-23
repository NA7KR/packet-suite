/**
 * File Name txmodes.test.ts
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
 * Purpose : Tests the WSJT-X modes' transmit audio.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import type { DigiMode } from '../shared/types';
import { findJt9, parseJt9Line, parseWsprdLine, runJt9, wavBytes } from '../main/ft8';
import { crc14, encode174, makeTxAudio } from '../main/txmodes';

const jt9 = findJt9();
const exe = (n: string) => path.join(path.dirname(jt9 ?? ''), process.platform === 'win32' ? `${n}.exe` : n);

test('CRC-14 and LDPC(174,91) match ft8code bit for bit', { skip: !jt9 && 'WSJT-X not installed' }, () => {
  for (const msg of ['CQ NA7KR CN84', 'W9XYZ NA7KR R-12', 'K1ABC/P G4ABC RR73', 'TNX BOB 73 GL']) {
    const out = execFileSync(exe('ft8code'), [msg]).toString();
    const lines = out.split(/\r?\n/).map(l => l.trim());
    const after = (re: RegExp) => lines[lines.findIndex(l => re.test(l)) + 1];
    const bits = [...after(/77 bits/)].map(Number);
    const cw = encode174(bits);
    assert.equal(cw.slice(77, 91).join(''), after(/14-bit CRC/), `CRC for ${msg}`);
    assert.equal(cw.slice(91).join(''), after(/83 Parity bits/), `parity for ${msg}`);
    assert.equal(crc14(bits).toString(2).padStart(14, '0'), after(/14-bit CRC/));
  }
});

/** Our transmit audio, put in a period with noise, decoded by WSJT-X. */
async function roundTrip(mode: DigiMode, period: number, msg: string, f0: number, submode?: string, dialHz = 14_074_000) {
  const a = await makeTxAudio({ jt9: jt9!, mode, period, submode, msg, f0, rate: 12000, amplitude: 0.2 });
  const buf = new Int16Array(Math.round((mode === 'WSPR' ? 114 : period) * 12000));
  const start = Math.round((a.startMs / 1000) * 12000);
  for (let i = 0; i < a.samples.length && start + i < buf.length; i++) buf[start + i] = Math.round(a.samples[i] * 32767);
  let seed = 11;
  for (let i = 0; i < buf.length; i++) { seed = (seed * 1103515245 + 12345) & 0x7fffffff; buf[i] += Math.round((seed / 0x7fffffff - 0.5) * 8000); }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pt-txm-'));
  const wav = path.join(dir, period >= 60 ? '261117_1200.wav' : '261117_120000.wav');
  fs.writeFileSync(wav, wavBytes(buf));
  const lines = await runJt9(jt9!, wav, { mode, period, submode, dialHz, rxFreq: f0 }, dir, 3);
  fs.rmSync(dir, { recursive: true, force: true });
  const parse = (l: string) => (mode === 'WSPR' ? parseWsprdLine(l, dialHz) : parseJt9Line(l));
  return { decodes: lines.map(parse).filter(Boolean).map(d => d!), audio: a };
}

const cases: [DigiMode, number, string, number, string?][] = [
  ['FT4', 7.5, 'CQ NA7KR CN84', 1200],
  ['FT4', 7.5, 'W9XYZ NA7KR RR73', 900],
  ['JT65', 60, 'CQ NA7KR CN84', 1270, 'A'],
  ['JT65', 60, 'K1ABC NA7KR -15', 1000, 'B'],
  ['JT9', 60, 'CQ NA7KR CN84', 1500],
  ['JT4', 60, 'CQ NA7KR CN84', 1000, 'A'],
  ['Q65', 60, 'CQ NA7KR CN84', 1500, 'A'],
  ['Q65', 15, 'K1ABC NA7KR R-07', 1200, 'B'],
  ['Q65', 30, 'W9XYZ NA7KR RR73', 1000, 'C'],
  ['MSK144', 15, 'CQ NA7KR CN84', 1500],
  ['WSPR', 120, 'NA7KR CN84 37', 1500],
];

for (const [mode, period, msg, f0, sub] of cases) {
  test(`${mode}${sub ? '-' + sub : ''} ${period} s: our transmit decodes as "${msg}"`, { skip: !jt9 && 'WSJT-X not installed' }, async () => {
    const { decodes } = await roundTrip(mode, period, msg, f0, sub, mode === 'WSPR' ? 14_095_600 : 14_074_000);
    const hit = decodes.find(d => d.msg === msg);
    assert.ok(hit, `decoded: ${JSON.stringify(decodes.map(d => d.msg))}`);
    if (mode !== 'MSK144') assert.ok(Math.abs(hit.freq - f0) <= 3, `at ${hit.freq} Hz, sent at ${f0}`);
    if (mode !== 'MSK144') assert.ok(Math.abs(hit.dt) <= 0.3, `DT ${hit.dt}`);
  });
}
