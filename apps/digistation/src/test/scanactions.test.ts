/**
 * File Name scanactions.test.ts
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
 * Purpose : Tests what happens with a signal the scanner names.
 *
 * The mode scanner's per-mode actions: which kind a signal is, what is kept,
 * and when Decode goes to a signal (only when the receiver is free).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Detection, RttySettings } from '../shared/types';
import { SCAN_HOLD_MS, cleanScanActions, isTuned, scanKind, scanPlan, tunedOf } from '../shared/scanactions';

const sig = (label: string, hz: number, more: Partial<Detection> = {}): Detection => ({ source: 'scan', label, hz, at: 0, width: 60, sure: true, ...more });
const psk = sig('PSK31', 1000, { mode: 'PSK31', snrDb: 10 });
const oli = sig('Olivia 8/250', 1800, { mode: 'OLIVIA', settings: { oliviaPreset: '8/250' }, width: 250, snrDb: 20 });
const pkt = sig('Packet 1200 Bd (AX.25 N0CALL>APRS)', 1700, { width: 1200 });
const unk = sig('Unknown, 40 Hz wide', 2500, { sure: false });
const T0 = 1_000_000;

test('scan kinds: mode families and the rest', () => {
  assert.equal(scanKind(psk), 'psk');
  assert.equal(scanKind(sig('QPSK63', 0, { mode: 'QPSK63' })), 'psk');
  assert.equal(scanKind(oli), 'olivia');
  assert.equal(scanKind(pkt), 'packet');
  assert.equal(scanKind(sig('FT8', 0)), 'ft8');
  assert.equal(scanKind(sig('FT8? (not on the 15 s slots: is the PC\'s clock right?)', 0)), 'ft8');
  assert.equal(scanKind(sig('SSTV or WEFAX picture', 0)), 'picture');
  assert.equal(scanKind(sig('SSTV Martin 1', 0, { mode: 'SSTV' })), 'sstv');
  assert.equal(scanKind(unk), 'unknown');
});

test('scan actions kept: known kinds, decode only where the keyboard screen can', () => {
  assert.deepEqual(cleanScanActions({ psk: 'decode', packet: 'decode', unknown: 'ignore', ft8: 'decode', rtty: 'show', nope: 'ignore', cw: 'boom' }),
    { psk: 'decode', unknown: 'ignore' });
  assert.deepEqual(cleanScanActions(undefined), {});
  assert.deepEqual(cleanScanActions('x'), {});
});

test('the receiver is on a signal: same family, near its frequency', () => {
  const s = { mode: 'PSK63', pskHz: 1010 } as RttySettings;
  assert.ok(isTuned(psk, tunedOf(s)));
  assert.ok(!isTuned(psk, tunedOf({ ...s, pskHz: 1100 })));
  assert.ok(!isTuned(oli, tunedOf(s)));
  // a wide one: within half its width
  assert.ok(isTuned(oli, tunedOf({ mode: 'OLIVIA', oliviaHz: 1900 } as RttySettings)));
  // a picture not yet told apart is the SSTV one being received
  assert.ok(isTuned(sig('SSTV or WEFAX picture', 1900), tunedOf({ mode: 'SSTV' } as RttySettings)));
});

test('ignore hides; show is the default and goes nowhere', () => {
  const tuned = tunedOf({ mode: 'RTTY', centerHz: 500 } as RttySettings);
  const p = scanPlan([psk, oli, pkt, unk], { unknown: 'ignore', packet: 'ignore' }, tuned, { now: T0, userAt: 0 });
  assert.deepEqual(p.shown.map(d => d.label), ['PSK31', 'Olivia 8/250']);
  assert.equal(p.go, undefined);
});

test('decode goes to the strongest sure signal of a decode kind, when the receiver is free', () => {
  const free = tunedOf({ mode: 'RTTY', centerHz: 500 } as RttySettings);
  const acts = { psk: 'decode', olivia: 'decode' } as const;
  assert.equal(scanPlan([psk, oli], acts, free, { now: T0, userAt: 0 }).go, oli);
  assert.equal(scanPlan([psk, { ...oli, sure: false }], acts, free, { now: T0, userAt: 0 }).go, psk);
  // not sure of either: nowhere
  assert.equal(scanPlan([{ ...psk, sure: false }], acts, free, { now: T0, userAt: 0 }).go, undefined);
  // the receiver is on a signal that is still heard (any kind, ignored ones too): stay
  const onRtty = sig('RTTY 45/170', 500, { mode: 'RTTY', width: 250 });
  assert.equal(scanPlan([psk, oli, onRtty], { ...acts, rtty: 'ignore' }, free, { now: T0, userAt: 0 }).go, undefined);
  // already on the one to decode: stay
  assert.equal(scanPlan([oli], acts, tunedOf({ mode: 'OLIVIA', oliviaHz: 1800 } as RttySettings), { now: T0, userAt: 0 }).go, undefined);
  // the user changed it a moment ago, or we are sending: stay
  assert.equal(scanPlan([oli], acts, free, { now: T0, userAt: T0 - SCAN_HOLD_MS + 1000 }).go, undefined);
  assert.equal(scanPlan([oli], acts, free, { now: T0, userAt: T0 - SCAN_HOLD_MS - 1 }).go, oli);
  assert.equal(scanPlan([oli], acts, free, { now: T0, userAt: 0, transmitting: true }).go, undefined);
});
