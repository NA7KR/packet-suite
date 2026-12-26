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
 * Purpose : Reads the BBS's answers and lists, and decides what is downloaded.
 *
 * The mini BBS's message list: parsing BBS "L" listings (FBB, FBB-NG, BPQ and similar), the user's rules
 * (TO and subject words) and picks, and what a BBS says when mail is killed or sent. Kept in mailfile.ts.
 */
import type { MailRow, MailState, MailWant } from '../shared/types';
import { baseCall as base } from '../shared/mailtext';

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

/** What the BBS answered to "K n". '' = not understood (a node prompt, another language, a read-only port). */
export function killAnswer(text: string): 'killed' | 'missing' | 'refused' | '' {
  if (/only kill your own|not your (message|msg)/i.test(text)) return 'refused';
  if (/\b(message|msg)\b[^\r\n]*(does not exist|doesn't exist|not found)|no such (message|msg)/i.test(text)) return 'missing';
  if (/\b(killed|deleted|erased)\b/i.test(text) && !/\bnot (killed|deleted|erased)\b/i.test(text)) return 'killed';
  return '';
}

/** A BBS says what it is when one connects: "[FBB-7.0-AB1FHMRX$]", "[BPQ-6.0.24.1-B2FWIHJM$]", "[JNOS-2.0-B1FHIM$]". A node does not. */
export const isBbsGreeting = (greeting: string) => /\[[A-Za-z0-9]+-[^\]\r\n]*\$[^\]\r\n]*\]/.test(greeting);

/** The BBS asks for the title, in the languages BBSs have. Only the last lines count: help text may come before. */
export const asksTitle = (text: string) => /\b(title|subject|titel|titre|t[ií]tulo|titolo|betreff|sujet|onderwerp|asunto|oggetto)\b/i.test(text.trimEnd().split(/[\r\n]+/).slice(-2).join('\n'));

/** The command itself was not known: this is a node or a shell, not the BBS. */
export const notABbs = (text: string) => /(unknown|invalid|illegal|bad) command|command not (found|known)|not recognized|\b(what|eh|huh)\?/i.test(text);

/** What the BBS said after the end of a message: its number and BID there, refused, or not understood. */
export function sendAnswer(text: string): { ok: 'sent' | 'refused' | ''; num: number; bid: string; said: string } {
  const lines = text.replace(/[\s\S]*\/EX[^\S\r\n]*[\r\n]+/i, '').split(/[\r\n]+/).map(l => l.trim()).filter(l => l && !/>$/.test(l));
  const said = lines.slice(-4).join(' ').slice(0, 200);
  const num = Number(/\b(?:msg|message|mail|mid|nr)\b\s*(?:#|nr\.?|no\.?|number)?\s*:?\s*#?\s*(\d+)/i.exec(said)?.[1] ?? 0);
  const bid = /\bbid\b\s*:?\s*(\S+)/i.exec(said)?.[1]?.replace(/[.,;]$/, '') ?? '';
  const bad = /cancel|abort|refused|reject|error|too long|not (sent|stored|saved|accepted|allowed)|invalid|denied/i.test(said);
  const good = num > 0 || /\b(saved|stored|queued|accepted|sent|filed|received)\b/i.test(said);
  return { ok: bad ? 'refused' : good ? 'sent' : '', num, bid, said };
}

/** Why a row is wanted, for the list's badge. */
export function wantReason(st: MailState, r: MailRow, mycall: string): MailWant | '' {
  const me = base(mycall || '');
  if (r.ts[0] === 'P' && me && base(r.to) === me) return 'mine';
  if (r.ts[0] === 'P' && me && base(r.from) === me) return 'sent';
  if (st.rules.to.some(t => t.toUpperCase() === r.to)) return 'to';
  if (st.rules.subjects.some(s => s && r.subject.toLowerCase().includes(s.toLowerCase()))) return 'subject';
  if (st.picks.includes(r.num)) return 'pick';
  return '';
}

/**
 * Messages to fetch: personal mail to and from me always, rule matches, and picks. Not what was fetched before (also when it
 * was deleted here since), and not what is gone on the BBS.
 */
export function toDownload(st: MailState, mycall: string): number[] {
  return st.rows
    .filter(r => !st.got[r.num] && !/K/.test(r.ts.slice(1)) && wantReason(st, r, mycall))
    .map(r => r.num)
    .sort((a, b) => a - b);
}
