/**
 * File Name ft8tx.test.ts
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
 * Purpose : Tests FT8 transmit and the QSO sequence.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import type { Ft8Decode, Ft8Qso } from '../shared/types';
import { callFor, encodeFt8, findFt8code, fmtReport, ft8Wave, Ft8Tx, pickStation, sequence, standardMessages } from '../main/ft8tx';
import { Ft8Engine, findJt9, runJt9, parseJt9Line, wavBytes } from '../main/ft8';
import { gridKm } from '../shared/modes';
// (findJt9 is also used by the multi-mode controller test)
import { HamlibRig, HrdRig, hrdFrame, hrdUnframe, Rig } from '../main/rig';
import { EventEmitter } from 'node:events';

const dec = (msg: string, snr = -12, slot = Date.UTC(2026, 10, 17, 12, 0, 0)): Ft8Decode =>
  ({ slot, utc: '120000', snr, dt: 0.1, freq: 1200, msg, mode: 'FT8', doubtful: false });

test('messages and reports', () => {
  assert.equal(fmtReport(-7), '-07');
  assert.equal(fmtReport(3), '+03');
  assert.equal(fmtReport(-40), '-30');
  assert.deepEqual(standardMessages('NA7KR', 'CN84kw', 'W9XYZ', -12), [
    'W9XYZ NA7KR CN84', 'W9XYZ NA7KR -12', 'W9XYZ NA7KR R-12', 'W9XYZ NA7KR RR73', 'W9XYZ NA7KR 73', 'CQ NA7KR CN84',
  ]);
});

test('sequence: we answer a CQ', () => {
  const me = 'NA7KR';
  assert.deepEqual(callFor(me, dec('CQ W9XYZ EN37')), { dx: 'W9XYZ', grid: 'EN37', next: 0 });
  assert.deepEqual(callFor(me, dec('CQ DX K1ABC FN42')), { dx: 'K1ABC', grid: 'FN42', next: 0 });
  // Tx1 sent, they send our report → we send R+report
  assert.deepEqual(sequence(me, 'W9XYZ', 0, dec('NA7KR W9XYZ -09', -14)), { kind: 'send', next: 2, report: -14, rstRcvd: '-09' });
  // R-report sent, they send RR73 → 73, done
  assert.deepEqual(sequence(me, 'W9XYZ', 2, dec('NA7KR W9XYZ RR73')), { kind: 'done', send: 4 });
  // other stations' traffic is ignored
  assert.deepEqual(sequence(me, 'W9XYZ', 2, dec('NA7KR G4ABC -05')), { kind: 'none' });
  assert.deepEqual(sequence(me, 'W9XYZ', 2, dec('K1ABC W9XYZ RR73')), { kind: 'none' });
});

test('sequence: someone answers our CQ', () => {
  const me = 'NA7KR';
  assert.deepEqual(sequence(me, '', 5, dec('NA7KR G4ABC IO91', -17)), { kind: 'send', next: 1, dx: 'G4ABC', grid: 'IO91', report: -17 });
  assert.deepEqual(sequence(me, 'G4ABC', 1, dec('NA7KR G4ABC R-03')), { kind: 'done', send: 3, rstRcvd: '-03' });
  assert.deepEqual(sequence(me, 'G4ABC', 3, dec('NA7KR G4ABC 73')), { kind: 'done' });
  assert.deepEqual(callFor(me, dec('NA7KR G4ABC IO91')), { dx: 'G4ABC', grid: 'IO91', next: 1 });
});

const jt9 = findJt9();
const ft8code = findFt8code(jt9);

test('transmit audio decodes as the message we meant (ft8code tones → our GFSK → jt9)', { skip: (!jt9 || !ft8code) && 'WSJT-X not installed' }, async () => {
  const msgs = ['CQ NA7KR CN84', 'W9XYZ NA7KR R-12', 'G4ABC NA7KR RR73'];
  const slot = new Int16Array(15 * 12000);
  for (let i = 0; i < msgs.length; i++) {
    const enc = await encodeFt8(ft8code!, msgs[i]);
    assert.equal(enc.tones.length, 79);
    assert.equal(enc.decoded, msgs[i]);
    const w = ft8Wave(enc.tones, 900 + i * 600, 12000, 0.25);
    for (let k = 0; k < w.length; k++) slot[6000 + k] += Math.round(w[k] * 32767 * 0.9);
  }
  for (let k = 0; k < slot.length; k++) slot[k] += ((k * 7919) % 601) - 300; // a little noise
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pt-tx-'));
  fs.writeFileSync(path.join(dir, '261117_120000.wav'), wavBytes(slot));
  const out = (await runJt9(jt9!, path.join(dir, '261117_120000.wav'), 'FT8', dir)).map(parseJt9Line).filter(Boolean);
  fs.rmSync(dir, { recursive: true, force: true });
  const got = out.map(d => [d!.msg, d!.freq, Math.abs(d!.dt) < 0.2]);
  assert.deepEqual(got.sort(), [['CQ NA7KR CN84', 900, true], ['G4ABC NA7KR RR73', 2100, true], ['W9XYZ NA7KR R-12', 1500, true]]);
});

/** Radio control that only notes when it was keyed. */
class FakeRig extends EventEmitter implements Rig {
  readonly kind = 'fake';
  keyed: boolean[] = [];
  async open() { /* */ }
  close() { /* */ }
  /** The dial. */
  async getFreq() { return 14_074_000; }
  async setFreq() { /* */ }
  async setDataMode() { /* */ }
  async setMode() { /* */ }
  /** Notes it. */
  async ptt(on: boolean) { this.keyed.push(on); }
}

test('controller: answers a CQ in the right slots, follows the QSO, logs it', { skip: !ft8code && 'WSJT-X not installed' }, async () => {
  const t0 = Date.UTC(2026, 10, 17, 12, 0, 0);
  let now = t0 + 14_000;
  const rig = new FakeRig();
  const sent: { msg: string; at: number }[] = [];
  const logged: Ft8Qso[] = [];
  let lastMsg = '';
  const tx = new Ft8Tx({
    me: () => 'NA7KR', myGrid: () => 'CN84', ft8code: () => ft8code, rig: () => rig, rigLabel: () => 'fake',
    play: async (_s, _r, at) => { sent.push({ msg: lastMsg, at }); },
    stopPlay: () => undefined, level: () => 0.3, stopCalls: () => 10, autoStopMin: () => 60, autoLog: () => true, dialHz: () => 14_074_000,
    log: async q => { logged.push(q); return 'test log'; }, now: () => now,
  });
  tx.on('state', s => { if (s.lastSent) lastMsg = s.lastSent; });
  const step = async (ms: number) => { now += ms; await new Promise(r => setTimeout(r, 120)); };
  tx.start();
  try {
  // W9XYZ calls CQ in an even slot (12:00:00); we double-click it
  tx.callStation(dec('CQ W9XYZ EN37', -11, t0));
  assert.equal(tx.state().parity, 1);
  await step(1050); // 12:00:15.05 — just into our odd slot
  for (let i = 0; i < 20 && !sent.length; i++) await step(0);
  assert.equal(sent.length, 1);
  assert.equal(tx.state().lastSent, 'W9XYZ NA7KR CN84');
  assert.equal(sent[0].at, t0 + 15_000 + 500, 'audio starts 0.5 s into the slot');
  // 12:00:30 they answer with a report
  now = t0 + 44_000;
  tx.onDecodes([dec('NA7KR W9XYZ -08', -13, t0 + 30_000)]);
  assert.equal(tx.state().next, 2);
  assert.equal(tx.state().msgs[2], 'W9XYZ NA7KR R-13');
  await step(1500);
  for (let i = 0; i < 20 && sent.length < 2; i++) await step(0);
  assert.equal(sent[1].msg, 'W9XYZ NA7KR R-13');
  // 12:01:00 RR73 → we send 73 and the QSO is logged
  now = t0 + 74_000;
  tx.onDecodes([dec('NA7KR W9XYZ RR73', -12, t0 + 60_000)]);
  await step(1500);
  for (let i = 0; i < 20 && sent.length < 3; i++) await step(0);
  assert.equal(sent[2].msg, 'W9XYZ NA7KR 73');
  for (let i = 0; i < 20 && !logged.length; i++) await step(0);
  assert.equal(logged.length, 1);
  assert.deepEqual([logged[0].call, logged[0].grid, logged[0].rstRcvd, logged[0].freqHz], ['W9XYZ', 'EN37', '-08', 14_074_000 + 1500]);
  assert.equal(tx.state().enabled, false, 'disarmed after 73');
  assert.deepEqual(rig.keyed, [true, false, true, false, true, false]);
  } finally {
    tx.stop();
  }
});

test('Auto Call picks the strongest qualifying CQ', () => {
  const o = { cqWord: '', callMinSnr: -18, skipWorked: true, maxCalls: 3, ignore: 'G4ABC', alwaysAnswer: true };
  const worked = new Set(['K1ABC']);
  const pick = pickStation('NA7KR', [
    dec('CQ K1ABC FN42', -5),        // worked before
    dec('CQ G4ABC IO91', -3),        // ignored
    dec('CQ DX W9XYZ EN37', -12),
    dec('CQ JA1XYZ PM95', -9),       // strongest that qualifies
    dec('CQ VK2ABC QF56', -21),      // too weak
    dec('W9XYZ G4ABC -10', -1),      // not a CQ
    dec('CQ NA7KR CN84', 0),         // me
  ], o, c => worked.has(c));
  assert.equal(pick?.msg, 'CQ JA1XYZ PM95');
  assert.equal(standardMessages('NA7KR', 'CN84', '', -10, 'dx')[5], 'CQ DX NA7KR CN84');
});

test('controller: no call starts while the carrier of Tune is on', async () => {
  const t0 = Date.UTC(2026, 10, 17, 12, 0, 0);
  let now = t0 + 14_000, carrier = true, played = 0;
  const tx = new Ft8Tx({
    me: () => 'NA7KR', myGrid: () => 'CN84', ft8code: () => 'ft8code', encode: async m => ({ tones: [0], decoded: m, kind: '' }), rig: () => null, rigLabel: () => 'VOX',
    play: async () => { played++; }, stopPlay: () => undefined, carrier: () => carrier, level: () => 0.3, stopCalls: () => 10, autoStopMin: () => 60, autoLog: () => true,
    dialHz: () => 14_074_000, log: async () => 'log', now: () => now,
  });
  tx.start();
  try {
    tx.callCq();
    for (const n of [1, 2]) { now = t0 + n * 15_000 + 50; await new Promise(r => setTimeout(r, 300)); }
    assert.equal(played, 0);
    assert.equal(tx.state().enabled, true, 'still wanted');
    carrier = false;
    for (const n of [3, 4]) { now = t0 + n * 15_000 + 50; await new Promise(r => setTimeout(r, 300)); }
    assert.equal(played, 1, 'the next own period goes out');
  } finally { tx.stop(); }
});

test('controller automation: Auto Call gives up and moves on, Auto CQ resumes, callers answered, the time limit ends it', async () => {
  const t0 = Date.UTC(2026, 10, 17, 12, 0, 0);
  let now = t0 + 14_000;
  const sent: string[] = [];
  const errors: string[] = [];
  let last = '';
  const tx = new Ft8Tx({
    me: () => 'NA7KR', myGrid: () => 'CN84', ft8code: () => 'ft8code', encode: async m => ({ tones: [0], decoded: m, kind: '' }), rig: () => null, rigLabel: () => 'VOX',
    play: async () => { sent.push(last); }, stopPlay: () => undefined, level: () => 0.3, stopCalls: () => 10, autoStopMin: () => 60, autoLog: () => true,
    dialHz: () => 14_074_000, log: async () => 'log', now: () => now,
    auto: () => ({ cqWord: '', callMinSnr: -20, skipWorked: false, maxCalls: 2, ignore: '', alwaysAnswer: true }),
  });
  tx.on('state', s => { if (s.transmitting && s.lastSent) last = s.lastSent; });
  tx.on('error', e => errors.push(e));
  const until = async (cond: () => boolean) => { for (let i = 0; i < 40 && !cond(); i++) await new Promise(r => setTimeout(r, 30)); };
  const slotAt = async (n: number) => { now = t0 + n * 15_000 + 50; await new Promise(r => setTimeout(r, 150)); };
  tx.start();
  try {
    // Auto Call on: the strongest CQ in the even slot gets called in the odd slots
    tx.setAuto({ call: true });
    tx.onDecodes([dec('CQ W9XYZ EN37', -15, t0), dec('CQ JA1XYZ PM95', -8, t0)]);
    assert.equal(tx.state().dxCall, 'JA1XYZ');
    await slotAt(1); await until(() => sent.length >= 1);
    await slotAt(3); await until(() => sent.length >= 2);
    assert.deepEqual(sent, ['JA1XYZ NA7KR CN84', 'JA1XYZ NA7KR CN84']);
    assert.equal(tx.state().enabled, false, 'gave up after 2 calls');
    assert.ok(errors.some(e => e.includes('No answer from JA1XYZ')));
    // next period: JA1XYZ is skipped, W9XYZ is called
    tx.onDecodes([dec('CQ JA1XYZ PM95', -8, t0 + 60_000), dec('CQ W9XYZ EN37', -15, t0 + 60_000)]);
    assert.equal(tx.state().dxCall, 'W9XYZ');
    tx.setAuto({ call: false });
    tx.halt();

    // Always answer: TX off, someone calls us → we answer with a report
    tx.onDecodes([dec('NA7KR G4ABC IO91', -11, t0 + 90_000)]);
    assert.deepEqual([tx.state().enabled, tx.state().dxCall, tx.state().next], [true, 'G4ABC', 1]);
    tx.halt();

    // Auto CQ: arms CQ straight away; after an hour without an answer it is switched off
    tx.setAuto({ cq: true });
    assert.equal(tx.state().enabled, true);
    assert.equal(tx.state().msgs[tx.state().next], 'CQ NA7KR CN84');
    now += 61 * 60_000;
    await new Promise(r => setTimeout(r, 200));
    const s = tx.state();
    assert.deepEqual([s.enabled, s.autoCq], [false, false]);
    assert.ok(errors.some(e => e.includes('no answer in 60 minutes') && e.includes('Auto CQ')));
  } finally {
    tx.stop();
  }
});

test('WSJT-Z options: priority, 73s, CQ targets, prefixes, worked-before by grid', () => {
  const base = { cqWord: '', callMinSnr: -24, skipWorked: false, maxCalls: 3, ignore: '', alwaysAnswer: true };
  const decs = [
    dec('CQ VK2XYZ QF56', -20),        // farthest from CN84 (Sydney)
    dec('CQ DX G4ABC IO91', -14),
    dec('CQ K7ABC DN13', -3),          // strongest, nearby
    dec('W9XYZ VK2DEF RR73', -10),     // finishing a QSO
    dec('CQ POTA W1AW FN31', -16),     // last decoded CQ
  ];
  const none = () => false;
  assert.equal(pickStation('NA7KR', decs, { ...base, priority: 'snr' }, none, 'CN84')?.msg, 'CQ K7ABC DN13');
  assert.equal(pickStation('NA7KR', decs, { ...base, priority: 'distance' }, none, 'CN84')?.msg, 'CQ VK2XYZ QF56');
  assert.equal(pickStation('NA7KR', decs, { ...base, priority: 'last' }, none, 'CN84')?.msg, 'CQ POTA W1AW FN31');
  // 73s count only when asked
  assert.equal(pickStation('NA7KR', decs, { ...base, priority: 'last', treat73AsCq: true }, none)?.msg, 'CQ POTA W1AW FN31');
  assert.equal(pickStation('NA7KR', [decs[3]], { ...base, treat73AsCq: true }, none)?.msg, 'W9XYZ VK2DEF RR73');
  assert.equal(pickStation('NA7KR', [decs[3]], base, none), null);
  // CQ targets: include keeps plain CQs and the listed targets; exclude drops them; prefer ranks them first
  const inc = pickStation('NA7KR', decs, { ...base, priority: 'snr', cqTargetMode: 'include', cqTargets: 'DX' }, none);
  assert.equal(inc?.msg, 'CQ K7ABC DN13');
  assert.equal(pickStation('NA7KR', decs.filter(d => d.msg !== 'CQ K7ABC DN13' && !d.msg.startsWith('CQ VK')), { ...base, cqTargetMode: 'include', cqTargets: 'DX' }, none)?.msg, 'CQ DX G4ABC IO91');
  assert.equal(pickStation('NA7KR', decs, { ...base, priority: 'snr', cqTargetMode: 'prefer', cqTargets: 'POTA' }, none)?.msg, 'CQ POTA W1AW FN31');
  assert.notEqual(pickStation('NA7KR', decs, { ...base, priority: 'last', cqTargetMode: 'exclude', cqTargets: 'POTA' }, none)?.msg, 'CQ POTA W1AW FN31');
  // prefixes
  assert.equal(pickStation('NA7KR', decs, { ...base, prefixMode: 'include', prefixes: 'JA VK' }, none)?.msg, 'CQ VK2XYZ QF56');
  assert.equal(pickStation('NA7KR', decs, { ...base, priority: 'snr', prefixMode: 'exclude', prefixes: 'K7' }, none)?.msg, 'CQ DX G4ABC IO91');
  // worked-before via the skip callback, which also gets the grid
  assert.equal(pickStation('NA7KR', decs, { ...base, priority: 'snr' }, (_c, g) => g === 'DN13')?.msg, 'CQ DX G4ABC IO91');
  assert.ok(Math.abs(gridKm('CN84', 'PM95')! - 7800) < 200, `CN84→PM95 ${gridKm('CN84', 'PM95')} km`);
  assert.ok(gridKm('CN84', 'QF56')! > 11_500, `CN84→QF56 ${gridKm('CN84', 'QF56')} km`);
});

test('WSJT-Z options in the controller: pounce, auto ignore after the calls limit, stop after N QSOs', async () => {
  const t0 = Date.UTC(2026, 10, 17, 12, 0, 0);
  let now = t0 + 14_000;
  let auto = { cqWord: '', callMinSnr: -24, skipWorked: false, maxCalls: 9, ignore: '', alwaysAnswer: true, pounce: true, autoIgnore: true, ignoreResetMin: 30, stopAfter: 1 };
  const errors: string[] = [];
  const tx = new Ft8Tx({
    me: () => 'NA7KR', myGrid: () => 'CN84', ft8code: () => 'ft8code', encode: async m => ({ tones: [0], decoded: m, kind: '' }), rig: () => null, rigLabel: () => 'VOX',
    play: async () => undefined, stopPlay: () => undefined, level: () => 0.3, stopCalls: () => 1, autoStopMin: () => 60, autoLog: () => true,
    dialHz: () => 14_074_000, log: async () => 'log', now: () => now, auto: () => auto,
  });
  tx.on('error', e => errors.push(e));
  tx.start();
  try {
    // Pounce: put a call in the DX box; when it's heard calling CQ we call it
    tx.set({ dxCall: 'JA1XYZ' });
    tx.onDecodes([dec('CQ G4ABC IO91', -5, t0)]);
    assert.equal(tx.state().enabled, false);
    tx.onDecodes([dec('CQ JA1XYZ PM95', -19, t0)]);
    assert.deepEqual([tx.state().enabled, tx.state().dxCall, tx.state().next], [true, 'JA1XYZ', 0]);
    // the limit (one call here) ends calling it, as our next slot starts → it is auto-ignored
    now = t0 + 15_000 + 100; // an odd slot: ours
    for (let i = 0; i < 100 && (tx.state().transmitting || !tx.state().lastSent); i++) await new Promise(r => setTimeout(r, 30));
    assert.equal(tx.state().enabled, true, 'called once');
    now = t0 + 3 * 15_000 + 100;
    await new Promise(r => setTimeout(r, 200));
    assert.equal(tx.state().enabled, false);
    assert.deepEqual(tx.state().autoIgnored, ['JA1XYZ']);
    tx.setAuto({ call: true });
    tx.onDecodes([dec('CQ JA1XYZ PM95', -2, now)]);
    assert.equal(tx.state().enabled, false, 'ignored station not called');
    // ... until the ignore list resets
    now += 31 * 60_000;
    auto = { ...auto, pounce: false };
    tx.onDecodes([dec('CQ JA1XYZ PM95', -2, now)]);
    assert.equal(tx.state().dxCall, 'JA1XYZ');
    assert.equal(tx.state().autoLeft, 1);
    // finish one QSO: the limit of 1 turns the automation off
    tx.onDecodes([dec('NA7KR JA1XYZ -11', -3, now)]);
    tx.onDecodes([dec('NA7KR JA1XYZ RR73', -3, now + 30_000)]);
    tx.onDecodes([dec('NA7KR JA1XYZ 73', -3, now + 60_000)]);
    const s = tx.state();
    assert.deepEqual([s.autoCall, s.autoCq, s.autoLeft], [false, false, undefined]);
    assert.ok(errors.some(e => e.includes('QSO limit')));
  } finally {
    tx.stop();
  }
});

const jt9path = findJt9();

test('controller in other modes: JT65 one-minute periods with RRR, WSPR beacon timing', { skip: !jt9path && 'WSJT-X not installed' }, async () => {
  const t0 = Date.UTC(2026, 10, 17, 12, 0, 0);
  let now = t0 + 59_500;
  let mode: 'JT65' | 'WSPR' = 'JT65';
  const plays: { at: number; n: number; rate: number }[] = [];
  const tx = new Ft8Tx({
    me: () => 'NA7KR', myGrid: () => 'CN84', ft8code: () => null, rig: () => null, rigLabel: () => 'VOX',
    play: async (s, rate, at) => { plays.push({ at, n: s.length, rate }); }, stopPlay: () => undefined, level: () => 0.3,
    stopCalls: () => 0, autoStopMin: () => 0, autoLog: () => true, dialHz: () => 14_076_000, log: async () => 'log', now: () => now,
    mode: () => mode, period: () => (mode === 'WSPR' ? 120 : 60), submode: () => 'A', jt9: () => jt9path,
    wspr: () => ({ dbm: 37, pct: 100 }),
  });
  const until = async (cond: () => boolean) => { for (let i = 0; i < 60 && !cond(); i++) await new Promise(r => setTimeout(r, 50)); };
  tx.start();
  try {
    tx.set({});
    assert.equal(tx.state().msgs[3], 'DX NA7KR RRR', 'JT65 Tx4 is RRR');
    // a CQ heard in the 12:00 minute → we answer in 12:01
    tx.callStation({ ...dec('CQ K1ABC FN42', -18, t0), mode: 'JT65' });
    assert.equal(tx.state().parity, 1);
    now = t0 + 60_050;
    await until(() => plays.length >= 1);
    assert.equal(plays[0].at, t0 + 61_000, 'JT65 starts 1 s into the minute');
    assert.ok(Math.abs(plays[0].n / plays[0].rate - 46.8) < 0.1, `JT65 lasts 46.8 s (got ${(plays[0].n / plays[0].rate).toFixed(2)})`);
    tx.halt();

    // WSPR beacon at 100%: transmits, but never two periods in a row
    mode = 'WSPR';
    now = t0 + 119_000;
    tx.enable(true);
    now = t0 + 120_050;
    await until(() => plays.length >= 2);
    assert.equal(tx.state().lastSent, 'NA7KR CN84 37');
    assert.equal(plays[1].at, t0 + 121_000);
    assert.ok(Math.abs(plays[1].n / plays[1].rate - 110.6) < 0.1, 'WSPR lasts 110.6 s');
    now = t0 + 240_050;
    await new Promise(r => setTimeout(r, 400));
    assert.equal(plays.length, 2, 'skips the next period');
    now = t0 + 360_050;
    await until(() => plays.length >= 3);
    assert.equal(plays[2].at, t0 + 361_000);
  } finally {
    tx.stop();
  }
});

test('HRD protocol: framing and the commands WSJT-X uses', async () => {
  assert.equal(hrdUnframe(hrdFrame('get frequency'))!.text, 'get frequency');
  const seen: string[] = [];
  let freq = 7_074_000, tx = 0;
  const srv = net.createServer(sock => {
    let buf: Buffer = Buffer.alloc(0);
    sock.on('data', d => {
      buf = Buffer.concat([buf, d]);
      for (let m = hrdUnframe(buf); m; m = hrdUnframe(buf)) {
        buf = m.rest;
        const c = m.text;
        seen.push(c);
        const cmd = c.replace(/^\[\d+\] /, '');
        const reply = cmd === 'get context' ? '7'
          : cmd === 'get radios' ? '1:IC-7300' : cmd === 'get radio' ? 'IC-7300'
            : cmd === 'get buttons' ? 'ATT,NB,TX,TX~Data,Tune' : cmd === 'get dropdowns' ? 'AGC,Mode,Filter'
              : cmd === 'get frequency' ? String(freq)
                : cmd.startsWith('set frequency-hz ') ? ((freq = Number(cmd.split(' ')[2])), 'OK')
                  : cmd.startsWith('set button-select TX ') ? ((tx = Number(cmd.split(' ')[3])), 'OK')
                    : cmd === 'get dropdown-list {Mode}' ? 'LSB,USB,AM,CW,RTTY,FM,LSB-D,USB-D' : cmd.startsWith('set dropdown Mode ') ? 'OK' : 'ERROR';
        sock.write(hrdFrame(reply));
      }
    });
  }).listen(0, '127.0.0.1');
  await new Promise(r => srv.once('listening', r));
  const rig = new HrdRig('127.0.0.1', (srv.address() as net.AddressInfo).port);
  await rig.open();
  assert.equal(rig.radioName, 'IC-7300');
  assert.equal(await rig.getFreq(), 7_074_000);
  await rig.setFreq(14_074_000);
  assert.equal(freq, 14_074_000);
  await rig.setDataMode();
  await rig.ptt(true);
  assert.equal(tx, 1);
  await rig.ptt(false);
  assert.equal(tx, 0);
  rig.close();
  srv.close();
  assert.ok(seen.includes('[7] set dropdown Mode USB-D 7'), seen.join(' | '));
  assert.ok(seen.includes('[7] set button-select TX 1'));
});

test('Hamlib rigctld protocol', async () => {
  let freq = 14_074_000, ptt = 0, mode = '';
  const srv = net.createServer(sock => {
    let buf = '';
    sock.on('data', d => {
      buf += d.toString();
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const c = buf.slice(0, i); buf = buf.slice(i + 1);
        if (c === 'f') sock.write(`${freq}\n`);
        else if (c.startsWith('F ')) { freq = Number(c.slice(2)); sock.write('RPRT 0\n'); }
        else if (c.startsWith('T ')) { ptt = Number(c.slice(2)); sock.write('RPRT 0\n'); }
        else if (c.startsWith('M ')) { mode = c.split(' ')[1]; sock.write(mode === 'PKTUSB' ? 'RPRT 0\n' : 'RPRT -1\n'); }
        else sock.write('RPRT -11\n');
      }
    });
  }).listen(0, '127.0.0.1');
  await new Promise(r => srv.once('listening', r));
  const rig = new HamlibRig({ host: '127.0.0.1', port: (srv.address() as net.AddressInfo).port });
  await rig.open();
  assert.equal(await rig.getFreq(), 14_074_000);
  await rig.setFreq(7_074_000);
  await rig.setDataMode();
  await rig.ptt(true);
  assert.deepEqual([freq, mode, ptt], [7_074_000, 'PKTUSB', 1]);
  await rig.ptt(false);
  assert.equal(ptt, 0);
  rig.close();
  srv.close();
});

test('our own transmission is not decoded: the periods we were on the air in are skipped', async () => {
  const t0 = Date.UTC(2026, 10, 17, 12, 0, 0);
  let now = t0 + 15_200;
  const rig = new FakeRig();
  const tx = new Ft8Tx({
    me: () => 'NA7KR', myGrid: () => 'CN84', ft8code: () => null, rig: () => rig, rigLabel: () => 'fake',
    play: async () => { now += 12_800; }, // on the air until 12:00:28
    stopPlay: () => undefined, level: () => 0.3, stopCalls: () => 10, autoStopMin: () => 60, autoLog: () => false, dialHz: () => 14_074_000,
    log: async () => 'test log', now: () => now,
  });
  await tx.tune(true);
  assert.deepEqual(rig.keyed, [true, false]);
  assert.equal(tx.sentDuring(t0 + 15_000, t0 + 30_000), true, 'the period we sent in');
  assert.equal(tx.sentDuring(t0, t0 + 15_000), false, 'the period before');
  assert.equal(tx.sentDuring(t0 + 30_000, t0 + 45_000), false, 'the period after');
  assert.equal(tx.sentDuring(t0 + 27_500, t0 + 40_000), false, 'under a second of overlap is not enough');

  // the decoder asks, and leaves out only the period we sent in
  const eng = new Ft8Engine({ jt9: () => 'jt9', workDir: () => os.tmpdir(), now: () => now, sentDuring: (a, b) => tx.sentDuring(a, b) });
  const decoded: number[] = [];
  (eng as unknown as { decodeSlot(s: number): Promise<unknown> }).decodeSlot = async s => { decoded.push(s); return []; };
  eng.start();
  try {
    const chunk = new Int16Array(1200);
    for (now = t0 + 100; now <= t0 + 59_000; now += 100) {
      eng.push(chunk, now);
      (eng as unknown as { tick(): void }).tick();
    }
  } finally {
    eng.stop();
  }
  assert.deepEqual(decoded.filter(s => s >= t0).map(s => (s - t0) / 1000), [0, 30], 'decoded 12:00:00 and 12:00:30, not 12:00:15');
});

test('Enable TX off and Halt TX stop Auto CQ and Auto Call too, or they would switch TX straight back on', () => {
  const tx = new Ft8Tx({
    me: () => 'NA7KR', myGrid: () => 'CN84', ft8code: () => 'ft8code', rig: () => null, rigLabel: () => 'fake',
    play: async () => undefined, stopPlay: () => undefined, level: () => 0.3, stopCalls: () => 10, autoStopMin: () => 60, autoLog: () => false,
    dialHz: () => 14_074_000, log: async () => 'test log',
  });
  tx.setAuto({ cq: true });
  assert.deepEqual([tx.state().enabled, tx.state().autoCq], [true, true]);
  tx.enable(false);
  assert.deepEqual([tx.state().enabled, tx.state().autoCq, tx.state().autoCall], [false, false, false]);
  tx.setAuto({ cq: true, call: true });
  tx.halt();
  assert.deepEqual([tx.state().enabled, tx.state().autoCq, tx.state().autoCall], [false, false, false]);
});

test('with Auto CQ or Auto Call on, a finished QSO is logged without asking', async () => {
  const logged: string[] = [];
  const make = () => new Ft8Tx({
    me: () => 'NA7KR', myGrid: () => 'CN84', ft8code: () => 'ft8code', rig: () => null, rigLabel: () => 'fake',
    play: async () => undefined, stopPlay: () => undefined, level: () => 0.3, stopCalls: () => 10, autoStopMin: () => 60,
    autoLog: () => false, // the setting is off
    dialHz: () => 14_074_000, log: async q => { logged.push(q.call); return 'test log'; },
  });
  const finish = (tx: Ft8Tx) => (tx as unknown as { complete(): void }).complete();

  const byHand = make();
  byHand.set({ dxCall: 'W1AW' });
  finish(byHand);
  assert.equal(byHand.state().pendingLog?.call, 'W1AW', 'by hand: asks (the pop-up)');
  assert.deepEqual(logged, []);

  const auto = make();
  auto.setAuto({ cq: true });
  auto.set({ dxCall: 'K1ABC' });
  finish(auto);
  await new Promise(r => setTimeout(r, 20));
  assert.deepEqual(logged, ['K1ABC'], 'Auto CQ: logged');
  assert.equal(auto.state().pendingLog, undefined, 'no pop-up');
});

test('Halt TX while the message is being made, or the radio keyed: nothing is sent, also with Tune', async () => {
  const t0 = Date.UTC(2026, 10, 17, 12, 0, 0);
  let now = t0 + 14_000, played = 0, letGo = () => undefined as void, where = '';
  const gate = (w: string) => (where === w ? new Promise<void>(r => { letGo = r; }) : Promise.resolve());
  const rig = new FakeRig(), key = rig.ptt.bind(rig);
  rig.ptt = async on => { await key(on); if (on) await gate('ptt'); };
  const tx = new Ft8Tx({
    me: () => 'NA7KR', myGrid: () => 'CN84', ft8code: () => 'x', encode: async m => { await gate('encode'); return { tones: new Array(79).fill(0), decoded: m, kind: 'test' } as never; },
    rig: () => rig, rigLabel: () => 'fake', play: async () => { played++; }, stopPlay: () => undefined, level: () => 0.3, stopCalls: () => 10, autoStopMin: () => 60, autoLog: () => true,
    dialHz: () => 14_074_000, log: async () => 'log', now: () => now,
  });
  const wait = () => new Promise(r => setTimeout(r, 250));
  const nextSlot = async () => { tx.callCq(); tx.set({ parity: 1 }); now += 30_000 - ((now - t0) % 30_000) + 15_050; await wait(); };
  tx.start();
  try {
    for (const w of ['encode', 'ptt']) {
      where = w; rig.keyed.length = 0;
      await nextSlot();
      tx.halt(); letGo(); await wait();
      assert.equal(played, 0, 'halted during ' + w + ': nothing is sent');
      assert.notEqual(rig.keyed.at(-1), true, 'and the radio is not left keyed');
      assert.equal(tx.state().transmitting, false);
    }
    const tune = tx.tune(true); await wait();
    tx.halt(); letGo(); await tune;
    assert.equal(played, 0, 'Tune: no tone'); assert.equal(rig.keyed.at(-1), false); assert.equal(tx.state().tuning, false);
    where = ''; await nextSlot();
    assert.equal(played, 1, 'and without a halt it is sent as before'); assert.equal(rig.keyed.at(-1), false);
  } finally { tx.stop(); }
});

test('after hold() nothing starts by itself until someone does it by hand', () => {
  const now = Date.UTC(2026, 10, 17, 12, 0, 14);
  const tx = new Ft8Tx({
    me: () => 'NA7KR', myGrid: () => 'CN84', ft8code: () => 'x', rig: () => null, rigLabel: () => 'fake', play: async () => undefined, stopPlay: () => undefined, level: () => 0.3, stopCalls: () => 10, autoStopMin: () => 60, autoLog: () => true,
    dialHz: () => 14_074_000, log: async () => 'log', now: () => now, auto: () => ({ cqWord: '', callMinSnr: -20, skipWorked: false, maxCalls: 2, ignore: '', alwaysAnswer: true, pounce: true }),
  });
  tx.callStation(dec('CQ W9XYZ EN37', -11, now)); tx.hold();
  tx.onDecodes([dec('NA7KR W9XYZ -08', -13, now), dec('NA7KR G4ABC IO91', -11, now), dec('CQ W9XYZ EN37', -11, now)]);
  assert.equal(tx.state().enabled, false, 'the station being worked, a caller and pounce do not start it');
  tx.callCq(); assert.equal(tx.state().enabled, true, 'by hand it goes on');
  tx.halt(); tx.onDecodes([dec('NA7KR G4ABC IO91', -11, now)]);
  assert.equal(tx.state().enabled, true, 'and then always answer works as before');
});

test('WSPR: the share of periods is what was set, and never two in a row', async () => {
  const t0 = Date.UTC(2026, 10, 17, 12, 0, 0), P = 120_000;
  const run = async (pct: number, periods: number) => {
    let now = t0 + 30_000;
    const sent: number[] = [];
    const tx = new Ft8Tx({
      me: () => 'NA7KR', myGrid: () => 'CN84', ft8code: () => null, jt9: () => 'x', rig: () => null, rigLabel: () => 'fake', play: async (_s, _r, at) => { sent.push(Math.floor(at / P) - t0 / P); }, stopPlay: () => undefined,
      level: () => 0.3, stopCalls: () => 0, autoStopMin: () => 0, autoLog: () => true, dialHz: () => 14_095_600, log: async () => 'log', now: () => now, mode: () => 'WSPR', period: () => 120, wspr: () => ({ dbm: 37, pct }),
    });
    const inside = tx as unknown as { tick(): void; makeAudio(msg: string): Promise<unknown> };
    inside.makeAudio = async msg => ({ wave: new Float32Array(1), rate: 48000, startMs: 1000, decoded: msg, kind: 'x' });
    tx.enable(true);
    for (; now < t0 + periods * P; now += now % P > 117_000 || now % P < 3000 ? 250 : 5000) { inside.tick(); await new Promise(r => setImmediate(r)); }
    tx.stop();
    return sent;
  };
  assert.deepEqual(await run(100, 8), [1, 3, 5, 7], '100 %: every second period');
  assert.deepEqual(await run(0, 8), [], '0 %: never');
  const some = await run(50, 600);
  assert.ok(some.length > 150 && some.length < 250, `50 %: about a third of the periods, as none follow each other (got ${some.length} of 600)`);
  assert.ok(some.every((s, i) => !i || s - some[i - 1] > 1), 'never two in a row');
});
