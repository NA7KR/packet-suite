/**
 * File Name linklog.test.ts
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
 * Purpose : Which link closes are worth a line in the log.
 *
 * Neighbour link logging: a link that closes normally (idle close, DISC from either side) and opens
 * again is not news; a link that is lost (no answer, retries used up, busy, FRMR) is.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { linkLost } from '../netrom/netrom';

test('normal closes are not a lost link', () => {
  for (const r of ['disconnected', 'K7EK-6 disconnected', 'K7EK-6 disconnected (DM)', 'disconnected (no answer to DISC)',
    'dropped by NA7KR', 'port removed', 'aborted', undefined]) {
    assert.equal(linkLost(r), false, String(r));
  }
});

test('failures are a lost link', () => {
  for (const r of ['no answer from K7EK-6', 'link to K7EK-6 failed (retry count exceeded)', 'K7EK-6 busy (DM)',
    'K7EK-6 rejected a frame (FRMR)']) {
    assert.equal(linkLost(r), true, r);
  }
});
