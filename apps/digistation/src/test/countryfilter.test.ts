/**
 * File Name countryfilter.test.ts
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
 * Purpose : Tests the cluster window's country filters.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseSpotLine, enrich, spotCountries } from '../main/dxc/spots';
import { countryFilterOk, cleanCountryList, countryFilterLabel, searchCountries } from '../shared/countryfilter';

const NOW = Date.UTC(2026, 11, 1, 20, 30);
const spot = (spotter: string, call: string) => enrich(parseSpotLine(`DX de ${spotter}:  14074.0  ${call}  FT8 -10 dB  2018Z`, NOW)!, []);
const none = { spotter: [] as string[], dx: [] as string[] };

test('spotter country filter uses the same lookup as the spotter flag', () => {
  const us = spot('W1AW', '3D2AG'), ve = spot('VE3XYZ', '3D2AG'), kh6 = spot('KH6ABC', '3D2AG'), skim = spot('K7EK-#', 'JA1ABC');
  assert.equal(us.spotterCountry, 'United States'); assert.equal(us.spotterFlag, 'us');
  assert.equal(skim.spotterCountry, 'United States', 'skimmer -# suffix');
  const f = { ...none, spotter: ['United States'] };
  assert.ok(countryFilterOk(f, us));
  assert.ok(countryFilterOk(f, skim));
  assert.ok(!countryFilterOk(f, ve), 'Canada is not the USA');
  assert.equal(kh6.spotterCountry, 'Hawaii');
  assert.ok(!countryFilterOk(f, kh6), 'Hawaii is its own DXCC country, with its own flag');
  // every spot's spotter country name is in the dropdown list, so it can be chosen
  const names = new Set(spotCountries().map(c => c.name));
  for (const s of [us, ve, kh6, skim]) assert.ok(names.has(s.spotterCountry), s.spotterCountry);
});

test('DX country filter, several countries, and both filters together', () => {
  const fiji = spot('W1AW', '3D2AG'), rotuma = spot('W1AW', '3D2R'), ja = spot('DL1ABC', 'JA1ABC'), pfiji = spot('DL1ABC', '3D2/K1ABC');
  assert.equal(fiji.country, 'Fiji');
  assert.equal(pfiji.country, 'Fiji', 'portable in Fiji');
  assert.ok(countryFilterOk({ ...none, dx: ['Fiji'] }, fiji));
  assert.ok(countryFilterOk({ ...none, dx: ['Fiji'] }, pfiji));
  assert.ok(!countryFilterOk({ ...none, dx: ['Fiji'] }, ja));
  assert.ok(countryFilterOk({ ...none, dx: ['Fiji', 'Japan'] }, ja), 'one or more');
  const both = { spotter: ['United States'], dx: ['Fiji'] };
  assert.ok(countryFilterOk(both, fiji));
  assert.ok(!countryFilterOk(both, pfiji), 'Fiji, but spotted from Germany');
  assert.ok(!countryFilterOk(both, ja));
  assert.ok(rotuma.country !== '' && countryFilterOk(none, rotuma), 'no filter: everything');
  // unknown country only passes an empty filter
  const odd = { country: '', spotterCountry: '' };
  assert.ok(countryFilterOk(none, odd));
  assert.ok(!countryFilterOk({ ...none, dx: ['Fiji'] }, odd));
  assert.ok(!countryFilterOk({ ...none, spotter: ['United States'] }, odd));
});

test('country list for the dropdowns comes from cty.dat, WAE-only names included', () => {
  const list = spotCountries();
  assert.ok(list.length >= 340, `${list.length} countries`);
  assert.equal(new Set(list.map(c => c.name)).size, list.length, 'no name twice');
  const names = list.map(c => c.name);
  for (const n of ['United States', 'Fiji', 'Canada', 'Sicily', 'European Turkey']) assert.ok(names.includes(n), n);
  assert.deepEqual([...names].sort((a, b) => a.localeCompare(b)), names, 'sorted');
  assert.equal(spot('W1AW', 'IT9ABC').country, 'Sicily', 'a WAE-only country a spot can show is in the list');
});

test('dropdown search, label and saved setting', () => {
  const list = spotCountries();
  assert.equal(searchCountries(list, 'fij')[0].name, 'Fiji');
  assert.equal(searchCountries(list, '3d2')[0].name, 'Fiji', 'by prefix');
  assert.ok(searchCountries(list, 'united').some(c => c.name === 'United States'));
  assert.equal(searchCountries(list, '').length, list.length);
  const chosenFirst = searchCountries(list, '', ['Japan', 'Fiji']);
  assert.deepEqual(chosenFirst.slice(0, 2).map(c => c.name), ['Fiji', 'Japan']);
  assert.equal(countryFilterLabel([]), 'All countries');
  assert.equal(countryFilterLabel(['Fiji']), 'Fiji');
  assert.equal(countryFilterLabel(['Fiji', 'Japan']), 'Fiji, Japan');
  assert.equal(countryFilterLabel(['Fiji', 'Japan', 'Canada']), '3 countries');
  assert.deepEqual(cleanCountryList(null), []);
  assert.deepEqual(cleanCountryList('Fiji'), []);
  assert.deepEqual(cleanCountryList([' Fiji', 'Fiji', '', 3, 'Japan']), ['Fiji', 'Japan']);
});
