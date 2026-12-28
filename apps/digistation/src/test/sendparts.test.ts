/**
 * File Name sendparts.test.ts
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
 * Purpose : Tests sending a 7PLUS file a few parts at a time: chosen parts, the pause, Stop and a lost link.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Session } from '../main/session';
import { decode7plus, encode7plus, parseAllParts } from '../main/sevenplus';
import { parsePartList, partListText } from '../shared/partlist';
import type { SessionEvent } from '../shared/types';

const DATA = Buffer.from(Array.from({ length: 3000 }, (_, i) => (i * 37) & 255));   // 5 parts of 10 lines
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sendparts-'));
const file = path.join(dir, 'photo.jpg');
fs.writeFileSync(file, DATA);
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

/** A connected session whose link only keeps what is written. */
function session() {
  const events: SessionEvent[] = [];
  const out: Buffer[] = [];
  const s = new Session('t', { id: 'p', name: 'test', kind: 'telnet', charset: 'latin1', eol: 'LF' } as never,
    () => ({ mycall: 'N0CALL', linesPerPart: 10 }) as never, {} as never, e => events.push(e), () => undefined, () => dir);
  const link = { write: (b: Buffer) => { out.push(b); }, queued: () => 0, close: () => undefined };
  (s as unknown as { transport: unknown }).transport = link;
  const text = () => Buffer.concat(out).toString('latin1');
  const parts = () => parseAllParts(text()).map(p => p.header.part);
  const said = () => events.filter(e => e.type === 'system').map(e => (e as { text: string }).text).join('\n');
  /** Waits until the session stands still between parts. */
  const paused = async () => {
    for (let i = 0; i < 200; i++) {
      const last = events.filter(e => e.type === 'paused').at(-1) as { on: boolean } | undefined;
      if (last?.on) return;
      await new Promise(r => setTimeout(r, 5));
    }
    assert.fail('it did not pause');
  };
  return { s, text, parts, said, paused };
}

test('part list: what the user can type', () => {
  assert.deepEqual(parsePartList('', 3), [1, 2, 3]);
  assert.deepEqual(parsePartList(' 1 - 2 ', 5), [1, 2]);
  assert.deepEqual(parsePartList('5, 1-2 2', 5), [1, 2, 5]);
  assert.deepEqual(parsePartList('3-', 5), [3, 4, 5]);
  for (const bad of ['0', '2-1', 'x', '-2', '1.5', '6', '1-6', '6-', '1-99999']) assert.throws(() => parsePartList(bad, 5), /part/, bad);
  assert.equal(partListText([1, 2, 3, 5, 7, 8]), '1-3, 5, 7-8');
  assert.deepEqual(parsePartList(partListText([1, 2, 5]), 5), [1, 2, 5]);
});

test('send 7PLUS: without a choice every part goes', async () => {
  const t = session();
  await t.s.send7plus(file, {});
  assert.deepEqual(t.parts(), [1, 2, 3, 4, 5]);
  assert.match(t.said(), /photo\.jpg sent\./);
});

test('send 7PLUS: chosen parts keep their numbers, and two sends make the whole file', async () => {
  const a = session(), b = session();
  await a.s.send7plus(file, { parts: '1-2', head: 'SP N0CALL\n%P/%Q', foot: '/EX' });
  await b.s.send7plus(file, { parts: '3-5' });
  assert.deepEqual(a.parts(), [1, 2]);
  assert.match(a.text(), /^SP N0CALL\n1\/5\n/);
  assert.deepEqual(b.parts(), [3, 4, 5]);
  const r = decode7plus(parseAllParts(a.text() + b.text()));
  assert.ok(r.ok);
  assert.deepEqual(r.data, DATA);
});

test('7PLUS: parts made on two days from a file with another date still join', () => {
  const x = encode7plus('photo.jpg', DATA, 10, new Date(2026, 0, 1)), y = encode7plus('photo.jpg', DATA, 10, new Date(2026, 5, 1));
  const r = decode7plus(parseAllParts([...x.parts.slice(0, 2), ...y.parts.slice(2)].map(p => p.lines.join('\n')).join('\n')));
  assert.ok(r.ok);
  assert.deepEqual(r.data, DATA);
});

test('send 7PLUS: waits after every two parts until Continue', async () => {
  const t = session();
  const done = t.s.send7plus(file, { pauseEvery: 2 });
  await t.paused();
  assert.deepEqual(t.parts(), [1, 2]);
  // nothing else may go between the parts, but the user can type
  await t.s.send7plus(file, {});
  await t.s.sendYapp(file);
  await t.s.sendTextFile(file, '', '');
  assert.deepEqual(t.parts(), [1, 2]);
  t.s.send('LM');
  assert.match(t.text(), /LM\n$/);
  // not while mail uses the connection
  t.s.tap = () => undefined;
  t.s.continueSending();
  await new Promise(r => setTimeout(r, 20));
  assert.deepEqual(t.parts(), [1, 2]);
  t.s.tap = null;
  t.s.continueSending();
  await new Promise(r => setTimeout(r, 0));
  await t.paused();
  assert.deepEqual(t.parts(), [1, 2, 3, 4]);
  t.s.continueSending();
  await done;
  assert.deepEqual(t.parts(), [1, 2, 3, 4, 5]);   // no pause after the last
});

test('send 7PLUS: Stop and Disconnect end the wait and name the parts that did not go', async () => {
  for (const end of ['stopSending', 'close'] as const) {
    const t = session();
    const done = t.s.send7plus(file, { pauseEvery: 2 });
    await t.paused();
    t.s[end]();
    await done;
    assert.deepEqual(t.parts(), [1, 2], end);
    assert.match(t.said(), /Not sent: parts 3-5 of 5/, end);
    // and it can be used again
    await t.s.send7plus(file, { parts: '3-5' });
    assert.deepEqual(t.parts(), [1, 2, 3, 4, 5], end);
  }
});

test('send 7PLUS: a part that is not there is refused before anything goes', async () => {
  const t = session();
  await assert.rejects(t.s.send7plus(file, { parts: '6' }), /no part 6/);
  assert.equal(t.text(), '');
  await t.s.send7plus(file, { parts: '5' });
  assert.deepEqual(t.parts(), [5]);
});
