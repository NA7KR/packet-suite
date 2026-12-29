/**
 * File Name ardop.test.ts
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
 * Purpose : The ARDOP port against a stand-in ardopcf.
 *
 * ARDOP port against a stand-in ardopcf (framed data port), sharing one radio with a VARA port:
 * calls in and out, a call that fails, and the two ports taking turns on the radio.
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

/** Wait until something is true; fail with `what` when it takes too long. */
const until = async (cond: () => boolean, what: string, ms = 8000) => {
  const end = Date.now() + ms;
  while (!cond()) { if (Date.now() > end) throw new Error(`timeout waiting for ${what}`); await new Promise(r => setTimeout(r, 50)); }
};

/** A modem stand-in: CR-terminated commands; `framed` = ardopcf's length-prefixed data port. */
function fakeModem(cmdPort: number, framed: boolean, version: string) {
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
        if (line === 'VERSION') s.write(`VERSION ${version}\r`); else if (framed) s.write(`${line.split(' ')[0]} now ${line.split(' ').slice(1).join(' ')}\r`); else s.write('OK\r');
        f.onCmd(line);
      }
    });
  }).listen(cmdPort, '127.0.0.1');
  let dbuf = Buffer.alloc(0);
  const d = net.createServer(s => {
    f.data = s;
    s.on('data', x => {
      if (!framed) { f.rx += x.toString('latin1'); return; }
      dbuf = Buffer.concat([dbuf, x]);
      while (dbuf.length >= 2 && dbuf.length >= 2 + dbuf.readUInt16BE(0)) {
        const n = dbuf.readUInt16BE(0);
        f.rx += dbuf.subarray(2, 2 + n).toString('latin1');
        dbuf = dbuf.subarray(2 + n);
      }
    });
  }).listen(cmdPort + 1, '127.0.0.1');
  const say = (l: string) => f.cmd!.write(l + '\r');
  /** the far station's bytes, as ardopcf hands them over */
  const send = (tag: string, text: string) => {
    const body = Buffer.from(text, 'latin1');
    const head = Buffer.alloc(2); head.writeUInt16BE(body.length + 3);
    // split in two writes to check the node reassembles frames
    const all = Buffer.concat([head, Buffer.from(tag, 'latin1'), body]);
    f.data!.write(all.subarray(0, 4)); setTimeout(() => f.data!.write(all.subarray(4)), 20);
  };
  return { f, say, send, close: () => { c.close(); d.close(); f.cmd?.destroy(); f.data?.destroy(); } };
}

const APORT = testPorts();
const VPORT = APORT + 2;
const TPORT = APORT + 4;
const A = fakeModem(APORT, true, 'ardopcf_1.0.4.1.3');
const V = fakeModem(VPORT, false, 'VARA HF v4.8.9');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'uro-ardop-'));
const c = defaultConfig();
c.node.call = 'N0CALL-3'; c.node.alias = 'TSTND'; c.node.sysopCall = 'N0CALL';
c.telnet.bind = '127.0.0.1'; c.telnet.port = TPORT; c.web.enabled = false;
c.applications = [];
const common = { paclen: 236, maxframe: 4, frack: 7, retries: 10, quality: 0, nodesBroadcast: false, users: true, digipeat: false, beacon: '', beaconMin: 0, radio: 'ftdx10' };
c.ports = [
  { name: 'ardop', enabled: true, kind: 'ardop', description: 'HF ARDOP', host: '127.0.0.1', tcpPort: APORT, bandwidth: 500, ...common },
  { name: 'hf', enabled: true, kind: 'vara', description: 'HF VARA', host: '127.0.0.1', tcpPort: VPORT, varaMode: 'hf', bandwidth: 2300, ...common },
];
fs.writeFileSync(path.join(dir, 'uronode.json'), JSON.stringify(c));
const N = boot(dir, () => {});
N.node.store.updateUser('USER', { password: Store.hashPassword('user-pass') });
after(async () => { await N.stop(); A.close(); V.close(); fs.rmSync(dir, { recursive: true, force: true }); });
const ardop = () => N.node.vara.get('ardop')!;
const vara = () => N.node.vara.get('hf')!;

test('the port sets ardopcf up: INITIALIZE first, our call, ARQ, 500 Hz, listening', async () => {
  await until(() => A.f.cmds.includes('LISTEN TRUE'), 'LISTEN TRUE');
  assert.equal(A.f.cmds[0], 'INITIALIZE');
  for (const x of ['MYCALL N0CALL-3', 'PROTOCOLMODE ARQ', 'ARQBW 500MAX']) assert.ok(A.f.cmds.includes(x), x);
  await until(() => ardop().version === 'ardopcf_1.0.4.1.3', 'version');
  await until(() => V.f.cmds.includes('LISTEN ON'), 'VARA listening too');
});

test('a station calls in over ARDOP; VARA on the same radio stops listening until it is over', async () => {
  A.f.rx = '';
  A.say('PENDING'); A.say('TARGET N0CALL-3'); A.say('NEWSTATE IRS '); A.say('CONNECTED K7EK 500');
  await until(() => /\} $/.test(A.f.rx), 'node prompt');
  assert.ok([...N.node.sessions].some(s => s.call === 'K7EK'));
  await until(() => V.f.cmds.includes('LISTEN OFF'), 'VARA held');
  await assert.rejects(vara().connect('N0CALL-3', 'W1AW'), /radio is in use by port ardop/);
  A.send('ARQ', 'PORTS\r');
  await until(() => /ardop\s+ardop\s+yes/.test(A.f.rx), 'Ports listing over ARDOP');
  const lo = V.f.cmds.length;
  A.say('DISCONNECTED');
  await until(() => ![...N.node.sessions].some(s => s.call === 'K7EK'), 'session gone');
  await until(() => V.f.cmds.slice(lo).includes('LISTEN ON'), 'VARA listening again');
  assert.equal(vara().heldBy, null);
});

test('a user calls out over ARDOP ("C ardop W1AW"), data both ways, far end hangs up', async () => {
  A.f.onCmd = l => { if (l === 'ARQCALL W1AW 10') setTimeout(() => A.say('CONNECTED W1AW 500'), 200); };
  const s = net.connect(TPORT, '127.0.0.1');
  let out = '';
  s.on('data', d => { out += d.toString('latin1').replace(/\xff[\xfb-\xfe]./g, ''); });
  const wait = (re: RegExp, what: string) => until(() => re.test(out), what);
  await wait(/login: $/, 'login'); s.write('USER-1\r\n');
  await wait(/Password: $/, 'password'); s.write('user-pass\r\n');
  await wait(/\} $/, 'prompt');
  s.write('C ardop W1AW via K7EK\r\n');
  await wait(/digipeaters/, 'no digis on ARDOP');
  s.write('C ardop W1AW\r\n');
  await wait(/Connected to W1AW/, 'connected');
  A.f.rx = '';
  A.send('ARQ', 'Welcome to W1AW RMS>\r');
  await wait(/Welcome to W1AW RMS/, 'remote text at the user');
  s.write('FF\r\n');
  await until(() => A.f.rx.includes('FF\r'), 'user text framed to ardopcf');
  A.say('DISCONNECTED');
  await wait(/Reconnected to TSTND:N0CALL-3/, 'back at the node');
  s.destroy();
});

test('a call nobody answers: ardopcf gives up and the caller hears "no answer"', async () => {
  A.f.onCmd = l => { if (l.startsWith('ARQCALL ')) setTimeout(() => A.say('STATUS CONNECT TO W1AW FAILED!'), 100); };
  await assert.rejects(ardop().connect('N0CALL-3', 'W1AW'), /no answer/);
  assert.equal(ardop().active, false);
});

test('VARA has the radio: ARDOP stops listening and refuses calls; an ID frame heard shows in the activity', async () => {
  const lo = A.f.cmds.length;
  V.say('CONNECTED K7EK N0CALL-3 2300');
  await until(() => A.f.cmds.slice(lo).includes('LISTEN FALSE'), 'ARDOP held');
  await assert.rejects(ardop().connect('N0CALL-3', 'W1AW'), /radio is in use by port hf/);
  assert.match(ardop().status().detail, /radio in use by hf/);
  V.say('DISCONNECTED');
  await until(() => A.f.cmds.slice(lo).includes('LISTEN TRUE'), 'ARDOP listening again');
  A.send('IDF', 'ID:W1AW [FN31pr]:');
  await until(() => ardop().activity.some(a => /station ID heard: ID:W1AW/.test(a.what)), 'ID noted');
});
