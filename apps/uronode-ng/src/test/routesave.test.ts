/**
 * File Name routesave.test.ts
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
 * Purpose : The NET/ROM table survives a restart.
 *
 * The NET/ROM routing table survives a restart: saved on stop / each interval, loaded at start.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { NetRom } from '../netrom/netrom';
import { defaultConfig } from '../config';

test('routes saved by one NetRom come back in the next; stale files and unknown ports are ignored', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'uro-routes-'));
  const cfg = defaultConfig();
  cfg.node.call = 'TEST-1';
  const a = new NetRom(cfg, {} as any);
  a.stateFile = path.join(dir, 'netrom-routes.json');
  a.neighbours.set('udp|EA4RKC-7', { key: 'udp|EA4RKC-7', port: 'udp', call: 'EA4RKC-7', digis: [], quality: 203, locked: false, link: null, connecting: false, queue: [], lastUsed: 0, lastHeard: Date.now() });
  a.neighbours.set('gone|X1X', { key: 'gone|X1X', port: 'gone', call: 'X1X', digis: [], quality: 203, locked: false, link: null, connecting: false, queue: [], lastUsed: 0, lastHeard: 0 });
  a.dests.set('EA4RKC', { call: 'EA4RKC', alias: 'RKCBBS', routes: [{ nb: 'udp|EA4RKC-7', quality: 202, obs: 5, locked: false }], heard: Date.now() });
  a.dests.set('X1X-1', { call: 'X1X-1', alias: 'GONE', routes: [{ nb: 'gone|X1X', quality: 150, obs: 5, locked: false }], heard: Date.now() });
  a.saveState();

  const b = new NetRom(cfg, {} as any);
  b.stateFile = a.stateFile;
  b.loadState();
  assert.equal(b.findDest('RKCBBS')?.call, 'EA4RKC', 'route back by alias');
  assert.ok(b.neighbours.has('udp|EA4RKC-7'));
  assert.ok(!b.dests.has('X1X-1'), 'routes through a port that no longer exists are dropped');

  const st = JSON.parse(fs.readFileSync(a.stateFile, 'utf8'));
  st.saved = Date.now() - 24 * 3600_000;
  fs.writeFileSync(a.stateFile, JSON.stringify(st));
  const c = new NetRom(cfg, {} as any);
  c.stateFile = a.stateFile;
  c.loadState();
  assert.equal(c.dests.size, 0, 'a day-old table is not used');
  fs.rmSync(dir, { recursive: true, force: true });
});
