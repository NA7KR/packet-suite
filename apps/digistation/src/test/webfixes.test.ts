/**
 * File Name webfixes.test.ts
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
 * Purpose : Tests earlier faults in the web interface and radio control, so they stay fixed.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { modeKeepDial, tuneRig, type Rig } from '../main/rig';
import { themedCss } from '../shared/theme';

/** a radio that moves its dial when the mode changes, as the FTDX10 does: 0 Hz on LSB, +700 on DATA, +1400 on USB */
class ShiftingRig extends EventEmitter {
  readonly kind = 'test';
  hz = 14_074_000;
  mode: 'LSB' | 'DATA' | 'USB' = 'USB';
  async open() { /* */ }
  close() { /* */ }
  /** The dial. */
  async getFreq() { return this.hz; }
  /** Sets the dial. */
  async setFreq(hz: number) { this.hz = hz; }
  /** The data mode. */
  async setDataMode() { return this.setMode('DATA'); }
  /** Changes the mode; the dial moves with it, as on some radios. */
  async setMode(m: string) {
    const at = { LSB: 0, DATA: 700, USB: 1400 };
    this.hz += at[this.mode] - at[m as 'LSB'];
    this.mode = m as 'LSB';
  }
  async ptt() { /* */ }
}

test('tuning lands on the frequency on a radio that moves its dial with the mode', async () => {
  const rig = new ShiftingRig();
  for (const [hz, mode] of [[14_074_000, 'DATA'], [14_230_000, 'USB'], [7_165_000, 'LSB'], [7_074_000, 'DATA']] as const) {
    await tuneRig(rig as unknown as Rig, hz, mode);
    assert.deepEqual([rig.hz, rig.mode], [hz, mode]);
  }
  await tuneRig(rig as unknown as Rig, 3_573_000);
  assert.deepEqual([rig.hz, rig.mode], [3_573_000, 'DATA']);
});

test('starting a mode screen changes the mode and leaves the dial', async () => {
  const rig = new ShiftingRig();
  await modeKeepDial(rig as unknown as Rig, 'DATA');
  assert.deepEqual([rig.hz, rig.mode], [14_074_000, 'DATA']);
  await modeKeepDial(rig as unknown as Rig, 'LSB');
  assert.deepEqual([rig.hz, rig.mode], [14_074_000, 'LSB']);
});

test('the web page\'s stylesheet follows the theme in Settings', () => {
  const css = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'renderer', 'styles.css'), 'utf8');
  const asks = (s: string) => (s.match(/@media[^{]*prefers-color-scheme/g) ?? []).length;
  assert.ok(asks(css) >= 3);
  assert.equal(themedCss(css, 'system'), css);
  for (const t of ['dark', 'light', undefined] as const) assert.equal(asks(themedCss(css, t)), 0, String(t));
  assert.equal(themedCss('@media (prefers-color-scheme: light) {', 'light'), '@media all {');
  assert.equal(themedCss('@media (prefers-color-scheme: light) {', 'dark'), '@media not all {');
  assert.equal(themedCss('@media (prefers-color-scheme: dark) {', 'dark'), '@media all {');
  assert.equal(themedCss('@media (prefers-color-scheme: dark) {', 'light'), '@media not all {');
});
