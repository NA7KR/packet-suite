/**
 * File Name aprs.test.ts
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
 * Purpose : Tests APRS.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseAprs, positionInfo, messageInfo, aprsLatLon, describe, AprsStation, distanceKm } from '../main/aprs';
import { decodeFrame, encodeFrame } from '../main/ax25';

const near = (a: number | undefined, b: number, tol = 1e-3) => assert.ok(a !== undefined && Math.abs(a - b) < tol, `${a} ≠ ${b}`);

test('positions: plain, with a time, compressed (course and speed), course/speed and altitude in the comment', () => {
  let p = parseAprs('APRS', '!4903.50N/07201.75W-Test 001234')!;
  assert.equal(p.kind, 'position'); near(p.lat, 49.058333); near(p.lon, -72.029167); assert.equal(p.symbol, '/-'); assert.equal(p.comment, 'Test 001234');
  p = parseAprs('APRS', '@092345z4903.50N/07201.75W>088/036/A=001234 moving')!;
  assert.equal(p.messaging, true); assert.equal(p.course, 88); assert.equal(p.speed, 36); assert.equal(p.alt, 1234); assert.equal(p.comment, 'moving');
  p = parseAprs('APRS', '=/5L!!<*e7>7P[')!;               // the APRS spec's compressed example
  near(p.lat, 49.5); near(p.lon, -72.75); assert.equal(p.symbol, '/>'); assert.equal(p.course, 88); assert.equal(p.speed, 36);
  p = parseAprs('APRS', '!49  .  N/072  .  W-')!;           // ambiguity: blanks read as zeros
  near(p.lat, 49); near(p.lon, -72);
});

test('Mic-E: position, speed, course, symbol and status from the destination and info', () => {
  // 33°25.64'N 112°07.74'W, 20 knots, course 251, a jeep, Off duty
  const p = parseAprs('SSRUVT', '`(#f\x1e\x1eOj/Hello')!;
  assert.equal(p.kind, 'mic-e');
  near(p.lat, 33 + 25.64 / 60); near(p.lon, -(112 + 7.74 / 60));
  assert.equal(p.speed, 20); assert.equal(p.course, 251); assert.equal(p.symbol, '/j'); assert.equal(p.status, 'Off duty');
  assert.equal(p.comment, 'Hello');
  assert.equal(parseAprs('3325P4', '`(#f\x1e\x1eOj/')?.status, 'Emergency');
});

test('messages, acks, rejects, status, objects, items; other text is not APRS', () => {
  assert.deepEqual(parseAprs('APRS', ':N0CALL-9 :hello there{42'), { kind: 'message', to: 'N0CALL-9', text: 'hello there', id: '42' });
  assert.deepEqual(parseAprs('APRS', ':N0CALL   :ack42'), { kind: 'ack', to: 'N0CALL', id: '42' });
  assert.equal(parseAprs('APRS', ':N0CALL   :rej7')?.kind, 'rej');
  assert.equal(parseAprs('APRS', '>On the air')?.comment, 'On the air');
  const o = parseAprs('APRS', ';LEADER   *092345z4903.50N/07201.75W>088/036')!;
  assert.equal(o.kind, 'object'); assert.equal(o.name, 'LEADER'); assert.equal(o.killed, false); near(o.lat, 49.058333);
  assert.equal(parseAprs('APRS', ')AID #2!4903.50N/07201.75WA')?.name, 'AID #2');
  assert.equal(parseAprs('APRS', 'just a BBS line'), null);
});

test('sending: the position written to the hundredth of a minute; messages padded and numbered', () => {
  assert.deepEqual(aprsLatLon(49.058333, -72.029167), ['4903.50N', '07201.75W']);
  assert.deepEqual(aprsLatLon(-33.999999, 151.2), ['3400.00S', '15112.00E']);
  assert.equal(positionInfo(49.058333, -72.029167, '/-', 'home'), '=4903.50N/07201.75W-home');
  assert.equal(messageInfo('n1call', 'hi {there}|', '5'), ':N1CALL   :hi there}{5');
  const back = parseAprs('APRS', positionInfo(47.6062, -122.3321, '/>', ''))!;
  near(back.lat, 47.6062, 1e-3); near(back.lon, -122.3321, 1e-3);
});

test('a line for the screen: distance and bearing from us, the symbol, speed', () => {
  const p = parseAprs('APRS', '!4800.00N/12200.00W>090/010')!;
  const line = describe('N1CALL-9', p, { lat: 47.5, lon: -122 });
  assert.match(line, /^N1CALL-9: 48\.0000N 122\.0000W, 56 km N, car, 19 km\/h 90°$/);
  near(distanceKm({ lat: 47.5, lon: -122 }, { lat: 48, lon: -122 }), 55.6, 0.1);
});

const ui = (src: string, info: string, dest = 'APRS') => decodeFrame(encodeFrame({
  dest: { call: dest, ssid: 0 }, src: { call: src.split('-')[0], ssid: +(src.split('-')[1] ?? 0) }, digis: [], command: true, control: 3, pid: 0xf0, info: Buffer.from(info, 'latin1'),
}))!;

test('the station: a message to us is acked (each time) and shown once; others are shown; /stations lists who was heard', () => {
  const sent: string[] = [], lines: [string, string?][] = [];
  let now = 1_000_000;
  const st = new AprsStation('N0CALL', { lat: 47.5, lon: -122 }, f => sent.push(decodeFrame(f)!.info.toString('latin1')), (l, k) => lines.push([l, k]), () => now);
  st.heard(ui('N1CALL', ':N0CALL   :are you there?{12'));
  st.heard(ui('N1CALL', ':N0CALL   :are you there?{12'));
  assert.deepEqual(sent, [':N1CALL   :ack12', ':N1CALL   :ack12']);
  assert.equal(lines.filter(([l]) => /are you there/.test(l)).length, 1);
  assert.equal(lines[0][1], 'mine');
  st.heard(ui('K1ABC-7', '!4800.00N/12200.00W>'));
  st.heard(ui('K1ABC-7', 'not aprs'));
  st.heard(ui('N1CALL', ':K1ABC    :not for us{3'));
  assert.equal(sent.length, 2, 'no ack for someone else\'s message');
  now += 5 * 60_000;
  lines.length = 0;
  st.command('/stations');
  assert.match(lines[0][0], /^5 min  K1ABC-7: 48\.0000N/);
});

test('the station: our message goes out with a number, again until the ack, then stops', async () => {
  const sent: string[] = [], lines: string[] = [];
  const st = new AprsStation('N0CALL', { path: 'WIDE1-1' }, f => {
    const d = decodeFrame(f)!;
    assert.equal(d.dest.call, 'APZDGS'); assert.equal(d.digis[0].call, 'WIDE1'); assert.equal(d.digis[0].ssid, 1);
    sent.push(d.info.toString('latin1'));
  }, l => lines.push(l));
  const t = test.mock.timers;
  t.enable({ apis: ['setTimeout', 'setInterval'] });
  try {
    st.command(':n1call meet at the club');
    assert.deepEqual(sent, [':N1CALL   :meet at the club{1']);
    t.tick(30_000);
    assert.equal(sent.length, 2);
    st.heard(ui('N1CALL', ':N0CALL   :ack1'));
    assert.match(lines.at(-1)!, /N1CALL got your message #1/);
    t.tick(10 * 60_000);
    assert.equal(sent.length, 2, 'no more after the ack');
    st.command(':K1ABC no one home');
    for (const s of [30, 60, 120, 240, 240]) t.tick(s * 1000);
    assert.equal(sent.length, 2 + 5);
    assert.match(lines.at(-1)!, /No ack from K1ABC for #2/);
  } finally { t.reset(); st.stop(); }
});

test('the beacon: only with a position set, every 10 minutes or more', () => {
  const sent: string[] = [], lines: string[] = [];
  const t = test.mock.timers;
  t.enable({ apis: ['setTimeout', 'setInterval'] });
  try {
    const off = new AprsStation('N0CALL', { beaconMin: 10 }, f => sent.push(decodeFrame(f)!.info.toString('latin1')), l => lines.push(l));
    off.start(); t.tick(60 * 60_000); off.stop();
    assert.equal(sent.length, 0);
    const on = new AprsStation('N0CALL', { lat: 47.5, lon: -122, beaconMin: 5, symbol: '/-', comment: 'DigiStation' }, f => sent.push(decodeFrame(f)!.info.toString('latin1')), l => lines.push(l));
    on.start();
    t.tick(5000);
    assert.deepEqual(sent, ['=4730.00N/12200.00W-DigiStation']);
    t.tick(10 * 60_000);
    assert.equal(sent.length, 2);
    on.stop();
    t.tick(60 * 60_000);
    assert.equal(sent.length, 2);
  } finally { t.reset(); }
});

test('APRS over a KISS link (DigiStation\'s sound card): positions shown, a message to us acked on the air', async () => {
  const { setSoundModemProvider, KissTransport } = await import('../main/kiss');
  const { SoundModem } = await import('../main/soundmodem');
  const { EventEmitter } = await import('node:events');
  const air: Float32Array[] = [];
  let modem: InstanceType<typeof SoundModem> | null = null;
  setSoundModemProvider(spec => {
    const m = new SoundModem({ speed: spec.speed ?? '1200', slotMs: 1, persist: 255 }, async w => { air.push(w); }, () => 0);
    modem = m;
    const link = Object.assign(new EventEmitter(), { describe: 'test', send: (f: Buffer) => m.send(f), close: () => m.close() });
    m.on('frame', (f: Buffer) => link.emit('frame', f));
    return link as never;
  });
  const t = new KissTransport({ link: 'soundcard', speed: '1200', kissPort: 0, mycall: 'N0CALL', monitor: true, aprs: { lat: 47.5, lon: -122 } });
  const lines: string[] = [];
  t.on('data', (d: Buffer) => lines.push(d.toString('latin1')));
  t.on('system', () => undefined);
  const open = new Promise(r => { t.once('open', r); });
  t.open();
  await open;
  const other = new SoundModem({ speed: '1200' }, async () => {});
  const frame = (info: string) => new Uint8Array(encodeFrame({ dest: { call: 'APRS', ssid: 0 }, src: { call: 'N1CALL', ssid: 0 }, digis: [], command: true, control: 3, pid: 0xf0, info: Buffer.from(info) }));
  modem!.push(other.wave([frame('!4800.00N/12200.00W-home'), frame(':N0CALL   :hi{7')]));
  modem!.push(new Float32Array(6000));   // the channel goes quiet: the ack may go
  assert.match(lines.join(''), /N1CALL: 48\.0000N 122\.0000W, 56 km N, home/);
  assert.match(lines.join(''), /» N1CALL to N0CALL: hi/);
  await new Promise(r => setTimeout(r, 50));
  const rx = new SoundModem({ speed: '1200' }, async () => {}), got: Buffer[] = [];
  rx.on('frame', (g: Buffer) => got.push(g));
  for (const w of air) rx.push(w);
  assert.equal(decodeFrame(got[0])?.info.toString(), ':N1CALL   :ack7');
  t.close();
});
