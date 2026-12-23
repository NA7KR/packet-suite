/**
 * File Name aprs.test.ts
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
 * Purpose : APRS: positions, digipeater rules, iGate.
 *
 * APRS: position parsing, WIDEn-N digipeating, iGate lines, and the service on a stack with a
 * stand-in radio port and a stand-in APRS-IS server.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
process.env.URO_QUIET = '1';
import { Frame, PID_NONE, callStr, decode, encode, parseCall } from '../ax25/frame';
import { Ax25Stack } from '../ax25/stack';
import { Port } from '../transports/port';
import { Store } from '../store';
import { defaultConfig, PortConfig } from '../config';
import { Aprs } from '../aprs/aprs';
import { digiPath, fmtLat, fmtLon, locatorToLatLon, objectInfo, parsePosition, rfToIsLine, stationInfo } from '../aprs/packet';

const near = (a: number, b: number, eps = 0.001) => assert.ok(Math.abs(a - b) < eps, `${a} ≉ ${b}`);

/** A UI frame as it would be heard. */
function ui(src: string, dest: string, path: string[], info: string): Frame {
  return {
    src: parseCall(src)!, dest: parseCall(dest)!, cmd: true, type: 'UI', pf: false, ns: 0, nr: 0, pid: PID_NONE, info: Buffer.from(info, 'latin1'),
    digis: path.map(p => ({ ...parseCall(p.replace('*', ''))!, h: p.endsWith('*') })),
  };
}
const pathOf = (f: Frame) => f.digis.map(d => callStr(d) + (d.h ? '*' : '')).join(',');

test('positions: plain, with timestamp, compressed, Mic-E, object, item, third party', () => {
  let p = parsePosition('APRS', '!4903.50N/07201.75W-Test 001234')!;
  near(p.lat, 49.058333); near(p.lon, -72.029167); assert.equal(p.symbol, '/-'); assert.equal(p.comment, 'Test 001234');
  p = parsePosition('APRS', '@092345z4903.50N/07201.75W>moving')!;
  near(p.lat, 49.058333); assert.equal(p.symbol, '/>');
  p = parsePosition('APRS', '!/5L!!<*e7>7P[')!;
  near(p.lat, 49.5, 0.0001); near(p.lon, -72.75, 0.0001); assert.equal(p.symbol, '/>');
  // Mic-E: 33°25.64'N 112°07.74'W, symbol /> (latitude, N/S, +100 and W/E in the destination)
  p = parsePosition('S32UVT', '`(#fn"O>/hello')!;
  near(p.lat, 33.427333); near(p.lon, -112.129); assert.equal(p.symbol, '/>'); assert.equal(p.comment, 'hello');
  p = parsePosition('APRS', ';LEADER   *092345z4903.50N/07201.75W>088/036')!;
  assert.equal(p.name, 'LEADER'); assert.equal(p.alive, true); near(p.lon, -72.029167);
  p = parsePosition('APRS', ')AID #2!4903.50N/07201.75WA')!;
  assert.equal(p.name, 'AID #2'); assert.equal(p.symbol, '/A');
  p = parsePosition('APRS', '}W1AW>APRS,TCPIP,T1BOX*:!4903.50N/07201.75W-')!;
  near(p.lat, 49.058333);
  assert.equal(parsePosition('APRS', ':W1AW     :hello{1'), null);
  assert.equal(parsePosition('APRS', '>status text'), null);
});

test('beacon text: station and object', () => {
  assert.equal(fmtLat(49.058333), '4903.50N');
  assert.equal(fmtLon(-72.029167), '07201.75W');
  assert.equal(fmtLat(-0.99999), '0100.00S');
  assert.equal(stationInfo(49.058333, -72.029167, '/#', 'node'), '!4903.50N/07201.75W#node');
  const o = objectInfo('NET', 49.058333, -72.029167, '/r', '146.520', new Date(Date.UTC(2026, 11, 9, 23, 45)));
  assert.equal(o, ';NET      *092345z4903.50N/07201.75Wr146.520');
  const back = parsePosition('APRS', o)!;
  assert.equal(back.name, 'NET'); near(back.lat, 49.058333);
  const cn85 = locatorToLatLon('CN85')!;
  near(cn85.lat, 45.5, 0.01); near(cn85.lon, -123, 0.01);
});

test('digipeater path rules (New-N, traced)', () => {
  const me = parseCall('T1BOX-3')!, mine = (c: string) => c === 'T1BOX-3' || c === 'TSTND';
  const run = (p: string[], mode: 'off' | 'fillin' | 'wide' = 'wide', hops = 2) => { const r = digiPath(ui('W1AW-9', 'APRS', p, '>x'), me, mine, mode, hops); return r ? pathOf(r) : null; };
  assert.equal(run(['WIDE1-1', 'WIDE2-1']), 'T1BOX-3*,WIDE1*,WIDE2-1');
  assert.equal(run(['WIDE1-1', 'WIDE2-1'], 'fillin'), 'T1BOX-3*,WIDE1*,WIDE2-1');
  assert.equal(run(['W2DIG*', 'WIDE1*', 'WIDE2-1']), 'W2DIG*,WIDE1*,T1BOX-3*,WIDE2*');
  assert.equal(run(['WIDE2-2']), 'T1BOX-3*,WIDE2-1');
  assert.equal(run(['WIDE2-1'], 'fillin'), null, 'fill-in only does WIDE1-1');
  assert.equal(run(['WIDE3-3'], 'wide', 2), null, 'over the hop limit');
  assert.equal(run(['WIDE2-3']), null, 'N > n is bogus');
  assert.equal(run(['TSTND', 'WIDE2-1'], 'fillin'), 'T1BOX-3*,WIDE2-1', 'our alias as the next hop');
  assert.equal(run(['RELAY']), null);
  assert.equal(run(['WIDE1-1'], 'off'), null);
  // a full path (8 addresses) gets no traced call, just the count
  assert.equal(run(['A1*', 'A2*', 'A3*', 'A4*', 'A5*', 'A6*', 'A7*', 'WIDE2-2']), 'A1*,A2*,A3*,A4*,A5*,A6*,A7*,WIDE2-1');
});

test('iGate lines: qAR, nothing for NOGATE / RFONLY / queries / internet third party', () => {
  assert.equal(rfToIsLine(ui('W1AW-9', 'APRS', ['W2DIG*', 'WIDE1*', 'WIDE2-1'], '!4903.50N/07201.75W-\r'), 'T1BOX-10'),
    'W1AW-9>APRS,W2DIG,WIDE1*,WIDE2-1,qAR,T1BOX-10:!4903.50N/07201.75W-');
  assert.equal(rfToIsLine(ui('W1AW-9', 'APRS', ['NOGATE'], '>x'), 'T1BOX'), null);
  assert.equal(rfToIsLine(ui('W1AW-9', 'APRS', ['RFONLY'], '>x'), 'T1BOX'), null);
  assert.equal(rfToIsLine(ui('W1AW-9', 'APRS', [], '?APRS?'), 'T1BOX'), null);
  assert.equal(rfToIsLine(ui('W2IG', 'APRS', ['WIDE1-1'], '}W1AW>APRS,TCPIP,W2IG*::T2BOX    :hi'), 'T1BOX'), null);
  assert.equal(rfToIsLine(ui('W2IG', 'APRS', [], '}W1AW>APRS,WIDE1-1:>status'), 'T1BOX'), 'W1AW>APRS,WIDE1-1,qAR,T1BOX:>status');
});

// ---------------------------------------------------------------- the service

/** A port without a radio: keeps what is sent, and hear() plays a received frame. */
class FakePort extends Port {
  sent: { frame: Frame; broadcast: boolean }[] = [];
  constructor(cfg: PortConfig) { super(cfg); this.up = true; }
  /** Keep the frame for the test to look at. */
  send(frame: Buffer, _next: string, broadcast: boolean) { this.sent.push({ frame: decode(frame)!, broadcast }); this.txFrames++; }
  /** Nothing to open. */
  start() {}
  /** Nothing to close. */
  stop() {}
  /** Not looked at. */
  detail() { return 'fake'; }
  /** As if this frame came in over the air. */
  hear(f: Frame) { this.received(encode(f)); }
}

/** APRS on one fake port, with these settings. */
function rig(t: { after: (fn: () => void) => void }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'uro-aprs-'));
  const cfg = defaultConfig();
  cfg.node.call = 'T1BOX-3'; cfg.node.alias = 'TSTND'; cfg.node.locator = 'CN85';
  cfg.aprs.enabled = true;
  cfg.aprs.ports = [{ name: 'vhf', digi: 'wide', maxHops: 2, igate: true, isToRf: true }];
  const store = new Store(dir);
  const stack = new Ax25Stack(store);
  stack.listen(cfg.node.call); stack.listen(cfg.node.alias);
  const port = new FakePort({ ...cfg.ports[1], enabled: true });
  stack.addPort(port);
  const aprs = new Aprs(() => cfg, stack, dir, c => stack.isMine(c));
  t.after(() => { aprs.stop(); store.close?.(); fs.rmSync(dir, { recursive: true, force: true }); });
  return { cfg, stack, port, aprs };
}

test('digipeats once, skips duplicates and its own packets, lists positions', t => {
  const { port, aprs } = rig(t);
  aprs.start();
  port.hear(ui('W1AW-9', 'APRS', ['WIDE1-1', 'WIDE2-1'], '!4530.00N/12300.00W>mobile'));
  assert.equal(port.sent.length, 1);
  assert.equal(pathOf(port.sent[0].frame), 'T1BOX-3*,WIDE1*,WIDE2-1');
  assert.equal(port.sent[0].broadcast, true);
  // the same packet heard again via another digipeater: not repeated
  port.hear(ui('W1AW-9', 'APRS', ['W2DIG*', 'WIDE1*', 'WIDE2-1'], '!4530.00N/12300.00W>mobile'));
  assert.equal(port.sent.length, 1);
  // our own repeat heard back: not repeated
  port.hear(ui('W1AW-9', 'APRS', ['T1BOX-3*', 'WIDE1*', 'WIDE2-1'], '>status'));
  assert.equal(port.sent.length, 1);
  const pos = aprs.positionsList();
  assert.equal(pos.length, 1);
  assert.equal(pos[0].call, 'W1AW-9');
  assert.equal(pos[0].locator, 'CN85mm');
  assert.ok(pos[0].km !== null && pos[0].km < 10, `${pos[0].km} km from CN85`);
  assert.equal(aprs.status().counts.digipeated, 1);
});

test('iGate: logs in, gates RF to APRS-IS, sends a message for a local station to RF', async t => {
  const lines: string[] = [];
  let client: net.Socket | null = null;
  const srv = net.createServer(s => {
    client = s;
    s.setEncoding('latin1');
    s.write('# aprsc 2.1 test\r\n');
    let buf = '';
    s.on('data', d => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\r\n')) >= 0) {
        const l = buf.slice(0, i); buf = buf.slice(i + 2); lines.push(l);
        if (l.startsWith('user ')) s.write(`# logresp ${l.split(' ')[1]} verified, server T2TEST\r\n`);
      }
    });
  });
  await new Promise<void>(r => srv.listen(0, '127.0.0.1', r));
  t.after(() => { client?.destroy(); srv.close(); });
  const { cfg, port, aprs } = rig(t);
  cfg.aprs.call = 'T1BOX-10';
  cfg.aprs.igate = { ...cfg.aprs.igate, enabled: true, server: '127.0.0.1', port: (srv.address() as net.AddressInfo).port, passcode: '12345', filter: 'r/45.5/-123/50' };
  aprs.start();
  const until = async (fn: () => boolean) => { const end = Date.now() + 3000; while (!fn()) { if (Date.now() > end) throw new Error('timeout'); await new Promise(r => setTimeout(r, 10)); } };
  await until(() => aprs.status().igate.verified);
  assert.match(lines[0], /^user T1BOX-10 pass 12345 vers URONode-NG \S+ filter r\/45.5\/-123\/50$/);

  port.hear(ui('W1AW-9', 'APRS', ['WIDE2-1'], '!4530.00N/12300.00W>mobile'));
  await until(() => lines.length >= 2);
  assert.equal(lines[1], 'W1AW-9>APRS,WIDE2-1,qAR,T1BOX-10:!4530.00N/12300.00W>mobile');

  const before = port.sent.length;
  client!.write('W3XYZ>APRS,TCPIP*,qAC,T2TEST::W1AW-9   :hello from the net{01\r\n');
  // a message for a station not heard on RF stays on the internet
  client!.write('W3XYZ>APRS,TCPIP*,qAC,T2TEST::W9ZZZ    :nobody here{02\r\n');
  await until(() => port.sent.length > before);
  await new Promise(r => setTimeout(r, 100));
  const out = port.sent.slice(before).map(s => s.frame);
  assert.equal(out.length, 1);
  assert.equal(callStr(out[0].src), 'T1BOX-10');
  assert.equal(pathOf(out[0]), 'WIDE1-1');
  assert.equal(out[0].info!.toString('latin1'), '}W3XYZ>APRS,TCPIP,T1BOX-10*::W1AW-9   :hello from the net{01');
  assert.equal(aprs.status().counts.isToRf, 1);
});

test('beacons go out on RF with the path and to APRS-IS when connected', t => {
  const { cfg, port, aprs } = rig(t);
  cfg.aprs.beacons = [{ enabled: true, kind: 'station', name: '', lat: null, lon: null, symbol: '/#', comment: 'test digi', everyMin: 30, ports: ['vhf'], path: 'WIDE2-1', toIs: true }];
  aprs.start();
  aprs.beaconNow();
  assert.equal(port.sent.length, 1);
  const f = port.sent[0].frame;
  assert.equal(callStr(f.dest), 'APZURN');
  assert.equal(pathOf(f), 'WIDE2-1');
  assert.equal(f.info!.toString('latin1'), '!4530.00N/12300.00W#test digi');
});
