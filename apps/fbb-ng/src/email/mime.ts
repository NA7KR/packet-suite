/**
 * File Name mime.ts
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
 * Part of : Email gateway
 * Purpose : Takes an email apart: headers, text and the new part of a reply.
 *
 * Just enough MIME for the email gateway: headers (folded, RFC 2047 words), multipart bodies,
 * base64 / quoted-printable, charsets, and cutting a reply down to the new text.
 * No packages needed.
 */

/** An email, taken apart. */
export interface ParsedMail {
  /** header names lower-case, values unfolded, in order (first = top) */
  headers: [string, string][];
  /** the readable text: text/plain, else text/html without tags */
  text: string;
}

export function header(m: ParsedMail, name: string): string {
  return m.headers.find(([k]) => k === name.toLowerCase())?.[1] ?? '';
}

export function headersAll(m: ParsedMail, name: string): string[] {
  return m.headers.filter(([k]) => k === name.toLowerCase()).map(([, v]) => v);
}

/** The headers and the body; the empty line is between them. */
function splitHead(raw: Buffer): { head: string; body: Buffer } {
  const s = raw.toString('latin1');
  let i = s.indexOf('\r\n\r\n'), skip = 4;
  const j = s.indexOf('\n\n');
  if (i < 0 || (j >= 0 && j < i)) { i = j; skip = 2; }
  if (i < 0) return { head: s, body: Buffer.alloc(0) };
  return { head: s.slice(0, i), body: raw.subarray(i + skip) };
}

/** The header lines, with folded lines put back together. */
function parseHeaders(head: string): [string, string][] {
  const out: [string, string][] = [];
  for (const line of head.replace(/\r\n/g, '\n').split('\n')) {
    if (/^[ \t]/.test(line) && out.length) { out[out.length - 1][1] += ' ' + line.trim(); continue; }
    const c = line.indexOf(':');
    if (c > 0) out.push([line.slice(0, c).trim().toLowerCase(), line.slice(c + 1).trim()]);
  }
  return out;
}

/** a header parameter: boundary="x", charset=utf-8 */
export function param(value: string, name: string): string {
  const m = new RegExp(`(?:^|;)\\s*${name}\\s*=\\s*(?:"([^"]*)"|([^;\\s]+))`, 'i').exec(value);
  return m ? (m[1] ?? m[2] ?? '') : '';
}

/** Bytes to text. An unknown character set is read as Latin-1 rather than refused. */
export function decodeCharset(b: Buffer, charset: string): string {
  const cs = (charset || 'us-ascii').toLowerCase().trim();
  if (cs === 'us-ascii' || cs === 'ascii') return b.toString('latin1');
  try { return new TextDecoder(cs, { fatal: false }).decode(b); } catch { return b.toString('latin1'); }
}

/** Undo quoted-printable. */
function decodeQP(s: string): Buffer {
  const t = s.replace(/=\r?\n/g, '');
  const out: number[] = [];
  for (let i = 0; i < t.length; i++) {
    if (t[i] === '=' && /^[0-9A-F]{2}$/i.test(t.slice(i + 1, i + 3))) { out.push(parseInt(t.slice(i + 1, i + 3), 16)); i += 2; }
    else out.push(t.charCodeAt(i) & 0xff);
  }
  return Buffer.from(out);
}

/** Undo the way the body was packed for sending. */
function decodeBody(body: Buffer, cte: string): Buffer {
  const e = cte.toLowerCase().trim();
  if (e === 'base64') return Buffer.from(body.toString('latin1').replace(/[^A-Za-z0-9+/=]/g, ''), 'base64');
  if (e === 'quoted-printable') return decodeQP(body.toString('latin1'));
  return body;
}

/** =?utf-8?B?...?= and =?iso-8859-1?Q?...?= in headers */
export function decodeWords(s: string): string {
  return s
    .replace(/(=\?[^?]+\?[BQ]\?[^?]*\?=)\s+(?==\?)/gi, '$1')
    .replace(/=\?([^?]+)\?([BQ])\?([^?]*)\?=/gi, (_, cs: string, enc: string, txt: string) => {
      const b = enc.toUpperCase() === 'B' ? Buffer.from(txt, 'base64') : decodeQP(txt.replace(/_/g, ' '));
      return decodeCharset(b, cs.replace(/\*.*$/, ''));
    });
}

/** The text of an HTML mail; used only when there is no plain text. */
function htmlToText(html: string): string {
  return html
    .replace(/<(script|style|head)[\s\S]*?<\/\1>/gi, '')
    .replace(/<blockquote[\s\S]*$/i, '') // a reply's quote starts here in most mail programs
    .replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|tr|li|h\d)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
}

/** One part of a mail in several parts. */
interface Part { headers: [string, string][]; body: Buffer }

/** Every part that is not itself a container, at most 8 levels deep. */
function leafParts(p: Part, out: Part[], depth = 0) {
  const ct = p.headers.find(([k]) => k === 'content-type')?.[1] ?? 'text/plain';
  const boundary = param(ct, 'boundary');
  if (/^multipart\//i.test(ct) && boundary && depth < 8) {
    const s = p.body.toString('latin1');
    const pieces = s.split(new RegExp(`\\r?\\n?--${boundary.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:--)?[ \\t]*\\r?\\n?`));
    for (const piece of pieces.slice(1)) {
      if (!piece.trim()) continue;
      const { head, body } = splitHead(Buffer.from(piece, 'latin1'));
      leafParts({ headers: parseHeaders(head), body }, out, depth + 1);
    }
  } else out.push(p);
}

/** Take a raw email apart. */
export function parseMail(raw: Buffer): ParsedMail {
  const { head, body } = splitHead(raw);
  const headers = parseHeaders(head);
  const leaves: Part[] = [];
  leafParts({ headers, body }, leaves);
  /** The first part of this type that is not an attachment. */
  const pick = (re: RegExp) => leaves.find(l => {
    const ct = l.headers.find(([k]) => k === 'content-type')?.[1] ?? 'text/plain';
    const disp = l.headers.find(([k]) => k === 'content-disposition')?.[1] ?? '';
    return re.test(ct) && !/attachment/i.test(disp);
  });
  const textPart = pick(/^text\/plain/i) ?? (leaves.length === 1 && !leaves[0].headers.some(([k]) => k === 'content-type') ? leaves[0] : undefined);
  const htmlPart = textPart ? undefined : pick(/^text\/html/i);
  let text = '';
  const part = textPart ?? htmlPart;
  if (part) {
    const ct = part.headers.find(([k]) => k === 'content-type')?.[1] ?? '';
    const cte = part.headers.find(([k]) => k === 'content-transfer-encoding')?.[1] ?? '';
    text = decodeCharset(decodeBody(part.body, cte), param(ct, 'charset'));
    if (htmlPart) text = htmlToText(text);
  }
  return { headers: headers.map(([k, v]) => [k, k === 'subject' || k === 'from' ? decodeWords(v) : v]), text: text.replace(/\r\n?/g, '\n') };
}

/** the address part of a From: header, lower case */
export function addressOf(from: string): string {
  const m = /<([^<>@\s]+@[^<>\s]+)>/.exec(from) ?? /([^\s<>"@,;]+@[^\s<>",;]+)/.exec(from);
  return (m?.[1] ?? '').toLowerCase();
}

/** The new text of a reply: everything above the quoted original and the signature. */
export function replyText(text: string): string {
  const lines = text.replace(/\r/g, '').split('\n');
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    const two = `${l} ${lines[i + 1] ?? ''}`;
    if (/^>/.test(l)) break;
    if (/^On\b.*\bwrote:\s*$/i.test(l) || (/^On\b/i.test(l) && /\bwrote:\s*$/i.test(two) && !/\bwrote:/i.test(l) && l.length > 20)) break;
    if (/^-{2,}\s*Original Message\s*-{2,}/i.test(l) || /^_{10,}\s*$/.test(l)) break;
    if (/^(From|Sent|Von|De|Van):\s/i.test(l) && /^(Sent|Date|To|Subject|Gesendet|Envoy|Verzonden):/i.test(lines[i + 1] ?? '')) break;
    if (/^--\s*$/.test(l)) break; // signature
    if (/^Sent from my /i.test(l.trim())) break;
    out.push(l);
  }
  return out.join('\n').replace(/\s+$/, '').replace(/^\s*\n/, '');
}

/** Text a packet BBS can carry: Latin-1, typographic quotes made plain. */
export function toPacketText(s: string): string {
  return s
    .replace(/[‘’‚′]/g, "'").replace(/[“”„″]/g, '"')
    .replace(/[–—]/g, '-').replace(/…/g, '...').replace(/ /g, ' ').replace(/​/g, '')
    .replace(/[^\n\t\x20-\x7e\xa0-\xff]/g, '?');
}
