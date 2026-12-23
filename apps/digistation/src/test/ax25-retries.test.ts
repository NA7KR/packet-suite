/**
 * File Name ax25-retries.test.ts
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
 * Purpose : Tests that an AX.25 link gives up when it should.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Ax25Link, decodeFrame, encodeFrame } from '../main/ax25';

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

/** an RR response (F bit set) from `from` to `to` acknowledging up to N(R) = nr */
function rrResponse(from: string, to: string, nr: number) {
  return decodeFrame(encodeFrame({
    dest: { call: to, ssid: 0 }, src: { call: from, ssid: 0 }, digis: [],
    command: false, control: (nr << 5) | 0x10 | 1, // RR (type 0), F=1
  }))!;
}

test('a link is not dropped while the other station keeps answering our polls (review #8)', async () => {
  const a = new Ax25Link({ mycall: 'NA7KR', remote: 'N0BBS-1', t1: 30, t3: 5000, n2: 5, window: 4, paclen: 128 });
  const b = new Ax25Link({ mycall: 'N0BBS-1', remote: 'NA7KR', t1: 30, t3: 5000, n2: 5, window: 4, paclen: 128, listen: true });

  // a cooperating peer only during the connect handshake, then we take the wire away
  let deliver = true;
  const wire = (from: Ax25Link, to: Ax25Link) => from.on('frame', (buf: Buffer) => {
    if (!deliver) return;
    const f = decodeFrame(buf)!;
    setTimeout(() => { if (to.accepts(f)) to.receive(f); }, 1);
  });
  wire(a, b); wire(b, a);

  await new Promise<void>(r => { a.once('connected', () => r()); a.connect(); });
  assert.equal(a.state, 'connected');

  // the data acks stop getting through, but the peer still answers every poll (F=1) without acking anything new
  deliver = false;
  let disconnected = false;
  a.once('disconnected', () => { disconnected = true; });
  a.write(Buffer.alloc(200)); // queues I-frames so A starts polling on T1

  // feed answers to the polls for well over n2 T1 cycles
  for (let i = 0; i < 14 && !disconnected; i++) {
    await sleep(50);
    a.receive(rrResponse('N0BBS-1', 'NA7KR', 0));
  }

  assert.equal(disconnected, false, 'answered polls should keep the link up, not let retries run to n2');
  assert.equal(a.state, 'connected');
});
