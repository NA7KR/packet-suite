/**
 * File Name http-cookie.test.ts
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
 * Purpose : Tests reading a cookie.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseCookie } from '../main/http-cookie';

test('reads a named cookie and leaves others alone', () => {
  assert.equal(parseCookie('a=1; pt_session=abc; b=2', 'pt_session'), 'abc');
  assert.equal(parseCookie('pt_session=abc', 'other'), undefined);
  assert.equal(parseCookie(undefined, 'pt_session'), undefined);
  assert.equal(parseCookie('', 'pt_session'), undefined);
});

test('a value with = is kept whole, and %xx is decoded', () => {
  assert.equal(parseCookie('pt_session=a=b=c', 'pt_session'), 'a=b=c');
  assert.equal(parseCookie('pt_session=a%20b', 'pt_session'), 'a b');
});

test('a malformed percent-escape does not throw (the crash in the review)', () => {
  // GET /ws with Cookie: pt_session=%  used to reach decodeURIComponent and throw "URI malformed"
  assert.doesNotThrow(() => parseCookie('pt_session=%', 'pt_session'));
  assert.equal(parseCookie('pt_session=%', 'pt_session'), '%');
  assert.equal(parseCookie('pt_session=%E0%A4%A', 'pt_session'), '%E0%A4%A');
});
