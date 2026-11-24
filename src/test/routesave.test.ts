/*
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
