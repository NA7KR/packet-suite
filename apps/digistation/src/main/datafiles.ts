/**
 * File Name datafiles.ts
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
 * Part of : Main process – Start and settings
 * Purpose : Downloads and checks the country file, the LoTW user list and the county list.
 *
 * Files DigiStation keeps up to date from the internet, as WSJT-X does: AD1C's country file (cty.dat,
 * country-files.com) and ARRL's list of LoTW users (lotw-user-activity.csv), and each call's US county (county.ts), from the first use of an FT8 screen on: it is a big download. Downloaded copies live
 * in the data folder (Data/), are checked before they replace the old one, and are fetched again
 * once a month when automatic updates are on (default), or at once with "Download now".
 */
import fs from 'node:fs';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { CountyList, type County } from './county';
import { CountryFile, cty } from './dxc/prefix';
import { reloadCty, useCtyFile } from './dxc/spots';
import type { DataFileKind, DataFilesStatus } from '../shared/types';

export const CTY_URL = 'https://www.country-files.com/bigcty/cty.dat';
export const LOTW_URL = 'https://lotw.arrl.org/lotw-user-activity.csv';
const MONTH = 30 * 86400_000;
const RETRY = 6 * 3600_000;   // after a failed download, try again in 6 hours
const TICK = 3600_000;

/** LoTW users: call → day of last upload (days since 1970). */
export function parseLotw(text: string): Map<string, number> {
  const m = new Map<string, number>();
  for (const line of text.split(/\r?\n/)) {
    const r = /^([A-Z0-9/]+),(\d{4})-(\d{2})-(\d{2})/i.exec(line);
    if (r) m.set(r[1].toUpperCase(), Math.floor(Date.UTC(+r[2], +r[3] - 1, +r[4]) / 86400_000));
  }
  return m;
}

/** The home call of a portable one: "W1AW/P" → W1AW, "DL/G4ABC" → G4ABC (the longer part with a digit). */
export function homeCall(call: string): string {
  const parts = call.toUpperCase().split('/').filter(p => /\d/.test(p) && /[A-Z]/.test(p));
  return parts.sort((a, b) => b.length - a.length)[0] ?? call.toUpperCase();
}

/** Keeps the three files fresh and answers questions from them. */
export class DataFiles {
  private lotw: Map<string, number> | null = null;
  private fail: Record<DataFileKind, number> = { cty: 0, lotw: 0, county: 0 };
  private result: Record<DataFileKind, string> = { cty: '', lotw: '', county: '' };
  private counties: CountyList | null | undefined;
  private worker: Worker | null = null;
  private pct = 0;
  private used = false;
  private busy = new Set<DataFileKind>();
  private timer: NodeJS.Timeout | null = null;

  constructor(private dir: () => string, private auto: () => boolean, private changed: (k: DataFileKind) => void = () => {},
              private version = 'DigiStation') {}

  /** Where a downloaded file is kept. */
  file(k: DataFileKind) { return path.join(this.dir(), { cty: 'cty.dat', lotw: 'lotw-user-activity.csv', county: 'us-county.dat' }[k]); }

  /** When it was downloaded, 0 if never. */
  private mtime(k: DataFileKind) { try { return fs.statSync(this.file(k)).mtimeMs; } catch { return 0; } }

  /** Use a downloaded cty.dat if there is one (else the one that came with DigiStation), and check hourly. */
  start() {
    useCtyFile(fs.existsSync(this.file('cty')) ? this.file('cty') : undefined);
    reloadCty();
    this.timer = setInterval(() => { void this.tick(); }, TICK);
    setTimeout(() => { void this.tick(); }, 30_000);
  }

  /** Stops the schedule and a county list being made. */
  stop() { if (this.timer) clearInterval(this.timer); this.timer = null; void this.worker?.terminate(); }

  /** The FT8 screen is in use (or the downloads were just turned on): get now what is missing or old. */
  need() { this.used = true; void this.tick(); }

  /** Fetches what is older than a month. After a failure it waits RETRY; the county list only once FT8 was used. */
  async tick() {
    if (!this.auto() || process.env.DIGISTATION_NO_DOWNLOADS) return;
    for (const k of ['cty', 'lotw', 'county'] as DataFileKind[]) {
      const have = k !== 'county' || !!this.countyList();
      if (!have && !this.used) continue;
      if ((have && Date.now() - this.mtime(k) < MONTH) || Date.now() - this.fail[k] < RETRY) continue;
      await this.update(k);
    }
  }

  /** Was this call (or its home call) uploading to LoTW within the last `days` days? */
  isLotw(call: string, days = 365): boolean {
    if (!this.lotw) {
      try { this.lotw = parseLotw(fs.readFileSync(this.file('lotw'), 'latin1')); } catch { this.lotw = new Map(); }
    }
    const d = this.lotw.get(call.toUpperCase()) ?? this.lotw.get(homeCall(call));
    return d !== undefined && Math.floor(Date.now() / 86400_000) - d <= days;
  }

  /** The US county of a call's licence address; undefined without the list */
  countyOf(call: string): County | undefined { return this.countyList()?.of(call); }

  /** The county list, read from disk once; null when there is none. */
  private countyList() {
    if (this.counties === undefined) {
      try { this.counties = CountyList.read(this.file('county')); } catch { this.counties = null; }
    }
    return this.counties;
  }

  /** The files as Settings shows them. */
  status(): DataFilesStatus {
    const lotwDate = this.mtime('lotw'), ctyDate = this.mtime('cty');
    if (lotwDate && !this.lotw) this.isLotw('');
    return {
      auto: this.auto(),
      cty: { version: cty.version, entities: cty.entities.length, downloaded: ctyDate || undefined, result: this.result.cty, busy: this.busy.has('cty') },
      lotw: { users: this.lotw?.size ?? 0, downloaded: lotwDate || undefined, result: this.result.lotw, busy: this.busy.has('lotw') },
      county: { calls: this.countyList()?.size ?? 0, date: this.countyList()?.date, downloaded: this.mtime('county') || undefined, result: this.result.county, busy: this.busy.has('county'), pct: this.pct },
    };
  }

  /** Download one file, check it, and put it in place. Returns what happened, in words. */
  async update(k: DataFileKind): Promise<string> {
    if (this.busy.has(k)) return 'A download is already running.';
    this.busy.add(k);
    const what = { cty: 'Country file', lotw: 'LoTW user list', county: 'US county list' }[k];
    let msg: string;
    try {
      if (k === 'county') {
        const n = await this.makeCounties();
        this.counties = undefined;
        msg = `${what} updated (${n.toLocaleString('en-US')} calls).`;
      } else if (k === 'cty') {
        const text = await this.get(CTY_URL);
        const test = new CountryFile();
        test.parse(text);
        if (test.entities.length < 300) throw new Error(`that does not look like cty.dat (${test.entities.length} countries)`);
        const old = cty.version;
        this.save(k, text);
        useCtyFile(this.file('cty'));
        reloadCty();
        msg = old && old === cty.version ? `${what} is up to date (${cty.version}).` : `${what} updated to ${cty.version || 'the latest'} (${cty.entities.length} countries).`;
      } else {
        const text = await this.get(LOTW_URL);
        const m = parseLotw(text);
        if (m.size < 10_000) throw new Error(`that does not look like the LoTW user list (${m.size} calls)`);
        this.save(k, text);
        this.lotw = m;
        msg = `${what} updated (${m.size.toLocaleString('en-US')} users).`;
      }
      this.fail[k] = 0;
      this.changed(k);
    } catch (e) {
      this.fail[k] = Date.now();
      msg = `${what}: download failed (${(e as Error).message}).`;
    } finally {
      this.busy.delete(k);
    }
    this.result[k] = msg;
    return msg;
  }

  /** Downloads a text file; throws unless the server says OK. */
  private async get(url: string): Promise<string> {
    const r = await fetch(url, { headers: { 'User-Agent': this.version }, signal: AbortSignal.timeout(120_000) });
    if (!r.ok) throw new Error(`${new URL(url).host} answered ${r.status} ${r.statusText}`);
    return Buffer.from(await r.arrayBuffer()).toString('latin1');
  }

  /** Download the FCC's list and make ours from it, in a thread of its own. Returns how many calls it has. */
  private makeCounties(): Promise<number> {
    this.pct = 0;
    return new Promise<number>((resolve, reject) => {
      const w = this.worker = new Worker(path.join(__dirname, 'countyworker.js'), { workerData: { file: this.file('county'), agent: this.version } });
      w.on('message', (m: { pct?: number; calls?: number; error?: string }) => {
        if (m.pct !== undefined) this.pct = m.pct;
        else if (m.calls !== undefined) resolve(m.calls);
        else reject(new Error(m.error));
      });
      w.on('error', reject);
      w.on('exit', () => reject(new Error('stopped')));   // no effect once it has answered
    }).finally(() => { void this.worker?.terminate(); this.worker = null; });
  }

  /** Replaces a file in one step (written beside it, then renamed), so a crash never leaves half a file. */
  private save(k: DataFileKind, text: string) {
    const f = this.file(k);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f + '.tmp', text, 'latin1');
    fs.renameSync(f + '.tmp', f);
  }
}
