/**
 * File Name store.ts
 * NA7KR Packet Suite - Chat-NG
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
 * Purpose : The users and the last hours of chat, in two JSON files.
 *
 * users.json (chat users: name, QTH, their settings, a password when the
 * shared accounts are off) and history.json (the last hours of messages).
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { SharedAccounts } from './accounts';

/** The BPQ Chat per-user switches. */
export interface UserFlags {
  /** your own text comes back to you */
  echo: boolean;
  /** a bell when someone joins */
  bells: boolean;
  /** "Chat Keepalive" every 10 minutes */
  keepalive: boolean;
  /** name after the call on each line */
  shownames: boolean;
  /** hh:mm before each line */
  showtime: boolean;
}

/** One user of the chat. */
export interface User {
  call: string;
  name: string;
  qth: string;
  /** scrypt$salt$hash, or '' (from the shared accounts when those are on) */
  password: string;
  mustChange?: boolean;
  sysop: boolean;
  lockout: boolean;
  flags: UserFlags;
  /** last topic, rejoined at the next login */
  topic: string;
  logins: number;
  lastIn: number;
}

/** One line of chat for /HISTORY and the web page. */
export interface HistoryEntry { ts: number; call: string; node: string; topic: string; text: string }

const FLAGS: UserFlags = { echo: false, bells: false, keepalive: false, shownames: false, showtime: false };

function readJson<T>(file: string, fallback: T): T {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')) as T; } catch { return fallback; }
}

/** Write to a second file and rename it, so a power cut cannot leave half a file. */
function writeJson(file: string, v: unknown) {
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(v, null, 1));
  fs.renameSync(tmp, file);
}

/** Everything that is kept. It is in memory; changes go to disk every 15 seconds. */
export class Store {
  users = new Map<string, User>();
  shared: SharedAccounts | null = null;
  history: HistoryEntry[] = [];
  private dirty = new Set<string>();
  private timer: NodeJS.Timeout;

  /** Read both files. */
  constructor(readonly dir: string) {
    for (const u of readJson<User[]>(this.f('users'), [])) this.users.set(u.call, { ...u, flags: { ...FLAGS, ...(u.flags ?? {}) } });
    this.history = readJson<HistoryEntry[]>(this.f('history'), []);
    this.timer = setInterval(() => this.flush(), 15_000);
    this.timer.unref();
  }

  /** The full name of one of the files. */
  private f(n: string) { return path.join(this.dir, `${n}.json`); }

  /** Write what changed. */
  flush() {
    try {
      if (this.dirty.has('users')) writeJson(this.f('users'), [...this.users.values()]);
      if (this.dirty.has('history')) writeJson(this.f('history'), this.history);
    } catch { /* read-only data dir: keep going */ }
    this.dirty.clear();
  }

  /** Write and stop. */
  close() { clearInterval(this.timer); this.flush(); this.shared?.close(); }

  /** The call without SSID; users are kept by that. */
  static base(call: string) { return String(call ?? '').trim().toUpperCase().replace(/-\d+$/, ''); }

  /** A user, with the password of the shared accounts when those are used. */
  getUser(call: string): User | undefined {
    let u = this.users.get(Store.base(call));
    if (this.shared) {
      if (!u && this.shared.mayUse(call)) u = this.ensureUser(call);
      if (u) { const p = this.shared.passwordFor(u.call); u.password = p.password; u.mustChange = p.mustChange; }
    }
    return u;
  }

  /** All users. */
  listUsers(): User[] { return [...this.users.keys()].map(k => this.getUser(k)!); }

  /** The user; made when we never saw this call before. */
  ensureUser(call: string): User {
    const k = Store.base(call);
    let u = this.users.get(k);
    if (!u) {
      u = { call: k, name: '', qth: '', password: '', sysop: false, lockout: false, flags: { ...FLAGS }, topic: '', logins: 0, lastIn: 0 };
      this.users.set(k, u);
      this.dirty.add('users');
    }
    return u;
  }

  /** Change some fields. A password goes to the shared accounts when those are used. */
  updateUser(call: string, f: Partial<User>) {
    if (this.shared && ('password' in f || 'mustChange' in f)) {
      if ('password' in f) this.shared.setPassword(call, String(f.password ?? ''), !!f.mustChange, 'chat');
      else this.shared.setMustChange(call, !!f.mustChange, 'chat');
    }
    const u = this.ensureUser(call);
    Object.assign(u, f, { call: u.call });
    this.dirty.add('users');
    return u;
  }

  /** Remove the user here; a shared account stays. */
  deleteUser(call: string) { this.users.delete(Store.base(call)); this.dirty.add('users'); }

  /** Count a login. */
  loggedIn(call: string) {
    const u = this.ensureUser(call);
    u.logins++;
    u.lastIn = Date.now();
    this.dirty.add('users');
  }

  /** Remember a line, and forget those that are too old. */
  addHistory(e: HistoryEntry, hours: number) {
    this.history.push(e);
    const cut = Date.now() - hours * 3600_000;
    let i = 0;
    while (i < this.history.length && this.history[i].ts < cut) i++;
    if (i) this.history.splice(0, i);
    if (this.history.length > 20000) this.history.splice(0, this.history.length - 20000);
    this.dirty.add('history');
  }

  /** What is kept in place of the password: scrypt with its own salt. */
  static hashPassword(pw: string): string {
    const salt = crypto.randomBytes(16);
    return `scrypt$${salt.toString('hex')}$${crypto.scryptSync(pw, salt, 32).toString('hex')}`;
  }

  /** Is this the password? Compared in constant time. */
  static checkPassword(stored: string, pw: string): boolean {
    const [kind, salt, hash] = String(stored ?? '').split('$');
    if (kind !== 'scrypt' || !salt || !hash) return false;
    const want = Buffer.from(hash, 'hex');
    const got = crypto.scryptSync(pw, Buffer.from(salt, 'hex'), want.length);
    return crypto.timingSafeEqual(got, want);
  }
}
