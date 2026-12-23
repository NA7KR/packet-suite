/**
 * File Name foxhound.test.ts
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
 * Purpose : Tests Fox and Hound.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AutoSettings, FoxSettings, Ft8Decode, Ft8Qso } from '../shared/types';
import { DEFAULT_AUTO } from '../shared/modes';
import { encodeFt8, findFt8code, Ft8Tx, ft8Wave, mixWaves } from '../main/ft8tx';
import { baseCall, foxMessage, foxReport, foxTooClose, sortCallers, toMe } from '../main/foxhound';
import { findJt9, parseJt9Line, runJt9, wavBytes } from '../main/ft8';
import { senderOf } from '../main/pskreporter';

const T0 = Date.UTC(2026, 11, 19, 12, 0, 0);
const P = 15_000;

/** A station: the real controller, a clock of its own, and what it sent. */
function station(me: string, grid: string, o: { auto?: Partial<AutoSettings>; fox?: FoxSettings; dial?: number; worked?: string[] } = {}) {
  let now = T0;
  const sent: string[] = [], logged: Ft8Qso[] = [], errors: string[] = [];
  const worked = new Set(o.worked);
  const tx = new Ft8Tx({
    me: () => me, myGrid: () => grid, ft8code: () => 'ft8code', rig: () => null, rigLabel: () => 'test',
    encode: async m => ({ tones: [0], decoded: m, kind: '' }),
    play: async () => undefined, stopPlay: () => undefined, level: () => 0.3, stopCalls: () => 10, autoStopMin: () => 60, autoLog: () => true,
    dialHz: () => o.dial ?? 14_074_000, log: async q => { logged.push(q); worked.add(q.call); return 'log'; }, now: () => now,
    auto: () => ({ ...DEFAULT_AUTO, ...o.auto }), worked: c => worked.has(c), fox: () => o.fox ?? { slots: 3, order: 'distance', moreCq: false },
  });
  tx.on('state', s => { if (s.transmitting) sent.push(s.lastSent!); });
  tx.on('error', e => errors.push(e));
  return {
    me, tx, sent, logged, errors,
    /** period n begins: transmit if it is ours; returns what went out */
    async begin(n: number): Promise<{ msgs: string[]; freq: number }> {
      now = T0 + n * P + 50;
      const was = sent.length, freq = tx.state().txFreq;
      (tx as unknown as { tick(): void }).tick();
      for (let i = 0; i < 20; i++) await new Promise(r => setImmediate(r));
      return { msgs: sent.length > was ? sent[sent.length - 1].split(' | ') : [], freq };
    },
    /** period n ends with these decodes */
    end(n: number, decodes: Ft8Decode[]) { now = T0 + n * P + 14_300; tx.onDecodes(decodes); },
  };
}
const dec = (n: number, msg: string, snr = -10, freq = 1500): Ft8Decode =>
  ({ slot: T0 + n * P, utc: '', snr, dt: 0.1, freq, msg, mode: 'FT8', doubtful: false });

test('Auto CQ works everyone who answers: farthest first, RR73 again when the report is repeated, then CQ', async () => {
  const me = station('W1AW', 'FN31');
  me.tx.setAuto({ cq: true });
  assert.deepEqual((await me.begin(0)).msgs, ['CQ W1AW FN31']);
  me.end(1, [dec(1, 'W1AW K9ABC EN52', -3), dec(1, 'W1AW VK2ABC QF56', -15), dec(1, 'W1AW G4ABC IO91', -8)]);
  assert.deepEqual(me.tx.state().callers!.map(c => c.call), ['G4ABC', 'K9ABC']);
  assert.deepEqual((await me.begin(2)).msgs, ['VK2ABC W1AW -15']);
  me.end(3, [dec(3, 'W1AW VK2ABC R-12')]);
  assert.deepEqual((await me.begin(4)).msgs, ['VK2ABC W1AW RR73']);
  assert.deepEqual(me.logged.map(q => q.call), ['VK2ABC']);
  // the pause: nothing is picked before the next period is heard
  await me.begin(5);
  assert.deepEqual([me.tx.state().enabled, me.tx.state().dxCall], [false, 'VK2ABC']);
  me.end(5, [dec(5, 'W1AW VK2ABC R-12'), dec(5, 'W1AW K9ABC EN52', -3)]);
  assert.deepEqual((await me.begin(6)).msgs, ['VK2ABC W1AW RR73'], 'missed it: again');
  me.end(7, [dec(7, 'W1AW VK2ABC 73')]);
  assert.deepEqual((await me.begin(8)).msgs, ['G4ABC W1AW -08']);
  me.end(9, [dec(9, 'W1AW G4ABC R-01')]);
  assert.deepEqual((await me.begin(10)).msgs, ['G4ABC W1AW RR73']);
  me.end(11, []); // silence: it got our RR73
  assert.deepEqual((await me.begin(12)).msgs, ['K9ABC W1AW -03']);
  // now G4ABC turns out to have missed RR73 after all: it gets it once K9ABC is done
  me.end(13, [dec(13, 'W1AW K9ABC R+02'), dec(13, 'W1AW G4ABC R-01')]);
  assert.deepEqual((await me.begin(14)).msgs, ['K9ABC W1AW RR73']);
  me.end(15, []);
  assert.deepEqual((await me.begin(16)).msgs, ['G4ABC W1AW RR73']);
  me.end(17, []);
  assert.deepEqual((await me.begin(18)).msgs, ['CQ W1AW FN31'], 'nobody left');
  assert.deepEqual(me.logged.map(q => [q.call, q.rstSent, q.rstRcvd]), [['VK2ABC', '-15', '-12'], ['G4ABC', '-08', '-01'], ['K9ABC', '-03', '+02']], 'each logged once');
});

test('Auto: no decode at all after RR73 (the decoder did not run): goes on by itself in the next period', async () => {
  const me = station('W1AW', 'FN31');
  me.tx.setAuto({ cq: true });
  await me.begin(0);
  me.end(1, [dec(1, 'W1AW K9ABC EN52'), dec(1, 'W1AW G4ABC IO91')]);
  await me.begin(2);
  me.end(3, [dec(3, 'W1AW G4ABC R-01')]);
  await me.begin(4);
  await me.begin(5);
  assert.deepEqual((await me.begin(6)).msgs, [], 'waits a moment for a late decode');
  const t = me.tx as unknown as { listen: { until: number } };
  assert.equal(t.listen.until, T0 + 6 * P + 1500, 'still in time for this period');
  assert.deepEqual((await me.begin(8)).msgs, ['K9ABC W1AW -10']);
});

test('Auto: a caller that goes quiet is left after the set tries, and its next turn is after the others', async () => {
  const me = station('W1AW', 'FN31', { auto: { maxCalls: 2 } });
  me.tx.setAuto({ cq: true });
  await me.begin(0);
  me.end(1, [dec(1, 'W1AW VK2ABC QF56'), dec(1, 'W1AW G4ABC IO91'), dec(1, 'W1AW K9ABC EN52')]);
  await me.begin(2); me.end(3, []);
  await me.begin(4); me.end(5, [dec(5, 'W1AW VK2ABC QF56')]); // calls again: does not hear us
  assert.ok(me.errors.some(e => e.includes('VK2ABC') && e.includes('moving on')));
  const order: string[] = [];
  for (let n = 6; n < 20; n += 2) { const m = (await me.begin(n)).msgs[0] ?? ''; order.push(m); me.end(n + 1, []); }
  assert.ok(order.findIndex(m => m.startsWith('G4ABC')) >= 0 && order.findIndex(m => m.startsWith('K9ABC')) > order.findIndex(m => m.startsWith('G4ABC')), order.join(', '));
});

test('a caller that starts working someone else leaves the list; order by signal or by who came first', () => {
  for (const [callerOrder, first] of [['snr', 'K9ABC'], ['first', 'G4ABC'], ['distance', 'VK2ABC']] as const) {
    const me = station('W1AW', 'FN31', { auto: { callerOrder, alwaysAnswer: false } });
    me.end(1, [dec(1, 'W1AW G4ABC IO91', -20)]);
    me.end(3, [dec(3, 'W1AW K9ABC EN52', 5), dec(3, 'W1AW VK2ABC QF56', -15), dec(3, 'W1AW N0ABC EN35', -18)]);
    assert.equal(me.tx.state().callers![0].call, first, callerOrder);
    me.end(5, [dec(5, 'K7ABC N0ABC R-05'), dec(5, 'CQ G4ABC IO91')]);
    assert.deepEqual(me.tx.state().callers!.map(c => c.call).sort(), ['G4ABC', 'K9ABC', 'VK2ABC']);
    assert.equal(me.tx.state().enabled, false, 'TX off and no Always answer: only listed');
  }
});

test('by hand, without Auto: the best of several answers, and it stops after that QSO', async () => {
  const me = station('W1AW', 'FN31');
  me.tx.callCq();
  await me.begin(0);
  me.end(1, [dec(1, 'W1AW K9ABC EN52'), dec(1, 'W1AW VK2ABC QF56')]);
  assert.deepEqual((await me.begin(2)).msgs, ['VK2ABC W1AW -10']);
  me.end(3, [dec(3, 'W1AW VK2ABC R-12')]);
  await me.begin(4); me.end(5, []);
  assert.deepEqual((await me.begin(6)).msgs, []);
  assert.deepEqual(me.tx.state().callers!.map(c => c.call), ['K9ABC'], 'still listed');
  me.tx.caller('K9ABC'); // a click
  assert.deepEqual((await me.begin(8)).msgs, ['K9ABC W1AW -10']);
});

test('Halt TX while it listens after RR73: stays off', async () => {
  const me = station('W1AW', 'FN31');
  me.tx.setAuto({ cq: true });
  await me.begin(0);
  me.end(1, [dec(1, 'W1AW K9ABC EN52'), dec(1, 'W1AW VK2ABC QF56')]);
  await me.begin(2); me.end(3, [dec(3, 'W1AW VK2ABC R-12')]);
  await me.begin(4);
  me.tx.halt();
  for (let n = 5; n < 10; n++) assert.deepEqual((await me.begin(n)).msgs, []);
});

test('Fox messages, calls, reports and frequencies', () => {
  assert.deepEqual(foxMessage('K1ABC RR73; W9XYZ <KH1/KH7Z> -08'), { done: 'K1ABC', next: 'W9XYZ', fox: 'KH1/KH7Z', report: '-08' });
  assert.equal(foxMessage('K1ABC W9XYZ RR73'), null);
  assert.deepEqual(toMe('W9XYZ', 'K1ABC RR73; W9XYZ <KH7Z> -08'), { from: 'KH7Z', extra: '-08' });
  assert.deepEqual(toMe('K1ABC', 'K1ABC RR73; W9XYZ <...> -08'), { from: '...', extra: 'RR73' });
  assert.equal(toMe('G4ABC', 'K1ABC RR73; W9XYZ <KH7Z> -08'), null);
  assert.deepEqual([baseCall('PJ4/K1ABC'), baseCall('K1ABC/P'), baseCall('<W1AW>')], ['K1ABC', 'K1ABC', 'W1AW']);
  assert.deepEqual([-11, -8, 3, -40, 45].map(foxReport), ['-10', '-08', '+04', '-30', '+32']);
  assert.deepEqual([14_074_000, 14_076_500, 14_071_500, 14_090_000, 14_077_000].map(foxTooClose), [true, true, true, false, false]);
  const c = (call: string, km: number, snr: number, since: number, x = {}) => ({ call, grid: '', km, snr, since, slot: since, ...x });
  const list = [c('A1A', 100, 0, 3), c('B1B', 900, -20, 2), c('C1C', 500, 9, 1), c('D1D', 1, -24, 4, { first: true }), c('E1E', 9999, 9, 0, { later: true })];
  assert.deepEqual(sortCallers(list, 'distance').map(x => x.call), ['D1D', 'B1B', 'C1C', 'A1A', 'E1E']);
  assert.deepEqual(sortCallers(list, 'snr').map(x => x.call), ['D1D', 'C1C', 'A1A', 'B1B', 'E1E']);
  assert.deepEqual(sortCallers(list, 'first').map(x => x.call), ['D1D', 'C1C', 'B1B', 'A1A', 'E1E']);
  assert.deepEqual(senderOf('K1ABC RR73; W9XYZ <KH7Z> -08', 'FT8'), { call: 'KH7Z', grid: '' });
});

test('a Fox and six Hounds work each other, with an RR73 and a report lost on the way', async () => {
  const dial = 14_090_000;
  const fox = station('KH7Z', 'AJ10', { dial, fox: { slots: 2, order: 'distance', moreCq: true } });
  const hounds = [['K1ABC', 'FN42'], ['W9XYZ', 'EN37'], ['G4ABC', 'IO91'], ['JA1XYZ', 'PM95'], ['VK2ABC', 'QF56'], ['DL1ABC', 'JO62']].map(([c, g]) => station(c, g, { dial }));
  fox.tx.setRole('fox');
  fox.tx.enable(true);
  for (const h of hounds) { h.tx.set({ txFreq: 600 }); h.tx.setRole('hound'); }
  let most = 0, two = 0, n = 0, lost = 0;
  for (; n < 60 && !hounds.every(h => h.logged.length); n++) {
    const onAir: { by: string; msg: string; freq: number }[] = [];
    for (const s of [fox, ...hounds]) {
      const o = await s.begin(n);
      if (o.msgs.length && s === fox) { assert.equal(n % 2, 0, 'the Fox in the even periods'); most = Math.max(most, o.msgs.length); two += o.msgs.filter(m => m.includes('RR73;')).length; }
      if (o.msgs.length && s !== fox) assert.equal(n % 2, 1, 'Hounds in the odd ones');
      if (o.msgs.length && s !== fox && !/ R[+-]/.test(o.msgs[0])) assert.ok(o.freq >= 1000, 'a Hound calls above 1000 Hz');
      o.msgs.forEach((msg, i) => onAir.push({ by: s.me, msg, freq: o.freq + (s === fox ? i * 60 : 0) }));
    }
    for (const s of [fox, ...hounds]) {
      if (onAir.some(x => x.by === s.me)) continue; // does not hear while it sends
      s.end(n, onAir.filter(x => {
        if (s.me === 'G4ABC' && lost === 0 && toMe('G4ABC', x.msg)?.extra === 'RR73') { lost++; return false; }
        if (s.me === 'JA1XYZ' && lost === 1 && /^[+-]/.test(toMe('JA1XYZ', x.msg)?.extra ?? '')) { lost++; return false; }
        return true;
      }).map(x => dec(n, x.msg, -9, x.freq)));
      if (n === 0 && s !== fox) s.tx.callStation(dec(0, 'CQ KH7Z AJ10', -5, 400));
    }
  }
  assert.ok(hounds.every(h => h.logged.length === 1), `all done after ${n} periods: ${hounds.map(h => h.me + h.logged.length)}`);
  assert.deepEqual(fox.logged.map(q => q.call).sort(), hounds.map(h => h.me).sort(), 'the Fox logged each once');
  assert.equal(most, 2, 'never more signals than set');
  assert.ok(two >= 2, 'RR73 and a report in one message');
  for (const h of hounds) {
    const q = fox.logged.find(x => x.call === h.me)!;
    assert.equal(h.logged[0].call, 'KH7Z');
    assert.deepEqual([h.logged[0].rstRcvd, h.logged[0].rstSent], [q.rstSent, q.rstRcvd], h.me);
    assert.ok(!h.sent.some(m => / 73$/.test(m)), 'a Hound sends no 73');
    assert.equal(h.tx.state().enabled, false);
    assert.ok(h.tx.state().txFreq >= 1000, 'back where it called');
  }
});

test('a Hound: R-report on the Fox\'s frequency, then 300 Hz away; stops after 5 minutes; Halt stays off', async () => {
  const h = station('K1ABC', 'FN42', { dial: 14_090_000 });
  h.tx.setRole('hound');
  h.tx.enable(true);
  assert.ok(h.errors[0].includes('Fox'), 'no Fox chosen yet');
  h.tx.callStation(dec(1, 'CQ KH7Z AJ10'));
  assert.equal(h.tx.state().enabled, false, 'that was sent in a Hound period');
  h.tx.callStation(dec(0, 'CQ KH7Z AJ10', -5, 400));
  assert.deepEqual((await h.begin(1)).msgs, ['KH7Z K1ABC FN42']);
  h.end(2, [dec(2, 'W9XYZ RR73; K1ABC <KH7Z> -12', -7, 460)]);
  let o = await h.begin(3);
  assert.deepEqual(o, { msgs: ['KH7Z K1ABC R-07'], freq: 460 });
  h.end(4, [dec(4, 'W9XYZ KH7Z -10', -7, 400)]);
  o = await h.begin(5);
  assert.deepEqual([o.msgs[0], o.freq], ['KH7Z K1ABC R-07', 760]);
  h.tx.halt();
  h.end(6, [dec(6, 'K1ABC KH7Z -12', -7, 400)]);
  assert.equal(h.tx.state().enabled, false, 'halted: the Fox\'s report does not key it again');
  h.end(8, [dec(8, 'K1ABC KH7Z RR73', -7, 400)]);
  await new Promise(r => setImmediate(r));
  assert.deepEqual([h.logged.length, h.logged[0]?.rstRcvd], [1, '-12'], 'but its RR73 still counts');
  // the same Fox again, and nothing comes back
  h.tx.callStation(dec(10, 'CQ KH7Z AJ10', -5, 400));
  let sent = 0;
  for (let n = 11; n < 40; n++) sent += (await h.begin(n)).msgs.length;
  assert.ok(sent >= 9 && sent <= 11, `about 5 minutes of calls: ${sent}`);
  assert.equal(h.tx.state().enabled, false);
});

test('a Fox stays off the usual FT8 frequencies, and Fox and Hound is FT8 without Auto', () => {
  const fox = station('KH7Z', 'AJ10');
  fox.tx.setRole('fox');
  fox.tx.enable(true);
  assert.equal(fox.tx.state().enabled, false);
  assert.ok(fox.errors[0].includes('3 kHz'));
  fox.tx.setAuto({ cq: true });
  assert.equal(fox.tx.state().autoCq, false);
  fox.tx.set({ txFreq: 2000, parity: 1 });
  assert.deepEqual([fox.tx.state().txFreq, fox.tx.state().parity], [900, 0]);
});

test('the Fox skips stations in the log on this band, and gives up after three reports', async () => {
  const fox = station('KH7Z', 'AJ10', { dial: 14_090_000, worked: ['W9XYZ'] });
  fox.tx.setRole('fox');
  fox.tx.enable(true);
  await fox.begin(0);
  fox.end(1, [dec(1, 'KH7Z K1ABC FN42', -11, 1800), dec(1, 'KH7Z W9XYZ EN37', 3, 2000), dec(1, 'KH7Z G4ABC IO91', 3, 700)]);
  assert.deepEqual(fox.tx.state().callers!.map(c => c.call), ['K1ABC'], 'W9XYZ is in the log, G4ABC is below 1000 Hz');
  const sent: string[] = [];
  for (let n = 2; n < 20; n += 2) { sent.push(...(await fox.begin(n)).msgs.filter(m => !m.startsWith('CQ'))); fox.end(n + 1, []); }
  assert.deepEqual(sent, ['K1ABC KH7Z -10', 'K1ABC KH7Z -10', 'K1ABC KH7Z -10']);
  assert.deepEqual(fox.tx.state().working, []);
  assert.deepEqual(fox.logged, []);
});

test('several signals together are as loud as one', () => {
  const tones = Array.from({ length: 79 }, (_, i) => i % 8);
  const w = mixWaves([0, 1, 2, 3, 4].map(i => ft8Wave(tones, 400 + 60 * i, 48000, 1)), 0.3);
  let peak = 0;
  for (const v of w) peak = Math.max(peak, Math.abs(v));
  assert.ok(Math.abs(peak - 0.3) < 1e-6);
});

const jt9 = findJt9();
const ft8code = findFt8code(jt9);

test('WSJT-X reads the Fox: five signals 60 Hz apart, two-in-one messages too', { skip: (!jt9 || !ft8code) && 'WSJT-X not installed' }, async () => {
  const msgs = ['K1ABC RR73; W9XYZ <KH7Z> -08', 'G4ABC RR73; JA1XYZ <KH7Z> +04', 'VK2ABC KH7Z RR73', 'DL1ABC KH7Z -10', 'CQ KH7Z AJ10'];
  const encs = await Promise.all(msgs.map(m => encodeFt8(ft8code!, m)));
  assert.deepEqual(encs.map(e => e.decoded), msgs);
  const w = mixWaves(encs.map((e, i) => ft8Wave(e.tones, 400 + i * 60, 12000, 1)), 0.5);
  const slot = new Int16Array(15 * 12000);
  for (let k = 0; k < w.length; k++) slot[6000 + k] = Math.round(w[k] * 32767);
  for (let k = 0; k < slot.length; k++) slot[k] += ((k * 7919) % 601) - 300;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-fox-'));
  fs.writeFileSync(path.join(dir, '261219_120000.wav'), wavBytes(slot));
  const out = (await runJt9(jt9!, path.join(dir, '261219_120000.wav'), 'FT8', dir)).map(parseJt9Line).filter(Boolean);
  fs.rmSync(dir, { recursive: true, force: true });
  // the Fox's call may come as a hash, and jt9 lists such a message twice: before and after it knows the call
  const read = (s: string) => s.replace(/<[^>]+>/, '<>');
  assert.equal(new Set(out.map(d => read(d!.msg))).size, 5, out.map(d => d!.msg).join(', '));
  for (const [i, m] of msgs.entries()) {
    const d = out.find(x => Math.abs(x!.freq - (400 + i * 60)) <= 2);
    assert.equal(read(d?.msg ?? ''), read(m));
  }
});
