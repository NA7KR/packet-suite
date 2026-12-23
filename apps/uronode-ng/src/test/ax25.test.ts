/**
 * File Name ax25.test.ts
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
 * Purpose : AX.25 frames, and links that lose frames.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { encode, decode, fcs, withFcs, checkFcs, parseCall, PID_NONE, Frame } from '../ax25/frame';
import { kissEncode, KissDecoder } from '../transports/kiss';
import { Port } from '../transports/port';
import { Ax25Stack } from '../ax25/stack';
import { Store } from '../store';
import { defaultConfig, PortConfig } from '../config';
import { Ax25Link } from '../ax25/link';

process.env.URO_QUIET = '1';

test('FCS is CRC-16/X.25', () => {
  assert.equal(fcs(Buffer.from('123456789')), 0x906e);
  const f = withFcs(Buffer.from('hello'));
  assert.deepEqual(checkFcs(f), Buffer.from('hello'));
  f[1] ^= 1;
  assert.equal(checkFcs(f), null);
});

test('frames encode and decode', () => {
  const f: Frame = {
    dest: parseCall('N0CALL-2')!, src: parseCall('W1AW-15')!, digis: [{ ...parseCall('WIDE1-1')!, h: true }, { ...parseCall('RELAY')!, h: false }],
    cmd: true, type: 'I', pf: true, ns: 5, nr: 3, pid: PID_NONE, info: Buffer.from('hi there'),
  };
  const d = decode(encode(f))!;
  assert.equal(d.type, 'I'); assert.equal(d.ns, 5); assert.equal(d.nr, 3); assert.equal(d.pf, true); assert.equal(d.cmd, true);
  assert.equal(d.src.call, 'W1AW'); assert.equal(d.src.ssid, 15); assert.equal(d.dest.ssid, 2);
  assert.equal(d.digis.length, 2); assert.equal(d.digis[0].h, true); assert.equal(d.digis[1].h, false);
  assert.equal(d.info!.toString(), 'hi there');
  for (const t of ['SABM', 'UA', 'DISC', 'DM', 'RR', 'REJ', 'RNR'] as const) {
    const x = decode(encode({ ...f, digis: [], type: t, cmd: t === 'SABM' || t === 'DISC', info: undefined, pid: undefined }))!;
    assert.equal(x.type, t);
    assert.equal(x.cmd, t === 'SABM' || t === 'DISC');
  }
});

test('KISS framing escapes FEND and FESC', () => {
  const data = Buffer.from([1, 0xc0, 2, 0xdb, 3]);
  const k = kissEncode(data, 1);
  const out: Buffer[] = [];
  const dec = new KissDecoder();
  dec.push(k.subarray(0, 3), (ch, cmd, d) => { assert.equal(ch, 1); assert.equal(cmd, 0); out.push(d); });
  dec.push(k.subarray(3), (ch, cmd, d) => { assert.equal(ch, 1); assert.equal(cmd, 0); out.push(d); });
  assert.deepEqual(out, [data]);
});

/** Two ports joined back to back that lose some frames. */
class LossyPort extends Port {
  other!: LossyPort;
  n = 0;
  constructor(cfg: PortConfig, private drop: (n: number) => boolean) { super(cfg); this.up = true; }
  /** Nothing to open. */
  start() {}
  /** Nothing to close. */
  stop() {}
  /** Not looked at. */
  detail() { return 'test'; }
  /** Give the frame to the other side, or lose it. */
  send(frame: Buffer) {
    this.txFrames++;
    if (this.drop(++this.n)) return;
    const o = this.other;
    setTimeout(() => (o as any).received(Buffer.from(frame)), 2);
  }
}

test('AX.25 link survives lost frames and delivers everything in order', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'uro-'));
  const pc: PortConfig = { ...defaultConfig().ports[0], name: 'p', frack: 1, retries: 20, maxframe: 4, paclen: 100 };
  const a = new LossyPort(pc, n => n % 5 === 3), b = new LossyPort(pc, n => n % 7 === 4);
  a.other = b; b.other = a;
  const sa = new Ax25Stack(new Store(path.join(tmp))), sb = new Ax25Stack(new Store(path.join(tmp)));
  sa.addPort(a); sb.addPort(b);
  sb.listen('B1B-1');
  let got = '';
  const incoming = new Promise<Ax25Link>(r => sb.once('incoming', ({ link }) => r(link)));
  const link = await sa.connect('p', 'A1A-2', 'B1B-1');
  const lb = await incoming;
  lb.on('data', (_pid: number, d: Buffer) => { got += d.toString(); });
  const text = Array.from({ length: 200 }, (_, i) => `line ${i} ${'x'.repeat(i % 30)}\r`).join('');
  link.send(Buffer.from(text));
  const deadline = Date.now() + 60_000;
  while (got.length < text.length && Date.now() < deadline) await new Promise(r => setTimeout(r, 50));
  assert.equal(got, text);
  const closed = Promise.all([new Promise<string>(r => lb.once('closed', r)), new Promise<string>(r => link.once('closed', r))]);
  link.disconnect();
  await closed;
  assert.equal(sa.links.size, 0);
  assert.equal(sb.links.size, 0);
});

test('a link reset by the other end resends what was not acknowledged in the right order', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'uro-'));
  const pc: PortConfig = { ...defaultConfig().ports[0], name: 'p', frack: 5, retries: 5, maxframe: 4, paclen: 100 };
  let deaf = false;
  const a = new LossyPort(pc, () => deaf), b = new LossyPort(pc, () => false);
  a.other = b; b.other = a;
  const sa = new Ax25Stack(new Store(path.join(tmp))), sb = new Ax25Stack(new Store(path.join(tmp)));
  sa.addPort(a); sb.addPort(b);
  sb.listen('B1B-1');
  const incoming = new Promise<Ax25Link>(r => sb.once('incoming', ({ link }) => r(link)));
  const link = await sa.connect('p', 'A1A-2', 'B1B-1');
  const lb = await incoming;
  const got: string[] = [];
  lb.on('data', (_pid: number, d: Buffer) => got.push(d.toString()));
  deaf = true; // these are sent and lost; the last two wait in the queue
  const want = ['one', 'two', 'three', 'four', 'five', 'six'];
  for (const w of want) link.send(Buffer.from(w));
  deaf = false;
  (a as any).received(encode({ dest: parseCall('A1A-2')!, src: parseCall('B1B-1')!, digis: [], cmd: true, type: 'SABM', pf: true, ns: 0, nr: 0 }));
  const deadline = Date.now() + 3000;
  while (got.length < want.length && Date.now() < deadline) await new Promise(r => setTimeout(r, 20));
  assert.deepEqual(got, want);
  const closed = new Promise<string>(r => link.once('closed', r));
  link.disconnect();
  await closed;
});

test('a link whose poll answer is lost asks again and goes on sending', t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const cfg: PortConfig = { ...defaultConfig().ports[0], name: 'p', kind: 'axudp', frack: 5, retries: 5, maxframe: 4 };
  const us = parseCall('A1A-2')!, them = parseCall('B1B-1')!;
  /** 'one' is sent, T1 runs out and we poll; then `late` comes in and the answer to that poll does not */
  const run = (late: Partial<Frame> | null, answers: boolean) => {
    const out: Frame[] = [];
    let closed = '';
    const rx = (o: Partial<Frame>) => link.handle({ dest: us, src: them, digis: [], cmd: false, type: 'RR', pf: false, ns: 0, nr: 0, ...o });
    const link = new Ax25Link({ sendFrame: (_p, f) => { out.push(f); }, linkClosed: () => {} }, { name: 'p', cfg } as Port, us, them, [], true);
    link.on('closed', (why: string) => { closed = why; });
    link.connect();
    rx({ type: 'UA', pf: true });
    link.send(Buffer.from('one'));
    t.mock.timers.tick(5000);
    assert.equal(link.state, 'recovery');
    if (late) rx(late);
    link.send(Buffer.from('two'));
    out.length = 0;
    for (let i = 0; i < 10 && !closed; i++) {
      t.mock.timers.tick(5000);
      const polled = out.some(f => f.cmd && f.pf);
      if (answers && polled) { rx({ pf: true, nr: 1 }); break; }
    }
    const sent = out.filter(f => f.type === 'I' && f.info?.toString() === 'two').length;
    const why = closed;
    link.abort();
    return { sent, closed: why };
  };
  const ok = { sent: 1, closed: '' };
  assert.deepEqual(run({ nr: 1 }, true), ok, 'late RR');
  assert.deepEqual(run({ type: 'I', cmd: true, nr: 1, pid: PID_NONE, info: Buffer.from('hi') }, true), ok, 'ack on a data frame');
  assert.deepEqual(run({ pf: true, nr: 6 }, true), ok, 'an answer with an impossible N(R)');
  // and a far end that is really gone is given up, not waited for
  const gone = run({ nr: 1 }, false);
  assert.equal(gone.sent, 0);
  assert.match(gone.closed, /retry count exceeded/);
});

test('frames that come twice are not asked for again, frames that are missing are', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'uro-'));
  const pc: PortConfig = { ...defaultConfig().ports[0], name: 'p', kind: 'axudp', frack: 5, retries: 5 };
  const sent: string[] = [];
  class Tap extends Port {
    constructor() { super(pc); this.up = true; }
    start() {} stop() {} detail() { return 'test'; }
    send(raw: Buffer) { const f = decode(raw)!; sent.push(`${f.type}${f.type === 'UA' ? '' : f.nr}${f.pf ? ' F' : ''}`); }
  }
  const port = new Tap(), st = new Ax25Stack(new Store(path.join(tmp)));
  st.addPort(port);
  st.listen('B1B-1');
  const rx = (type: Frame['type'], ns = 0, pf = false) => (port as any).received(encode({ dest: parseCall('B1B-1')!, src: parseCall('A1A-2')!, digis: [], cmd: true, type, pf, ns, nr: 0, pid: PID_NONE, info: type === 'I' ? Buffer.from(String(ns)) : undefined }));
  let got = '';
  st.once('incoming', ({ link }) => link.on('data', (_p: number, d: Buffer) => { got += d.toString(); }));
  const answers = () => sent.splice(0);
  rx('SABM', 0, true);
  assert.deepEqual(answers(), ['UA F']);
  rx('I', 0); rx('I', 1, true);
  assert.deepEqual(answers(), ['RR2 F']);
  for (let i = 0; i < 5; i++) { rx('I', 0); rx('I', 1, true); }
  assert.deepEqual(answers(), [], 'copies right after the answer');
  await new Promise(r => setTimeout(r, 60));
  answers();
  rx('I', 0); rx('I', 1, true);
  assert.deepEqual(answers(), ['RR2 F'], 'our answer may have been lost: a later copy gets one');
  rx('I', 3); rx('I', 3);
  assert.deepEqual(answers(), ['REJ2'], '2 is missing');
  rx('I', 2); rx('I', 3, true);
  await new Promise(r => setTimeout(r, 80)); // a new N(R) waits a little after the REJ's
  assert.deepEqual(answers(), ['RR4 F']);
  assert.equal(got, '0123');
  rx('DISC', 0, true);
});

test('on AXUDP a new N(R) never leaves right behind an older one (BPQ stops sending when they arrive swapped)', t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const us = parseCall('A1A-2')!, them = parseCall('B1B-1')!;
  const make = (kind: PortConfig['kind']) => {
    const cfg: PortConfig = { ...defaultConfig().ports[0], name: 'p', kind, frack: 5, retries: 5, maxframe: 4 };
    const out: { f: Frame; at: number }[] = [];
    const link = new Ax25Link({ sendFrame: (_p, f) => { out.push({ f, at: Date.now() }); }, linkClosed: () => {} }, { name: 'p', cfg } as Port, us, them, [], true);
    const rx = (o: Partial<Frame>) => link.handle({ dest: us, src: them, digis: [], cmd: true, type: 'I', pf: false, ns: 0, nr: 0, pid: PID_NONE, info: Buffer.from('x'), ...o });
    link.on('data', () => link.send(Buffer.from('reply'))); // like a NET/ROM ack for every packet
    link.connect();
    rx({ type: 'UA', cmd: false, pf: true });
    out.length = 0;
    return { link, out, rx };
  };

  const { link, out, rx } = make('axudp');
  for (let i = 0; i < 4; i++) rx({ ns: i, pf: i === 3 });
  t.mock.timers.tick(200);
  assert.deepEqual(out.filter(o => o.f.type === 'I').map(o => o.f.ns), [0, 1, 2, 3], 'all replies go out, in order');
  assert.equal(out.filter(o => o.f.type === 'RR' && o.f.pf).length, 1, 'the poll is answered');
  for (let i = 1; i < out.length; i++) {
    if (out[i].f.nr !== out[i - 1].f.nr) assert.ok(out[i].at - out[i - 1].at >= 50, `N(R) ${out[i - 1].f.nr} then ${out[i].f.nr} after ${out[i].at - out[i - 1].at} ms`);
  }
  assert.equal(out[out.length - 1].f.nr, 4, 'the last one says we have everything');

  // a frame that waits when the other end resets the link is not sent with the old numbering
  out.length = 0;
  rx({ ns: 4, nr: 4 }); rx({ ns: 5, nr: 4 });
  rx({ type: 'SABM', pf: true });
  t.mock.timers.tick(200);
  const afterUa = out.slice(out.findIndex(o => o.f.type === 'UA') + 1);
  assert.deepEqual(afterUa.filter(o => o.f.type === 'I').map(o => o.f.ns), [0, 1], 'sent again from 0 after the reset');
  assert.ok(afterUa.every(o => o.f.nr === 0));
  link.abort();

  // on a radio port frames can't overtake each other: nothing waits
  const radio = make('kiss-tcp');
  radio.rx({ ns: 0 }); radio.rx({ ns: 1 });
  assert.deepEqual(radio.out.map(o => o.f.nr), [1, 2]);
  radio.link.abort();
});
