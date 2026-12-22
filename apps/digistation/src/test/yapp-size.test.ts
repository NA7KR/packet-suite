/**
 * File Name yapp-size.test.ts
 * DigiStation
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { YappReceiver, SOH, STX, ReceiveCallbacks } from '../main/yapp';

function header(name: string, size: number): Buffer {
  const payload = Buffer.from(`${name}\0${size || ''}\0`, 'latin1');   // no date -> not YAPP-C, no checksums
  return Buffer.concat([Buffer.from([SOH, payload.length & 0xff]), payload]);
}
function dataBlock(len: number): Buffer {
  return Buffer.concat([Buffer.from([STX, len & 0xff]), Buffer.alloc(len, 0x41)]);
}
function sink(): { cb: ReceiveCallbacks; failed: () => string | null } {
  let why: string | null = null;
  const cb: ReceiveCallbacks = { write: () => {}, progress: () => {}, done: () => {}, failed: w => { why = w; } };
  return { cb, failed: () => why };
}

test('YAPP receive: a declared size over the cap is refused before any file is opened', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yapp-size-'));
  try {
    const s = sink();
    const rx = new YappReceiver(dir, s.cb, 120_000, 100);   // 100-byte cap
    rx.feed(header('big.bin', 500));
    assert.match(s.failed() ?? '', /too large/);
    assert.deepEqual(fs.readdirSync(dir), []);   // nothing written
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('YAPP receive: a sender that lies about the size is stopped once the bytes pass the cap', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yapp-size-'));
  try {
    const s = sink();
    const rx = new YappReceiver(dir, s.cb, 120_000, 100);   // 100-byte cap
    rx.feed(header('sneaky.bin', 0));   // size unknown -> header passes
    rx.feed(dataBlock(60));             // 60 <= 100, fine
    assert.equal(s.failed(), null);
    rx.feed(dataBlock(60));             // 120 > 100, refused
    assert.match(s.failed() ?? '', /too large/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
