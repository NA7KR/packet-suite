/**
 * File Name db.ts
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
 * Part of : Program core
 * Purpose : The database: messages, users, white pages, the forwarding queue and what was heard.
 *
 * SQLite storage (node:sqlite, no native modules, same on Windows and Linux).
 * Replaces FBB's DIRMES.SYS / INF.SYS / WP.SYS / mail folders.
 */
import { DatabaseSync } from 'node:sqlite';
import crypto from 'node:crypto';
import { SharedAccounts } from './accounts';
import { hashPasswordSync, signIn } from '@na7kr/packet-common/dist/access';

/** Private, bulletin or NTS traffic. */
export type MsgType = 'P' | 'B' | 'T';
/** N new, Y read, F forwarded, $ bulletin, K killed, H held, A archived */
export type MsgStatus = 'N' | 'Y' | 'F' | '$' | 'K' | 'H' | 'A';

/** One message, as in the table. */
export interface Message {
  num: number;
  type: MsgType;
  status: MsgStatus;
  from_call: string;
  to_call: string;
  at_bbs: string;
  bid: string;
  subject: string;
  /** R: lines, newline separated, newest first */
  headers: string;
  body: string;
  size: number;
  created: number;
  received: number;
  read_count: number;
  /** callsign of the BBS we got it from ('' = entered here) */
  source: string;
  /** last status change */
  changed: number;
}

/** One user, as in the table. The flags are 0 or 1. */
export interface User {
  call: string;
  name: string;
  home_bbs: string;
  qth: string;
  zip: string;
  locator: string;
  lang: string;
  page_lines: number;
  expert: number;
  show_headers: number;
  is_sysop: number;
  is_bbs: number;
  excluded: number;
  password: string;
  last_login: number;
  logins: number;
  last_listed: number;
  created: number;
  notes: string;
  /** 1 = a temporary password from the sysop: the user must choose their own */
  must_change: number;
}

/** One white pages entry: where a station reads its mail. */
export interface WpEntry { call: string; home_bbs: string; name: string; zip: string; qth: string; updated: number; source: string }
/** One message for one partner, and how far it got. */
export interface FwdRow { num: number; partner: string; state: 'pending' | 'sent' | 'rejected' | 'held'; updated: number }

const now = () => Date.now();

/** Everything the BBS keeps. Times are in ms since 1970, UTC. */
export class Store {
  db: DatabaseSync;
  /** shared accounts (Settings → accounts.file): users' passwords live there, not in this database */
  shared: SharedAccounts | null = null;
  /** a message went to a partner (the Stats page counts it) */
  onFwdSent: ((num: number, partner: string) => void) | null = null;

  /**
   * A user's password and must_change come from the shared accounts when they are on (not partner BBSs).
   * A sysop is always a person here: a BBS flag ticked on the sysop's own call must not lock them out.
   */
  private overlay(u: User | undefined): User | undefined {
    if (!u || !this.shared || (u.is_bbs && !u.is_sysop)) return u;
    const p = this.shared.passwordFor(u.call);
    return { ...u, password: p.password, must_change: p.mustChange ? 1 : 0 };
  }

  /**
   * Open the database and make what is missing. A new column must be added here for old databases too, as must_change
   * is.
   */
  constructor(file: string, firstMsg = 1) {
    this.db = new DatabaseSync(file);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      PRAGMA foreign_keys = ON;
      CREATE TABLE IF NOT EXISTS messages (
        num INTEGER PRIMARY KEY AUTOINCREMENT,
        type TEXT NOT NULL, status TEXT NOT NULL,
        from_call TEXT NOT NULL, to_call TEXT NOT NULL, at_bbs TEXT NOT NULL DEFAULT '',
        bid TEXT NOT NULL UNIQUE, subject TEXT NOT NULL DEFAULT '',
        headers TEXT NOT NULL DEFAULT '', body TEXT NOT NULL DEFAULT '',
        size INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL, received INTEGER NOT NULL,
        read_count INTEGER NOT NULL DEFAULT 0, source TEXT NOT NULL DEFAULT '',
        changed INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS msg_to ON messages(to_call);
      CREATE INDEX IF NOT EXISTS msg_from ON messages(from_call);
      CREATE TABLE IF NOT EXISTS reads (num INTEGER NOT NULL, call TEXT NOT NULL, ts INTEGER NOT NULL, PRIMARY KEY (num, call));
      CREATE TABLE IF NOT EXISTS fwd (
        num INTEGER NOT NULL REFERENCES messages(num) ON DELETE CASCADE,
        partner TEXT NOT NULL, state TEXT NOT NULL, updated INTEGER NOT NULL,
        PRIMARY KEY (num, partner)
      );
      CREATE INDEX IF NOT EXISTS fwd_partner ON fwd(partner, state);
      CREATE TABLE IF NOT EXISTS bids (bid TEXT PRIMARY KEY, ts INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS users (
        call TEXT PRIMARY KEY, name TEXT NOT NULL DEFAULT '', home_bbs TEXT NOT NULL DEFAULT '',
        qth TEXT NOT NULL DEFAULT '', zip TEXT NOT NULL DEFAULT '', locator TEXT NOT NULL DEFAULT '',
        lang TEXT NOT NULL DEFAULT 'EN', page_lines INTEGER NOT NULL DEFAULT 0,
        expert INTEGER NOT NULL DEFAULT 0, show_headers INTEGER NOT NULL DEFAULT 0,
        is_sysop INTEGER NOT NULL DEFAULT 0, is_bbs INTEGER NOT NULL DEFAULT 0, excluded INTEGER NOT NULL DEFAULT 0,
        password TEXT NOT NULL DEFAULT '', last_login INTEGER NOT NULL DEFAULT 0, logins INTEGER NOT NULL DEFAULT 0,
        last_listed INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL, notes TEXT NOT NULL DEFAULT ''
      );
      CREATE TABLE IF NOT EXISTS wp (
        call TEXT PRIMARY KEY, home_bbs TEXT NOT NULL DEFAULT '', name TEXT NOT NULL DEFAULT '',
        zip TEXT NOT NULL DEFAULT '', qth TEXT NOT NULL DEFAULT '', updated INTEGER NOT NULL, source TEXT NOT NULL DEFAULT ''
      );
      CREATE TABLE IF NOT EXISTS connects (
        id INTEGER PRIMARY KEY AUTOINCREMENT, call TEXT NOT NULL, port TEXT NOT NULL,
        kind TEXT NOT NULL, start INTEGER NOT NULL, end INTEGER
      );
      CREATE TABLE IF NOT EXISTS heard (call TEXT NOT NULL, port TEXT NOT NULL, last INTEGER NOT NULL, count INTEGER NOT NULL, PRIMARY KEY (call, port));
      CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT NOT NULL);
    `);
    // columns added after the first release
    const cols = (this.db.prepare('PRAGMA table_info(users)').all() as { name: string }[]).map(c => c.name);
    if (!cols.includes('must_change')) this.db.exec('ALTER TABLE users ADD COLUMN must_change INTEGER NOT NULL DEFAULT 0');
    const seq = this.db.prepare(`SELECT seq FROM sqlite_sequence WHERE name='messages'`).get() as { seq: number } | undefined;
    if (!seq && firstMsg > 1) {
      this.db.prepare(`INSERT INTO sqlite_sequence(name, seq) VALUES ('messages', ?)`).run(firstMsg - 1);
    }
  }

  /** Close the database and the shared accounts. */
  close() { this.shared?.close(); this.db.close(); }

  // ------------------------------------------------------------ messages

  /** The number the next message will get. */
  nextNumber(): number {
    const r = this.db.prepare(`SELECT seq FROM sqlite_sequence WHERE name='messages'`).get() as { seq: number } | undefined;
    return (r?.seq ?? 0) + 1;
  }

  /** Did we ever have a message with this BID? This is what stops duplicates. */
  bidExists(bid: string): boolean {
    return !!this.db.prepare(`SELECT 1 FROM bids WHERE bid = ?`).get(bid.toUpperCase());
  }

  /** Store a message and remember its BID. */
  addMessage(m: Omit<Message, 'num' | 'read_count' | 'size' | 'received' | 'changed'> & { received?: number }): Message {
    const size = Buffer.byteLength(m.body, 'latin1');
    const r = this.db.prepare(`INSERT INTO messages (type,status,from_call,to_call,at_bbs,bid,subject,headers,body,size,created,received,source,changed)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      m.type, m.status, m.from_call, m.to_call, m.at_bbs, m.bid.toUpperCase(), m.subject, m.headers, m.body, size,
      m.created, m.received ?? now(), m.source, now());
    this.db.prepare(`INSERT OR REPLACE INTO bids (bid, ts) VALUES (?, ?)`).run(m.bid.toUpperCase(), now());
    return this.getMessage(Number(r.lastInsertRowid))!;
  }

  /** One message with its text. */
  getMessage(num: number): Message | undefined {
    return this.db.prepare(`SELECT * FROM messages WHERE num = ?`).get(num) as Message | undefined;
  }

  /** The message with this BID, if it is still here. */
  getByBid(bid: string): Message | undefined {
    return this.db.prepare(`SELECT * FROM messages WHERE bid = ?`).get(bid.toUpperCase()) as Message | undefined;
  }

  /**
   * Change some fields. The size and the time of the last status change follow by themselves. The field names go into
   * the SQL: never pass on names from outside.
   */
  updateMessage(num: number, fields: Partial<Message>) {
    const keys = Object.keys(fields).filter(k => k !== 'num');
    if (!keys.length) return;
    const f: any = { ...fields };
    if (f.body !== undefined) { keys.push('size'); f.size = Buffer.byteLength(f.body, 'latin1'); }
    if (f.status !== undefined) { keys.push('changed'); f.changed = now(); }
    this.db.prepare(`UPDATE messages SET ${keys.map(k => `${k} = ?`).join(', ')} WHERE num = ?`)
      .run(...keys.map(k => f[k]), num);
  }

  /** Change only the status. */
  setStatus(num: number, status: MsgStatus) { this.updateMessage(num, { status }); }

  /** Remember who read it, and count it. */
  markRead(num: number, call: string) {
    this.db.prepare(`INSERT OR IGNORE INTO reads (num, call, ts) VALUES (?,?,?)`).run(num, call, now());
    this.db.prepare(`UPDATE messages SET read_count = read_count + 1 WHERE num = ?`).run(num);
  }

  /** Has this user read it? */
  hasRead(num: number, call: string) {
    return !!this.db.prepare(`SELECT 1 FROM reads WHERE num = ? AND call = ?`).get(num, call);
  }

  /** Who read it, and when. */
  readers(num: number): { call: string; ts: number }[] {
    return this.db.prepare(`SELECT call, ts FROM reads WHERE num = ? ORDER BY ts`).all(num) as any;
  }

  /** Generic search used by the L commands and the web console. Newest first. */
  listMessages(q: {
    since?: number; from?: string; to?: string; at?: string; type?: string; status?: string[];
    excludeStatus?: string[]; text?: string; limit?: number; offset?: number; mineFor?: string;
    visibleTo?: string; range?: [number, number]; order?: 'asc' | 'desc';
  }): Message[] {
    const w: string[] = [], a: any[] = [];
    if (q.since) { w.push('num > ?'); a.push(q.since); }
    if (q.range) { w.push('num BETWEEN ? AND ?'); a.push(q.range[0], q.range[1]); }
    if (q.from) { w.push(`from_call LIKE ?`); a.push(q.from.replace(/\*/g, '%')); }
    if (q.to) { w.push(`to_call LIKE ?`); a.push(q.to.replace(/\*/g, '%')); }
    if (q.at) { w.push(`(at_bbs LIKE ? OR at_bbs LIKE ?)`); const p = q.at.replace(/\*/g, '%'); a.push(p, p + '.%'); }
    if (q.type) { w.push('type = ?'); a.push(q.type); }
    if (q.status?.length) { w.push(`status IN (${q.status.map(() => '?').join(',')})`); a.push(...q.status); }
    if (q.excludeStatus?.length) { w.push(`status NOT IN (${q.excludeStatus.map(() => '?').join(',')})`); a.push(...q.excludeStatus); }
    if (q.text) { w.push(`(subject LIKE ? OR to_call LIKE ? OR from_call LIKE ?)`); const t = `%${q.text}%`; a.push(t, t, t); }
    if (q.mineFor) { w.push(`to_call = ?`); a.push(q.mineFor); }
    if (q.visibleTo) { w.push(`(type <> 'P' OR to_call = ? OR from_call = ?)`); a.push(q.visibleTo, q.visibleTo); }
    const sql = `SELECT num,type,status,from_call,to_call,at_bbs,bid,subject,size,created,received,read_count,source,changed,'' AS headers,'' AS body
      FROM messages ${w.length ? 'WHERE ' + w.join(' AND ') : ''} ORDER BY num ${q.order === 'asc' ? 'ASC' : 'DESC'}
      LIMIT ? OFFSET ?`;
    a.push(q.limit ?? 100000, q.offset ?? 0);
    return this.db.prepare(sql).all(...a) as unknown as Message[];
  }

  /** How many there are of each type and status: { PN: 3, "B$": 120 ... }. */
  countMessages(): Record<string, number> {
    const rows = this.db.prepare(`SELECT type, status, COUNT(*) AS n FROM messages GROUP BY type, status`).all() as any[];
    const out: Record<string, number> = {};
    for (const r of rows) out[`${r.type}${r.status}`] = r.n;
    return out;
  }

  /** Remove it for good. Its BID stays, so a copy does not come back. */
  deleteMessage(num: number) { this.db.prepare(`DELETE FROM messages WHERE num = ?`).run(num); }

  // ------------------------------------------------------------ forwarding queue

  /** Put a message in a partner's queue, unless it is there already. */
  queueFwd(num: number, partner: string, state: FwdRow['state'] = 'pending') {
    this.db.prepare(`INSERT OR IGNORE INTO fwd (num, partner, state, updated) VALUES (?,?,?,?)`).run(num, partner, state, now());
  }

  /** Change where it stands with one partner. */
  setFwd(num: number, partner: string, state: FwdRow['state']) {
    this.db.prepare(`UPDATE fwd SET state = ?, updated = ? WHERE num = ? AND partner = ?`).run(state, now(), num, partner);
    if (state === 'sent') this.onFwdSent?.(num, partner);
  }

  /** What waits for a partner: private mail first, then bulletins, oldest first. */
  pendingFor(partner: string): Message[] {
    return this.db.prepare(`SELECT m.* FROM fwd f JOIN messages m ON m.num = f.num
      WHERE f.partner = ? AND f.state = 'pending' AND m.status NOT IN ('K','H','A') ORDER BY m.type = 'B', m.num`).all(partner) as unknown as Message[];
  }

  /** Where one message stands with every partner. */
  fwdFor(num: number): FwdRow[] {
    return this.db.prepare(`SELECT * FROM fwd WHERE num = ?`).all(num) as unknown as FwdRow[];
  }

  /** How many are waiting and sent, by partner. */
  fwdCounts(): Record<string, { pending: number; sent: number }> {
    const rows = this.db.prepare(`SELECT partner, state, COUNT(*) AS n FROM fwd f JOIN messages m ON m.num = f.num
      WHERE m.status NOT IN ('K','A') GROUP BY partner, state`).all() as any[];
    const out: Record<string, { pending: number; sent: number }> = {};
    for (const r of rows) {
      out[r.partner] ??= { pending: 0, sent: 0 };
      if (r.state === 'pending') out[r.partner].pending = r.n;
      if (r.state === 'sent') out[r.partner].sent = r.n;
    }
    return out;
  }

  /** Is nothing waiting any more for this message? */
  allForwarded(num: number): boolean {
    const r = this.db.prepare(`SELECT COUNT(*) AS n FROM fwd WHERE num = ? AND state = 'pending'`).get(num) as { n: number };
    return r.n === 0;
  }

  // ------------------------------------------------------------ users

  /** One user, with the password from the shared accounts when they are on. */
  getUser(call: string): User | undefined {
    let r = this.db.prepare(`SELECT * FROM users WHERE call = ?`).get(call.toUpperCase()) as User | undefined;
    // a shared account made in another app's page: the first sign-in here creates the user
    if (!r && this.shared && this.shared.mayUse(call) && /^[A-Z0-9]+$/i.test(call)) {
      this.db.prepare(`INSERT OR IGNORE INTO users (call, created) VALUES (?, ?)`).run(call.toUpperCase(), now());
      r = this.db.prepare(`SELECT * FROM users WHERE call = ?`).get(call.toUpperCase()) as User | undefined;
    }
    return this.overlay(r);
  }

  /** The user, made now if new. */
  ensureUser(call: string): { user: User; isNew: boolean } {
    const u = this.getUser(call);
    if (u) return { user: u, isNew: false };
    this.db.prepare(`INSERT INTO users (call, created) VALUES (?, ?)`).run(call.toUpperCase(), now());
    return { user: this.getUser(call)!, isNew: true };
  }

  /**
   * Change some fields; a password goes to the shared accounts when they are on. The field names go into the SQL:
   * never pass on names from outside.
   */
  updateUser(call: string, fields: Partial<User>) {
    if (this.shared && ('password' in fields || 'must_change' in fields)) {
      const u = this.db.prepare(`SELECT is_bbs, is_sysop FROM users WHERE call = ?`).get(call.toUpperCase()) as { is_bbs?: number; is_sysop?: number } | undefined;
      // as in overlay(): a BBS keeps its own password here, a sysop always uses the shared one
      if (!u?.is_bbs || u.is_sysop) {
        if ('password' in fields) this.shared.setPassword(call, String(fields.password ?? ''), !!fields.must_change, 'bbs');
        else this.shared.setMustChange(call, !!fields.must_change, 'bbs');
      }
    }
    const keys = Object.keys(fields).filter(k => k !== 'call');
    if (!keys.length) return;
    this.db.prepare(`UPDATE users SET ${keys.map(k => `${k} = ?`).join(', ')} WHERE call = ?`)
      .run(...keys.map(k => (fields as any)[k]), call.toUpperCase());
  }

  /** Every user, by call. */
  listUsers(): User[] {
    return (this.db.prepare(`SELECT * FROM users ORDER BY call`).all() as unknown as User[]).map(u => this.overlay(u)!);
  }

  /** Remove a user here; a shared account stays. */
  deleteUser(call: string) { this.db.prepare(`DELETE FROM users WHERE call = ?`).run(call.toUpperCase()); }

  /** What is stored instead of a password: scrypt with its own salt. The other apps read the same form. */
  static hashPassword(pw: string): string { return hashPasswordSync(pw); }

  /**
   * Is this the user's password? Gives what is kept for them now, '' when it is wrong. An old one that is too easy to
   * guess is kept again, stronger.
   */
  signIn(call: string, stored: string, pw: string): Promise<string> {
    return signIn(stored, pw, () => this.getUser(call)?.password, password => { this.updateUser(call, { password, must_change: this.getUser(call)?.must_change }); });
  }

  // ------------------------------------------------------------ white pages

  /** The white pages entry of a station. */
  wpGet(call: string): WpEntry | undefined {
    return this.db.prepare(`SELECT * FROM wp WHERE call = ?`).get(call.toUpperCase()) as WpEntry | undefined;
  }

  /**
   * Sources: U = entered by the user here, WU = entered by the user at another BBS (/U in a WP message),
   * WP = gathered by another BBS (/G, /I), R = gathered here from R: lines.
   * The newest wins, but something gathered never replaces what a user entered.
   */
  wpUpdate(e: Partial<WpEntry> & { call: string }, source: string) {
    const cur = this.wpGet(e.call);
    const merged = {
      call: e.call.toUpperCase(),
      home_bbs: e.home_bbs || cur?.home_bbs || '',
      name: e.name || cur?.name || '',
      zip: e.zip || cur?.zip || '',
      qth: e.qth || cur?.qth || '',
      updated: e.updated ?? now(),
      source,
    };
    const entered = (s: string) => s === 'U' || s === 'WU';
    if (cur && entered(cur.source) && !entered(source)) return false;
    if (cur && cur.updated > merged.updated && entered(cur.source) === entered(source)) return false;
    this.db.prepare(`INSERT OR REPLACE INTO wp (call, home_bbs, name, zip, qth, updated, source) VALUES (?,?,?,?,?,?,?)`)
      .run(merged.call, merged.home_bbs, merged.name, merged.zip, merged.qth, merged.updated, merged.source);
    return true;
  }

  /** White pages by call, home BBS or name; * stands for anything. */
  wpSearch(pattern: string, limit = 200): WpEntry[] {
    const p = pattern.toUpperCase().replace(/\*/g, '%');
    return this.db.prepare(`SELECT * FROM wp WHERE call LIKE ? OR home_bbs LIKE ? OR name LIKE ? ORDER BY call LIMIT ?`)
      .all(p, p, p, limit) as unknown as WpEntry[];
  }

  /** Entries from one source that changed after a time, for the WP updates. */
  wpChangedSince(ts: number, source: string): WpEntry[] {
    return this.db.prepare(`SELECT * FROM wp WHERE updated > ? AND source = ? ORDER BY call`).all(ts, source) as unknown as WpEntry[];
  }

  // ------------------------------------------------------------ connects / heard / kv

  /** Someone connected; gives the number for endConnect(). */
  logConnect(call: string, port: string, kind: string): number {
    const r = this.db.prepare(`INSERT INTO connects (call, port, kind, start) VALUES (?,?,?,?)`).run(call, port, kind, now());
    return Number(r.lastInsertRowid);
  }

  /** They are gone. */
  endConnect(id: number) { this.db.prepare(`UPDATE connects SET end = ? WHERE id = ?`).run(now(), id); }

  /** The last connections, newest first. */
  lastConnects(limit = 20, kind?: string) {
    return this.db.prepare(`SELECT * FROM connects ${kind ? 'WHERE kind = ?' : ''} ORDER BY id DESC LIMIT ?`)
      .all(...(kind ? [kind, limit] : [limit])) as { call: string; port: string; kind: string; start: number; end: number | null }[];
  }

  /** A station was heard on a port. */
  heard(call: string, port: string) {
    this.db.prepare(`INSERT INTO heard (call, port, last, count) VALUES (?,?,?,1)
      ON CONFLICT(call, port) DO UPDATE SET last = excluded.last, count = count + 1`).run(call, port, now());
  }

  /** The stations heard last. */
  heardList(limit = 30) {
    return this.db.prepare(`SELECT * FROM heard ORDER BY last DESC LIMIT ?`).all(limit) as { call: string; port: string; last: number; count: number }[];
  }

  /** A single remembered value. */
  kvGet(k: string): string | undefined {
    return (this.db.prepare(`SELECT v FROM kv WHERE k = ?`).get(k) as { v: string } | undefined)?.v;
  }

  /** Remember a single value. */
  kvSet(k: string, v: string) { this.db.prepare(`INSERT OR REPLACE INTO kv (k, v) VALUES (?, ?)`).run(k, v); }

  /** Forget old BIDs of messages that are gone. */
  purgeBids(olderThan: number) {
    return Number(this.db.prepare(`DELETE FROM bids WHERE ts < ? AND bid NOT IN (SELECT bid FROM messages)`).run(olderThan).changes);
  }
}
