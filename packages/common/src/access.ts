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

const scrypt = promisify(crypto.scrypt) as (pw: string, salt: Buffer, len: number) => Promise<Buffer>;

/**
 * Is this the password? `stored` is scrypt$salt$hash, as all the apps keep it. The work (some 40 ms) is done beside the
 * program, so links and other users do not wait for it. Because of that others can get in between: count the try with
 * LoginLimit.fail() before asking, and take it back with ok().
 */
export async function checkPassword(stored: string, pw: string): Promise<boolean> {
  const [kind, salt, hash] = String(stored ?? '').split('$');
  if (kind !== 'scrypt' || !salt || !hash) return false;
  const want = Buffer.from(hash, 'hex');
  return crypto.timingSafeEqual(await scrypt(pw, Buffer.from(salt, 'hex'), want.length), want);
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
