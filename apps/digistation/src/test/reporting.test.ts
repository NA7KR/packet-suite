/**
 * File Name reporting.test.ts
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
 * Purpose : Tests WSJT-X's UDP protocol and PSK Reporter.
 *
 * Settings → Reporting and the Logging options: the WSJT-X UDP messages, PSK Reporter packets, log form.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import dgram from 'node:dgram';
import type { Ft8Decode, Ft8Qso } from '../shared/types';
import { adifRecord, logForm } from '../main/adif';
import { WsjtxUdp, readHeader, header, T, MAGIC, Reader } from '../main/wsjtxudp';
import { buildPacket, senderOf, PskReporter } from '../main/pskreporter';

const qso: Ft8Qso = {
  call: 'W9XYZ', grid: 'EN37', rstSent: '-13', rstRcvd: '-08', freqHz: 14_075_500, mode: 'FT8',
  timeOn: Date.UTC(2026, 10, 17, 12, 0, 15), timeOff: Date.UTC(2026, 10, 17, 12, 1, 30), myCall: 'NA7KR', myGrid: 'CN84',
};
const dec = (msg: string, extra: Partial<Ft8Decode> = {}): Ft8Decode =>
  ({ slot: Date.UTC(2026, 11, 5, 18, 30, 15), utc: '183015', snr: -12, dt: 0.3, freq: 1234, msg, mode: 'FT8', doubtful: false, ...extra });

test('Logging options: operator, dB reports in the comment, mode as RTTY', () => {
  const r = adifRecord(logForm(qso, { hrd: false, hrdHost: '', hrdPort: 0, operator: 'k7abc', dbToComments: true, modeAsRtty: true }));
  assert.match(r, /<operator:5>K7ABC /);
  assert.match(r, /<comment:\d+>Sent: -13 Rcvd: -08 /);
  assert.match(r, /<mode:4>RTTY /);
  // nothing set: unchanged; the station call as operator isn't repeated
  assert.equal(adifRecord(logForm(qso, { hrd: false, hrdHost: '', hrdPort: 0, operator: 'NA7KR' })), adifRecord(qso));
  // keyboard modes keep their mode and comment
  const psk = logForm({ ...qso, mode: 'PSK31', rstSent: '599', rstRcvd: '579' }, { hrd: false, hrdHost: '', hrdPort: 0, modeAsRtty: true, dbToComments: true });
  assert.equal(psk.mode, 'PSK31');
  assert.equal(psk.notes, undefined);
  const oli = logForm({ ...qso, mode: 'OLIVIA 16/500', rstSent: '599', rstRcvd: '579' }, { hrd: false, hrdHost: '', hrdPort: 0, modeAsRtty: true, dbToComments: true });
  assert.equal(oli.mode, 'OLIVIA 16/500');
  assert.equal(oli.notes, undefined);
  const dom = logForm({ ...qso, mode: 'DOM16', rstSent: '599', rstRcvd: '579' }, { hrd: false, hrdHost: '', hrdPort: 0, modeAsRtty: true, dbToComments: true });
  assert.equal(dom.mode, 'DOM16');
  assert.equal(dom.notes, undefined);
  const mt = logForm({ ...qso, mode: 'MT63-1KL', rstSent: '599', rstRcvd: '579' }, { hrd: false, hrdHost: '', hrdPort: 0, modeAsRtty: true, dbToComments: true });
  assert.equal(mt.mode, 'MT63-1KL');
  assert.equal(mt.notes, undefined);
  const th = logForm({ ...qso, mode: 'THROBX2', rstSent: '599', rstRcvd: '579' }, { hrd: false, hrdHost: '', hrdPort: 0, modeAsRtty: true, dbToComments: true });
  assert.equal(th.mode, 'THROBX2');
  assert.equal(th.notes, undefined);
  const fq = logForm({ ...qso, mode: 'FSQ', rstSent: '599', rstRcvd: '579' }, { hrd: false, hrdHost: '', hrdPort: 0, modeAsRtty: true, dbToComments: true });
  assert.equal(fq.mode, 'FSQ');
  assert.equal(logForm({ ...qso, mode: 'IFKP', rstSent: '599', rstRcvd: '579' }, { hrd: false, hrdHost: '', hrdPort: 0, modeAsRtty: true, dbToComments: true }).mode, 'IFKP');
  assert.equal(fq.notes, undefined);
  const hl = logForm({ ...qso, mode: 'FSKHELL', rstSent: '599', rstRcvd: '579' }, { hrd: false, hrdHost: '', hrdPort: 0, modeAsRtty: true, dbToComments: true });
  assert.equal(hl.mode, 'FSKHELL');
  assert.equal(hl.notes, undefined);
});

test('PSK Reporter: sender of a decode', () => {
  assert.deepEqual(senderOf('CQ K1ABC FN42', 'FT8'), { call: 'K1ABC', grid: 'FN42' });
  assert.deepEqual(senderOf('CQ DX K1ABC FN42', 'FT8'), { call: 'K1ABC', grid: 'FN42' });
  assert.deepEqual(senderOf('CQ POTA W9XYZ EN37', 'FT8'), { call: 'W9XYZ', grid: 'EN37' });
  assert.deepEqual(senderOf('K1ABC W9XYZ EN37', 'FT8'), { call: 'W9XYZ', grid: 'EN37' });
  assert.deepEqual(senderOf('K1ABC W9XYZ -10', 'FT8'), { call: 'W9XYZ', grid: '' });
  assert.deepEqual(senderOf('K1ABC W9XYZ RR73', 'FT8'), { call: 'W9XYZ', grid: '' });
  assert.deepEqual(senderOf('K1ABC W9XYZ/P R-07', 'FT8'), { call: 'W9XYZ/P', grid: '' });
  assert.equal(senderOf('K1ABC <...> -10', 'FT8'), null);
  assert.equal(senderOf('TNX 73 GL', 'FT8'), null);
  assert.deepEqual(senderOf('K1ABC FN42 37', 'WSPR'), { call: 'K1ABC', grid: 'FN42' });
});

test('PSK Reporter: the IPFIX packet', () => {
  const rx = { call: 'NA7KR', grid: 'CN84', software: 'DigiStation 0.1.11' };
  const spots = [{ call: 'K1ABC', freqHz: 14_075_234, snr: -12, mode: 'FT8', grid: 'FN42', time: Date.UTC(2026, 11, 5, 18, 30, 15) }];
  const p = buildPacket(rx, spots, 7, 0x12345678, true, Date.UTC(2026, 11, 5, 18, 31, 0));
  assert.equal(p.readUInt16BE(0), 10, 'IPFIX version');
  assert.equal(p.readUInt16BE(2), p.length, 'length');
  assert.equal(p.readUInt32BE(8), 7, 'sequence');
  assert.equal(p.readUInt32BE(12), 0x12345678, 'observation domain');
  // walk the sets: options template (3, 44 bytes), template (2, 60 bytes), receiver data, sender data
  const sets: [number, number][] = [];
  for (let o = 16; o < p.length;) { const id = p.readUInt16BE(o), len = p.readUInt16BE(o + 2); sets.push([id, len]); assert.equal(len % 4, 0); o += len; }
  assert.deepEqual(sets.map(s => s[0]), [3, 2, 0x9992, 0x9993]);
  assert.equal(sets[0][1], 44);
  assert.equal(sets[1][1], 60);
  // the same bytes WSJT-X sends for these templates
  assert.equal(p.subarray(16, 26).toString('hex'), '0003002c999200040000');
  assert.equal(p.subarray(60, 68).toString('hex'), '0002003c99930007');
  // sender record: call, 5-byte frequency, SNR, mode, grid, source, time
  const tx = p.subarray(16 + 44 + 60 + sets[2][1] + 4);
  assert.equal(tx.subarray(1, 6).toString(), 'K1ABC');
  assert.equal(tx.readUIntBE(6, 5), 14_075_234);
  assert.equal(tx.readInt8(11), -12);
  assert.equal(tx.subarray(13, 16).toString(), 'FT8');
  assert.equal(tx.subarray(17, 21).toString(), 'FN42');
  assert.equal(tx[21], 1);
  assert.equal(tx.readUInt32BE(22), Math.floor(spots[0].time / 1000));
  // without templates: receiver and sender sets only
  const q = buildPacket(rx, spots, 8, 1, false);
  assert.equal(q.readUInt16BE(16), 0x9992);
});

test('PSK Reporter: decodes collected and sent over UDP, each station once per band', async () => {
  const srv = dgram.createSocket('udp4');
  await new Promise<void>(r => srv.bind(0, '127.0.0.1', () => r()));
  const got: Buffer[] = [];
  srv.on('message', m => got.push(m));
  const psk = new PskReporter(() => ({ call: 'NA7KR', grid: 'CN84', software: 'test' }), '127.0.0.1', (srv.address() as { port: number }).port, 3600_000);
  psk.apply(true, false);
  psk.add([dec('CQ K1ABC FN42'), dec('NA7KR K1ABC -10'), dec('K1ABC W9XYZ EN37'), dec('CQ NA7KR CN84')], 14_074_000);
  assert.equal(await psk.flush(), 2); // K1ABC and W9XYZ; my own CQ isn't a spot
  await new Promise(r => setTimeout(r, 200));
  psk.close();
  srv.close();
  assert.equal(got.length, 1);
  assert.match(got[0].toString('latin1'), /K1ABC/);
  assert.match(got[0].toString('latin1'), /FN42/, 'the grid from the CQ is kept');
  assert.match(got[0].toString('latin1'), /W9XYZ/);
});

test('PSK Reporter: band activity feedback on sends every station; off only CQs and grids; doubtful never', async () => {
  const srv = dgram.createSocket('udp4');
  await new Promise<void>(r => srv.bind(0, '127.0.0.1', () => r()));
  const got: Buffer[] = [];
  srv.on('message', m => got.push(m));
  const port = (srv.address() as { port: number }).port;
  const heard = () => [dec('W1AW N1CALL -08'), dec('CQ K1ABC FN42'), dec('K1ABC W9XYZ EN37'), dec('W9XYZ K2DEF R-12'), { ...dec('CQ K3GHI FN20'), doubtful: true }];
  const run = async (all: boolean) => {
    const psk = new PskReporter(() => ({ call: 'NA7KR', grid: 'CN84', software: 'test' }), '127.0.0.1', port, 3600_000);
    psk.apply(true, false);
    psk.add(heard(), 14_074_000, all);
    const n = await psk.flush();
    psk.close();
    await new Promise(r => setTimeout(r, 150));
    return { n, text: got.splice(0).map(b => b.toString('latin1')).join('') };
  };
  const on = await run(true);
  assert.equal(on.n, 4); // N1CALL, K1ABC, W9XYZ, K2DEF
  for (const c of ['N1CALL', 'K1ABC', 'W9XYZ', 'K2DEF']) assert.match(on.text, new RegExp(c));
  assert.doesNotMatch(on.text, /K3GHI/, 'a doubtful decode is not spotted');
  const off = await run(false);
  assert.equal(off.n, 2); // the CQ and the message with a grid
  assert.match(off.text, /K1ABC/);
  assert.match(off.text, /W9XYZ/);
  assert.doesNotMatch(off.text, /N1CALL|K2DEF|K3GHI/);
  srv.close();
});

test('WSJT-X UDP: an idle status is byte for byte what WSJT-X 3.0.0 sends (recorded on the air, other call and grid)', async () => {
  const client = dgram.createSocket('udp4');
  await new Promise<void>(r => client.bind(0, '127.0.0.1', () => r()));
  const udp = new WsjtxUdp('test');
  udp.apply({ udpServer: true, udpHost: '127.0.0.1', udpPort: (client.address() as { port: number }).port });
  const got = new Promise<Buffer>(r => client.on('message', m => { if (readHeader(m)?.type === T.Status) r(m); }));
  udp.status({ dialHz: 7_074_000, mode: 'FT8', dxCall: '', report: '-15', txMode: 'FT8', txEnabled: false, transmitting: false, decoding: true,
    rxDf: 2027, txDf: 2970, deCall: 'N0CALL', deGrid: 'CN84', dxGrid: '', watchdog: false, submode: '', txMessage: '' });
  const none = 'ffffffff', ft8 = '00000003465438';
  assert.equal((await got).toString('hex'), [
    'adbccbda', '00000002', '00000001', '0000000657534a542d58', '00000000006bf0d0', ft8, none, '000000032d3135', ft8, '00', '00', '01',
    '000007eb', '00000b9a', '000000064e3043414c4c', '00000004434e3834', none, '00', none, '00', '00', none, none, '0000000744656661756c74', none,
  ].join(''));
  udp.stop();
  client.close();
});

test('WSJT-X UDP: heartbeat, status, decode and logged QSO, and requests coming back', async () => {
  const client = dgram.createSocket('udp4');
  await new Promise<void>(r => client.bind(0, '127.0.0.1', () => r()));
  const port = (client.address() as { port: number }).port;
  const msgs: { type: number; r: Reader; from: dgram.RemoteInfo }[] = [];
  client.on('message', (m, from) => { const h = readHeader(m); if (h) msgs.push({ type: h.type, r: h.r, from }); });
  const udp = new WsjtxUdp('DigiStation test');
  const reqs: unknown[] = [];
  udp.on('request', r => reqs.push(r));
  udp.apply({ udpServer: true, udpHost: '127.0.0.1', udpPort: port });
  const wait = async (n: number) => { for (let i = 0; i < 50 && msgs.length < n; i++) await new Promise(r => setTimeout(r, 40)); };
  await wait(1);
  assert.equal(msgs[0].type, T.Heartbeat);
  assert.equal(msgs[0].r.u32(), 3);
  assert.equal(msgs[0].r.utf8(), '2.7.0');   // as WSJT-X: some programs only know that one
  assert.equal(msgs[0].r.utf8(), 'DigiStation test');

  udp.status({ dialHz: 14_074_000, mode: 'FT8', dxCall: 'W9XYZ', report: '-12', txMode: 'FT8', txEnabled: true, transmitting: false, decoding: true,
    rxDf: 1500, txDf: 1500, deCall: 'NA7KR', deGrid: 'CN84', dxGrid: 'EN37', watchdog: false, submode: '', periodS: 15, txMessage: 'W9XYZ NA7KR CN84' });
  udp.decodes([dec('CQ K1ABC FN42')]);
  udp.logged(qso);
  await wait(5);
  const st = msgs.find(m => m.type === T.Status)!.r;
  assert.equal(st.u64(), 14_074_000);
  assert.equal(st.utf8(), 'FT8');
  assert.equal(st.utf8(), 'W9XYZ');
  const d = msgs.find(m => m.type === T.Decode)!.r;
  assert.equal(d.bool(), true);
  assert.equal(d.time(), (18 * 3600 + 30 * 60 + 15) * 1000);
  assert.equal(d.i32(), -12);
  assert.ok(Math.abs(d.f64() - 0.3) < 1e-9);
  assert.equal(d.u32(), 1234);
  assert.equal(d.utf8(), '~');
  assert.equal(d.utf8(), 'CQ K1ABC FN42');
  const l = msgs.find(m => m.type === T.QSOLogged)!.r;
  assert.equal(l.dateTime(), qso.timeOff);
  assert.equal(l.utf8(), 'W9XYZ');
  assert.equal(l.utf8(), 'EN37');
  assert.equal(l.u64(), 14_075_500);
  assert.ok(msgs.some(m => m.type === T.LoggedADIF));
  // same status again: not re-sent
  const before = msgs.length;
  udp.status({ dialHz: 14_074_000, mode: 'FT8', dxCall: 'W9XYZ', report: '-12', txMode: 'FT8', txEnabled: true, transmitting: false, decoding: true,
    rxDf: 1500, txDf: 1500, deCall: 'NA7KR', deGrid: 'CN84', dxGrid: 'EN37', watchdog: false, submode: '', periodS: 15, txMessage: 'W9XYZ NA7KR CN84' });
  await new Promise(r => setTimeout(r, 100));
  assert.equal(msgs.length, before);

  // with every heartbeat, though, or a program started later never learns the band
  udp.heartbeat();
  await wait(before + 2);
  const again = msgs.slice(before).find(m => m.type === T.Status);
  assert.equal(again?.r.u64(), 14_074_000);
  // a mode with one period only: no period, as WSJT-X
  udp.status({ dialHz: 1_840_000, mode: 'FT8', dxCall: '', report: '-15', txMode: 'FT8', txEnabled: false, transmitting: false, decoding: false,
    rxDf: 1500, txDf: 1500, deCall: 'N0CALL', deGrid: 'CN84', dxGrid: '', watchdog: false, submode: '', txMessage: '' });
  await wait(before + 3);
  const q = msgs[before + 2].r;
  assert.equal(q.u64(), 1_840_000);
  for (let i = 0; i < 4; i++) q.utf8();
  for (let i = 0; i < 3; i++) q.bool();
  q.u32(); q.u32(); q.utf8(); q.utf8(); q.utf8(); q.bool(); q.utf8(); q.bool(); q.u8();
  assert.equal(q.u32(), 0xffffffff);
  assert.equal(q.u32(), 0xffffffff);
  assert.equal(q.utf8(), 'Default');

  // a client answers to where the messages came from: Reply, Halt TX, Free text
  const back = msgs[0].from;
  const send = (b: Buffer) => new Promise<void>(r => client.send(b, back.port, '127.0.0.1', () => r()));
  await send(header(T.Reply, 'JTALERT').time(66_615_000).i32(-12).f64(0.3).u32(1234).utf8('~').utf8('CQ K1ABC FN42').bool(false).u8(0).buf());
  await send(header(T.HaltTx, 'JTALERT').bool(true).buf());
  await send(header(T.FreeText, 'JTALERT').utf8('TNX 73').bool(true).buf());
  for (let i = 0; i < 50 && reqs.length < 3; i++) await new Promise(r => setTimeout(r, 40));
  assert.deepEqual(reqs.map(r => (r as { kind: string }).kind), ['reply', 'halt', 'freeText']);
  assert.equal((reqs[0] as { message: string }).message, 'CQ K1ABC FN42');
  assert.equal((reqs[0] as { df: number }).df, 1234);
  assert.equal((reqs[1] as { autoOnly: boolean }).autoOnly, true);
  assert.equal((reqs[2] as { text: string }).text, 'TNX 73');
  udp.stop();
  await new Promise(r => setTimeout(r, 100));
  assert.ok(msgs.some(m => m.type === T.Close), 'Close sent on stop');
  client.close();
  assert.equal(MAGIC, 0xadbccbda);
});
