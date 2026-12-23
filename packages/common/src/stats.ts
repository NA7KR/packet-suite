/**
 * File Name stats.ts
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
 * Purpose : Notes what happens, copies it to MySQL, and counts it for the Stats pages.
 *
 * The Stats page of URONode-NG, FBB-NG and Chat-NG, modelled on DXCluster-NG's.
 *
 *  - StatLog: what happened, one row per event (a login, a message, a NET/ROM circuit, frames
 *    counted on a port …) in a stat_events table in SQLite. Sessions get their length when they end.
 *    Counters that tick often (frames, heard stations) are added up in memory and written every
 *    15 minutes. SQLite keeps KEEP_DAYS days.
 *  - StatsArchive: the optional MySQL / MariaDB copy (Settings → MySQL archive). Rows go across by
 *    their SQLite id, ended sessions are sent again to fill in their length, and nothing is purged
 *    there, so the Stats page can show years. Several nodes can share one database: every row
 *    carries the app's callsign.
 *  - StatsEngine: the same queries on either source, in UTC buckets for a day (hours), a week or
 *    a month (days), a year (months) or all years, cached for a while. The per-user list is only
 *    for the sysop.
 *
 * Each app decides its own event types and what its page shows (its own stats.ts).
 */
import { DatabaseSync } from 'node:sqlite';
import mysql from 'mysql2/promise';

/** The time a Stats page shows. */
export type Range = 'day' | 'week' | 'month' | 'year' | 'years';
export const RANGES: Range[] = ['day', 'week', 'month', 'year', 'years'];
/** how long SQLite keeps events; the MySQL archive keeps everything */
export const KEEP_DAYS = 400;

const FMT: Record<Range, string> = { day: '%Y-%m-%d %H', week: '%Y-%m-%d', month: '%Y-%m-%d', year: '%Y-%m', years: '%Y' };
const TTL: Record<Range, number> = { day: 60_000, week: 300_000, month: 600_000, year: 3600_000, years: 3600_000 };
const TALLY_MS = 15 * 60_000;

const pad = (n: number) => String(n).padStart(2, '0');
/** The name of the bucket a time is in. It must be the same as what the database makes with FMT. */
const label = (d: Date, r: Range) => {
  const y = d.getUTCFullYear(), m = pad(d.getUTCMonth() + 1), day = pad(d.getUTCDate()), hr = pad(d.getUTCHours());
  return r === 'day' ? `${y}-${m}-${day} ${hr}` : r === 'week' || r === 'month' ? `${y}-${m}-${day}` : r === 'year' ? `${y}-${m}` : String(y);
};

/** Start of the range and every bucket label in it, oldest first. */
export function bucketsFor(r: Range, now: number, firstYear?: number): { from: number; keys: string[] } {
  const d = new Date(now);
  let from: Date;
  const keys: string[] = [];
  if (r === 'day') {
    from = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), d.getUTCHours() - 23));
    for (let i = 0; i < 24; i++) keys.push(label(new Date(from.getTime() + i * 3600_000), r));
  } else if (r === 'week' || r === 'month') {
    const n = r === 'week' ? 7 : 30;
    from = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - (n - 1)));
    for (let i = 0; i < n; i++) keys.push(label(new Date(from.getTime() + i * 86400_000), r));
  } else if (r === 'year') {
    from = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 11, 1));
    for (let i = 0; i < 12; i++) keys.push(label(new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth() + i, 1)), r));
  } else {
    const y0 = Math.min(firstYear ?? d.getUTCFullYear(), d.getUTCFullYear());
    from = new Date(Date.UTC(y0, 0, 1));
    for (let y = y0; y <= d.getUTCFullYear(); y++) keys.push(String(y));
  }
  return { from: from.getTime(), keys };
}

/** "2026-11-21 19:05:00" in UTC, what a DATETIME column gets */
export const sqlTime = (ms: number) => new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
const cut = (v: unknown, n: number) => String(v ?? '').slice(0, n);

// ------------------------------------------------------------------ the event log (SQLite)

/** One event as it is stored. What a, b, c and d mean is up to the app. */
export interface StatRow { id: number; t: number; type: string; call: string; a: string; b: string; c: string; d: string; n: number; m: number; secs: number | null; changed: number }

/** The events in SQLite. */
export class StatLog {
  readonly db: DatabaseSync;
  private own: boolean;
  private tallies = new Map<string, { type: string; call: string; a: string; b: string; n: number; m: number }>();
  private timer: NodeJS.Timeout;
  /** called before tallies are written (e.g. to read port counters) */
  beforeFlush: (() => void) | null = null;
  /** the archive's last copied id: purge never removes rows it has not copied yet */
  keepFrom: (() => number | null) | null = null;

  /** A database of its own (a file name) or a table in the app's own database. */
  constructor(db: string | DatabaseSync) {
    this.own = typeof db === 'string';
    this.db = typeof db === 'string' ? new DatabaseSync(db) : db;
    if (this.own) this.db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;');
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS stat_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT, t INTEGER NOT NULL, type TEXT NOT NULL,
        call TEXT NOT NULL DEFAULT '', a TEXT NOT NULL DEFAULT '', b TEXT NOT NULL DEFAULT '',
        n INTEGER NOT NULL DEFAULT 1, m INTEGER NOT NULL DEFAULT 0, secs INTEGER, changed INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS stat_events_type_t ON stat_events(type, t);
      CREATE INDEX IF NOT EXISTS stat_events_changed ON stat_events(changed);
      CREATE TABLE IF NOT EXISTS stat_kv (k TEXT PRIMARY KEY, v TEXT NOT NULL);
    `);
    // c (free text, e.g. a message subject) came in suite 0.1.17, d (e.g. who a message is to) in 0.1.18
    const cols = this.db.prepare('PRAGMA table_info(stat_events)').all() as { name: string }[];
    for (const c of ['c', 'd']) if (!cols.some(x => x.name === c)) this.db.exec(`ALTER TABLE stat_events ADD COLUMN ${c} TEXT NOT NULL DEFAULT ''`);
    this.timer = setInterval(() => { this.flush(); this.purge(); }, TALLY_MS);
    this.timer.unref();
  }

  /** One event. Returns its id (for end()). c is free text (up to 80 characters reach MySQL), d a short one (40). */
  add(type: string, call = '', a = '', b = '', n = 1, m = 0, t = Date.now(), c = '', d = ''): number {
    return Number(this.db.prepare('INSERT INTO stat_events (t, type, call, a, b, c, d, n, m, changed) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(t, type, call, a, b, c, d, n, m, Date.now()).lastInsertRowid);
  }

  /** A session ended: its length, and (optionally) counts found out on the way. */
  end(id: number, set: { n?: number; m?: number; a?: string; b?: string } = {}, t = Date.now()) {
    if (!id) return;
    const r = this.db.prepare('SELECT t FROM stat_events WHERE id = ?').get(id) as { t: number } | undefined;
    if (!r) return;
    const secs = Math.max(0, Math.round((t - r.t) / 1000));
    this.db.prepare(`UPDATE stat_events SET secs = ?, changed = ?, n = COALESCE(?, n), m = COALESCE(?, m), a = COALESCE(?, a), b = COALESCE(?, b) WHERE id = ?`)
      .run(secs, Date.now(), set.n ?? null, set.m ?? null, set.a ?? null, set.b ?? null, id);
  }

  /** Count something that happens often; written as one row per key every 15 minutes. */
  tally(type: string, call: string, a = '', b = '', n = 1, m = 0) {
    const k = `${type}\x00${call}\x00${a}\x00${b}`;
    const x = this.tallies.get(k);
    if (x) { x.n += n; x.m += m; } else this.tallies.set(k, { type, call, a, b, n, m });
  }

  /** Write the counters that were added up in memory. */
  flush() {
    try { this.beforeFlush?.(); } catch { /* counters only */ }
    if (!this.tallies.size) return;
    const rows = [...this.tallies.values()];
    this.tallies.clear();
    const t = Date.now();
    this.db.exec('BEGIN');
    try {
      for (const r of rows) if (r.n || r.m) this.add(r.type, r.call, r.a, r.b, r.n, r.m, t);
      this.db.exec('COMMIT');
    } catch (e) { this.db.exec('ROLLBACK'); throw e; }
  }

  /** Remove old events, but none that MySQL does not have yet. */
  purge(keepDays = KEEP_DAYS) {
    const upTo = this.keepFrom?.() ?? null;
    const before = Date.now() - keepDays * 86400_000;
    if (upTo === null) this.db.prepare('DELETE FROM stat_events WHERE t < ?').run(before);
    else this.db.prepare('DELETE FROM stat_events WHERE t < ? AND id <= ?').run(before, upTo);
  }

  /** A remembered value. */
  kvGet(k: string): string | undefined { return (this.db.prepare('SELECT v FROM stat_kv WHERE k = ?').get(k) as { v: string } | undefined)?.v; }
  /** Remember a value. */
  kvSet(k: string, v: string) { this.db.prepare('INSERT OR REPLACE INTO stat_kv (k, v) VALUES (?, ?)').run(k, v); }

  /** Write what is still in memory and stop. */
  close() {
    clearInterval(this.timer);
    try { this.flush(); } catch { /* closing */ }
    if (this.own) this.db.close();
  }
}

// ------------------------------------------------------------------ the MySQL archive

/** How to reach the MySQL server. */
export interface MysqlCfg { enabled: boolean; host: string; port: number; user: string; password: string; database: string }
export const defaultMysql = (database: string): MysqlCfg => ({ enabled: false, host: '', port: 3306, user: '', password: '', database });

/** How the archive is doing, for the web console. */
export interface ArchiveStatus {
  enabled: boolean;
  connected: boolean;
  error: string;
  lastOk: number;
  /** SQLite rows not yet in MySQL */
  behind: number;
  /** rows this app has in MySQL, and since when */
  rows?: number;
  since?: number;
}

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS events (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    node VARCHAR(16) NOT NULL COMMENT 'the app''s callsign',
    src_id BIGINT UNSIGNED NOT NULL,
    ts DATETIME NOT NULL COMMENT 'UTC',
    type VARCHAR(12) NOT NULL,
    \`call\` VARCHAR(20) NOT NULL DEFAULT '',
    a VARCHAR(40) NOT NULL DEFAULT '',
    b VARCHAR(40) NOT NULL DEFAULT '',
    c VARCHAR(80) NOT NULL DEFAULT '' COMMENT 'free text, e.g. a message subject',
    d VARCHAR(40) NOT NULL DEFAULT '' COMMENT 'e.g. who a message is to',
    n INT NOT NULL DEFAULT 1,
    m INT NOT NULL DEFAULT 0,
    secs INT UNSIGNED NULL,
    UNIQUE KEY node_src (node, src_id, ts),
    KEY node_type_ts (node, type, ts)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
];
/** Make the table, and add what later versions added to an older one. */
async function ensureSchema(pool: { query(sql: string, p?: unknown[]): Promise<any> }) {
  for (const s of SCHEMA) await pool.query(s);
  const [cols] = await pool.query("SELECT column_name AS c FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'events'");
  const have = new Set((cols as { c: string }[]).map(x => String(x.c).toLowerCase()));
  if (!have.has('c')) await pool.query("ALTER TABLE events ADD COLUMN c VARCHAR(80) NOT NULL DEFAULT '' COMMENT 'free text, e.g. a message subject' AFTER b");
  if (!have.has('d')) await pool.query("ALTER TABLE events ADD COLUMN d VARCHAR(40) NOT NULL DEFAULT '' COMMENT 'e.g. who a message is to' AFTER c");
}
const BATCH = 1000;
const TICK_MS = 15_000;

/** The connections to the server. */
function makePool(c: MysqlCfg) {
  const pool = mysql.createPool({
    host: c.host, port: c.port || 3306, user: c.user, password: c.password, database: c.database,
    connectionLimit: 3, connectTimeout: 8000, dateStrings: true, timezone: 'Z', charset: 'utf8mb4',
  });
  // DATETIMEs are UTC; MariaDB without time zone tables still takes an offset
  pool.on('connection', conn => { conn.query("SET time_zone = '+00:00'"); });
  return pool;
}

/** The part of the app's log that is used here. */
export interface Logger { info(cat: string, text: string): void; warn(cat: string, text: string): void }

/** The copy to MySQL. Rows go across by their number, so nothing is lost while the server is away. */
export class StatsArchive {
  private pool: mysql.Pool | null = null;
  private poolKey = '';
  private timer: NodeJS.Timeout | null = null;
  private busy = false;
  private st: ArchiveStatus = { enabled: false, connected: false, error: '', lastOk: 0, behind: 0 };
  private schemaOk = false;
  private countCache: { at: number; rows: number; since: number } | null = null;

  constructor(private log: StatLog, private cfgOf: () => MysqlCfg, private nodeOf: () => string, private bus: Logger) {
    log.keepFrom = () => (this.cfg.enabled ? Number(log.kvGet('mysql.id') ?? 0) : null);
  }

  /** The settings as they are now. */
  private get cfg(): MysqlCfg { return this.cfgOf(); }
  /** The name our rows have in a database that others use too. */
  get node() { return cut(this.nodeOf().toUpperCase(), 16); }

  /** Begin copying. */
  start() {
    this.timer = setInterval(() => { void this.tick(); }, TICK_MS);
    this.timer.unref();
    setTimeout(() => { void this.tick(); }, 2000).unref();
  }

  /** Stop copying and hang up. */
  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    void this.closePool();
  }

  /** Hang up. The next round connects again when the archive is still switched on. */
  private async closePool() {
    const p = this.pool;
    this.pool = null; this.poolKey = ''; this.schemaOk = false;
    this.st.connected = false;
    if (p) await p.end().catch(() => {});
  }

  /** Usable for the Stats page: switched on, and it answered recently. */
  get ready() { return !!this.pool && this.cfg.enabled && this.st.connected; }

  /** One question to the server; fails when we are not connected. */
  async query<T = any>(sql: string, params: unknown[] = []): Promise<T[]> {
    if (!this.pool) throw new Error('MySQL archive is not connected');
    const [rows] = await this.pool.query(sql, params);
    return rows as T[];
  }

  /** The state for the web console. The row count is only asked for once a minute. */
  async status(): Promise<ArchiveStatus> {
    const s: ArchiveStatus = { ...this.st, enabled: this.cfg.enabled, behind: this.behind() };
    if (this.ready) {
      try {
        if (!this.countCache || Date.now() - this.countCache.at > 60_000) {
          const [r] = await this.query<{ n: number; a: string | null }>('SELECT COUNT(*) n, MIN(ts) a FROM events WHERE node = ?', [this.node]);
          this.countCache = { at: Date.now(), rows: Number(r.n), since: r.a ? Date.parse(r.a.replace(' ', 'T') + 'Z') : 0 };
        }
        s.rows = this.countCache.rows; s.since = this.countCache.since;
      } catch { /* status only */ }
    }
    return s;
  }

  /** How many rows still have to go across. */
  private behind() {
    const last = Number(this.log.kvGet('mysql.id') ?? 0);
    return Number((this.log.db.prepare('SELECT COUNT(*) n FROM stat_events WHERE id > ?').get(last) as { n: number }).n);
  }

  /** "Test connection" in Settings, with the values on the form (not yet saved). */
  static async test(c: MysqlCfg): Promise<string> {
    if (!c.host || !c.user || !c.database) return 'Fill in host, user and database first.';
    const pool = makePool(c);
    try {
      const [v] = await pool.query('SELECT VERSION() v') as any;
      await ensureSchema(pool);
      const [[n]] = await pool.query('SELECT COUNT(*) n FROM events') as any;
      return `Connected to ${v[0].v} on ${c.host}; tables ready (${n.n} rows in the database).`;
    } catch (e) {
      return `Failed: ${(e as Error).message}`;
    } finally {
      await pool.end().catch(() => {});
    }
  }

  /** One round now (tests; the timer does it every 15 s). */
  async tick() {
    if (this.busy) return;
    this.busy = true;
    try {
      const c = this.cfg;
      if (!c.enabled || !c.host) { if (this.pool) { await this.closePool(); this.bus.info('mysql', 'archive switched off'); } return; }
      const key = JSON.stringify([c.host, c.port, c.user, c.password, c.database]);
      if (key !== this.poolKey) { await this.closePool(); this.pool = makePool(c); this.poolKey = key; }
      if (!this.schemaOk) { await ensureSchema(this.pool!); this.schemaOk = true; }
      if (!this.st.connected) this.bus.info('mysql', `archive connected to ${c.user}@${c.host}/${c.database}`);
      await this.send();
      this.st.connected = true; this.st.error = ''; this.st.lastOk = Date.now();
    } catch (e) {
      const msg = (e as Error).message;
      if (msg !== this.st.error) this.bus.warn('mysql', `archive: ${msg}`);
      this.st.error = msg; this.st.connected = false; this.schemaOk = false;
    } finally {
      this.busy = false;
    }
  }

  /** New rows by id, then rows that changed since the last round (sessions that ended). */
  private async send() {
    const lg = this.log;
    const sql = 'INSERT INTO events (node, src_id, ts, type, `call`, a, b, c, d, n, m, secs) VALUES ? ' +
      'ON DUPLICATE KEY UPDATE n = VALUES(n), m = VALUES(m), a = VALUES(a), b = VALUES(b), c = VALUES(c), d = VALUES(d), secs = VALUES(secs)';
    const values = (rows: StatRow[]) => rows.map(r => [this.node, r.id, sqlTime(r.t), cut(r.type, 12), cut(r.call, 20), cut(r.a, 40), cut(r.b, 40), cut(r.c ?? '', 80), cut(r.d ?? '', 40), r.n, r.m, r.secs]);
    const since = Number(lg.kvGet('mysql.sync') ?? 0);
    const now = Date.now();
    for (let round = 0; round < 50; round++) {
      const last = Number(lg.kvGet('mysql.id') ?? 0);
      const rows = lg.db.prepare('SELECT * FROM stat_events WHERE id > ? ORDER BY id LIMIT ?').all(last, BATCH) as unknown as StatRow[];
      if (!rows.length) break;
      await this.pool!.query(sql, [values(rows)]);
      lg.kvSet('mysql.id', String(rows[rows.length - 1].id));
      if (rows.length < BATCH) break;
    }
    const last = Number(lg.kvGet('mysql.id') ?? 0);
    const changedQ = lg.db.prepare('SELECT * FROM stat_events WHERE changed >= ? AND id > ? AND id <= ? ORDER BY id LIMIT ?');
    for (let after = 0; ;) {
      const changed = changedQ.all(since - 60_000, after, last, BATCH) as unknown as StatRow[];
      if (!changed.length) break;
      await this.pool!.query(sql, [values(changed)]);
      after = changed[changed.length - 1].id;
      if (changed.length < BATCH) break;
    }
    lg.kvSet('mysql.sync', String(now));
  }
}

// ------------------------------------------------------------------ queries

/** A column that can be searched and counted. */
export type Col = 'call' | 'a' | 'b' | 'c' | 'd';
/** rows of one event type, optionally only some values of a, b or call (a list = any of them; '!x' = not x) */
export interface Filter { call?: string | string[]; a?: string | string[]; b?: string | string[]; c?: string | string[]; d?: string | string[] }

/** What is different between MySQL and SQLite, so that each query is written once. */
interface Dialect {
  name: 'mysql' | 'sqlite';
  run(sql: string, params: unknown[]): Promise<any[]>;
  table: string;
  t: string;
  tv(ms: number): unknown;
  bucket(fmt: string): string;
  mine: string;
  mineParams: unknown[];
}

/** Counts: events, the sums of n and m, different calls, and seconds. */
export interface Agg { rows: number; n: number; m: number; calls: number; secs: number }
/** Counts for one value of a column. */
export interface Top extends Agg { k: string }

/** What an app's compute() gets: the range, its buckets, and queries on the chosen source. */
export class Query {
  constructor(private d: Dialect, readonly range: Range, readonly from: number, readonly keys: string[]) {}

  /** The WHERE part. Values go in as parameters; column names only come from our own list. */
  private where(type: string, f: Filter = {}): [string, unknown[]] {
    let w = `${this.d.mine} AND type = ? AND ${this.d.t} >= ?`;
    const p: unknown[] = [...this.d.mineParams, type, this.d.tv(this.from)];
    for (const col of ['call', 'a', 'b', 'c', 'd'] as Col[]) {
      const v = f[col];
      if (v === undefined) continue;
      const list = Array.isArray(v) ? v : [v];
      const not = list.filter(x => x.startsWith('!')).map(x => x.slice(1)), is = list.filter(x => !x.startsWith('!'));
      const c = col === 'call' ? '`call`' : col;
      if (is.length) { w += ` AND ${c} IN (${is.map(() => '?').join(',')})`; p.push(...is); }
      for (const x of not) { w += ` AND ${c} <> ?`; p.push(x); }
    }
    return [w, p];
  }

  /** A database row as numbers. */
  private static agg(r: any): Agg {
    const num = (v: unknown) => Number(v ?? 0);
    return { rows: num(r?.cnt), n: num(r?.n), m: num(r?.m), calls: num(r?.calls), secs: num(r?.secs) };
  }

  private static SEL = 'COUNT(*) cnt, SUM(n) n, SUM(m) m, COUNT(DISTINCT `call`) calls, SUM(COALESCE(secs, 0)) secs';

  /** one Agg per bucket, in the order of keys */
  async series(type: string, f?: Filter): Promise<Agg[]> {
    const [w, p] = this.where(type, f);
    const rows = await this.d.run(`SELECT ${this.d.bucket(FMT[this.range])} bk, ${Query.SEL} FROM ${this.d.table} WHERE ${w} GROUP BY bk`, p);
    const m = new Map(rows.map(r => [String(r.bk), r]));
    return this.keys.map(k => Query.agg(m.get(k)));
  }

  /** The counts over the whole range. */
  async totals(type: string, f?: Filter): Promise<Agg> {
    const [w, p] = this.where(type, f);
    return Query.agg((await this.d.run(`SELECT ${Query.SEL} FROM ${this.d.table} WHERE ${w}`, p))[0]);
  }

  /** how many different values a column has */
  async distinct(type: string, col: Col, f?: Filter): Promise<number> {
    const [w, p] = this.where(type, f);
    const c = col === 'call' ? '`call`' : col;
    return Number((await this.d.run(`SELECT COUNT(DISTINCT ${c}) k FROM ${this.d.table} WHERE ${w} AND ${c} <> ''`, p))[0]?.k ?? 0);
  }

  /** the biggest values of a column, by number of rows or by the sum of n */
  async top(type: string, col: Col, limit = 20, f?: Filter, by: 'rows' | 'n' = 'rows'): Promise<Top[]> {
    const [w, p] = this.where(type, f);
    const c = col === 'call' ? '`call`' : col;
    const rows = await this.d.run(`SELECT ${c} k, ${Query.SEL} FROM ${this.d.table} WHERE ${w} AND ${c} <> '' GROUP BY ${c} ORDER BY ${by === 'rows' ? 'cnt' : 'n'} DESC LIMIT ${Math.max(1, Math.floor(limit))}`, p);
    return rows.map(r => ({ k: String(r.k), ...Query.agg(r) }));
  }
}

/** What every Stats page gets, whatever the app adds. */
export interface StatsBase {
  range: Range;
  source: 'mysql' | 'sqlite';
  /** oldest event the source has (ms), and how many days SQLite keeps */
  since: number;
  keepDays: number;
  from: number;
  generated: number;
  /** bucket labels, oldest first */
  keys: string[];
  /** sysop only */
  users?: { k: string; n: number; secs: number }[];
}

/** The counts of one app, remembered for a while because they take time. */
export class StatsEngine<R extends object> {
  private cache = new Map<string, { at: number; v: Promise<StatsBase & R> }>();

  constructor(private log: StatLog, private archive: StatsArchive, private compute: (q: Query) => Promise<R & { users?: StatsBase['users'] }>) {}

  /** Which database to ask now: MySQL when it answers. */
  private dialect(): Dialect {
    if (this.archive.ready) {
      return {
        name: 'mysql', run: (sql, p) => this.archive.query(sql, p), table: 'events', t: 'ts', tv: ms => sqlTime(ms),
        bucket: fmt => `DATE_FORMAT(ts, '${fmt}')`, mine: 'node = ?', mineParams: [this.archive.node],
      };
    }
    const db = this.log.db;
    return {
      name: 'sqlite', run: async (sql, p) => db.prepare(sql).all(...(p as any[])) as any[], table: 'stat_events', t: 't', tv: ms => ms,
      bucket: fmt => `strftime('${fmt}', t / 1000, 'unixepoch')`, mine: '1 = 1', mineParams: [],
    };
  }

  /** forget cached results (tests, or after recording something the sysop wants to see now) */
  clear() { this.cache.clear(); }

  /** The counts for a range. Only a sysop gets the list of users. */
  get(range: Range, sysop: boolean): Promise<StatsBase & R> {
    const d = this.dialect();
    const key = `${range}|${d.name}`;
    const c = this.cache.get(key);
    const strip = (r: StatsBase & R) => { if (sysop) return r; const { users, ...rest } = r; void users; return rest as StatsBase & R; };
    if (c && Date.now() - c.at < TTL[range]) return c.v.then(strip);
    const v = this.run(range, d);
    this.cache.set(key, { at: Date.now(), v });
    v.catch(() => this.cache.delete(key));
    return v.then(strip);
  }

  /** Ask the app's own questions for this range. */
  private async run(range: Range, d: Dialect): Promise<StatsBase & R> {
    const now = Date.now();
    try { this.log.flush(); } catch { /* best effort */ }
    const first = await d.run(`SELECT MIN(${d.t}) a FROM ${d.table} WHERE ${d.mine}`, d.mineParams);
    const a = first[0]?.a;
    const since = a == null ? now : d.name === 'mysql' ? Date.parse(String(a).replace(' ', 'T') + 'Z') : Number(a);
    const { from, keys } = bucketsFor(range, now, new Date(since).getUTCFullYear());
    const r = await this.compute(new Query(d, range, from, keys));
    return { range, source: d.name, since, keepDays: KEEP_DAYS, from, generated: now, keys, ...r };
  }
}

/** Settings: never send the MySQL password to the browser; saving the mask keeps the old one. */
export const MYSQL_MASK = '••••••••';
/** The settings for the browser, with the MySQL password covered. */
export function maskMysql<T extends { mysql?: MysqlCfg }>(cfg: T): T {
  if (!cfg.mysql) return cfg;
  return { ...cfg, mysql: { ...cfg.mysql, password: cfg.mysql.password ? MYSQL_MASK : '' } };
}
/** The settings from the browser: the cover means "keep the old password". */
export function unmaskMysql(next: { mysql?: Partial<MysqlCfg> }, old: MysqlCfg) {
  if (next.mysql && (next.mysql.password === MYSQL_MASK || next.mysql.password === undefined)) next.mysql.password = old.password;
}
