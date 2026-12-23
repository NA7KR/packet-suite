/**
 * File Name hamlibbridge.test.ts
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
 * Purpose : Tests the bridge between Ham Radio Deluxe and Hamlib.
 *
 * The HRD bridge against stand-ins for rigctld and for HRD.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { HamlibBridge } from '../main/hamlibbridge';

const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
async function until(what: string, f: () => boolean, ms = 3000) {
  for (const end = Date.now() + ms; !f();) { if (Date.now() > end) assert.fail(`timed out: ${what}`); await sleep(5); }
}

/** A stand-in rigctld: records every line and answers `w` reads from a table, sets with "RPRT 0". */
function fakeRigctld(replies: Record<string, string>) {
  const asked: string[] = [];
  let rx = '';
  const srv = net.createServer(c => {
    c.on('data', d => {
      rx += d.toString('latin1');
      for (let i = rx.indexOf('\n'); i >= 0; i = rx.indexOf('\n')) {
        const line = rx.slice(0, i); rx = rx.slice(i + 1);
        asked.push(line);
        if (line.startsWith('w ')) c.write(replies[line] ?? 'RPRT 0\n', 'latin1');
        else c.write('RPRT 0\n', 'latin1');       // F/M/T/I sets
      }
    });
    c.on('error', () => undefined);
  });
  return { srv, asked };
}

/** A stand-in HRD: sends Yaesu commands and collects `;`-terminated replies. */
function fakeHrd(sock: net.Socket) {
  const replies: string[] = [];
  const waiters: ((r: string) => void)[] = [];
  let rx = '';
  sock.on('data', d => {
    rx += d.toString('latin1');
    for (let i = rx.indexOf(';'); i >= 0; i = rx.indexOf(';')) {
      const r = rx.slice(0, i + 1); rx = rx.slice(i + 1);
      const w = waiters.shift();
      if (w) w(r); else replies.push(r);
    }
  });
  return {
    send: (cmd: string) => sock.write(cmd, 'latin1'),
    /** send a read and wait for its reply */
    ask: (cmd: string) => new Promise<string>(res => { const r = replies.shift(); if (r !== undefined) return res(r); waiters.push(res); sock.write(cmd, 'latin1'); }),
  };
}

test('HRD bridge: reads pass through rigctld `w`, writes become F/M/T', async () => {
  const { srv, asked } = fakeRigctld({
    'w FA;': 'FA014074000;\0RPRT 0\n',                  // normal: reply, NUL, RPRT line
    'w IF;': 'IF001014074000+0000+0000000030002;\0RPRT 0\n',
    'w ID;': 'ID0761;\0',                               // no trailing RPRT line → the settle path
    'w AI;': 'AI0\0RPRT 0\n',                           // reply with the ';' stripped → the bridge re-adds it
  });
  await new Promise<void>(r => srv.listen(0, '127.0.0.1', r));
  const rigPort = (srv.address() as net.AddressInfo).port;

  const bridge = new HamlibBridge({ host: '127.0.0.1', port: rigPort, listenPort: 0 });
  await bridge.start();
  const hrdPort = bridge.status().port;

  const sock = net.createConnection(hrdPort, '127.0.0.1');
  await new Promise<void>(r => sock.once('connect', r));
  const hrd = fakeHrd(sock);

  try {
    // reads pass through and come back faithfully
    assert.equal(await hrd.ask('FA;'), 'FA014074000;');
    assert.equal(await hrd.ask('ID;'), 'ID0761;');                 // no-RPRT framing
    assert.equal(await hrd.ask('AI;'), 'AI0;');                    // ';' re-added
    assert.equal(await hrd.ask('IF;'), 'IF001014074000+0000+0000000030002;');

    // writes are translated to rigctld's high-level commands (no reply to HRD)
    hrd.send('FA014074000;');
    hrd.send('FB007040000;');
    hrd.send('MD0C;');       // Yaesu DATA → Hamlib PKTUSB
    hrd.send('MD02;');       // Yaesu USB  → Hamlib USB
    hrd.send('TX1;');
    hrd.send('TX0;');
    await until('writes reached rigctld', () => asked.includes('T 0'));

    assert.ok(asked.includes('F 14074000'), `F set: ${asked.join('|')}`);
    assert.ok(asked.includes('I 7040000'), `FB→I set: ${asked.join('|')}`);
    assert.ok(asked.includes('M PKTUSB 0'), `DATA mode: ${asked.join('|')}`);
    assert.ok(asked.includes('M USB 0'), `USB mode: ${asked.join('|')}`);
    assert.ok(asked.includes('T 1') && asked.includes('T 0'), `PTT: ${asked.join('|')}`);
    // a set is never sent through `w`
    assert.ok(!asked.some(q => q.startsWith('w FA014074000')), `no set via w: ${asked.join('|')}`);
  } finally {
    sock.destroy();
    bridge.stop();
    await new Promise<void>(r => srv.close(() => r()));
  }
});
