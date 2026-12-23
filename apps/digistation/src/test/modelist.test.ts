/**
 * File Name modelist.test.ts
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
 * Purpose : Tests the order of the mode lists.
 *
 * Settings → Modes: the sidebar and the keyboard screen's mode list, A to Z, with modes kept at the top first.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MODE_FAMILIES, orderedModes, modeFamily, PSK_KEYBOARD_MODES } from '../shared/types';

const az = (xs: string[]) => [...xs].sort((a, b) => a.localeCompare(b, 'en', { sensitivity: 'base' }));

test('modes: 19 sidebar entries, A to Z, every keyboard mode in exactly one', () => {
  const names = MODE_FAMILIES.map(f => f.name);
  assert.equal(names.length, 19);
  assert.deepEqual(names, az(names));
  const all = MODE_FAMILIES.flatMap(f => f.modes as readonly string[]);
  assert.equal(new Set(all).size, all.length);
  for (const m of ['RTTY', ...PSK_KEYBOARD_MODES, 'OLIVIA', 'CONTESTIA', 'JTTY', 'CW', 'THOR', 'DOMINO', 'MT63', 'THROB', 'FSQ', 'IFKP', 'NAVTEX', 'WEFAX', 'SSTV', 'MFSK', 'HELL']) assert.ok(modeFamily(m), m);
  assert.equal(modeFamily('PSK63RC4'), 'psk');
  assert.equal(modeFamily('8PSK1200F'), 'psk');
  assert.equal(modeFamily('DOMINO'), 'domino');
});

test('modes: those kept at the top come first, A to Z, then the rest A to Z', () => {
  assert.deepEqual(orderedModes().map(f => f.id), MODE_FAMILIES.map(f => f.id));
  const o = orderedModes(['rtty', 'cw', 'psk']).map(f => f.name);
  assert.deepEqual(o.slice(0, 3), ['CW', 'PSK · QPSK · 8PSK', 'RTTY']);
  assert.deepEqual(o.slice(3), az(o.slice(3)));
  assert.equal(o.length, 19);
  // an unknown id (from an older or newer version) changes nothing
  assert.deepEqual(orderedModes(['nope']).map(f => f.id), MODE_FAMILIES.map(f => f.id));
});
