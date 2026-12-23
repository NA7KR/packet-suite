/**
 * File Name yapp.test.ts
 * NA7KR Packet Suite - FBB-NG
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
 * Purpose : YAPP file transfer, also over a slow link.
 *
 * YAPP (file server YD / YU) between two channels joined back to back, one of them
 * a link that is slower than the reply timeout.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { Channel } from '../channel';
import { yappSend, yappReceive, yappTiming } from '../bbs/yapp';

/** a channel whose output goes to `peer`, after `delayMs`, and which reports it as queued until then */
class Pipe extends Channel {
  peer: Pipe | null = null;
  private inFlight = 0;
  constructor(name: string, private delayMs = 0) { super(name, 'test', 'local', '\r'); }
  /** To the other end, after the delay. */
  protected sendRaw(b: Buffer) {
    this.inFlight += b.length;
    const go = () => { this.inFlight -= b.length; this.peer?.take(b); };
    if (this.delayMs) setTimeout(go, this.delayMs); else setImmediate(go);
  }
  /** What the other end sent. */
  take(b: Buffer) { this.feed(Buffer.from(b)); }
  /** Bytes still on their way. */
  queued() { return this.inFlight; }
  /** This end is gone. */
  disconnect() { this.ended('bye'); }
}

/** Two joined channels. */
function pair(delayAtoB = 0) {
  const a = new Pipe('BBS', delayAtoB), b = new Pipe('USER');
  a.peer = b; b.peer = a;
  return [a, b];
}

test('YAPP: YD to a receiver and back, byte for byte', async () => {
  const data = Buffer.concat([Buffer.from([...Array(256).keys()]), crypto.randomBytes(3000)]);
  const [bbs, user] = pair();
  const [err, got] = await Promise.all([yappSend(bbs, 'x.bin', data, new Date()), yappReceive(user, 1e6)]);
  assert.equal(err, '');
  assert.ok('data' in got);
  assert.equal((got as { name: string }).name, 'x.bin');
  assert.deepEqual((got as { data: Buffer }).data, data);
});

test('YAPP: a link slower than the reply timeout still finishes (the wait starts once it is carried)', async () => {
  const old = yappTiming.replyMs;
  yappTiming.replyMs = 1000;
  try {
    // everything the BBS sends takes 1.5 s to arrive: longer than the 1 s reply timeout
    const [bbs, user] = pair(1500);
    const data = crypto.randomBytes(2000);
    // the user's terminal: patient, answers at once (RR, RF, AF, AT)
    const terminal = async () => {
      const rd = (n: number) => user.readBytes(n, 30_000) as Promise<Buffer>;
      await rd(2); user.writeBin(Buffer.from([6, 1]));
      const h = await rd(2); await rd(h[1]); user.writeBin(Buffer.from([6, 2]));
      const out: Buffer[] = [];
      for (;;) {
        const t = await rd(2);
        if (t[0] === 2) out.push(await rd(t[1] || 256));
        else if (t[0] === 3) user.writeBin(Buffer.from([6, 3]));
        else { user.writeBin(Buffer.from([6, 4])); return Buffer.concat(out); }
      }
    };
    const [err, got] = await Promise.all([yappSend(bbs, 'slow.bin', data, new Date()), terminal()]);
    assert.equal(err, '');
    assert.deepEqual(got, data);
  } finally {
    yappTiming.replyMs = old;
  }
});

test('YAPP: YU refuses a file over the size limit', async () => {
  const [bbs, user] = pair();
  const [got, err] = await Promise.all([yappReceive(bbs, 1000), yappSend(user, 'big.bin', crypto.randomBytes(5000), new Date())]);
  assert.match((got as { error: string }).error, /too large/);
  assert.match(err, /refused|unexpected/);
});

test('YAPP: a file that is shorter or longer than its header says is not accepted', async () => {
  for (const claimed of [50, 10]) {
    const [bbs, user] = pair();
    const got = yappReceive(bbs, 1e6);
    const rd = () => user.readBytes(2, 2000) as Promise<Buffer>;
    user.writeBin(Buffer.from([5, 1])); await rd();
    const hdr = Buffer.from(`x.bin\0${claimed}\0`, 'latin1');
    user.writeBin(Buffer.concat([Buffer.from([1, hdr.length]), hdr])); await rd();
    user.writeBin(Buffer.concat([Buffer.from([2, 20]), Buffer.alloc(20)]));
    user.writeBin(Buffer.from([3, 1]));
    assert.equal((await rd())[0], 0x18, 'cancelled, not confirmed');
    assert.match((await got as { error: string }).error, /size/);
  }
});

test('YAPP: a very long file name still gives a good header', async () => {
  const [bbs, user] = pair();
  const data = Buffer.from('hello');
  const [err, got] = await Promise.all([yappSend(bbs, `${'n'.repeat(300)}.txt`, data, new Date()), yappReceive(user, 1e6)]);
  assert.equal(err, '');
  assert.deepEqual((got as { data: Buffer }).data, data);
  assert.match((got as { name: string }).name, /^n{100,}\.txt$/);
});
