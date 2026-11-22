/*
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

process.env.URO_QUIET = '1';

class TestChannel extends Channel {
  out = '';
  constructor(call: string) { super(call, 'test', 'local', '\n'); }
  type(line: string) { this.feed(Buffer.from(line + '\r')); }
  protected sendRaw(b: Buffer) { this.out += b.toString('latin1'); }
  queued() { return 0; }
  disconnect() { this.ended('closed'); }
}

async function until(fn: () => boolean, ms = 15000, what = 'condition') {
  const end = Date.now() + ms;
  while (!fn()) { if (Date.now() > end) throw new Error(`timeout waiting for ${what}`); await new Promise(r => setTimeout(r, 30)); }
}

function nodeConfig(call: string, alias: string, udp: number, peerCall: string, peerUdp: number): Config {
  const c = defaultConfig();
  c.node.call = call; c.node.alias = alias; c.node.sysopCall = call.replace(/-\d+$/, '');
  c.telnet.enabled = false; c.web.enabled = false;
  c.ports = [{ ...c.ports[0], udpPort: udp, udpBind: '127.0.0.1', frack: 2, peers: [{ call: peerCall, host: '127.0.0.1', port: peerUdp, broadcast: true, enabled: true }] }];
  c.netrom.timeoutSec = 10;
  return c;
}

const dirs: string[] = [];
function start(cfg: Config) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'uro-net-'));
  dirs.push(d);
  fs.writeFileSync(path.join(d, 'uronode.json'), JSON.stringify(cfg));
  return boot(d, () => {});
}

const A = start(nodeConfig('TEST-1', 'AAA', 41101, 'TEST-2', 41102));
const B = start(nodeConfig('TEST-2', 'BBB', 41102, 'TEST-1', 41101));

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
