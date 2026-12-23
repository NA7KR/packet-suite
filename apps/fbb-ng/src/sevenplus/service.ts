/**
 * File Name service.ts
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
 * Part of : 7PLUS
 * Purpose : Puts files together from 7PLUS messages, and answers the mail servers.
 *
 * 7PLUS collector (like FBB's 7pfbb + m_filter) and the REQDIR / REQFIL / 7PLSRV mail servers.
 *
 * Every message that arrives (or is written here) is scanned for 7PLUS parts, correction files
 * and error reports:
 *  - parts and .cor files are saved in <files>/<sevenPlus.dir>/parts and the file is decoded into
 *    <files>/<sevenPlus.dir> as soon as every line is there;
 *  - if a file is still incomplete when nothing new arrived for requestAfterHours, an error report
 *    (.err) is mailed to the sender at their BBS, who answers with a correction file;
 *  - an error report sent to us for a file we have is answered with a correction file.
 */
import fs from 'node:fs';
import path from 'node:path';
import { Bbs, originBbs, PostInput } from '../core';
import type { Message } from '../db';
import { bus } from '../bus';
import * as c7 from './codec';

const HOUR = 3_600_000, DAY = 24 * HOUR;
export const SERVER_NAMES = ['REQDIR', 'REQFIL', '7PLSRV', '7PSERV'];

/** One file that is being collected, as in the table. */
export interface SpRow {
  key: string; hdr_name: string; full_name: string; length: number; parts: number; block_lines: number;
  from_call: string; reply_at: string; first_seen: number; updated: number; status: 'collecting' | 'done' | 'failed';
  missing: number; parts_seen: string; requests: number; last_request: number; file: string; msgs: string;
}

/** The collector and the servers. */
export class SevenPlus {
  /** Make its table. */
  constructor(readonly bbs: Bbs) {
    bbs.store.db.exec(`CREATE TABLE IF NOT EXISTS sevenplus (
      key TEXT PRIMARY KEY, hdr_name TEXT NOT NULL, full_name TEXT NOT NULL, length INTEGER NOT NULL,
      parts INTEGER NOT NULL, block_lines INTEGER NOT NULL, from_call TEXT NOT NULL DEFAULT '', reply_at TEXT NOT NULL DEFAULT '',
      first_seen INTEGER NOT NULL, updated INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'collecting',
      missing INTEGER NOT NULL DEFAULT 0, parts_seen TEXT NOT NULL DEFAULT '', requests INTEGER NOT NULL DEFAULT 0,
      last_request INTEGER NOT NULL DEFAULT 0, file TEXT NOT NULL DEFAULT '', msgs TEXT NOT NULL DEFAULT '')`);
  }

  /** The settings of now. */
  get cfg() { return this.bbs.cfg.sevenPlus; }
  /** The file server's folder. */
  get root() { return path.resolve(this.bbs.conf.filesRoot); }
  /** Where finished files go. */
  get outDir() { return path.resolve(this.root, this.cfg.dir || '7plus'); }
  /** Where parts wait for the others. */
  get partsDir() { return path.join(this.outDir, 'parts'); }

  /** Every file, the newest first. */
  list(): SpRow[] { return this.bbs.store.db.prepare(`SELECT * FROM sevenplus ORDER BY updated DESC`).all() as unknown as SpRow[]; }
  /** One file by its key (the 8.3 name without extension, in small letters). */
  get(key: string): SpRow | undefined { return this.bbs.store.db.prepare(`SELECT * FROM sevenplus WHERE key = ?`).get(key) as SpRow | undefined; }
  /** Store a row and tell the web console. */
  private save(r: SpRow) {
    const keys = Object.keys(r) as (keyof SpRow)[];
    this.bbs.store.db.prepare(`INSERT OR REPLACE INTO sevenplus (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`).run(...keys.map(k => r[k] as any));
    bus.emit('sevenplus:changed', r.key);
  }

  /** set while we post our own replies, so they are not scanned again */
  private posting = false;
  /** Mail from the BBS itself. */
  private post(p: Omit<PostInput, 'type' | 'from'>) {
    this.posting = true;
    try { return this.bbs.post({ type: 'P', from: this.bbs.mailCall, ...p }); } finally { this.posting = false; }
  }

  /** Called for every new message. */
  onMessage(msg: Message) {
    if (this.posting) return;
    try {
      if (this.isServerRequest(msg)) { setImmediate(() => this.serve(msg)); return; }
      if (!this.cfg.enabled || !msg.body.includes(' go_')) return;
      const segs = c7.scanMessage(msg.body);
      if (!segs.length) return;
      const touched = new Set<string>();
      for (const s of segs) {
        if (s.kind === 'part') touched.add(this.savePart(msg, s));
        else if (s.kind === 'cor') touched.add(this.saveCor(s));
        else if (s.kind === 'err') this.answerErr(msg, s.err);
      }
      for (const k of touched) if (k) this.tryDecode(k, msg.num);
    } catch (e) {
      bus.warn('7plus', `#${msg.num}: ${(e as Error).message}`);
    }
  }

  /** The BBS to answer to; '' = the sender is one of our own users. */
  private replyAddress(msg: Message): string {
    const o = originBbs(msg.headers);
    return o && !this.bbs.isLocal(o) ? o : '';
  }

  /** Keep one part, and start a new file when it is the first of it. Gives the key, or '' when there is nothing to do. */
  private savePart(msg: Message, s: Extract<c7.Segment, { kind: 'part' }>): string {
    const h = s.header;
    const key = c7.dosName(h.hdrName).base.toLowerCase();
    fs.mkdirSync(this.partsDir, { recursive: true });
    let row = this.get(key);
    if (row && (row.length !== h.length || row.block_lines !== h.blockLines || row.parts !== h.parts || row.status !== 'collecting')) {
      // a different file with the same 8.3 name, or the same file sent again after it was done/given up
      if (row.status === 'done' && row.length === h.length && row.parts === h.parts) return '';
      this.removeParts(key);
      row = undefined;
    }
    const now = Date.now();
    if (!row) {
      row = {
        key, hdr_name: h.hdrName, full_name: h.part === 1 ? h.fullName : h.hdrName, length: h.length, parts: h.parts, block_lines: h.blockLines,
        from_call: msg.from_call, reply_at: this.replyAddress(msg), first_seen: now, updated: now, status: 'collecting',
        missing: Math.ceil(h.length / 62), parts_seen: '', requests: 0, last_request: 0, file: '', msgs: '',
      };
      bus.info('7plus', `new file ${row.full_name} (${h.parts} part${h.parts > 1 ? 's' : ''}, ${h.length} bytes) from ${msg.from_call}`);
    }
    if (h.part === 1) row.full_name = h.fullName;
    row.updated = now;
    row.msgs = [...new Set([...row.msgs.split(',').filter(Boolean), String(msg.num)])].join(',');
    const file = path.join(this.partsDir, s.name);
    // keep the better copy if the same part arrives twice
    const old = fs.existsSync(file) ? c7.parsePart(fs.readFileSync(file, 'latin1')) : null;
    if (!old || old.lines.size < h.lines.size) fs.writeFileSync(file, s.text, 'latin1');
    this.save(row);
    return key;
  }

  /** Keep a correction file for a file we are collecting. Gives the key, or ''. */
  private saveCor(s: Extract<c7.Segment, { kind: 'cor' }>): string {
    const key = c7.dosName(s.cor.hdrName).base.toLowerCase();
    const row = this.get(key);
    if (!row || row.status !== 'collecting') return '';
    fs.mkdirSync(this.partsDir, { recursive: true });
    let name = s.name.replace(/[^\w.-]/g, '');
    if (!name.startsWith(key + '.')) name = `${key}.cor`;
    for (let n = 1; fs.existsSync(path.join(this.partsDir, name)) && n < 256; n++) name = `${key}.c${n.toString(16).padStart(2, '0')}`;
    fs.writeFileSync(path.join(this.partsDir, name), s.text, 'latin1');
    row.updated = Date.now();
    this.save(row);
    bus.info('7plus', `correction file ${name} for ${row.full_name} (${s.cor.lines.size} lines)`);
    return key;
  }

  /** The parts and correction files on disk for one file. */
  private partFiles(key: string) {
    if (!fs.existsSync(this.partsDir)) return [];
    const re = new RegExp(`^${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\.(p[0-9a-f]{2}|7pl|cor|c[0-9a-f]{2})$`, 'i');
    return fs.readdirSync(this.partsDir).filter(f => re.test(f));
  }

  /** Delete those. */
  private removeParts(key: string) {
    for (const f of this.partFiles(key)) fs.rmSync(path.join(this.partsDir, f), { force: true });
  }

  /** Put together what there is; the result also says what is missing. */
  private assembleKey(key: string) {
    const files = this.partFiles(key);
    const parts: c7.ParsedPart[] = [], cors: c7.ParsedCor[] = [];
    for (const f of files) {
      const t = fs.readFileSync(path.join(this.partsDir, f), 'latin1');
      if (/\.(p[0-9a-f]{2}|7pl)$/i.test(f)) { const p = c7.parsePart(t); if (p) parts.push(p); }
      else { const c = c7.parseCor(t); if (c) cors.push(c); }
    }
    return c7.assemble(parts, cors);
  }

  /** Try to put the file together; returns true once it is decoded. */
  tryDecode(key: string, msgNum?: number): boolean {
    const row = this.get(key);
    if (!row || row.status !== 'collecting') return row?.status === 'done';
    const r = this.assembleKey(key);
    if (!r) return false;
    row.missing = r.missing.length;
    row.parts_seen = r.partsSeen.join(',');
    if (r.missing.length) { this.save(row); return false; }

    fs.mkdirSync(this.outDir, { recursive: true });
    const safe = (r.fullName || r.hdrName).replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').replace(/^\.+/, '_') || key;
    let target = path.join(this.outDir, safe);
    if (fs.existsSync(target) && !fs.readFileSync(target).equals(r.data)) {
      const ext = path.extname(safe), b = safe.slice(0, safe.length - ext.length);
      for (let n = 2; fs.existsSync(target); n++) target = path.join(this.outDir, `${b}-${n}${ext}`);
    }
    fs.writeFileSync(target, r.data);
    if (r.timestamp && r.timestamp < 0x7fffffff) { try { fs.utimesSync(target, r.timestamp, r.timestamp); } catch { /* keep now */ } }
    row.status = 'done';
    row.file = path.relative(this.root, target).replace(/\\/g, '/');
    row.updated = Date.now();
    this.save(row);
    if (!this.cfg.keepParts) this.removeParts(key);
    bus.info('7plus', `decoded ${row.file} (${r.length} bytes)${msgNum ? ` after #${msgNum}` : ''}`);
    return true;
  }

  /** Mail an error report for an incomplete file to its sender. */
  request(key: string, force = false, now = Date.now()): string {
    const row = this.get(key);
    if (!row || row.status !== 'collecting') return 'not collecting';
    const r = this.assembleKey(key);
    if (!r || !r.missing.length) { this.tryDecode(key); return 'nothing missing'; }
    if (!force && row.requests >= this.cfg.maxRequests) return 'request limit reached';
    if (!row.from_call) return 'sender unknown';
    const err = c7.makeErr({ ...r, fullName: row.full_name }, r.missing);
    const name = `${key.toUpperCase()}.ERR`;
    const msg = this.post({
      to: row.from_call, at: row.reply_at, subject: name,
      body: `Your 7PLUS file ${row.full_name} arrived here incomplete: ${r.missing.length} of ${Math.ceil(r.length / 62)} lines missing or damaged`
        + `${r.partsSeen.length < r.parts ? ` (parts received: ${r.partsSeen.join(',') || 'none'} of ${r.parts})` : ''}.\n`
        + `Please run 7PLUS on this error report and send the correction file (${key.toUpperCase()}.COR) back to ${this.bbs.call}.\n\n${err}`,
    });
    row.requests++;
    row.last_request = now;
    this.save(row);
    bus.info('7plus', `asked ${row.from_call}${row.reply_at ? ' @ ' + row.reply_at : ''} for ${r.missing.length} lines of ${row.full_name} (#${msg.num})`);
    return `sent #${msg.num}`;
  }

  /** Periodic: ask for missing lines, give up on old files. */
  tick(now = Date.now()) {
    if (!this.cfg.enabled) return;
    for (const row of this.list()) {
      // one file that can't be handled must not stop the others from being asked for
      try { this.tickRow(row, now); } catch (e) { bus.warn('7plus', `${row.full_name}: ${(e as Error).message}`); }
    }
  }

  /** One file: give up on it, or ask for the missing lines. */
  private tickRow(row: SpRow, now: number) {
    if (row.status !== 'collecting') return;
    if (this.cfg.giveUpDays > 0 && now - row.first_seen > this.cfg.giveUpDays * DAY) {
      row.status = 'failed'; row.updated = now; this.save(row); this.removeParts(row.key);
      bus.warn('7plus', `gave up on ${row.full_name}: still ${row.missing} lines missing after ${this.cfg.giveUpDays} days`);
      return;
    }
    const wait = this.cfg.requestAfterHours * HOUR;
    if (wait > 0 && row.requests < this.cfg.maxRequests && now - row.updated >= wait && now - row.last_request >= wait) {
      if (!this.tryDecode(row.key)) this.request(row.key, false, now);
    }
  }

  /** Drop a file from the list. A decoded file stays. */
  forget(key: string) {
    this.removeParts(key);
    this.bbs.store.db.prepare(`DELETE FROM sevenplus WHERE key = ?`).run(key);
    bus.emit('sevenplus:changed', key);
  }

  // -------------------------------------------------------------------------------------------
  // answering error reports

  /** Find the original of a 7PLUS file: decoded here, or anywhere on the file server. */
  private findOriginal(hdrName: string, length: number, fullName?: string): string | null {
    const key = c7.dosName(hdrName).base.toLowerCase();
    const row = this.get(key);
    if (row?.status === 'done' && row.length === length) {
      const f = path.resolve(this.root, row.file);
      if (f.startsWith(this.root) && fs.existsSync(f) && fs.statSync(f).size === length) return f;
    }
    const want = hdrName.toLowerCase();
    let found: string | null = null, seen = 0;
    const walk = (dir: string, depth: number) => {
      if (found || depth > 6) return;
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        if (found || ++seen > 5000) return;
        const f = path.join(dir, e.name);
        if (e.isDirectory()) { if (f !== this.partsDir) walk(f, depth + 1); continue; }
        if (!e.isFile()) continue;
        const d = c7.dosName(e.name);
        const n = (d.ext ? `${d.base}.${d.ext}` : d.base).toLowerCase();
        if ((n === want || (fullName && e.name.toLowerCase() === fullName.toLowerCase())) && fs.statSync(f).size === length) found = f;
      }
    };
    if (fs.existsSync(this.root)) walk(this.root, 0);
    return found;
  }

  /** Someone misses lines of a file we have: send the correction file. */
  private answerErr(msg: Message, err: c7.ErrReport) {
    // only error reports mailed to us (to the sysop, a server name or the BBS call), not ones passing through
    if (msg.type === 'B' || !this.bbs.isLocal(msg.at_bbs)) return;
    const f = this.findOriginal(err.hdrName, err.length, err.fullName);
    const to = msg.from_call, at = this.replyAddress(msg);
    if (!f) {
      bus.info('7plus', `error report from ${to} for ${err.hdrName}: no such file here`);
      return;
    }
    const cor = c7.makeCor(fs.readFileSync(f), err, Math.floor(fs.statSync(f).mtimeMs / 1000));
    const name = `${c7.dosName(err.hdrName).base.toUpperCase()}.COR`;
    const r = this.post({ to, at, subject: name, body: cor });
    bus.info('7plus', `sent correction ${name} to ${to}${at ? ' @ ' + at : ''} (#${r.num})`);
  }

  // -------------------------------------------------------------------------------------------
  // REQDIR / REQFIL / 7PLSRV

  /** Is this a letter to one of our mail servers? */
  isServerRequest(msg: Message) {
    return this.bbs.cfg.servers.enabled && msg.type === 'P' && SERVER_NAMES.includes(msg.to_call) && this.bbs.isLocal(msg.at_bbs);
  }

  /** The full path of a name in a letter, or null when it would leave the file server's folder. */
  private resolve(p: string): string | null {
    const rel = p.replace(/\\/g, '/').replace(/^\/+/, '');
    const full = path.resolve(this.root, rel || '.');
    if (full !== this.root && !full.startsWith(this.root + path.sep)) return null;
    return full;
  }

  /** "path @ route" or "path@route" in the title */
  private parseTitle(subject: string): { arg: string; route: string } {
    const m = /^\s*(.*?)\s*(?:@\s*([A-Z0-9#._-]+))?\s*$/i.exec(subject) ?? [];
    return { arg: (m[1] ?? '').trim(), route: (m[2] ?? '').toUpperCase() };
  }

  /** Answer a letter to REQDIR, REQFIL or 7PLSRV. The letter itself is killed. */
  serve(msg: Message) {
    const server = msg.to_call;
    const { arg, route } = this.parseTitle(msg.subject);
    const to = msg.from_call;
    const at = route || this.replyAddress(msg);
    const reply = (subject: string, body: string) => { this.post({ to, at, subject, body }); };
    // the request has been answered; FBB servers do not keep it
    this.bbs.store.setStatus(msg.num, 'K');
    try {
      if (server === 'REQDIR') return this.reqdir(arg, reply);
      // an error report sent to 7PLSRV/REQFIL is a request for a correction file
      if (msg.body.includes('7PLUS error report:')) { this.onMessageErrOnly(msg); return; }
      if (!arg) return reply(`${server}: no file name`, `Put the file name in the title, e.g.  SP ${server} @ ${this.bbs.mailCall}  title: /public/readme.txt\nUse REQDIR to list the files.`);
      const f = this.resolve(arg);
      if (!f || !fs.existsSync(f) || !fs.statSync(f).isFile()) return reply(`${server}: ${arg} not found`, `File ${arg} was not found on ${this.bbs.call}. Use REQDIR to list the files.`);
      const size = fs.statSync(f).size;
      const max = this.bbs.cfg.servers.maxFileBytes;
      if (size > max) return reply(`${server}: ${arg} too big`, `${arg} is ${size} bytes; this server sends files up to ${max} bytes.`);
      const data = fs.readFileSync(f);
      const binary = isBinary(data);
      if (server === 'REQFIL' && !binary) {
        reply(path.basename(f), data.toString('latin1').replace(/\r\n?/g, '\n'));
        bus.info('server', `REQFIL ${arg} sent to ${to}${at ? ' @ ' + at : ''}`);
        return;
      }
      const parts = c7.encode(data, path.basename(f), { linesPerPart: this.cfg.linesPerPart, timestamp: Math.floor(fs.statSync(f).mtimeMs / 1000) });
      for (const p of parts) {
        const n = parts.length > 1 ? `${p.name.toUpperCase()}/${String(parts.length).padStart(2, '0')}` : p.name.toUpperCase();
        reply(`${n} ${path.basename(f)}`.slice(0, 80), p.text);
      }
      bus.info('server', `${server} ${arg} sent to ${to}${at ? ' @ ' + at : ''} as ${parts.length} 7PLUS part${parts.length > 1 ? 's' : ''}`);
    } catch (e) {
      bus.warn('server', `${server} for ${to}: ${(e as Error).message}`);
    }
  }

  /** A letter to a server that holds an error report. */
  private onMessageErrOnly(msg: Message) {
    for (const s of c7.scanMessage(msg.body)) if (s.kind === 'err') this.answerErr(msg, s.err);
  }

  /** The list of a folder. */
  private reqdir(arg: string, reply: (s: string, b: string) => void) {
    const dir = this.resolve(arg || '/');
    const shown = '/' + path.relative(this.root, dir ?? this.root).replace(/\\/g, '/');
    if (!dir || !fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) return reply(`REQDIR: ${arg} not found`, `Directory ${arg} was not found on ${this.bbs.call}.`);
    const rows: string[] = [`Directory of ${shown === '/.' ? '/' : shown} on ${this.bbs.call}`, ''];
    const ents = fs.readdirSync(dir, { withFileTypes: true }).filter(e => !e.name.startsWith('.')).sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name));
    let total = 0;
    for (const e of ents) {
      const st = fs.statSync(path.join(dir, e.name));
      const d = new Date(st.mtimeMs).toISOString().slice(0, 10);
      if (e.isDirectory()) rows.push(`${(e.name + '/').padEnd(32)} ${'<DIR>'.padStart(9)}  ${d}`);
      else { rows.push(`${e.name.padEnd(32)} ${String(st.size).padStart(9)}  ${d}`); total += st.size; }
    }
    if (!ents.length) rows.push('(empty)');
    rows.push('', `${ents.length} entries, ${total} bytes in files.`,
      `Get a file with:  SP REQFIL @ ${this.bbs.mailCall}   title: ${shown === '/.' ? '' : shown}/<name>`,
      `Binary files come as 7PLUS. Another folder:  SP REQDIR @ ${this.bbs.mailCall}   title: /<folder>`);
    reply(`REQDIR ${shown === '/.' ? '/' : shown}`, rows.join('\n'));
    bus.info('server', `REQDIR ${shown} sent`);
  }
}

/** Would this look wrong as text? Then it goes as 7PLUS. */
function isBinary(b: Buffer): boolean {
  const n = Math.min(b.length, 8192);
  let odd = 0;
  for (let i = 0; i < n; i++) {
    const c = b[i];
    if (c === 0) return true;
    if (c < 32 && c !== 9 && c !== 10 && c !== 13 && c !== 12 && c !== 26) odd++;
  }
  return odd > n / 50;
}

