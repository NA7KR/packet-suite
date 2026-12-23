/**
 * File Name hrdlog.ts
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
 * Part of : Main process – Logging and reporting
 * Purpose : Reads HRD Logbook's database (read only).
 *
 * HRD Logbook's database (its SQLite file, the default now, or MySQL / MariaDB), read directly so a QSO made a minute ago in HRD already colours the
 * decode list. Read only: DigiStation never writes to it. HRD keeps each QSO as a row of ADIF fields named COL_<field>
 * (COL_CALL, COL_BAND, COL_MODE, COL_LOTW_QSL_RCVD …) in TABLE_HRD_CONTACTS_V01 or a table like it.
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createPool, type Pool, type RowDataPacket } from 'mysql2/promise';
import { logQso, type LogQso } from './lotwlog';

/** Where the logbook is. */
export interface HrdLogConfig {
  kind: 'sqlite' | 'mysql';
  /** sqlite: the logbook file */
  file?: string;
  host?: string; port?: number; database?: string; user?: string; password?: string;
  table?: string;
}

const pickTable = (names: string[]) => names.find(n => /^TABLE_HRD_CONTACTS/i.test(n)) ?? names.find(n => /CONTACTS/i.test(n));

/** HRD's rows → the QSOs the decode list needs */
function toQsos(rows: Record<string, unknown>[], use: string[]): LogQso[] {
  const qsos = new Map<string, LogQso>();
  for (const r of rows) {
    const rec: Record<string, string> = {};
    for (const f of use) { const v = r[`COL_${f}`]; if (v !== null && v !== undefined && v !== '') rec[f] = String(v); }
    // HRD keeps the frequency in Hz
    if (rec.FREQ && Number(rec.FREQ) > 100_000) rec.FREQ = String(Number(rec.FREQ) / 1e6);
    const q = logQso(rec);
    if (q) qsos.set([q.call, q.band, q.mode, q.confirmed, q.state, q.grid, q.county].join('|'), q);
  }
  return [...qsos.values()];
}

/** Read an HRD SQLite logbook, read-only (HRD may have it open). */
export function readHrdSqlite(file: string, table?: string): { qsos: LogQso[]; table: string } {
  if (!fs.existsSync(file)) throw new Error(`no logbook file ${file}`);
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const t = table?.trim() || pickTable((db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map(r => r.name));
    if (!t) throw new Error(`no HRD contacts table in ${path.basename(file)}`);
    const have = new Set((db.prepare(`PRAGMA table_info("${t.replace(/"/g, '')}")`).all() as { name: string }[]).map(r => r.name.toUpperCase()));
    const use = FIELDS.filter(f => have.has(`COL_${f}`));
    if (!use.includes('CALL') || !use.includes('MODE')) throw new Error(`table ${t} has no COL_CALL / COL_MODE: not an HRD log`);
    const rows = db.prepare(`SELECT DISTINCT ${use.map(f => `COL_${f}`).join(', ')} FROM "${t.replace(/"/g, '')}"`).all() as Record<string, unknown>[];
    return { qsos: toQsos(rows, use), table: t };
  } finally { db.close(); }
}

/** HRD logbook files on this computer (%APPDATA%\\HRDLLC …), newest first */
export function findHrdSqlite(appData = process.env.APPDATA ?? ''): string[] {
  const found: { f: string; t: number }[] = [];
  /** Looks for logbook files, a few folders deep. */
  const walk = (dir: string, depth: number) => {
    let names: fs.Dirent[] = [];
    try { names = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const d of names) {
      const p = path.join(dir, d.name);
      if (d.isDirectory() && depth < 4) walk(p, depth + 1);
      else if (/\.(db|sqlite|sqlite3|sdb)$/i.test(d.name) && /log/i.test(p)) { try { found.push({ f: p, t: fs.statSync(p).mtimeMs }); } catch { /* gone */ } }
    }
  };
  if (appData) walk(path.join(appData, 'HRDLLC'), 0);
  return found.sort((a, b) => b.t - a.t).map(x => x.f);
}

/** the fields read, when the table has them */
const FIELDS = ['CALL', 'BAND', 'FREQ', 'MODE', 'SUBMODE', 'LOTW_QSL_RCVD', 'STATE', 'GRIDSQUARE', 'CNTY'];

const breathe = () => new Promise<void>(r => setImmediate(r));
/** rows per slice when reading the whole log */
const SLICE = 4000;
/** with changes, read the whole log again at most this often (edits, confirmations); new QSOs come at once */
const FULL_MS = 10 * 60_000;

/** What a poll read: everything (`full`) or only the new QSOs. */
export interface HrdPoll { full: boolean; qsos: LogQso[]; table: string }

/**
 * SQLite's own change counter (file header, bytes 24-27), one up with every write: a file's time is too coarse on some
 * systems to show a QSO saved just after a read, and its size only changes when a page is added.
 */
function changeCounter(file: string): number {
  let fd: number | undefined;
  try {
    fd = fs.openSync(file, 'r');
    const b = Buffer.alloc(4);
    return fs.readSync(fd, b, 0, 4, 24) === 4 ? b.readUInt32BE(0) : 0;
  } catch { return 0; } finally { if (fd !== undefined) fs.closeSync(fd); }
}

/** Reads the logbook again and again, cheaply. Never writes. */
export class HrdLog {
  private pool: Pool | null = null;
  private key = '';
  private table = '';
  /** what was seen last time: to read nothing when nothing changed, and only new QSOs when only some were added */
  private seen = { key: '', stamp: '', max: 0, count: 0, confirmed: 0, full: 0 };

  /**
   * What changed in the log since the last call: null when nothing did; the new QSOs when only some were added; the
   * whole log (full) the first time, after edits, or every ten minutes while it changes. Never blocks for long.
   */
  async poll(c: HrdLogConfig): Promise<HrdPoll | null> {
    const key = JSON.stringify(c);
    if (key !== this.seen.key) this.seen = { key, stamp: '', max: 0, count: 0, confirmed: 0, full: 0 };
    return c.kind === 'sqlite' ? this.pollSqlite(c) : this.pollMysql(c);
  }

  /** Reads the file if it or its write-ahead log changed. */
  private async pollSqlite(c: HrdLogConfig): Promise<HrdPoll | null> {
    const file = c.file ?? '';
    const st = (p: string) => { try { const x = fs.statSync(p); return `${x.mtimeMs}:${x.size}`; } catch { return ''; } };
    const stamp = `${st(file)}|${changeCounter(file)}|${st(file + '-wal')}`;
    if (!st(file)) throw new Error(`no logbook file ${file}`);
    if (stamp === this.seen.stamp) return null;
    const db = new DatabaseSync(file, { readOnly: true });
    try {
      const t = c.table?.trim() || pickTable((db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map(r => r.name));
      if (!t) throw new Error(`no HRD contacts table in ${path.basename(file)}`);
      const q = `"${t.replace(/"/g, '')}"`;
      const have = new Set((db.prepare(`PRAGMA table_info(${q})`).all() as { name: string }[]).map(r => r.name.toUpperCase()));
      const use = FIELDS.filter(f => have.has(`COL_${f}`));
      if (!use.includes('CALL') || !use.includes('MODE')) throw new Error(`table ${t} has no COL_CALL / COL_MODE: not an HRD log`);
      const max = Number((db.prepare(`SELECT MAX(rowid) AS m FROM ${q}`).get() as { m: number | null }).m ?? 0);
      const page = db.prepare(`SELECT rowid AS _rid, ${use.map(f => `COL_${f}`).join(', ')} FROM ${q} WHERE rowid > ? ORDER BY rowid LIMIT ${SLICE}`);
      const fresh = !this.seen.stamp || max <= this.seen.max || Date.now() - this.seen.full > FULL_MS;
      const qsos: LogQso[] = [];
      for (let from = fresh ? 0 : this.seen.max; ;) {
        const rows = page.all(from) as Record<string, unknown>[];
        if (!rows.length) break;
        qsos.push(...toQsos(rows, use));
        from = Number(rows[rows.length - 1]._rid);
        if (rows.length < SLICE) break;
        await breathe();
      }
      this.seen = { ...this.seen, stamp, max, full: fresh ? Date.now() : this.seen.full };
      return { full: fresh, qsos, table: t };
    } finally { db.close(); }
  }

  /** Reads from MySQL or MariaDB. */
  private async pollMysql(c: HrdLogConfig): Promise<HrdPoll | null> {
    if (!c.host || !c.database || !c.user) throw new Error('put the MySQL server, database and user in Settings → Logging');
    const pool = this.open({ ...c, host: c.host, database: c.database, user: c.user });
    const table = await this.findTable(pool, c);
    const [cols] = await pool.query<RowDataPacket[]>('SHOW COLUMNS FROM ??', [table]);
    const have = new Set(cols.map(r => String(r.Field).toUpperCase()));
    const use = FIELDS.filter(f => have.has(`COL_${f}`));
    if (!use.includes('CALL') || !use.includes('MODE')) throw new Error(`table ${table} has no COL_CALL / COL_MODE: not an HRD log`);
    const pk = have.has('COL_PRIMARY_KEY') ? 'COL_PRIMARY_KEY' : null;
    const lotw = have.has('COL_LOTW_QSL_RCVD') ? "SUM(CASE WHEN COL_LOTW_QSL_RCVD IN ('Y', 'V') THEN 1 ELSE 0 END)" : '0';
    // one small question: how many QSOs, the newest, how many confirmed
    const [p] = await pool.query<RowDataPacket[]>(`SELECT COUNT(*) AS n, ${pk ? 'MAX(??)' : '0'} AS m, ${lotw} AS c FROM ??`, pk ? [pk, table] : [table]);
    const n = Number(p[0].n), m = Number(p[0].m ?? 0), conf = Number(p[0].c ?? 0);
    const stamp = `${n}|${m}|${conf}`;
    if (stamp === this.seen.stamp) return null;
    const onlyAdded = !!pk && !!this.seen.stamp && n > this.seen.count && m > this.seen.max && conf >= this.seen.confirmed
      && Date.now() - this.seen.full <= FULL_MS;
    const cols2 = use.map(() => '??').join(', ');
    const [rows] = onlyAdded
      ? await pool.query<RowDataPacket[]>(`SELECT ${cols2} FROM ?? WHERE ?? > ?`, [...use.map(f => `COL_${f}`), table, pk, this.seen.max])
      : await pool.query<RowDataPacket[]>(`SELECT DISTINCT ${cols2} FROM ??`, [...use.map(f => `COL_${f}`), table]);
    const qsos: LogQso[] = [];
    for (let i = 0; i < rows.length; i += SLICE) { qsos.push(...toQsos(rows.slice(i, i + SLICE), use)); if (i + SLICE < rows.length) await breathe(); }
    this.seen = { ...this.seen, stamp, max: m, count: n, confirmed: conf, full: onlyAdded ? this.seen.full : Date.now() };
    return { full: !onlyAdded, qsos, table };
  }

  /** The contacts table: the one set, or the likeliest one. */
  private async findTable(pool: Pool, c: HrdLogConfig): Promise<string> {
    let table = c.table?.trim() || this.table;
    if (!table) {
      const [t] = await pool.query<RowDataPacket[]>("SHOW TABLES LIKE '%CONTACTS%'");
      table = pickTable(t.map(r => String(Object.values(r)[0]))) ?? '';
      if (!table) throw new Error(`no HRD contacts table in database ${c.database}`);
      this.table = table;
    }
    return table;
  }

  /** One small connection pool, made again when the login changed. */
  private open(c: HrdLogConfig & { host: string; database: string; user: string }): Pool {
    const key = JSON.stringify([c.host, c.port, c.database, c.user, c.password]);
    if (this.pool && key === this.key) return this.pool;
    void this.pool?.end().catch(() => undefined);
    this.key = key;
    this.table = '';
    this.pool = createPool({
      host: c.host, port: c.port || 3306, database: c.database, user: c.user, password: c.password,
      connectionLimit: 1, connectTimeout: 8000, enableKeepAlive: true,
    });
    return this.pool;
  }

  /** Closes the connections. */
  close() { void this.pool?.end().catch(() => undefined); this.pool = null; this.key = ''; }
}
