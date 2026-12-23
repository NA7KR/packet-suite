/**
 * File Name sessiontext.test.ts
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
 * Purpose : Tests the terminal text of a connection when letters and colour codes are cut in two.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { Session } from '../main/session';

/** A session's own text path, without a connection: what comes in, and what the terminal shows. */
function terminal(charset: 'utf8' | 'latin1') {
  const shown: string[] = [];
  const s = new Session('t', { id: 'p', name: 'test', kind: 'telnet', charset, eol: 'CR' } as never,
    () => ({ logSessions: false, auto7plus: true }) as never, {} as never, e => { if (e.type === 'data') shown.push(e.text ?? ''); }, () => undefined, () => '.');
  const push = (b: Buffer) => (s as unknown as { stream: { push(b: Buffer): void } }).stream.push(b);
  return { push, text: () => shown.join('') };
}

test('terminal: a UTF-8 letter cut in two between packets stays whole', () => {
  const t = terminal('utf8');
  for (const b of Buffer.from('Zoë, 73 €')) t.push(Buffer.from([b]));
  assert.equal(t.text(), 'Zoë, 73 €');
});

test('terminal: a colour code cut in two leaves nothing behind', () => {
  for (const charset of ['utf8', 'latin1'] as const) {
    const t = terminal(charset);
    for (const b of Buffer.from('a\x1b[1;31mred\x1b[0m!')) t.push(Buffer.from([b]));
    assert.equal(t.text(), 'ared!', charset);
  }
});
