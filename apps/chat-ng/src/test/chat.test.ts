/**
 * File Name chat.test.ts
 * NA7KR Packet Suite - Chat-NG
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
 * Purpose : Two whole chat servers that are linked, and a stand-in BPQ chat server.
 *
 * End to end over telnet: two Chat-NG servers linked to each other, users on
 * both, and a fake BPQ chat server speaking the raw node protocol both ways.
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

process.env.CHAT_QUIET = '1';
const PA = testPorts(), PB = PA + 1, PBPQ = PA + 2;

/** A data folder with these settings. */
function mkData(name: string, cfg: any) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `chatng-${name}-`));
  fs.writeFileSync(path.join(dir, 'chat.json'), JSON.stringify(cfg, null, 2));
  return dir;
}
/** Settings for one of the chat servers. */
function cfgFor(call: string, alias: string, port: number, links: any[]) {
  const c: any = defaultConfig();
  c.chat.call = call; c.chat.alias = alias; c.chat.sysopCall = call.replace(/-\d+$/, '');
  c.telnet.port = port; c.telnet.bind = '127.0.0.1'; c.telnet.trustedHosts = ['127.0.0.1'];
  c.web.enabled = false;
  c.links = links;
  return c;
}

// A calls B over telnet (B is given A's link password? no: 127.0.0.1 is trusted on B)
const A = boot(mkData('a', cfgFor('AA1AA-4', 'ACHAT', PA, [
  { call: 'BB1BB-4', alias: 'BCHAT', enabled: true, outbound: true, connect: { via: 'telnet', host: '127.0.0.1', port: PB, login: [{ expect: 'Callsign', send: '$C' }], script: [] }, password: '' },
  { call: 'GB7BPQ-1', alias: 'BPQCHT', enabled: true, outbound: false, connect: { via: 'telnet', host: '', port: 23, login: [], script: [] }, password: '' },
])), () => {});
const B = boot(mkData('b', cfgFor('BB1BB-4', 'BCHAT', PB, [
  { call: 'AA1AA-4', alias: 'ACHAT', enabled: true, outbound: false, connect: { via: 'telnet', host: '', port: 23, login: [], script: [] }, password: '' },
])), () => {});

after(() => { A.chat.stop(); B.chat.stop(); setTimeout(() => process.exit(0), 300).unref(); });

/** A telnet user: send() types a line, wait() waits for a text. */
class Term {
  buf = '';
  sock: net.Socket;
  /** Connect to a chat server. */
  constructor(port: number) {
    this.sock = net.connect(port, '127.0.0.1');
    this.sock.on('data', d => { this.buf += d.toString('latin1'); });
  }
  /** One line and Enter. */
  send(s: string) { this.sock.write(s + '\r'); }
  /** Wait until this text has come; gives everything up to there. */
  async wait(re: RegExp, ms = 8000): Promise<string> {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      const m = re.exec(this.buf);
      if (m) { const out = this.buf.slice(0, m.index + m[0].length); this.buf = this.buf.slice(m.index + m[0].length); return out; }
      await new Promise(r => setTimeout(r, 50));
    }
    throw new Error(`timeout waiting for ${re} in: ${JSON.stringify(this.buf.slice(-400))}`);
  }
  /** Hang up. */
  close() { this.sock.destroy(); }
}

/** Connect, and answer the questions a new user gets. */
async function login(port: number, call: string, name: string) {
  const t = new Term(port);
  await t.wait(/Callsign : /);
  t.send(call);
  await t.wait(/enter your Name/);
  t.send(name);
  await t.wait(/Station\(s\) connected/);
  return t;
}

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
/** Wait until something is true. */
async function until(f: () => boolean, ms = 8000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (f()) return; await sleep(50); }
  throw new Error('condition not met in time');
}

test('users on two linked servers chat across the link', async () => {
  const ua = await login(PA, 'K7AAA', 'Alice');
  // a user on A starts the links; the timer runs every 10 s, /F forces it now
  ua.send('/f');
  await until(() => [...A.chat.circuits].some(c => c.state === 'up'));
  await until(() => B.chat.findUser('K7AAA', 'AA1AA-4') !== undefined);

  const ub = await login(PB, 'W7BBB', 'Bob');
  await ua.wait(/W7BBB  : Bob \*\*\* Joined Chat, Topic General/);

  ua.send('hello from A');
  await ub.wait(/K7AAA  : hello from A/);
  ub.send('hi there, A');
  await ua.wait(/W7BBB  : hi there, A/);

  // /U lists both, with the node alias
  ua.send('/u');
  const u = await ua.wait(/W7BBB .*Idle for/);
  assert.match(u, /2 Station\(s\) connected/);
  assert.match(u, /W7BBB  at BCHAT/);

  // topics: text stays in its topic
  ub.send('/t ragchew');
  await ub.wait(/Switched to Topic ragchew/);
  await until(() => A.chat.findUser('W7BBB')?.topic === 'ragchew');
  ua.send('only for General');
  await sleep(500);
  assert.doesNotMatch(ub.buf, /only for General/);

  // private message across the link
  ua.send('/s W7BBB just for you');
  await ub.wait(/K7AAA  > just for you/);

  // /P shows the link
  ua.send('/p');
  const p = await ua.wait(/Links Defined:[\s\S]*BB1BB-4\s+Open/);
  assert.match(p, /Nodes via BCHAT/);

  // leaving is seen on the other side
  ub.send('/b');
  await ua.wait(/W7BBB  : \*\*\* Left/);
  assert.equal(A.chat.findUser('W7BBB'), undefined);
  ub.close(); ua.close();
  await until(() => !A.chat.findUser('K7AAA'));

  // the Stats page saw all of it: K7AAA's login (ended), lines said here and over the link, the link to B
  A.chat.stats!.engine.clear();
  const s = await A.chat.stats!.get('day', true);
  assert.equal(s.totals.local, 2);
  assert.equal(s.totals.remote, 1);
  assert.deepEqual(s.nodes.map(x => x.k).sort(), ['AA1AA-4', 'BB1BB-4']);
  assert.ok(s.topics.some(x => x.k === 'General'));
  assert.ok(s.links.some(x => x.k === 'BB1BB-4'));
  assert.ok(s.users!.some(x => x.k === 'K7AAA' && x.n === 1));
  assert.deepEqual(s.loginsByKind, [{ k: 'telnet', n: 1 }]);
});

test('a BPQ chat server links in (it calls us) and speaks the node protocol', async () => {
  const ua = await login(PA, 'K7CCC', 'Carol');
  const bpq = new Term(PA);
  await bpq.wait(/Callsign : /);
  bpq.send('GB7BPQ-1');
  await bpq.wait(/\[BPQChatServer-[^\]]+\]\r/);
  bpq.send('*RTL');
  bpq.send('\x01KGB7BPQ-1 AA1AA-4 6.0.25.40');
  await bpq.wait(/OK\r/);
  // we tell it about our user
  await bpq.wait(/\x01JAA1AA-4 K7CCC Carol \?\r/);
  // and answer its keepalive with R
  await bpq.wait(/\x01RAA1AA-4 GB7BPQ-1\r/);

  // its user joins and talks
  bpq.send('\x01JGB7BPQ-1 G4XYZ Fred Nottingham');
  await ua.wait(/G4XYZ  : Fred \*\*\* Joined Chat, Topic General/);
  bpq.send('\x01DGB7BPQ-1 G4XYZ evening all');
  await ua.wait(/G4XYZ  : evening all/);

  // our text goes to it, as BPQ frames
  ua.send('hello Fred');
  await bpq.wait(/\x01DAA1AA-4 K7CCC hello Fred\r/);

  // a node behind it, and a user there
  bpq.send('\x01NGB7BPQ-1 GB7FAR-1 FARCHT 6.0.24.1');
  bpq.send('\x01JGB7FAR-1 M0ABC Jim Leeds');
  await ua.wait(/M0ABC  : Jim \*\*\* Joined Chat/);
  ua.send('/k');
  await ua.wait(/FARCHT:GB7FAR-1 6\.0\.24\.1/);

  // its poll is answered
  bpq.send('\x01PGB7BPQ-1 AA1AA-4');
  await bpq.wait(/\x01RAA1AA-4 GB7BPQ-1\r/);

  // the link drops: its users leave
  bpq.close();
  await ua.wait(/G4XYZ  : \*\*\* Left/);
  await until(() => !A.chat.findUser('M0ABC') && !A.chat.nodes.has('GB7FAR-1'));
  ua.close();
  await until(() => !A.chat.findUser('K7CCC'));
});

test('we call a BPQ chat server through a node: script, [BPQChatServer-], *RTL, OK', async () => {
  // a fake BPQ node + chat: "C NODE" → Connected, "CHAT" → SID, *RTL → OK
  let seen = '';
  const srv = net.createServer(sock => {
    let buf = '';
    sock.write('user:');
    sock.on('data', d => {
      buf += d.toString('latin1'); seen += d.toString('latin1');
      for (;;) {
        const i = buf.indexOf('\r'); if (i < 0) break;
        const line = buf.slice(0, i); buf = buf.slice(i + 1);
        if (line === 'AA1AA') sock.write('password:');
        else if (line === 'secret') sock.write('Welcome to GB7BPQ\r');
        else if (line === 'C FAR') sock.write('GB7BPQ} Connected to FAR:GB7FAR\r');
        else if (line === 'CHAT') sock.write('[BPQChatServer-6.0.25.40]\r');
        else if (line === '*RTL') sock.write('OK\r');
      }
    });
  }).listen(PBPQ, '127.0.0.1');
  A.chat.cfg.links.push({ call: 'GB7FAR-1', alias: 'FARCHT', enabled: true, outbound: true, password: '',
    connect: { via: 'telnet', host: '127.0.0.1', port: PBPQ, login: [{ expect: 'user:', send: 'AA1AA' }, { expect: 'password:', send: 'secret' }], script: ['C FAR', 'CHAT'] } });
  const ua = await login(PA, 'K7DDD', 'Dave');
  ua.send('/f');
  await until(() => A.chat.nodes.has('GB7FAR-1'), 10000);
  assert.match(seen, /AA1AA\rsecret\rC FAR\rCHAT\r\*RTL\r\x01KAA1AA-4 GB7FAR-1 ChatNG-/);
  await until(() => /\x01JAA1AA-4 K7DDD Dave \?\r/.test(seen));
  ua.close();
  srv.close();
});

/** GB7BPQ-1 calls us and the link comes up. */
async function bpqLink() {
  const t = new Term(PA);
  await t.wait(/Callsign : /);
  t.send('GB7BPQ-1');
  await t.wait(/\[BPQChatServer-[^\]]+\]\r/);
  t.send('*RTL');
  return t;
}
const circuitsOf = (call: string) => [...A.chat.circuits].filter(c => c.link.call === call);

test('a partner that stops answering is polled once and then dropped', async () => {
  const ua = await login(PA, 'K7EEE', 'Eve');
  const bpq = await bpqLink();
  await bpq.wait(/OK\r/);
  bpq.send('\x01KGB7BPQ-1 AA1AA-4 6.0.25.40');
  await bpq.wait(/\x01RAA1AA-4 GB7BPQ-1\r/);
  bpq.send('\x01RGB7BPQ-1 AA1AA-4');
  await until(() => circuitsOf('GB7BPQ-1')[0]?.pollSent === 0);
  const chat = A.chat as any;
  /** The 10-second clock, `sec` seconds from now. */
  const at = async (sec: number) => { chat.now = () => Date.now() + sec * 1000; chat.tick(); await sleep(60); };
  try {
    bpq.buf = '';
    for (const s of [65, 75, 85]) await at(s);
    assert.equal((bpq.buf.match(/\x01PAA1AA-4 GB7BPQ-1/g) ?? []).length, 1, 'one poll, not one every 10 seconds');
    assert.equal(circuitsOf('GB7BPQ-1').length, 1);
    await at(105);
    assert.equal(circuitsOf('GB7BPQ-1').length, 0, 'dropped');
    assert.equal(A.chat.nodes.has('GB7BPQ-1'), false);
  } finally { delete chat.now; bpq.close(); ua.close(); }
});

test('a partner that calls again gets its link, and one that is reached another way does not', async () => {
  const ua = await login(PA, 'K7FFF', 'Finn');
  const first = await bpqLink();
  await first.wait(/OK\r/);
  const old = circuitsOf('GB7BPQ-1')[0];
  // the link broke at its side only; it calls again
  const second = await bpqLink();
  await second.wait(/OK\r/);
  await second.wait(/\x01JAA1AA-4 K7FFF Finn \?\r/);
  assert.equal(old.state, 'closed');
  assert.equal(circuitsOf('GB7BPQ-1').length, 1);
  assert.equal(A.chat.nodes.get('GB7BPQ-1')!.via, circuitsOf('GB7BPQ-1')[0]);
  // a node behind it wants a link of its own: that would make a loop
  A.chat.cfg.links.push({ call: 'GB7THR-1', alias: 'THRCHT', enabled: true, outbound: false, password: '', connect: { via: 'telnet', host: '', port: 23, login: [], script: [] } });
  second.send('\x01NGB7BPQ-1 GB7THR-1 THRCHT 6.0.24.1');
  await until(() => A.chat.nodes.has('GB7THR-1'));
  const third = new Term(PA);
  await third.wait(/Callsign : /);
  third.send('GB7THR-1');
  await third.wait(/\[BPQChatServer-[^\]]+\]\r/);
  third.send('*RTL');
  await third.wait(/Refusing link/);
  for (const t of [first, second, third, ua]) t.close();
});
