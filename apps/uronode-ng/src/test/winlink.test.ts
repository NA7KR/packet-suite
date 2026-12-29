/**
 * File Name winlink.test.ts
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
 * Purpose : The Winlink gateway against a stand-in Winlink server.
 *
 * Winlink RMS gateway: the secure login response, the CMS login dialog with a stand-in CMS,
 * byte-for-byte passing, failures, and an AX.25 station connecting to the gateway call of
 * another node over AXUDP.
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
process.env.URO_QUIET = '1';
import { secureResponse } from '../winlink/cms';
import { WinlinkGateway } from '../winlink/gateway';
import { defaultConfig, Config } from '../config';
import { Channel } from '../channel';
import { Ax25Channel } from '../channels';
import { boot } from '../main';
import { testPorts } from '@na7kr/packet-common/dist/test/ports';

/** A station at the gateway: push() is what it sends, all() what it gets. */
class Pipe extends Channel {
  got: Buffer[] = [];
  constructor(call: string) { super(call, 'test', 'local', '\r'); }
  /** Bytes from the station. */
  push(b: Buffer) { this.feed(b); }
  /** Bytes to the station. */
  protected sendRaw(b: Buffer) { this.got.push(Buffer.from(b)); }
  /** Nothing ever waits. */
  queued() { return 0; }
  /** The station is gone. */
  disconnect() { this.ended('closed'); }
  /** Everything the station got. */
  all() { return Buffer.concat(this.got); }
}

/** Wait until something is true; fail with `what` when it takes too long. */
async function until(fn: () => boolean, ms = 5000, what = 'condition') {
  const end = Date.now() + ms;
  while (!fn()) { if (Date.now() > end) throw new Error(`timeout waiting for ${what}`); await new Promise(r => setTimeout(r, 15)); }
}

/** a stand-in CMS: the secure gateway login, then a B2F-looking greeting, then echoes what it gets */
function fakeCms(password: string) {
  const seen: string[] = [];
  let echoed = 0;
  const srv = net.createServer(s => {
    let buf = '';
    let state = 0;
    s.write('\r\nCallsign :\r');
    s.on('data', (d: Buffer) => {
      if (state === 2) { s.write(d); echoed += d.length; return; }
      buf += d.toString('latin1');
      let i;
      while (state < 2 && (i = buf.indexOf('\r')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1);
        seen.push(line);
        if (state === 0) { state = 1; s.write(';SQ: 23753528\r'); }
        else if (state === 1) {
          if (line.split(' ')[1] !== secureResponse('23753528', password)) { s.end('Secure login failed - account password does not match.\r'); return; }
          state = 2;
          s.write('[WL2K-5.0-B2FWIHJM$]\r;PQ: 11111111\rCMS>\r');
        }
      }
    });
  });
  return { srv, seen, echoed: () => echoed };
}

/** Settings with the gateway on and the stand-in as Winlink. */
function cfgFor(port: number, password = 'GwPass1'): Config {
  const c = defaultConfig();
  c.node.call = 'TEST-3'; c.node.locator = 'CN85';
  c.winlink = { ...c.winlink, enabled: true, call: 'TEST-10', password, cmsHost: '127.0.0.1', cmsPort: port, frequency: 145050000, mode: 0 };
  return c;
}

test('secure login response (published test values)', () => {
  assert.equal(secureResponse('23753528', 'FOOBAR'), '72768415');
  assert.equal(secureResponse('23753528', 'FooBar'), '95074758');
  assert.match(secureResponse('00000000', ''), /^\d{8}$/);
});

test('gateway: greeting, CMS login for the user, then every byte both ways', async t => {
  const cms = fakeCms('GwPass1');
  await new Promise<void>(r => cms.srv.listen(0, '127.0.0.1', r));
  t.after(() => cms.srv.close());
  const cfg = cfgFor((cms.srv.address() as net.AddressInfo).port);
  const gw = new WinlinkGateway(() => cfg, 'URONode-NG', '0.1.0');
  assert.equal(gw.answers('test-10', 'vhf'), true);
  assert.equal(gw.answers('TEST-3', 'vhf'), false);
  const user = new Pipe('W1AW-7');
  const done = gw.serve(user, 'vhf');
  await until(() => user.all().toString('latin1').includes('CMS>'), 5000, 'CMS greeting');
  const text = user.all().toString('latin1');
  assert.match(text, /^\rTEST-10 - URONode-NG 0\.1\.0 \(CN85\)\r\r/);
  assert.ok(text.includes('[WL2K-5.0-B2FWIHJM$]\r;PQ: 11111111\r'));
  assert.deepEqual(cms.seen, ['W1AW-7 TEST-10', `;SR: ${secureResponse('23753528', 'GwPass1')} 145050000 0`]);
  assert.equal(gw.status().active.length, 1);
  // binary B2F data: all 256 byte values, unchanged
  const bytes = Buffer.from([...Array(256).keys(), 13, 10, 0xff, 0xff]);
  const before = user.all().length;
  user.push(bytes);
  await until(() => user.all().length >= before + bytes.length, 5000, 'echo');
  assert.deepEqual(user.all().subarray(before), bytes);
  user.disconnect();
  await done;
  assert.equal(gw.status().sessions, 1);
  assert.equal(gw.status().active.length, 0);
});

test('gateway: the CMS refusing the login, or no CMS, ends with a message to the user', async t => {
  const cms = fakeCms('right');
  await new Promise<void>(r => cms.srv.listen(0, '127.0.0.1', r));
  t.after(() => cms.srv.close());
  const cfg = cfgFor((cms.srv.address() as net.AddressInfo).port, 'wrong');
  const gw = new WinlinkGateway(() => cfg, 'URONode-NG', '0.1.0');
  const user = new Pipe('W1AW-7');
  let closed = false; user.on('closed', () => { closed = true; });
  await gw.serve(user, 'vhf');
  await until(() => closed, 5000, 'disconnect');
  // the CMS answers a wrong response itself; the user sees its words and the link ends
  assert.match(user.all().toString('latin1'), /Secure login failed/);

  cfg.winlink.cmsPort = 1; // nothing listens there
  const u2 = new Pipe('W1AW-8');
  await gw.serve(u2, 'vhf');
  assert.match(u2.all().toString('latin1'), /No connection to Winlink: cannot reach the CMS 127\.0\.0\.1:1/);
  assert.equal(gw.status().failures, 1);
});

// ---------------------------------------------------------------- two nodes: a station connects to the gateway call

const dirs: string[] = [];
after(() => { for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }); });

test('an AX.25 station connects to the gateway call on another node and reaches the CMS', async t => {
  const cms = fakeCms('GwPass1');
  await new Promise<void>(r => cms.srv.listen(0, '127.0.0.1', r));
  const mk = (call: string, udp: number, peer: string, peerUdp: number, wl: boolean) => {
    const c = wl ? cfgFor((cms.srv.address() as net.AddressInfo).port) : defaultConfig();
    c.node.call = call; c.node.alias = call.replace(/\W/g, '').slice(-6); c.node.sysopCall = call.replace(/-\d+$/, '');
    c.telnet.enabled = false; c.web.enabled = false;
    c.ports = [{ ...c.ports[0], udpPort: udp, udpBind: '127.0.0.1', frack: 2, peers: [{ call: peer, host: '127.0.0.1', port: peerUdp, broadcast: true, enabled: true }] }];
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'uro-wl-'));
    dirs.push(d);
    fs.writeFileSync(path.join(d, 'uronode.json'), JSON.stringify(c));
    return boot(d, () => {});
  };
  const P1 = testPorts(), P2 = P1 + 1;
  const G = mk('TEST-3', P1, 'TEST-4', P2, true);
  const U = mk('TEST-4', P2, 'TEST-3', P1, false);
  t.after(async () => { await Promise.all([G.stop(), U.stop()]); cms.srv.close(); });
  await until(() => G.node.stack.ports.get('udp')!.up && U.node.stack.ports.get('udp')!.up, 5000, 'ports');
  const link = await U.node.stack.connect('udp', 'W1AW-7', 'TEST-10');
  const ch = new Ax25Channel(link);
  let out = '';
  void (async () => { for (;;) { const b = await ch.readSome(); if (!b) break; out += b.toString('latin1'); } })();
  await until(() => out.includes('CMS>'), 10000, 'CMS prompt over AX.25');
  assert.match(out, /TEST-10 - URONode-NG/);
  assert.ok(cms.seen.includes('W1AW-7 TEST-10'), JSON.stringify(cms.seen));
  ch.disconnect();
});
