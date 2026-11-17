/*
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
} from './sevenplus';

const HDR = ' go_7+.';
const MAX_BLOCK_LINES = 600;

export interface PartEvent { header: PartHeader; text: string }
export interface ProgressEvent { header: PartHeader; lines: number; expected: number }

export class SevenPlusStream extends EventEmitter {
  enabled = true;
  private pending = '';
  private emitted = 0; // chars of `pending` already shown
  private lastCR = false;
  private block: string[] | null = null;
  private header: PartHeader | null = null;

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
    if (this.block && !partialNotCode(this.pending)) return;
    if (this.pending.length > this.emitted) this.emit('text', this.pending.slice(this.emitted));
    this.emitted = this.pending.length;
    if (this.block) {
      // A prompt inside a part: it's been shown, so drop it. Whatever the BBS
      // sends after the user answers starts a fresh line instead of being glued
      // onto the prompt (which would cost a code line).
      this.emit('text', '\n');
      this.pending = '';
      this.emitted = 0;
    }
  }

  private line(content: string) {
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
    this.emit('text', content.slice(this.emitted) + '\n');
    this.emitted = 0;
  }

  private partial() {
    const p = this.pending;
    if (this.block || !p) return;
    // Could this still turn into a 7PLUS header? Then wait for the rest of the line.
    if (this.enabled && this.emitted === 0 && (HDR.startsWith(p) || p.startsWith(HDR))) return;
    if (p.length > this.emitted) this.emit('text', p.slice(this.emitted));
    this.emitted = p.length;
  }

  private startBlock(headerLine: string) {
    this.block = [headerLine];
    this.header = parseHeader(headerLine);
    if (this.header) this.emit('start', this.header);
  }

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
  if (s.length > 0 && s.length < 64) return /\s/.test(s) || s.length < 20;
  return / /.test(s) && !s.startsWith('/');
}

/** Same idea for an unfinished line: only a space proves it isn't code. */
function partialNotCode(s: string): boolean {
  const STOP = ' stop_7+.';
  if (STOP.startsWith(s) || s.startsWith(STOP) || HDR.startsWith(s) || s.startsWith(HDR)) return false;
  return / /.test(s) && !s.startsWith('/');
}

// ---------------------------------------------------------------- store

export type TransferState = 'receiving' | 'waiting' | 'decoded' | 'error';

export interface TransferStatus {
  key: string;
  name: string;
  size: number;
  parts: number;
  have: number[];
  state: TransferState;
  message?: string;
  savedPath?: string;
  current?: { part: number; lines: number; expected: number };
}

export class SevenPlusStore extends EventEmitter {
  private transfers = new Map<string, TransferStatus>();

  constructor(private incomingDir: () => string, private downloadDir: () => string) {
    super();
  }

  list(): TransferStatus[] {
    return [...this.transfers.values()];
  }

  clearFinished() {
    for (const [k, t] of this.transfers) if (t.state === 'decoded') this.transfers.delete(k);
  }

  private keyOf(h: PartHeader) {
    return `${h.hdrName.toUpperCase()}|${h.size}|${h.parts}`;
  }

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

  /** Every readable copy of every part of this transfer. */
  private copies(h: PartHeader): { file: string; part: ParsedPart }[] {
    const dir = this.transferDir(h);
    if (!fs.existsSync(dir)) return [];
    const out: { file: string; part: ParsedPart }[] = [];
    for (const f of fs.readdirSync(dir)) {
      const file = path.join(dir, f);
      if (!fs.statSync(file).isFile()) continue;
      const part = parsePart(fs.readFileSync(file).toString('latin1'));
      if (part && this.keyOf(part.header) === this.keyOf(h)) out.push({ file, part });
    }
    return out;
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

  private addParsed(p: ParsedPart, _source: string): TransferStatus {
    const h = p.header;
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

  private tryDecode(t: TransferStatus, h: PartHeader) {
    if (t.have.length < t.parts) {
      t.state = 'waiting';
      t.message = `${t.have.length} of ${t.parts} parts`;
      return;
    }
    const copies = this.copies(h);
    const res = decode7plus(copies.map(c => c.part));
    if (!res.ok) {
      t.state = 'error';
      t.message = res.error + ' — read the bad part(s) again; they are merged automatically';
      t.have = t.have.filter(n => !res.missingParts.includes(n) && !res.badLines.some(b => b.part === n));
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
      if (d === 'done' || !fs.statSync(sub).isDirectory()) continue;
      for (const f of fs.readdirSync(sub)) {
        const p = parsePart(fs.readFileSync(path.join(sub, f)).toString('latin1'));
        if (!p) continue;
        const t = this.status(p.header);
        if (p.fullName) t.name = p.fullName;
        if (!t.have.includes(p.header.part)) t.have.push(p.header.part);
        t.have.sort((a, b) => a - b);
        t.state = 'waiting';
        t.message = `${t.have.length} of ${t.parts} parts`;
      }
    }
    for (const t of this.transfers.values()) {
      if (t.state !== 'waiting' || t.have.length < t.parts) continue;
      const [hdrName, size, parts] = t.key.split('|');
      this.tryDecode(t, { hdrName, size: Number(size), parts: Number(parts), part: 1, blockLines: 0, extended: false });
    }
  }
}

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
