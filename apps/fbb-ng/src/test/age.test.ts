/**
 * File Name age.test.ts
 * NA7KR Packet Suite - FBB-NG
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
 * Purpose : How old a message is, for the filter and the clean-up.
 *
 * Message age: the original date from R: lines, the "older than N days" filter condition,
 * and housekeeping counting lifetimes from arrival (default) or from the original date.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { originDate, ruleMatches, filterMessage, MsgRule } from '../msgfilter';
import { ageFrom } from '../housekeeping';
import { defaultConfig } from '../config';

const headers = [
  'R:261124/2239Z @:NA7KR.#WOR.OR.USA.NOAM #:511 [Salem, OR] FBB-NG0.1 $:511_NA7KR',
  'R:261120/0915Z 40044@N2MH4.#SENC.NC.USA.NOAM LinBPQ6.0.24',
  'R:261019/1803Z @:K7EK.#WKY.KY.USA.NOAM',
].join('\n');
const now = Date.UTC(2026, 10, 25, 12, 0); // 25 Nov 2026
const facts = { type: 'B', from: 'W1AW', to: 'WW', at: 'WW', subject: 'Old news', body: 'x', headers, now };
const rule = (o: Partial<MsgRule>): MsgRule => ({ enabled: true, name: 'stale', type: '', from: '', to: '', at: '', subject: '', text: '', action: 'hold', ...o });

test('the original date is the earliest R: line', () => {
  assert.equal(originDate(headers), Date.UTC(2026, 9, 19, 18, 3));
  assert.equal(originDate('no R lines here'), null);
  assert.equal(originDate('R:261399/2599Z bad date'), null);
});

test('"older than N days" matches stale mail only, and an age-only rule is a real rule', () => {
  assert.equal(ruleMatches(rule({ olderThanDays: 30 }), facts), true, '37 days old > 30');
  assert.equal(ruleMatches(rule({ olderThanDays: 40 }), facts), false, '37 days old < 40');
  assert.equal(ruleMatches(rule({ olderThanDays: 30, type: 'P' }), facts), false, 'other fields still have to match');
  assert.equal(ruleMatches(rule({ olderThanDays: 30 }), { ...facts, headers: '' }), false, 'no R: lines: age unknown, no match');
  assert.equal(ruleMatches(rule({ olderThanDays: 0 }), facts), false, '0 = any age, and a rule with nothing filled in never matches');
  assert.deepEqual(filterMessage({ rules: [rule({ olderThanDays: 30, action: 'hold' })], program: '' }, facts, '.').status, 'H');
});

test('nothing changes by default: no rules, and lifetimes count from arrival', () => {
  const cfg = defaultConfig();
  assert.equal(cfg.housekeeping.expireFrom, 'received');
  assert.deepEqual(cfg.messageFilter.rules, []);
  const m = { received: now - 2 * 86_400_000, headers };
  assert.equal(ageFrom(m, cfg.housekeeping.expireFrom), m.received);
  assert.equal(ageFrom(m, undefined), m.received);
  assert.equal(ageFrom(m, 'origin'), Date.UTC(2026, 9, 19, 18, 3));
  assert.equal(ageFrom({ received: 5, headers: '' }, 'origin'), 5, 'no R: lines: arrival time');
});
