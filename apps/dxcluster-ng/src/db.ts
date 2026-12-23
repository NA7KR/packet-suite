/**
 * File Name db.ts
 * NA7KR Packet Suite - DXCluster-NG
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
 * Purpose : The database: users, spots, WWV, announcements, mail, watch lists and logins.
 *
 * SQLite storage (node:sqlite, no native modules). Replaces DXSpider's
 * users.v3j, spots/ day files, wwv/wcy logs, msg/ mail folder and filter files.
 */
import { DatabaseSync } from 'node:sqlite';
import crypto from 'node:crypto';
import { SharedAccounts, baseOf } from './accounts';
import { bandOf } from './bands';
import { spotMode } from './mode';
import { cty } from './prefix';

/** U user, S DXSpider node, R AR-Cluster, C CLX, L CC Cluster, A AK1A/other node, W web */
export type UserSort = 'U' | 'S' | 'R' | 'C' | 'L' | 'A';
export const NODE_SORTS = new Set(['S', 'R', 'C', 'L', 'A']);

/** One user, or a partner node (`sort` tells which). */
export interface User {
  call: string;
  sort: UserSort;
  name: string;
  qth: string;
  qra: string;
  lat: number | null;
  lon: number | null;
  homenode: string;
  email: string;
  priv: number;
  password: string;
  lockout: number;
  registered: number;
  lang: string;
  page: number;
  /** comma list of on/off flags; see FLAG_DEFAULTS */
  flags: string;
  /** JSON: { spots: {accept:[], reject:[]}, ann: … } */
  filters: string;
  buddies: string;
  last_in: number;
  last_out: number;
  logins: number;
  created: number;
  notes: string;
  /** 1 = signed in with a temporary password from the sysop: must choose a new one */
  must_change: number;
}

/** SET/x and UNSET/x switches, with their defaults. */
export const FLAG_DEFAULTS: Record<string, boolean> = {
  dx: true, announce: true, talk: true, wwv: true, wcy: true, wx: true, beep: false, here: true,
  dxcq: false, dxitu: false, dxgrid: false, echo: true, logininfo: false, anntalk: true, rbn: false, skimmer: false,
  ft8: false, ve7cc: false, prompt: true, sendpc16: true,
};

/** One spot. `time` is in milliseconds, `freq` in kHz. */
export interface Spot {
  id: number;
  freq: number;       // kHz
  call: string;
  time: number;       // ms
  comment: string;
  spotter: string;
  origin: string;     // node it entered the network at
  ip: string;
  /** filled in when it is stored, for the stats page: band, mode, cty.dat primary prefix */
  band?: string;
  mode?: string;
  dxcc?: string;
}

/** A watch-list entry: alert the owner when a country ('country', value = cty primary prefix) or a call ('call', wildcards) is spotted. */
export interface Watch {
  id: number; owner: string; kind: 'country' | 'call'; value: string;
  /** comma lists; empty = any */
  bands: string; modes: string;
  email: number; push: number; active: number; created: number; hits: number; last_hit: number;
}

/** Per-user web settings (band/mode chips, DX and spotter country filters as cty.dat primary prefixes, how they get alerts), kept as JSON in kv under prefs:<call>. */
export interface Prefs { bands?: string[]; modes?: string[]; dxcc?: string[]; spotterDxcc?: string[]; push?: import('./notify').PushPrefs }

/** A WWV report: the sun and the magnetic field. */
export interface Wwv { id: number; time: number; sfi: number; a: number; k: number; forecast: string; logger: string; origin: string }
/** A WCY report, the German counterpart of WWV. */
export interface Wcy { id: number; time: number; sfi: number; a: number; k: number; expk: number; r: number; sa: string; gmf: string; aurora: string; logger: string; origin: string }
/** An announcement. */
export interface Ann { id: number; time: number; from_call: string; to: string; text: string; origin: string; sysop: number }
/** A message between users of this node. */
export interface Mail {
  num: number; from_call: string; to_call: string; subject: string; body: string;
  private: number; rr: number; read: number; created: number; origin: string; deleted: number;
}

const now = () => Date.now();

/** Everything that is kept. The Stats page, the archive and a few counts read the same tables themselves: look there too when a table changes. */
export class Store {
  db: DatabaseSync;
  /** shared accounts (Settings → accounts.file): passwords live there, not in this database */
  shared: SharedAccounts | null = null;

  /** A user's password and must_change come from the shared accounts when they are on (base calls of users only). */
  private overlay(u: User | undefined): User | undefined {
    if (!u || !this.shared || u.sort !== 'U' || u.call !== baseOf(u.call)) return u;
    const p = this.shared.passwordFor(u.call);
    return { ...u, password: p.password, must_change: p.mustChange ? 1 : 0 };
  }

  /** Open the database, make the tables and add what later versions added. */
  constructor(file: string) {
    this.db = new DatabaseSync(file);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      CREATE TABLE IF NOT EXISTS users (
        call TEXT PRIMARY KEY, sort TEXT NOT NULL DEFAULT 'U', name TEXT NOT NULL DEFAULT '', qth TEXT NOT NULL DEFAULT '',
        qra TEXT NOT NULL DEFAULT '', lat REAL, lon REAL, homenode TEXT NOT NULL DEFAULT '', email TEXT NOT NULL DEFAULT '',
        priv INTEGER NOT NULL DEFAULT 0, password TEXT NOT NULL DEFAULT '', lockout INTEGER NOT NULL DEFAULT 0,
        registered INTEGER NOT NULL DEFAULT 0, lang TEXT NOT NULL DEFAULT 'en', page INTEGER NOT NULL DEFAULT 20,
        flags TEXT NOT NULL DEFAULT '', filters TEXT NOT NULL DEFAULT '{}', buddies TEXT NOT NULL DEFAULT '',
        last_in INTEGER NOT NULL DEFAULT 0, last_out INTEGER NOT NULL DEFAULT 0, logins INTEGER NOT NULL DEFAULT 0,
        created INTEGER NOT NULL DEFAULT 0, notes TEXT NOT NULL DEFAULT ''
      );
      CREATE TABLE IF NOT EXISTS spots (
        id INTEGER PRIMARY KEY AUTOINCREMENT, freq REAL NOT NULL, call TEXT NOT NULL, time INTEGER NOT NULL,
        comment TEXT NOT NULL DEFAULT '', spotter TEXT NOT NULL, origin TEXT NOT NULL DEFAULT '', ip TEXT NOT NULL DEFAULT ''
      );
      CREATE INDEX IF NOT EXISTS spots_time ON spots(time);
      CREATE INDEX IF NOT EXISTS spots_call ON spots(call);
      CREATE TABLE IF NOT EXISTS wwv (
        id INTEGER PRIMARY KEY AUTOINCREMENT, time INTEGER NOT NULL, sfi INTEGER, a INTEGER, k INTEGER,
        forecast TEXT NOT NULL DEFAULT '', logger TEXT NOT NULL, origin TEXT NOT NULL DEFAULT ''
      );
      CREATE TABLE IF NOT EXISTS wcy (
        id INTEGER PRIMARY KEY AUTOINCREMENT, time INTEGER NOT NULL, sfi INTEGER, a INTEGER, k INTEGER, expk INTEGER, r INTEGER,
        sa TEXT NOT NULL DEFAULT '', gmf TEXT NOT NULL DEFAULT '', aurora TEXT NOT NULL DEFAULT '', logger TEXT NOT NULL, origin TEXT NOT NULL DEFAULT ''
      );
      CREATE TABLE IF NOT EXISTS ann (
        id INTEGER PRIMARY KEY AUTOINCREMENT, time INTEGER NOT NULL, from_call TEXT NOT NULL, "to" TEXT NOT NULL,
        text TEXT NOT NULL, origin TEXT NOT NULL DEFAULT '', sysop INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS mail (
        num INTEGER PRIMARY KEY AUTOINCREMENT, from_call TEXT NOT NULL, to_call TEXT NOT NULL, subject TEXT NOT NULL DEFAULT '',
        body TEXT NOT NULL DEFAULT '', private INTEGER NOT NULL DEFAULT 1, rr INTEGER NOT NULL DEFAULT 0,
        read INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL, origin TEXT NOT NULL DEFAULT '', deleted INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS connects (
        id INTEGER PRIMARY KEY AUTOINCREMENT, call TEXT NOT NULL, kind TEXT NOT NULL, addr TEXT NOT NULL DEFAULT '',
        t_in INTEGER NOT NULL, t_out INTEGER
      );
      CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT NOT NULL);
    `);
    // columns added after the first release
    const cols = (this.db.prepare('PRAGMA table_info(users)').all() as { name: string }[]).map(c => c.name);
    if (!cols.includes('must_change')) this.db.exec('ALTER TABLE users ADD COLUMN must_change INTEGER NOT NULL DEFAULT 0');
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS watch (
        id INTEGER PRIMARY KEY AUTOINCREMENT, owner TEXT NOT NULL, kind TEXT NOT NULL, value TEXT NOT NULL,
        bands TEXT NOT NULL DEFAULT '', modes TEXT NOT NULL DEFAULT '', email INTEGER NOT NULL DEFAULT 1, push INTEGER NOT NULL DEFAULT 1,
        active INTEGER NOT NULL DEFAULT 1, created INTEGER NOT NULL, hits INTEGER NOT NULL DEFAULT 0, last_hit INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS watch_owner ON watch(owner);
      CREATE INDEX IF NOT EXISTS connects_t_in ON connects(t_in);
    `);
    // band / mode / country on each spot, for the stats page
    const scols = (this.db.prepare('PRAGMA table_info(spots)').all() as { name: string }[]).map(c => c.name);
    if (!scols.includes('band')) this.db.exec(`ALTER TABLE spots ADD COLUMN band TEXT; ALTER TABLE spots ADD COLUMN mode TEXT; ALTER TABLE spots ADD COLUMN dxcc TEXT;`);
  }

  /** Band, mode and country for spots stored before those columns existed (run after cty.dat is loaded). */
  fillSpotDetails(): number {
    const rows = this.db.prepare('SELECT id, freq, call, comment FROM spots WHERE band IS NULL').all() as unknown as Spot[];
    if (!rows.length) return 0;
    const up = this.db.prepare('UPDATE spots SET band = ?, mode = ?, dxcc = ? WHERE id = ?');
    this.db.exec('BEGIN');
    try {
      for (const r of rows) { const d = Store.spotDetails(r.freq, r.call, r.comment); up.run(d.band, d.mode, d.dxcc, r.id); }
      this.db.exec('COMMIT');
    } catch (e) { this.db.exec('ROLLBACK'); throw e; }
    return rows.length;
  }

  /** Band, mode and country of a spot, kept with it so that the Stats page can count them. */
  static spotDetails(freq: number, call: string, comment: string) {
    return { band: bandOf(freq) ?? '', mode: spotMode(freq, comment), dxcc: cty.lookup(call)?.prefix ?? '' };
  }

  close() { this.shared?.close(); try { this.db.close(); } catch { /* already */ } }

  /** A remembered value. */
  kvGet(k: string): string | undefined { return (this.db.prepare('SELECT v FROM kv WHERE k = ?').get(k) as any)?.v; }
  /** Remember a value. */
  kvSet(k: string, v: string) { this.db.prepare('INSERT INTO kv(k, v) VALUES(?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').run(k, v); }

  // ------------------------------------------------------------ users

  /** A user, with the password of the shared accounts when those are used. */
  getUser(call: string): User | undefined {
    let r = this.db.prepare('SELECT * FROM users WHERE call = ?').get(call.toUpperCase()) as unknown as User | undefined;
    // a shared account made in another app's page: the first sign-in here creates the user
    if (!r && this.shared && call.toUpperCase() === baseOf(call) && this.shared.mayUse(call)) {
      this.db.prepare('INSERT OR IGNORE INTO users(call, sort, created) VALUES(?, ?, ?)').run(call.toUpperCase(), 'U', now());
      r = this.db.prepare('SELECT * FROM users WHERE call = ?').get(call.toUpperCase()) as unknown as User | undefined;
    }
    return this.overlay(r);
  }

  /** The user; made when we never saw this call before. */
  ensureUser(call: string, sort: UserSort = 'U'): User {
    const c = call.toUpperCase();
    this.db.prepare('INSERT OR IGNORE INTO users(call, sort, created) VALUES(?, ?, ?)').run(c, sort, now());
    return this.getUser(c)!;
  }

  /** Change some fields. A password goes to the shared accounts when those are used. */
  updateUser(call: string, f: Partial<User>) {
    if (this.shared && call.toUpperCase() === baseOf(call) && ('password' in f || 'must_change' in f)) {
      const u = this.db.prepare('SELECT sort FROM users WHERE call = ?').get(call.toUpperCase()) as { sort?: string } | undefined;
      if (!u || u.sort === 'U') {
        if ('password' in f) this.shared.setPassword(call, String(f.password ?? ''), !!f.must_change, 'cluster');
        else this.shared.setMustChange(call, !!f.must_change, 'cluster');
      }
    }
    const keys = Object.keys(f).filter(k => k !== 'call');
    if (!keys.length) return;
    this.db.prepare(`UPDATE users SET ${keys.map(k => `${k} = ?`).join(', ')} WHERE call = ?`)
      .run(...keys.map(k => (f as any)[k]), call.toUpperCase());
  }

  /** Remove the user here; a shared account stays. */
  deleteUser(call: string) { this.db.prepare('DELETE FROM users WHERE call = ?').run(call.toUpperCase()); }

  /** Users whose call or name has this in it. */
  listUsers(q = '', limit = 2000): User[] {
    const rows = !q ? this.db.prepare('SELECT * FROM users ORDER BY call LIMIT ?').all(limit) as unknown as User[]
      : this.db.prepare('SELECT * FROM users WHERE call LIKE ? OR name LIKE ? ORDER BY call LIMIT ?').all(`%${q.toUpperCase()}%`, `%${q}%`, limit) as unknown as User[];
    return rows.map(u => this.overlay(u)!);
  }

  /** Is this switch on for this user? One that was never set has its default. */
  static flag(u: User | undefined, name: string): boolean {
    if (!u) return FLAG_DEFAULTS[name] ?? false;
    for (const part of u.flags.split(',')) {
      if (part === name) return true;
      if (part === '-' + name) return false;
    }
    return FLAG_DEFAULTS[name] ?? false;
  }

  /** Turn a switch on or off. */
  setFlag(call: string, name: string, on: boolean) {
    const u = this.ensureUser(call);
    const parts = u.flags.split(',').filter(p => p && p !== name && p !== '-' + name);
    if (on !== (FLAG_DEFAULTS[name] ?? false)) parts.push(on ? name : '-' + name);
    this.updateUser(call, { flags: parts.join(',') });
  }

  /** What is kept in place of the password: scrypt with its own salt. */
  static hashPassword(pw: string): string {
    const salt = crypto.randomBytes(16);
    return `scrypt$${salt.toString('hex')}$${crypto.scryptSync(pw, salt, 32).toString('hex')}`;
  }

  /** Is this the password? Compared in constant time. */
  static checkPassword(stored: string, pw: string): boolean {
    const [kind, salt, hash] = stored.split('$');
    if (kind !== 'scrypt' || !salt || !hash) return false;
    const want = Buffer.from(hash, 'hex');
    const got = crypto.scryptSync(pw, Buffer.from(salt, 'hex'), want.length);
    return crypto.timingSafeEqual(got, want);
  }

  // ------------------------------------------------------------ spots

  /** Keep a spot; gives it back with its number. */
  addSpot(s: Omit<Spot, 'id'>): Spot {
    const d = Store.spotDetails(s.freq, s.call, s.comment);
    const r = this.db.prepare('INSERT INTO spots(freq, call, time, comment, spotter, origin, ip, band, mode, dxcc) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(s.freq, s.call, s.time, s.comment, s.spotter, s.origin, s.ip, d.band, d.mode, d.dxcc);
    return { id: Number(r.lastInsertRowid), ...s, ...d };
  }

  /** Spots newest first. `where` is built by the caller from trusted pieces with ? params. */
  spots(where = '', params: (string | number)[] = [], limit = 10, offset = 0): Spot[] {
    return this.db.prepare(`SELECT * FROM spots ${where ? 'WHERE ' + where : ''} ORDER BY time DESC, id DESC LIMIT ? OFFSET ?`)
      .all(...params, limit, offset) as unknown as Spot[];
  }

  /** Was this call spotted near this frequency since then? */
  isDupeSpot(call: string, freq: number, sinceMs: number, spotter?: string): boolean {
    const r = spotter
      ? this.db.prepare('SELECT 1 FROM spots WHERE call = ? AND abs(freq - ?) < 1.0 AND time > ? AND spotter = ? LIMIT 1').get(call, freq, sinceMs, spotter)
      : this.db.prepare('SELECT 1 FROM spots WHERE call = ? AND abs(freq - ?) < 1.0 AND time > ? LIMIT 1').get(call, freq, sinceMs);
    return !!r;
  }

  /** Remove the spots from before this time. */
  purgeSpots(beforeMs: number) { return Number(this.db.prepare('DELETE FROM spots WHERE time < ?').run(beforeMs).changes); }

  // ------------------------------------------------------------ wwv / wcy / announcements

  /** Keep a WWV report. */
  addWwv(w: Omit<Wwv, 'id'>) {
    this.db.prepare('INSERT INTO wwv(time, sfi, a, k, forecast, logger, origin) VALUES(?, ?, ?, ?, ?, ?, ?)')
      .run(w.time, w.sfi, w.a, w.k, w.forecast, w.logger, w.origin);
  }
  /** Do we have this one already? */
  isDupeWwv(time: number, logger: string) { return !!this.db.prepare('SELECT 1 FROM wwv WHERE time = ? AND logger = ?').get(time, logger); }
  /** The newest WWV reports. */
  wwv(limit = 5): Wwv[] { return this.db.prepare('SELECT * FROM wwv ORDER BY time DESC LIMIT ?').all(limit) as unknown as Wwv[]; }

  /** Keep a WCY report. */
  addWcy(w: Omit<Wcy, 'id'>) {
    this.db.prepare('INSERT INTO wcy(time, sfi, a, k, expk, r, sa, gmf, aurora, logger, origin) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(w.time, w.sfi, w.a, w.k, w.expk, w.r, w.sa, w.gmf, w.aurora, w.logger, w.origin);
  }
  /** Do we have this one already? */
  isDupeWcy(time: number) { return !!this.db.prepare('SELECT 1 FROM wcy WHERE time = ?').get(time); }
  /** The newest WCY reports. */
  wcy(limit = 5): Wcy[] { return this.db.prepare('SELECT * FROM wcy ORDER BY time DESC LIMIT ?').all(limit) as unknown as Wcy[]; }

  /** Keep an announcement. */
  addAnn(a: Omit<Ann, 'id'>) {
    this.db.prepare('INSERT INTO ann(time, from_call, "to", text, origin, sysop) VALUES(?, ?, ?, ?, ?, ?)')
      .run(a.time, a.from_call, a.to, a.text, a.origin, a.sysop);
  }
  /** Was the same announced before? */
  isDupeAnn(from: string, text: string, sinceMs: number) {
    return !!this.db.prepare('SELECT 1 FROM ann WHERE from_call = ? AND text = ? AND time > ?').get(from, text, sinceMs);
  }
  /** The newest announcements. */
  anns(limit = 10): Ann[] { return this.db.prepare('SELECT * FROM ann ORDER BY time DESC LIMIT ?').all(limit) as unknown as Ann[]; }

  // ------------------------------------------------------------ mail

  /** Keep a message. */
  addMail(m: Omit<Mail, 'num' | 'read' | 'deleted'>): Mail {
    const r = this.db.prepare('INSERT INTO mail(from_call, to_call, subject, body, private, rr, created, origin) VALUES(?, ?, ?, ?, ?, ?, ?, ?)')
      .run(m.from_call, m.to_call, m.subject, m.body, m.private, m.rr, m.created, m.origin);
    return this.getMail(Number(r.lastInsertRowid))!;
  }
  /** One message. */
  getMail(num: number): Mail | undefined { return this.db.prepare('SELECT * FROM mail WHERE num = ? AND deleted = 0').get(num) as unknown as Mail | undefined; }
  /** The messages this user may see. */
  listMail(call: string, isSysop: boolean, limit = 20): Mail[] {
    return (isSysop
      ? this.db.prepare('SELECT * FROM mail WHERE deleted = 0 ORDER BY num DESC LIMIT ?').all(limit)
      : this.db.prepare('SELECT * FROM mail WHERE deleted = 0 AND (private = 0 OR to_call = ? OR from_call = ?) ORDER BY num DESC LIMIT ?').all(call, call, limit)) as unknown as Mail[];
  }
  /** How many messages this user has not read. */
  unreadFor(call: string): number {
    return (this.db.prepare('SELECT COUNT(*) AS n FROM mail WHERE deleted = 0 AND read = 0 AND to_call = ?').get(call) as any).n;
  }
  /** The user has read it. */
  markRead(num: number) { this.db.prepare('UPDATE mail SET read = 1 WHERE num = ?').run(num); }
  /** Remove a message. */
  deleteMail(num: number) { this.db.prepare('UPDATE mail SET deleted = 1 WHERE num = ?').run(num); }

  // ------------------------------------------------------------ watch list and web prefs

  /** The watch list of one user, or the active ones of everybody. */
  watches(owner?: string): Watch[] {
    return (owner
      ? this.db.prepare('SELECT * FROM watch WHERE owner = ? ORDER BY id').all(owner.toUpperCase())
      : this.db.prepare('SELECT * FROM watch WHERE active = 1').all()) as unknown as Watch[];
  }
  /** One entry of a watch list. */
  getWatch(id: number): Watch | undefined { return this.db.prepare('SELECT * FROM watch WHERE id = ?').get(id) as unknown as Watch | undefined; }
  /** Put an entry on a watch list. */
  addWatch(w: Omit<Watch, 'id' | 'created' | 'hits' | 'last_hit'>): Watch {
    const r = this.db.prepare('INSERT INTO watch(owner, kind, value, bands, modes, email, push, active, created) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(w.owner.toUpperCase(), w.kind, w.value, w.bands, w.modes, w.email, w.push, w.active, Date.now());
    return this.getWatch(Number(r.lastInsertRowid))!;
  }
  /** Change some fields of an entry. */
  updateWatch(id: number, f: Partial<Watch>) {
    const keys = Object.keys(f).filter(k => ['value', 'bands', 'modes', 'email', 'push', 'active', 'hits', 'last_hit'].includes(k));
    if (keys.length) this.db.prepare(`UPDATE watch SET ${keys.map(k => `${k} = ?`).join(', ')} WHERE id = ?`).run(...keys.map(k => (f as any)[k]), id);
  }
  /** Take an entry off. */
  deleteWatch(id: number) { this.db.prepare('DELETE FROM watch WHERE id = ?').run(id); }

  /** A user's settings of the web page: filters and how to be alerted. */
  prefs(call: string): Prefs { try { return JSON.parse(this.kvGet(`prefs:${call.toUpperCase()}`) ?? '{}'); } catch { return {}; } }
  /** Keep them. */
  setPrefs(call: string, p: Prefs) { this.kvSet(`prefs:${call.toUpperCase()}`, JSON.stringify(p)); }

  // ------------------------------------------------------------ connection log

  /** Someone came in; gives the number for logDisconnect(). */
  logConnect(call: string, kind: string, addr: string): number {
    return Number(this.db.prepare('INSERT INTO connects(call, kind, addr, t_in) VALUES(?, ?, ?, ?)').run(call, kind, addr, now()).lastInsertRowid);
  }
  /** They left. */
  logDisconnect(id: number) { this.db.prepare('UPDATE connects SET t_out = ? WHERE id = ?').run(now(), id); }
  /** The newest logins. */
  lastConnects(limit = 100) { return this.db.prepare('SELECT * FROM connects ORDER BY id DESC LIMIT ?').all(limit); }
}
