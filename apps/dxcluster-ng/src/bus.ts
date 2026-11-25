/*
 * Process-wide event bus and logger. The web console subscribes to it.
 */
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';

export interface LogEntry { ts: number; level: 'info' | 'warn' | 'error'; cat: string; text: string }

class Bus extends EventEmitter {
  private recent: LogEntry[] = [];
  private logFile: string | null = null;

  setLogDir(dir: string) {
    fs.mkdirSync(dir, { recursive: true });
    this.logFile = path.join(dir, 'dxcluster.log');
  }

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

  info(cat: string, text: string) { this.log('info', cat, text); }
  warn(cat: string, text: string) { this.log('warn', cat, text); }
  error(cat: string, text: string) { this.log('error', cat, text); }

  recentLogs() { return this.recent.slice(); }
}

export const bus = new Bus();
bus.setMaxListeners(100);
