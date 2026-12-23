/**
 * File Name ctyupdate.ts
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
 * Part of : Spots
 * Purpose : Keeps the country file (cty.dat) up to date.
 *
 * Country file (cty.dat) updates. AD1C publishes a new cty.dat at country-files.com every few weeks;
 * with Settings → Country file set to weekly or monthly, the node fetches it itself, checks that it
 * parses, keeps it in the data folder and reloads it. Upload by hand and "Check now" use the same path.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { Cluster } from './node';
import { bus } from './bus';
import { CountryFile, cty } from './prefix';

/** How often to look for a new country file. */
export type CtyAuto = 'off' | 'weekly' | 'monthly';
const EVERY: Record<CtyAuto, number> = { off: 0, weekly: 7 * 86400_000, monthly: 30 * 86400_000 };
const TICK_MS = 3600_000;

/** What the Settings page shows about the country file. */
export interface CtyStatus {
  entities: number;
  version: string;
  file: string;
  auto: CtyAuto;
  lastCheck: number;
  lastResult: string;
  nextCheck: number;
}

/** Check a cty.dat text, save it in the data folder and load it. Throws if it does not look right. */
export function installCty(dataDir: string, text: string, reload: () => string): string {
  const test = new CountryFile();
  test.parse(text);
  if (test.entities.length < 300) throw new Error(`that does not look like cty.dat (${test.entities.length} entities)`);
  const file = path.join(dataDir, 'cty.dat');
  fs.writeFileSync(file + '.tmp', text, 'latin1');
  fs.renameSync(file + '.tmp', file);
  return reload();
}

/** Looks for a new country file by the clock or when asked. */
export class CtyUpdater {
  private timer: NodeJS.Timeout | null = null;
  private busy = false;

  constructor(private node: Cluster, private dataDir: string, private reload: () => string, private changed: () => void = () => {}) {}

  /** Look every hour whether it is time. */
  start() {
    this.timer = setInterval(() => { void this.tick(); }, TICK_MS);
    setTimeout(() => { void this.tick(); }, 60_000);
  }

  /** Stop looking. */
  stop() { if (this.timer) clearInterval(this.timer); this.timer = null; }

  /** The database, where the last check is remembered over a restart. */
  private get kv() { return this.node.store; }

  /** The file in use, the last check and the next one. */
  status(): CtyStatus {
    const auto = this.node.cfg.cty.auto;
    const lastCheck = Number(this.kv.kvGet('cty.lastCheck') ?? 0);
    const ok = Number(this.kv.kvGet('cty.lastOk') ?? 0), fail = Number(this.kv.kvGet('cty.lastFail') ?? 0);
    return {
      entities: cty.entities.length, version: cty.version, file: cty.loadedFrom, auto, lastCheck,
      lastResult: this.kv.kvGet('cty.lastResult') ?? '',
      nextCheck: auto === 'off' ? 0 : Math.max(Date.now(), ok + EVERY[auto], fail > ok ? fail + 6 * 3600_000 : 0),
    };
  }

  /** Is it time? Then check. */
  private async tick() {
    const auto = this.node.cfg.cty.auto;
    if (!EVERY[auto]) return;
    const ok = Number(this.kv.kvGet('cty.lastOk') ?? 0), fail = Number(this.kv.kvGet('cty.lastFail') ?? 0);
    // after a failed check, try again in 6 hours rather than a week later
    if (Date.now() - ok < EVERY[auto] || Date.now() - fail < 6 * 3600_000) return;
    await this.check(false);
  }

  /** Fetch and install if newer. force: "Check now" (ignores Last-Modified, still skips an identical version). */
  async check(force: boolean): Promise<string> {
    if (this.busy) return 'A check is already running.';
    this.busy = true;
    let msg: string;
    try {
      const url = this.node.cfg.cty.url;
      const headers: Record<string, string> = { 'User-Agent': 'DXCluster-NG' };
      const lm = this.kv.kvGet('cty.lastModified');
      const own = fs.existsSync(path.join(this.dataDir, 'cty.dat'));
      if (lm && own && !force) headers['If-Modified-Since'] = lm;
      const r = await fetch(url, { headers, signal: AbortSignal.timeout(30_000) });
      if (r.status === 304) msg = `No new country file (still ${cty.version || 'the same'}).`;
      else if (!r.ok) throw new Error(`${url} answered ${r.status} ${r.statusText}`);
      else {
        const text = Buffer.from(await r.arrayBuffer()).toString('latin1');
        const test = new CountryFile();
        test.parse(text);
        if (own && test.version && test.version === cty.version) msg = `No new country file (still ${cty.version}).`;
        else {
          const old = cty.version || 'the bundled file';
          installCty(this.dataDir, text, this.reload);
          msg = `Country file updated: ${old} → ${cty.version || 'new'} (${cty.entities.length} countries).`;
          this.changed();
        }
        const mod = r.headers.get('last-modified');
        if (mod) this.kv.kvSet('cty.lastModified', mod);
      }
      bus.info('cty', msg);
      this.kv.kvSet('cty.lastOk', String(Date.now()));
    } catch (e) {
      msg = `Country file check failed: ${(e as Error).message}`;
      bus.warn('cty', msg);
      this.kv.kvSet('cty.lastFail', String(Date.now()));
    } finally {
      this.busy = false;
    }
    this.kv.kvSet('cty.lastCheck', String(Date.now()));
    this.kv.kvSet('cty.lastResult', msg);
    return msg;
  }
}
