/**
 * File Name alarm.test.ts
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
 * Purpose : Tests the SWR alarm.
 *
 * SWR alarm tests.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SwrAlarm, alarmCmd, blynclightReport } from '../main/alarm';
import type { AlarmCmd, SwrAlarmSettings } from '../shared/types';

const st = (tx: boolean, high: boolean) => ({ tx, swr: high ? 3 : 1.2, high });

test('blynclight report: red fast flash with tune 3, and off', () => {
  const c = alarmCmd(true, { light: true, color: '#ff0000', flash: 'fast', tune: 3, lightVolume: 9 });
  assert.deepEqual(blynclightReport(c), [0, 255, 0, 0, 0x04 | 4 << 3, 2 | 0x10 | 0x20, 9, 0xff, 0x22]);
  // red, blue, green order on the wire
  assert.deepEqual(blynclightReport(alarmCmd(true, { light: true, color: '#102030', flash: 'steady' })).slice(1, 5), [0x10, 0x30, 0x20, 0]);
  // no tune: muted
  assert.equal(blynclightReport(alarmCmd(true, { light: true }))[6], 0x10);
  assert.deepEqual(blynclightReport(alarmCmd(false, { light: true })), [0, 0, 0, 0, 1, 0, 0x10, 0xff, 0x22]);
  assert.deepEqual(blynclightReport(null), [0, 0, 0, 0, 1, 0, 0x10, 0xff, 0x22]);
});

test('alarmCmd: defaults and limits', () => {
  const c = alarmCmd(true, { sound: true, color: 'red', volume: 500, tune: 40, lightVolume: 0 });
  assert.equal(c.color, '#ff0000');
  assert.equal(c.volume, 100);
  assert.equal(c.tune, 10);
  assert.equal(c.lightVolume, 1);
  assert.equal(c.tone, 'beep');
  assert.equal(c.flash, 'fast');
});

/** An alarm, and what it was told to do. */
function make(a: SwrAlarmSettings | undefined) {
  const sent: AlarmCmd[] = [];
  const set = { a };
  const al = new SwrAlarm({ settings: () => set.a, send: c => { sent.push(c); } });
  return { al, sent, set };
}

test('sounds while high in transmit, stops on receive or when the SWR drops', () => {
  const { al, sent } = make({ sound: true });
  al.update(st(true, false));
  assert.equal(sent.length, 0);
  al.update(st(true, true));
  assert.equal(al.on, true);
  assert.equal(sent.at(-1)!.on, true);
  al.update(st(true, true));
  assert.equal(sent.length, 1, 'not sent again while it stays high');
  al.update(st(true, false));
  assert.equal(sent.at(-1)!.on, false);
  al.update(st(true, true));
  al.update(st(false, false));
  assert.equal(al.on, false);
  assert.equal(sent.at(-1)!.on, false);
});

test('off in settings: never sounds', () => {
  const { al, sent } = make(undefined);
  al.update(st(true, true));
  assert.equal(sent.length, 0);
  const b = make({ sound: false, light: false });
  b.al.update(st(true, true));
  assert.equal(b.sent.length, 0);
});

test('silence lasts to the end of the transmission', () => {
  const { al, sent } = make({ light: true });
  al.update(st(true, true));
  al.silence();
  assert.equal(al.on, false);
  assert.equal(sent.at(-1)!.on, false);
  al.update(st(true, true));
  assert.equal(al.on, false, 'still silenced');
  al.update(st(false, false));
  al.update(st(true, true));
  assert.equal(al.on, true, 'next transmission alarms again');
});

test('test button: sounds, then goes back to what it was', async () => {
  const { al, sent } = make({ sound: true });
  al.test({ light: true, color: '#00ff00' }, 30);
  assert.equal(sent.at(-1)!.on, true);
  assert.equal(sent.at(-1)!.color, '#00ff00');
  await new Promise(r => setTimeout(r, 60));
  assert.equal(sent.at(-1)!.on, false);
  al.stop();
  assert.equal(sent.at(-1)!.on, false);
});

test('settings change while sounding: new settings sent; turned off: stops', () => {
  const { al, sent, set } = make({ sound: true, tone: 'beep' });
  al.update(st(true, true));
  set.a = { sound: true, tone: 'siren' };
  al.refresh();
  assert.equal(sent.at(-1)!.tone, 'siren');
  set.a = { sound: false };
  al.refresh();
  assert.equal(al.on, false);
  assert.equal(sent.at(-1)!.on, false);
});
