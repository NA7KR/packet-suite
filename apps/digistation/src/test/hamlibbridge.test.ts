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

/** A pretend rigctld whose answers the test decides: null is no answer. It can be cut off and comes back on the same port. */
async function rigd(answer: (line: string) => string | null = () => 'RPRT 0\n', delay: (line: string) => number = () => 0) {
  const asked: string[] = [], socks: net.Socket[] = [];
  const srv = net.createServer(c => {
    socks.push(c);
    let rx = '';
    c.on('error', () => undefined);
    c.on('data', d => {
      rx += d.toString('latin1');
      for (let i = rx.indexOf('\n'); i >= 0; i = rx.indexOf('\n')) {
        const line = rx.slice(0, i); rx = rx.slice(i + 1);
        asked.push(line);
        const a = answer(line);
        if (a !== null) setTimeout(() => { if (!c.destroyed) c.write(a, 'latin1'); }, delay(line));
      }
    });
  });
  await new Promise<void>(r => srv.listen(0, '127.0.0.1', r));
  return { asked, socks, port: (srv.address() as net.AddressInfo).port, end: () => { socks.forEach(s => s.destroy()); srv.close(); } };
}
/** A program that connects where HRD does, and what it was sent. */
async function program(port: number) {
  const s = net.createConnection(port, '127.0.0.1');
  const got = { text: '' };
  s.on('data', d => { got.text += d.toString('latin1'); });
  s.on('error', () => undefined);
  await new Promise<void>(r => s.once('connect', r));
  return { s, got };
}

test('HRD bridge: HRD keys the radio and disconnects, is replaced or goes silent: back to receive', async () => {
  const r = await rigd();
  const b = new HamlibBridge({ host: '127.0.0.1', port: r.port, listenPort: 0, silentMs: 400 });
  await b.start();
  const offs = () => r.asked.filter(x => x === 'T 0').length;
  try {
    const one = await program(b.status().port);
    one.s.write('TX1;');
    await until('keyed', () => r.asked.includes('T 1'));
    one.s.destroy();
    await until('unkeyed after a disconnect', () => offs() === 1);

    const two = await program(b.status().port);
    two.s.write('TX1;');
    await until('keyed again', () => r.asked.filter(x => x === 'T 1').length === 2);
    const three = await program(b.status().port);
    await until('unkeyed when replaced', () => offs() === 2);

    three.s.write('TX1;');
    await until('unkeyed when silent', () => offs() === 3);
    assert.ok(!three.s.destroyed, 'the silent program stays connected');

    // unkeyed by HRD itself: nothing more is sent
    three.s.write('TX1;TX0;');
    await until('HRD unkeys', () => offs() === 4);
    three.s.destroy();
    await sleep(200);
    assert.equal(offs(), 4);
  } finally { b.stop(); r.end(); }
});

test('HRD bridge: stopped while HRD has the radio keyed: back to receive', async () => {
  const r = await rigd();
  const b = new HamlibBridge({ host: '127.0.0.1', port: r.port, listenPort: 0 });
  await b.start();
  try {
    const one = await program(b.status().port);
    one.s.write('TX1;');
    await until('keyed', () => r.asked.includes('T 1'));
    b.stop();
    await until('unkeyed', () => r.asked.at(-1) === 'T 0');
  } finally { b.stop(); r.end(); }
});

test('HRD bridge: rigctld lost: says so, connects again, unkeys first and works', async () => {
  const r = await rigd(l => l.startsWith('w ') ? 'FA014074000;\0RPRT 0\n' : 'RPRT 0\n');
  const said: string[] = [];
  const b = new HamlibBridge({ host: '127.0.0.1', port: r.port, listenPort: 0, retryMs: 100, notice: t => said.push(t) });
  await b.start();
  try {
    const hrd = await program(b.status().port);
    hrd.s.write('TX1;');
    await until('keyed', () => r.asked.includes('T 1'));
    r.socks[0].destroy();
    await until('the error shows', () => !!b.status().error);
    await until('connected again', () => r.socks.length === 2 && !b.status().error);
    await until('unkeyed', () => r.asked.at(-1) === 'T 0');
    hrd.s.write('FA;');
    await until('answers again', () => hrd.got.text === 'FA014074000;');
    assert.ok(said.some(t => /lost/.test(t)), said.join('|'));
  } finally { b.stop(); r.end(); }
});

test('HRD bridge: a late answer is not given to the next question', async () => {
  let first = true;
  const r = await rigd(l => l === 'w FA;' ? 'FA014074000;\0RPRT 0\n' : 'FB007040000;\0RPRT 0\n',
    () => { const late = first; first = false; return late ? 1700 : 300; });
  const b = new HamlibBridge({ host: '127.0.0.1', port: r.port, listenPort: 0, retryMs: 50 });
  await b.start();
  try {
    const hrd = await program(b.status().port);
    hrd.s.write('FA;FB;');
    await until('the second answer', () => hrd.got.text !== '', 4000);
    assert.equal(hrd.got.text, 'FB007040000;');
  } finally { b.stop(); r.end(); }
});

test('HRD bridge: a slow answer does not end a transmission, and an unkeying without an answer is sent again', async () => {
  let mute = '';
  const r = await rigd(l => { if (l === mute) { mute = ''; return null; } return l.startsWith('w ') ? 'FA014074000;\0RPRT 0\n' : 'RPRT 0\n'; });
  const b = new HamlibBridge({ host: '127.0.0.1', port: r.port, listenPort: 0, retryMs: 50 });
  await b.start();
  try {
    const hrd = await program(b.status().port);
    hrd.s.write('TX1;');
    await until('keyed', () => r.asked.includes('T 1'));
    mute = 'w FA;';
    hrd.s.write('FA;FA;');
    await until('the second is answered', () => hrd.got.text === 'FA014074000;');
    assert.ok(!r.asked.includes('T 0'), 'still transmitting');
    mute = 'T 0';
    hrd.s.write('TX0;');
    await until('sent again', () => r.asked.filter(x => x === 'T 0').length === 2);
    await until('known to be on receive', () => !b.transmitting);
  } finally { b.stop(); r.end(); }
});

test('HRD bridge: a program that connects does not get the answer of the one before', async () => {
  const r = await rigd(() => 'FA014074000;\0RPRT 0\n', () => 300);
  const b = new HamlibBridge({ host: '127.0.0.1', port: r.port, listenPort: 0 });
  await b.start();
  try {
    const one = await program(b.status().port);
    one.s.write('FA;');
    await until('asked', () => r.asked.length === 1);
    const two = await program(b.status().port);
    await sleep(600);
    assert.equal(two.got.text, '');
  } finally { b.stop(); r.end(); }
});

test('HRD bridge: stopped while it starts, it does not keep the port', async () => {
  const r = await rigd();
  const b = new HamlibBridge({ host: '127.0.0.1', port: r.port, listenPort: 0 });
  const started = b.start().catch(() => undefined);
  b.stop();
  await started;
  await sleep(50);
  const on = b.status().on;
  b.stop(); r.end();
  assert.equal(on, false);
});
