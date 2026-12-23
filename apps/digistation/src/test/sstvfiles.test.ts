/**
 * File Name sstvfiles.test.ts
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
 * Purpose : Tests the names of saved SSTV pictures.
 *
 * SSTV picture files: the name has the time, mode and dial frequency, is read back the same, older names
 * (no frequency) still list, and only plain file names in the folder can be read or deleted.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { deleteSstv, khzText, listSstv, parseSstvName, readSstv, sstvFileName } from '../main/sstvfiles';

test('the file name has the time, the mode and the dial frequency in kHz', () => {
  const t = new Date(2026, 11, 14, 18, 35, 1);
  assert.equal(sstvFileName(t, 'M1', 14_230_000), 'sstv_20261214_183501_M1_14230kHz.png');
  assert.equal(sstvFileName(t, 'PD120', 7_171_500), 'sstv_20261214_183501_PD120_7171.5kHz.png');
  assert.equal(sstvFileName(t, 'S1'), 'sstv_20261214_183501_S1.png');
  assert.equal(sstvFileName(t, 'a b/c', 0), 'sstv_20261214_183501_a-b-c.png');
  assert.equal(khzText(145_500_000), '145500kHz');
});

test('a name is read back: when, mode, frequency; an old name has no frequency', () => {
  const t = new Date(2026, 11, 14, 18, 35, 1);
  const p = parseSstvName(sstvFileName(t, 'PD120', 7_171_500));
  assert.deepEqual(p, { name: 'sstv_20261214_183501_PD120_7171.5kHz.png', at: t.getTime(), mode: 'PD120', dialHz: 7_171_500 });
  const old = parseSstvName('sstv_20261210_010203_M1.png');
  assert.equal(old?.mode, 'M1');
  assert.equal(old?.dialHz, undefined);
  assert.equal(parseSstvName('holiday.png'), null);
});

test('the folder lists newest first, reads a picture and deletes one; no paths out of the folder', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-sstv-'));
  try {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
    fs.writeFileSync(path.join(dir, 'sstv_20261210_010203_M1.png'), png);
    fs.writeFileSync(path.join(dir, 'sstv_20261214_183501_S1_14230kHz.png'), png);
    fs.writeFileSync(path.join(dir, 'other.png'), png);
    fs.writeFileSync(path.join(dir, 'notes.txt'), 'x');
    const l = listSstv(dir);
    assert.equal(l.length, 3);
    assert.equal(l.findIndex(p => p.mode === 'S1') < l.findIndex(p => p.mode === 'M1'), true);
    assert.equal(l.find(p => p.mode === 'S1')?.dialHz, 14_230_000);
    assert.match(readSstv(dir, 'other.png'), /^data:image\/png;base64,/);
    assert.throws(() => readSstv(dir, '../secret.png'));
    assert.throws(() => deleteSstv(dir, '..\\x.png'));
    deleteSstv(dir, 'other.png');
    assert.equal(listSstv(dir).length, 2);
    assert.deepEqual(listSstv(path.join(dir, 'missing')), []);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
