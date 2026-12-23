/**
 * File Name ft8.test.ts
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
 * Purpose : Tests FT8 receive.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Ft8Engine, findJt9, parseJt9Line, readWav, spectrumRow, wavBytes, Ft8Decode } from '../main/ft8';
import { WF_BIN_HZ, WF_COLS } from '../shared/waterfall';

const FIX = path.join(__dirname, '..', '..', 'test-fixtures');

test('jt9 output lines parse, including low-confidence and a priori flags', () => {
  assert.deepEqual(parseJt9Line('120015 -15  0.3 1500 ~  CQ NA7KR CN84                           '),
    { utc: '120015', snr: -15, dt: 0.3, freq: 1500, msg: 'CQ NA7KR CN84', doubtful: false });
  assert.deepEqual(parseJt9Line('120015  -3 -1.2  800 ~  K1ABC W9XYZ R-12 a1'),
    { utc: '120015', snr: -3, dt: -1.2, freq: 800, msg: 'K1ABC W9XYZ R-12', doubtful: true });
  assert.equal(parseJt9Line('120015 -21  0.1 2200 ~  CQ G4ABC IO91 ?')!.doubtful, true);
  assert.equal(parseJt9Line('120007 -10  0.1 1000 +  CQ FT4 K1ABC FN42')!.msg, 'CQ FT4 K1ABC FN42');
  assert.equal(parseJt9Line('<DecodeFinished>   0   4        0'), null);
});

test('WAV write/read round trip', () => {
  const s = Int16Array.from({ length: 1000 }, (_, i) => (i * 37) % 30000 - 15000);
  assert.deepEqual(readWav(wavBytes(s)), s);
});

test('waterfall row shows a tone in the right place', () => {
  const tone = Int16Array.from({ length: 4096 }, (_, i) => Math.round(8000 * Math.sin((2 * Math.PI * 1500 * i) / 12000)));
  const noise = Int16Array.from(tone, (v, i) => v + Math.round(((i * 7919) % 401) - 200));
  const row = spectrumRow(noise);
  assert.equal(row.length, WF_COLS);
  const col = (hz: number) => Math.round(hz / WF_BIN_HZ);
  assert.equal(row[col(1500)], 255, 'bright at 1500 Hz');
  assert.ok(row[col(1000)] < 120 && row[col(2200)] < 120, `dark elsewhere: ${row[col(1000)]}, ${row[col(2200)]}`);
});

const jt9 = findJt9();

test('engine: audio streamed in real-time chunks is decoded at the end of the UTC slot', { skip: !jt9 && 'WSJT-X (jt9) not installed' }, async () => {
  const audio = readWav(fs.readFileSync(path.join(FIX, 'ft8-4signals.wav')));
  const slot = Date.UTC(2026, 10, 17, 12, 0, 0);
  let now = slot;
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'pt-ft8-'));
  const eng = new Ft8Engine({ jt9: () => jt9, workDir: () => work, now: () => now });
  const rows: Uint8Array[] = [];
  eng.on('spectrum', (r: Uint8Array) => rows.push(r));
  const got = new Promise<Ft8Decode[]>(res => eng.once('decodes', res));
  eng.start();
  // 100 ms chunks, delivered a little late and with jitter, as a sound card would
  for (let i = 0; i * 1200 < audio.length; i++) {
    now = slot + (i + 1) * 100 + 40 + (i % 3) * 7;
    eng.push(audio.subarray(i * 1200, (i + 1) * 1200), now);
  }
  now = slot + 14_500;
  const decodes = await got;
  eng.stop();
  fs.rmSync(work, { recursive: true, force: true });
  assert.deepEqual(decodes.map(d => [d.msg, d.freq]), [
    ['CQ DX K1ABC FN42', 800], ['W9XYZ G4ABC IO91', 1210], ['CQ NA7KR CN84', 1500], ['NA7KR W9XYZ EN37', 2101],
  ]);
  assert.ok(decodes.every(d => d.utc === '120000' && d.slot === slot && d.mode === 'FT8' && Math.abs(d.dt) < 0.3));
  assert.ok(rows.length > 60, `waterfall rows: ${rows.length}`);
  assert.deepEqual(eng.status(true).recent!.length, 4);
});

test('a band change during a period is known, so what was heard then is not reported on the wrong band', () => {
  let now = 1_000_000;
  const e = new Ft8Engine({ jt9: () => null, workDir: () => '', now: () => now });
  e.setDial(14_074_000);
  now += 15_000;
  const slot = now;
  e.setDial(14_074_000); // the same dial again is no change
  assert.equal(e.dialMovedSince(slot), false);
  now += 5_000;
  e.setDial(1_840_000);
  assert.equal(e.dialMovedSince(slot), true);
  assert.equal(e.dialMovedSince(slot + 15_000), false);
});

test('the decoder says when it starts and when it is done, also when it fails', async () => {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-busy-'));
  const e = new Ft8Engine({ jt9: () => path.join(work, 'no-such-jt9'), workDir: () => work });
  const seen: [boolean, boolean][] = [];
  e.on('busy', (b: boolean) => seen.push([b, e.decoding]));
  await assert.rejects(e.decodeSlot(0, new Int16Array(12000)));
  assert.deepEqual(seen, [[true, true], [false, false]]);
  fs.rmSync(work, { recursive: true, force: true });
});
