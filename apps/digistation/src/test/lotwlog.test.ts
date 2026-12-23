/**
 * File Name lotwlog.test.ts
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
 * Purpose : Tests the LoTW log and worked before.
 *
 * Reading the LoTW report and ADIF logs for worked before and confirmed. No network.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const REPORT = `ARRL Logbook of the World Status Report
<PROGRAMID:4>LoTW
<EOH>
<APP_LoTW_OWNCALL:5>N0CAL
<CALL:4>W1AW
<BAND:3>20M
<MODE:3>FT8
<QSL_RCVD:1>Y
<STATE:2>CT
<eor>
<CALL:5>G4ABC
<BAND:3>40M
<MODE:4>MFSK
<SUBMODE:3>FT4
<QSL_RCVD:1>N
<eor>
<CALL:5>K1ABC
<FREQ:9>14.074500
<MODE:3>FT8
<COMMENT:13>hello <there>
<eor>
`;

test('ADIF: field lengths are honoured, FT4 counts as FT4, band from the frequency', async () => {
  const { parseAdif, logQso } = await import('../main/lotwlog');
  const r = parseAdif(REPORT);
  assert.equal(r.length, 3);
  assert.equal(r[2].COMMENT, 'hello <there>');
  assert.deepEqual(r.map(x => logQso(x, true)), [
    { call: 'W1AW', band: '20m', mode: 'FT8', confirmed: true, state: 'CT', grid: undefined },
    { call: 'G4ABC', band: '40m', mode: 'FT4', confirmed: false, state: undefined, grid: undefined },
    { call: 'K1ABC', band: '20m', mode: 'FT8', confirmed: false, state: undefined, grid: undefined },
  ]);
});

test('LoTW download: the whole log once, then only what is new, merged; a refused login keeps the copy', async t => {
  const queries: string[] = [];
  let reply = (q: URLSearchParams): string => q.get('qso_qsorxsince') === '1900-01-01' ? REPORT
    : q.get('qso_qsl') === 'yes'
      ? '<EOH>\n<CALL:5>G4ABC <BAND:3>40M <MODE:4>MFSK <SUBMODE:3>FT4 <QSL_RCVD:1>Y <eor>\n'   // confirmed since
      : '<EOH>\n<CALL:5>JA1XY <BAND:3>20M <MODE:3>FT8 <QSL_RCVD:1>N <eor>\n';                     // a new QSO
  const srv = http.createServer((q, r) => { queries.push(q.url ?? ''); r.end(reply(new URL(q.url ?? '', 'http://x').searchParams)); }).listen(0, '127.0.0.1');
  t.after(() => srv.close());
  await new Promise(r => srv.once('listening', r));
  process.env.DIGISTATION_LOTW_REPORT = `http://127.0.0.1:${(srv.address() as import('node:net').AddressInfo).port}/lotwreport.adi`;
  // the module reads the address when it loads: load it fresh with the variable set
  delete require.cache[require.resolve('../main/lotwlog')];
  const { downloadLotwLog, parseAdif, logQso } = require('../main/lotwlog') as typeof import('../main/lotwlog');
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'lotw-')), 'my.adi');
  assert.equal(await downloadLotwLog('N0CAL', 'secret', file), 3);
  assert.equal(queries.length, 1);
  assert.match(queries[0], /login=N0CAL/); assert.match(queries[0], /qso_qsl=no/); assert.match(queries[0], /qso_qsldetail=yes/);
  assert.equal(await downloadLotwLog('N0CAL', 'secret', file), 4);   // only what is new: two short questions
  assert.equal(queries.length, 3);
  assert.doesNotMatch(queries[1] + queries[2], /1900-01-01/);
  assert.match(queries[2], /qso_qslsince=\d{4}-\d\d-\d\d/);
  const q = parseAdif(fs.readFileSync(file, 'utf8')).map(r => logQso(r, true)!);
  assert.equal(q.find(x => x.call === 'G4ABC')?.confirmed, true);     // the old QSO, now confirmed
  assert.ok(q.some(x => x.call === 'JA1XY'));
  const kept = fs.readFileSync(file, 'utf8');
  reply = () => '<html>Username/password incorrect</html>';
  await assert.rejects(downloadLotwLog('N0CAL', 'wrong', file), /did not accept/);
  assert.equal(fs.readFileSync(file, 'utf8'), kept);
});

test('a logger\'s ADIF: confirmed only by LoTW, not by a paper QSL', async () => {
  const { logQso } = await import('../main/lotwlog');
  assert.equal(logQso({ CALL: 'W1AW', BAND: '20M', MODE: 'FT8', QSL_RCVD: 'Y' })?.confirmed, false);
  assert.equal(logQso({ CALL: 'W1AW', BAND: '20M', MODE: 'FT8', LOTW_QSL_RCVD: 'Y' })?.confirmed, true);
});
