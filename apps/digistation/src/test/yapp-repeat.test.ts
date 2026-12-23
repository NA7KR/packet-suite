/**
 * File Name yapp-repeat.test.ts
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
 * Purpose : Tests that a repeated YAPP message does no harm.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { YappReceiver, SOH, STX, ETX, EOT } from '../main/yapp';

test('a repeated end-of-file packet does not throw and the file arrives once (review #9)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yapp-test-'));
  try {
    const done: { name: string; size: number }[] = [];
    let failed = '';
    const rx = new YappReceiver(dir, {
      write: () => {},
      progress: () => {},
      done: r => done.push({ name: r.name, size: r.size }),
      failed: (why: string) => { failed = why; },
    });

    const body = Buffer.from('hello');
    const header = Buffer.from('t.bin\x005\x00', 'latin1'); // name \0 size \0 (no date -> no checksums)
    const frame = (ctrl: number, payload = Buffer.alloc(0)) =>
      Buffer.concat([Buffer.from([ctrl, payload.length & 0xff]), payload]);

    assert.doesNotThrow(() => {
      rx.feed(frame(SOH, header));
      rx.feed(frame(STX, body));
      rx.feed(frame(ETX));   // first end-of-file: saves the file
      rx.feed(frame(ETX));   // repeat (its AF was lost): must only re-ACK, not closeSync(null)
      rx.feed(frame(EOT));   // end of transfer
    });

    assert.equal(failed, '', 'the transfer should not fail');
    assert.equal(done.length, 1, 'done fires exactly once');
    assert.equal(done[0].size, 5);
    assert.equal(fs.readFileSync(path.join(dir, 't.bin')).toString(), 'hello');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
