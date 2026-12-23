/**
 * File Name make-counties.js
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
 * Part of : Scripts – Build
 * Purpose : Makes the table of ZIP codes and counties.
 *
 * Makes src/main/data/counties.dat, the ZIP code to US county table, from two public files of the US Census Bureau
 * (public domain). Only needed when the Census Bureau publishes new ones:
 *   https://www2.census.gov/geo/docs/maps-data/data/rel2020/zcta520/tab20_zcta520_county20_natl.txt
 *   https://www2.census.gov/geo/docs/reference/codes2020/national_county2020.txt
 * Usage: node scripts/make-counties.js <zcta file> <county file>
 *
 * One line per county: state|name|ZIP codes. A ZIP code goes to the county with most of its land, once for each state
 * it touches (the licence's own state decides between them). 50 states only: the county awards count no others.
 */
const fs = require('fs'), path = require('path');
const [zcta, national] = process.argv.slice(2);
const rows = f => fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/).filter(Boolean).map(l => l.split('|'));
const NOT_STATES = new Set(['AS', 'DC', 'GU', 'MP', 'PR', 'UM', 'VI']);
const SUFFIX = / (County|Parish|City and Borough|Borough|Census Area|Municipality)$/;

const counties = new Map();
for (const [st, sfp, cfp, , name] of rows(national).slice(1)) {
  if (!NOT_STATES.has(st)) counties.set(sfp + cfp, { st, full: name, name: name.replace(SUFFIX, '').replace(/ city$/, ''), zips: [] });
}
// an independent city with the same name as a county of its state: "Baltimore City"
const all = [...counties.values()];
for (const a of all) {
  if (/ city$/.test(a.full) && all.some(b => b !== a && b.st === a.st && b.name === a.name)) a.name += ' City';
}
const best = new Map();
for (const r of rows(zcta).slice(1)) {
  const c = counties.get(r[9]);
  if (!r[1] || !c) continue;
  const k = r[1] + c.st, area = Number(r[16]) + Number(r[17]) / 1e6; // water only decides where there is no land
  if (!best.has(k) || best.get(k).area < area) best.set(k, { zip: r[1], c, area });
}
for (const b of best.values()) b.c.zips.push(b.zip);
const out = all.sort((a, b) => (a.st + a.name < b.st + b.name ? -1 : 1)).map(c => `${c.st}|${c.name}|${c.zips.sort().join(' ')}`);
const dir = path.join(__dirname, '..', 'src', 'main', 'data');
fs.mkdirSync(dir, { recursive: true });
fs.writeFileSync(path.join(dir, 'counties.dat'), out.join('\n') + '\n');
console.log(`${out.length} counties, ${best.size} ZIP codes`);
