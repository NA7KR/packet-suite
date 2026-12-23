/**
 * File Name faults.test.ts
 * NA7KR Packet Suite - URONode-NG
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
 * Part of : Tests
 * Purpose : Faults that were found by reading the code: each has a test here that failed before.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import dgram from 'node:dgram';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { AddressInfo } from 'node:net';
import { Aprs } from '../aprs/aprs';
import { Ax25Link } from '../ax25/link';
import { Ax25Stack } from '../ax25/stack';
import { Frame, PID_NONE, parseCall } from '../ax25/frame';
import { defaultConfig, PortConfig } from '../config';
import { NrCircuit, nrTiming } from '../netrom/netrom';
import { Store } from '../store';
import { AxudpPort } from '../transports/axudp';

process.env.URO_QUIET = '1';
/** Wait until this is true, 5 seconds at most. */
async function until(f: () => boolean, what: string) {
  for (let i = 0; i < 250; i++) { if (f()) return; await new Promise(r => setTimeout(r, 20)); }
  throw new Error(`waited in vain for: ${what}`);
}

test('AXUDP: a port whose UDP port was in use comes up when it is free', async () => {
  const other = dgram.createSocket('udp4');
  await new Promise<void>(r => other.bind(0, '127.0.0.1', r));
  const pc: PortConfig = { ...defaultConfig().ports[0], udpBind: '127.0.0.1', udpPort: (other.address() as AddressInfo).port, peers: [] };
  const p = new AxudpPort(pc);
  p.retryMs = 50;
  p.start();
  try {
    await new Promise(r => setTimeout(r, 200));
    assert.equal(p.up, false);
    await new Promise<void>(r => other.close(() => r()));
    await until(() => p.up, 'the port to come up');
  } finally { p.stop(); }
  assert.equal(p.up, false);
  await new Promise(r => setTimeout(r, 120));
  assert.equal(p.up, false, 'stopped is stopped');
});

test('NET/ROM: a circuit goes on when the end of a "choke" was lost', async () => {
  const old = nrTiming.chokeMs;
  nrTiming.chokeMs = 150;
  const sent: Buffer[] = [];
  const nr: any = { cfg: defaultConfig(), myCall: 'N0CALL-1', sendL3: (_to: string, l4: Buffer) => { sent.push(l4); }, circuitClosed() {} };
  const c = new NrCircuit(nr, 1, 1, 'W1AW-1', 'KC1USR', 'N0CALL-1', false);
  const infos = () => sent.filter(b => (b[4] & 0x0f) === 5).length;
  try {
    c.acceptFrom(2, 2, 4);
    c.handle(6, 0x80, 0, 0, Buffer.alloc(0));   // INFOACK with choke, while nothing is on its way
    c.send(Buffer.from('hello'));
    await new Promise(r => setTimeout(r, 50));
    assert.equal(infos(), 0, 'choked: nothing goes out');
    await until(() => infos() === 1, 'the data after the pause');
    // a choke that is ended in time starts nothing
    c.handle(6, 0x80, 0, 1, Buffer.alloc(0));
    c.handle(6, 0, 0, 1, Buffer.alloc(0));
    c.send(Buffer.from('again'));
    assert.equal(infos(), 2);
  } finally { c.close('done'); nrTiming.chokeMs = old; }
});

test('AX.25: after a reset by the other end a lost frame is asked for again', () => {
  const out: string[] = [];
  const port: any = { name: 'p', cfg: { ...defaultConfig().ports[0], kind: 'kiss-tcp' } };
  const us = parseCall('N0CALL')!, them = parseCall('KC1USR')!;
  const l = new Ax25Link({ sendFrame: (_p: unknown, f: Frame) => { out.push(f.type); }, linkClosed() {} } as any, port, us, them, [], false);
  /** A frame from the other end. */
  const rx = (type: Frame['type'], ns = 0) => l.handle({ dest: us, src: them, digis: [], cmd: true, type, pf: false, ns, nr: 0, pid: PID_NONE, info: Buffer.from('x') });
  l.accept();
  rx('I', 1);
  assert.deepEqual(out, ['UA', 'REJ']);
  rx('SABM');
  rx('I', 1);
  assert.deepEqual(out, ['UA', 'REJ', 'UA', 'REJ']);
  l.abort();
});

test('APRS-IS: a server that keeps hanging up does not make the timers pile up', async () => {
  let calls = 0;
  const srv = net.createServer(s => { calls++; s.on('error', () => {}); s.destroy(); });
  await new Promise<void>(r => srv.listen(0, '127.0.0.1', r));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'uro-is-'));
  const cfg = defaultConfig();
  cfg.aprs.enabled = true;
  Object.assign(cfg.aprs.igate, { enabled: true, server: '127.0.0.1', port: (srv.address() as AddressInfo).port });
  const store = new Store(dir), a: any = new Aprs(() => cfg, new Ax25Stack(store), dir, () => false);
  try {
    a.start();
    const before = a.timers.length;
    for (let n = 1; n <= 4; n++) { a.reconnectMs = 10; await until(() => calls >= n, `call ${n}`); }
    assert.ok(a.timers.length <= before, `${a.timers.length} timers, ${before} at the start`);
  } finally { a.stop(); srv.close(); store.close?.(); fs.rmSync(dir, { recursive: true, force: true }); }
  const n = calls;
  await new Promise(r => setTimeout(r, 100));
  assert.equal(calls, n, 'no call after the stop');
});
