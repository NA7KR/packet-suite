/**
 * File Name update.ts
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
 * Purpose : Looks whether a newer version is out, and only says so.
 *
 * "A new version is available": reads latest.json from the DigiStation download
 * page at start-up and every 6 hours. Nothing is downloaded or installed; the
 * app only shows a notice linking to the page. Settings → updateCheck = false
 * turns it off.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { UpdateInfo } from '../shared/types';

export const UPDATE_PAGE = 'https://packet.na7kr.radio/digistation/';
// DIGISTATION_LATEST_URL: tests and the guide screenshots point it at a local file.
const LATEST_URL = process.env.DIGISTATION_LATEST_URL || `${UPDATE_PAGE}latest.json`;
const EVERY_MS = 6 * 3600_000;

/** DigiStation's version, from package.json. */
export function appVersion(): string {
  try {
    return JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'package.json'), 'utf8')).version;
  } catch { return '0.0.0'; }
}

/** Compare plain x.y.z versions; anything after the numbers (a dev build) sorts below the release. */
export function newer(a: string, b: string): boolean {
  /** A version as three numbers, and whether it is a pre-release; null when it is not a version. */
  const parse = (v: string) => {
    const m = /^(\d+)\.(\d+)\.(\d+)(.*)$/.exec(v.trim());
    return m ? { n: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[4] !== '' } : null;
  };
  const x = parse(a), y = parse(b);
  if (!x || !y) return false;
  for (let i = 0; i < 3; i++) if (x.n[i] !== y.n[i]) return x.n[i] > y.n[i];
  return !x.pre && y.pre;
}

/** Looks now and then whether there is a newer version. It only tells; it does not install. */
export class UpdateChecker {
  private timer: NodeJS.Timeout | null = null;
  private latest: { version: string; date?: string } | null = null;
  readonly current = appVersion();

  constructor(private enabled: () => boolean) {}

  /** Looks soon after the start, then at intervals. */
  start() {
    if (this.timer) return;
    setTimeout(() => void this.check(), process.env.DIGISTATION_LATEST_URL ? 1_000 : 15_000);
    this.timer = setInterval(() => void this.check(), EVERY_MS);
    this.timer.unref?.();
  }

  /** Asks once, if the setting is on. Failures are silent. */
  async check() {
    if (!this.enabled()) return;
    try {
      const r = await fetch(LATEST_URL, {
        headers: { 'User-Agent': `DigiStation/${this.current}` },
        signal: AbortSignal.timeout(15_000),
        cache: 'no-store',
      });
      if (!r.ok) return;
      const j = await r.json() as { version?: unknown; date?: unknown };
      if (typeof j.version === 'string' && /^\d+\.\d+\.\d+$/.test(j.version)) {
        this.latest = { version: j.version, date: typeof j.date === 'string' ? j.date : undefined };
      }
    } catch { /* offline: try again next time */ }
  }

  /** What the screens show. */
  info(): UpdateInfo {
    const l = this.enabled() ? this.latest : null;
    return {
      current: this.current,
      latest: l?.version,
      date: l?.date,
      page: UPDATE_PAGE,
      available: !!l && newer(l.version, this.current),
    };
  }
}
