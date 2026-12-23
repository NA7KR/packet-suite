/**
 * File Name collector.ts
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
 * Purpose : Picks 7PLUS parts out of a connection's text.
 *
 * Automatic 7PLUS capture.
 *
 * SevenPlusStream sits between a connection and the terminal display. Normal
 * text passes straight through (partial lines such as BBS prompts are shown at
 * once); anything from a " go_7+." header to its " stop_7+." footer is held
 * back and emitted as a 'part' instead of filling the screen with code lines.
 *
 * SevenPlusStore keeps received parts on disk (same names 7plus.exe uses) and
 * decodes a file as soon as every part of it is in.
 */
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import {
  PartHeader, ParsedPart, parseHeader, isHeaderLine, isStopLine, parsePart, parseAllParts,
  decode7plus, dosName, linesInPart, safeFileName,
  isCorrection, parseCorrection, correctionToParts, makeErrReport,
} from './sevenplus';

const HDR = ' go_7+.';
const GOTEXT = ' go_text.';
const MAX_BLOCK_LINES = 600;

/** A complete 7PLUS part taken out of the text. */
export interface PartEvent { header: PartHeader; text: string }
/** How far the part being received is. */
export interface ProgressEvent { header: PartHeader; lines: number; expected: number }

/** Splits a connection's text into terminal text and 7PLUS parts. One per connection. */
export class SevenPlusStream extends EventEmitter {
  enabled = true;
  private pending = '';
  private emitted = 0; // chars of `pending` already shown
  private lastCR = false;
  private block: string[] | null = null;
  private header: PartHeader | null = null;
  /** a ' go_text.' line held until the next line shows whether a correction follows */
  private goText: string | null = null;
  private corBlock: string[] | null = null;

  /** Feed raw bytes from the connection. */
  push(chunk: Buffer) {
    let s = chunk.toString('latin1');
    if (this.lastCR && s.startsWith('\n')) s = s.slice(1);
    this.lastCR = s.endsWith('\r');
    let start = 0;
    const text = this.pending + s;
    const base = this.pending.length;
    this.pending = '';
    for (let i = base > 0 ? base : 0; i < text.length; i++) {
      const c = text.charCodeAt(i);
      if (c !== 13 && c !== 10) continue;
      this.line(text.slice(start, i));
      if (c === 13 && text.charCodeAt(i + 1) === 10) i++;
      start = i + 1;
    }
    this.pending = text.slice(start);
    this.partial();
  }

  /**
   * Show any held-back partial line (call after the line has been idle a while).
   * Inside a 7PLUS part this still shows things that are clearly not code, such
   * as a BBS paging prompt ("ENTER = continue … -->>") waiting for the user.
   */
  flush() {
    if (!this.pending) return;
    const inBlock = !!(this.block || this.corBlock);
    if (inBlock && !partialNotCode(this.pending)) return;
    if (this.pending.length > this.emitted) this.emit('text', this.pending.slice(this.emitted));
    this.emitted = this.pending.length;
    if (inBlock) {
      // A prompt inside a part: it's been shown, so drop it. Whatever the BBS
      // sends after the user answers starts a fresh line instead of being glued
      // onto the prompt (which would cost a code line).
      this.emit('text', '\n');
      this.pending = '';
      this.emitted = 0;
    }
  }

  /** One complete line: terminal text, or part of a 7PLUS part, error report or correction. */
  private line(content: string) {
    if (this.corBlock) {
      if (this.emitted > 0) this.emit('text', content.slice(this.emitted) + '\n');
      this.emitted = 0;
      this.corBlock.push(content);
      if (content.startsWith(' stop_text.') || this.corBlock.length > 4000) {
        this.emit('correction', this.corBlock.join('\n') + '\n');
        this.corBlock = null;
      }
      return;
    }
    if (this.goText !== null) {
      const held = this.goText;
      this.goText = null;
      if (content.startsWith('7PLUS correction:')) { this.corBlock = [held, content]; this.emitted = 0; return; }
      this.emit('text', held + '\n');
    }
    if (this.block) {
      if (isHeaderLine(content)) { this.endBlock(); this.emitted = 0; this.startBlock(content); return; }
      // Text mixed into a part (paging prompts, BBS notices) stays visible.
      if (this.emitted > 0) this.emit('text', content.slice(this.emitted) + '\n');
      else if (notCode(content)) this.emit('text', content + '\n');
      this.emitted = 0;
      this.block.push(content);
      if (isStopLine(content) || this.block.length > MAX_BLOCK_LINES) { this.endBlock(); return; }
      if (this.header && this.block.length % 8 === 0) {
        this.emit('progress', {
          header: this.header, lines: this.block.length - 1, expected: linesInPart(this.header, this.header.part),
        } satisfies ProgressEvent);
      }
      return;
    }
    if (this.enabled && isHeaderLine(content) && parseHeader(content)) {
      this.emitted = 0;
      this.startBlock(content);
      return;
    }
    if (this.enabled && this.emitted === 0 && content.startsWith(GOTEXT)) {
      this.goText = content;
      return;
    }
    this.emit('text', content.slice(this.emitted) + '\n');
    this.emitted = 0;
  }

  /** Shows an unfinished line at once (a BBS prompt has no line end), unless it may be the start of 7PLUS. */
  private partial() {
    const p = this.pending;
    if (this.block || this.corBlock || !p) return;
    if (this.goText !== null) {
      const COR = '7PLUS correction:';
      if (COR.startsWith(p) || p.startsWith(COR)) return; // still might be a correction
      this.emit('text', this.goText + '\n');
      this.goText = null;
    }
    // Could this still turn into a 7PLUS header or a correction? Then wait for the rest of the line.
    if (this.enabled && this.emitted === 0 &&
        (HDR.startsWith(p) || p.startsWith(HDR) || GOTEXT.startsWith(p) || p.startsWith(GOTEXT))) return;
    if (p.length > this.emitted) this.emit('text', p.slice(this.emitted));
    this.emitted = p.length;
  }

  /** A " go_7+." header: from here on lines are held back. */
  private startBlock(headerLine: string) {
    this.block = [headerLine];
    this.header = parseHeader(headerLine);
    if (this.header) this.emit('start', this.header);
  }

  /** The part is over: emits it, if its header was readable. */
  private endBlock() {
    if (this.block && this.header) {
      this.emit('part', { header: this.header, text: this.block.join('\n') + '\n' } satisfies PartEvent);
    }
    this.block = null;
    this.header = null;
  }
}

/**
 * True for a line that can't be 7PLUS code. Code lines and the long-name line
 * are 69 chars; code never contains a space, and the name line starts with '/'.
 */
function notCode(s: string): boolean {
  if (isStopLine(s) || isHeaderLine(s)) return false;
  // Only a real space or tab counts: \s would also match 0xA0, which is a 7PLUS code char.
  if (s.length > 0 && s.length < 64) return /[ \t]/.test(s) || s.length < 20;
  return / /.test(s) && !s.startsWith('/');
}

/** Same idea for an unfinished line: only a space proves it isn't code. */
function partialNotCode(s: string): boolean {
  const STOP = ' stop_7+.';
  if (STOP.startsWith(s) || s.startsWith(STOP) || HDR.startsWith(s) || s.startsWith(HDR)) return false;
  return / /.test(s) && !s.startsWith('/');
}

// ---------------------------------------------------------------- store

/** Where a file is: a part coming in, waiting for parts, complete, or not decodable. */
export type TransferState = 'receiving' | 'waiting' | 'decoded' | 'error';

/** One file in the transfers list, as the user interface shows it. */
export interface TransferStatus {
  key: string;
  name: string;
  size: number;
  parts: number;
  have: number[];
  state: TransferState;
  message?: string;
  savedPath?: string;
  /** 7PLUS error report written when lines are still bad */
  errPath?: string;
  current?: { part: number; lines: number; expected: number };
  /** set on the last update for a transfer taken off the list */
  removed?: boolean;
  /** a part of a file decoded earlier, ignored */
  repeat?: boolean;
}

/** "5 of 6 parts, missing 1" */
function partsMessage(have: number[], parts: number) {
  const missing: number[] = [];
  for (let i = 1; i <= parts; i++) if (!have.includes(i)) missing.push(i);
  const m = missing.length > 8 ? `${missing.slice(0, 8).join(', ')}…` : missing.join(', ');
  return `${have.length} of ${parts} parts` + (missing.length ? `, missing ${m}` : '');
}

/** Received parts on disk, and the files made from them. One for all connections. */
export class SevenPlusStore extends EventEmitter {
  private transfers = new Map<string, TransferStatus>();

  constructor(private incomingDir: () => string, private downloadDir: () => string) {
    super();
  }

  /** Every transfer known in this run. */
  list(): TransferStatus[] {
    return [...this.transfers.values()];
  }

  /** Takes decoded files off the list. The files themselves stay. */
  clearFinished() {
    for (const [k, t] of this.transfers) {
      if (t.state !== 'decoded') continue;
      this.transfers.delete(k);
      this.emit('update', { ...t, removed: true });
    }
  }

  /**
   * Take a transfer off the list. Parts of an unfinished one are moved to
   * 7plus/incoming/removed (not deleted), so it doesn't come back on restart.
   */
  remove(key: string) {
    const t = this.transfers.get(key);
    if (!t) return;
    this.transfers.delete(key);
    if (t.state !== 'decoded') {
      const [hdrName, size, parts] = key.split('|');
      const dir = this.transferDir({ hdrName, size: Number(size), parts: Number(parts) } as PartHeader);
      if (fs.existsSync(dir)) {
        const removed = path.join(this.incomingDir(), 'removed');
        fs.mkdirSync(removed, { recursive: true });
        try { fs.renameSync(dir, uniquePath(removed, path.basename(dir))); } catch { /* ignore */ }
      }
    }
    this.emit('update', { ...t, removed: true });
  }

  /** Folder a decoded transfer was moved to. */
  private doneDir(h: PartHeader) {
    return path.join(this.incomingDir(), 'done', path.basename(this.transferDir(h)));
  }

  /**
   * The same file (name, size and part count) was already decoded and is still
   * in Downloads: a BBS sending it again, or the bulletin read twice. Its parts
   * are ignored instead of starting a new transfer that would sit at "6 of 9"
   * or decode a duplicate. Delete the download to have it decoded again.
   */
  private alreadyDecoded(h: PartHeader) {
    const t = this.transfers.get(this.keyOf(h));
    if (t && t.state !== 'decoded') return false;
    if (!fs.existsSync(this.doneDir(h))) return false;
    if (t?.savedPath) return fs.existsSync(t.savedPath);
    const dl = this.downloadDir();
    try {
      return fs.readdirSync(dl).some(f => { try { return fs.statSync(path.join(dl, f)).size === h.size; } catch { return false; } });
    } catch { return false; }
  }

  /** Identifies a file: name, size and number of parts, since a name alone is used again. */
  private keyOf(h: PartHeader) {
    return `${h.hdrName.toUpperCase()}|${h.size}|${h.parts}`;
  }

  /** The list entry for a part's file, made when it is new. */
  private status(h: PartHeader): TransferStatus {
    const key = this.keyOf(h);
    let t = this.transfers.get(key);
    if (t && t.state === 'decoded' && !t.current) {
      // Same file coming in again: start a fresh transfer.
      this.transfers.delete(key);
      t = undefined;
    }
    if (!t) {
      t = { key, name: h.hdrName, size: h.size, parts: h.parts, have: [], state: 'receiving' };
      this.transfers.set(key, t);
    }
    return t;
  }

  /** Live progress while a part is coming in. */
  progress(ev: ProgressEvent) {
    if (this.alreadyDecoded(ev.header)) return;
    const t = this.status(ev.header);
    t.state = 'receiving';
    t.current = { part: ev.header.part, lines: ev.lines, expected: ev.expected };
    this.emit('update', t);
  }

  /** A complete part block arrived (from the air or from a file). */
  addPartText(text: string, source = 'link'): TransferStatus[] {
    const parsed = parseAllParts(text);
    return parsed.map(p => this.addParsed(p, text.length === 0 ? '' : source));
  }

  /** The name 7plus.exe gives a part: .7pl for a single one, .p01 and up in hex. */
  private partFileName(h: PartHeader) {
    const { base } = dosName(h.hdrName);
    return h.parts === 1 ? `${base}.7pl` : `${base}.p${h.part.toString(16).padStart(2, '0')}`;
  }

  /**
   * Each file gets its own folder, so two different files that share an 8.3
   * name (FIRSTS_1.JPG in 6 parts today, in 9 parts yesterday) can't overwrite
   * each other's parts.
   */
  private transferDir(h: PartHeader) {
    return path.join(this.incomingDir(), safeFileName(`${h.hdrName.toLowerCase()}_${h.size}_${h.parts}p`));
  }

  /** Every readable copy of every part of this transfer, plus lines from any .cor files. */
  private copies(h: PartHeader): { file: string; part: ParsedPart; isCor: boolean }[] {
    const dir = this.transferDir(h);
    if (!fs.existsSync(dir)) return [];
    const out: { file: string; part: ParsedPart; isCor: boolean }[] = [];
    for (const f of fs.readdirSync(dir)) {
      const file = path.join(dir, f);
      if (!fs.statSync(file).isFile() || /\.err$/i.test(f)) continue;
      const text = fs.readFileSync(file).toString('latin1');
      if (isCorrection(text)) {
        const c = parseCorrection(text);
        if (c) for (const part of correctionToParts(c)) if (this.keyOf(part.header) === this.keyOf(h)) out.push({ file, part, isCor: true });
        continue;
      }
      const part = parsePart(text);
      if (part && this.keyOf(part.header) === this.keyOf(h)) out.push({ file, part, isCor: false });
    }
    return out;
  }

  /** A 7PLUS correction (.cor) arrived: keep it with the transfer and try again. */
  addCorrectionText(text: string): TransferStatus | null {
    const c = parseCorrection(text);
    if (!c) return null;
    const h: PartHeader = {
      hdrName: c.hdrName, size: c.size, blockLines: c.blockLines, part: 1, extended: false,
      parts: Math.ceil(c.size / (c.blockLines * 62)),
    };
    const t = this.status(h);
    const dir = this.transferDir(h);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(uniquePath(dir, `${dosName(c.hdrName).base}.cor`), Buffer.from(text, 'latin1'));
    this.tryDecode(t, h);
    this.emit('update', t);
    return t;
  }

  /** Save a copy of a part. A damaged copy is kept beside earlier ones: decoding merges them line by line. */
  private store(p: ParsedPart) {
    const h = p.header;
    const dir = this.transferDir(h);
    fs.mkdirSync(dir, { recursive: true });
    const same = this.copies(h).filter(c => c.part.header.part === h.part);
    const complete = (x: ParsedPart) => x.lines.size >= linesInPart(x.header, x.header.part);
    if (same.some(c => complete(c.part))) return; // already have a perfect copy
    if (complete(p)) for (const c of same) fs.rmSync(c.file, { force: true });
    fs.writeFileSync(uniquePath(dir, this.partFileName(h)), Buffer.from(p.raw, 'latin1'));
  }

  /** Keeps a part and tries to decode its file. A file already decoded is not decoded again from the link. */
  private addParsed(p: ParsedPart, source: string): TransferStatus {
    const h = p.header;
    // Parts read from the link; files the user opens are always decoded.
    if (source === 'link' && this.alreadyDecoded(h)) {
      const t = this.transfers.get(this.keyOf(h));
      if (t?.current) { t.current = undefined; this.emit('update', t); }
      return { key: this.keyOf(h), name: t?.name || p.fullName || h.hdrName, size: h.size, parts: h.parts, have: [], state: 'decoded', repeat: true, savedPath: t?.savedPath, message: 'already decoded earlier' };
    }
    const t = this.status(h);
    if (p.fullName) t.name = p.fullName;
    t.current = undefined;
    this.store(p);
    if (!t.have.includes(h.part)) t.have.push(h.part);
    t.have.sort((a, b) => a - b);
    this.tryDecode(t, h);
    this.emit('update', t);
    return t;
  }

  /** Decodes the file if all parts are in, or a correction may fill the gaps; otherwise says what is missing. */
  private tryDecode(t: TransferStatus, h: PartHeader) {
    const copies = this.copies(h);
    t.have = [...new Set(copies.filter(c => !c.isCor).map(c => c.part.header.part))].sort((a, b) => a - b);
    const hasCor = copies.some(c => c.isCor);
    if (t.have.length < t.parts && !hasCor) {
      t.state = 'waiting';
      t.message = partsMessage(t.have, t.parts);
      return;
    }
    const res = decode7plus(copies.map(c => c.part));
    if (!res.ok) {
      if (t.have.length < t.parts) {
        t.state = 'waiting';
        t.message = `${partsMessage(t.have, t.parts)} (correction file kept)`;
        return;
      }
      t.state = 'error';
      t.errPath = undefined;
      if (res.report) {
        const errFile = path.join(this.transferDir(h), `${dosName(h.hdrName).base}.err`);
        fs.writeFileSync(errFile, makeErrReport(res.report), 'latin1');
        t.errPath = errFile;
      }
      t.message = res.error + ' — read those parts again, or send the error report to the sender for a correction file';
      t.have = t.have.filter(n => !res.badLines.some(b => b.part === n));
      return;
    }
    const out = uniquePath(this.downloadDir(), res.name);
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, res.data);
    if (res.mtime) try { fs.utimesSync(out, res.mtime, res.mtime); } catch { /* ignore */ }
    const done = path.join(this.incomingDir(), 'done');
    fs.mkdirSync(done, { recursive: true });
    const tdir = this.transferDir(h);
    try { fs.renameSync(tdir, uniquePath(done, path.basename(tdir))); } catch { /* ignore */ }
    t.name = res.name;
    t.state = 'decoded';
    t.errPath = undefined;
    t.savedPath = out;
    t.message = `${res.data.length.toLocaleString()} bytes`;
  }

  /** Load parts left in the incoming folder from an earlier run. */
  rescan() {
    const dir = this.incomingDir();
    if (!fs.existsSync(dir)) return;
    // Parts saved loose by version 0.1.0: move each into its transfer's folder.
    for (const f of fs.readdirSync(dir)) {
      const file = path.join(dir, f);
      if (!/\.(7pl|p[0-9a-f]{2})$/i.test(f) || !fs.statSync(file).isFile()) continue;
      const p = parsePart(fs.readFileSync(file).toString('latin1'));
      if (p) this.store(p);
      fs.rmSync(file, { force: true });
    }
    for (const d of fs.readdirSync(dir)) {
      const sub = path.join(dir, d);
      if (d === 'done' || d === 'removed' || !fs.statSync(sub).isDirectory()) continue;
      if (fs.existsSync(path.join(dir, 'done', d))) {
        // Left over from a repeat of a file that was already decoded.
        try { fs.renameSync(sub, uniquePath(path.join(dir, 'done'), `${d} (repeat)`)); } catch { /* ignore */ }
        continue;
      }
      for (const f of fs.readdirSync(sub)) {
        const p = parsePart(fs.readFileSync(path.join(sub, f)).toString('latin1'));
        if (!p) continue;
        const t = this.status(p.header);
        if (p.fullName) t.name = p.fullName;
        if (!t.have.includes(p.header.part)) t.have.push(p.header.part);
        t.have.sort((a, b) => a - b);
        t.state = 'waiting';
        t.message = partsMessage(t.have, t.parts);
      }
    }
    for (const t of this.transfers.values()) {
      if (t.state !== 'waiting' || t.have.length < t.parts) continue;
      const [hdrName, size, parts] = t.key.split('|');
      this.tryDecode(t, { hdrName, size: Number(size), parts: Number(parts), part: 1, blockLines: 0, extended: false });
    }
  }
}

/** A path in `dir` that does not exist yet: "name (1).ext" and so on, so nothing is overwritten. */
export function uniquePath(dir: string, name: string): string {
  let target = path.join(dir, name);
  if (!fs.existsSync(target)) return target;
  const ext = path.extname(name);
  const stem = name.slice(0, name.length - ext.length);
  for (let i = 1; ; i++) {
    target = path.join(dir, `${stem} (${i})${ext}`);
    if (!fs.existsSync(target)) return target;
  }
}
