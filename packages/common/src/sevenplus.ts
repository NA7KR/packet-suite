/**
 * File Name sevenplus.ts
 * NA7KR Packet Suite - Common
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
 * Part of : Shared code
 * Purpose : 7PLUS files. FBB-NG and DigiStation both use this copy.
 *
 * An implementation of the 7PLUS v2.2 file format (by Axel Bauda, DG1BBQ), written from the
 * format description in docs/7plus-format.md only.
 *
 * Text is handled as "latin1" strings: one character per byte. Section numbers in the comments
 * refer to that description.
 */

// ------------------------------------------------------------------------------------------
// Alphabet (section 1): 216 printable byte values, each standing for one radix-216 digit.

const RADIX = 216;

/** digit value -> character */
const DIGIT_CHARS: string[] = [];
/** byte value -> digit value, or -1 when the byte is not part of the alphabet */
const DIGIT_OF = new Int16Array(256).fill(-1);

(function buildAlphabet() {
  const ranges: [number, number][] = [[0x21, 0x29], [0x2b, 0x7e], [0x80, 0x90], [0x92, 0x92], [0x94, 0xfc]];
  for (const [lo, hi] of ranges) {
    for (let b = lo; b <= hi; b++) {
      DIGIT_OF[b] = DIGIT_CHARS.length;
      DIGIT_CHARS.push(String.fromCharCode(b));
    }
  }
  if (DIGIT_CHARS.length !== RADIX) throw new Error('7plus: alphabet must have 216 characters');
})();

/** Write a value as `count` radix-216 digits, lowest digit first. */
function digits(value: number, count: number): string {
  let s = '';
  for (let i = 0; i < count; i++) {
    s += DIGIT_CHARS[value % RADIX];
    value = Math.floor(value / RADIX);
  }
  return s;
}

/** Read `count` radix-216 digits (lowest first) starting at `at`; -1 if any is not a digit. */
function undigits(line: string, at: number, count: number): number {
  let value = 0, scale = 1;
  for (let i = 0; i < count; i++) {
    const d = DIGIT_OF[line.charCodeAt(at + i) & 0xff];
    if (d < 0 || line.charCodeAt(at + i) > 0xff) return -1;
    value += d * scale;
    scale *= RADIX;
  }
  return value;
}

// ------------------------------------------------------------------------------------------
// CRC (section 2). The table is the ordinary CCITT/XMODEM one, but bytes are shifted in at the
// bottom of the register and the table is indexed with the register's old top byte.

const CRC_TABLE = new Uint16Array(256);
(function buildCrcTable() {
  for (let n = 0; n < 256; n++) {
    let c = n << 8;
    for (let bit = 0; bit < 8; bit++) c = (c & 0x8000 ? (c << 1) ^ 0x1021 : c << 1) & 0xffff;
    CRC_TABLE[n] = c;
  }
})();

function crcStep(crc: number, byte: number): number {
  return (CRC_TABLE[crc >> 8] ^ (((crc & 0xff) << 8) | (byte & 0xff))) & 0xffff;
}

/** CRC over characters [from, to) of a latin1 string. */
function crcOf(s: string, from = 0, to = s.length): number {
  let crc = 0;
  for (let i = from; i < to; i++) crc = crcStep(crc, s.charCodeAt(i));
  return crc;
}

/** CRC over a list of text lines, each followed by one LF byte. */
function crcOfLines(lines: string[]): number {
  let crc = 0;
  for (const l of lines) {
    for (let i = 0; i < l.length; i++) crc = crcStep(crc, l.charCodeAt(i));
    crc = crcStep(crc, 0x0a);
  }
  return crc;
}

/** The two trailing characters: CRC of the first 67 characters taken backwards, 15 bits. */
function tailCheck(first67: string): string {
  let crc = 0;
  for (let i = 66; i >= 0; i--) crc = crcStep(crc, first67.charCodeAt(i));
  return digits(crc & 0x7fff, 2);
}

// ------------------------------------------------------------------------------------------
// Small helpers

const BYTES_PER_LINE = 62;
const MAX_BLOCK_LINES = 512;
const MAX_PARTS = 255;
const MARKER = '\xb0\xb1\xb2';

/**
 * Can a file have these sizes? They come from another station's text and decide how much memory is set aside, so
 * anything 7PLUS itself could not have made (over 255 parts of 512 lines) is refused.
 */
function sizesOk(length: number, blockLines: number, parts = MAX_PARTS): boolean {
  return blockLines > 0 && blockLines <= MAX_BLOCK_LINES && parts > 0 && parts <= MAX_PARTS
    && length >= 0 && Math.ceil(length / BYTES_PER_LINE) <= parts * blockLines;
}

const hex = (n: number, width: number) => n.toString(16).toUpperCase().padStart(width, '0');
const splitLines = (text: string) => text.split(/\r\n|\r|\n/);
const joinLines = (lines: string[]) => lines.join('\n') + '\n';
const isHex = (s: string) => /^[0-9A-Fa-f]+$/.test(s);

// ------------------------------------------------------------------------------------------
// Data lines (section 3)

/** Encode 62 bytes (shorter input is padded with zero bytes) as one 69-character line. */
function encodeCodeLine(bytes: Buffer, lineNo: number): string {
  let body = '';
  for (let half = 0; half < 2; half++) {
    // 31 bytes as one big-endian 248-bit number, cut into eight 31-bit pieces, top piece first
    let big = 0n;
    for (let i = 0; i < 31; i++) big = (big << 8n) | BigInt(bytes[half * 31 + i] ?? 0);
    for (let piece = 7; piece >= 0; piece--) {
      const v = Number((big >> BigInt(piece * 31)) & 0x7fffffffn);
      body += digits(v, 4);
    }
  }
  const check = lineNo * 16384 + (crcOf(body) & 0x3fff);
  const first67 = body + digits(check, 3);
  return first67 + tailCheck(first67);
}

/** The 62 bytes of a code line and its number, or null when the check is wrong. */
export function readCodeLine(line: string): { lineNo: number; data: Buffer } | null {
  if (line.length < 67) return null;
  for (let i = 0; i < 67; i++) {
    const c = line.charCodeAt(i);
    if (c > 0xff || DIGIT_OF[c] < 0) return null;
  }
  const check = undigits(line, 64, 3);
  if ((check & 0x3fff) !== (crcOf(line, 0, 64) & 0x3fff)) return null;
  const data = Buffer.alloc(BYTES_PER_LINE);
  for (let half = 0; half < 2; half++) {
    let big = 0n;
    for (let piece = 0; piece < 8; piece++) {
      const v = undigits(line, half * 32 + piece * 4, 4);
      // a piece holds 31 bits; anything bigger cannot come from an encoder
      if (v < 0 || v > 0x7fffffff) return null;
      big = (big << 31n) | BigInt(v);
    }
    for (let i = 30; i >= 0; i--) {
      data[half * 31 + i] = Number(big & 0xffn);
      big >>= 8n;
    }
  }
  return { lineNo: Math.floor(check / 16384), data };
}

// ------------------------------------------------------------------------------------------
// Marker lines: header, file-name line, end line (section 4)

/** Finish a marker line: exactly 62 characters of text, the marker, X, check char, tail CRC. */
function markerLine(text62: string, x: string): string {
  const head = text62 + MARKER + x;
  const first67 = head + DIGIT_CHARS[crcOf(head) % RADIX];
  return first67 + tailCheck(first67);
}

/** Is the check character of a marker line right? */
export function mcrcOk(line: string): boolean {
  const at = line.indexOf('\xb0\xb1');
  if (at < 0) return false;
  const checkAt = at + 4; // marker is 3 characters, then X, then the check character
  if (line.length <= checkAt) return false;
  return line[checkAt] === DIGIT_CHARS[crcOf(line, 0, checkAt) % RADIX];
}

// ------------------------------------------------------------------------------------------
// 8.3 names (section 7)

/** The name as 8 + 3 characters, as the original program makes it. */
export function dosName(file: string): { base: string; ext: string } {
  const name = file.slice(Math.max(file.lastIndexOf('/'), file.lastIndexOf('\\')) + 1);
  const dot = name.lastIndexOf('.');
  let base = name, ext = '';
  if (dot > 0) { base = name.slice(0, dot); ext = name.slice(dot + 1); }
  // As the original program does: any character but a letter, digit, '-' or '_' becomes '_'
  // (spaces, dots in the base, punctuation, accented letters), then cut to 8 + 3.
  base = base.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 8);
  ext = ext.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 3);
  return { base: base || 'file', ext };
}

/** BASE.EXT (or BASE) in upper case, as shown in headers and reports. */
function headerName(file: string): string {
  const d = dosName(file);
  return (d.ext ? `${d.base}.${d.ext}` : d.base).toUpperCase();
}

// ------------------------------------------------------------------------------------------
// Encoding (section 5)

/** One part of an encoded file, ready to send. */
export interface EncodedPart { name: string; part: number; parts: number; text: string }

/** Make the 7PLUS parts of a file. */
export function encode(data: Buffer, fileName: string, opts: { linesPerPart?: number; timestamp?: number } = {}): EncodedPart[] {
  if (!data.length) throw new Error('7plus: cannot encode an empty file');
  const totalLines = Math.ceil(data.length / BYTES_PER_LINE);
  const asked = opts.linesPerPart && opts.linesPerPart > 0 ? Math.floor(opts.linesPerPart) : totalLines;
  const blockLines = Math.min(asked, MAX_BLOCK_LINES);
  const parts = Math.ceil(totalLines / blockLines);
  if (parts > MAX_PARTS) throw new Error('7plus: too many parts, use more lines per part');

  const timestamp = opts.timestamp ?? Math.floor(Date.now() / 1000);
  const plain = fileName.slice(Math.max(fileName.lastIndexOf('/'), fileName.lastIndexOf('\\')) + 1);
  const fullName = plain.slice(0, 60);
  const hdr = headerName(fileName);
  const { base } = dosName(fileName);

  const out: EncodedPart[] = [];
  for (let part = 1; part <= parts; part++) {
    const first = (part - 1) * blockLines;
    const count = Math.min(blockLines, totalLines - first);
    const lines: string[] = [];

    const headerText = ` go_7+. ${String(part).padStart(3, '0')} of ${String(parts).padStart(3, '0')} `
      + `${hdr.padEnd(12)} ${String(data.length).padStart(7, '0')} ${hex(count * 64, 4)} ${hex(blockLines, 3)} (7PLUS v2.2) `;
    lines.push(markerLine(headerText, '*'));
    if (part === 1) lines.push(markerLine(('/' + fullName).padEnd(62, '/').slice(0, 62), '*'));

    for (let n = 0; n < count; n++) {
      const at = (first + n) * BYTES_PER_LINE;
      lines.push(encodeCodeLine(data.subarray(at, at + BYTES_PER_LINE), n));
    }

    const partName = parts > 1 ? `${base.toUpperCase()}.P${hex(part, 2)}/${hex(parts, 2)}` : `${base.toUpperCase()}.7PL`;
    const endText = ` stop_7+. (${partName}) [${hex(timestamp, 0)}]`.padEnd(62).slice(0, 62);
    lines.push(markerLine(endText, '\xdb'));

    out.push({ name: partFileName(base, part, parts), part, parts, text: joinLines(lines) });
  }
  return out;
}

/** The usual file name of a part: name.p01, or name.7pl for a file in one part. */
function partFileName(base: string, part: number, parts: number): string {
  const b = base.toLowerCase();
  return parts > 1 ? `${b}.p${part.toString(16).padStart(2, '0')}` : `${b}.7pl`;
}

// ------------------------------------------------------------------------------------------
// Reading a part (section 6)

/** What the first and last lines of a part say. */
export interface PartHeader { part: number; parts: number; hdrName: string; length: number; blockLines: number; fullName: string; timestamp: number }
/** A part that was read: the good lines, and how many were damaged. */
export interface ParsedPart extends PartHeader { lines: Map<number, Buffer>; damaged: number }

/** Read a part, or null when there is no good header in this text. */
export function parsePart(text: string): ParsedPart | null {
  const lines = splitLines(text);
  let i = lines.findIndex(l => l.startsWith(' go_7+. '));
  if (i < 0 || !mcrcOk(lines[i])) return null;

  const fields = lines[i].slice(8).trim().split(/ +/);
  if (fields.length < 10) return null;
  const part = parseInt(fields[0], 10), parts = parseInt(fields[2], 10);
  const length = parseInt(fields[4], 10), blockLines = parseInt(fields[6], 16);
  if (!(part > 0) || !(length > 0) || !sizesOk(length, blockLines, parts) || part > parts) return null;

  const hdrName = fields[3].toLowerCase();
  let fullName = hdrName;
  i++;
  if (part === 1 && fields[9][3] === '*' && i < lines.length && mcrcOk(lines[i])) {
    const l = lines[i];
    const a = l.indexOf('/'), b = a < 0 ? -1 : l.indexOf('/', a + 1);
    if (b > a + 1 && b - a - 1 <= 60) fullName = l.slice(a + 1, b);
    i++;
  }

  const kept = new Map<number, Buffer>();
  let damaged = 0, timestamp = 0;
  for (; i < lines.length; i++) {
    const l = lines[i];
    if (l.startsWith(' stop_7+.')) {
      if (mcrcOk(l)) {
        const m = /\[([0-9A-Fa-f]+)\]/.exec(l);
        if (m) timestamp = parseInt(m[1], 16);
      }
      break;
    }
    if (!l.trim()) continue;
    const cl = readCodeLine(l);
    if (!cl || cl.lineNo >= blockLines) { damaged++; continue; }
    if (!kept.has(cl.lineNo)) kept.set(cl.lineNo, cl.data);
  }
  return { part, parts, hdrName, length, blockLines, fullName, timestamp, lines: kept, damaged };
}

// ------------------------------------------------------------------------------------------
// Error reports (section 8)

/** An error report: which lines the other side misses. */
export interface ErrReport { hdrName: string; fullName: string; blockLines: number; length: number; timestamp: number; missing: Map<number, number[]> }

/** Write an error report. */
export function makeErr(info: { hdrName: string; fullName: string; blockLines: number; length: number; timestamp: number }, missing: number[]): string {
  const bl = info.blockLines;
  const byPart = new Map<number, number[]>();
  for (const a of [...new Set(missing)].sort((x, y) => x - y)) {
    const p = Math.floor(a / bl) + 1;
    if (!byPart.has(p)) byPart.set(p, []);
    byPart.get(p)!.push(a % bl);
  }

  const hdr = headerName(info.hdrName);
  const body: string[] = [];
  const named = info.fullName && info.fullName.toLowerCase() !== info.hdrName.toLowerCase() ? ` /${info.fullName}/` : '';
  body.push(`7PLUS error report: ${hdr} ${hex(bl, 3)}${named} ${info.length}`);
  for (const p of [...byPart.keys()].sort((x, y) => x - y)) {
    body.push(hex(p, 2));
    const nums = byPart.get(p)!.map(n => hex(n, 3));
    // rows of 18 numbers, each full row ends in a space; FFF closes the part's last row
    let k = 0;
    for (; nums.length - k >= 18; k += 18) body.push(nums.slice(k, k + 18).join(' ') + ' ');
    body.push([...nums.slice(k), 'FFF'].join(' '));
  }
  body.push(`[${hex(info.timestamp, 0)}]`);
  body.push('00');
  const crc = crcOfLines(body);
  return joinLines([` go_text. ${dosName(info.hdrName).base.toUpperCase()}.ERR`, ...body, `CRC ${hex(crc, 4)}`, ' stop_text.']);
}

/** Read an error report, or null. */
export function parseErr(text: string): ErrReport | null {
  const lines = splitLines(text);
  const start = lines.findIndex(l => l.startsWith('7PLUS error report:'));
  if (start < 0) return null;
  const m = /^7PLUS error report:\s+(\S+)\s+([0-9A-Fa-f]+)\s+(?:\/([^/]*)\/\s+)?(\d+)/.exec(lines[start]);
  if (!m) return null;
  const hdrName = m[1].toLowerCase();
  const blockLines = parseInt(m[2], 16);
  const fullName = m[3] || hdrName;
  const length = parseInt(m[4], 10);
  if (!sizesOk(length, blockLines)) return null;

  // optional CRC check: the "00" line must be followed by "CRC xxxx"
  const end = lines.findIndex((l, k) => k > start && l === '00');
  if (end >= 0 && end + 1 < lines.length) {
    const c = /^CRC ([0-9A-Fa-f]{4})/.exec(lines[end + 1]);
    if (c && parseInt(c[1], 16) !== crcOfLines(lines.slice(start, end + 1))) return null;
  }

  const words = lines.slice(start + 1).join(' ').split(/\s+/).filter(Boolean);
  const missing = new Map<number, number[]>();
  let timestamp = 0;
  for (let w = 0; w < words.length; w++) {
    const word = words[w];
    if (word.startsWith('[')) {
      const t = /^\[([0-9A-Fa-f]*)/.exec(word);
      timestamp = t && t[1] ? parseInt(t[1], 16) : 0;
      break;
    }
    if (!isHex(word)) break;
    const part = parseInt(word, 16);
    if (part === 0) break;
    const list = missing.get(part) ?? [];
    for (w++; w < words.length && words[w].toUpperCase() !== 'FFF'; w++) {
      if (!isHex(words[w])) break;
      list.push(parseInt(words[w], 16));
    }
    missing.set(part, list);
  }
  return { hdrName, fullName, blockLines, length, timestamp, missing };
}

// ------------------------------------------------------------------------------------------
// Correction files (section 9)

/** A correction file that was read. */
export interface ParsedCor { hdrName: string; length: number; blockLines: number; timestamp: number; lines: Map<number, Buffer> }

/** Write the correction file that answers an error report. */
export function makeCor(data: Buffer, err: ErrReport, timestamp?: number): string {
  if (err.length && err.length !== data.length) throw new Error(`7plus: error report is for a ${err.length} byte file, this one has ${data.length}`);
  const bl = err.blockLines;
  const totalLines = Math.ceil(data.length / BYTES_PER_LINE);
  const body: string[] = [];
  body.push(`7PLUS correction: ${headerName(err.hdrName)} ${data.length} ${hex(bl, 3)}${timestamp !== undefined ? ` [${hex(timestamp, 0)}]` : ''}`);
  for (const [part, nums] of err.missing) {
    body.push(` P${hex(part, 2)}:`);
    for (const n of nums) {
      const abs = (part - 1) * bl + n;
      if (abs < 0 || abs >= totalLines) continue;
      body.push(` L${hex(n, 3)}:`);
      const at = abs * BYTES_PER_LINE;
      body.push(encodeCodeLine(data.subarray(at, at + BYTES_PER_LINE), n));
    }
  }
  body.push(' P00:');
  const crc = crcOfLines(body);
  return joinLines([` go_text. ${dosName(err.hdrName).base.toUpperCase()}.COR`, ...body, `CRC ${hex(crc, 4)}`, ' stop_text.']);
}

/** Read a correction file, or null. */
export function parseCor(text: string): ParsedCor | null {
  const lines = splitLines(text);
  const start = lines.findIndex(l => l.startsWith('7PLUS correction:'));
  if (start < 0) return null;
  const m = /^7PLUS correction:\s+(\S+)\s+(\d+)\s+([0-9A-Fa-f]+)(?:\s+\[([0-9A-Fa-f]+)\])?/.exec(lines[start]);
  if (!m) return null;
  const hdrName = m[1].toLowerCase();
  const length = parseInt(m[2], 10);
  const blockLines = parseInt(m[3], 16);
  const timestamp = m[4] ? parseInt(m[4], 16) : 0;
  if (!(length > 0) || !sizesOk(length, blockLines)) return null;

  const kept = new Map<number, Buffer>();
  let part = 0;
  for (let i = start + 1; i < lines.length; i++) {
    const l = lines[i];
    const p = /^ P([0-9A-Fa-f]{2}):/.exec(l);
    if (p) {
      part = parseInt(p[1], 16);
      if (part === 0) break;
      continue;
    }
    const ln = /^ L([0-9A-Fa-f]{3}):/.exec(l);
    if (!ln || part === 0) continue;
    const want = parseInt(ln[1], 16);
    const cl = i + 1 < lines.length ? readCodeLine(lines[i + 1]) : null;
    if (!cl || cl.lineNo !== want) continue;
    i++;
    if (want >= blockLines) continue;
    const abs = (part - 1) * blockLines + want;
    if (!kept.has(abs)) kept.set(abs, cl.data);
  }
  return { hdrName, length, blockLines, timestamp, lines: kept };
}

// ------------------------------------------------------------------------------------------
// Putting a file together (section 10)

/** A file put together, and the lines that still miss. */
export interface AssembleResult { hdrName: string; fullName: string; length: number; blockLines: number; parts: number; timestamp: number; data: Buffer; missing: number[]; partsSeen: number[] }

/** Put a file together from its parts and corrections. A line that is there twice counts once. */
export function assemble(parts: ParsedPart[], cors: ParsedCor[] = []): AssembleResult | null {
  if (!parts.length) return null;
  const ref = parts.find(p => p.part === 1) ?? parts[0];
  const { length, blockLines } = ref;
  if (!sizesOk(length, blockLines, ref.parts)) return null;
  const totalLines = Math.ceil(length / BYTES_PER_LINE);
  const have = new Map<number, Buffer>();
  const seen = new Set<number>();
  let fullName = ref.hdrName, timestamp = 0;

  const put = (abs: number, bytes: Buffer) => {
    if (abs >= 0 && abs < totalLines && !have.has(abs)) have.set(abs, bytes);
  };

  for (const p of parts) {
    if (p.length !== length || p.blockLines !== blockLines || p.parts !== ref.parts) continue;
    seen.add(p.part);
    if (p.part === 1) fullName = p.fullName;
    if (!timestamp && p.timestamp) timestamp = p.timestamp;
    for (const [n, bytes] of p.lines) put((p.part - 1) * blockLines + n, bytes);
  }
  for (const c of cors) {
    if (c.length !== length || c.blockLines !== blockLines) continue;
    for (const [abs, bytes] of c.lines) put(abs, bytes);
  }

  const data = Buffer.alloc(totalLines * BYTES_PER_LINE);
  const missing: number[] = [];
  for (let a = 0; a < totalLines; a++) {
    const bytes = have.get(a);
    if (bytes) bytes.copy(data, a * BYTES_PER_LINE);
    else missing.push(a);
  }
  return {
    hdrName: ref.hdrName, fullName, length, blockLines, parts: ref.parts, timestamp,
    data: data.subarray(0, length), missing, partsSeen: [...seen].sort((x, y) => x - y),
  };
}

// ------------------------------------------------------------------------------------------
// Finding 7PLUS pieces inside a message (section 11)

/** A piece of 7PLUS found in a message. */
export type Segment =
  | { kind: 'part'; name: string; text: string; header: ParsedPart }
  | { kind: 'cor'; name: string; text: string; cor: ParsedCor }
  | { kind: 'err'; name: string; text: string; err: ErrReport };

/** Every piece of 7PLUS in a message. */
export function scanMessage(body: string): Segment[] {
  const lines = splitLines(body);
  const out: Segment[] = [];
  let i = 0;
  while (i < lines.length) {
    const l = lines[i];
    if (l.startsWith(' go_7+. ')) {
      let j = i + 1;
      while (j < lines.length && !lines[j].startsWith(' stop_7+.') && !lines[j].startsWith(' go_7+. ')) j++;
      if (j < lines.length && lines[j].startsWith(' stop_7+.')) j++;
      const text = joinLines(lines.slice(i, j));
      const header = parsePart(text);
      if (header) out.push({ kind: 'part', name: partFileName(dosName(header.hdrName).base, header.part, header.parts), text, header });
      i = j;
      continue;
    }
    if (l.startsWith(' go_text. ')) {
      let j = i + 1;
      while (j < lines.length && !lines[j].startsWith(' stop_text.')) j++;
      if (j < lines.length) j++;
      const text = joinLines(lines.slice(i, j));
      const blockName = l.slice(' go_text. '.length).trim().toLowerCase();
      const cor = parseCor(text);
      if (cor) {
        const name = /^[A-Za-z0-9_.-]+$/.test(blockName) ? blockName : `${dosName(cor.hdrName).base.toLowerCase()}.cor`;
        out.push({ kind: 'cor', name, text, cor });
      } else {
        const err = parseErr(text);
        if (err) out.push({ kind: 'err', name: `${dosName(err.hdrName).base.toLowerCase()}.err`, text, err });
      }
      i = j;
      continue;
    }
    i++;
  }
  return out;
}

/** Helpers for DigiStation's line repair (its sevenplus.ts). */
export const internals = { DIGIT_CHARS, DIGIT_OF, crcOf, tailCheck, RADIX };
