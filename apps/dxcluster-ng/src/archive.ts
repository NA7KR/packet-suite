/**
 * File Name archive.ts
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
 * Purpose : Copies spots and logins to MySQL, where they are kept for years.
 *
 * MySQL / MariaDB archive (sysop switch: Settings → MySQL archive). Every spot and every login is
 * copied from the node's own SQLite database into MySQL, where nothing is purged, so the Stats page
 * can show years. The copy follows the SQLite ids it has sent (kept in kv), so spots that arrive
 * while MySQL is down are sent when it is back, and turning the archive on sends what SQLite still has.
 * Several nodes can share one database: every row carries the node's call.
 */
import mysql from 'mysql2/promise';
import type { Cluster } from './node';
import type { Config } from './config';
import { bus } from './bus';
import { cty } from './prefix';

/** How to reach the MySQL server. */
type MysqlCfg = Config['mysql'];
const BATCH = 1000;
const TICK_MS = 15_000;

/** "2026-11-21 19:05:00" in UTC, what a DATETIME column gets */
export const sqlTime = (ms: number) => new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
const cut = (v: unknown, n: number) => String(v ?? '').slice(0, n);

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS spots (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    node VARCHAR(16) NOT NULL,
    src_id BIGINT UNSIGNED NOT NULL,
    ts DATETIME NOT NULL COMMENT 'UTC',
    freq DOUBLE NOT NULL COMMENT 'kHz',
    \`call\` VARCHAR(20) NOT NULL,
    comment VARCHAR(80) NOT NULL DEFAULT '',
    spotter VARCHAR(20) NOT NULL,
    origin VARCHAR(16) NOT NULL DEFAULT '',
    band VARCHAR(8) NOT NULL DEFAULT '',
    mode VARCHAR(8) NOT NULL DEFAULT '',
    dxcc VARCHAR(10) NOT NULL DEFAULT '' COMMENT 'cty.dat primary prefix',
    country VARCHAR(48) NOT NULL DEFAULT '',
    UNIQUE KEY node_src (node, src_id, ts),
    KEY node_ts (node, ts),
    KEY call_ts (\`call\`, ts)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE IF NOT EXISTS connects (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    node VARCHAR(16) NOT NULL,
    src_id BIGINT UNSIGNED NOT NULL,
    \`call\` VARCHAR(20) NOT NULL,
    kind VARCHAR(8) NOT NULL COMMENT 'telnet, ax25, web, node',
    addr VARCHAR(64) NOT NULL DEFAULT '',
    t_in DATETIME NOT NULL COMMENT 'UTC',
    t_out DATETIME NULL,
    secs INT UNSIGNED NULL,
    UNIQUE KEY node_src (node, src_id, t_in),
    KEY node_t (node, t_in)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
];

/** How the archive is doing, for the web console. */
export interface ArchiveStatus {
  enabled: boolean;
  connected: boolean;
  error: string;
  lastOk: number;
  /** SQLite spots not yet in MySQL */
  behind: number;
  /** spots this node has in MySQL, and since when */
  spots?: number;
  since?: number;
}

/** The connections to the server. Times are always UTC. */
function makePool(c: MysqlCfg) {
  const pool = mysql.createPool({
    host: c.host, port: c.port || 3306, user: c.user, password: c.password, database: c.database,
    connectionLimit: 3, connectTimeout: 8000, dateStrings: true, timezone: 'Z', charset: 'utf8mb4',
  });
  // DATETIMEs are UTC; MariaDB without time zone tables still takes an offset
  pool.on('connection', conn => { conn.query("SET time_zone = '+00:00'"); });
  return pool;
}

/** The copy to MySQL. Rows go across by their number in our own database, so nothing is lost while the server is away. */
export class MysqlArchive {
  private pool: mysql.Pool | null = null;
  private poolKey = '';
  private timer: NodeJS.Timeout | null = null;
  private busy = false;
  private st: ArchiveStatus = { enabled: false, connected: false, error: '', lastOk: 0, behind: 0 };
  private schemaOk = false;
  private countCache: { at: number; spots: number; since: number } | null = null;

  constructor(private node: Cluster) {}

  /** The settings as they are now; a change on the Settings page works at the next round. */
  private get cfg(): MysqlCfg { return this.node.cfg.mysql; }

  /** Begin copying: soon after the start, then on a timer. */
  start() {
    this.timer = setInterval(() => { void this.tick(); }, TICK_MS);
    setTimeout(() => { void this.tick(); }, 2000);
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

  /** The state for the web console. The row count is only asked for now and then. */
  async status(): Promise<ArchiveStatus> {
    const s: ArchiveStatus = { ...this.st, enabled: this.cfg.enabled, behind: this.behind() };
    if (this.ready) {
      try {
        if (!this.countCache || Date.now() - this.countCache.at > 60_000) {
          const [r] = await this.query<{ n: number; a: string | null }>('SELECT COUNT(*) n, MIN(ts) a FROM spots WHERE node = ?', [this.node.call]);
          this.countCache = { at: Date.now(), spots: Number(r.n), since: r.a ? Date.parse(r.a + 'Z') : 0 };
        }
        s.spots = this.countCache.spots; s.since = this.countCache.since;
      } catch { /* status only */ }
    }
    return s;
  }

  /** a new cty.dat was loaded: correct the stored country names on the next run */
  namesChanged() { this.schemaOk = false; }

  /** How many rows still have to go across. */
  private behind() {
    const last = Number(this.node.store.kvGet('mysql.spotId') ?? 0);
    return Number((this.node.store.db.prepare('SELECT COUNT(*) n FROM spots WHERE id > ?').get(last) as { n: number }).n);
  }

  /** "Test connection" in Settings, with the values on the form (not yet saved). */
  static async test(c: MysqlCfg): Promise<string> {
    if (!c.host || !c.user || !c.database) return 'Fill in host, user and database first.';
    const pool = makePool(c);
    try {
      const [v] = await pool.query('SELECT VERSION() v') as any;
      for (const s of SCHEMA) await pool.query(s);
      const [[n]] = await pool.query('SELECT COUNT(*) n FROM spots') as any;
      return `Connected to ${v[0].v} on ${c.host}; tables ready (${n.n} spots in the database).`;
    } catch (e) {
      return `Failed: ${(e as Error).message}`;
    } finally {
      await pool.end().catch(() => {});
    }
  }

  /** One round: connect when needed, make the tables, send what is new. A round never runs twice at once. */
  private async tick() {
    if (this.busy) return;
    this.busy = true;
    try {
      const c = this.cfg;
      if (!c.enabled || !c.host) { if (this.pool) { await this.closePool(); bus.info('mysql', 'archive switched off'); } return; }
      const key = JSON.stringify([c.host, c.port, c.user, c.password, c.database]);
      if (key !== this.poolKey) { await this.closePool(); this.pool = makePool(c); this.poolKey = key; }
      if (!this.schemaOk) { for (const s of SCHEMA) await this.pool!.query(s); this.schemaOk = true; await this.fixCountryNames(); }
      if (!this.st.connected) bus.info('mysql', `archive connected to ${c.user}@${c.host}/${c.database}`);
      await this.sendSpots();
      await this.sendConnects();
      this.st.connected = true; this.st.error = ''; this.st.lastOk = Date.now();
    } catch (e) {
      const msg = (e as Error).message;
      if (msg !== this.st.error) bus.warn('mysql', `archive: ${msg}`);
      this.st.error = msg; this.st.connected = false; this.schemaOk = false;
    } finally {
      this.busy = false;
    }
  }

  /** Country names follow cty.dat: correct any that differ (a newer cty.dat, or names stored wrong). */
  private async fixCountryNames() {
    const rows = await this.query<{ dxcc: string; country: string }>("SELECT DISTINCT dxcc, country FROM spots WHERE node = ? AND dxcc <> ''", [this.node.call]);
    let fixed = 0;
    for (const r of rows) {
      const name = cut(cty.byPrefix(r.dxcc)?.name ?? '', 48);
      if (name && name !== r.country) {
        await this.query('UPDATE spots SET country = ? WHERE node = ? AND dxcc = ? AND country = ?', [name, this.node.call, r.dxcc, r.country]);
        fixed++;
      }
    }
    if (fixed) bus.info('mysql', `corrected the country name of ${fixed} prefixes in the archive`);
  }

  /** The spots since the last one that was sent. */
  private async sendSpots() {
    const st = this.node.store;
    const call = this.node.call;
    for (let round = 0; round < 50; round++) {
      const last = Number(st.kvGet('mysql.spotId') ?? 0);
      const rows = st.db.prepare('SELECT * FROM spots WHERE id > ? ORDER BY id LIMIT ?').all(last, BATCH) as any[];
      if (!rows.length) return;
      const values = rows.map(r => [call, r.id, sqlTime(r.time), r.freq, cut(r.call, 20), cut(r.comment, 80), cut(r.spotter, 20), cut(r.origin, 16),
        cut(r.band, 8), cut(r.mode, 8), cut(r.dxcc, 10), cut(r.dxcc ? cty.byPrefix(r.dxcc)?.name ?? '' : '', 48)]);
      await this.pool!.query('INSERT IGNORE INTO spots (node, src_id, ts, freq, `call`, comment, spotter, origin, band, mode, dxcc, country) VALUES ?', [values]);
      st.kvSet('mysql.spotId', String(rows[rows.length - 1].id));
      if (rows.length < BATCH) return;
    }
  }

  /** New logins, and logins that ended since the last run (to fill in t_out). */
  private async sendConnects() {
    const st = this.node.store;
    const last = Number(st.kvGet('mysql.connId') ?? 0);
    const since = Number(st.kvGet('mysql.connSync') ?? 0);
    const now = Date.now();
    const rows = st.db.prepare('SELECT * FROM connects WHERE id > ? OR t_out >= ? OR (t_out IS NULL AND t_in > ?) ORDER BY id LIMIT 5000')
      .all(last, since - 60_000, now - 7 * 86400_000) as any[];
    if (rows.length) {
      const values = rows.map(r => [this.node.call, r.id, cut(r.call, 20), cut(r.kind, 8), cut(r.addr, 64), sqlTime(r.t_in),
        r.t_out ? sqlTime(r.t_out) : null, r.t_out ? Math.max(0, Math.round((r.t_out - r.t_in) / 1000)) : null]);
      await this.pool!.query('INSERT INTO connects (node, src_id, `call`, kind, addr, t_in, t_out, secs) VALUES ? ' +
        'ON DUPLICATE KEY UPDATE t_out = VALUES(t_out), secs = VALUES(secs)', [values]);
      st.kvSet('mysql.connId', String(Math.max(last, ...rows.map(r => r.id))));
    }
    st.kvSet('mysql.connSync', String(now));
  }
}
