/**
 * File Name pack7plus.test.ts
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
 * Purpose : Tests files that are too big for 7PLUS: the limits, the zip, its pieces, and sending them.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { PACK_MAX, pack7plus, zipOne } from '../main/pack7plus';
import { Session } from '../main/session';
import { decode7plus, encode7plus, parseAllParts } from '../main/sevenplus';
import { charsToSend, linesToFit, mostBytes, partCount, roughTime } from '../shared/fit7plus';
import type { SessionEvent } from '../shared/types';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pack7plus-'));
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
/** A file in a folder of its own. */
const put = (name: string, data: Buffer) => { const f = path.join(fs.mkdtempSync(path.join(dir, 'f-')), name); fs.writeFileSync(f, data); return f; };

/** Reads a zip with one file by its directory, as an unzip program does. */
function unzip(z: Buffer) {
  const end = z.length - 22;
  assert.equal(z.readUInt32LE(end), 0x06054b50);
  const dirAt = z.readUInt32LE(end + 16);
  assert.equal(dirAt + z.readUInt32LE(end + 12), end);
  assert.equal(z.readUInt32LE(dirAt), 0x02014b50);
  const method = z.readUInt16LE(dirAt + 10), crc = z.readUInt32LE(dirAt + 16), packed = z.readUInt32LE(dirAt + 20), size = z.readUInt32LE(dirAt + 24);
  const name = z.subarray(dirAt + 46, dirAt + 46 + z.readUInt16LE(dirAt + 28)).toString('utf8'), at = z.readUInt32LE(dirAt + 42);
  assert.equal(z.readUInt32LE(at), 0x04034b50);
  const from = at + 30 + z.readUInt16LE(at + 26) + z.readUInt16LE(at + 28), body = z.subarray(from, from + packed);
  assert.equal(from + packed, dirAt);
  const data = method === 8 ? zlib.inflateRawSync(body) : body;
  assert.deepEqual([data.length, zlib.crc32(data)], [size, crc]);
  return { name, data, method };
}

test('what fits: the same limit as the encoder has', () => {
  assert.deepEqual([mostBytes(60), mostBytes(138), mostBytes(512)], [948_600, 2_181_780, 8_094_720]);
  assert.deepEqual([partCount(948_600, 60), partCount(948_601, 60), partCount(1, 60)], [255, 256, 1]);
  assert.deepEqual([linesToFit(5_000_000), linesToFit(8_094_720), linesToFit(8_094_721)], [317, 512, null]);
  assert.equal(encode7plus('a.bin', Buffer.alloc(mostBytes(10)), 10).parts.length, 255);
  assert.throws(() => encode7plus('a.bin', Buffer.alloc(mostBytes(10) + 1), 10), /too many parts/);
});

test('how much there is to send is close to what is sent', () => {
  for (const [size, lines] of [[100, 60], [50_000, 60], [150_000, 10]]) {
    const sent = encode7plus('a.bin', randomBytes(size), lines).parts.reduce((a, p) => a + p.lines.join('\n').length + 1, 0);
    assert.ok(Math.abs(charsToSend(size, lines) - sent) <= Math.max(150, sent * 0.02), `${size}: ${charsToSend(size, lines)}, really ${sent}`);
  }
  assert.deepEqual([30, 60, 5400, 7200, 86_400 * 3].map(roughTime), ['under 1 min', '1 min', '2 hours', '2 hours', '3 days']);
});

test('the zip: smaller when it can be, stored when not, and the name kept', async () => {
  const text = Buffer.from('CQ CQ DE N0CALL '.repeat(1000)), noise = randomBytes(5000);
  const a = await zipOne('Brücke 1.txt', text), b = await zipOne('n.bin', noise);
  assert.ok(a.length < 400);
  assert.deepEqual(unzip(a), { name: 'Brücke 1.txt', data: text, method: 8 });
  assert.deepEqual(unzip(b), { name: 'n.bin', data: noise, method: 0 });
});

test('one file when the zip fits; the same pieces every time when it does not', async () => {
  const out = path.join(dir, 'out');
  const small = await pack7plus(put('list.csv', Buffer.alloc(200_000, 'a,b\n')), 10, out);
  assert.deepEqual(small.map(p => p.name), ['list.zip']);

  const data = randomBytes(400_000), f = put('My photo.jpg', data);
  const one = await pack7plus(f, 10, out);
  assert.deepEqual(one.map(p => p.name), ['My photo.zip.001', 'My photo.zip.002', 'My photo.zip.003']);
  for (const p of one) { assert.equal(fs.statSync(p.path).size, p.size); assert.ok(partCount(p.size, 10) <= 255); }
  const bytes = one.map(p => fs.readFileSync(p.path));
  assert.deepEqual(unzip(Buffer.concat(bytes)).data, data);

  fs.utimesSync(f, new Date(2020, 1, 1), new Date(2020, 1, 1));   // chosen again in a browser: uploaded again, with another date
  assert.deepEqual((await pack7plus(f, 10, out)).map(p => fs.readFileSync(p.path)), bytes);
  // another file of the same name, or other lines per part, leaves the first pieces alone
  await pack7plus(put('My photo.jpg', randomBytes(400_000)), 10, out);
  await pack7plus(f, 20, out);
  assert.deepEqual(one.map(p => fs.readFileSync(p.path)), bytes);
});

test('a long or foreign name keeps the piece number, also after 7PLUS', async () => {
  const [, second] = await pack7plus(put(`${'long name '.repeat(8)}é.dat`, randomBytes(200_000)), 10, path.join(dir, 'out'));
  assert.match(second.name, /\.zip\.002$/);
  const enc = encode7plus(second.name, fs.readFileSync(second.path), 10);
  const r = decode7plus(parseAllParts(enc.parts.map(p => p.lines.join('\n')).join('\n')));
  assert.ok(r.ok);
  assert.equal(r.name, second.name);
});

test('what cannot be zipped says why', async () => {
  await assert.rejects(pack7plus(put('e.txt', Buffer.alloc(0)), 60, dir), /empty/);
  const big = put('big.bin', Buffer.alloc(0));
  fs.truncateSync(big, PACK_MAX + 1);
  await assert.rejects(pack7plus(big, 60, dir), /too big to zip/);
});

/** A connected session that keeps what it writes. */
function session() {
  const events: SessionEvent[] = [], out: Buffer[] = [];
  const s = new Session('t', { id: 'p', name: 'test', kind: 'telnet', charset: 'latin1', eol: 'LF' } as never,
    () => ({ mycall: 'N0CALL', linesPerPart: 10 }) as never, {} as never, e => events.push(e), () => undefined, () => dir);
  (s as unknown as { transport: unknown }).transport = { write: (b: Buffer) => { out.push(b); }, queued: () => 0, close: () => undefined };
  const said = () => events.filter(e => e.type === 'system').map(e => (e as { text: string }).text).join('\n');
  /** Waits until the session stands still between files. */
  const paused = async () => {
    for (let i = 0; i < 400; i++) { if ((events.filter(e => e.type === 'paused').at(-1) as { on: boolean } | undefined)?.on) return; await new Promise(r => setTimeout(r, 5)); }
    assert.fail('it did not pause');
  };
  return { s, said, paused, text: () => Buffer.concat(out).toString('latin1') };
}
const three = ['x.zip.001', 'x.zip.002', 'x.zip.003'].map((n, i) => put(n, Buffer.alloc(1000 + i, i + 1)));

test('several files go one after the other', async () => {
  const t = session();
  await t.s.send7plus(three[0], { more: three.slice(1), head: '%O %P/%Q' });
  assert.deepEqual([...t.text().matchAll(/^(x\.zip\.\d+ \d\/\d)$/gm)].map(m => m[1]), ['x.zip.001 1/2', 'x.zip.001 2/2', 'x.zip.002 1/2', 'x.zip.002 2/2', 'x.zip.003 1/2', 'x.zip.003 2/2']);
});

test('Stop between two files: the terminal says what did not go', async () => {
  const t = session();
  const done = t.s.send7plus(three[0], { more: three.slice(1), pauseEvery: 2 });
  await t.paused();
  assert.match(t.said(), /x\.zip\.001 sent/);
  t.s.stopSending();
  await done;
  assert.match(t.said(), /Not sent at all: x\.zip\.002, x\.zip\.003\./);
  assert.doesNotMatch(t.text(), /X\.002/i);
});
