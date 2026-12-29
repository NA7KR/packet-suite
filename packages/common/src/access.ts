/**
 * File Name access.ts
 * NA7KR Packet Suite - Common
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
 * Part of : Shared code
 * Purpose : Checking a password, wrong ones lock an address out for a while, and secrets in the settings do not go to
 *           the browser.
 */
import crypto from 'node:crypto';
import { promisify } from 'node:util';

const scrypt = promisify(crypto.scrypt) as (pw: string, salt: Buffer, len: number, o: crypto.ScryptOptions) => Promise<Buffer>;

/**
 * How much work a password costs, for us and for somebody who tries to guess it from a stolen file. To make it stronger,
 * raise N (twice as much each time): old passwords stay good and are kept again with the new cost at the next sign-in.
 * Versions up to 0.1.35 can only read passwords with the cost 16384,8,1.
 */
export const COST = { N: 16384, r: 8, p: 1 };

/** The cost for scrypt, with the memory it needs. */
const options = (c: typeof COST): crypto.ScryptOptions => ({ ...c, maxmem: 256 * c.N * c.r });
/** What is kept: scrypt$salt$hash$N,r,p */
const form = (salt: Buffer, hash: Buffer) => `scrypt$${salt.toString('hex')}$${hash.toString('hex')}$${COST.N},${COST.r},${COST.p}`;

/** What is kept in place of a password, with a new salt. The program goes on meanwhile. */
export async function hashPassword(pw: string): Promise<string> {
  const salt = crypto.randomBytes(16);
  return form(salt, await scrypt(pw, salt, 32, options(COST)));
}

/** The same, but everything waits for it (some 40 ms): for the start of a program and the command line. */
export function hashPasswordSync(pw: string): string {
  const salt = crypto.randomBytes(16);
  return form(salt, crypto.scryptSync(pw, salt, 32, options(COST)));
}

/** Take a kept password apart; null when it is none. Without a cost it is from 0.1.35 or before: 16384,8,1. */
function parse(stored: string): { salt: Buffer; hash: Buffer; cost: typeof COST } | null {
  const [kind, salt, hash, cost = '16384,8,1'] = String(stored ?? '').split('$');
  const c = /^(\d{1,7}),(\d{1,2}),(\d{1,2})$/.exec(cost);
  if (kind !== 'scrypt' || !salt || !/^([0-9a-f]{2}){16,64}$/i.test(hash ?? '') || !c) return null;
  const [N, r, p] = c.slice(1).map(Number);
  // N must be a power of two; the upper limits keep a damaged entry from taking all the memory
  if (N < 2 || (N & (N - 1)) !== 0 || N > 1 << 20 || r < 1 || r > 16 || p < 1 || p > 16) return null;
  return { salt: Buffer.from(salt, 'hex'), hash: Buffer.from(hash, 'hex'), cost: { N, r, p } };
}

/**
 * Is this the password? `stored` is what hashPassword() gave. The work (some 40 ms) is done beside the program, so links
 * and other users do not wait for it. Because of that others can get in between: count the try with LoginLimit.fail()
 * before asking, and take it back with ok().
 */
export async function checkPassword(stored: string, pw: string): Promise<boolean> {
  const k = parse(stored);
  return !!k && crypto.timingSafeEqual(await scrypt(pw, k.salt, k.hash.length, options(k.cost)), k.hash);
}

/**
 * The check at a sign-in. Gives what is kept for the user now, '' when the password is wrong. One that was kept with less
 * work than COST is kept again with `save`, unless it was changed meanwhile (`now` reads what is kept).
 */
export async function signIn(stored: string, pw: string, now: () => string | undefined, save: (hash: string) => void): Promise<string> {
  if (!await checkPassword(stored, pw)) return '';
  const c = parse(stored)!.cost;
  if (c.N * c.r * c.p >= COST.N * COST.r * COST.p) return stored;
  const hash = await hashPassword(pw);
  if (now() !== stored) return stored;
  save(hash);
  return now() ?? hash;
}

/** Counts wrong passwords and says when it is enough. One for each program is right: all its logins share it. */
export class LoginLimit {
  private m = new Map<string, { n: number; at: number }>();
  /** `max` wrong ones, then `ms` without any try. */
  constructor(readonly max = 5, readonly ms = 600_000) {}

  /**
   * What to count by: the address. People who come through the node on this computer, or on the radio, all have the
   * same one, so there the callsign counts too; one of them must not lock out the others.
   * `addr` is the address with its port: taking the port off twice would cut the end off an IPv6 address.
   */
  static key(addr: string, call: string, telnet = true): string {
    const ip = hostOf(addr);
    return telnet && ip && !/^127\.|^::1$/.test(ip) ? ip : `${ip}|${call.toUpperCase()}`;
  }
  /** Is this one locked out now? */
  blocked(key: string): boolean {
    const e = this.m.get(key);
    if (!e) return false;
    if (e.at + this.ms < Date.now()) { this.m.delete(key); return false; }
    return e.n >= this.max;
  }
  /** A wrong password. */
  fail(key: string) {
    if (this.m.size > 5000) for (const k of [...this.m.keys()]) this.blocked(k);   // takes out what is over
    this.m.set(key, { n: (this.blocked(key) ? this.max : this.m.get(key)?.n ?? 0) + 1, at: Date.now() });
  }
  /** The right one: start again. */
  ok(key: string) { this.m.delete(key); }
}

/** What someone reads who is locked out. */
export const LOCKED_OUT = 'Too many wrong passwords. Please try again in 10 minutes.';

/** The address without its port and without the IPv6 form of an IPv4 address. */
export const hostOf = (addr: string) => String(addr ?? '').replace(/:\d+$/, '').replace(/^::ffff:/i, '');

// ------------------------------------------------------------ secrets in the settings

const COVER = '••••••••';
const byValue = new Map<string, string>(), byToken = new Map<string, string>();

/** A cover for this secret. It is good until the program stops, wherever in the settings it comes back. */
function cover(v: string): string {
  let t = byValue.get(v);
  if (!t) { t = `${COVER}${crypto.randomBytes(6).toString('hex')}`; byValue.set(v, t); byToken.set(t, v); }
  return t;
}

/** Things to send in a login script that are no secret: our call, a callsign, "C NODE", the name of a program. */
const PLAIN = /^(\$[A-Z]|[A-Z0-9]{1,2}\d[A-Z]{1,4}(-\d{1,2})?|(c|connect)\s+\S.*|chat|bbs|dx|dxc|cluster|node|bye|quit|b|y|n|yes|no|\*\*\* .*|\*rtl)$/i;

/**
 * A copy of the settings for the browser, with a cover over every password: the fields in `keys`, and in login scripts
 * (steps with "expect" and "send") all that is not surely harmless. uncover() puts them back.
 */
export function coverSecrets<T>(cfg: T, keys: string[] = ['password']): T {
  /** One value; `prompt` is what the script waited for last. */
  const walk = (x: any): any => {
    if (Array.isArray(x)) {
      let prompt = '';
      return x.map(s => {
        if (!s || typeof s !== 'object' || (typeof s.send !== 'string' && typeof s.expect !== 'string')) return walk(s);
        if (s.expect) prompt = String(s.expect);
        if (!s.send) return { ...s };
        const secret = /pass|pwd|secret/i.test(prompt) || !PLAIN.test(String(s.send).trim());
        prompt = '';
        return { ...s, send: secret ? cover(String(s.send)) : s.send };
      });
    }
    if (!x || typeof x !== 'object') return x;
    return Object.fromEntries(Object.entries(x).map(([k, v]) =>
      [k, keys.includes(k) && typeof v === 'string' && v && !v.startsWith(COVER) ? cover(v) : walk(v)]));
  };
  return walk(cfg);
}

/** The settings from the browser with the covers taken off. An unknown cover (from before a restart) is an error. */
export function uncoverSecrets<T>(cfg: T): T {
  if (Array.isArray(cfg)) return cfg.map(uncoverSecrets) as T;
  if (cfg && typeof cfg === 'object') return Object.fromEntries(Object.entries(cfg).map(([k, v]) => [k, uncoverSecrets(v)])) as T;
  if (typeof cfg !== 'string' || !cfg.startsWith(COVER) || cfg === COVER) return cfg;
  const v = byToken.get(cfg);
  if (v === undefined) throw new StaleSettings();
  return v as T;
}

/** The page is older than the program: its covers mean nothing any more. */
export class StaleSettings extends Error {
  constructor() { super('A covered password (••••) was changed by hand, or this page is from before a restart. Load the page again; to change a password, type the whole new one.'); }
}
