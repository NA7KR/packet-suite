/**
 * File Name keyedstop.test.ts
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
 * Purpose : The radio goes back to receive when the node is stopped on Windows, and at the next start after a crash.
 *
 * On Windows this runs the real installer/windows/services.ps1 from a folder that looks like an installation. Its
 * commands for tasks and the firewall are replaced, so nothing outside that folder is touched, also on a computer where
 * the suite is installed.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { removeServiceScript } from '@na7kr/packet-common/dist/stopfile';
import { FakeRig, FakeVara, sleep, until, varaNode } from './rigs';

const ROOT = path.resolve(__dirname, '..', '..', '..', '..');
const MAIN = path.join(ROOT, 'apps', 'uronode-ng', 'dist', 'main.js');
const onWindows = { skip: process.platform !== 'win32' };

/** A node as a program of its own, with its VARA and its radio. */
class Station {
  rig = new FakeRig();
  vara = new FakeVara();
  dir = '';
  proc: ChildProcess | null = null;

  /** Start the stand-ins. */
  async up() { await this.rig.up(); await this.vara.up(); this.dir = varaNode(this.vara.port, this.rig.port); }
  /** Start the node. */
  start(node = process.execPath, main = MAIN, ...more: string[]) {
    this.proc = spawn(node, [main, '--data', this.dir, ...more], { stdio: 'ignore', windowsHide: true, env: { ...process.env, URO_QUIET: '1' } });
  }
  /** Has the node ended? */
  ended() { return this.proc!.exitCode !== null || this.proc!.signalCode !== null; }
  /** VARA transmits, so the node keys the radio. Until the node has reached both, "PTT ON" is lost; so say it again. */
  async key() {
    const t = setInterval(() => this.vara.say('PTT ON'), 200);
    try { await until(() => this.rig.tx, 'the radio is keyed', 20_000); } finally { clearInterval(t); }
    await sleep(300);
  }
  /** End everything. */
  async down() {
    if (this.proc && !this.ended()) { this.proc.kill('SIGKILL'); await until(() => this.ended(), 'the node has ended'); }
    this.vara.down(); await this.rig.down();
    fs.rmSync(this.dir, { recursive: true, force: true });
  }
}

/** Run a program and wait for it, without holding up the stand-ins in this process. */
const run = (cmd: string, args: string[], env: NodeJS.ProcessEnv) => new Promise<string>((resolve, reject) => {
  const p = spawn(cmd, args, { env, windowsHide: true });
  let out = '';
  p.stdout.on('data', d => { out += d; }); p.stderr.on('data', d => { out += d; });
  p.on('error', reject);
  p.on('close', code => code ? reject(new Error(`exit code ${code}: ${out}`)) : resolve(out));
});

/** What Windows' own commands do here instead. Stop-ScheduledTask ends the program at once, like the real one. */
const STANDINS = `
function Get-ScheduledTask { [CmdletBinding()] param($TaskPath, $TaskName) [pscustomobject]@{ TaskName = 'uronode-ng' } }
function Stop-ScheduledTask { [CmdletBinding()] param($TaskPath, $TaskName) Stop-Process -Id $env:TEST_PID -Force -ErrorAction SilentlyContinue }
function Start-ScheduledTask { [CmdletBinding()] param($TaskPath, $TaskName) Write-Output "started $TaskName" }
function Unregister-ScheduledTask { [CmdletBinding(SupportsShouldProcess)] param($TaskPath, $TaskName) }
function Get-NetFirewallRule { [CmdletBinding()] param($Group) }
function New-NetFirewallRule { [CmdletBinding()] param($Group, $DisplayName, $Direction, $Protocol, $LocalPort, $Action, $Profile) }
`;

/** A folder like C:\Program Files\Packet Suite: services.ps1, node\node.exe and app\. */
function installation() {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'uro-inst-')));
  fs.copyFileSync(path.join(ROOT, 'installer', 'windows', 'services.ps1'), path.join(dir, 'services.ps1'));
  fs.mkdirSync(path.join(dir, 'node'));
  fs.copyFileSync(process.execPath, path.join(dir, 'node', 'node.exe'));
  fs.symlinkSync(ROOT, path.join(dir, 'app'), 'junction');
  // the station's answers, for "sync"
  fs.mkdirSync(path.join(dir, 'data', 'PacketSuite', 'packet-suite'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'data', 'PacketSuite', 'packet-suite', 'setup.json'), JSON.stringify({ apps: ['node'], ports: { node: 3694, axudp: 10093 } }));
  return {
    dir,
    node: path.join(dir, 'node', 'node.exe'),
    main: path.join(dir, 'app', 'apps', 'uronode-ng', 'dist', 'main.js'),
    stopDir: path.join(dir, 'stop'),
    /** services.ps1 with these words */
    services: (pid: number, ...words: string[]) => run('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command',
      `${STANDINS}\n& '${path.join(dir, 'services.ps1')}' ${words.join(' ')}`], { ...process.env, ProgramData: path.join(dir, 'data'), TEST_PID: String(pid) }),
    /** Take the junction away first, so that nothing behind it is deleted. */
    remove: () => { fs.unlinkSync(path.join(dir, 'app')); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); },
  };
}

for (const words of [['stop'], ['restart'], ['uninstall'], ['sync', '-Restart', 'uronode-ng']]) {
  test(`Windows, services.ps1 ${words[0]}: the radio is unkeyed before the node ends`, onWindows, async () => {
    const I = installation(), S = new Station(); await S.up();
    try {
      S.start(I.node, I.main, '--stop-dir', I.stopDir);
      await S.key();
      const out = await I.services(S.proc!.pid!, ...words);
      await until(() => S.ended(), 'the node has ended');
      assert.equal(S.rig.tx, false, 'the radio is back to receive');
      assert.equal(S.rig.got[0].at(-1), 'T 0');
      assert.equal(S.proc!.exitCode, 0, 'it ended by itself');
      assert.equal(fs.existsSync(I.stopDir), false, 'the request is cleared away');
      if (words[0] === 'restart' || words[0] === 'sync') assert.match(out, /started uronode-ng/);
    } finally { await S.down(); I.remove(); }
  });
}

test('Windows, the desktop program takes its service away: the radio is unkeyed first', onWindows, async () => {
  const I = installation(), S = new Station(); await S.up();
  try {
    S.start(I.node, I.main, '--stop-dir', I.stopDir);
    await S.key();
    const script = path.join(I.dir, 'remove.ps1');
    fs.writeFileSync(script, `$ErrorActionPreference='Stop'\n${STANDINS}\n${removeServiceScript({ task: 'URONode-NG', mainJs: I.main, stopDir: I.stopDir, notPid: process.pid })}`);
    await run('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script], { ...process.env, TEST_PID: String(S.proc!.pid) });
    await until(() => S.ended(), 'the node has ended');
    assert.equal(S.rig.tx, false, 'the radio is back to receive');
    assert.equal(S.proc!.exitCode, 0, 'it ended by itself');
    assert.equal(fs.existsSync(I.stopDir), false, 'the request is cleared away');
  } finally { await S.down(); I.remove(); }
});

test('Windows: a program that does not react is ended after 15 s, one that cannot be asked at once', onWindows, async () => {
  const I = installation();
  const hang = path.join(I.dir, 'hang.js'); fs.writeFileSync(hang, 'setInterval(() => {}, 1000);');
  /** Stop a program that only waits; how long did that take? */
  const stopIt = async (...more: string[]) => {
    const p = spawn(I.node, [hang, ...more], { stdio: 'ignore', windowsHide: true });
    await sleep(500);
    const t0 = Date.now();
    await I.services(p.pid!, 'stop');
    await until(() => p.exitCode !== null || p.signalCode !== null, 'ended');
    return Date.now() - t0;
  };
  try {
    const old = await stopIt(), listed = await stopIt('--stop-dir', I.stopDir);
    assert.ok(listed > 14_500 && listed < 35_000, `${listed} ms`);
    assert.ok(old < 14_500, `${old} ms`);
  } finally { I.remove(); }
});

test('a stop request counts only for this program, and not when it is older than the program', async () => {
  const S = new Station(); await S.up();
  const stopDir = path.join(S.dir, 'stop'); fs.mkdirSync(stopDir);
  try {
    S.start(process.execPath, MAIN, '--stop-dir', stopDir);
    await S.key();
    const mine = path.join(stopDir, String(S.proc!.pid));
    fs.writeFileSync(path.join(stopDir, '1'), 'stop');
    fs.writeFileSync(mine, 'stop'); fs.utimesSync(mine, new Date(Date.now() - 3600_000), new Date(Date.now() - 3600_000));
    await sleep(1500);
    assert.ok(!S.ended() && S.rig.tx, 'goes on');
    fs.writeFileSync(mine, 'stop');
    await until(() => S.ended(), 'stopped');
    assert.equal(S.rig.tx, false);
    assert.equal(S.proc!.exitCode, 0);
  } finally { await S.down(); }
});

for (const how of ['the same settings', 'the port switched off']) {
  test(`the node is killed while the radio transmits: PTT OFF comes first at the next start (${how})`, async () => {
    const S = new Station(); await S.up();
    const list = path.join(S.dir, 'radio-keyed.json');
    try {
      S.start();
      await S.key();
      assert.ok(fs.existsSync(list), 'noted on disk');
      S.proc!.kill('SIGKILL');
      await until(() => S.ended(), 'killed');
      assert.ok(S.rig.tx, 'the radio stays keyed');
      if (how !== 'the same settings') {
        const f = path.join(S.dir, 'uronode.json'), cfg = JSON.parse(fs.readFileSync(f, 'utf8'));
        cfg.ports[0].enabled = false; fs.writeFileSync(f, JSON.stringify(cfg));
      }
      S.start();
      await until(() => !S.rig.tx, 'unkeyed', 15_000);
      assert.deepEqual(S.rig.got[1], ['t', 'T 0'], 'nothing before it but the greeting');
      await until(() => !fs.existsSync(list), 'the note is gone');
    } finally { await S.down(); }
  });
}

test('after a normal transmission nothing is noted, and the next start sends no PTT OFF', async () => {
  const S = new Station(); await S.up();
  try {
    S.start();
    await S.key();
    S.vara.say('PTT OFF');
    await until(() => !S.rig.tx, 'unkeyed');
    await until(() => !fs.existsSync(path.join(S.dir, 'radio-keyed.json')), 'the note is gone');
    S.proc!.kill('SIGKILL');
    await until(() => S.ended(), 'killed');
    S.start();
    await until(() => S.rig.got.length === 2, 'connected', 15_000);
    await sleep(500);
    assert.deepEqual(S.rig.got[1], ['t']);
  } finally { await S.down(); }
});
