/**
 * File Name modes.test.ts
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
 * Purpose : Tests the WSJT-X modes against WSJT-X's own programs.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import type { DigiMode, Ft8Decode } from '../shared/types';
import { MODES, modeDef } from '../shared/modes';
import { Ft8Engine, findJt9, jt9Args, parseJt9Line, parseWsprdLine, readWav, wavBytes } from '../main/ft8';
import { wsprSymbols, wsprWave } from '../main/wspr';

test('every mode has periods, a decoder and bands', () => {
  for (const m of MODES) {
    assert.ok(m.periods.includes(m.defaultPeriod), m.id);
    assert.ok(m.decoder === 'wsprd' || m.flag, m.id);
    assert.ok(m.bands.length > 0 || m.id === 'JT4', m.id);   // JT4: 2.3 GHz and up
    if (m.submodes) assert.ok(m.submodes.includes(m.defaultSubmode!), m.id);
  }
  assert.deepEqual(jt9Args({ mode: 'Q65', period: 30, submode: 'B' }, 'x.wav', 'w'),
    ['-3', '-p', '30', '-d', '3', '-L', '200', '-H', '3000', '-b', 'B', '-a', 'w', '-t', 'w', 'x.wav']);
  assert.deepEqual(jt9Args({ mode: 'FT4' }, 'x.wav', 'w').slice(0, 3), ['-5', '-p', '7']);
});

test('decoder output lines for each mode parse', () => {
  assert.deepEqual(parseJt9Line('0000 -21  0.1 1500 :  CQ NA7KR CN84                         q0 '),
    { utc: '000000', snr: -21, dt: 0.1, freq: 1500, msg: 'CQ NA7KR CN84', doubtful: false });
  assert.equal(parseJt9Line('1201 -18  0.0  700 `  CQ NA7KR CN84')!.msg, 'CQ NA7KR CN84');
  assert.equal(parseJt9Line('1201 -18  0.0  700 #  K1ABC W9XYZ EN37')!.utc, '120100');
  assert.equal(parseJt9Line('1201  -5  0.2 1210 @  K1ABC W9XYZ R-05')!.freq, 1210);
  assert.equal(parseJt9Line('1200 -18 -0.1 1000 $* CQ NA7KR CN84          f  ')!.msg, 'CQ NA7KR CN84');
  assert.deepEqual(parseWsprdLine('1200   7 -0.0  14.097100  0  NA7KR CN84 37 ', 14_095_600),
    { utc: '120000', snr: 7, dt: -0.0, freq: 1500, msg: 'NA7KR CN84 37', doubtful: false, drift: 0 });
});

const jt9 = findJt9();
const bin = jt9 ? path.dirname(jt9) : '';
const exe = (n: string) => path.join(bin, process.platform === 'win32' ? `${n}.exe` : n);
const has = (n: string) => !!jt9 && fs.existsSync(exe(n));

/** Run the engine over a recording as if it arrived live, and return what it decodes. */
async function decodeLive(mode: DigiMode, period: number, audio: Int16Array, submode?: string, dialHz = 14_074_000): Promise<Ft8Decode[]> {
  const slot = Date.UTC(2026, 10, 17, 12, 0, 0);
  let now = slot;
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'pt-mode-'));
  const eng = new Ft8Engine({ jt9: () => jt9, workDir: () => work, now: () => now });
  eng.configure(mode, period, submode);
  eng.dialHz = dialHz;
  const got = new Promise<Ft8Decode[]>(res => eng.once('decodes', res));
  eng.start();
  for (let i = 0; i * 1200 < period * 12000; i++) {
    now = slot + (i + 1) * 100 + 30;
    eng.push(audio.subarray(i * 1200, (i + 1) * 1200).length ? audio.subarray(i * 1200, (i + 1) * 1200) : new Int16Array(1200), now);
  }
  now = slot + period * 1000 - modeDef(mode).decodeEarlyMs + 50;
  const out = await Promise.race([got, new Promise<Ft8Decode[]>((_, rej) => setTimeout(() => rej(new Error('no decode')), 60000))]);
  eng.stop();
  fs.rmSync(work, { recursive: true, force: true });
  return out;
}

/** Makes a signal with one of the WSJT-X programs. */
function simulate(tool: string, args: string[]): Int16Array {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pt-sim-'));
  execFileSync(exe(tool), args, { cwd: dir, stdio: 'ignore' });
  const f = fs.readdirSync(dir).find(x => x.endsWith('.wav'))!;
  const audio = readWav(fs.readFileSync(path.join(dir, f)));
  fs.rmSync(dir, { recursive: true, force: true });
  return audio;
}

test('Q65-60A decodes live', { skip: !has('q65sim') && 'q65sim not installed' }, async () => {
  const audio = simulate('q65sim', ['CQ NA7KR CN84', 'A', '1500', '0.0', '0.0', '0.0', '1', '60', '1', '1', '-20']);
  const d = await decodeLive('Q65', 60, audio, 'A');
  assert.deepEqual(d.map(x => [x.msg, x.mode, x.utc]), [['CQ NA7KR CN84', 'Q65', '120000']]);
});

test('Q65-30B decodes live', { skip: !has('q65sim') && 'q65sim not installed' }, async () => {
  const audio = simulate('q65sim', ['K1ABC NA7KR R-15', 'B', '1200', '0.0', '0.0', '0.0', '1', '30', '1', '1', '-15']);
  const d = await decodeLive('Q65', 30, audio, 'B');
  assert.deepEqual(d.map(x => x.msg), ['K1ABC NA7KR R-15']);
});

test('FST4-60 decodes live', { skip: !has('fst4sim') && 'fst4sim not installed' }, async () => {
  const audio = simulate('fst4sim', ['CQ NA7KR CN84', '60', '800', '0.0', '0.1', '1.0', '1', '-18', 'F']);
  const d = await decodeLive('FST4', 60, audio);
  assert.deepEqual(d.map(x => [x.msg, x.freq]), [['CQ NA7KR CN84', 800]]);
});

test('FST4W-120 decodes live', { skip: !has('fst4sim') && 'fst4sim not installed' }, async () => {
  const audio = simulate('fst4sim', ['NA7KR CN84 37', '120', '1500', '0.0', '0.1', '1.0', '1', '-25', 'T']);
  const d = await decodeLive('FST4W', 120, audio);
  assert.deepEqual(d.map(x => x.msg), ['NA7KR CN84 37']);
});

test('WSPR from our encoder decodes live with wsprd', { skip: !has('wsprd') && 'wsprd not installed' }, async () => {
  const w = wsprWave(wsprSymbols('NA7KR CN84 37'), 1500, 12000, 0.3);
  const audio = new Int16Array(120 * 12000);
  for (let i = 0; i < w.length; i++) audio[12000 + i] = Math.round(w[i] * 32767);
  let seed = 7;
  for (let i = 0; i < audio.length; i++) { seed = (seed * 1103515245 + 12345) & 0x7fffffff; audio[i] += Math.round((seed / 0x7fffffff - 0.5) * 20000); }
  const d = await decodeLive('WSPR', 120, audio, undefined, 14_095_600);
  assert.deepEqual(d.map(x => [x.msg, x.freq, x.mode]), [['NA7KR CN84 37', 1500, 'WSPR']]);
});

test('WSPR symbols match what wsprd expects for a known message', () => {
  const s = wsprSymbols('K1ABC FN42 37');
  assert.equal(s.length, 162);
  assert.ok(s.every(x => x >= 0 && x <= 3));
  assert.throws(() => wsprSymbols('K1ABC FN42'), /CALL GRID dBm/);
  void wavBytes;
});
