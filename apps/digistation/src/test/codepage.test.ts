/**
 * File Name codepage.test.ts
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
 * Purpose : Tests the DOS code pages 437 and 850, and how a message's character set is found.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { decodeBytes, encodeBytes, guessCharset, hasLineDrawing, type Charset } from '../shared/codepage';
import { wireLines } from '../shared/mailtext';
import { Session } from '../main/session';

const ALL = Array.from({ length: 256 }, (_, i) => String.fromCharCode(i)).join('');
// as G8MNY's bulletins arrive: a box drawn with CP437 / CP850 lines
const BOX = '(8 Bit ASCII graphics use code page 437 or 850, Terminal Font)\n \xda\xc4\xc4\xc4\xc4\xbf\n \xb3 R1 \xb3\n \xc0\xc4\xc4\xc4\xc4\xd9\n';

test('code pages: every byte goes to a letter of its own and back', () => {
  for (const cs of ['latin1', 'cp437', 'cp850'] as Charset[]) {
    const t = decodeBytes(ALL, cs);
    assert.equal(t.length, 256, cs);
    assert.equal(new Set(t).size, 256, cs);
    assert.equal(encodeBytes(t, cs), ALL, cs);
  }
});

test('code pages: lines are the same in both, letters are not', () => {
  for (const cs of ['cp437', 'cp850'] as Charset[]) assert.match(decodeBytes(BOX, cs), / ┌────┐\n │ R1 │\n └────┘\n/);
  assert.equal(decodeBytes('\xe0\x9b\x9c', 'cp437'), 'α¢£');
  assert.equal(decodeBytes('\xe0\x9b\x9c', 'cp850'), 'Óø£');
  assert.equal(decodeBytes('already ─ real', 'cp437'), 'already ─ real');
});

test('code pages: the character set of a message is found', () => {
  assert.equal(guessCharset(BOX), 'cp437');
  assert.equal(guessCharset(BOX.replace('437 or ', '')), 'cp850');
  assert.equal(guessCharset(BOX.replace(/^.*\n/, ''), 'cp850'), 'cp850');
  assert.equal(guessCharset(BOX, 'utf8'), 'cp437');
  assert.equal(guessCharset(Buffer.from('Zoë, 73 €').toString('latin1')), 'utf8');
  assert.equal(guessCharset('Gr\xfc\xdfe aus K\xf6ln'), 'latin1');
  assert.equal(guessCharset('Gr\x81\xe1e', 'cp850'), 'cp850');
  assert.equal(guessCharset('plain'), 'latin1');
  assert.ok(!hasLineDrawing('10 m\xb3 and 20 m\xb3 and 30 m\xb3\n\xc4rger, \xc4pfel'));
});

test('code pages: what is sent', () => {
  assert.deepEqual(wireLines('┌─┐ é “x” €', 'cp437'), ['┌─┐ é "x" EUR']);
  assert.deepEqual(wireLines('┌─┐ é'), ['??? é']);
  assert.equal(encodeBytes('┌é漢', 'cp437'), '\xda\x82?');
  assert.equal(encodeBytes('é', 'utf8'), '\xc3\xa9');
});

test('code pages: terminal shows and sends in the connection\'s character set', () => {
  const shown: string[] = [], out: Buffer[] = [];
  const s = new Session('t', { id: 'p', name: 'test', kind: 'telnet', charset: 'cp437', eol: 'CR' } as never,
    () => ({ logSessions: false, auto7plus: true }) as never, {} as never, e => { if (e.type === 'data') shown.push(e.text ?? ''); }, () => undefined, () => '.');
  const inner = s as unknown as { stream: { push(b: Buffer): void }; transport: unknown };
  inner.stream.push(Buffer.from(' \xda\xc4\xbf\r\n', 'latin1'));
  assert.equal(shown.join('').trim(), '┌─┐');
  inner.transport = { write: (b: Buffer) => out.push(b) };
  s.send('é─');
  assert.deepEqual([...Buffer.concat(out)], [0x82, 0xc4, 13]);
});
