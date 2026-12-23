/**
 * File Name stats.ts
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
 * Part of : Web console
 * Purpose : Counts spots and logins for the Stats page.
 *
 * Stats page: spots and logins over a day, week, month, year, or all years, in UTC.
 * Reads the MySQL archive when it is switched on and connected (it keeps everything), otherwise
 * this node's own SQLite database (which keeps spots for spots.keepDays). The same queries run on
 * both; only the time column and the bucket expression differ. Results are cached for a while.
 */
import type { Cluster } from './node';
import type { MysqlArchive } from './archive';
import { sqlTime } from './archive';
import { cty } from './prefix';

/** The time the page shows. */
export type Range = 'day' | 'week' | 'month' | 'year' | 'years';
export const RANGES: Range[] = ['day', 'week', 'month', 'year', 'years'];

const FMT: Record<Range, string> = { day: '%Y-%m-%d %H', week: '%Y-%m-%d', month: '%Y-%m-%d', year: '%Y-%m', years: '%Y' };
const TTL: Record<Range, number> = { day: 60_000, week: 300_000, month: 600_000, year: 3600_000, years: 3600_000 };

/** What is different between MySQL and SQLite, so that each query is written once. */
interface Dialect {
  name: 'mysql' | 'sqlite';
  run(sql: string, params: unknown[]): Promise<any[]>;
  /** the time column of a table */
  t(table: 'spots' | 'connects'): string;
  /** a time value to compare that column with */
  tv(ms: number): unknown;
  /** bucket label of a time column with an strftime-style format (%Y %m %d %H mean the same in both) */
  bucket(col: string, fmt: string): string;
  /** this node's rows only (the MySQL archive can hold several nodes) */
  mine: string;
  mineParams: unknown[];
  /** seconds a login lasted */
  secs: string;
}

/** Everything the page shows. */
export interface StatsResult {
  range: Range;
  source: 'mysql' | 'sqlite';
  /** oldest data the source has (ms), and how many days SQLite keeps */
  since: number;
  keepDays: number;
  from: number;
  generated: number;
  buckets: { key: string; spots: number; dx: number; spotters: number; logins: number; users: number }[];
  totals: { spots: number; dx: number; spotters: number; countries: number; logins: number; users: number };
  loginsByKind: { k: string; n: number }[];
  bands: { k: string; n: number }[];
  modes: { k: string; n: number }[];
  countries: { k: string; name: string; n: number; calls: number }[];
  dxCalls: { k: string; n: number }[];
  spotters: { k: string; n: number }[];
  /** sysop only */
  users?: { k: string; n: number; secs: number }[];
}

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

/** The counts, remembered for a while because they take time. */
export class Stats {
  private cache = new Map<string, { at: number; v: Promise<StatsResult> }>();

  constructor(private node: Cluster, private archive: MysqlArchive) {}

  /** Which database to ask now. */
  private dialect(): Dialect {
    if (this.archive.ready) {
      return {
        name: 'mysql',
        run: (sql, p) => this.archive.query(sql, p),
        t: tb => (tb === 'spots' ? 'ts' : 't_in'),
        tv: ms => sqlTime(ms),
        bucket: (col, fmt) => `DATE_FORMAT(${col}, '${fmt}')`,
        mine: 'node = ?', mineParams: [this.node.call],
        secs: 'COALESCE(secs, 0)',
      };
    }
    const db = this.node.store.db;
    return {
      name: 'sqlite',
      run: async (sql, p) => db.prepare(sql).all(...(p as any[])) as any[],
      t: tb => (tb === 'spots' ? 'time' : 't_in'),
      tv: ms => ms,
      bucket: (col, fmt) => `strftime('${fmt}', ${col} / 1000, 'unixepoch')`,
      mine: '1 = 1', mineParams: [],
      secs: 'COALESCE((t_out - t_in) / 1000, 0)',
    };
  }

  /** The counts for a range. Only a sysop gets the list of users. */
  get(range: Range, sysop: boolean): Promise<StatsResult> {
    const d = this.dialect();
    const key = `${range}|${d.name}`;
    const c = this.cache.get(key);
    if (c && Date.now() - c.at < TTL[range]) return c.v.then(r => this.strip(r, sysop));
    const v = this.compute(range, d);
    this.cache.set(key, { at: Date.now(), v });
    v.catch(() => this.cache.delete(key));
    return v.then(r => this.strip(r, sysop));
  }

  /** Take the list of users out for anyone else. */
  private strip(r: StatsResult, sysop: boolean): StatsResult {
    if (sysop) return r;
    const { users, ...rest } = r;
    void users;
    return rest;
  }

  /** Ask the database everything at once. */
  private async compute(range: Range, d: Dialect): Promise<StatsResult> {
    const now = Date.now();
    const S = d.t('spots'), C = d.t('connects');
    const first = await d.run(`SELECT MIN(${S}) a FROM spots WHERE ${d.mine}`, d.mineParams);
    const a = first[0]?.a;
    const since = a == null ? now : d.name === 'mysql' ? Date.parse(String(a).replace(' ', 'T') + 'Z') : Number(a);
    const { from, keys } = bucketsFor(range, now, new Date(since).getUTCFullYear());
    const sw = `${d.mine} AND ${S} >= ?`, sp = [...d.mineParams, d.tv(from)];
    // logins: people, not node links
    const cw = `${d.mine} AND ${C} >= ? AND kind <> 'node'`, cp = sp;
    const top = (col: string, n: number) =>
      d.run(`SELECT ${col} k, COUNT(*) n FROM spots WHERE ${sw} AND ${col} <> '' GROUP BY ${col} ORDER BY n DESC LIMIT ${n}`, sp);
    const fmt = FMT[range];

    const [sb, cb, st, ct, kinds, bands, modes, countries, dxCalls, spotters, users] = await Promise.all([
      d.run(`SELECT ${d.bucket(S, fmt)} b, COUNT(*) n, COUNT(DISTINCT \`call\`) dx, COUNT(DISTINCT spotter) sp FROM spots WHERE ${sw} GROUP BY b`, sp),
      d.run(`SELECT ${d.bucket(C, fmt)} b, COUNT(*) n, COUNT(DISTINCT \`call\`) u FROM connects WHERE ${cw} GROUP BY b`, cp),
      d.run(`SELECT COUNT(*) n, COUNT(DISTINCT \`call\`) dx, COUNT(DISTINCT spotter) sp, COUNT(DISTINCT dxcc) c FROM spots WHERE ${sw}`, sp),
      d.run(`SELECT COUNT(*) n, COUNT(DISTINCT \`call\`) u FROM connects WHERE ${cw}`, cp),
      d.run(`SELECT kind k, COUNT(*) n FROM connects WHERE ${cw} GROUP BY kind ORDER BY n DESC`, cp),
      top('band', 30),
      top('mode', 12),
      d.run(`SELECT dxcc k, COUNT(*) n, COUNT(DISTINCT \`call\`) calls FROM spots WHERE ${sw} AND dxcc <> '' GROUP BY dxcc ORDER BY n DESC LIMIT 25`, sp),
      top('`call`', 20),
      top('spotter', 20),
      d.run(`SELECT \`call\` k, COUNT(*) n, SUM(${d.secs}) secs FROM connects WHERE ${cw} GROUP BY \`call\` ORDER BY n DESC LIMIT 25`, cp),
    ]);
    const num = (v: unknown) => Number(v ?? 0);
    const sMap = new Map(sb.map(r => [String(r.b), r])), cMap = new Map(cb.map(r => [String(r.b), r]));
    const list = (rows: any[]) => rows.map(r => ({ k: String(r.k), n: num(r.n) }));
    return {
      range, source: d.name, since, keepDays: this.node.cfg.spots.keepDays, from, generated: now,
      buckets: keys.map(k => {
        const s = sMap.get(k), c = cMap.get(k);
        return { key: k, spots: num(s?.n), dx: num(s?.dx), spotters: num(s?.sp), logins: num(c?.n), users: num(c?.u) };
      }),
      totals: { spots: num(st[0]?.n), dx: num(st[0]?.dx), spotters: num(st[0]?.sp), countries: num(st[0]?.c), logins: num(ct[0]?.n), users: num(ct[0]?.u) },
      loginsByKind: list(kinds),
      bands: list(bands),
      modes: list(modes),
      countries: countries.map(r => ({ k: String(r.k), name: cty.byPrefix(String(r.k))?.name ?? String(r.k), n: num(r.n), calls: num(r.calls) })),
      dxCalls: list(dxCalls),
      spotters: list(spotters),
      users: users.map(r => ({ k: String(r.k), n: num(r.n), secs: num(r.secs) })),
    };
  }
}
