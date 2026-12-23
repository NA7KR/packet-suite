/**
 * File Name apply.ts
 * NA7KR Packet Suite - Setup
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
 * Part of : Setup
 * Purpose : Writes the station into the apps' settings files, and starts and stops the apps. Runs as root or SYSTEM.
 *
 * The apply step behind the Settings screen (root on Linux via packet-suite-apply.path, SYSTEM on Windows):
 *
 *   apply.js [--data-root DIR]            station file → the apps' files (only what changed since the last apply),
 *                                         apps switched on are started, apps switched off stopped, changed ones restarted
 *   apply.js --migrate [--data-root DIR]  upgrade: back up every settings file, make / complete the station file
 *                                         from the apps' files, make the suite key. Changes no app file.
 *   --dry-run                             say what would happen, change nothing
 *   --no-services                         write files only (tests)
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { APPS, AppKey, Answers, applyStation, deriveAnswers, normalize } from '@na7kr/packet-common/dist/suite';

/** Where the data is, and what may be done. */
export interface Opts { dataRoot: string; dryRun: boolean; services: boolean }
const isWin = process.platform === 'win32';
const isRoot = () => !isWin && process.getuid?.() === 0;
const stamp = () => new Date().toISOString().replace(/[-:]/g, '').replace(/\..*/, '').replace('T', '-');
const strip = (a: Answers) => { const { applied: _x, ...rest } = a; return rest; };

const suiteDir = (o: Opts) => path.join(o.dataRoot, 'packet-suite');
const appFile = (o: Opts, k: AppKey) => { const x = APPS.find(y => y.key === k)!; return path.join(o.dataRoot, x.name, x.file); };

/** A settings file, or null when there is none. A damaged file stops us: it must not be written over. */
function readJson(file: string): any | null {
  if (!fs.existsSync(file)) return null;
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (e) { throw new Error(`${file} is not valid JSON (${(e as Error).message}); fix or move it first`); }
}
/** The settings of every app that has a file. */
function readApps(o: Opts): Partial<Record<AppKey, any>> {
  const out: Partial<Record<AppKey, any>> = {};
  for (const x of APPS) { const c = readJson(appFile(o, x.key)); if (c) out[x.key] = c; }
  return out;
}

/** group packet (Linux) may read and write packet-suite/, read the key; nobody else may */
function groupPacket(file: string, mode: number) {
  if (!isRoot()) return;
  try {
    const gid = Number(execFileSync('getent', ['group', 'packet'], { encoding: 'utf8' }).split(':')[2]);
    if (Number.isInteger(gid)) fs.chownSync(file, 0, gid);
  } catch { /* no group packet: leave as is */ }
  fs.chmodSync(file, mode);
}

/** The folder of the station with its key, so that the right users can read them and nobody else. */
export function ensureSuiteDir(o: Opts) {
  const dir = suiteDir(o);
  fs.mkdirSync(dir, { recursive: true });
  groupPacket(dir, 0o2770);
  const st = path.join(dir, 'setup.json');
  if (fs.existsSync(st)) groupPacket(st, 0o660);
  const key = path.join(dir, 'suite.key');
  if (!fs.existsSync(key)) fs.writeFileSync(key, crypto.randomBytes(32).toString('hex') + '\n', { mode: 0o640 });
  groupPacket(key, 0o640);
  if (isWin && /^(system|.*\$)$/i.test(os.userInfo().username)) {
    // the installed suite (SYSTEM): only SYSTEM and administrators may read the key
    try { execFileSync('icacls', [key, '/inheritance:r', '/grant:r', '*S-1-5-18:F', '*S-1-5-32-544:F'], { stdio: 'ignore' }); } catch { /* best effort */ }
  }
}

/** Is the app's service set to run (Linux unit enabled or running / Windows task registered)? null = can't tell */
function serviceOn(name: string): boolean | null {
  try {
    if (isWin) {
      const out = execFileSync('schtasks', ['/query', '/tn', `\\PacketSuite\\${name}`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
      return out.includes(name);
    }
    const run = (a: string) => { try { execFileSync('systemctl', [a, '--quiet', name], { stdio: 'ignore' }); return true; } catch { return false; } };
    if (!fs.existsSync('/run/systemd/system')) return null;
    return run('is-enabled') || run('is-active');
  } catch { return isWin ? false : null; }
}

/**
 * Upgrade from a suite without the Settings screen: keep a copy of every settings file, then make the station file
 * from what the apps' files hold now (an older setup.json fills in the rest) and mark it applied, so the first Save
 * writes only what the sysop changes.
 */
export function migrate(o: Opts): string[] {
  const dir = suiteDir(o);
  const file = path.join(dir, 'setup.json');
  const raw = readJson(file);
  const cfgs = readApps(o);
  if (!raw && !Object.keys(cfgs).length) return ['Nothing set up yet: run packet-suite-setup.'];
  if (raw?.applied) { if (!o.dryRun) ensureSuiteDir(o); return ['Station file already up to date.']; }
  let apps: AppKey[] | undefined = raw?.apps;
  if (!apps) {
    // no station file: the apps whose files are here and whose service is set to run
    apps = APPS.filter(x => cfgs[x.key] && serviceOn(x.name) !== false).map(x => x.key);
    if (!apps.length) apps = APPS.filter(x => cfgs[x.key]).map(x => x.key);
  }
  const station = deriveAnswers(cfgs, raw ? normalize(raw) : null, apps);
  const out = { ...station, updateCheck: raw?.updateCheck ?? station.updateCheck, applied: strip(station) };
  if (out.updateCheck === undefined) delete out.updateCheck;
  if (o.dryRun) return [`Would write ${file}:`, JSON.stringify(out, null, 2)];
  ensureSuiteDir(o);
  const bak = path.join(dir, `backup-${stamp()}`);
  fs.mkdirSync(bak, { recursive: true, mode: 0o700 });
  try { fs.chmodSync(bak, 0o700); } catch { /* Windows */ }
  const saved: string[] = [];
  if (raw) { fs.copyFileSync(file, path.join(bak, 'setup.json')); saved.push('setup.json'); }
  for (const x of APPS) if (cfgs[x.key]) { fs.copyFileSync(appFile(o, x.key), path.join(bak, x.file)); saved.push(x.file); }
  fs.writeFileSync(file, JSON.stringify(out, null, 2) + '\n', { mode: 0o660 });
  groupPacket(file, 0o660);
  return [`Backed up ${saved.join(', ')} to ${bak}`, `Station file ${raw ? 'completed' : 'made'}: ${file} (apps on: ${apps.join(', ') || 'none'})`];
}

/** What was done, for the log and the Settings screen. */
export interface ApplyOutcome { ok: boolean; lines: string[]; written: AppKey[]; started: AppKey[]; stopped: AppKey[]; restarted: AppKey[] }

/** Write what changed, then start, stop and restart. The old file is kept beside the new one. */
export function apply(o: Opts, by = ''): ApplyOutcome {
  const dir = suiteDir(o);
  const reqFile = path.join(dir, 'apply.request');
  const res: ApplyOutcome = { ok: true, lines: [], written: [], started: [], stopped: [], restarted: [] };
  try { if (!o.dryRun) fs.rmSync(reqFile, { force: true }); } catch { /* gone */ }
  const raw = readJson(path.join(dir, 'setup.json'));
  if (!raw) { res.ok = false; res.lines.push('No station file yet: run packet-suite-setup.'); return finish(o, res, by); }
  if (!raw.applied) { res.lines.push(...migrate(o)); return apply(o, by); }
  const st = normalize(raw);
  const old = st.applied ? normalize(st.applied) : null;
  const t = stamp();
  for (const x of APPS) {
    if (!st.apps.includes(x.key)) continue;
    const file = appFile(o, x.key);
    let r: { cfg: any; changed: string[] };
    try { r = applyStation(readJson(file), old, st, x.key); }
    catch (e) { res.ok = false; res.lines.push(`${x.label}: ${(e as Error).message}`); continue; }
    if (!r.changed.length) continue;
    res.lines.push(`${x.label}: ${r.changed.join(', ')}`);
    res.written.push(x.key);
    if (o.dryRun) continue;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    if (fs.existsSync(file)) fs.copyFileSync(file, `${file}.bak-${t}`);
    fs.writeFileSync(file, JSON.stringify(r.cfg, null, 2) + '\n', { mode: 0o640 });
    // the app runs as its data folder's owner (installer users fbb, uro, dxc, chat)
    if (isRoot()) { const s = fs.statSync(path.dirname(file)); fs.chownSync(file, s.uid, s.gid); }
  }
  if (o.services && !o.dryRun) services(st, res);
  if (!o.dryRun) {
    const file = path.join(dir, 'setup.json');
    const next = { ...raw, applied: strip(st) };
    fs.writeFileSync(file + '.tmp', JSON.stringify(next, null, 2) + '\n', { mode: 0o660 });
    fs.renameSync(file + '.tmp', file);
    groupPacket(file, 0o660);
  }
  if (!res.lines.length) res.lines.push('Nothing to change.');
  return finish(o, res, by);
}

/** Make the running apps fit the station: on Windows through services.ps1, on Linux with systemctl. */
function services(st: Answers, res: ApplyOutcome) {
  if (isWin) {
    // services.ps1 sits next to the app folder: <install>\services.ps1, this file in <install>\app\packages\setup\dist
    const ps1 = path.resolve(__dirname, '..', '..', '..', '..', 'services.ps1');
    if (!fs.existsSync(ps1)) { res.lines.push('(no services.ps1: start and stop the apps yourself)'); return; }
    const before = Object.fromEntries(APPS.map(x => [x.key, serviceOn(x.name)]));
    const restart = res.written.filter(k => st.apps.includes(k) && before[k]).map(k => APPS.find(x => x.key === k)!.name);
    try {
      execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ps1, 'sync', '-Restart', restart.join(',') || '-'], { stdio: 'ignore', windowsHide: true, timeout: 600_000 });
    } catch (e) { res.ok = false; res.lines.push(`services.ps1 sync: ${(e as Error).message}`); return; }
    for (const x of APPS) {
      const on = st.apps.includes(x.key);
      if (on && !before[x.key]) res.started.push(x.key);
      else if (!on && before[x.key]) res.stopped.push(x.key);
      else if (restart.includes(x.name)) res.restarted.push(x.key);
    }
  } else {
    if (!fs.existsSync('/run/systemd/system')) { res.lines.push('(no systemd: restart the apps yourself)'); return; }
    const sc = (...a: string[]) => { try { execFileSync('systemctl', a, { stdio: 'ignore', timeout: 420_000 }); return true; } catch { return false; } };
    for (const x of APPS) {
      const on = st.apps.includes(x.key);
      const active = sc('is-active', '--quiet', x.name), enabled = sc('is-enabled', '--quiet', x.name);
      if (on) {
        if (!enabled) sc('enable', x.name);
        if (!active) { if (sc('start', x.name)) res.started.push(x.key); else { res.ok = false; res.lines.push(`${x.label}: would not start (journalctl -u ${x.name})`); } }
        else if (res.written.includes(x.key)) { if (sc('restart', x.name)) res.restarted.push(x.key); else { res.ok = false; res.lines.push(`${x.label}: restart failed`); } }
      } else if (active || enabled) {
        sc('disable', '--now', x.name);
        res.stopped.push(x.key);
      }
    }
  }
  const say = (what: string, ks: AppKey[]) => { if (ks.length) res.lines.push(`${what}: ${ks.map(k => APPS.find(x => x.key === k)!.label).join(', ')}`); };
  say('Switched on', res.started); say('Switched off', res.stopped); say('Restarted', res.restarted);
}

/** Leave the result where the Settings screen reads it. */
function finish(o: Opts, res: ApplyOutcome, by: string): ApplyOutcome {
  if (!o.dryRun) {
    try {
      const f = path.join(suiteDir(o), 'apply-result.json');
      fs.writeFileSync(f, JSON.stringify({ at: Date.now(), ok: res.ok, lines: res.lines, by }, null, 2) + '\n', { mode: 0o660 });
      groupPacket(f, 0o660);
    } catch { /* read-only */ }
  }
  return res;
}

if (require.main === module) {
  const argv = process.argv.slice(2);
  const o: Opts = { dataRoot: isWin ? path.join(process.env.ProgramData ?? 'C:\\ProgramData', 'PacketSuite') : '/var/lib', dryRun: false, services: true };
  let doMigrate = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--data-root') o.dataRoot = argv[++i];
    else if (a === '--migrate') doMigrate = true;
    else if (a === '--dry-run') o.dryRun = true;
    else if (a === '--no-services') o.services = false;
    else { console.error(`unknown option ${a}`); process.exit(2); }
  }
  try {
    if (doMigrate) { console.log(migrate(o).join('\n')); process.exit(0); }
    let by = '';
    try { by = String(JSON.parse(fs.readFileSync(path.join(suiteDir(o), 'apply.request'), 'utf8')).by ?? ''); } catch { /* run by hand */ }
    const r = apply(o, by);
    console.log(r.lines.join('\n'));
    process.exit(r.ok ? 0 : 1);
  } catch (e) {
    console.error(`apply: ${(e as Error).message}`);
    try { finish(o, { ok: false, lines: [(e as Error).message], written: [], started: [], stopped: [], restarted: [] }, ''); } catch { /* */ }
    process.exit(1);
  }
}
