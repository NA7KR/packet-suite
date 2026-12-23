/**
 * File Name maillist.ts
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
 * Part of : Main process – Mail
 * Purpose : Keeps the message list, the rules for downloading, and the messages.
 *
 * The mini BBS's message list: parsing BBS "L" listings (FBB, FBB-NG, BPQ and similar),
 * the user's rules (TO and subject words), picks, and what was downloaded.
 * One JSON file per connection in <data>/Mail, message texts beside it.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { MailRow, MailRules, MailState } from '../shared/types';

const TS = /^[PBTE][$NYFKHAD]?[A-Z$]?$/;
const DATE = /^(\d{1,2}-[A-Za-z]{3}(-\d{2})?|\d{4}\/\d{4}|\d{1,2}\/\d{1,2}(\/\d{2,4})?|\d{6}|\d{4}Z?)$/;

/** One listing line → row, or null for headers, prompts and anything else. */
export function parseListLine(line: string): MailRow | null {
  const l = line.replace(/\s+$/, '');
  const m = /^\s*(\d+)\s+/.exec(l);
  if (!m) return null;
  const num = Number(m[1]);
  // tokens with their positions, so the subject keeps its own spacing
  const toks: { t: string; end: number }[] = [];
  const re = /\S+/g;
  re.lastIndex = m[0].length;
  for (let x = re.exec(l); x && toks.length < 9; x = re.exec(l)) toks.push({ t: x[0], end: x.index + x[0].length });
  let i = 0;
  let date = '';
  if (toks[i] && DATE.test(toks[i].t)) { date = toks[i].t; i++; }       // BPQ: date before the type
  if (!toks[i] || !TS.test(toks[i].t)) return null;
  const ts = toks[i].t; i++;
  if (!toks[i] || !/^\d+$/.test(toks[i].t)) return null;
  const size = Number(toks[i].t); i++;
  const to = toks[i]?.t; i++;
  if (!to) return null;
  // @BBS: always with '@' on BPQ-style lines (date first); on FBB lines a call-like column
  // followed by the sender (not straight by the date: then this column is the sender, @BBS blank)
  let at = '';
  const callish = (t?: { t: string }) => !!t && /^[A-Z0-9#.-]+$/i.test(t.t) && !DATE.test(t.t);
  if (toks[i] && (toks[i].t.startsWith('@') || (!date && callish(toks[i]) && callish(toks[i + 1])))) { at = toks[i].t.replace(/^@/, ''); i++; }
  const from = toks[i]?.t ?? ''; i++;
  if (!from) return null;
  if (!date && toks[i] && DATE.test(toks[i].t)) { date = toks[i].t; i++; }
  if (toks[i] && /^\d{4}Z?$/.test(toks[i].t)) i++;                      // a time after the date
  const subject = toks[i - 1] ? l.slice(toks[i - 1].end).trim() : '';
  return { num, ts: ts.toUpperCase(), size, to: to.toUpperCase(), at: at.toUpperCase(), from: from.toUpperCase(), date, subject, seen: Date.now() };
}

/** Every message line in a BBS's listing. */
export function parseListing(text: string): MailRow[] {
  const out: MailRow[] = [];
  for (const line of text.split(/\r\n|\r|\n/)) { const r = parseListLine(line); if (r) out.push(r); }
  return out;
}

const base = (c: string) => c.toUpperCase().replace(/-\d+$/, '');

/** What the BBS answered to "K n". '' = not understood (a node prompt, another language, a read-only port). */
export function killAnswer(text: string): 'killed' | 'missing' | 'refused' | '' {
  if (/only kill your own|not your (message|msg)/i.test(text)) return 'refused';
  if (/\b(message|msg)\b[^\r\n]*(does not exist|doesn't exist|not found)|no such (message|msg)/i.test(text)) return 'missing';
  if (/\b(killed|deleted|erased)\b/i.test(text) && !/\bnot (killed|deleted|erased)\b/i.test(text)) return 'killed';
  return '';
}

/** Messages to fetch: personal mail for me always, rule matches, and picks — not yet downloaded, not killed or about to be. */
export function toDownload(st: MailState, mycall: string): number[] {
  const me = base(mycall || '');
  const subj = st.rules.subjects.map(s => s.toLowerCase()).filter(Boolean);
  const tos = new Set(st.rules.to.map(t => t.toUpperCase()));
  return st.rows
    .filter(r => !st.got[r.num] && !st.kills?.includes(r.num) && !/K/.test(r.ts.slice(1)))
    .filter(r =>
      (r.ts[0] === 'P' && me && base(r.to) === me) ||
      tos.has(r.to) ||
      subj.some(s => r.subject.toLowerCase().includes(s)) ||
      st.picks.includes(r.num))
    .map(r => r.num)
    .sort((a, b) => a - b);
}

/** Why a row is wanted, for the list's badge. */
export function wantReason(st: MailState, r: MailRow, mycall: string): 'mine' | 'to' | 'subject' | 'pick' | '' {
  if (r.ts[0] === 'P' && mycall && base(r.to) === base(mycall)) return 'mine';
  if (st.rules.to.some(t => t.toUpperCase() === r.to)) return 'to';
  if (st.rules.subjects.some(s => s && r.subject.toLowerCase().includes(s.toLowerCase()))) return 'subject';
  if (st.picks.includes(r.num)) return 'pick';
  return '';
}

/** The lists of all BBSs, on disk and in memory. */
export class MailStore {
  private cache = new Map<string, MailState>();
  constructor(private dir: () => string) {}

  /** The list's file. The id is cleaned, so it cannot point elsewhere. */
  private file(profileId: string) { return path.join(this.dir(), `${profileId.replace(/[^\w-]/g, '_')}.json`); }
  /** The folder of the message texts. */
  textDir(profileId: string) { return path.join(this.dir(), profileId.replace(/[^\w-]/g, '_')); }

  /** One BBS's list; an empty one when it is new. What is returned is the live object: call save after changing it. */
  get(profileId: string, title = ''): MailState {
    let s = this.cache.get(profileId);
    if (!s) {
      try { s = JSON.parse(fs.readFileSync(this.file(profileId), 'utf8')) as MailState; } catch { /* new */ }
      s ??= { profileId, title, lastNum: 0, rows: [], rules: { to: [], subjects: [] }, picks: [], got: {}, lastRefresh: 0, compressed: false };
      s.rules ??= { to: [], subjects: [] };
      s.picks ??= [];
      s.got ??= {};
      this.cache.set(profileId, s);
    }
    if (title) s.title = title;
    return s;
  }

  /** Writes the list in one step (written beside it, then renamed). */
  save(s: MailState) {
    fs.mkdirSync(this.dir(), { recursive: true });
    const f = this.file(s.profileId);
    fs.writeFileSync(f + '.tmp', JSON.stringify(s));
    fs.renameSync(f + '.tmp', f);
  }

  /** New rows from a listing; keeps the newest 2000. */
  merge(s: MailState, rows: MailRow[]): number {
    const have = new Map(s.rows.map(r => [r.num, r]));
    let added = 0;
    for (const r of rows) {
      const old = have.get(r.num);
      if (old) { old.ts = r.ts; continue; }
      have.set(r.num, r); added++;
    }
    s.rows = [...have.values()].sort((a, b) => b.num - a.num).slice(0, 2000);
    s.lastNum = Math.max(s.lastNum, ...rows.map(r => r.num), 0);
    return added;
  }

  /** Cleans and saves the rules, at most 100 of each. */
  setRules(profileId: string, rules: MailRules) {
    const s = this.get(profileId);
    const clean = (a: string[]) => [...new Set(a.map(x => String(x).trim()).filter(Boolean))].slice(0, 100);
    s.rules = { to: clean(rules.to).map(t => t.toUpperCase()), subjects: clean(rules.subjects) };
    this.save(s);
    return s;
  }

  /** Ticks or unticks messages; ones downloaded or not in the list are left out. */
  setPicks(profileId: string, nums: number[], on: boolean) {
    const s = this.get(profileId);
    const set = new Set(s.picks);
    for (const n of nums) on ? set.add(n) : set.delete(n);
    if (on) s.kills = (s.kills ?? []).filter(n => !nums.includes(n));   // wanted after all: don't kill it
    s.picks = [...set].filter(n => s.rows.some(r => r.num === n) && !s.got[n]).sort((a, b) => a - b);
    this.save(s);
    return s;
  }

  /** Keeps a downloaded message. The caller saves the list. */
  saveText(s: MailState, num: number, text: string, compressed: boolean) {
    const d = this.textDir(s.profileId);
    fs.mkdirSync(d, { recursive: true });
    const f = path.join(d, `${num}.txt`);
    fs.writeFileSync(f, text, 'latin1');
    s.got[num] = { file: f, ts: Date.now(), read: false, compressed };
    s.picks = s.picks.filter(n => n !== num);
  }

  /** A message's text, now marked as read; null when it is not here. */
  readText(profileId: string, num: number): string | null {
    const s = this.get(profileId);
    const g = s.got[num];
    if (!g) return null;
    try {
      const t = fs.readFileSync(g.file, 'latin1');
      if (!g.read) { g.read = true; this.save(s); }
      return t;
    } catch { return null; }
  }

  /** Delete the copies here. Personal mail to me that was read is also queued to be killed on the BBS. */
  forget(profileId: string, nums: number[], mycall: string) {
    const s = this.get(profileId);
    for (const n of nums) {
      const g = s.got[n];
      const r = s.rows.find(x => x.num === n);
      if (g?.read && r?.ts[0] === 'P' && !/K/.test(r.ts.slice(1)) && mycall && base(r.to) === base(mycall)) s.kills = [...new Set([...(s.kills ?? []), n])];
      if (g) { try { fs.unlinkSync(g.file); } catch { /* gone */ } delete s.got[n]; }
    }
    this.save(s);
    return s;
  }
}
