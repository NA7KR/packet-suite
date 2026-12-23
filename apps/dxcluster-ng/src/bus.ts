/**
 * File Name bus.ts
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
 * Part of : Base
 * Purpose : The app's events and its log.
 *
 * Process-wide event bus and logger. The web console subscribes to it.
 */
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';

/** One line of the log, as the console shows it. */
export interface LogEntry { ts: number; level: 'info' | 'warn' | 'error'; cat: string; text: string }

/**
 * Events between the parts of the app, and the log. Parts tell each other what happened through this instead of
 * importing each other.
 */
class Bus extends EventEmitter {
  private recent: LogEntry[] = [];
  private logFile: string | null = null;

  /** Also write the log to a file in `dir` from now on. */
  setLogDir(dir: string) {
    fs.mkdirSync(dir, { recursive: true });
    this.logFile = path.join(dir, 'dxcluster.log');
  }

  /**
   * Log a line: to the screen, the file (a new one at 5 MB, one old one kept), the console and the last 1000 in
   * memory. Never throws.
   */
  log(level: LogEntry['level'], cat: string, text: string) {
    const e: LogEntry = { ts: Date.now(), level, cat, text };
    this.recent.push(e);
    if (this.recent.length > 1000) this.recent.splice(0, this.recent.length - 1000);
    const line = `${new Date(e.ts).toISOString()} ${level.toUpperCase().padEnd(5)} [${cat}] ${text}`;
    if (!process.env.DXC_QUIET) console.log(line);
    if (this.logFile) {
      try {
        const st = fs.statSync(this.logFile, { throwIfNoEntry: false });
        if (st && st.size > 5_000_000) fs.renameSync(this.logFile, this.logFile + '.1');
        fs.appendFileSync(this.logFile, line + '\n');
      } catch { /* logging must never kill the node */ }
    }
    this.emit('log', e);
  }

  /** Something normal happened. */
  info(cat: string, text: string) { this.log('info', cat, text); }
  /** Something went wrong that the app can live with. */
  warn(cat: string, text: string) { this.log('warn', cat, text); }
  /** Something does not work and needs the sysop. */
  error(cat: string, text: string) { this.log('error', cat, text); }

  /** The last 1000 lines, for a console that is just opened. */
  recentLogs() { return this.recent.slice(); }
}

export const bus = new Bus();
bus.setMaxListeners(100);
