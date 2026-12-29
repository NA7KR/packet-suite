/**
 * File Name mailfile.ts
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
 * Purpose : The mail file: every folder, message and BBS list in one SQLite file.
 *
 * Like Outlook's PST: <data>/Mail/DigiStation-Mail.db holds the Inbox, Drafts, Outbox, Sent, Deleted, the bulletins, and each
 * BBS's list and rules. A message stays until the user deletes it here, whatever happens to it on the BBS.
 * "copies" says which number a message has on which BBS, so that it is fetched once, and killed there when it is deleted here.
 * Once a day a second copy is written beside it (.bak). Mail from before 0.1.48 (JSON and text files) is copied in once;
 * those files are left as they were.
 */
import fs from 'node:fs';
import path from 'node:path';
import { backup, DatabaseSync } from 'node:sqlite';
import type { MailBoxes, MailDraft, MailFolder, MailHead, MailRow, MailRules, MailState } from '../shared/types';
import { addresses, baseCall, checkDraft, listDate, splitMail, SUBJECT_MAX, TEXT_MAX } from '../shared/mailtext';

export const MAIL_FILE = 'DigiStation-Mail.db';
const DAY = 86_400_000;
const FOLDERS: MailFolder[] = ['inbox', 'drafts', 'outbox', 'sent', 'deleted', 'bulletins'];
const SCHEMA = `
  CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);
  CREATE TABLE IF NOT EXISTS bbs (profile TEXT PRIMARY KEY, title TEXT NOT NULL, state TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT, folder TEXT NOT NULL, was TEXT NOT NULL DEFAULT '', profile TEXT NOT NULL DEFAULT '',
    type TEXT NOT NULL DEFAULT 'P', sender TEXT NOT NULL DEFAULT '', rcpt TEXT NOT NULL DEFAULT '', at TEXT NOT NULL DEFAULT '',
    subject TEXT NOT NULL DEFAULT '', bid TEXT NOT NULL DEFAULT '', date INTEGER NOT NULL, text TEXT NOT NULL DEFAULT '',
    read INTEGER NOT NULL DEFAULT 0, state TEXT NOT NULL DEFAULT '', error TEXT NOT NULL DEFAULT '');
  CREATE INDEX IF NOT EXISTS messages_folder ON messages (folder, date);
  CREATE INDEX IF NOT EXISTS messages_bid ON messages (bid) WHERE bid <> '';
  CREATE TABLE IF NOT EXISTS copies (
    profile TEXT NOT NULL, num INTEGER NOT NULL, msg INTEGER, kill INTEGER NOT NULL DEFAULT 0, compressed INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (profile, num)) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS copies_msg ON copies (msg);
`;
/** Everything of a message but its text, as MailHead has it. */
const HEAD = "m.id, m.folder, m.profile AS profileId, coalesce(b.title, '') AS bbs, m.type, m.sender AS \"from\", m.rcpt AS \"to\", m.at, m.subject, m.date, length(m.text) AS size, m.read, m.state, m.error, "
  + 'EXISTS (SELECT 1 FROM copies c WHERE c.msg = m.id AND c.kill = 1) AS killing';

/** A message as it came from a BBS. */
export interface NewMail { num: number; type: string; from: string; to: string; at: string; subject: string; bid?: string; date: number; text: string; compressed: boolean }

/** What an old Mail file (before 0.1.48) had besides what MailState has now. */
type OldState = Omit<MailState, 'got'> & { got?: Record<number, { file: string; ts: number; read: boolean; compressed: boolean }> };

/** The mail file. Opened at the first use, and again when the data folder was changed. */
export class MailStore {
  private db: DatabaseSync | null = null;
  private opened = '';
  private cache = new Map<string, MailState>();
  /** what the user should know about the file: it was damaged, or old mail could not be read */
  notice = '';

  constructor(private dir: () => string, private mycall: () => string = () => '') {}

  /** Where the file is. */
  get file() { return path.join(this.dir(), MAIL_FILE); }

  // ------------------------------------------------------------ the file

  /** The open file. */
  private get d(): DatabaseSync {
    if (this.db && this.opened === this.file) return this.db;
    this.close();
    const file = this.file;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    try { this.db = this.openFile(file); } catch (e) {
      // 11 = damaged, 26 = no database. Anything else (held by another program, no permission) must not touch the file.
      const code = (e as { errcode?: number }).errcode ?? 0;
      if (![11, 26].includes(code & 0xff)) throw new Error(`The mail file cannot be opened (${(e as Error).message}): ${file}`);
      const aside = `${file}.damaged-${Date.now()}`;
      fs.renameSync(file, aside);
      const bak = file + '.bak', has = fs.existsSync(bak);
      if (has) fs.copyFileSync(bak, file);
      this.notice = `The mail file was damaged and is kept as ${path.basename(aside)}. ${has ? "The last daily copy is used instead." : "A new one was started."}`;
      this.db = this.openFile(file);
    }
    this.opened = file;
    this.importOld();
    void this.daily();
    return this.db;
  }

  /** Opens it and makes what is missing in it. Mail that was being sent when the app ended may have arrived: the user decides. */
  private openFile(file: string) {
    const db = new DatabaseSync(file);
    try {
      db.exec('PRAGMA journal_mode = DELETE; PRAGMA synchronous = FULL; PRAGMA busy_timeout = 3000;');
      db.exec(SCHEMA);
      db.exec("UPDATE messages SET state = 'unsure', error = 'DigiStation or the link stopped while it was being sent.' WHERE folder = 'outbox' AND state = 'sending'");
    } catch (e) { db.close(); throw e; }
    return db;
  }

  /** Closes the file; the next use opens it again. */
  close() { this.db?.close(); this.db = null; this.opened = ''; this.cache.clear(); }

  /** Does it all or nothing. */
  private all<T>(fn: () => T): T {
    const d = this.d;
    if (d.isTransaction) return fn();
    d.exec('BEGIN IMMEDIATE');
    try { const r = fn(); d.exec('COMMIT'); return r; } catch (e) { if (d.isTransaction) d.exec('ROLLBACK'); this.cache.clear(); throw e; }
  }

  /** The copy beside the file, once a day, written under another name first. */
  private async daily() {
    const db = this.db!, bak = this.opened + '.bak', tmp = bak + '.tmp';
    try {
      if (fs.existsSync(bak) && Date.now() - fs.statSync(bak).mtimeMs < DAY) return;
      await backup(db, tmp);
      fs.renameSync(tmp, bak);
    } catch { /* closed meanwhile, or no room: the next start tries again */ }
  }

  /** Copies the JSON and text files of older versions in, once for each. */
  private importOld() {
    const dir = this.dir(), d = this.d;
    for (const f of fs.readdirSync(dir).filter(x => x.endsWith('.json'))) {
      if (d.prepare('SELECT 1 FROM meta WHERE key = ?').get('import:' + f)) continue;
      let old: OldState;
      try { old = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')) as OldState; } catch { this.notice = `The old mail list ${f} could not be read; it was left as it is.`; continue; }
      if (!old || !old.profileId || !Array.isArray(old.rows)) continue;
      this.all(() => {
        const p = old.profileId;
        const { got = {}, kills = [], ...st } = old;
        this.cache.delete(p);
        d.prepare('INSERT OR REPLACE INTO bbs (profile, title, state) VALUES (?, ?, ?)').run(p, old.title ?? '', JSON.stringify(st));
        for (const [k, g] of Object.entries(got)) {
          const num = Number(k), row = old.rows.find(r => r.num === num);
          const file = [g.file, path.join(dir, p.replace(/[^\w-]/g, '_'), num + '.txt')].find(x => x && fs.existsSync(x));
          if (!file) continue;
          const text = fs.readFileSync(file, 'latin1'), seen = row?.seen ?? g.ts;
          const id = this.add(p, { num, type: row?.ts[0] ?? 'B', from: row?.from ?? '', to: row?.to ?? '', at: row?.at ?? '', subject: row?.subject ?? '', date: row ? listDate(row.date, seen) : g.ts, text, compressed: g.compressed });
          if (g.read) d.prepare('UPDATE messages SET read = 1 WHERE id = ?').run(id);
        }
        for (const n of kills) d.prepare('INSERT INTO copies (profile, num, kill) VALUES (?, ?, 1) ON CONFLICT DO UPDATE SET kill = 1').run(p, n);
        d.prepare('INSERT INTO meta (key, value) VALUES (?, ?)').run('import:' + f, new Date().toISOString());
      });
    }
  }

  // ------------------------------------------------------------ a BBS's list

  /** One BBS's list; an empty one when it is new. What is returned is the live object: call save after changing it. */
  get(profileId: string, title = ''): MailState {
    const d = this.d;
    let s = this.cache.get(profileId);
    if (!s) {
      const r = d.prepare('SELECT title, state FROM bbs WHERE profile = ?').get(profileId) as { title: string; state: string } | undefined;
      s = { title: r?.title ?? title, lastNum: 0, rows: [], rules: { to: [], subjects: [] }, picks: [], lastRefresh: 0, compressed: false, ...(r ? JSON.parse(r.state) as object : {}), profileId, got: {}, kills: [] };
      this.cache.set(profileId, s);
    }
    if (title) s.title = title;
    s.got = {}; s.kills = [];
    for (const c of d.prepare('SELECT c.num, c.msg, c.kill, c.compressed, coalesce(m.read, 1) AS read FROM copies c LEFT JOIN messages m ON m.id = c.msg WHERE c.profile = ? ORDER BY c.num').all(profileId) as { num: number; msg: number | null; kill: number; compressed: number; read: number }[]) {
      s.got[c.num] = { id: c.msg, read: !!c.read, compressed: !!c.compressed };
      if (c.kill) s.kills.push(c.num);
    }
    return s;
  }

  /** Writes the list (not the messages: they are written when they come). */
  save(s: MailState) {
    const { got: _got, kills: _kills, ...st } = s;
    this.d.prepare('INSERT INTO bbs (profile, title, state) VALUES (?, ?, ?) ON CONFLICT DO UPDATE SET title = excluded.title, state = excluded.state').run(s.profileId, s.title, JSON.stringify(st));
  }

  /**
   * New rows from a listing; keeps the newest 2000. A number that now belongs to another message (the BBS started
   * counting again) is forgotten here, so that the new message is fetched and never killed in the old one's place.
   */
  merge(s: MailState, rows: MailRow[]): number {
    const have = new Map(s.rows.map(r => [r.num, r]));
    let added = 0;
    this.all(() => {
      for (const r of rows) {
        const old = have.get(r.num) ?? this.copyHead(s.profileId, r.num);
        const same = !old || (baseCall(old.to) === baseCall(r.to) && baseCall(old.from) === baseCall(r.from) && old.ts[0] === r.ts[0]);
        const row = have.get(r.num);
        const a = row?.subject.trim().toLowerCase() ?? '', b = r.subject.trim().toLowerCase();
        if (row && same && (a.startsWith(b) || b.startsWith(a))) { row.ts = r.ts; continue; }
        if (!same || row) {
          this.d.prepare('DELETE FROM copies WHERE profile = ? AND num = ?').run(s.profileId, r.num);
          delete s.got[r.num];
          s.kills = s.kills.filter(n => n !== r.num); s.picks = s.picks.filter(n => n !== r.num);
        }
        have.set(r.num, r); added++;
      }
      s.rows = [...have.values()].sort((a, b) => b.num - a.num).slice(0, 2000);
      s.lastNum = Math.max(s.lastNum, ...rows.map(r => r.num), 0);
    });
    return added;
  }

  /** Who a message with this number was from and to, if it is here. */
  private copyHead(profileId: string, num: number): Pick<MailRow, 'to' | 'from' | 'ts'> | undefined {
    return this.d.prepare('SELECT m.rcpt AS "to", m.sender AS "from", m.type AS ts FROM copies c JOIN messages m ON m.id = c.msg WHERE c.profile = ? AND c.num = ?').get(profileId, num) as Pick<MailRow, 'to' | 'from' | 'ts'> | undefined;
  }

  /** Cleans and saves the rules, at most 100 of each. */
  setRules(profileId: string, rules: MailRules) {
    const s = this.get(profileId);
    const clean = (a: string[]) => [...new Set(a.map(x => String(x).trim()).filter(Boolean))].slice(0, 100);
    s.rules = { to: clean(rules.to).map(t => t.toUpperCase()), subjects: clean(rules.subjects) };
    this.save(s);
    return s;
  }

  /** Ticks or unticks messages to download. One that was deleted here for good can be ticked again; then it is not killed. */
  setPicks(profileId: string, nums: number[], on: boolean) {
    const s = this.get(profileId);
    const set = new Set(s.picks);
    for (const n of nums) {
      if (on) { set.add(n); this.d.prepare('DELETE FROM copies WHERE profile = ? AND num = ? AND msg IS NULL').run(profileId, n); } else set.delete(n);
    }
    const now = this.get(profileId);
    now.picks = [...set].filter(n => s.rows.some(r => r.num === n) && !now.got[n]).sort((a, b) => a - b);
    this.save(now);
    return now;
  }

  // ------------------------------------------------------------ messages from the BBS

  /** Personal mail to the user, from the user, or something else: the folder it goes to. */
  private folderFor(m: Pick<NewMail, 'type' | 'from' | 'to'>): MailFolder {
    const me = baseCall(this.mycall());
    if (m.type !== 'P') return 'bulletins';
    if (!me || baseCall(m.to) === me) return 'inbox';
    return baseCall(m.from) === me ? 'sent' : 'bulletins';
  }

  /**
   * Keeps a message that was downloaded, and gives its id. The same message from a second BBS (or over another connection
   * to the same one), or one that was written here and sent, is not stored twice.
   */
  add(profileId: string, m: NewMail): number {
    return this.all(() => {
      const d = this.d, folder = this.folderFor(m);
      const bid = m.bid || (/^bid\s*:\s*(\S+)/im.exec(splitMail(m.text).head)?.[1] ?? '');
      const link = (id: number, kill = 0) => {
        d.prepare('INSERT INTO copies (profile, num, msg, kill, compressed) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO UPDATE SET msg = excluded.msg, kill = excluded.kill, compressed = excluded.compressed').run(profileId, m.num, id, kill, m.compressed ? 1 : 0);
        return id;
      };
      const here = d.prepare('SELECT msg FROM copies WHERE profile = ? AND num = ? AND msg IS NOT NULL').get(profileId, m.num) as { msg: number } | undefined;
      if (here) return here.msg;
      const twin = (bid ? d.prepare("SELECT id, folder FROM messages WHERE bid = ? AND sender = ? AND rcpt = ? AND (folder = ? OR (folder = 'deleted' AND was = ?))").get(bid, m.from, m.to, folder, folder) : undefined) as { id: number; folder: string } | undefined;
      if (twin) return link(twin.id, twin.folder === 'deleted' && folder === 'inbox' ? 1 : 0);
      if (folder === 'sent') {
        const mine = d.prepare("SELECT id, subject FROM messages WHERE folder IN ('sent', 'deleted') AND state = 'sent' AND profile = ? AND rcpt = ? AND abs(date - ?) < ? AND NOT EXISTS (SELECT 1 FROM copies c WHERE c.msg = messages.id) ORDER BY id").all(profileId, m.to, m.date, 3 * DAY) as { id: number; subject: string }[];
        const same = mine.find(x => m.subject && x.subject.toLowerCase().startsWith(m.subject.toLowerCase()));
        if (same) { if (bid) d.prepare('UPDATE messages SET bid = ? WHERE id = ?').run(bid, same.id); return link(same.id); }
      }
      const r = d.prepare('INSERT INTO messages (folder, profile, type, sender, rcpt, at, subject, bid, date, text, read) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(folder, profileId, m.type, m.from, m.to, m.at, m.subject, bid, m.date, m.text, folder === 'sent' ? 1 : 0);
      return link(Number(r.lastInsertRowid));
    });
  }

  /** Keeps several messages that came together, written to the disk once: each write on its own can hold up the audio. Gives their ids. */
  addAll(profileId: string, list: NewMail[]): number[] { return this.all(() => list.map(m => this.add(profileId, m))); }

  /** The BBS has answered for a message that was to be killed there: no longer waiting. */
  killDone(profileId: string, num: number) { this.d.prepare('UPDATE copies SET kill = 0 WHERE profile = ? AND num = ?').run(profileId, num); }
  /** The messages waiting to be killed on this BBS. */
  kills(profileId: string) { return (this.d.prepare('SELECT num FROM copies WHERE profile = ? AND kill = 1 ORDER BY num').all(profileId) as { num: number }[]).map(r => r.num); }

  // ------------------------------------------------------------ folders

  /** How much is in each folder, and about the file. */
  boxes(): MailBoxes {
    const d = this.d;
    const counts = Object.fromEntries(FOLDERS.map(f => [f, { total: 0, unread: 0 }])) as MailBoxes['counts'];
    for (const r of d.prepare('SELECT folder, count(*) AS total, sum(read = 0) AS unread FROM messages GROUP BY folder').all() as { folder: MailFolder; total: number; unread: number }[]) if (counts[r.folder]) counts[r.folder] = { total: r.total, unread: r.unread };
    const { n } = d.prepare('SELECT count(*) AS n FROM copies WHERE kill = 1').get() as { n: number };
    const calls = (d.prepare("SELECT DISTINCT CASE WHEN folder = 'inbox' THEN sender ELSE rcpt END AS c FROM messages WHERE folder IN ('inbox', 'sent') ORDER BY c LIMIT 500").all() as { c: string }[]).map(r => r.c).filter(Boolean);
    let size = 0;
    try { size = fs.statSync(this.opened).size; } catch { /* just moved */ }
    return { counts, killing: n, calls, file: this.opened, size, notice: this.notice };
  }

  /** A folder's messages, newest first, at most 2000. The search looks in the callsigns, the subject and the text. */
  list(folder: MailFolder, search = ''): MailHead[] {
    const q = '%' + search.trim().slice(0, 100).replace(/[\\%_]/g, '\\$&') + '%';
    return (this.d.prepare(`SELECT ${HEAD} FROM messages m LEFT JOIN bbs b ON b.profile = m.profile WHERE m.folder = ?
      AND (? = '%%' OR m.sender LIKE ? ESCAPE '\\' OR m.rcpt LIKE ? ESCAPE '\\' OR m.subject LIKE ? ESCAPE '\\' OR m.text LIKE ? ESCAPE '\\') ORDER BY m.date DESC, m.id DESC LIMIT 2000`).all(folder, q, q, q, q, q) as unknown as MailHead[]).map(clean);
  }

  /** One message, without marking it read; null when it is not here. */
  peek(id: number): { head: MailHead; text: string } | null {
    const r = this.d.prepare(`SELECT ${HEAD}, m.text FROM messages m LEFT JOIN bbs b ON b.profile = m.profile WHERE m.id = ?`).get(id) as unknown as (MailHead & { text: string }) | undefined;
    if (!r) return null;
    const { text, ...head } = r;
    return { head: clean(head), text };
  }

  /** One message, now read. */
  open(id: number) {
    this.mark([id], true);
    return this.peek(id);
  }

  /** Marks messages read or unread. */
  mark(ids: number[], read: boolean) { this.all(() => { for (const id of ids) this.d.prepare('UPDATE messages SET read = ? WHERE id = ?').run(read ? 1 : 0, id); }); }

  /**
   * Deletes messages. From a folder they go to Deleted, and mail to the user is also killed on the BBS at the next connect.
   * From Deleted they go for good. What is being sent now stays.
   */
  remove(ids: number[]) {
    this.all(() => {
      const d = this.d;
      for (const id of ids) {
        const m = d.prepare('SELECT folder, state FROM messages WHERE id = ?').get(id) as { folder: MailFolder; state: string } | undefined;
        if (!m || m.state === 'sending') continue;
        if (m.folder === 'deleted') {
          d.prepare('UPDATE copies SET msg = NULL WHERE msg = ?').run(id);
          d.prepare('DELETE FROM messages WHERE id = ?').run(id);
          continue;
        }
        d.prepare("UPDATE messages SET folder = 'deleted', was = folder, read = 1 WHERE id = ?").run(id);
        if (m.folder !== 'inbox') continue;
        // not for one the BBS has said is gone already
        for (const c of d.prepare('SELECT profile, num FROM copies WHERE msg = ?').all(id) as { profile: string; num: number }[]) {
          const row = this.get(c.profile).rows.find(r => r.num === c.num);
          if (!row || !/K/.test(row.ts.slice(1))) d.prepare('UPDATE copies SET kill = 1 WHERE profile = ? AND num = ?').run(c.profile, c.num);
        }
      }
    });
  }

  /** Puts messages back where they were deleted from; they are not killed on the BBS any more. What was to be sent becomes a draft. */
  restore(ids: number[]) {
    this.all(() => {
      for (const id of ids) {
        const r = this.d.prepare("UPDATE messages SET folder = CASE was WHEN 'outbox' THEN 'drafts' WHEN '' THEN 'inbox' ELSE was END, state = CASE was WHEN 'outbox' THEN '' ELSE state END, was = '' WHERE id = ? AND folder = 'deleted'").run(id);
        if (r.changes) this.d.prepare('UPDATE copies SET kill = 0 WHERE msg = ?').run(id);
      }
    });
  }

  // ------------------------------------------------------------ writing and sending

  /** Whether this id is still a draft, or waits in the Outbox: only that may be written again. */
  private writable(id?: number) {
    const m = id ? this.d.prepare('SELECT folder, state FROM messages WHERE id = ?').get(id) as { folder: string; state: string } | undefined : undefined;
    if (m?.state === 'sending') throw new Error('This message is being sent right now.');
    return !!m && (m.folder === 'drafts' || m.folder === 'outbox');
  }

  /** Keeps a message that is not finished; also one taken back from the Outbox. Gives its id. */
  saveDraft(x: MailDraft): number {
    const v = [x.profileId, baseCall(this.mycall()), x.to.slice(0, 500), x.subject.slice(0, SUBJECT_MAX), x.text.slice(0, TEXT_MAX), Date.now()];
    if (this.writable(x.id)) {
      this.d.prepare("UPDATE messages SET folder = 'drafts', state = '', error = '', profile = ?, sender = ?, rcpt = ?, subject = ?, text = ?, date = ?, at = '' WHERE id = ?").run(...v, x.id!);
      return x.id!;
    }
    return Number(this.d.prepare("INSERT INTO messages (folder, read, profile, sender, rcpt, subject, text, date) VALUES ('drafts', 1, ?, ?, ?, ?, ?, ?)").run(...v).lastInsertRowid);
  }

  /** Puts a message in the Outbox, once for each address, and takes away its draft. Throws in the user's words if it cannot be sent. */
  queue(x: MailDraft): number[] {
    if (!this.mycall()) throw new Error('Set your callsign in Settings first.');
    const to = addresses(x.to);
    checkDraft(x);
    return this.all(() => {
      if (this.writable(x.id)) this.d.prepare('DELETE FROM messages WHERE id = ?').run(x.id!);
      return to.map(a => {
        const [call, at = ''] = a.split('@');
        return Number(this.d.prepare("INSERT INTO messages (folder, state, read, profile, sender, rcpt, at, subject, text, date) VALUES ('outbox', 'queued', 1, ?, ?, ?, ?, ?, ?, ?)")
          .run(x.profileId, baseCall(this.mycall()), call, at, x.subject.trim().slice(0, SUBJECT_MAX), x.text, Date.now()).lastInsertRowid);
      });
    });
  }

  /** Sends one again that failed, or whose fate is not known. */
  requeue(ids: number[]) { this.all(() => { for (const id of ids) this.d.prepare("UPDATE messages SET state = 'queued', error = '' WHERE id = ? AND folder = 'outbox' AND state <> 'sending'").run(id); }); }

  /** What waits to be sent over this connection, oldest first. */
  waiting(profileId: string) {
    return this.d.prepare("SELECT id, rcpt AS \"to\", at, subject, text FROM messages WHERE folder = 'outbox' AND state = 'queued' AND profile = ? ORDER BY id").all(profileId) as { id: number; to: string; at: string; subject: string; text: string }[];
  }

  /** Whether it is still waiting: the user may have taken it back meanwhile. If so it is now being sent. */
  startSending(id: number) { return Number(this.d.prepare("UPDATE messages SET state = 'sending', error = '' WHERE id = ? AND folder = 'outbox' AND state = 'queued'").run(id).changes) > 0; }

  /** Waiting again, refused, or perhaps sent: it stays in the Outbox and says why. */
  notSent(id: number, state: 'queued' | 'failed' | 'unsure', error: string) { this.d.prepare("UPDATE messages SET state = ?, error = ? WHERE id = ? AND folder = 'outbox'").run(state, error.slice(0, 300), id); }

  /** The BBS has it, or the user says so: to Sent. With its number there, it is not downloaded as well. */
  sent(id: number, num = 0, bid = '') {
    this.all(() => {
      const m = this.d.prepare("SELECT profile, rcpt FROM messages WHERE id = ? AND folder = 'outbox'").get(id) as { profile: string; rcpt: string } | undefined;
      if (!m) return;
      this.d.prepare("UPDATE messages SET folder = 'sent', state = 'sent', error = '', bid = ?, date = ? WHERE id = ?").run(bid, Date.now(), id);
      // a message to oneself has to come into the Inbox too
      if (num && m.rcpt !== baseCall(this.mycall())) this.d.prepare('INSERT INTO copies (profile, num, msg) VALUES (?, ?, ?) ON CONFLICT DO UPDATE SET msg = excluded.msg, kill = 0').run(m.profile, num, id);
    });
  }
}

/** SQLite has no true and false. */
function clean(h: MailHead): MailHead { return { ...h, read: !!h.read, killing: !!h.killing }; }
