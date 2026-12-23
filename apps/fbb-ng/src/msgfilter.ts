/**
 * File Name msgfilter.ts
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
 * Part of : Program core
 * Purpose : Rules that hold, archive or kill a new message.
 *
 * Message filter, like FBB's M_FILTER (Settings → Message filter): every new
 * message, typed here or forwarded in, is checked before it is stored.
 *
 * Rules: all the fields a rule fills in must match. Calls, TO and @BBS take
 * wildcards (* and ?); title and text match when they contain the words, or a
 * /regular expression/. The first rule that matches decides:
 *   kill     stored as killed (K): not forwarded or shown, its BID still stops copies
 *   archive  stored as archived (A)
 *   hold     held (H) for the sysop to release (REL) or kill
 * A rule can also match on age: "older than N days", counted from the message's original date
 * (its oldest R: line), to catch stale mail that arrives late. Empty / 0 = any age.
 *
 * An external FBB-style M_FILTER program can be set too. It gets
 *   program FILE TYPE FROM TO 0
 * (FILE holds the headers and text) and its exit code means 0 accept, 1 kill,
 * 2 archive, 3 hold — the same as FBB's.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

/** One rule. An empty field is not looked at. */
export interface MsgRule {
  enabled: boolean;
  /** shown in the log */
  name: string;
  /** '' = any, else P, B or T */
  type: string;
  from: string;
  to: string;
  at: string;
  subject: string;
  text: string;
  /** only messages first sent more than this many days ago (oldest R: line); 0 / missing = any age */
  olderThanDays?: number;
  action: 'kill' | 'archive' | 'hold';
}

/** Settings → Message filter. */
export interface MsgFilterConfig { rules: MsgRule[]; program: string }

/** What the rules look at. `now` is set in the tests only. */
export interface MsgFacts { type: string; from: string; to: string; at: string; subject: string; body: string; headers: string; now?: number }

const DAY = 86_400_000;

/**
 * When a message was first sent: the earliest date among its R: lines (R:yymmdd/hhmm[Z], UTC),
 * or null when it has none (typed here, or a BBS that adds no R: lines).
 */
export function originDate(headers: string): number | null {
  let best: number | null = null;
  for (const m of String(headers ?? '').matchAll(/(?:^|\n)\s*R:(\d{2})(\d{2})(\d{2})\/(\d{2})(\d{2})/g)) {
    const yy = +m[1], mo = +m[2], d = +m[3], hh = +m[4], mi = +m[5];
    if (mo < 1 || mo > 12 || d < 1 || d > 31 || hh > 23 || mi > 59) continue;
    const t = Date.UTC(yy < 70 ? 2000 + yy : 1900 + yy, mo - 1, d, hh, mi);
    if (best === null || t < best) best = t;
  }
  return best;
}

/** Does the value fit one of the patterns (split by spaces or commas)? */
const wild = (pat: string, v: string) => {
  const re = new RegExp('^(' + pat.split(/[\s,]+/).filter(Boolean)
    .map(p => p.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')).join('|') + ')$', 'i');
  return re.test(v);
};
/** Is the text in it, or does the /expression/ fit? An expression that is not valid never fits. */
const contains = (pat: string, v: string) => {
  const m = /^\/(.+)\/([a-z]*)$/.exec(pat.trim());
  if (m) { try { return new RegExp(m[1], m[2].includes('i') ? m[2] : m[2] + 'i').test(v); } catch { return false; } }
  return v.toLowerCase().includes(pat.trim().toLowerCase());
};

/**
 * Do all the filled-in fields of the rule fit? A rule with nothing filled in fits nothing, so an empty one cannot
 * kill all mail.
 */
export function ruleMatches(r: MsgRule, f: MsgFacts): boolean {
  if (!r.enabled) return false;
  if (!(r.type || r.from || r.to || r.at || r.subject || r.text || (r.olderThanDays ?? 0) > 0)) return false;
  if (r.type && !r.type.toUpperCase().includes(f.type.toUpperCase())) return false;
  if (r.from && !wild(r.from, f.from)) return false;
  if (r.to && !wild(r.to, f.to)) return false;
  if (r.at && !wild(r.at, f.at.split('.')[0]) && !wild(r.at, f.at)) return false;
  if (r.subject && !contains(r.subject, f.subject)) return false;
  if (r.text && !contains(r.text, f.body)) return false;
  if ((r.olderThanDays ?? 0) > 0) {
    const o = originDate(f.headers);
    if (o === null || (f.now ?? Date.now()) - o <= r.olderThanDays! * DAY) return false;
  }
  return true;
}

/** The status a new message gets: '' (normal), K, A or H, and why. */
export function filterMessage(cfg: MsgFilterConfig | undefined, f: MsgFacts, dataDir: string): { status: '' | 'K' | 'A' | 'H'; why: string } {
  if (!cfg) return { status: '', why: '' };
  for (const r of cfg.rules ?? []) {
    if (!ruleMatches(r, f)) continue;
    return { status: r.action === 'kill' ? 'K' : r.action === 'archive' ? 'A' : 'H', why: `rule "${r.name || '(no name)'}"` };
  }
  if (cfg.program) {
    const exe = path.isAbsolute(cfg.program) ? cfg.program : path.join(dataDir, cfg.program);
    const tmp = path.join(os.tmpdir(), `fbbng-mf-${process.pid}-${Date.now()}.txt`);
    try {
      fs.writeFileSync(tmp, `${f.headers}\r\nTitle: ${f.subject}\r\n\r\n${f.body.replace(/\n/g, '\r\n')}\r\n`, 'latin1');
      const r = spawnSync(exe, [tmp, f.type, f.from, f.to, '0'], { timeout: 15_000, cwd: path.dirname(exe) });
      const code = r.error ? -1 : r.status ?? -1;
      if (code === 1) return { status: 'K', why: 'M_FILTER program' };
      if (code === 2) return { status: 'A', why: 'M_FILTER program' };
      if (code === 3) return { status: 'H', why: 'M_FILTER program' };
    } finally { try { fs.unlinkSync(tmp); } catch { /* gone */ } }
  }
  return { status: '', why: '' };
}
