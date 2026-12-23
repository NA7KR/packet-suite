/**
 * File Name access.ts
 * NA7KR Packet Suite - FBB-NG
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
 * Part of : BBS session
 * Purpose : Who may connect: the connection filter, its password question, and an external C_FILTER program.
 *
 * Connection filter, like FBB's C_FILTER / CON_FILT add-on (Settings → Connection filter):
 *
 *   open      anyone may connect; listed calls with flag 0 are shut out, flag 1 must answer the password
 *   closed    only listed calls; flag 0 come in, flag 1 must answer the password
 *   readonly  listed calls as for "closed"; everyone else may read but not send
 *
 * The password challenge is FBB's own (mk_passwd / comp_passwd):
 *   NA7KR-1> 12 3 27 8 15 [1763876543]
 * Answer with the password's characters at those five places, anywhere in a line
 * of other characters, or with the MD5 of the ten digits followed by the password
 * (what FBB terminal programs do). A password of fewer than 8 characters gets
 * "0 0 0 0 0" and only the MD5 answer works, as in FBB.
 *
 * It applies to callsign-only logins: radio (AGW) and through a trusted packet node.
 * Telnet and web users have already given their own password, so flag 1 does not
 * ask again; flag 0 / unlisted rules still apply. Forwarding partners always pass.
 *
 * An external FBB-style C_FILTER program can be set as well; it is run as
 *   program CALL-SSID level flags newuser 0 port      (the user's reply on stdin at level > 0)
 * and its exit code means 0 accept, 1 ask again (its output is the question), 2 disconnect,
 * 3 read-only, 4 hold this user's messages.
 */
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import path from 'node:path';

/** One listed call. What the flag means depends on the mode, see above. */
export interface FilterEntry { call: string; flag: 0 | 1; password: string }

/** Settings → Connection filter. */
export interface ConnectFilterConfig {
  mode: 'open' | 'closed' | 'readonly';
  calls: FilterEntry[];
  /** external C_FILTER program ('' = none), relative to the data folder or absolute */
  program: string;
}

/** What happens to a caller; "challenge" = the password question comes first. */
export type Verdict = 'ok' | 'deny' | 'challenge' | 'readonly';

/**
 * Decide about one caller. The SSID does not count. `ownPassword` = already signed in with a password, so no second
 * question.
 */
export function verdict(cfg: ConnectFilterConfig, call: string, ownPassword: boolean): { v: Verdict; entry?: FilterEntry } {
  const base = call.toUpperCase().replace(/-\d+$/, '');
  const entry = (cfg.calls ?? []).find(e => e.call.toUpperCase().replace(/-\d+$/, '') === base);
  const listed = (e: FilterEntry): Verdict => e.flag === 1 && !ownPassword ? 'challenge' : 'ok';
  switch (cfg.mode) {
    case 'closed': return { v: entry ? listed(entry) : 'deny', entry };
    case 'readonly': return { v: entry ? listed(entry) : 'readonly', entry };
    default: return { v: !entry ? 'ok' : entry.flag === 0 ? 'deny' : listed(entry), entry };
  }
}

/** FBB's challenge line: five 1-based positions in the password and a ten-digit time stamp. */
export function makeChallenge(bbsCall: string, password: string, now = Math.floor(Date.now() / 1000)) {
  const graph = [...password].filter(c => c > ' ' && c <= '~').length;
  const used = new Set<number>();
  const pos: number[] = [];
  if (graph > 7) {
    while (pos.length < 5) {
      const r = crypto.randomInt(password.length);
      if (used.has(r) || !(password[r] > ' ' && password[r] <= '~')) continue;
      used.add(r); pos.push(r);
    }
  }
  const stamp = String(now).padStart(10, '0');
  const line = `${bbsCall}> ${pos.length ? pos.map(p => p + 1).join(' ') : '0 0 0 0 0'} [${stamp}]`;
  const want = pos.map(p => password[p].toUpperCase()).join('');
  return { line, want, stamp };
}

/** Is this the answer to the challenge: the five characters anywhere in it, or the MD5? */
export function checkAnswer(answer: string, password: string, ch: { want: string; stamp: string }) {
  const a = answer.trim();
  if (ch.want && a.toUpperCase().includes(ch.want)) return true;
  const md5 = crypto.createHash('md5').update(ch.stamp + password).digest('hex');
  return a.toLowerCase() === md5;
}

/** Run an external C_FILTER. Returns its exit code (-1 = could not run) and what it printed. */
export function runProgram(program: string, dataDir: string, args: string[], input = ''): { code: number; out: string } {
  const exe = path.isAbsolute(program) ? program : path.join(dataDir, program);
  const r = spawnSync(exe, args, { input, timeout: 15_000, encoding: 'latin1', cwd: path.dirname(exe) });
  if (r.error || r.status === null) return { code: -1, out: '' };
  return { code: r.status, out: String(r.stdout ?? '') };
}
