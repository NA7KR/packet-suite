/**
 * File Name stats.test.ts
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
 * Purpose : The Stats page.
 *
 * Stats page from the node's own SQLite file: logins by how they came in and by port, NET/ROM
 * circuits, frames per port, stations heard; the per-user list only for the sysop, and the MySQL
 * password never sent back to the browser.
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { boot } from '../main';
import { defaultConfig } from '../config';
import { Store } from '../store';
import { bucketsFor } from '@na7kr/packet-common/dist/stats';
import { testPorts } from '@na7kr/packet-common/dist/test/ports';

process.env.URO_QUIET = '1';

test('bucket labels for each range', () => {
  const now = Date.UTC(2026, 10, 21, 19, 30);
  assert.equal(bucketsFor('day', now).keys[23], '2026-11-21 19');
  assert.equal(bucketsFor('week', now).keys.length, 7);
  assert.equal(bucketsFor('year', now).keys[0], '2025-12');
  assert.deepEqual(bucketsFor('years', now, 2025).keys, ['2025', '2026']);
});

const WEB = testPorts();
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'uro-stats-'));
const c = defaultConfig();
c.node.call = 'TEST-3'; c.node.alias = 'TST'; c.node.sysopCall = 'TEST';
c.telnet.enabled = false;
c.web = { enabled: true, bind: '127.0.0.1', port: WEB, trustProxy: [] };
// configured but not started: the stats only look up the port's kind
c.ports = [{ ...c.ports.find(p => p.kind === 'kiss-tcp')!, name: 'vhf', enabled: false }];
c.mysql = { enabled: false, host: 'db.invalid', port: 3306, user: 'uro', password: 'secret-pw', database: 'uronode' };
fs.writeFileSync(path.join(dir, 'uronode.json'), JSON.stringify(c));
const N = boot(dir, () => {});
N.node.store.updateUser('TEST', { password: Store.hashPassword('sysop-pass-1'), sysop: true });
N.node.store.updateUser('K7USR', { password: Store.hashPassword('user-pass-1') });
after(async () => { await N.stop(); fs.rmSync(dir, { recursive: true, force: true }); });

/** Sign in to the web console; gives back the cookie. */
async function signIn(call: string, password: string) {
  const r = await fetch(`http://127.0.0.1:${WEB}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ call, password }) });
  assert.equal(r.status, 200);
  const cookie = r.headers.get('set-cookie')?.split(';')[0] ?? '';
  return (m: string, p: string, b?: unknown) => fetch(`http://127.0.0.1:${WEB}${p}`, {
    method: m, headers: { cookie, 'x-uro': '1', 'content-type': 'application/json', origin: `http://127.0.0.1:${WEB}` }, body: b ? JSON.stringify(b) : undefined,
  }).then(async x => ({ status: x.status, body: await x.json() as any }));
}

test('stats: logins by kind and port, circuits, frames, heard', async () => {
  const st = N.node.stats!;
  // an RF login on vhf, a NET/ROM login, a telnet login that ended
  st.login('W1AW-7', 'ax25', 'vhf via N7XYZ-1');
  st.login('K1ABC', 'netrom', 'BBB:K1ABC-2 via K1ABC-2');
  st.logout(st.login('K7USR', 'telnet', '10.0.0.5:4000'));
  // two NET/ROM circuits: one in, one out that never connected (not counted)
  const inC = Object.assign(new EventEmitter(), { user: 'K1ABC', remoteNode: 'K1ABC-2', outgoing: false });
  const outC = Object.assign(new EventEmitter(), { user: 'W1AW', remoteNode: 'N7XYZ-1', outgoing: true });
  N.node.netrom.emit('circuit', inC);
  N.node.netrom.emit('circuit', outC);
  outC.emit('closed', 'no answer');
  inC.emit('closed', 'done');
  // heard on vhf; frames counted on a port that the stack has
  for (let i = 0; i < 3; i++) N.node.store.hear('vhf', 'W1AW-7', 'TEST-3', '');
  N.node.store.hear('vhf', 'N7XYZ-1', 'NODES', '', 'node');
  st.log.tally('frames', '', 'vhf', 'RF', 40, 12);

  const u = await signIn('K7USR', 'user-pass-1');
  const day = (await u('GET', '/api/stats?range=day')).body;
  assert.equal(day.source, 'sqlite');
  assert.equal(day.keys.length, 24);
  assert.equal(day.buckets.length, 24);
  // three logins above plus this web sign-in
  assert.equal(day.totals.logins, 4);
  assert.deepEqual(day.loginsByKind.map((k: any) => k.k).sort(), ['NET/ROM', 'RF', 'telnet', 'web']);
  assert.deepEqual(day.loginsByPort, [{ k: 'vhf', n: 1 }]);
  assert.equal(day.totals.circuits, 1);
  assert.equal(day.totals.nodes, 1);
  assert.equal(day.circuitNodes[0].k, 'K1ABC-2');
  assert.equal(day.totals.rx, 40);
  assert.equal(day.totals.tx, 12);
  assert.deepEqual(day.ports.map((p: any) => [p.k, p.kind, p.rx, p.tx]), [['vhf', 'RF', 40, 12]]);
  assert.equal(day.totals.heard, 2);
  assert.deepEqual(day.heard[0], { k: 'W1AW', n: 3 });
  assert.equal(day.buckets.reduce((a: number, b: any) => a + b.logins, 0), 4);
  assert.equal(day.users, undefined, 'per-user list is for the sysop');
  assert.equal((await u('GET', '/api/stats?range=years')).body.keys.length, 1);
  assert.equal((await u('GET', '/api/stats?range=bogus')).status, 400);
  assert.equal((await u('GET', '/api/mysql/status')).status, 403);

  const s = await signIn('TEST', 'sysop-pass-1');
  const sd = (await s('GET', '/api/stats?range=week')).body;
  assert.ok(sd.users.some((x: any) => x.k === 'K7USR' && x.n === 2));
  assert.equal((await s('GET', '/api/mysql/status')).body.enabled, false);
  // the MySQL password is masked, and saving the mask keeps it
  const cfg = (await s('GET', '/api/config')).body;
  assert.notEqual(cfg.mysql.password, 'secret-pw');
  assert.equal((await s('POST', '/api/config', cfg)).status, 200);
  assert.equal(N.node.cfg.mysql.password, 'secret-pw');
  assert.match((await s('POST', '/api/mysql/test', { ...cfg.mysql, host: '127.0.0.1', port: 1 })).body.result, /^Failed/);
});

test('stats: nodes per NET/ROM partner', async () => {
  const nr = N.node.netrom, st = N.node.stats!;
  const nb = (key: string, port: string, call: string) => nr.neighbours.set(key, { key, port, call, digis: [], quality: 200, locked: false, link: null, connecting: false, queue: [], lastHeard: 0, lastUsed: 0 } as any);
  nb('vhf:N7XYZ-1', 'vhf', 'N7XYZ-1');
  nb('hf:N7XYZ-1', 'hf', 'N7XYZ-1');
  nb('vhf:K1ABC-2', 'vhf', 'K1ABC-2');
  const dest = (call: string, ...via: string[]) => nr.dests.set(call, { call, alias: call.slice(0, 6), heard: 0, routes: via.map(v => ({ nb: v, quality: 100, obs: 6, locked: false })) });
  // N7XYZ-1 (on two ports) reaches three nodes and is the best route to two; K1ABC-2 reaches two, best to one
  dest('AAA-1', 'vhf:N7XYZ-1', 'vhf:K1ABC-2');
  dest('BBB-1', 'hf:N7XYZ-1', 'vhf:N7XYZ-1');
  dest('CCC-1', 'vhf:K1ABC-2', 'vhf:N7XYZ-1');
  st.sampleNodes();
  st.engine.clear();
  const u = await signIn('K7USR', 'user-pass-1');
  const day = (await u('GET', '/api/stats?range=day')).body;
  assert.equal(day.totals.known, 3);
  assert.equal(day.totals.knownAvg, 3);
  const x = day.partners.find((p: any) => p.k === 'N7XYZ-1'), k = day.partners.find((p: any) => p.k === 'K1ABC-2');
  assert.deepEqual([x.port, x.now, x.best, x.avg, x.avgBest], ['vhf, hf', 3, 2, 3, 2]);
  assert.deepEqual([k.now, k.best, k.avg], [2, 1, 2]);
  assert.equal(day.buckets.at(-1).known, 3);
  nr.neighbours.clear(); nr.dests.clear();
});
