/**
 * File Name codepage.ts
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
 * Part of : Shared – Text
 * Purpose : The character sets a BBS may use: DOS code pages 437 and 850, Latin-1 and UTF-8.
 *
 * Received text is kept as it came, one character per byte ("latin1" string), and turned into real letters here. So a
 * message that was downloaded earlier can be shown in any character set.
 */
/** A character set a connection or a message can have. */
export type Charset = 'latin1' | 'cp437' | 'cp850' | 'utf8';
/** All of them, with the names the user sees. */
export const CHARSETS: [Charset, string][] = [['latin1', 'Latin-1 (Western Europe)'], ['cp437', 'CP437 (DOS, line drawings)'], ['cp850', 'CP850 (DOS, Western Europe)'], ['utf8', 'UTF-8']];

/** Bytes 0x80 to 0xFF. The lower 128 are ASCII in both. */
const HIGH: Partial<Record<Charset, string>> = {
  cp437: 'ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒáíóúñÑªº¿⌐¬½¼¡«»░▒▓│┤╡╢╖╕╣║╗╝╜╛┐└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■\u00a0',
  cp850: 'ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜø£Ø×ƒáíóúñÑªº¿®¬½¼¡«»░▒▓│┤ÁÂÀ©╣║╗╝¢¥┐└┴┬├─┼ãÃ╚╔╩╦╠═╬¤ðÐÊËÈıÍÎÏ┘┌█▄¦Ì▀ÓßÔÒõÕµþÞÚÛÙýÝ¯´\u00ad±‗¾¶§÷¸°¨·¹³²■\u00a0',
};

const bytesOf = (raw: string) => Uint8Array.from(raw, c => c.charCodeAt(0));

/** Received text (one character per byte) as real letters. Text that has other letters already is left as it is. */
export function decodeBytes(raw: string, cs: Charset): string {
  if (!isBytes(raw)) return raw;
  if (cs === 'utf8') return new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytesOf(raw));
  const high = HIGH[cs];   // none for Latin-1
  return high ? raw.replace(/[\x80-\xff]/g, c => high[c.charCodeAt(0) - 128]) : raw;
}

/** Whether a character can be sent in this character set. */
export function canSend(c: string, cs: Charset): boolean {
  const n = c.codePointAt(0)!;
  return n < 128 || cs === 'utf8' || (HIGH[cs]?.includes(c) ?? n < 256);
}

/** Text as it goes out, one character per byte. What the character set does not have becomes "?". */
export function encodeBytes(text: string, cs: Charset): string {
  if (cs === 'utf8') { let s = ''; for (const b of new TextEncoder().encode(text)) s += String.fromCharCode(b); return s; }
  const high = HIGH[cs];
  return Array.from(text, c => (!canSend(c, cs) ? '?' : !high || c < '\x80' ? c : String.fromCharCode(128 + high.indexOf(c)))).join('');
}

/** Whether this can be text as it was received: nothing above one byte. */
export function isBytes(s: string): boolean { return !/[^\x00-\xff]/.test(s); }

/** Whether it has anything besides ASCII, so that the character set matters. */
export const hasHighBytes = (s: string) => /[\x80-\xff]/.test(s) && isBytes(s);

/** Whether received text has DOS line drawings: runs of lines or blocks, or upright lines standing free in three places. */
export function hasLineDrawing(raw: string): boolean {
  return /\xc4{3}|\xcd{3}|[\xb0-\xb2\xdb]{4}/.test(raw) || (raw.match(/(?:^|[ \xb3])[\xb3\xba](?=[ \xb3\r\n]|$)/gm)?.length ?? 0) >= 3;
}

/** The character set a received message is most likely in; `usual` is the one its connection is set to. */
export function guessCharset(raw: string, usual: Charset = 'latin1'): Charset {
  if (!hasHighBytes(raw)) return usual;
  if (hasLineDrawing(raw)) {
    // many such bulletins say which one they want ("use code page 437 or 850"); the lines are the same in both
    const said = /(?:code\s*page|\bcp)\W{0,3}(437|850)/i.exec(raw)?.[1];
    return said ? (said === '850' ? 'cp850' : 'cp437') : usual === 'cp850' ? 'cp850' : 'cp437';
  }
  try { new TextDecoder('utf-8', { fatal: true }).decode(bytesOf(raw)); return 'utf8'; } catch { return usual === 'utf8' ? 'latin1' : usual; }
}
