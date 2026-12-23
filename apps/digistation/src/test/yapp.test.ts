/**
 * File Name yapp.test.ts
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
 * Purpose : Tests YAPP, both ways.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { YappReceiver, YappSender, freeName, yappDate, ACK, ENQ, SOH, STX, ETX, EOT, CAN } from '../main/yapp';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ds-yapp-'));
// every byte value, the YAPP control bytes and telnet IAC among them
const sample = (n = 5000) => Buffer.concat([Buffer.from([...Array(256).keys()]), Buffer.from([5, 1, 255, 255, 13, 10, 0x18]), crypto.randomBytes(n)]);

/** our sender to our receiver; `chunk` cuts the stream into pieces as a link would */
async function loop(data: Buffer, chunk = 0, opts: { stopAt?: number } = {}) {
  const dir = tmp();
  let rx: YappReceiver | null = null;
  let result: { path: string; checksums: boolean } | null = null;
  let failed = '';
  /** Hands data over, in small pieces if asked. */
  const deliver = (b: Buffer, to: (x: Buffer) => void) => {
    setImmediate(() => {
      if (!chunk) { to(b); return; }
      for (let i = 0; i < b.length; i += chunk) to(b.subarray(i, i + chunk));
    });
  };
  let sent = 0;
  let pre = Buffer.alloc(0);
  const tx: YappSender = new YappSender({
    write: b => {
      sent += b.length;
      if (opts.stopAt && sent > opts.stopAt) tx.cancel('user stop');
      deliver(b, x => {
        if (!rx) {
          // the terminal spots SI (ENQ 01, maybe split over two pieces) and starts the receiver
          pre = Buffer.concat([pre, x]);
          if (pre.length < 2) return;
          x = pre;
          assert.equal(x[0], ENQ);
          rx = new YappReceiver(dir, {
            write: r => deliver(r, y => tx.feed(y)),
            progress: () => {},
            done: r => { result = r; },
            failed: why => { failed = why; },
          });
          if (x.length > 2) rx.feed(x.subarray(2));
          return;
        }
        rx.feed(x);
      });
    },
    queued: () => 0,
    text: () => {},
    progress: () => {},
  }, 3000);
  const err = await tx.send('test file.bin', data, new Date(2026, 11, 3, 14, 30, 20));
  await new Promise(r => setTimeout(r, 50));
  return { err, result: result as { path: string; checksums: boolean } | null, failed, dir };
}

test('YAPP-C: a binary file arrives byte for byte, with checksums and the file date', async () => {
  const data = sample();
  const r = await loop(data);
  assert.equal(r.err, '');
  assert.ok(r.result, r.failed);
  assert.ok(r.result!.checksums, 'checksums asked for: the sender gave a date');
  assert.deepEqual(fs.readFileSync(r.result!.path), data);
  assert.equal(path.basename(r.result!.path), 'test file.bin');
  assert.equal(fs.statSync(r.result!.path).mtime.getMinutes(), 30);
  assert.deepEqual(fs.readdirSync(r.dir), ['test file.bin'], 'no part file left');
});

test('YAPP: the link may cut it anywhere (1, 7 and 251 byte pieces)', async () => {
  const data = sample(1200);
  for (const chunk of [1, 7, 251]) {
    const r = await loop(data, chunk);
    assert.equal(r.err, '', `chunk ${chunk}`);
    assert.deepEqual(fs.readFileSync(r.result!.path), data, `chunk ${chunk}`);
  }
});

test('YAPP: empty file and an exact multiple of the block size', async () => {
  for (const n of [0, 250, 500]) {
    const data = crypto.randomBytes(n);
    const r = await loop(data);
    assert.equal(r.err, '');
    assert.equal(fs.readFileSync(r.result!.path).length, n);
  }
});

test('YAPP: a plain (not YAPP-C) sender gets RF, and blocks without checksums', () => {
  const dir = tmp();
  const out: number[][] = [];
  let done: { path: string; checksums: boolean } | null = null;
  const rx = new YappReceiver(dir, { write: b => out.push([...b]), progress: () => {}, done: r => { done = r; }, failed: w => assert.fail(w) });
  const hdr = Buffer.from('old.txt\x0011\x00', 'latin1');
  rx.feed(Buffer.concat([Buffer.from([SOH, hdr.length]), hdr]));
  rx.feed(Buffer.from([STX, 11, ...Buffer.from('hello world')]));
  rx.feed(Buffer.from([ETX, 1, EOT, 1]));
  assert.deepEqual(out, [[ACK, 1], [ACK, 2], [ACK, 3], [ACK, 4]]);
  assert.equal(fs.readFileSync(done!.path, 'latin1'), 'hello world');
  assert.equal(done!.checksums, false);
});

test('YAPP: a bad checksum or a cancel stops it and leaves no file', () => {
  const dir = tmp();
  let why = '';
  const out: Buffer[] = [];
  const rx = new YappReceiver(dir, { write: b => out.push(b), progress: () => {}, done: () => assert.fail('done'), failed: w => { why = w; } });
  const hdr = Buffer.from(`x.bin\x003\x00${yappDate(new Date())}\x00`, 'latin1');
  rx.feed(Buffer.concat([Buffer.from([SOH, hdr.length]), hdr, Buffer.from([STX, 3, 1, 2, 3, 99])]));
  assert.match(why, /checksum/);
  assert.equal(out.at(-1)![0], CAN, 'the sender is told');
  assert.deepEqual(fs.readdirSync(dir), []);

  const rx2 = new YappReceiver(dir, { write: () => {}, progress: () => {}, done: () => assert.fail('done'), failed: w => { why = w; } });
  rx2.feed(Buffer.concat([Buffer.from([SOH, hdr.length]), hdr, Buffer.from([CAN, 4]), Buffer.from('stop')]));
  assert.match(why, /other side: stop/);
  assert.deepEqual(fs.readdirSync(dir), []);
});

test('YAPP: stopping our send tells the other side', async () => {
  const r = await loop(crypto.randomBytes(20000), 0, { stopAt: 3000 });
  assert.match(r.err, /user stop/);
  assert.match(r.failed, /user stop/);
});

test('YAPP: the sender waits through text before the answer, and reports a refusal', async () => {
  let text = '';
  const tx = new YappSender({ write: () => {}, queued: () => 0, text: b => { text += b.toString('latin1'); }, progress: () => {} }, 2000);
  const p = tx.send('a.bin', Buffer.alloc(10), new Date());
  tx.feed(Buffer.from('Start your YAPP upload now.\r\n', 'latin1'));
  tx.feed(Buffer.from([0x15, 4, ...Buffer.from('full')]));
  assert.match(await p, /refused by the other side: full/);
  assert.match(text, /Start your YAPP upload/);
});

test('YAPP: a name that is already there gets (1), (2)', () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'a.txt'), '');
  fs.writeFileSync(path.join(dir, 'a (1).txt'), '');
  assert.equal(freeName(dir, 'a.txt'), 'a (2).txt');
  assert.equal(freeName(dir, '../../etc/passwd'), 'passwd');
  assert.equal(freeName(dir, 'C:\\x\\y.bin'), 'y.bin');
});
