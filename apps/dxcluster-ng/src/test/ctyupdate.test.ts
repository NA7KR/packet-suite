/**
 * File Name ctyupdate.test.ts
 * NA7KR Packet Suite - DXCluster-NG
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
 * Purpose : Updating the country file.
 *
 * Country file updates: a newer cty.dat is fetched, saved and loaded; the same version is left alone;
 * something that is not cty.dat is refused and the old file stays.
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { boot } from '../main';
import { defaultConfig } from '../config';
import { cty } from '../prefix';

process.env.DXC_QUIET = '1';

const bundled = fs.readFileSync(path.join(__dirname, '..', '..', 'data-default', 'cty.dat'), 'latin1');
const newer = bundled.replace(/=VER\d{8}/, '=VER20991231');
let body = newer;
const srv = http.createServer((_req, res) => { res.writeHead(200, { 'Content-Type': 'text/plain' }); res.end(body); });
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dxccty-'));
const cfg = defaultConfig();
cfg.node.call = 'AA7AL-2';
cfg.telnet.enabled = false;
cfg.web.enabled = false;
cfg.cty.auto = 'off';
fs.writeFileSync(path.join(dir, 'dxcluster.json'), JSON.stringify(cfg));
const N = boot(dir);
after(() => { N.stop(); srv.close(); });

test('version comes from the =VER line', () => {
  assert.match(cty.version, /^\d{4}-\d{2}-\d{2}$/);
});

test('check now: newer file installed, same one skipped, garbage refused', async () => {
  await new Promise<void>(r => srv.listen(0, '127.0.0.1', r));
  N.node.cfg.cty.url = `http://127.0.0.1:${(srv.address() as any).port}/cty.dat`;
  const before = cty.version;
  let msg = await N.ctyUpd.check(true);
  assert.match(msg, /updated/, msg);
  assert.equal(cty.version, '2099-12-31');
  assert.notEqual(before, cty.version);
  assert.ok(fs.existsSync(path.join(dir, 'cty.dat')));
  assert.equal(cty.lookup('K1ABC')?.name, 'United States');

  msg = await N.ctyUpd.check(true);
  assert.match(msg, /No new country file/, msg);

  body = '<html>not found</html>';
  msg = await N.ctyUpd.check(true);
  assert.match(msg, /failed/, msg);
  assert.equal(cty.version, '2099-12-31');
  assert.equal(N.ctyUpd.status().lastResult, msg);
});
