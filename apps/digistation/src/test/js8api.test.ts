/**
 * File Name js8api.test.ts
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
 * Purpose : Tests the connection to JS8Call.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { Js8Transport, js8Command, js8Line } from '../main/js8api';

test('JS8Call messages to lines: directed with SNR and offset, activity only when asked, frequency, speed', () => {
  assert.deepEqual(js8Line({ type: 'RX.DIRECTED', value: 'N1CALL: N0CALL HELLO ♢', params: { SNR: -12, OFFSET: 1450 } }, false),
    { text: 'N1CALL: N0CALL HELLO ♢   (-12 dB, 1450 Hz)', kind: 'data' });
  assert.equal(js8Line({ type: 'RX.ACTIVITY', value: 'CQ CQ', params: { SNR: 3, OFFSET: 900 } }, false), null);
  assert.equal(js8Line({ type: 'RX.ACTIVITY', value: 'CQ CQ', params: { SNR: 3, OFFSET: 900 } }, true)?.text, '· CQ CQ   (+3 dB, 900 Hz)');
  assert.equal(js8Line({ type: 'RIG.FREQ', params: { DIAL: 7078000, OFFSET: 1500 } }, false)?.text, 'Dial 7.078 MHz, offset 1500 Hz');
  assert.equal(js8Line({ type: 'MODE.SPEED', params: { SPEED: 4 } }, false)?.text, 'Speed: Slow');
  assert.equal(js8Line({ type: 'RX.SPOT', params: {} }, false), null);
});

test('typed lines to JS8Call: a message (upper case), frequency in MHz/kHz/Hz, speed, grid, help', () => {
  const st = { activity: false };
  assert.deepEqual(js8Command('n1call: hello', st).send, [{ type: 'TX.SEND_MESSAGE', value: 'N1CALL: HELLO' }]);
  for (const f of ['7.078', '7078', '7078000']) assert.deepEqual(js8Command(`/freq ${f}`, st).send?.[0], { type: 'RIG.SET_FREQ', params: { DIAL: 7078000 } });
  assert.deepEqual(js8Command('/freq 14.078 1200', st).send?.[0], { type: 'RIG.SET_FREQ', params: { DIAL: 14078000, OFFSET: 1200 } });
  assert.deepEqual(js8Command('/speed turbo', st).send, [{ type: 'MODE.SET_SPEED', params: { SPEED: 2 } }]);
  assert.match(js8Command('/speed warp', st).say!, /normal, fast/);
  assert.deepEqual(js8Command('/grid cn87', st).send, [{ type: 'STATION.SET_GRID', value: 'CN87' }]);
  js8Command('/activity on', st);
  assert.equal(st.activity, true);
  assert.match(js8Command('/help', st).say!, /\/freq/);
});

test('the connection: asks JS8Call who and where it is, shows what comes, sends what is typed (a stand-in JS8Call)', async () => {
  const got: Record<string, unknown>[] = [];
  const server = net.createServer(c => {
    let b = '';
    c.on('data', d => {
      b += d;
      let i: number;
      while ((i = b.indexOf('\n')) >= 0) {
        const m = JSON.parse(b.slice(0, i)); b = b.slice(i + 1);
        got.push(m);
        if (m.type === 'STATION.GET_CALLSIGN') c.write(JSON.stringify({ type: 'STATION.CALLSIGN', value: 'N0CALL', params: { _ID: m.params._ID } }) + '\n');
        if (m.type === 'RIG.GET_FREQ') c.write(JSON.stringify({ type: 'RIG.FREQ', value: '', params: { DIAL: 7078000, OFFSET: 1500 } }) + '\n');
        if (m.type === 'TX.SEND_MESSAGE') {
          c.write(JSON.stringify({ type: 'RIG.PTT', value: 'on', params: {} }) + '\n');
          // a reply, split across two writes
          const line = JSON.stringify({ type: 'RX.DIRECTED', value: 'N1CALL: N0CALL HI THERE', params: { SNR: -5, OFFSET: 1400 } }) + '\n';
          c.write(line.slice(0, 20)); setTimeout(() => c.write(line.slice(20)), 20);
        }
      }
    });
  });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as net.AddressInfo).port;
  const t = new Js8Transport('127.0.0.1', port);
  const sys: string[] = [], data: string[] = [];
  t.on('system', (m: string) => sys.push(m));
  t.on('data', (d: Buffer) => data.push(d.toString()));
  const opened = new Promise(r => t.once('open', r));
  t.open();
  await opened;
  await new Promise(r => setTimeout(r, 100));
  assert.ok(sys.includes("JS8Call's callsign: N0CALL"), sys.join(' | '));
  assert.ok(sys.includes('Dial 7.078 MHz, offset 1500 Hz'));
  t.write(Buffer.from('n1call: hello\r'));
  await new Promise(r => setTimeout(r, 150));
  const tx = got.find(m => m.type === 'TX.SEND_MESSAGE') as { value: string; params: { _ID: number } };
  assert.equal(tx.value, 'N1CALL: HELLO');
  assert.ok(tx.params._ID > 0);
  assert.ok(sys.includes('Transmitting…'));
  assert.deepEqual(data, ['N1CALL: N0CALL HI THERE   (-5 dB, 1400 Hz)\r']);
  const closed = new Promise(r => t.once('close', r));
  t.close();
  await closed;
  server.close();
});

test('nothing listening: says to start JS8Call with its API on', async () => {
  const s = net.createServer();
  await new Promise<void>(r => s.listen(0, '127.0.0.1', r));
  const port = (s.address() as net.AddressInfo).port;
  await new Promise<void>(r => s.close(() => r()));
  const t = new Js8Transport('127.0.0.1', port), sys: string[] = [];
  t.on('system', (m: string) => sys.push(m));
  const closed = new Promise(r => t.once('close', r));
  t.open();
  await closed;
  assert.match(sys.join(' '), /is JS8Call running, with its TCP API on/);
});
