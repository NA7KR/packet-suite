/**
 * File Name ax25.test.ts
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
 * Purpose : Tests AX.25 frames and links, over a line that loses frames.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Ax25Link, decodeFrame, encodeFrame, frameToText, kissEncode, KissDecoder, U } from '../main/ax25';

test('frames encode and decode, with digipeaters and command/response bits', () => {
  const b = encodeFrame({
    dest: { call: 'N0BBS', ssid: 1 }, src: { call: 'NA7KR', ssid: 0 },
    digis: [{ call: 'WIDE1', ssid: 1 }, { call: 'N7ABC', ssid: 7 }],
    command: true, control: (3 << 5) | (5 << 1), pid: 0xf0, info: Buffer.from('hello\r'),
  });
  const f = decodeFrame(b)!;
  assert.equal(f.kind, 'I');
  assert.equal(f.command, true);
  assert.equal(f.nr, 3);
  assert.equal(f.ns, 5);
  assert.deepEqual(f.digis.map(d => `${d.call}-${d.ssid}`), ['WIDE1-1', 'N7ABC-7']);
  assert.equal(f.info.toString(), 'hello\r');
  assert.equal(frameToText(f), 'NA7KR>N0BBS-1,WIDE1-1,N7ABC-7 <I C R3 S5 pid=F0>: hello');
});

test('KISS framing escapes FEND/FESC and survives arbitrary splits', () => {
  const frame = Buffer.from([1, 0xc0, 2, 0xdb, 3, 0xc0, 0xdb]);
  const wire = Buffer.concat([kissEncode(frame, 0), kissEncode(Buffer.from([9, 9, 9]), 1)]);
  const d = new KissDecoder();
  const out = [];
  for (const b of wire) out.push(...d.push(Buffer.from([b])));
  assert.equal(out.length, 2);
  assert.deepEqual(out[0], { port: 0, frame });
  assert.equal(out[1].port, 1);
});

/** Two stations on a channel that loses frames. */
function pair(lossRate: number, seed = 7) {
  let s = seed;
  const rnd = () => ((s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  const a = new Ax25Link({ mycall: 'NA7KR', remote: 'N0BBS-1', digis: ['N7DIG-2'], t1: 60, t3: 2000, n2: 40, window: 4, paclen: 128 });
  const b = new Ax25Link({ mycall: 'N0BBS-1', remote: 'NA7KR', digis: ['N7DIG-2'], t1: 60, t3: 2000, n2: 40, window: 4, paclen: 128, listen: true });
  let sentFrames = 0, lost = 0;
  /** Carries frames from one side to the other, losing some. */
  const wire = (from: Ax25Link, to: Ax25Link) => from.on('frame', (buf: Buffer) => {
    sentFrames++;
    if (rnd() < lossRate) { lost++; return; }
    const f = decodeFrame(buf)!;
    // the digipeater repeats it: mark the path as used
    for (const d of f.digis) d.bit7 = true;
    setTimeout(() => { if (to.accepts(f)) to.receive(f); }, 2);
  });
  wire(a, b);
  wire(b, a);
  return { a, b, stats: () => ({ sentFrames, lost }) };
}

for (const loss of [0, 0.25]) {
  test(`connect, move 20 KB both ways and disconnect over a ${loss * 100}% lossy channel`, async () => {
    const { a, b, stats } = pair(loss);
    const gotA: Buffer[] = [], gotB: Buffer[] = [];
    a.on('data', (d: Buffer) => gotA.push(d));
    b.on('data', (d: Buffer) => gotB.push(d));
    const up = new Promise(r => a.once('connected', r));
    a.connect();
    await up;
    assert.equal(b.state, 'connected');
    const toB = Buffer.alloc(20_000), toA = Buffer.alloc(20_000);
    for (let i = 0; i < 20_000; i++) { toB[i] = i & 255; toA[i] = (i * 7) & 255; }
    a.write(toB);
    b.write(toA);
    const deadline = Date.now() + 30_000;
    while ((Buffer.concat(gotB).length < 20_000 || Buffer.concat(gotA).length < 20_000) && Date.now() < deadline) {
      await new Promise(r => setTimeout(r, 20));
    }
    assert.deepEqual(Buffer.concat(gotB), toB, 'A→B intact and in order');
    assert.deepEqual(Buffer.concat(gotA), toA, 'B→A intact and in order');
    const down = new Promise<string>(r => b.once('disconnected', r));
    const downA = new Promise<string>(r => a.once('disconnected', r));
    a.disconnect();
    assert.match(await down, /disconnected by the other station/);
    await downA;
    assert.equal(a.state, 'disconnected');
    if (loss) assert.ok(stats().lost > 10, `frames were actually lost (${stats().lost} of ${stats().sentFrames})`);
  });
}

test('a refused connect (DM) and a station that never answers', async () => {
  const a = new Ax25Link({ mycall: 'NA7KR', remote: 'N0BBS', t1: 20, n2: 3 });
  const b = new Ax25Link({ mycall: 'N0BBS', remote: 'NA7KR' }); // not listening: answers DM
  a.on('frame', (buf: Buffer) => setTimeout(() => b.receive(decodeFrame(buf)!), 1));
  b.on('frame', (buf: Buffer) => setTimeout(() => a.receive(decodeFrame(buf)!), 1));
  const r = new Promise<string>(res => a.once('disconnected', res));
  a.connect();
  assert.match(await r, /refused/);

  const lonely = new Ax25Link({ mycall: 'NA7KR', remote: 'N0BODY', t1: 10, n2: 3 });
  let sabms = 0;
  lonely.on('frame', (buf: Buffer) => { if ((decodeFrame(buf)!.control & 0xef) === U.SABM) sabms++; });
  const r2 = new Promise<string>(res => lonely.once('disconnected', res));
  lonely.connect();
  assert.match(await r2, /no answer from N0BODY after 3 tries/);
  assert.equal(sabms, 4);
});
