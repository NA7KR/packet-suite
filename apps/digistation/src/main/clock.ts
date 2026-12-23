/**
 * File Name clock.ts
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
 * Part of : Main process – Start and settings
 * Purpose : Checks the computer's clock over NTP and sets up the system's time service.
 *
 * Settings → Clock. FT8 needs the computer's clock within about a second. DigiStation asks an NTP
 * server how far off the clock is (SNTP, no admin rights needed) on a schedule, and can set up the
 * system's own time service to keep the clock in step with that server at that interval — Windows
 * Time (w32time) on Windows, systemd-timesyncd or chrony on Linux — so it keeps working with
 * DigiStation closed. That step needs the administrator: Windows asks (UAC); on Linux pkexec asks,
 * or, without pkexec, DigiStation shows the commands to run as root.
 */
import dgram from 'node:dgram';
import fs from 'node:fs';
import { execFile } from 'node:child_process';
import type { ClockSettings, ClockStatus } from '../shared/types';

export const CLOCK_DEFAULTS: Required<Omit<ClockSettings, 'enabled'>> & { enabled: boolean } = {
  enabled: true, server: 'pool.ntp.org', everyMin: 60,
};
export const CLOCK_EVERY = [15, 60, 360, 1440];

const NTP_EPOCH = 2_208_988_800; // seconds from 1900 to 1970

/** A host name or address we are willing to pass to a system command. */
export function validServer(s: string): boolean {
  return /^[A-Za-z0-9](?:[A-Za-z0-9.-]{0,251}[A-Za-z0-9])?$/.test(s) || /^[0-9a-fA-F:]{2,39}$/.test(s);
}

/** NTP timestamp (8 bytes at off) → ms since 1970 */
function ntpMs(b: Buffer, off: number) {
  return (b.readUInt32BE(off) - NTP_EPOCH) * 1000 + (b.readUInt32BE(off + 4) / 2 ** 32) * 1000;
}

/** One NTP answer: how far this clock is off, the round trip, and the server's stratum. */
export interface SntpResult { offsetMs: number; delayMs: number; stratum: number }

/** Ask an NTP server once: how far our clock is from it (positive = we are behind). */
export function sntp(server: string, timeoutMs = 5000, port = 123): Promise<SntpResult> {
  return new Promise((resolve, reject) => {
    const sock = dgram.createSocket(server.includes(':') ? 'udp6' : 'udp4');
    const req = Buffer.alloc(48);
    req[0] = (0 << 6) | (4 << 3) | 3; // no leap warning, version 4, client
    const timer = setTimeout(() => { sock.close(); reject(new Error(`no answer from ${server}`)); }, timeoutMs);
    let t1 = 0;
    sock.on('error', e => { clearTimeout(timer); sock.close(); reject(e); });
    sock.on('message', msg => {
      const t4 = Date.now();
      clearTimeout(timer); sock.close();
      if (msg.length < 48) return reject(new Error('short answer'));
      const mode = msg[0] & 7, stratum = msg[1];
      if (mode !== 4 || stratum === 0) return reject(new Error(stratum === 0 ? `${server} refused (kiss-o'-death)` : 'not an NTP answer'));
      const t2 = ntpMs(msg, 32), t3 = ntpMs(msg, 40);
      resolve({ offsetMs: ((t2 - t1) + (t3 - t4)) / 2, delayMs: (t4 - t1) - (t3 - t2), stratum });
    });
    t1 = Date.now();
    // our transmit time in the request, so the server can echo it
    const s = t1 / 1000 + NTP_EPOCH;
    req.writeUInt32BE(Math.floor(s) >>> 0, 40);
    req.writeUInt32BE(Math.floor((s % 1) * 2 ** 32) >>> 0, 44);
    sock.send(req, port, server, e => { if (e) { clearTimeout(timer); sock.close(); reject(e); } });
  });
}

/** The script that sets up the system time service (run as administrator / root). */
export function systemScript(platform: NodeJS.Platform, server: string, everyMin: number, linuxService: 'chrony' | 'timesyncd' = 'timesyncd'): string {
  if (!validServer(server)) throw new Error(`"${server}" is not a server name`);
  const secs = Math.max(64, Math.round(everyMin * 60));
  if (platform === 'win32') {
    return [
      "$ErrorActionPreference = 'Stop'",
      "Set-Service w32time -StartupType Automatic",
      "if ((Get-Service w32time).Status -ne 'Running') { Start-Service w32time }",
      `w32tm /config /manualpeerlist:"${server},0x9" /syncfromflags:manual /reliable:no /update | Out-Null`,
      `Set-ItemProperty 'HKLM:\\SYSTEM\\CurrentControlSet\\Services\\W32Time\\TimeProviders\\NtpClient' -Name SpecialPollInterval -Value ${secs} -Type DWord`,
      "Restart-Service w32time",
      "Start-Sleep 2",
      "w32tm /resync /force | Out-Null",
    ].join('\n');
  }
  if (linuxService === 'chrony') {
    const maxpoll = Math.min(17, Math.max(6, Math.round(Math.log2(secs))));
    return [
      'set -e',
      'mkdir -p /etc/chrony/sources.d',
      `printf 'server %s iburst maxpoll %s\\n' '${server}' ${maxpoll} > /etc/chrony/sources.d/digistation.sources`,
      'chronyc reload sources >/dev/null',
      'chronyc makestep >/dev/null',
    ].join('\n');
  }
  return [
    'set -e',
    'mkdir -p /etc/systemd/timesyncd.conf.d',
    `printf '[Time]\\nNTP=%s\\nPollIntervalMaxSec=%s\\n' '${server}' ${secs} > /etc/systemd/timesyncd.conf.d/digistation.conf`,
    'timedatectl set-ntp true',
    'systemctl restart systemd-timesyncd',
  ].join('\n');
}

/** Runs a program and never throws: code is its exit code, or -1 when it could not run or timed out. */
function run(cmd: string, args: string[], timeout = 30_000): Promise<{ code: number; out: string }> {
  return new Promise(resolve => {
    execFile(cmd, args, { timeout, windowsHide: true }, (err, stdout, stderr) => {
      const code = err ? (typeof (err as NodeJS.ErrnoException & { code?: unknown }).code === 'number' ? (err as unknown as { code: number }).code : -1) : 0;
      resolve({ code, out: `${stdout}${stderr}`.trim() });
    });
  });
}

const has = (p: string) => { try { fs.accessSync(p, fs.constants.X_OK); return true; } catch { return false; } };
const which = (name: string) => ['/usr/bin/', '/bin/', '/usr/sbin/', '/sbin/'].map(d => d + name).find(has);

/** The clock check on a schedule, and setting up the system's time service. */
export class Clock {
  private last: { offsetMs?: number; delayMs?: number; server?: string; checked?: number; error?: string } = {};
  private timer: NodeJS.Timeout | null = null;
  private applied = '';

  constructor(private cfg: () => ClockSettings, private onOffset: (ms: number) => void = () => {}) {}

  /** The user's settings over the defaults. */
  private get c() { return { ...CLOCK_DEFAULTS, ...this.cfg() }; }

  /** Checks on the schedule, and first 10 s after start-up so it does not slow that down. */
  start() { this.schedule(); setTimeout(() => { void this.check(); }, 10_000); }
  /** Stops the scheduled checks. */
  stop() { if (this.timer) clearInterval(this.timer); this.timer = null; }

  /** after a settings change: new interval */
  schedule() {
    this.stop();
    if (!this.c.enabled) return;
    this.timer = setInterval(() => { void this.check(); }, Math.max(1, this.c.everyMin) * 60_000);
  }

  /** Asks the server once. A failure is kept in the status, not thrown. */
  async check(server = this.c.server): Promise<ClockStatus> {
    try {
      if (!validServer(server)) throw new Error(`"${server}" is not a server name`);
      const r = await sntp(server);
      this.last = { offsetMs: Math.round(r.offsetMs), delayMs: Math.round(r.delayMs), server, checked: Date.now() };
      this.onOffset(r.offsetMs);
    } catch (e) {
      const m = (e as Error).message;
      this.last = { server, checked: Date.now(), error: /ENOTFOUND|EAI_AGAIN/.test(m) ? `can't find a server called ${server}` : m };
    }
    return this.status();
  }

  /** Which time service this computer has. */
  service(): ClockStatus['service'] {
    if (process.platform === 'win32') return 'w32time';
    if (process.platform !== 'linux') return 'none';
    if (fs.existsSync('/run/systemd/container') || fs.existsSync('/.dockerenv') || /container=/.test(safeRead('/proc/1/environ'))) return 'container';
    if (which('chronyc')) return 'chrony';
    if (which('timedatectl') && (fs.existsSync('/lib/systemd/systemd-timesyncd') || fs.existsSync('/usr/lib/systemd/systemd-timesyncd'))) return 'timesyncd';
    return 'none';
  }

  /** The last check, and what the system's own time service is doing. */
  async status(): Promise<ClockStatus> {
    const service = this.service();
    let system = '';
    if (service === 'w32time') {
      // w32tm /query needs the administrator; the service state and its server can be read without
      const sc = await run('sc', ['query', 'w32time']);
      const reg = await run('reg', ['query', 'HKLM\\SYSTEM\\CurrentControlSet\\Services\\W32Time\\Parameters', '/v', 'NtpServer']);
      const peer = /NtpServer\s+REG_\w+\s+(\S+)/.exec(reg.out)?.[1]?.split(/[\s,]/)[0];
      const running = /STATE\s+:\s+4\s+RUNNING/i.test(sc.out);
      system = `Windows Time: ${running ? 'running' : 'not running'}${peer ? ` · server ${peer}` : ''}`;
    } else if (service === 'timesyncd') {
      const r = await run('timedatectl', ['show', '-p', 'NTP', '-p', 'NTPSynchronized']);
      const conf = safeRead('/etc/systemd/timesyncd.conf.d/digistation.conf');
      system = `systemd-timesyncd: ${/NTP=yes/.test(r.out) ? 'on' : 'off'}, ${/NTPSynchronized=yes/.test(r.out) ? 'synchronized' : 'not synchronized'}${/NTP=(\S+)/.exec(conf) ? ` · server ${/NTP=(\S+)/.exec(conf)![1]} (set by DigiStation)` : ''}`;
    } else if (service === 'chrony') {
      const conf = safeRead('/etc/chrony/sources.d/digistation.sources');
      system = `chrony${/server (\S+)/.exec(conf) ? ` · server ${/server (\S+)/.exec(conf)![1]} (set by DigiStation)` : ''}`;
    } else if (service === 'container') {
      system = 'This computer is a container: its clock comes from the host, so set up time sync there.';
    } else {
      system = 'No time service found (install systemd-timesyncd or chrony).';
    }
    return { ...this.last, service, system, applied: this.applied || undefined, canApply: service === 'w32time' || ((service === 'timesyncd' || service === 'chrony') && !!which('pkexec')) };
  }

  /**
   * Set up the system time service with our server and interval, and set the clock now.
   * Windows: asks for the administrator (UAC). Linux: pkexec, or throws with the commands to run.
   */
  async apply(): Promise<ClockStatus> {
    const { server, everyMin } = this.c;
    const service = this.service();
    if (service === 'container' || service === 'none') throw new Error((await this.status()).system);
    const script = systemScript(process.platform, server, everyMin, service === 'chrony' ? 'chrony' : 'timesyncd');
    if (service === 'w32time') {
      const enc = Buffer.from(script, 'utf16le').toString('base64');
      // a hidden elevated PowerShell; Windows shows its own "allow changes" prompt
      const outer = `try { $p = Start-Process powershell -Verb RunAs -Wait -PassThru -WindowStyle Hidden -ArgumentList '-NoProfile','-ExecutionPolicy','Bypass','-EncodedCommand','${enc}'; exit $p.ExitCode } catch { Write-Output $_.Exception.Message; exit 1223 }`;
      const r = await run('powershell', ['-NoProfile', '-Command', outer], 120_000);
      if (r.code === 1223 || /canceled by the user|cancelled by the user/i.test(r.out)) throw new Error('Not changed: the administrator prompt was cancelled.');
      if (r.code !== 0) throw new Error(`Windows Time could not be set up (${r.out || 'exit ' + r.code}).`);
    } else {
      const pk = which('pkexec');
      if (!pk) throw new Error(`Run these as root (no pkexec to ask for the password here):\n${script}`);
      const r = await run(pk, ['/bin/sh', '-c', script], 120_000);
      if (r.code === 126 || r.code === 127) throw new Error('Not changed: the administrator password was not given.');
      if (r.code !== 0) throw new Error(`The time service could not be set up (${r.out || 'exit ' + r.code}).`);
    }
    this.applied = `${server}, every ${everyMin >= 60 ? `${everyMin / 60} h` : `${everyMin} min`}`;
    await new Promise(r => setTimeout(r, 2000));
    return this.check();
  }
}

function safeRead(f: string) { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } }
