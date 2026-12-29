/**
 * File Name paths.test.ts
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
 * Purpose : Tests which files a window or a browser may name.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import Module from 'node:module';
import os from 'node:os';
import path from 'node:path';

const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-paths-'));
test.after(() => fs.rmSync(folder, { recursive: true, force: true }));
const loader = Module as unknown as { _load(name: string, ...a: unknown[]): unknown }, load = loader._load;
loader._load = function (name, ...a) { return name === 'electron' ? { app: { getPath: () => folder }, safeStorage: {} } : load.call(this, name, ...a); };
/* eslint-disable @typescript-eslint/no-require-imports */
const { checkFile, choose, insideData } = require('../main/paths') as typeof import('../main/paths');
const { dirs } = require('../main/settings') as typeof import('../main/settings');

test('a file is taken from the data folder, a dialog or the 7PLUS list, and from nowhere else', () => {
  const put = (...p: string[]) => { const f = path.join(...p); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, 'x'); return f; };
  const inside = put(dirs.data(), 'Downloads', 'a.txt'), other = put(folder, 'other', 'b.txt'), beside = put(`${dirs.data()}-2`, 'c.txt'), old = put(folder, 'old', 'd.txt');
  assert.equal(checkFile(inside), inside);
  for (const f of [other, beside, path.join(dirs.data(), '..', 'other', 'b.txt'), path.join(dirs.data(), 'none.txt'), '', undefined, null, 5, {}]) assert.throws(() => checkFile(f), /not available/, String(f));
  choose(other);
  assert.equal(checkFile(other), other);
  assert.equal(insideData(other), null, 'a browser still may not');
  assert.equal(checkFile(old, [undefined, old]), old);
  assert.throws(() => checkFile(old), /not available/);
});
