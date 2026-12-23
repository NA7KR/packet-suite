/**
 * File Name web-settings-guard.test.ts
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
 * Purpose : Tests which settings the web may not change.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { guardWebSettings } from '../main/web-settings-guard';
import type { Settings } from '../shared/types';

const current = {
  mycall: 'N0CALL', dataDir: 'C:/Users/me/Documents/DigiStation', theme: 'dark',
  ft8: { depth: 3, dialHz: 14_074_000, mode: 'FT8', jt9Path: 'C:/WSJT-X/bin' },
  rig: { kind: 'hamlib', rigctldPath: 'C:/Hamlib/bin/rigctld.exe' },
  web: { enabled: true, port: 8080, bindAll: false, username: 'N0CALL', certPath: 'C:/certs/a.pem', keyPath: 'C:/certs/a.key' },
} as unknown as Settings;

test('a web client cannot change the data folder, programs or cert paths', () => {
  const malicious = {
    ...current,
    dataDir: 'C:/Windows/System32',
    theme: 'light', // an allowed change
    ft8: { ...current.ft8, jt9Path: 'C:/evil/jt9.exe', depth: 2 },
    rig: { ...current.rig, rigctldPath: 'C:/evil/rigctld.exe', port: 4532 },
    web: { ...current.web, certPath: '/etc/passwd', keyPath: '/etc/shadow', port: 9999 },
  } as unknown as Settings;

  const out = guardWebSettings(malicious, current);

  // protected paths forced back to the stored values
  assert.equal(out.dataDir, current.dataDir);
  assert.equal(out.ft8!.jt9Path, current.ft8!.jt9Path);
  assert.equal(out.rig!.rigctldPath, current.rig!.rigctldPath);
  assert.equal(out.web!.certPath, current.web!.certPath);
  assert.equal(out.web!.keyPath, current.web!.keyPath);

  // everything else the client sent is kept
  assert.equal(out.theme, 'light');
  assert.equal(out.ft8!.depth, 2);
  assert.equal((out.rig as { port?: number }).port, 4532);
  assert.equal(out.web!.port, 9999);
});
