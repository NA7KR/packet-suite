/**
 * File Name sevenplus.ts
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
 * Part of : Main process – Packet and terminal
 * Purpose : 7PLUS files: joining parts, error reports and corrections.
 *
 * DigiStation's 7PLUS layer over the clean-room codec (codec7plus.ts, written
 * from docs/7plus-format.md only). It adds what a terminal needs on top:
 *
 * - parts picked out of BBS text, several copies of a part merged line by line;
 * - repair of a line with one wrong, missing or extra character: every
 *   one-character change is tried and kept only when exactly one of them makes
 *   the line pass both of its checks (section 3/4 CRC and the tail CRC of
 *   characters 68-69). That is ~29 bits of checking on a data line.
 * - error reports and correction files in the shapes the collector uses.
 */
import * as codec from './codec7plus';

const { DIGIT_CHARS, DIGIT_OF, crcOf, tailCheck, RADIX } = codec.internals;

export const mcrcOk = codec.mcrcOk;

// ---------------------------------------------------------------- names

/** 8.3 name in lower case: what part, .err and .cor files on disk are called. */
export function dosName(fileName: string): { base: string; ext: string } {
  const d = codec.dosName(fileName);
  return { base: d.base.toLowerCase(), ext: d.ext.toLowerCase() };
}

/** A name that is safe to save under on Windows and Linux. */
export function safeFileName(n: string): string {
  const s = n.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/^[\s.]+|[\s.]+$/g, '');
  return s || 'file';
}

// ---------------------------------------------------------------- encode

/** One part, ready to send. */
export interface EncodedPart {
  part: number;
  parts: number;
  /** 7PLUS file name for this part: name.7pl or name.p01.. (lower case) */
  fileName: string;
  lines: string[];
}

/** A file as 7PLUS parts. */
export interface EncodeResult {
  baseName: string;
  hdrName: string;
  parts: EncodedPart[];
}

export const DEFAULT_LINES_PER_PART = 138;

/** Encodes a file in parts of this many lines. */
export function encode7plus(fileName: string, data: Buffer, linesPerPart = DEFAULT_LINES_PER_PART, mtime = new Date()): EncodeResult {
  const total = Math.ceil(data.length / 62);
  // One part: leave the block size to the codec (the whole file), as 7PLUS does without a split size.
  const lpp = linesPerPart > 0 && linesPerPart < total ? linesPerPart : undefined;
  const enc = codec.encode(data, fileName, { linesPerPart: lpp, timestamp: Math.floor(mtime.getTime() / 1000) });
  const d = codec.dosName(fileName);
  return {
    baseName: d.base.toLowerCase(),
    hdrName: (d.ext ? `${d.base}.${d.ext}` : d.base).toUpperCase(),
    parts: enc.map(p => ({ part: p.part, parts: p.parts, fileName: p.name, lines: p.text.replace(/\n$/, '').split('\n') })),
  };
}

// ---------------------------------------------------------------- reading parts

/** What a part's header line says. */
export interface PartHeader {
  part: number;
  parts: number;
  /** 8.3 name from the header, upper case, e.g. CONNECTB.PNG */
  hdrName: string;
  size: number;
  blockLines: number;
  /** a long-file-name line follows the header in part 1 */
  extended: boolean;
}

/** A part read from text, with the lines that passed their checks. */
export interface ParsedPart {
  header: PartHeader;
  headerCrcOk: boolean;
  /** long file name from the file-name line (part 1 only) */
  fullName?: string;
  timestamp?: number;
  /** 62-byte payloads keyed by line number within the part */
  lines: Map<number, Buffer>;
  badLines: number;
  sawStop: boolean;
  /** the part's own lines, header through stop line, '\n' separated */
  raw: string;
}

const HEADER = ' go_7+.';
const STOP = ' stop_7+.';
export const isHeaderLine = (line: string) => line.startsWith(HEADER);
export const isStopLine = (line: string) => line.startsWith(STOP);

/** Data lines in `part` of a file with this header. */
export function linesInPart(h: PartHeader, part: number): number {
  const total = Math.ceil(h.size / 62);
  return part < h.parts ? h.blockLines : total - (h.parts - 1) * h.blockLines;
}

const tailOk = (line: string) => line.length >= 69 && line.slice(67, 69) === tailCheck(line.slice(0, 67));

/** Data line: section 3's line CRC, without decoding the 62 bytes. */
function dataCrcOk(line: string): boolean {
  if (line.length < 67) return false;
  for (let i = 0; i < 67; i++) {
    const c = line.charCodeAt(i);
    if (c > 0xff || DIGIT_OF[c] < 0) return false;
  }
  const check = DIGIT_OF[line.charCodeAt(64)] + DIGIT_OF[line.charCodeAt(65)] * RADIX + DIGIT_OF[line.charCodeAt(66)] * RADIX * RADIX;
  return (check & 0x3fff) === (crcOf(line, 0, 64) & 0x3fff);
}

const dataGood = (l: string) => dataCrcOk(l) && tailOk(l) && codec.readCodeLine(l) !== null;
const markerGood = (l: string) => l.length === 69 && codec.mcrcOk(l) && tailOk(l);

/**
 * Try every single-character substitution, deletion and insertion; return the
 * line if exactly one candidate passes `good`, else null.
 */
function repairLine(line: string, good: (l: string) => boolean, alphabet: string[]): string | null {
  const found = new Set<string>();
  const add = (c: string) => { if (good(c)) found.add(c); return found.size > 1; };
  if (line.length === 69) {
    for (let i = 0; i < 69; i++) {
      for (const ch of alphabet) {
        if (ch === line[i]) continue;
        if (add(line.slice(0, i) + ch + line.slice(i + 1))) return null;
      }
    }
  } else if (line.length === 70) {
    for (let i = 0; i < 70; i++) if (add(line.slice(0, i) + line.slice(i + 1))) return null;
  } else if (line.length === 68) {
    for (let i = 0; i <= 68; i++) {
      for (const ch of alphabet) if (add(line.slice(0, i) + ch + line.slice(i))) return null;
    }
  }
  return found.size === 1 ? [...found][0] : null;
}

const TEXT_CHARS = Array.from({ length: 0xe0 }, (_, i) => String.fromCharCode(0x20 + i));

/** A marker line (header, file-name, stop) that fails its checks, mended if one character is off. */
function fixMarker(line: string): string {
  if (markerGood(line)) return line;
  return repairLine(line, l => markerGood(l) && l.slice(0, 7) === line.slice(0, 7), TEXT_CHARS) ?? line;
}

/** A data line, repaired when one character is wrong and only one repair fits. */
function fixData(line: string): string {
  if (dataCrcOk(line)) return line;
  return repairLine(line, dataGood, DIGIT_CHARS) ?? line;
}

/** Header fields straight from a (checked) header line. */
function headerFields(line: string): PartHeader | null {
  if (!isHeaderLine(line) || !codec.mcrcOk(line)) return null;
  const f = line.slice(8).trim().split(/\s+/);
  if (f.length < 9 || f[1] !== 'of') return null;
  const part = parseInt(f[0], 10), parts = parseInt(f[2], 10), size = parseInt(f[4], 10), blockLines = parseInt(f[6], 16);
  if (!(part > 0 && parts > 0 && size > 0 && blockLines > 0) || part > parts) return null;
  return { part, parts, hdrName: f[3].toUpperCase(), size, blockLines, extended: line.includes('\xb0\xb1\xb2*') };
}

/** One header line (the collector's progress display): mended if one character is off. */
export function parseHeader(line: string): PartHeader | null {
  return headerFields(fixMarker(line.replace(/[\r\n]+$/, '')));
}

/** Parse one part. `text` may contain anything before the header (mail headers etc). */
export function parsePart(text: string): ParsedPart | null {
  const all = text.split(/\r\n|\r|\n/);
  const start = all.findIndex(isHeaderLine);
  if (start < 0) return null;
  const own: string[] = [all[start]];
  let sawStop = false;
  for (let i = start + 1; i < all.length; i++) {
    if (isHeaderLine(all[i])) break;
    own.push(all[i]);
    if (isStopLine(all[i])) { sawStop = true; break; }
  }
  const raw = own.join('\n');

  const fixed = own.map(l => l.replace(/[ \t]+$/, ''));
  fixed[0] = fixMarker(own[0]);
  const header = headerFields(fixed[0]);
  if (!header) return null;
  let next = 1;
  if (header.part === 1 && fixed[1]?.startsWith('/')) { fixed[1] = fixMarker(own[1]); next = 2; }
  for (let i = next; i < fixed.length; i++) {
    if (!fixed[i]) continue;
    fixed[i] = isStopLine(fixed[i]) ? fixMarker(own[i]) : fixData(fixed[i]);
  }

  const p = codec.parsePart(fixed.join('\n') + '\n');
  if (!p) return null;
  const fullName = header.part === 1 && p.fullName && p.fullName !== p.hdrName ? p.fullName : undefined;
  return {
    header, headerCrcOk: true, fullName, timestamp: p.timestamp || undefined,
    lines: p.lines, badLines: p.damaged, sawStop, raw,
  };
}

/** Every part in a block of text (a message, a file, several parts back to back). */
export function parseAllParts(text: string): ParsedPart[] {
  const lines = text.split(/\r\n|\r|\n/);
  const out: ParsedPart[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (!isHeaderLine(lines[i])) continue;
    let j = i + 1;
    while (j < lines.length && !isHeaderLine(lines[j]) && !isStopLine(lines[j])) j++;
    const p = parsePart(lines.slice(i, Math.min(j + 1, lines.length)).join('\n'));
    if (p) out.push(p);
    i = isStopLine(lines[j] ?? '') ? j : j - 1;
  }
  return out;
}

// ---------------------------------------------------------------- decoding

/** Lines missing in one part. */
export interface MissingInfo { part: number; lines: number[] }

/** An error report (.err): which lines are missing. */
export interface ErrReport {
  /** 8.3 header name, upper case */
  hdrName: string;
  blockLines: number;
  fullName: string;
  size: number;
  timestamp?: number;
  /** missing lines by part, line numbers within the part */
  missing: MissingInfo[];
}

/** The file, or what is missing. */
export type DecodeResult =
  | { ok: true; name: string; data: Buffer; mtime?: Date }
  | { ok: false; error: string; missingParts: number[]; badLines: MissingInfo[]; report?: ErrReport };

const plural = (n: number, w: string) => `${w}${n === 1 ? '' : 's'}`;

/** A part in the codec's own form. */
function toCodecPart(p: ParsedPart): codec.ParsedPart {
  const h = p.header;
  return {
    part: h.part, parts: h.parts, hdrName: h.hdrName.toLowerCase(), length: h.size, blockLines: h.blockLines,
    fullName: p.fullName ?? h.hdrName.toLowerCase(), timestamp: p.timestamp ?? 0, lines: p.lines, damaged: p.badLines,
  };
}

/** Line numbers counted over the whole file, sorted into parts. */
function byPart(abs: number[], blockLines: number): MissingInfo[] {
  const m = new Map<number, number[]>();
  for (const a of abs) {
    const part = Math.floor(a / blockLines) + 1;
    if (!m.has(part)) m.set(part, []);
    m.get(part)!.push(a % blockLines);
  }
  return [...m.entries()].sort((a, b) => a[0] - b[0]).map(([part, lines]) => ({ part, lines: lines.sort((x, y) => x - y) }));
}

const asDate = (ts?: number) => ts && ts > 315532800 && ts < 4102444800 ? new Date(ts * 1000) : undefined;

/** Put a file together from any copies of its parts (and correction pseudo-parts). */
export function decode7plus(parts: ParsedPart[]): DecodeResult {
  if (!parts.length) return { ok: false, error: 'No 7PLUS parts', missingParts: [], badLines: [] };
  // Part 1 first, so its header and long name lead; copies of a part merge line by line.
  const sorted = [...parts].sort((a, b) => a.header.part - b.header.part);
  const r = codec.assemble(sorted.map(toCodecPart));
  if (!r) return { ok: false, error: 'These 7PLUS parts do not belong together', missingParts: [], badLines: [] };
  const seen = new Set(r.partsSeen);
  const missingParts: number[] = [];
  for (let i = 1; i <= r.parts; i++) if (!seen.has(i)) missingParts.push(i);
  const bad = byPart(r.missing, r.blockLines).filter(b => seen.has(b.part));
  const withName = sorted.find(p => p.fullName);
  const name = safeFileName(withName?.fullName ?? sorted[0].header.hdrName.toLowerCase());
  if (!missingParts.length && !bad.length) return { ok: true, name, data: r.data, mtime: asDate(r.timestamp) };

  const bits: string[] = [];
  if (missingParts.length) bits.push(`missing ${plural(missingParts.length, 'part')} ${missingParts.join(', ')}`);
  if (bad.length) {
    const n = bad.reduce((s, b) => s + b.lines.length, 0);
    bits.push(`${n} damaged ${plural(n, 'line')} in ${plural(bad.length, 'part')} ${bad.map(b => b.part).join(', ')}`);
  }
  const report: ErrReport | undefined = missingParts.length ? undefined : {
    hdrName: sorted[0].header.hdrName, blockLines: r.blockLines, fullName: withName?.fullName ?? sorted[0].header.hdrName.toLowerCase(),
    size: r.length, timestamp: r.timestamp || undefined, missing: bad,
  };
  return { ok: false, error: bits.join('; '), missingParts, badLines: bad, report };
}

// ---------------------------------------------------------------- error reports (.err)

/** The text of an error report, for the sender of the file. */
export function makeErrReport(r: ErrReport): string {
  const abs = r.missing.flatMap(m => m.lines.map(l => (m.part - 1) * r.blockLines + l));
  return codec.makeErr({ hdrName: r.hdrName, fullName: r.fullName, blockLines: r.blockLines, length: r.size, timestamp: r.timestamp ?? 0 }, abs);
}

/** Reads an error report. */
export function parseErrReport(text: string): ErrReport | null {
  const e = codec.parseErr(text);
  if (!e) return null;
  const missing = [...e.missing.entries()].sort((a, b) => a[0] - b[0]).map(([part, lines]) => ({ part, lines: [...lines].sort((x, y) => x - y) }));
  return { hdrName: e.hdrName.toUpperCase(), blockLines: e.blockLines, fullName: e.fullName, size: e.length, timestamp: e.timestamp || undefined, missing };
}

// ---------------------------------------------------------------- correction files (.cor)

/** Answer an error report from the original file. */
export function makeCorrection(r: ErrReport, data: Buffer): string {
  const missing = new Map(r.missing.map(m => [m.part, m.lines]));
  return codec.makeCor(data, {
    hdrName: r.hdrName.toLowerCase(), fullName: r.fullName, blockLines: r.blockLines, length: r.size,
    timestamp: r.timestamp ?? 0, missing,
  }, r.timestamp);
}

/** The lines of a correction file (.cor). */
export interface Correction {
  hdrName: string;
  size: number;
  blockLines: number;
  timestamp?: number;
  /** corrected lines: part, line within the part, 62 bytes */
  lines: { part: number; line: number; data: Buffer }[];
}

export const isCorrection = (text: string) => /(^|[\r\n])7PLUS correction:/.test(text);

/** Reads a correction file. */
export function parseCorrection(text: string): Correction | null {
  const c = codec.parseCor(text);
  if (!c) return null;
  const lines = [...c.lines.entries()].sort((a, b) => a[0] - b[0])
    .map(([abs, data]) => ({ part: Math.floor(abs / c.blockLines) + 1, line: abs % c.blockLines, data }));
  return { hdrName: c.hdrName.toUpperCase(), size: c.length, blockLines: c.blockLines, timestamp: c.timestamp || undefined, lines };
}

/** A correction as pseudo-parts, so decoding merges it like another copy. */
export function correctionToParts(c: Correction): ParsedPart[] {
  const parts = Math.ceil(Math.ceil(c.size / 62) / c.blockLines);
  const by = new Map<number, Map<number, Buffer>>();
  for (const l of c.lines) {
    if (!by.has(l.part)) by.set(l.part, new Map());
    by.get(l.part)!.set(l.line, l.data);
  }
  return [...by.entries()].map(([part, lines]) => ({
    header: { part, parts, hdrName: c.hdrName, size: c.size, blockLines: c.blockLines, extended: false },
    headerCrcOk: true, timestamp: c.timestamp, lines, badLines: 0, sawStop: true, raw: '',
  }));
}
