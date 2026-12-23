/**
 * File Name safefile.test.ts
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
 * Purpose : Tests saving a file that another program holds.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { saveFile } from '../main/safefile';
import { MailStore } from '../main/maillist';

/** A folder of its own, and fs.renameSync that fails this many times with the code. */
function setup(t: { after(f: () => void): void }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-save-')), rename = fs.renameSync;
  t.after(() => { fs.renameSync = rename; fs.rmSync(dir, { recursive: true, force: true }); });
  const held = (times: number, code = 'EPERM') => { let n = 0; fs.renameSync = ((a, b) => { if (n++ < times) throw Object.assign(new Error(code), { code }); rename(a, b); }) as typeof rename; };
  return { dir, held };
}

test('a file held by another program for a moment is saved all the same', t => {
  const { dir, held } = setup(t), f = path.join(dir, 'sub', 'a.json');
  saveFile(f, 'one'); assert.equal(fs.readFileSync(f, 'utf8'), 'one');
  held(3); saveFile(f, 'two'); assert.equal(fs.readFileSync(f, 'utf8'), 'two');
  held(Infinity, 'EBUSY'); saveFile(f, 'three');
  assert.equal(fs.readFileSync(f, 'utf8'), 'three', 'held for long: written directly');
  assert.deepEqual(fs.readdirSync(path.dirname(f)), ['a.json'], 'nothing left beside it');
});

test('a real fault is told, and the old file is kept', t => {
  const { dir, held } = setup(t), f = path.join(dir, 'a.json');
  saveFile(f, 'one');
  held(Infinity, 'ENOSPC');
  assert.throws(() => saveFile(f, 'two'), /ENOSPC/);
  assert.equal(fs.readFileSync(f, 'utf8'), 'one');
});

test('the mail list is saved while a virus scanner holds it', t => {
  const { dir, held } = setup(t), s = new MailStore(() => dir), m = s.get('p1', 'BBS');
  m.rules.to.push('WW');
  held(4); s.save(m);
  assert.deepEqual(new MailStore(() => dir).get('p1', 'BBS').rules.to, ['WW']);
});
