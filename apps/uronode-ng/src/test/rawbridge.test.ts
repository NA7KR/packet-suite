/**
 * File Name rawbridge.test.ts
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
 * Purpose : The bridge for programs passes every byte unchanged.
 *
 * The byte-for-byte bridge used for programs (B1F compressed forwarding through the node):
 * every byte value, CR / LF / NUL / the escape character included, goes through unchanged.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Channel } from '../channel';
import { bridge } from '../shell/gateway';

/** One end of the bridge: push() is what comes in from outside, all() what the bridge sent to it. */
class Pipe extends Channel {
  got: Buffer[] = [];
  constructor(call: string) { super(call, 'test', 'local', '\r'); }
  /** Bytes from the outside. */
  push(b: Buffer) { this.feed(b); }
  /** Bytes from the bridge. */
  protected sendRaw(b: Buffer) { this.got.push(Buffer.from(b)); }
  /** Nothing ever waits. */
  queued() { return 0; }
  /** This end is gone. */
  disconnect() { this.ended('closed'); }
  /** Everything the bridge sent here. */
  all() { return Buffer.concat(this.got); }
}

/** Wait until something is true; fail when it takes too long. */
async function until(fn: () => boolean, ms = 3000) {
  const end = Date.now() + ms;
  while (!fn()) { if (Date.now() > end) throw new Error('timeout'); await new Promise(r => setTimeout(r, 10)); }
}

test('raw bridge passes all 256 byte values both ways, ends when a side goes', async () => {
  const user = new Pipe('USER-1'), remote = new Pipe('REMOTE-1');
  const done = bridge(user, remote, { escape: '\x14', idleMin: 0, raw: true });
  const bytes = Buffer.from([...Array(256).keys(), 13, 10, 0x14, 13, 13, 10, 10]);
  user.push(bytes.subarray(0, 100)); user.push(bytes.subarray(100));
  await until(() => remote.all().length === bytes.length);
  assert.deepEqual(remote.all(), bytes, 'user → remote unchanged');
  remote.push(bytes);
  await until(() => user.all().length === bytes.length);
  assert.deepEqual(user.all(), bytes, 'remote → user unchanged');
  remote.disconnect();
  assert.equal(await done, 'remote');
});

test('raw bridge answers the first call prompt once, then stays transparent', async () => {
  const user = new Pipe('USER-2'), remote = new Pipe('REMOTE-2');
  const done = bridge(user, remote, { escape: '\x14', idleMin: 0, raw: true, autoCall: 'N0CALL-2' });
  remote.push(Buffer.from('FBB-NG 0.1\r\nCallsign : '));
  await until(() => remote.all().toString('latin1') === 'N0CALL-2\r');
  remote.push(Buffer.from('login: '));
  await new Promise(r => setTimeout(r, 50));
  assert.equal(remote.all().toString('latin1'), 'N0CALL-2\r', 'only once');
  user.disconnect();
  assert.equal(await done, 'user');
});
