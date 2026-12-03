/**
 * File Name store.ts
 * NA7KR Packet Suite - URONode-NG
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
 *
 */
/*
 * Small JSON stores in the data folder: users.json (accounts and
 * permissions), lastlog.json (WHO), heard.json (JHEARD). A node has few
 * users and little state, so no database is needed.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { SharedAccounts } from './accounts';

export interface Perms { rf: boolean; netrom: boolean; telnetLocal: boolean; telnetInternet: boolean }

export interface User {
  call: string;
  name: string;
  /** scrypt$salt$hash, or '' */
  password: string;
  /** the sysop set it: the user must choose a new one at the next sign-in */
  mustChange?: boolean;
  sysop: boolean;
  lockout: boolean;
  /** per-user permissions; unset = the node defaults */
  perms?: Partial<Perms>;
  logins: number;
  lastIn: number;
}

export interface LastLog { call: string; via: string; from: string; in: number; out: number }

export interface Heard {
  port: string;
  call: string;
  first: number;
  last: number;
  frames: number;
  /** last destination / digi path, for the "JLong" view */
  dest: string;
  via: string;
  /** what kind of station: node (NET/ROM broadcast), bbs, user */
  kind: string;
}

function readJson<T>(file: string, fallback: T): T {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')) as T; } catch { return fallback; }
}

function writeJson(file: string, v: unknown) {
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(v, null, 1));
  fs.renameSync(tmp, file);
}

export class Store {
  users = new Map<string, User>();
  /** shared accounts (Settings → accounts.file): passwords live there, not in users.json */
  shared: SharedAccounts | null = null;
  lastlog: LastLog[] = [];
  heard = new Map<string, Heard>();
  /** every frame heard (the Stats page counts them) */
  onHear: ((port: string, call: string) => void) | null = null;
  private dirty = new Set<string>();
  private timer: NodeJS.Timeout;

  constructor(readonly dir: string) {
    for (const u of readJson<User[]>(this.f('users'), [])) this.users.set(u.call, u);
    this.lastlog = readJson<LastLog[]>(this.f('lastlog'), []);
    for (const h of readJson<Heard[]>(this.f('heard'), [])) this.heard.set(`${h.port}|${h.call}`, h);
    this.timer = setInterval(() => this.flush(), 15_000);
    this.timer.unref();
  }

  private f(n: string) { return path.join(this.dir, `${n}.json`); }

  flush() {
    try {
      if (this.dirty.has('users')) writeJson(this.f('users'), [...this.users.values()]);
      if (this.dirty.has('lastlog')) writeJson(this.f('lastlog'), this.lastlog);
      if (this.dirty.has('heard')) writeJson(this.f('heard'), [...this.heard.values()]);
    } catch { /* read-only data dir: keep going */ }
    this.dirty.clear();
  }

  close() { clearInterval(this.timer); this.flush(); this.shared?.close(); }

  // ---------------------------------------------------------------- users

  static base(call: string) { return call.toUpperCase().replace(/-\d+$/, ''); }

  /** Accounts are per base call: N0CALL-7 signs in as N0CALL. */
  getUser(call: string): User | undefined {
    let u = this.users.get(Store.base(call));
    if (this.shared) {
      // a shared account made in another app's page: the first sign-in here creates the user
      if (!u && this.shared.mayUse(call)) u = this.ensureUser(call);
      if (u) { const p = this.shared.passwordFor(u.call); u.password = p.password; u.mustChange = p.mustChange; }
    }
    return u;
  }

  /** All users, with passwords from the shared accounts when those are on. */
  listUsers(): User[] { return [...this.users.keys()].map(k => this.getUser(k)!); }

  ensureUser(call: string): User {
    const k = Store.base(call);
    let u = this.users.get(k);
    if (!u) {
      u = { call: k, name: '', password: '', sysop: false, lockout: false, logins: 0, lastIn: 0 };
      this.users.set(k, u);
      this.dirty.add('users');
    }
    return u;
  }

  updateUser(call: string, f: Partial<User>) {
    if (this.shared && ('password' in f || 'mustChange' in f)) {
      if ('password' in f) this.shared.setPassword(call, String(f.password ?? ''), !!f.mustChange, 'node');
      else this.shared.setMustChange(call, !!f.mustChange, 'node');
    }
    const u = this.ensureUser(call);
    Object.assign(u, f, { call: u.call });
    this.dirty.add('users');
    return u;
  }

  deleteUser(call: string) { this.users.delete(Store.base(call)); this.dirty.add('users'); }

  static hashPassword(pw: string): string {
    const salt = crypto.randomBytes(16);
    return `scrypt$${salt.toString('hex')}$${crypto.scryptSync(pw, salt, 32).toString('hex')}`;
  }

  static checkPassword(stored: string, pw: string): boolean {
    const [kind, salt, hash] = stored.split('$');
    if (kind !== 'scrypt' || !salt || !hash) return false;
    const want = Buffer.from(hash, 'hex');
    const got = crypto.scryptSync(pw, Buffer.from(salt, 'hex'), want.length);
    return crypto.timingSafeEqual(got, want);
  }

  // ---------------------------------------------------------------- last logins

  logIn(call: string, via: string, from: string): LastLog {
    const e: LastLog = { call, via, from, in: Date.now(), out: 0 };
    this.lastlog.unshift(e);
    if (this.lastlog.length > 200) this.lastlog.length = 200;
    const u = this.ensureUser(call);
    u.logins++;
    u.lastIn = e.in;
    this.dirty.add('lastlog').add('users');
    return e;
  }

  logOut(e: LastLog) { e.out = Date.now(); this.dirty.add('lastlog'); }

  // ---------------------------------------------------------------- heard

  hear(port: string, call: string, dest: string, via: string, kind?: string) {
    const k = `${port}|${call}`;
    const now = Date.now();
    this.onHear?.(port, call);
    let h = this.heard.get(k);
    if (!h) { h = { port, call, first: now, last: now, frames: 0, dest, via, kind: kind ?? '' }; this.heard.set(k, h); }
    h.last = now;
    h.frames++;
    h.dest = dest;
    h.via = via;
    if (kind) h.kind = kind;
    this.dirty.add('heard');
    if (this.heard.size > 2000) {
      const old = [...this.heard.values()].sort((a, b) => a.last - b.last).slice(0, 200);
      for (const o of old) this.heard.delete(`${o.port}|${o.call}`);
    }
  }

  heardList(port?: string): Heard[] {
    return [...this.heard.values()].filter(h => !port || h.port === port).sort((a, b) => b.last - a.last);
  }
}
