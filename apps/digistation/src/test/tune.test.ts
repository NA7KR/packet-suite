/**
 * File Name tune.test.ts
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
 * Purpose : Tests tuning to a spot.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { tunePlan } from '../main/tune';
import { HamlibRig, HrdRig, hrdFrame, hrdUnframe, tuneRig } from '../main/rig';

test('a spot becomes a dial frequency and a radio mode', () => {
  assert.deepEqual(tunePlan(14025.3, 'CW'), { hz: 14_025_300, mode: 'CW', note: '14025.3 kHz CW' });
  assert.equal(tunePlan(7185, 'SSB').mode, 'LSB');
  assert.equal(tunePlan(14250, 'SSB').mode, 'USB');
  assert.equal(tunePlan(5357, 'SSB').mode, 'USB', '60 m is USB');
  assert.deepEqual(tunePlan(14075.2, 'FT8'), { hz: 14_074_000, mode: 'DATA', data: 'wsjt', digi: 'FT8', note: '14074.0 kHz FT8' });
  assert.equal(tunePlan(7048.9, 'FT4').hz, 7_047_500);
  assert.deepEqual([tunePlan(14090, 'FT8').hz, tunePlan(14090, 'FT8').digi], [14_088_500, undefined], 'off the usual window: signal at 1500 Hz');
  assert.deepEqual([tunePlan(14080, 'RTTY').mode, tunePlan(14080, 'RTTY').rtty], ['LSB', true]);
  assert.deepEqual([tunePlan(14070, 'OLIVIA').mode, tunePlan(14070, 'PSK63').mode], ['DATA', 'DATA']);
  assert.deepEqual([tunePlan(14070, 'PSK63').data, tunePlan(14230, 'SSTV').data, tunePlan(14090, 'FT4').data, tunePlan(14250, 'SSB').data], ['keyboard', 'sstv', 'wsjt', undefined], 'whose choice of USB or data counts');
  assert.equal(tunePlan(14070, 'THOR').mode, 'DATA');
  assert.equal(tunePlan(14070, 'DOMINO').mode, 'DATA');
  assert.equal(tunePlan(14070, 'MT63').mode, 'DATA');
  assert.equal(tunePlan(14070, 'THROB').mode, 'DATA');
  assert.equal(tunePlan(14070, 'THRB').mode, 'DATA');
  assert.equal(tunePlan(14070, 'FSQ').mode, 'DATA');
  assert.equal(tunePlan(14070, 'FSQCALL').mode, 'DATA');
  assert.equal(tunePlan(14070, 'IFKP').mode, 'DATA');
  assert.equal(tunePlan(517, 'NAVTEX').mode, 'DATA');
  assert.equal(tunePlan(8680, 'WEFAX').mode, 'DATA');
  assert.equal(tunePlan(8680, 'FAX').mode, 'DATA');
  for (const m of ['HELL', 'SLOWHELL', 'HELLX5', 'HELLX9', 'FSKHELL', 'HFSK', 'HELL80']) assert.equal(tunePlan(14070, m).mode, 'DATA', m);
  assert.equal(tunePlan(14070, 'HELL').mode, 'DATA');
  assert.equal(tunePlan(14070, 'MFSK').mode, 'DATA');
  for (const m of ['PSK500', 'PSK1000', 'QPSK125', 'QPSK250', 'QPSK500']) assert.equal(tunePlan(14070, m).mode, 'DATA', m);
  assert.equal(tunePlan(14070, 'CONTESTIA').mode, 'DATA');
  assert.equal(tunePlan(145500, 'FM').mode, 'FM');
  assert.equal(tunePlan(14200, '').mode, undefined);
  assert.throws(() => tunePlan(0, 'CW'));
  assert.throws(() => tunePlan(NaN, 'CW'));
});

test('setMode: Hamlib falls back to the next name, HRD picks from the radio\'s list', async () => {
  const modes: string[] = [];
  const ham = net.createServer(sock => {
    let buf = '';
    sock.on('data', d => {
      buf += d.toString();
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const c = buf.slice(0, i); buf = buf.slice(i + 1);
        if (c === 'f') sock.write('14074000\n');
        else if (c.startsWith('M ')) { const m = c.split(' ')[1]; modes.push(m); sock.write(m === 'PKTUSB' ? 'RPRT -1\n' : 'RPRT 0\n'); }
        else sock.write('RPRT 0\n');
      }
    });
  }).listen(0, '127.0.0.1');
  await new Promise(r => ham.once('listening', r));
  const h = new HamlibRig({ host: '127.0.0.1', port: (ham.address() as net.AddressInfo).port });
  await h.open();
  await h.setMode('CW');
  await h.setMode('DATA');
  h.close(); ham.close();
  assert.deepEqual(modes, ['CW', 'PKTUSB', 'USB']);

  const seen: string[] = [];
  const hrd = net.createServer(sock => {
    let rx: Buffer = Buffer.alloc(0);
    sock.on('data', d => {
      rx = Buffer.concat([rx, d]);
      for (let m = hrdUnframe(rx); m; m = hrdUnframe(rx)) {
        rx = m.rest;
        const cmd = m.text.replace(/^\[\d+\] /, '');
        seen.push(m.text);
        const reply = cmd === 'get context' ? '7' : cmd === 'get radios' ? '1:FTDX10' : cmd === 'get radio' ? 'FTDX10'
          : cmd === 'get buttons' ? 'TX' : cmd === 'get dropdowns' ? 'Mode,Band'
            : cmd === 'get dropdown-list {Mode}' ? 'LSB,USB,CW-U,CW-L,FM,AM,RTTY-L,DATA-U' : cmd.startsWith('set dropdown Mode ') ? 'OK' : 'ERROR';
        sock.write(hrdFrame(reply));
      }
    });
  }).listen(0, '127.0.0.1');
  await new Promise(r => hrd.once('listening', r));
  const r = new HrdRig('127.0.0.1', (hrd.address() as net.AddressInfo).port);
  await r.open();
  await r.setMode('CW');
  await r.setMode('LSB');
  await r.setMode('DATA');
  r.close(); hrd.close();
  assert.ok(seen.includes('[7] set dropdown Mode CW-U 2'), seen.join(' | '));
  assert.ok(seen.includes('[7] set dropdown Mode LSB 0'));
  assert.ok(seen.includes('[7] set dropdown Mode DATA-U 7'));
});

test('HRD that answers a mode change with nothing: checked against what the drop-down shows', async () => {
  let shown = 'USB';
  const seen: string[] = [];
  const hrd = net.createServer(sock => {
    let rx: Buffer = Buffer.alloc(0);
    sock.on('data', d => {
      rx = Buffer.concat([rx, d]);
      for (let m = hrdUnframe(rx); m; m = hrdUnframe(rx)) {
        rx = m.rest;
        const cmd = m.text.replace(/^\[\d+\] /, '');
        seen.push(cmd);
        let reply = cmd === 'get context' ? '7' : cmd === 'get radios' ? '1:FTDX10' : cmd === 'get radio' ? 'FTDX10'
          : cmd === 'get buttons' ? 'TX' : cmd === 'get dropdowns' ? 'Mode,Band'
            : cmd === 'get dropdown-list {Mode}' ? 'LSB,USB,CW-U,DATA-U' : cmd === 'get dropdown-text {Mode}' ? `Mode: ${shown}` : 'ERROR';
        if (cmd === 'set dropdown Mode DATA-U 3') { shown = 'DATA-U'; reply = ''; }
        if (cmd === 'set dropdown Mode LSB 0') reply = '';
        sock.write(hrdFrame(reply));
      }
    });
  }).listen(0, '127.0.0.1');
  await new Promise(r => hrd.once('listening', r));
  const r = new HrdRig('127.0.0.1', (hrd.address() as net.AddressInfo).port);
  await r.open();
  await r.setMode('DATA'); // no answer, but the radio shows DATA-U: done
  await assert.rejects(r.setMode('LSB'), /no reply.*DATA-U/); // no answer and still DATA-U: an error that says so
  r.close(); hrd.close();
});

test('a mode the radio refuses still leaves it on the new frequency', async () => {
  const rig = { hz: 5_357_000, async setMode() { throw new Error('HRD: no reply'); }, async setFreq(hz: number) { this.hz = hz; } };
  await assert.rejects(tuneRig(rig as never, 28_074_000, 'DATA'), /on the frequency, but its mode was not changed to DATA/);
  assert.equal(rig.hz, 28_074_000);
});
