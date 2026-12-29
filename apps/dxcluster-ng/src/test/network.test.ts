/**
 * File Name network.test.ts
 * NA7KR Packet Suite - DXCluster-NG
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
 * Purpose : Two whole nodes linked over telnet, with a user on each.
 *
 * Two DXCluster-NG nodes linked over telnet, a user on each: spots,
 * announcements and talk must cross the link, and SH/DX, filters and the
 * routing table must reflect it.
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { boot } from '../main';
import { defaultConfig } from '../config';
import { testPorts } from '@na7kr/packet-common/dist/test/ports';

process.env.DXC_QUIET = '1';

const BASE = testPorts();
const dirs: string[] = [];

/** A whole node on its own port and in its own data folder. */
function makeNode(call: string, sysop: string, port: number, partners: any[]) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dxc-'));
  dirs.push(dir);
  const cfg = defaultConfig();
  cfg.node.call = call;
  cfg.node.sysopCall = sysop;
  cfg.node.locator = 'CN85or';
  cfg.telnet = { enabled: true, bind: '127.0.0.1', port, allowNewUsers: true, requirePassword: false };
  cfg.web.enabled = false;
  cfg.links.retrySec = 2;
  cfg.partners = partners;
  fs.writeFileSync(path.join(dir, 'dxcluster.json'), JSON.stringify(cfg));
  return boot(dir);
}

/** A telnet user: send() types a line, waitFor() waits for a text. */
class Client {
  buf = '';
  sock: net.Socket;
  /** Connect to a node. */
  constructor(port: number) {
    this.sock = net.connect(port, '127.0.0.1');
    this.sock.setEncoding('latin1');
    this.sock.on('data', (d: string) => { this.buf += d.replace(/\xff[\xfb-\xfe]./g, ''); });
  }
  /** One line and Enter. */
  send(l: string) { this.sock.write(l + '\r\n'); }
  /** Wait until this text has come. */
  async waitFor(re: RegExp, ms = 8000): Promise<string> {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      const m = re.exec(this.buf);
      if (m) { const out = this.buf; this.buf = this.buf.slice(m.index + m[0].length); return out; }
      await new Promise(r => setTimeout(r, 50));
    }
    throw new Error(`timeout waiting for ${re}; got:\n${this.buf}`);
  }
  /** Hang up. */
  close() { this.sock.destroy(); }
}

const A = makeNode('AA7AA-2', 'AA7AA', BASE, [
  { call: 'BB7BB-2', enabled: true, kind: 'spider', outbound: true, connect: { via: 'telnet', host: '127.0.0.1', port: BASE + 1 } },
]);
const B = makeNode('BB7BB-2', 'BB7BB', BASE + 1, [
  { call: 'AA7AA-2', enabled: true, kind: 'spider', outbound: false, connect: { via: 'telnet' } },
]);

after(() => {
  for (const n of [A, B]) { try { n.node.store.close(); } catch { /* */ } }
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
});

/** Wait until both nodes say the link is up. */
async function waitLinked() {
  const end = Date.now() + 15000;
  while (Date.now() < end) {
    if (A.node.links.get('BB7BB-2')?.ready && B.node.links.get('AA7AA-2')?.ready) return;
    await new Promise(r => setTimeout(r, 100));
  }
  throw new Error('nodes did not link');
}

test('two nodes link and pass spots, announcements and talk', async () => {
  await waitLinked();
  assert.ok(A.node.links.get('BB7BB-2')!.pc9x, 'PC92 routing is used between our own nodes');

  const u1 = new Client(BASE);
  await u1.waitFor(/login: /);
  u1.send('K1ONE');
  await u1.waitFor(/dxspider >/);

  const u2 = new Client(BASE + 1);
  await u2.waitFor(/login: /);
  u2.send('W2TWO');
  await u2.waitFor(/dxspider >/);

  // routing: each node learns the other's user
  await new Promise(r => setTimeout(r, 500));
  assert.equal(B.node.route.get('AA7AA-2')?.version, 5457, 'a DXCluster-NG partner reports our node version, not 5310');
  assert.equal(A.node.findUser('W2TWO')?.node, 'BB7BB-2');
  assert.equal(B.node.findUser('K1ONE')?.node, 'AA7AA-2');

  // spot on A reaches the user on B, formatted like DXSpider
  u1.send('dx 14025 VP8LP up 2');
  const got = await u2.waitFor(/DX de K1ONE:.*VP8LP.*\d{4}Z/);
  assert.match(got, /DX de K1ONE:\s+14025\.0\s+VP8LP\s+up 2/);

  // a CC User client (SET/VE7CC) gets the same spot as a CC11 line
  u2.send('set/ve7cc');
  await u2.waitFor(/VE7CC client mode enabled/);
  u1.send('dx 21074 VP8CC ft8');
  const cc = await u2.waitFor(/CC11\^21074\.0\^VP8CC\^[^\r\n]*/);
  const f = /CC11\^[^\r\n]*/.exec(cc)![0].split('^');
  assert.equal(f.length, 20, 'CC11 has 19 fields after the tag, as DXSpider sends');
  assert.equal(f[5], 'ft8');
  assert.equal(f[6], 'K1ONE');
  assert.equal(f[9], 'AA7AA-2');
  assert.match(f[16], /Falkland|Georgia|Sandwich|Shetland|Orkney/);
  u2.send('unset/ve7cc');
  await u2.waitFor(/VE7CC client mode disabled/);

  // the same spot again is refused as a duplicate
  u1.send('dx 14025 VP8LP again');
  await u1.waitFor(/Duplicate spot/);

  // SH/DX on B lists it
  u2.send('sh/dx 5');
  await u2.waitFor(/14025\.0 VP8LP .*<K1ONE>/);

  // a filter on B hides 20 m
  u2.send('rej/spots on 20m');
  await u2.waitFor(/filter 1 reject: on 20m/);
  u1.send('dx 14030 3B8XX');
  u1.send('dx 7010 3B8YY');
  await u2.waitFor(/DX de K1ONE:\s+7010\.0\s+3B8YY/);
  assert.doesNotMatch(u2.buf, /3B8XX/);

  // announce full crosses, announce (local) does not
  u1.send('announce hello local');
  u1.send('announce full hello world');
  await u2.waitFor(/To ALL de K1ONE: hello world/);
  assert.doesNotMatch(u2.buf, /hello local/);

  // talk across the link
  u2.send('talk K1ONE are you there');
  await u1.waitFor(/K1ONE de W2TWO: are you there/);

  // WWV
  u1.send('wwv SFI=150,A=5,K=2,quiet');
  await u2.waitFor(/WWV de K1ONE <\d\d>:\s+SFI=150, A=5, K=2, quiet/);

  // SH/C on A shows both nodes and their users
  u1.send('sh/c');
  const conf = await u1.waitFor(/BB7BB-2[^\n]*W2TWO/);
  assert.match(conf, /AA7AA-2[^\n]*K1ONE/);

  // user leaving is seen on the other node
  u2.send('bye');
  await new Promise(r => setTimeout(r, 800));
  assert.equal(A.node.findUser('W2TWO'), null);

  u1.close();
  u2.close();
});

test('sysop logs in like any user, and needs SYSOP + password for privileges', async () => {
  const c = new Client(BASE);
  await c.waitFor(/login: /);
  c.send('AA7AA');
  await c.waitFor(/dxspider >/);          // no password prompt: logging programs only send the call
  c.send('set/privilege K1XYZ 5');
  await c.waitFor(/needs privilege 9/);
  c.send('sysop');
  await c.waitFor(/password: /);
  c.send('wrong');
  await c.waitFor(/Sorry\./);
  const pw = fs.readFileSync(path.join(dirs[0], 'INITIAL-SYSOP-PASSWORD.txt'), 'utf8').match(/password: (\S+)/)![1];
  c.send('sysop');
  await c.waitFor(/password: /);
  c.send(pw);
  await c.waitFor(/now privilege 9/);
  c.close();
});

test('help, unknown commands, set/name', async () => {
  const c = new Client(BASE);
  await c.waitFor(/login: /);
  c.send('N7NEW');
  await c.waitFor(/Please enter your name/);
  await c.waitFor(/dxspider >/);
  c.send('set/name Kevin');
  await c.waitFor(/Your name is now Kevin/);
  c.send('help dx');
  await c.waitFor(/post a DX spot/);
  c.send('frobnicate');
  await c.waitFor(/don't understand/);
  c.send('sh/prefix VP8LP');
  await c.waitFor(/Falkland|South Georgia|Shetland|Orkney|Sandwich/);
  c.close();
});
