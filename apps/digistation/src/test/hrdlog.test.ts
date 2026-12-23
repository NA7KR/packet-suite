/**
 * File Name hrdlog.test.ts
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
 * Purpose : Tests reading HRD Logbook.
 *
 * Reading an HRD Logbook SQLite file, built here as HRD lays it out. No HRD needed.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { findHrdSqlite, HrdLog, readHrdSqlite } from '../main/hrdlog';
import { B4Index } from '../main/b4index';
import { countryOf, usPlace } from '../main/country';

/** A small HRD logbook. */
function makeLog(dir: string) {
  const file = path.join(dir, 'HRDLLC', 'HRD Logbook', 'MyLog.db');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`CREATE TABLE TABLE_HRD_CONTACTS_V01 (COL_PRIMARY_KEY INTEGER PRIMARY KEY, COL_CALL TEXT, COL_BAND TEXT, COL_FREQ INTEGER,
    COL_MODE TEXT, COL_SUBMODE TEXT, COL_QSL_RCVD TEXT, COL_LOTW_QSL_RCVD TEXT, COL_STATE TEXT, COL_GRIDSQUARE TEXT)`);
  db.exec('CREATE TABLE TABLE_HRD_OTHER (x)');
  const add = db.prepare('INSERT INTO TABLE_HRD_CONTACTS_V01 (COL_CALL, COL_BAND, COL_FREQ, COL_MODE, COL_SUBMODE, COL_QSL_RCVD, COL_LOTW_QSL_RCVD, COL_STATE, COL_GRIDSQUARE) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
  add.run('W1AW', '20m', 14074000, 'FT8', null, 'N', 'Y', 'CT', 'FN31');
  add.run('W1AW', '20m', 14075000, 'FT8', null, 'N', 'Y', 'CT', 'FN31');      // the same again: read once
  add.run('G4ABC', '40m', 7047500, 'MFSK', 'FT4', 'Y', 'N', null, 'IO91');   // a paper QSL is not LoTW
  add.run('K1ABC', null, 21074000, 'FT8', null, null, null, null, null);     // no band: from the frequency in Hz
  db.close();
  return file;
}

test('HRD SQLite logbook: QSOs by call, band and mode; LoTW confirmations; the table found by itself', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hrdlog-'));
  const file = makeLog(dir);
  const r = readHrdSqlite(file);
  assert.equal(r.table, 'TABLE_HRD_CONTACTS_V01');
  assert.deepEqual(r.qsos, [
    { call: 'W1AW', band: '20m', mode: 'FT8', confirmed: true, state: 'CT', grid: 'FN31' },
    { call: 'G4ABC', band: '40m', mode: 'FT4', confirmed: false, state: undefined, grid: 'IO91' },
    { call: 'K1ABC', band: '15m', mode: 'FT8', confirmed: false, state: undefined, grid: undefined },
  ]);
  // through the reader the core uses, and the file found under %APPDATA%\HRDLLC
  assert.deepEqual(findHrdSqlite(dir), [file]);
  assert.equal((await new HrdLog().poll({ kind: 'sqlite', file }))?.qsos.length, 3);
  assert.throws(() => readHrdSqlite(path.join(dir, 'none.db')), /no logbook file/);
  assert.throws(() => readHrdSqlite(file, 'TABLE_HRD_OTHER'), /not an HRD log/);
});

test('HRD logbook polled: nothing read when unchanged, only new QSOs when added, all again after an edit', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hrdpoll-'));
  const file = makeLog(dir);
  const log = new HrdLog();
  const first = await log.poll({ kind: 'sqlite', file });
  assert.equal(first?.full, true); assert.equal(first?.qsos.length, 3);
  assert.equal(await log.poll({ kind: 'sqlite', file }), null);
  const db = new DatabaseSync(file);
  db.prepare('INSERT INTO TABLE_HRD_CONTACTS_V01 (COL_CALL, COL_BAND, COL_MODE) VALUES (?, ?, ?)').run('JA1XYZ', '20m', 'FT8');
  db.close();
  const added = await log.poll({ kind: 'sqlite', file });
  assert.equal(added?.full, false);
  assert.deepEqual(added?.qsos.map(q => q.call), ['JA1XYZ']);
  const db2 = new DatabaseSync(file);
  db2.exec("UPDATE TABLE_HRD_CONTACTS_V01 SET COL_LOTW_QSL_RCVD = 'Y' WHERE COL_CALL = 'G4ABC'");
  db2.close();
  const edited = await log.poll({ kind: 'sqlite', file });
  assert.equal(edited?.full, true);
  assert.equal(edited?.qsos.find(q => q.call === 'G4ABC')?.confirmed, true);
});

test('50,000 QSOs: built in slices (nothing else waits long), and 50 decodes looked up in well under a millisecond', async () => {
  const pre = ['W', 'K', 'G', 'DL', 'JA', 'VK', 'F', 'EA', 'PY', 'VE'];
  const qsos = Array.from({ length: 50_000 }, (_, i) => ({
    call: `${pre[i % 10]}${i}X`,
    band: ['20m', '40m', '15m'][i % 3], mode: i % 2 ? 'FT8' : 'FT4', confirmed: i % 4 === 0, grid: 'FN31',
  }));
  const index = new B4Index(c => countryOf(c), (c, g) => usPlace(c, g));
  let longest = 0, last = performance.now(), ticking = true;
  const tick = () => { const now = performance.now(); longest = Math.max(longest, now - last); last = now; if (ticking) setImmediate(tick); };
  setImmediate(tick);
  await index.replace('hrd', qsos);
  ticking = false;
  assert.ok(longest < 150, `the longest wait for other work was ${longest.toFixed(0)} ms`);
  const t0 = performance.now();
  for (let i = 0; i < 50; i++) index.level('call', qsos[i * 7].call, qsos[i * 7].band, qsos[i * 7].mode);
  assert.ok(performance.now() - t0 < 1, '50 lookups');
  assert.equal(index.level('call', qsos[0].call, '20m', 'FT4'), 2);
  assert.equal(index.level('call', qsos[0].call, '20m', 'FT8'), 0);   // another mode
  assert.equal(index.level('call', qsos[0].call, '40m', 'FT4'), 0);   // another band
  index.add('own', [{ call: 'ZL1AAA', band: '20m', mode: 'FT8', confirmed: false }]);
  assert.equal(index.level('call', 'ZL1AAA', '20m', 'FT8'), 1);       // a QSO just logged counts at once
  assert.equal(index.level('ctry', 'New Zealand', '20m', 'FT8'), 1);
});
