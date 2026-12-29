/**
 * File Name network.test.ts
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
 * Purpose : Two whole nodes linked by AXUDP: NODES, users, NET/ROM, applications.
 *
 * Two URONode-NG nodes on this computer linked by AXUDP: NODES broadcasts,
 * an AX.25 user connecting into a node, and a NET/ROM circuit from one
 * node's user to the other node.
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { boot } from '../main';
import { defaultConfig, Config } from '../config';
import { Channel } from '../channel';
import { Ax25Channel } from '../channels';
import { bus } from '../bus';
import { NetRom, NrCircuit } from '../netrom/netrom';
import { testPorts } from '@na7kr/packet-common/dist/test/ports';

process.env.URO_QUIET = '1';

/** A user at a keyboard: type() is what they type, `out` what they see. */
class TestChannel extends Channel {
  out = '';
  constructor(call: string) { super(call, 'test', 'local', '\n'); }
  /** One line and Enter. */
  type(line: string) { this.feed(Buffer.from(line + '\r')); }
  /** What the node sends to the user. */
  protected sendRaw(b: Buffer) { this.out += b.toString('latin1'); }
  /** Nothing ever waits. */
  queued() { return 0; }
  /** The user is gone. */
  disconnect() { this.ended('closed'); }
}

/** Wait until something is true; fail with `what` when it takes too long. */
async function until(fn: () => boolean, ms = 15000, what = 'condition') {
  const end = Date.now() + ms;
  while (!fn()) { if (Date.now() > end) throw new Error(`timeout waiting for ${what}`); await new Promise(r => setTimeout(r, 30)); }
}

/** Settings for one of the two nodes, with the other as its AXUDP peer. */
function nodeConfig(call: string, alias: string, udp: number, peerCall: string, peerUdp: number): Config {
  const c = defaultConfig();
  c.node.call = call; c.node.alias = alias; c.node.sysopCall = call.replace(/-\d+$/, '');
  c.telnet.enabled = false; c.web.enabled = false;
  c.ports = [{ ...c.ports[0], udpPort: udp, udpBind: '127.0.0.1', frack: 2, peers: [{ call: peerCall, host: '127.0.0.1', port: peerUdp, broadcast: true, enabled: true }] }];
  c.netrom.timeoutSec = 10;
  return c;
}

const dirs: string[] = [];
/** A node in a folder of its own. */
function start(cfg: Config) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'uro-net-'));
  dirs.push(d);
  fs.writeFileSync(path.join(d, 'uronode.json'), JSON.stringify(cfg));
  return boot(d, () => {});
}

const P1 = testPorts(), P2 = P1 + 1;
const A = start(nodeConfig('TEST-1', 'AAA', P1, 'TEST-2', P2));
const B = start(nodeConfig('TEST-2', 'BBB', P2, 'TEST-1', P1));

after(async () => {
  await Promise.all([A.stop(), B.stop()]);
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
});

test('NODES broadcasts fill both routing tables', async () => {
  await until(() => A.node.stack.ports.get('udp')!.up && B.node.stack.ports.get('udp')!.up, 5000, 'ports');
  A.node.netrom.broadcast();
  B.node.netrom.broadcast();
  await until(() => !!A.node.netrom.findDest('BBB') && !!B.node.netrom.findDest('AAA'), 5000, 'routes');
  assert.equal(A.node.netrom.findDest('BBB')!.call, 'TEST-2');
  assert.equal(A.node.netrom.findDest('BBB')!.routes[0].quality, 192);
});

test('NODES broadcast is logged only for ports it went out on (none when the port has it off)', () => {
  const port = A.node.stack.ports.get('udp')!;
  const lines: string[] = [];
  const onLog = (e: { cat: string; text: string }) => { if (e.cat === 'netrom') lines.push(e.text); };
  bus.on('log', onLog);
  try {
    assert.deepEqual(A.node.netrom.broadcast(), ['udp']);
    assert.ok(lines.some(l => /^NODES broadcast on udp: \d+ destination/.test(l)), JSON.stringify(lines));
    lines.length = 0;
    port.cfg.nodesBroadcast = false;
    assert.deepEqual(A.node.netrom.broadcast(port), []);
    assert.ok(!lines.some(l => l.startsWith('NODES broadcast')), JSON.stringify(lines));
  } finally {
    port.cfg.nodesBroadcast = true;
    bus.off('log', onLog);
  }
});

test('"only my own nodes" sends this node and its application calls, not the nodes it learned', async () => {
  const cfg = A.node.cfg, nr = A.node.netrom, port = A.node.stack.ports.get('udp')!;
  const apps = cfg.applications;
  const frames: Buffer[] = [], lines: string[] = [];
  const sendUI = A.node.stack.sendUI;
  const onLog = (e: { cat: string; text: string }) => { if (e.cat === 'netrom') lines.push(e.text); };
  bus.on('log', onLog);
  // a list too long for one frame, as on a node with internet links
  const far = Array.from({ length: 30 }, (_, i) => `FAR${i}`);
  for (const call of far) nr.dests.set(call, { call, alias: call, heard: Date.now(), routes: [{ nb: 'udp|TEST-2', quality: 200, obs: 5, locked: false }] });
  cfg.applications = [{ ...(apps ?? [])[0], call: 'TEST-11', alias: 'AAABBS', quality: 255 }, { ...(apps ?? [])[0], call: 'TEST-12', alias: 'AAADX', quality: 255 }];
  A.node.stack.sendUI = ((...a: Parameters<typeof sendUI>) => { frames.push(a[4] as Buffer); }) as typeof sendUI;
  const text = () => Buffer.concat(frames).toString('latin1');
  try {
    port.cfg.nodesOwnOnly = true;
    assert.deepEqual(nr.broadcast(), ['udp']);
    assert.equal(frames.length, 1, 'one short packet');
    assert.equal(frames[0].length, 7 + 2 * 21);
    assert.equal(text().slice(1, 7).trim(), 'AAA');
    assert.ok(text().includes('AAABBS') && text().includes('AAADX'));
    assert.ok(!text().includes('FAR') && !text().includes('BBB'));
    assert.ok(lines.some(l => l.includes('only this node and its 2 application call(s)')), JSON.stringify(lines));

    // without application calls the node itself is still announced
    frames.length = 0; cfg.applications = [];
    nr.broadcast(port);
    assert.deepEqual(frames.map(f => f.length), [7]);

    // INP3 on such a port keeps to the same
    const nb = { key: 'udp|TEST-9', port: 'udp', call: 'TEST-9' };
    nr.dests.set('FARINP', { call: 'FARINP', alias: 'FARINP', heard: Date.now(), routes: [{ nb: 'udp|TEST-2', quality: 200, obs: 5, locked: false, tt: 5, hops: 1 }] });
    const rif = () => [...(nr as unknown as { rifTable(n: unknown): Map<string, unknown> }).rifTable(nb).keys()];
    assert.deepEqual(rif(), ['TEST-1']);

    frames.length = 0; port.cfg.nodesOwnOnly = false;
    nr.broadcast();
    assert.ok(frames.length >= 3 && text().includes('FAR29'), 'the full list is as before');
    assert.ok(rif().includes('FARINP'));
  } finally {
    A.node.stack.sendUI = sendUI;
    cfg.applications = apps;
    port.cfg.nodesOwnOnly = false;
    for (const call of [...far, 'FARINP']) nr.dests.delete(call);
    bus.off('log', onLog);
  }
});

test('an AX.25 user connects into node A over AXUDP and uses commands', async () => {
  // B's stack calls A as a plain AX.25 user would
  const link = await B.node.stack.connect('udp', 'USER-7', 'TEST-1');
  const ch = new Ax25Channel(link);
  let out = '';
  ch.on('closed', () => {});
  const reader = (async () => { for (;;) { const b = await ch.readSome(); if (!b) break; out += b.toString('latin1'); } })();
  await until(() => out.includes('Welcome to AAA:TEST-1'), 8000, 'welcome');
  ch.writeLine('V');
  await until(() => out.includes('URONode-NG v'), 5000, 'version');
  ch.writeLine('N');
  await until(() => out.includes('BBB:TEST-2'), 5000, 'nodes list');
  ch.writeLine('B');
  await until(() => ch.closed, 10000, 'disconnect');
  await reader;
  assert.ok(A.node.store.lastlog.some(e => e.call === 'USER-7' && e.via === 'ax25'));
});

test('a user on node B connects to node A over NET/ROM and comes back', async () => {
  const ch = new TestChannel('USER-3');
  const sess = B.node.runSession(ch, 'web', 'test', 'USER-3');
  await until(() => ch.out.includes('BBB:TEST-2}'), 5000, 'prompt');
  ch.type('C AAA s');
  await until(() => ch.out.includes('*** Connected to AAA:TEST-1'), 15000, 'netrom connect');
  await until(() => ch.out.includes('AAA:TEST-1} Welcome USER-3'), 15000, 'remote welcome');
  assert.ok([...A.node.sessions].some(s => s.call === 'USER-3' && s.via === 'netrom'));
  ch.type('ST');
  await until(() => /NET\/ROM\s+1 node/.test(ch.out), 15000, 'remote status');
  ch.type('B');
  await until(() => ch.out.includes('*** Reconnected to BBB:TEST-2'), 15000, 'back on B');
  ch.type('B');
  await sess;
  await until(() => A.node.netrom.circuits.size === 0 && B.node.netrom.circuits.size === 0, 15000, 'circuits closed');
});

test('an alias telnets out, answers the login prompt, and Ctrl-T comes back', async () => {
  const net = await import('node:net');
  let gotCall = '';
  const srv = net.createServer(sock => {
    sock.write('Welcome to the test BBS\r\nCallsign : ');
    sock.on('data', d => { const t = d.toString().trim(); if (!gotCall && t) gotCall = t; sock.write(`echo ${t}\r\n`); });
  });
  await new Promise<void>(r => srv.listen(0, '127.0.0.1', () => r()));
  const port = (srv.address() as import('node:net').AddressInfo).port;
  B.node.cfg.aliases.push({ name: 'TESTBBS', minLen: 5, command: `telnet 127.0.0.1 ${port}`, sendCall: true, description: '' });
  const ch = new TestChannel('USER-4');
  const sess = B.node.runSession(ch, 'web', 'test', 'USER-4');
  await until(() => ch.out.includes('BBB:TEST-2}'), 5000, 'prompt');
  ch.type('TESTB');
  await until(() => gotCall === 'USER-4', 5000, 'auto login');
  await until(() => ch.out.includes('echo USER-4'), 5000, 'echo');
  ch.type('hello');
  await until(() => ch.out.includes('echo hello'), 5000, 'typed line');
  ch.type('\x14');
  await until(() => ch.out.includes('*** Reconnected to BBB:TEST-2'), 5000, 'escape');
  ch.type('B');
  await sess;
  srv.close();
});

// ---- BPQ-style neighbours: they open the AX.25 link and stay quiet until they have NET/ROM traffic

function aLink(remote: string) { return [...A.node.stack.links.values()].find(l => l.remoteCall === remote); }

/** Give node A a NODES broadcast from a neighbour that does not exist. */
async function nodesFrom(call: string, alias: string) {
  const { PID_NETROM } = await import('../ax25/frame');
  const info = Buffer.concat([Buffer.from([0xff]), Buffer.from(alias.padEnd(6, ' '), 'latin1')]);
  B.node.stack.sendUI(B.node.stack.ports.get('udp')!, call, 'NODES', PID_NETROM, info);
  await until(() => A.node.netrom.isNeighbour('udp', call), 5000, `NODES from ${call}`);
}

test('a silent known neighbour gets a node link, not a user session', async () => {
  await nodesFrom('TEST-9', 'BPQ');
  const link = await B.node.stack.connect('udp', 'TEST-9', 'TEST-1');
  await until(() => aLink('TEST-9')?.owner === 'netrom', 3000, 'adopted as node link');
  await new Promise(r => setTimeout(r, 2000)); // longer than the 1.5 s user guess
  assert.equal(aLink('TEST-9')!.owner, 'netrom');
  assert.ok(![...A.node.sessions].some(s => s.call === 'TEST-9'), 'no user session');
  link.disconnect();
  await until(() => !aLink('TEST-9'), 10000, 'link closed');
});

test('a person typing from a neighbour call still gets a session', async () => {
  const link = await B.node.stack.connect('udp', 'TEST-9', 'TEST-1');
  const ch = new Ax25Channel(link);
  let out = '';
  const reader = (async () => { for (;;) { const b = await ch.readSome(); if (!b) break; out += b.toString('latin1'); } })();
  await until(() => aLink('TEST-9')?.owner === 'netrom', 3000, 'adopted');
  ch.writeLine('V');
  await until(() => out.includes('URONode-NG v'), 8000, 'session answers');
  assert.equal(aLink('TEST-9')!.owner, 'user');
  ch.writeLine('B');
  await until(() => ch.closed, 10000, 'bye');
  await reader;
});

test('an unknown quiet station that later sends NET/ROM becomes a node link', async () => {
  const { PID_NETROM, parseCall, encodeAddr } = await import('../ax25/frame');
  const link = await B.node.stack.connect('udp', 'TEST-8', 'TEST-1');
  await until(() => [...A.node.sessions].some(s => s.call === 'TEST-8'), 5000, 'guessed as a user');
  // a NET/ROM L3 packet (disconnect ack for no circuit: harmless)
  const l3 = Buffer.concat([encodeAddr(parseCall('TEST-8')!, false, false), encodeAddr(parseCall('TEST-1')!, false, true), Buffer.from([7, 0, 0, 0, 0, 4])]);
  link.send(l3, PID_NETROM);
  await until(() => aLink('TEST-8')?.owner === 'netrom', 5000, 'handed to NET/ROM');
  await until(() => ![...A.node.sessions].some(s => s.call === 'TEST-8'), 5000, 'user session ended');
  assert.notEqual(aLink('TEST-8')!.state, 'closed', 'link stays up');
  link.disconnect();
  await until(() => !aLink('TEST-8'), 10000, 'link closed');
});

test('a NET/ROM user from another node uses an alias (BBS) on this node', async () => {
  const net = await import('node:net');
  let gotCall = '';
  const srv = net.createServer(sock => {
    sock.write('[FBBNG-0.1-B1FHM$]\r\nCallsign : ');
    sock.on('data', d => { const t = d.toString().trim(); if (!gotCall && t) { gotCall = t; sock.write(`Hello ${t}\r\n(1) TEST BBS >\r\n`); return; } sock.write(`you said ${t}\r\n(1) TEST BBS >\r\n`); });
  });
  await new Promise<void>(r => srv.listen(0, '127.0.0.1', () => r()));
  const port = (srv.address() as import('node:net').AddressInfo).port;
  A.node.cfg.aliases = A.node.cfg.aliases.filter(a => a.name !== 'BBS');
  A.node.cfg.aliases.unshift({ name: 'BBS', minLen: 3, command: `telnet 127.0.0.1 ${port}`, sendCall: true, description: '' });
  const ch = new TestChannel('USER-5');
  const sess = B.node.runSession(ch, 'web', 'test', 'USER-5');
  await until(() => ch.out.includes('BBB:TEST-2}'), 5000, 'prompt');
  ch.type('C AAA');
  await until(() => ch.out.includes('AAA:TEST-1} Welcome USER-5'), 15000, 'netrom connect');
  ch.type('BBS');
  await until(() => gotCall === 'USER-5', 8000, `auto login over NET/ROM; screen: ${JSON.stringify(ch.out.slice(-300))}`);
  await until(() => ch.out.includes('Hello USER-5'), 8000, 'BBS greeting back over NET/ROM');
  assert.ok(!ch.out.includes('Callsign :'), 'the program login prompt is answered out of sight');
  assert.ok(!/Trying 127.0.0.1/.test(ch.out), 'no telnet chatter for an alias');
  ch.type('L');
  await until(() => ch.out.includes('you said L'), 8000, 'command through');
  ch.type('B'); ch.type('B');
  srv.close();
  await Promise.race([sess, new Promise(r => setTimeout(r, 3000))]);
});

test('an application call (BPQ APPLICATION style): advertised in NODES, connects straight to the program', async () => {
  const net = await import('node:net');
  let gotCall = '';
  const srv = net.createServer(sock => {
    sock.write('Callsign : ');
    sock.on('data', d => { const t = d.toString().trim(); if (!gotCall && t) { gotCall = t; sock.write('[BPQChatServer-6.0.25.1]\r\n'); return; } sock.write(`chat got ${t}\r\n`); });
  });
  await new Promise<void>(r => srv.listen(0, '127.0.0.1', () => r()));
  const port = (srv.address() as import('node:net').AddressInfo).port;
  A.node.cfg.applications = [{ call: 'TEST-4', alias: 'TSTCHT', command: `telnet 127.0.0.1 ${port}`, sendCall: true, quality: 255 }];
  A.node.netrom.broadcast();
  await until(() => B.node.netrom.findDest('TSTCHT')?.call === 'TEST-4', 5000, 'TSTCHT in B\'s routes');
  B.node.netrom.broadcast();   // B may echo it back: A must not take a route to its own application
  await new Promise(r => setTimeout(r, 300));
  assert.ok(!A.node.netrom.findDest('TEST-4'), 'A has no route to its own application call');
  const ch = new TestChannel('USER-6');
  const sess = B.node.runSession(ch, 'web', 'test', 'USER-6');
  await until(() => ch.out.includes('BBB:TEST-2}'), 5000, 'prompt');
  ch.type('C TSTCHT');
  await until(() => gotCall === 'USER-6', 8000, `program got the caller; screen: ${JSON.stringify(ch.out.slice(-200))}`);
  await until(() => ch.out.includes('[BPQChatServer-6.0.25.1]'), 8000, 'program output back over NET/ROM');
  assert.ok(!ch.out.includes('AAA:TEST-1} Welcome'), 'no node prompt in between');
  assert.ok(!ch.out.includes('Callsign :'), 'the program login prompt is answered out of sight');
  ch.type('*RTL');
  await until(() => ch.out.includes('chat got *RTL'), 8000, 'line to the program');
  ch.type('\x14'); ch.type('B');
  srv.close();
  await Promise.race([sess, new Promise(r => setTimeout(r, 3000))]);
});

test('an application call answers a plain AX.25 connect on a port (C udp TEST-4), no node prompt', async () => {
  const net = await import('node:net');
  let gotCall = '';
  const srv = net.createServer(sock => {
    sock.write('Callsign : ');
    sock.on('data', d => { const t = d.toString().trim(); if (!gotCall && t) { gotCall = t; sock.write('[FBB-7.0.11-AB1FHMRX$]\r\n'); return; } sock.write(`bbs got ${t}\r\n`); });
  });
  await new Promise<void>(r => srv.listen(0, '127.0.0.1', () => r()));
  const port = (srv.address() as import('node:net').AddressInfo).port;
  A.node.cfg.applications = [{ call: 'TEST-4', alias: 'TSTBBS', command: `telnet 127.0.0.1 ${port}`, sendCall: true, quality: 255 }];
  A.node.listenApps();
  const ch = new TestChannel('USER-7');
  const sess = B.node.runSession(ch, 'web', 'test', 'USER-7');
  await until(() => ch.out.includes('BBB:TEST-2}'), 5000, 'prompt');
  ch.type('C udp TEST-4');
  await until(() => ch.out.includes('[FBB-7.0.11-AB1FHMRX$]'), 8000, `program output over AX.25; screen: ${JSON.stringify(ch.out.slice(-200))}`);
  assert.ok(gotCall.startsWith('USER-'), `program got the caller (${gotCall})`);
  assert.ok(!ch.out.includes('AAA:TEST-1}'), 'no node prompt in between');
  assert.ok(!ch.out.includes('Callsign :'), 'the program login prompt is answered out of sight');
  ch.type('L');
  await until(() => ch.out.includes('bbs got L'), 8000, 'line to the program');
  ch.type(''); ch.type('B');
  srv.close();
  await Promise.race([sess, new Promise(r => setTimeout(r, 3000))]);
});

test('our own application call (the BBS forwarding through the node) goes out as itself, users get the inverted SSID', async () => {
  const { gatewayCall } = await import('../shell/gateway');
  A.node.cfg.applications = [{ call: 'TEST-4', alias: 'TSTBBS', command: 'telnet 127.0.0.1 1', sendCall: true, quality: 255 }];
  assert.equal(gatewayCall(A.node, 'TEST-4'), 'TEST-4');
  assert.equal(gatewayCall(A.node, 'USER-1'), 'USER-14');
});

test('a long transfer over NET/ROM arrives whole (full 236-byte packets are not cut at the AX.25 paclen)', async () => {
  const net = await import('node:net');
  const big = Array.from({ length: 3000 }, (_, i) => String.fromCharCode(65 + (i % 26))).join('');
  const srv = net.createServer(sock => {
    sock.write('Callsign : ');
    sock.once('data', () => sock.write(`START${big}END\r\n`));
  });
  await new Promise<void>(r => srv.listen(0, '127.0.0.1', () => r()));
  const port = (srv.address() as import('node:net').AddressInfo).port;
  A.node.cfg.applications = [{ call: 'TEST-4', alias: 'TSTBIG', command: `telnet 127.0.0.1 ${port}`, sendCall: true, quality: 255 }];
  A.node.netrom.broadcast();
  await until(() => B.node.netrom.findDest('TSTBIG')?.call === 'TEST-4', 5000, 'TSTBIG in B\'s routes');
  const ch = new TestChannel('USER-9');
  const sess = B.node.runSession(ch, 'web', 'test', 'USER-9');
  await until(() => ch.out.includes('BBB:TEST-2}'), 5000, 'prompt');
  ch.type('C TSTBIG');
  await until(() => ch.out.includes('END'), 20000, 'the whole transfer');
  const got = ch.out.slice(ch.out.indexOf('START') + 5, ch.out.indexOf('END'));
  assert.equal(got.length, big.length, 'no bytes lost');
  assert.equal(got, big);
  ch.type('\x14'); ch.type('B');
  srv.close();
  await Promise.race([sess, new Promise(r => setTimeout(r, 3000))]);
});

test('C <our own application call> from the node prompt goes straight to the program (a partner BBS typing C NA7KR-1)', async () => {
  const net = await import('node:net');
  let gotCall = '';
  const srv = net.createServer(sock => {
    sock.write('FBB-NG 0.1 - TEST BBS\r\nCallsign : ');
    sock.on('data', d => { const t = d.toString().trim(); if (!gotCall && t) { gotCall = t; sock.write('[FBBNG-0.1-B1FHM$]\r>\r'); } });
  });
  await new Promise<void>(r => srv.listen(0, '127.0.0.1', () => r()));
  const port = (srv.address() as import('node:net').AddressInfo).port;
  A.node.cfg.applications = [{ call: 'TEST-4', alias: 'TSTBBS', command: `telnet 127.0.0.1 ${port}`, sendCall: true, quality: 255 }];
  const ch = new TestChannel('PART-1');
  const sess = A.node.runSession(ch, 'web', 'test', 'PART-1');
  await until(() => ch.out.includes('AAA:TEST-1}'), 5000, 'prompt');
  ch.type('C TEST-4');
  await until(() => ch.out.includes('[FBBNG-0.1-B1FHM$]'), 8000, 'program SID');
  assert.equal(gotCall, 'PART-1');
  assert.ok(!ch.out.includes('Callsign :') && !ch.out.includes('not found'), 'no login prompt, no "not found"');
  // a BPQ forward script waits for "Connected" before it sends its SID (EA4RKC sat idle without it)
  const con = ch.out.indexOf('*** Connected to TSTBBS:TEST-4');
  assert.ok(con >= 0 && con < ch.out.indexOf('[FBBNG-0.1-B1FHM$]'), '"Connected to" line before the program SID');
  ch.type('\x14'); ch.type('B');
  srv.close();
  await Promise.race([sess, new Promise(r => setTimeout(r, 3000))]);
});

test('a burst of NET/ROM packets gets one acknowledgement, not one each (swapped acks made BPQ stop sending)', async () => {
  const INFO = 5, INFOACK = 6, DISREQ = 3;
  const sent: number[][] = [];
  const nr = {
    cfg: { netrom: { window: 4, timeoutSec: 60, retries: 3 } }, myCall: 'TEST-1',
    sendL3: (_to: string, l4: Buffer) => { sent.push([l4[4], l4[3]]); }, circuitClosed: () => {},
  } as unknown as NetRom;
  const c = new NrCircuit(nr, 1, 1, 'TEST-2', 'USER-1', 'TEST-2', false);
  c.acceptFrom(2, 2, 4);
  sent.length = 0;
  let got = '';
  c.on('data', (d: Buffer) => { got += d.toString('latin1'); });
  const later = () => new Promise(r => setTimeout(r, 80));

  for (let i = 0; i < 4; i++) c.handle(INFO, 0, i, 0, Buffer.from(String(i)));
  assert.equal(got, '0123', 'data is passed on at once');
  assert.deepEqual(sent, [], 'no ack in the middle of the burst');
  await later();
  assert.deepEqual(sent, [[INFOACK, 4]], 'one ack for all four');

  sent.length = 0;
  c.handle(INFO, 0, 2, 0, Buffer.from('2'));
  await later();
  assert.deepEqual(sent, [[INFOACK, 4]], 'a repeated packet is answered with where we are');
  assert.equal(got, '0123');

  sent.length = 0;
  c.handle(INFO, 0, 4, 0, Buffer.from('4'));
  c.disconnect();
  await later();
  assert.deepEqual(sent, [[INFOACK, 5], [DISREQ, 0]], 'an ack still waiting goes out before we hang up');

  sent.length = 0;
  c.handle(INFO, 0, 5, 0, Buffer.from('5'));
  c.close('test');
  await later();
  assert.deepEqual(sent, [], 'nothing after the circuit is closed');
});

test('C <call> goes back only through digipeaters that repeated the frame, not those that were asked for', async () => {
  A.node.store.hear('udp', 'FAR-1', 'APRS', 'WIDE1-1,WIDE2-1');
  const ch = new TestChannel('USER-6');
  const sess = A.node.runSession(ch, 'web', 'test', 'USER-6');
  await until(() => /AAA:TEST-1/.test(ch.out), 5000, 'prompt');
  ch.type('C FAR-1');
  await until(() => /Trying FAR-1/.test(ch.out), 5000, 'the call');
  assert.match(ch.out, /Trying FAR-1 on udp\.\.\./);
  ch.disconnect();
  await sess;
});
