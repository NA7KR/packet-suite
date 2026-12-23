/**
 * File Name clock.test.ts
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
 * Purpose : Tests the clock check.
 *
 * Settings → Clock: SNTP offset (against a local fake NTP server) and the system time service scripts.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import dgram from 'node:dgram';
import { sntp, systemScript, validServer } from '../main/clock';

const NTP_EPOCH = 2_208_988_800;
/** Writes a time as NTP does. */
function writeTs(b: Buffer, off: number, ms: number) {
  const s = ms / 1000 + NTP_EPOCH;
  b.writeUInt32BE(Math.floor(s) >>> 0, off);
  b.writeUInt32BE(Math.floor((s % 1) * 2 ** 32) >>> 0, off + 4);
}

/** A fake NTP server whose clock is `skewMs` ahead of ours. */
function fakeServer(skewMs: number, stratum = 2): Promise<{ port: number; close: () => void }> {
  return new Promise(resolve => {
    const s = dgram.createSocket('udp4');
    s.on('message', (req, from) => {
      const r = Buffer.alloc(48);
      r[0] = (0 << 6) | (4 << 3) | 4; r[1] = stratum;
      req.copy(r, 24, 40, 48);                 // originate = client's transmit
      const now = Date.now() + skewMs;
      writeTs(r, 32, now); writeTs(r, 40, now);
      s.send(r, from.port, from.address);
    });
    s.bind(0, '127.0.0.1', () => resolve({ port: s.address().port, close: () => s.close() }));
  });
}

test('SNTP: how far our clock is from the server', async () => {
  const ahead = await fakeServer(2500);
  try {
    const r = await sntp('127.0.0.1', 2000, ahead.port);
    assert.ok(Math.abs(r.offsetMs - 2500) < 100, `offset ${r.offsetMs}`); // server ahead: we are 2.5 s slow
    assert.equal(r.stratum, 2);
  } finally { ahead.close(); }
  const behind = await fakeServer(-800);
  try { assert.ok(Math.abs((await sntp('127.0.0.1', 2000, behind.port)).offsetMs + 800) < 100); } finally { behind.close(); }
  const kod = await fakeServer(0, 0);
  try { await assert.rejects(sntp('127.0.0.1', 2000, kod.port), /refused/); } finally { kod.close(); }
  await assert.rejects(sntp('127.0.0.1', 300, 9), /no answer|ECONNREFUSED/);
});

test('system time service: scripts, and only sane server names', () => {
  assert.equal(validServer('pool.ntp.org'), true);
  assert.equal(validServer('192.168.10.1'), true);
  assert.equal(validServer('pool.ntp.org; rm -rf /'), false);
  assert.equal(validServer("x'$(id)"), false);
  assert.equal(validServer(''), false);
  assert.throws(() => systemScript('win32', 'a b', 60), /not a server name/);

  const win = systemScript('win32', 'time.nist.gov', 360);
  assert.match(win, /manualpeerlist:"time\.nist\.gov,0x9"/);
  assert.match(win, /SpecialPollInterval -Value 21600/);
  assert.match(win, /Set-Service w32time -StartupType Automatic/);
  assert.match(win, /w32tm \/resync/);

  const ts = systemScript('linux', 'pool.ntp.org', 15);
  assert.match(ts, /timesyncd\.conf\.d\/digistation\.conf/);
  assert.match(ts, /'pool\.ntp\.org' 900/);
  assert.match(ts, /timedatectl set-ntp true/);

  const ch = systemScript('linux', 'pool.ntp.org', 1440, 'chrony');
  assert.match(ch, /server %s iburst maxpoll %s/);
  assert.match(ch, /'pool\.ntp\.org' 16/);   // a day ≈ 2^16.4 s
  assert.match(ch, /chronyc makestep/);
});
