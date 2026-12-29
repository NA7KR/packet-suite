/**
 * File Name vara.test.ts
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
 * Purpose : The VARA port against a stand-in VARA.
 *
 * VARA port against a stand-in VARA program (command port + data port, as in
 * VARA's TNC commands document): a station calling the node gets the node
 * prompt, a user's "C vara <call>" makes VARA call out, and either end hangs up.
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { boot } from '../main';
import { defaultConfig } from '../config';
import { Store } from '../store';
import { testPorts } from '@na7kr/packet-common/dist/test/ports';

process.env.URO_QUIET = '1';

/** A fake VARA: records commands, lets the test play the far station. */
function fakeVara(cmdPort: number) {
  const f = { cmds: [] as string[], cmd: null as net.Socket | null, data: null as net.Socket | null, rx: '', onCmd: (_l: string) => {} };
  const c = net.createServer(s => {
    f.cmd = s;
    let buf = '';
    s.on('data', d => {
      buf += d.toString('latin1');
      let i: number;
      while ((i = buf.indexOf('\r')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1);
        f.cmds.push(line);
        if (line === 'VERSION') s.write('VERSION VARA FM v4.4.3\r'); else s.write('OK\r');
        f.onCmd(line);
      }
    });
  }).listen(cmdPort, '127.0.0.1');
  const d = net.createServer(s => { f.data = s; s.on('data', x => { f.rx += x.toString('latin1'); }); }).listen(cmdPort + 1, '127.0.0.1');
  const say = (l: string) => f.cmd!.write(l + '\r');
  /** Wait until something is true; fail with `what` when it takes too long. */
  const until = async (cond: () => boolean, what: string, ms = 8000) => {
    const end = Date.now() + ms;
    while (!cond()) { if (Date.now() > end) throw new Error(`timeout waiting for ${what}; data so far: ${JSON.stringify(f.rx)}; cmds ${f.cmds.join(' | ')}`); await new Promise(r => setTimeout(r, 50)); }
  };
  return { f, say, until, close: () => { c.close(); d.close(); f.cmd?.destroy(); f.data?.destroy(); } };
}

const VPORT = testPorts();
const TPORT = VPORT + 2;
const V = fakeVara(VPORT);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'uro-vara-'));
const c = defaultConfig();
c.node.call = 'N0CALL-3'; c.node.alias = 'TSTND'; c.node.sysopCall = 'N0CALL';
c.telnet.bind = '127.0.0.1'; c.telnet.port = TPORT; c.web.enabled = false;
c.applications = [];
c.ports = [{ name: 'vara', enabled: true, kind: 'vara', description: '2 m VARA FM', host: '127.0.0.1', tcpPort: VPORT, varaMode: 'fm',
  paclen: 236, maxframe: 4, frack: 7, retries: 10, quality: 0, nodesBroadcast: false, users: true, digipeat: false, beacon: '', beaconMin: 0 }];
fs.writeFileSync(path.join(dir, 'uronode.json'), JSON.stringify(c));
const N = boot(dir, () => {});
N.node.store.updateUser('USER', { password: Store.hashPassword('user-pass') });
after(async () => { await N.stop(); V.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test('the port sets VARA up: our call, listening', async () => {
  await V.until(() => V.f.cmds.includes('LISTEN ON'), 'LISTEN ON');
  assert.ok(V.f.cmds.includes('MYCALL N0CALL-3'));
  await V.until(() => N.node.vara.get('vara')!.version === 'VARA FM v4.4.3', 'version');
  assert.equal(N.node.vara.get('vara')!.up, true);
});

test('a station calls the node over VARA and gets the prompt; disconnect from the far end', async () => {
  V.f.rx = '';
  V.say('PENDING');
  V.say('CONNECTED K7EK-7 N0CALL-3 NARROW');
  await V.until(() => /TSTND:N0CALL-3\} $/.test(V.f.rx) || /\} $/.test(V.f.rx), 'node prompt');
  assert.equal([...N.node.sessions].some(s => s.call === 'K7EK-7'), true);
  V.f.data!.write('PORTS\r');
  await V.until(() => /vara\s+vara\s+yes/.test(V.f.rx), 'Ports listing');
  V.say('DISCONNECTED');
  await V.until(() => ![...N.node.sessions].some(s => s.call === 'K7EK-7'), 'session gone');
});

test('a user connects out over VARA ("C vara N1CALL-1"), data flows, and B hangs up back to the node', async () => {
  V.f.onCmd = l => { if (l === 'CONNECT N0CALL-3 N1CALL-1') setTimeout(() => V.say('CONNECTED N0CALL-3 N1CALL-1 NARROW'), 200); };
  const s = net.connect(TPORT, '127.0.0.1');
  let out = '';
  s.on('data', d => { out += d.toString('latin1').replace(/\xff[\xfb-\xfe]./g, ''); });
  const wait = (re: RegExp, what: string) => V.until(() => re.test(out), what);
  await wait(/login: $/, 'login'); s.write('USER-1\r\n');
  await wait(/Password: $/, 'password'); s.write('user-pass\r\n');
  await wait(/\} $/, 'prompt');
  s.write('C vara N1CALL-1\r\n');
  await wait(/Connected to N1CALL-1/, 'connected');
  V.f.data!.write('[FBB-7.0-AB1FHMRX$]\rWelcome to N1CALL BBS>\r');
  await wait(/Welcome to N1CALL BBS/, 'remote text at the user');
  s.write('L\r\n');
  await V.until(() => V.f.rx.includes('L\r'), 'user text over VARA');
  // the second user while the port is busy is told so
  await assert.rejects(N.node.vara.get('vara')!.connect('N0CALL-3', 'W1AW'), /in use/);
  V.say('DISCONNECTED');
  await wait(/Reconnected to TSTND:N0CALL-3/, 'back at the node');
  s.destroy();
});

test('no answer: the user is told and stays on the node', async () => {
  V.f.onCmd = l => { if (l.startsWith('CONNECT ')) setTimeout(() => { V.say('DISCONNECTED'); V.say('CANCELPENDING'); }, 200); };
  await assert.rejects(N.node.vara.get('vara')!.connect('N0CALL-3', 'W1AW'), /no answer/);
  await assert.rejects(N.node.vara.get('vara')!.connect('N0CALL-3', 'W1AW', ['A', 'B', 'C']), /at most two/);
});

test('node hangs up: DISCONNECT goes to VARA', async () => {
  V.f.onCmd = l => { if (l.startsWith('CONNECT ')) setTimeout(() => V.say('CONNECTED N0CALL-3 W1AW NARROW'), 100); if (l === 'DISCONNECT') setTimeout(() => V.say('DISCONNECTED'), 100); };
  const ch = await N.node.vara.get('vara')!.connect('N0CALL-3', 'W1AW');
  let closed = false;
  ch.once('closed', () => { closed = true; });
  ch.disconnect();
  await V.until(() => closed, 'closed');
  assert.ok(V.f.cmds.includes('DISCONNECT'));
});
