import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { lzhufDecode, lzhufEncode, LzhufError } from '../lzhuf';

const fx = (n: string) => fs.readFileSync(path.join(__dirname, '..', '..', 'test-fixtures', n));

test('decodes the reference FBB BINMAIL to ASCMAIL', () => {
  const out = lzhufDecode(fx('BINMAIL'), 0);
  assert.deepEqual(out, fx('ASCMAIL'));
});

test('encodes ASCMAIL byte-identical to the reference LZHUF', () => {
  assert.deepEqual(lzhufEncode(fx('ASCMAIL'), 0), fx('BINMAIL'));
});

test('version 1 round trip with CRC', () => {
  for (const s of ['', 'a', 'Hello world\r\n'.repeat(500), fx('ASCMAIL').toString('latin1')]) {
    const enc = lzhufEncode(Buffer.from(s, 'latin1'), 1);
    assert.equal(lzhufDecode(enc, 1).toString('latin1'), s);
  }
  const rnd = Buffer.alloc(30000);
  for (let i = 0; i < rnd.length; i++) rnd[i] = (i * 7919 + (i >> 3) * 31) & 0xff;
  assert.deepEqual(lzhufDecode(lzhufEncode(rnd, 1), 1), rnd);
});

test('version 1 rejects a corrupted stream', () => {
  const enc = lzhufEncode(Buffer.from('some message text\r\n'.repeat(20)), 1);
  enc[10] ^= 0x55;
  assert.throws(() => lzhufDecode(enc, 1), LzhufError);
});
