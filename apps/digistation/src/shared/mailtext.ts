/**
 * File Name mailtext.ts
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
 * Part of : Shared – Mail
 * Purpose : What a mail text and address need before they are shown, answered or sent.
 *
 * No files and no connection here: the main process and the Mail window use the same rules.
 */
import type { MailDraft } from './types';
import { canSend, type Charset } from './codepage.js';

/** A callsign without its SSID, for comparing. */
export const baseCall = (c: string) => c.toUpperCase().replace(/-\d+$/, '');

export const SUBJECT_MAX = 60, TEXT_MAX = 60_000, TO_MAX = 20;

/** The BBS's own header lines at the top of a message ("From: …", "Bid: …"), and the text below them. */
export function splitMail(text: string): { head: string; body: string } {
  const lines = text.split('\n');
  let i = 0;
  while (i < lines.length && !lines[i].trim()) i++;
  const from = i;
  while (i < lines.length && i - from < 16 && /^[A-Za-z][\w /#.-]{0,20}\s*:/.test(lines[i]) && !/^R:/.test(lines[i])) i++;
  const head = lines.slice(from, i).join('\n');
  const isHead = /^from\s*:/im.test(head) && /^(title|subject|bid)\s*:/im.test(head);
  const body = (isHead ? lines.slice(i) : lines).join('\n').replace(/^\s*\n/, '').replace(/\n\[End of message[^\]\n]*\]\s*$/i, '').replace(/\s+$/, '');
  return { head: isHead ? head : '', body };
}

/** The BBS a message was written on, from its last R: line: a reply finds its way back there. '' if there is none. */
export function homeBbs(text: string): string {
  let at = '';
  for (const m of text.matchAll(/^R:\d{6}\/\d{4}Z?\s+(?:\d*@:?|@:)([A-Z0-9][A-Z0-9.#-]*)/gim)) at = m[1].toUpperCase();
  return at;
}

/** "k7ek, n2mh@n2mh.nj.usa" → each address as the BBS wants it. Throws in the user's words when one is not possible. */
export function addresses(to: string): string[] {
  const list = to.toUpperCase().replace(/\s*@\s*/g, '@').split(/[\s,;]+/).filter(Boolean).map(a => {
    const [call, at, more] = a.split('@');
    const c = baseCall(call);
    if (!/^[A-Z0-9]{1,6}$/.test(c) || more !== undefined || (at !== undefined && !/^[A-Z0-9#][A-Z0-9.#-]{0,60}$/.test(at)))
      throw new Error('"' + a.slice(0, 80) + '" is no packet address. Use a callsign, or CALL@BBS.');
    return at ? c + '@' + at : c;
  });
  if (!list.length) throw new Error('Who is it for? Fill in To.');
  if (list.length > TO_MAX) throw new Error('At most ' + TO_MAX + ' addresses for one message.');
  return [...new Set(list)];
}

/** Whether a draft can go to the BBS: subject and text are there and not too long. Throws in the user's words. */
export function checkDraft(d: MailDraft): void {
  if (!d.subject.trim()) throw new Error('Give it a subject: a BBS cancels a message without one.');
  if (!d.text.trim()) throw new Error('The message is empty.');
  if (d.text.length > TEXT_MAX) throw new Error('The message is too long for a BBS (more than ' + TEXT_MAX / 1000 + ' kB).');
}

const FOLD: Record<string, string> = { '\u2018': "'", '\u2019': "'", '\u201c': '"', '\u201d': '"', '\u2013': '-', '\u2014': '-', '\u2026': '...', '\u20ac': 'EUR', '\u00a0': ' ' };

/** One line of text without control characters, and without what the connection's character set cannot send. */
export function wireLine(s: string, charset: Charset): string {
  // eslint-disable-next-line no-control-regex
  const t = s.replace(/\t/g, '    ').replace(/[\x00-\x1f\x7f]/g, '');
  return charset === 'utf8' ? t : [...t].map(c => FOLD[c] ?? (canSend(c, charset) ? c : '?')).join('');
}

/**
 * A message's text as the lines that go to the BBS: at most 79 characters, as packet stations expect. A line that would
 * end or cancel the message on the BBS ("/EX") gets a dot in front, or the rest would be taken for commands.
 */
export function wireLines(text: string, charset: Charset = 'latin1'): string[] {
  const out: string[] = [];
  for (const raw of text.replace(/\r\n?/g, '\n').replace(/\s+$/, '').split('\n')) {
    let l = wireLine(raw, charset).replace(/\s+$/, '');
    while (l.length > 79) {
      const cut = l.lastIndexOf(' ', 79);
      out.push(l.slice(0, cut > 20 ? cut : 79).trimEnd());
      l = l.slice(cut > 20 ? cut + 1 : 79);
    }
    out.push(l);
  }
  return out.map(l => (/^\s*(\/|\*\*\*\s*END|NNNN)/i.test(l) ? '. ' + l.trimStart() : l));
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/** The date in a BBS's list as a time. Without a year it is the latest one that fits, without a time it is midnight here; not understood: when it was seen. */
export function listDate(date: string, seen: number): number {
  const m = /^(\d{1,2})-([A-Za-z]{3})(?:-(\d{2}))?$/.exec(date), n = /^(\d{2})(\d{2})\/(\d{2})(\d{2})$/.exec(date);
  const mon = m ? MONTHS.indexOf(m[2].toLowerCase()) : n ? Number(n[1]) - 1 : -1;
  if (mon < 0 || mon > 11) return seen;
  const year = new Date(seen).getUTCFullYear();
  const at = (y: number) => (m ? new Date(y, mon, Number(m[1])).getTime() : Date.UTC(y, mon, Number(n![2]), Number(n![3]), Number(n![4])));
  const t = m?.[3] ? at(2000 + Number(m[3])) : at(year) > seen + 2 * 86_400_000 ? at(year - 1) : at(year);
  // a list without the time of day: today's mail keeps the time it was first seen
  return m && new Date(t).toDateString() === new Date(seen).toDateString() ? seen : t;
}
