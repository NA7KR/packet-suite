/**
 * File Name linelimit.test.ts
 * NA7KR Packet Suite - DXCluster-NG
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
 * Purpose : A line that never ends does not fill the memory.
 */
/* A station that never ends its line, or floods a busy session, is disconnected instead of filling the memory. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { MAX_LINE, MAX_WAITING } from '../channel';
import { startTelnetServer, TelnetChannel } from '../transports/telnet';

process.env.DXC_QUIET = '1';

/** a telnet link: the station's socket and our channel */
async function link() {
  let got!: (c: TelnetChannel) => void;
  const ready = new Promise<TelnetChannel>(r => { got = r; });
  const srv = startTelnetServer('127.0.0.1', 0, c => got(c));
  await new Promise(r => srv.once('listening', r));
  const sock = net.connect((srv.address() as net.AddressInfo).port, '127.0.0.1');
  sock.on('error', () => { /* closed by the other end */ });
  sock.resume();
  return { ch: await ready, sock, stop: () => { sock.destroy(); srv.close(); } };
}
const kept = (ch: TelnetChannel) => (ch as unknown as { buf: Buffer }).buf.length;
const gone = (ch: TelnetChannel) => ch.closed || new Promise(r => ch.once('closed', r));

test('a line without an end is cut off and the link closed', { timeout: 20_000 }, async () => {
  const { ch, sock, stop } = await link();
  const line = ch.readLine();
  sock.write(Buffer.alloc(8 * 1024 * 1024, 0x41));
  assert.equal(await line, null);
  assert.equal(await ch.readLine(), null, 'a session that asks again gets the same answer');
  await gone(ch);
  assert.equal(kept(ch), 0);
  stop();
});

test('long lines under the limit, and many short ones at once, still arrive', { timeout: 20_000 }, async () => {
  const { ch, sock, stop } = await link();
  const long = 'x'.repeat(MAX_LINE - 100);
  sock.write(long + '\r\n');
  assert.equal((await ch.readLine())!.length, long.length);
  sock.write(`${'y'.repeat(70)}\r\n`.repeat(20_000));       // 1.4 MB typed ahead
  for (let i = 0; i < 20_000; i++) assert.equal((await ch.readLine())!.length, 70);
  assert.equal(ch.closed, false);
  stop();
});

test('a binary transfer larger than a line passes unchanged', { timeout: 20_000 }, async () => {
  const { ch, sock, stop } = await link();
  const data = Buffer.from(Array.from({ length: 1024 * 1024 }, (_, i) => 32 + (i * 7) % 90));
  sock.write(data);
  await new Promise(r => setTimeout(r, 200));                // nobody reads yet, as between two blocks
  const parts: Buffer[] = [];
  for (let n = 0; n < data.length; n += 256) parts.push((await ch.readBytes(256))!);
  assert.ok(Buffer.concat(parts).equals(data));
  stop();
});

test('a flood while the session is busy closes the link', { timeout: 20_000 }, async () => {
  const { ch, sock, stop } = await link();
  const b = Buffer.from('spam\r\n'.repeat(200_000));
  for (let n = 0; n < MAX_WAITING * 2; n += b.length) sock.write(b);
  await gone(ch);
  assert.equal(kept(ch), 0);
  stop();
});

test('waiting for a prompt keeps only the end of a long text', { timeout: 20_000 }, async () => {
  const { ch, sock, stop } = await link();
  const seen = ch.expect('login:', 15_000);
  sock.write(Buffer.alloc(3 * 1024 * 1024, 0x2e));
  await new Promise(r => setTimeout(r, 200));
  assert.ok(kept(ch) <= MAX_LINE);
  sock.write('login: ');
  assert.equal(await seen, true);
  assert.equal(ch.closed, false);
  stop();
});
