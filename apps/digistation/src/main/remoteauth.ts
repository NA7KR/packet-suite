/**
 * File Name remoteauth.ts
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
 * Part of : Main process – Web and remote access
 * Purpose : Who may connect from away: password, devices and codes.
 *
 * Who may connect from away (remote.ts): the password, the devices let in, the code for a new one and the backup codes.
 * Everything is checked here at the station; the introduction server never gets the password, and only passes on the rest.
 *
 * The password (as SCRAM, RFC 5802, with SHA-256): the station keeps SHA-256(K) where K comes from the password. It sends a salt
 * and a number used once; the device answers K xor HMAC(SHA-256(K), that number). Whoever listens, the server too, can't use
 * the answer again or get the password from it, and what is stored here doesn't let anyone sign in.
 */
import { createHash, createHmac, pbkdf2Sync, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { RemoteDevice } from '../shared/types';

export const ITERATIONS = 600_000;
export const LABEL = 'DigiStation Remote';
const sha = (s: string | Buffer) => createHash('sha256').update(s).digest();
const hmac = (k: Buffer, s: string) => createHmac('sha256', k).update(s).digest();
const xor = (a: Buffer, b: Buffer) => Buffer.from(a.map((x, i) => x ^ b[i]));

/** What is kept of the password; it cannot be used to sign in. */
export interface StoredPassword { salt: string; iterations: number; stored: string }
/** Makes what is stored from a new password. */
export function makePassword(pass: string, iterations = ITERATIONS): StoredPassword {
  const salt = randomBytes(16);
  return { salt: salt.toString('hex'), iterations, stored: sha(hmac(pbkdf2Sync(pass.normalize('NFKC'), salt, iterations, 32, 'sha256'), LABEL)).toString('hex') };
}
/** What a device answers (the page does the same in the browser); here for the tests. */
export function prove(pass: string, salt: string, iterations: number, nonce: string): string {
  const k = hmac(pbkdf2Sync(pass.normalize('NFKC'), Buffer.from(salt, 'hex'), iterations, 32, 'sha256'), LABEL);
  return xor(k, hmac(sha(k), nonce)).toString('hex');
}
/** Checks a device's answer to `nonce`, in constant time. */
export function proofOk(p: StoredPassword, nonce: string, proof: unknown): boolean {
  if (typeof proof !== 'string' || !/^[0-9a-f]{64}$/.test(proof)) return false;
  const stored = Buffer.from(p.stored, 'hex');
  return timingSafeEqual(sha(xor(Buffer.from(proof, 'hex'), hmac(stored, nonce))), stored);
}

/** A device as stored, with the hash of its pass. */
interface Kept extends RemoteDevice { pass: string }
/** The file's contents; backup codes as hashes. */
interface File { devices: Kept[]; backup: string[] }
const CODE_MS = 15 * 60_000, MAX_DEVICES = 50, FAILS = 5, FAIL_MS = 10 * 60_000;
const clean = (s: unknown) => String(s ?? '').replace(/[^\p{L}\p{N} .,:()·/-]/gu, '').trim().slice(0, 40) || 'A device';
const same = (a: string, b: string) => timingSafeEqual(sha(a), sha(b));

/** The devices let in, kept in a file of hashes. */
export class Gate {
  private f: File = { devices: [], backup: [] };
  private fails: number[] = [];
  code = ''; codeEnds = 0;

  constructor(private file: string, private now = () => Date.now()) {
    try { const f = JSON.parse(fs.readFileSync(file, 'utf8')) as File; this.f = { devices: f.devices ?? [], backup: f.backup ?? [] }; } catch { /* none yet */ }
  }
  /** Writes the file, readable by the owner only. Tries again if a virus scanner holds it. */
  private save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const text = JSON.stringify(this.f, null, 1), tmp = this.file + '.tmp';
    // On Windows a virus scanner may hold a file that was just written: that passes in a moment, and must not keep anybody out
    for (let i = 0; i < 10; i++) {
      try { fs.writeFileSync(tmp, text, { mode: 0o600 }); fs.renameSync(tmp, this.file); return; } catch { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20); }
    }
    try { fs.writeFileSync(this.file, text, { mode: 0o600 }); } catch { setTimeout(() => this.save(), 2000).unref(); }
  }

  /** The code for a new device: it works once, for 15 minutes. */
  freshCode() {
    if (!this.code || this.now() >= this.codeEnds) { this.code = String(randomInt(1e8)).padStart(8, '0'); this.codeEnds = this.now() + CODE_MS; }
    return this.code;
  }
  /** No code is shown any more: the last one stops working. */
  endCode() { this.code = ''; this.codeEnds = 0; }

  /** Too many wrong codes and passwords: nothing new is let in for a while (devices already let in are not held up). */
  locked() { this.fails = this.fails.filter(t => this.now() - t < FAIL_MS); return this.fails.length >= FAILS; }
  /** Notes a wrong password or code; too many lock the gate (locked). */
  failed() { this.fails.push(this.now()); }

  /** Whether this is the code shown in Settings. It works once. */
  byCode(code: string) {
    if (!this.code || this.now() >= this.codeEnds || !same(code, this.code)) return false;
    this.endCode();
    return true;
  }
  /** The device this pass belongs to. */
  byPass(pass: string): string | undefined {
    const h = sha(pass).toString('hex'), d = pass ? this.f.devices.find(x => same(x.pass, h)) : undefined;
    if (!d) return undefined;
    d.last = this.now();
    this.save();
    return d.id;
  }
  /** A device is let in for good: its id, and the pass it keeps. */
  add(name: unknown): { id: string; pass: string } {
    const pass = randomBytes(24).toString('base64url'), id = randomBytes(6).toString('hex');
    this.f.devices = [...this.f.devices, { id, name: clean(name), added: this.now(), last: this.now(), pass: sha(pass).toString('hex') }].slice(-MAX_DEVICES);
    this.save();
    return { id, pass };
  }
  /** Takes a device off the list; its pass is worthless from then on. */
  remove(id: string) { this.f.devices = this.f.devices.filter(d => d.id !== id); this.save(); }
  /** The devices, without their passes. */
  list(): RemoteDevice[] { return this.f.devices.map(({ pass, ...d }) => d); }

  /** New backup codes (the old ones stop working); shown once, kept as hashes. */
  newBackup(): string[] {
    const codes = Array.from({ length: 8 }, () => Array.from({ length: 10 }, () => 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'[randomInt(32)]).join(''));
    this.f.backup = codes.map(c => sha(c).toString('hex'));
    this.save();
    return codes.map(c => `${c.slice(0, 5)}-${c.slice(5)}`);
  }
  /** Backup codes not used yet. */
  backupLeft() { return this.f.backup.length; }
  /** Whether this is a backup code. Each works once. */
  useBackup(code: unknown): boolean {
    const h = sha(String(code ?? '').toUpperCase().replace(/[^A-Z2-9]/g, '')).toString('hex'), i = this.f.backup.findIndex(x => same(x, h));
    if (i < 0) return false;
    this.f.backup.splice(i, 1);
    this.save();
    return true;
  }
}
export const deviceName = clean;
