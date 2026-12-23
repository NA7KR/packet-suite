/**
 * File Name settings-load.test.ts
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
 * Purpose : Tests reading a damaged settings file.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseSettings } from '../main/settings-load';

const defaults = { mycall: '', theme: 'dark', fontSize: 14 };

test('no file (empty text) uses defaults and is not corrupt', () => {
  assert.deepEqual(parseSettings('', defaults), { settings: defaults, corrupt: false });
  assert.deepEqual(parseSettings('   \n', defaults), { settings: defaults, corrupt: false });
});

test('valid JSON is merged over the defaults', () => {
  const r = parseSettings('{"mycall":"N0CALL","fontSize":16}', defaults);
  assert.equal(r.corrupt, false);
  assert.deepEqual(r.settings, { mycall: 'N0CALL', theme: 'dark', fontSize: 16 });
});

test('a leading BOM is tolerated', () => {
  const r = parseSettings('\uFEFF{"mycall":"N0CALL"}', defaults);
  assert.equal(r.corrupt, false);
  assert.equal((r.settings as { mycall: string }).mycall, 'N0CALL');
});

test('unparseable text is flagged corrupt and falls back to defaults', () => {
  const r = parseSettings('{ this is not json', defaults);
  assert.equal(r.corrupt, true);
  assert.deepEqual(r.settings, defaults);
});
