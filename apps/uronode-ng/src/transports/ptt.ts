/**
 * File Name ptt.ts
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
 */
/*
 * Part of : Rig control
 * Purpose : Keys and tunes a radio through HRD Rig Control or Hamlib rigctld.
 *
 * Keying a radio for a modem that doesn't key it itself. VARA HF has no CAT or
 * COM-port PTT of its own (only EA5HVK's RA-Board): it says "PTT ON" / "PTT OFF"
 * and the controlling program keys the radio. These do that over the network:
 *
 *   HRD      Ham Radio Deluxe Rig Control's TCP interface (port 7809, v5 framing),
 *            the same commands WSJT-X sends: "set button-select TX 1".
 *   rigctld  Hamlib's rigctld (port 4532): "T 1" / "T 0".
 *
 * One connection is kept open (keying has to be quick) and reopened when it drops.
 */
import fs from 'node:fs';
import net from 'node:net';
import { bus } from '../bus';

/** How a radio is reached; 'none' = the node does not touch it. */
export type PttKind = 'none' | 'hrd' | 'rigctld';

/**
 * A radio the node can key and tune. set() never throws: a failure is logged. setFreq() and setMode() do throw,
 * because a call must not go out on a wrong frequency.
 */
export interface Ptt {
  readonly kind: PttKind;
  up: boolean;
  /** what it's connected to, for the Ports page */
  detail(): string;
  start(): void;
  /** Let go of the radio. One that may still transmit is unkeyed first; radiosReleased() tells when that is done. */
  stop(): void;
  set(on: boolean): Promise<void>;
  /** Tune the radio (Radios page: channel schedule). Rejects when it can't. */
  setFreq(hz: number): Promise<void>;
  /** Set the radio's mode by name (rigctld: USB, PKTUSB, ...; HRD: not supported). */
  setMode(mode: string): Promise<void>;
}

/** Runs request/reply exchanges on one socket in order. */
class Queue {
  private chain: Promise<unknown> = Promise.resolve();
  /** Run `f` after everything asked for earlier, also when an earlier one failed. */
  run<T>(f: () => Promise<T>): Promise<T> {
    const p = this.chain.then(f, f);
    this.chain = p.catch(() => undefined);
    return p;
  }
}

/** How long to wait between tries to connect: normally, and while the radio may still be transmitting. */
const RETRY_MS = 15_000, RETRY_KEYED_MS = 1000;
/** How long stop() goes on trying to unkey a radio that cannot be reached. */
const LET_GO_MS = 10_000;
/** The radios that stop() still has to unkey. */
const leaving = new Set<Promise<void>>();

/** Resolves when every stopped rig control has unkeyed its radio, or has given up after 10 s. Wait for it before the program ends. */
export async function radiosReleased(): Promise<void> { while (leaving.size) await Promise.all(leaving); }

/** A radio that may be transmitting: where its rig control is, and which connection sees to it (none after a restart). */
interface Keyed { kind: PttKind; host: string; port: number; owner: object | null }
/** Every radio that was keyed and has not been unkeyed for certain. The same list is in `keyedFile`, for after a crash. */
const keyed = new Map<string, Keyed>();
let keyedFile = '', fileFailed = false;

/** Write the list. Not being able to must never keep the radio from being keyed or unkeyed. */
function saveKeyed() {
  if (!keyedFile) return;
  try {
    if (!keyed.size) { fs.rmSync(keyedFile, { force: true }); return; }
    // written next to it and then renamed: a crash halfway must not leave half a list
    fs.writeFileSync(keyedFile + '.tmp', JSON.stringify([...keyed.values()].map(({ kind, host, port }) => ({ kind, host, port }))));
    fs.renameSync(keyedFile + '.tmp', keyedFile);
  } catch (e) {
    if (!fileFailed) bus.warn('ptt', `cannot write ${keyedFile} (${(e as Error).message}): after a crash the node will not know that the radio was keyed`);
    fileFailed = true;
  }
}

/**
 * Keep the list of keyed radios in this file, and read what the last run left there. Call it before the ports start:
 * a port with the same rig control then sends PTT OFF before anything else.
 */
export function rememberKeyed(file: string) {
  keyedFile = file;
  fileFailed = false;
  try {
    for (const k of JSON.parse(fs.readFileSync(file, 'utf8')) as Keyed[]) {
      if ((k.kind !== 'hrd' && k.kind !== 'rigctld') || typeof k.host !== 'string' || !Number.isInteger(k.port)) continue;
      const id = `${k.kind} ${k.host}:${k.port}`;
      if (!keyed.has(id)) keyed.set(id, { kind: k.kind, host: k.host, port: k.port, owner: null });
    }
  } catch { /* no file: nothing was keyed */ }
}

/** Unkey the radios on the list that no port sees to, because the port was changed or switched off. Tries for 10 s. */
export function unkeyLeftRadios() {
  for (const k of [...keyed.values()]) {
    if (k.owner) continue;
    const p = makePtt('left keyed', k.kind, k.host, k.port);
    p?.start();
    p?.stop();
  }
}

/**
 * What HRD and rigctld have in common: one connection kept open, tried again every 15 s, one question at a time. `up`
 * only after hello() has worked.
 *
 * Safety: once PTT ON was sent, the radio counts as transmitting until the program has confirmed a PTT OFF
 * (`mustUnkey`). If the connection is lost in between, the next one begins with PTT OFF. The same goes for the next run of
 * the node: `keyed` is also on disk. Do not weaken this: nothing else takes the radio off the air then.
 */
abstract class TcpPtt implements Ptt {
  abstract readonly kind: PttKind;
  up = false;
  /** PTT ON was sent and no PTT OFF has been confirmed since: the radio may be transmitting */
  protected mustUnkey = false;
  /** counts the PTT ONs, so that an earlier PTT OFF does not clear `mustUnkey` for a later one */
  private keyings = 0;
  /** the user was told that the radio may still be transmitting */
  private told = false;
  protected sock: net.Socket | null = null;
  protected q = new Queue();
  /** who waits for the next reply */
  private waiting: { reply: (r: string) => void; fail: (e: Error) => void } | null = null;
  private stopped = true;
  /** stop() was called, but the radio has to be unkeyed first; called when that is over */
  private letGo: (() => void) | null = null;
  private retry: NodeJS.Timeout | null = null;
  private warned = false;

  constructor(protected who: string, protected host: string, protected port: number, protected role = 'keying') {}

  /** Which program, where, and whether it answers. */
  detail() { return `${this.kind === 'hrd' ? 'HRD' : 'rigctld'} ${this.host}:${this.port}${this.up ? '' : this.mustUnkey ? ' (not connected: the radio may still be transmitting)' : ' (not connected)'}`; }

  /** Connect, and keep connecting. A radio that was left keyed is unkeyed first, unless another connection sees to it. */
  start() {
    this.stopped = false;
    const left = keyed.get(this.id());
    if (left && !left.owner) {
      left.owner = this;
      this.mustUnkey = true;
      this.tell('the radio was keyed when the node ended or gave up');
    }
    this.open();
  }

  /** This rig control in the list of keyed radios. */
  private id() { return `${this.kind} ${this.host}:${this.port}`; }

  /**
   * Let go of the radio. When it may still be transmitting, that is put right first, for at most 10 s; the caller does
   * not have to wait, but the program must not end before radiosReleased().
   */
  stop() {
    if (this.stopped || this.letGo) return;
    if (!this.mustUnkey) { this.close(); return; }
    leaving.add(this.unkeyThenClose());
  }

  /** The end of stop() for a radio that may be keyed: go on until PTT OFF is confirmed, or give up. */
  private unkeyThenClose(): Promise<void> {
    const p = new Promise<void>(resolve => {
      const giveUp = setTimeout(() => {
        bus.error('ptt', `${this.who}: ${this.kind} at ${this.host}:${this.port} did not answer for ${LET_GO_MS / 1000} s: check the radio, it may still be transmitting`);
        this.letGo?.();
      }, LET_GO_MS);
      this.letGo = () => { clearTimeout(giveUp); this.letGo = null; this.close(); leaving.delete(p); resolve(); };
    });
    if (this.up) void this.set(false);
    return p;
  }

  /** Hang up and stay away. */
  private close() {
    this.stopped = true;
    if (this.retry) clearTimeout(this.retry);
    this.retry = null;
    this.sock?.destroy();
    this.sock = null;
    this.up = false;
    // gave up: the next connection to this radio has to do it
    const left = keyed.get(this.id());
    if (left?.owner === this) left.owner = null;
    this.waiting?.fail(new Error('stopped'));
  }

  /** Bytes from the program: put them together into replies. */
  protected abstract onData(d: Buffer): void;
  /** First questions on a new connection; if this fails the connection is dropped. */
  protected abstract hello(): Promise<void>;
  /** Transmit on or off. Throws when the program does not say OK. */
  protected abstract key(on: boolean): Promise<void>;
  /** Set the dial frequency. Throws when the program does not say OK. */
  protected abstract freq(hz: number): Promise<void>;
  /** Set the mode. Throws when that did not work. */
  protected abstract mode(mode: string): Promise<void>;

  /** Tune, in whole Hz. */
  async setFreq(hz: number) {
    if (!this.up) throw new Error(`${this.detail()}`);
    await this.freq(Math.round(hz));
  }

  /** Set the mode by the program's own name for it. */
  async setMode(mode: string) {
    if (!this.up) throw new Error(`${this.detail()}`);
    await this.mode(mode);
  }

  /**
   * One command and its reply, at most 3 s. Replies carry nothing that says which command they are for. When one is
   * late, the next command would take it for its own, and the radio would be thought to be on a frequency, or off the
   * air, when it is not yet. So after a missing reply start over on a new connection. A command that waited its turn
   * is not sent on a later connection than the one it was meant for.
   */
  protected ask(data: string | Buffer, what: string): Promise<string> {
    const s = this.sock;
    return this.q.run(() => new Promise<string>((resolve, reject) => {
      if (!s || s !== this.sock || s.destroyed) { reject(new Error('not connected')); return; }
      const t = setTimeout(() => {
        this.waiting = null;
        this.up = false;
        s.destroy();
        reject(new Error(`${this.kind === 'hrd' ? 'HRD' : 'rigctld'} did not answer "${what}"`));
      }, 3000);
      this.waiting = {
        reply: r => { clearTimeout(t); this.waiting = null; resolve(r); },
        fail: e => { clearTimeout(t); this.waiting = null; reject(e); },
      };
      s.write(data);
    }));
  }

  /** A whole reply came in: it is for the command that waits. */
  protected replied(text: string) { this.waiting?.reply(text); }

  /** PTT OFF. `mustUnkey` is only cleared when the program says that it worked, and nothing was keyed meanwhile. */
  private async unkey() {
    const n = this.keyings;
    await this.key(false);
    if (n !== this.keyings) return;
    this.mustUnkey = false;
    if (keyed.delete(this.id())) saveKeyed();
    if (this.told) bus.info('ptt', `${this.who}: the radio is back to receive`);
    this.told = false;
    this.letGo?.();
  }

  /** Say once that the radio may be left transmitting. */
  private tell(why: string) {
    if (this.told) return;
    this.told = true;
    bus.error('ptt', `${this.who}: ${why}: the radio may still be transmitting; it is unkeyed as soon as ${this.kind === 'hrd' ? 'HRD' : 'rigctld'} answers`);
  }

  /** One connection. The first failure is logged, the following ones are not, until it has worked again. */
  private open() {
    if (this.stopped || this.sock) return;
    const s = net.connect({ host: this.host, port: this.port });
    this.sock = s;
    s.setNoDelay(true);
    // a computer that is off gives no answer at all; don't wait minutes for it with a keyed radio
    const slow = this.mustUnkey ? setTimeout(() => s.destroy(), 5000) : null;
    s.on('data', d => { if (this.sock === s) this.onData(d); });
    s.on('connect', () => {
      if (slow) clearTimeout(slow);
      this.hello().then(async () => {
        // before anything else: a radio that was keyed when the last connection was lost
        if (this.mustUnkey) await this.unkey();
        if (this.sock !== s) return; // stopped meanwhile
        this.up = true;
        this.warned = false;
        bus.info('ptt', `${this.who}: ${this.role} through ${this.detail()}`);
        bus.emit('ports:changed');
      }).catch(e => {
        if (!this.told) bus.warn('ptt', `${this.who}: ${this.kind}: ${(e as Error).message}`); // told: tried every second
        s.destroy();
      });
    });
    s.on('error', e => {
      if (!this.warned) bus.warn('ptt', `${this.who}: cannot reach ${this.kind === 'hrd' ? 'HRD' : 'rigctld'} at ${this.host}:${this.port} (${(e as NodeJS.ErrnoException).code ?? e.message}); ${this.role === 'keying' ? "the radio can't be keyed" : 'the radio is not tuned'} until it answers`);
      this.warned = true;
    });
    s.on('close', () => {
      if (slow) clearTimeout(slow);
      if (this.sock !== s) return;
      this.sock = null;
      if (this.up) bus.warn('ptt', `${this.who}: lost ${this.detail()}`);
      this.up = false;
      this.waiting?.fail(new Error('connection lost'));
      if (this.mustUnkey) this.tell(`${this.kind === 'hrd' ? 'HRD' : 'rigctld'} was lost with the radio keyed`);
      bus.emit('ports:changed');
      if (!this.stopped) this.retry = setTimeout(() => this.open(), this.mustUnkey ? RETRY_KEYED_MS : RETRY_MS);
    });
  }

  /**
   * Key or unkey. PTT ON is lost when there is no connection. PTT OFF is never lost: when it cannot be sent, is refused
   * or gets no answer, it is the first thing on the next connection.
   */
  async set(on: boolean) {
    if (on) {
      if (!this.up || this.letGo) { bus.warn('ptt', `${this.who}: PTT ON but ${this.detail()}: the radio is not keyed`); return; }
      this.mustUnkey = true;
      this.keyings++;
      // on disk before the radio is on the air
      const known = keyed.has(this.id());
      keyed.set(this.id(), { kind: this.kind, host: this.host, port: this.port, owner: this });
      if (!known) saveKeyed();
    } else if (!this.up) return; // open() does it
    try { await (on ? this.key(true) : this.unkey()); }
    catch (e) {
      if (this.stopped) return; // hung up on purpose, after the radio was unkeyed
      bus.error('ptt', `${this.who}: PTT ${on ? 'ON' : 'OFF'} failed: ${(e as Error).message}`);
      if (!on) { this.up = false; this.sock?.destroy(); }
    }
  }
}

// ---------------------------------------------------------------- HRD

const HRD_MAGIC1 = 0x1234abcd, HRD_MAGIC2 = 0xabcd1234;

/** A command as HRD v5 wants it: length, two fixed numbers, 0, then the text in UTF-16 with a 0 at the end. */
export function hrdFrame(text: string): Buffer {
  const payload = Buffer.from(text + '\0', 'utf16le');
  const h = Buffer.alloc(16);
  h.writeUInt32LE(16 + payload.length, 0);
  h.writeUInt32LE(HRD_MAGIC1, 4);
  h.writeUInt32LE(HRD_MAGIC2, 8);
  h.writeUInt32LE(0, 12);
  return Buffer.concat([h, payload]);
}

/** Pulls one complete reply out of the byte stream. */
export function hrdUnframe(buf: Buffer): { text: string; rest: Buffer } | null {
  if (buf.length < 16) return null;
  const size = buf.readUInt32LE(0);
  if (size < 16 || size > 1 << 20) throw new Error('HRD: bad reply');
  if (buf.length < size) return null;
  return { text: buf.subarray(16, size).toString('utf16le').replace(/\0+$/, '').trim(), rest: buf.subarray(size) };
}

/** Ham Radio Deluxe. The commands are those WSJT-X uses; each carries the "context" (the radio) HRD gave us. */
export class HrdPtt extends TcpPtt {
  readonly kind = 'hrd' as const;
  private rx: Buffer = Buffer.alloc(0);
  private ctx = '';
  private txButton = 'TX';
  radio = '';

  /**
   * Whole replies go to whoever is waiting. After a damaged one we no longer know where the next begins, so the
   * connection is dropped.
   */
  protected onData(d: Buffer) {
    this.rx = Buffer.concat([this.rx, d]);
    try {
      for (let m = hrdUnframe(this.rx); m; m = hrdUnframe(this.rx)) {
        this.rx = m.rest;
        this.replied(m.text);
      }
    } catch { this.rx = Buffer.alloc(0); this.sock?.destroy(); }
  }

  /** One command and its reply. */
  private cmd(text: string, withContext = true): Promise<string> { return this.ask(hrdFrame(withContext ? this.ctx + text : text), text); }

  /** Find the radio and its TX button. Radios with separate data transmit have "TX (Alt)" or "TX (Data)" instead of "TX". */
  protected async hello() {
    this.rx = Buffer.alloc(0);
    this.ctx = `[${await this.cmd('get context', false)}] `;
    this.radio = await this.cmd('get radio');
    const buttons = (await this.cmd('get buttons')).split(',').map(b => b.trim());
    this.txButton = buttons.find(b => /^TX$/i.test(b)) ?? buttons.find(b => /^TX~(Alt|Data)$/i.test(b)) ?? 'TX';
  }

  /** Also names the radio. */
  override detail() { return `${super.detail()}${this.radio ? ' · ' + this.radio : ''}`; }

  /** Press or release the TX button. */
  protected async key(on: boolean) {
    const r = await this.cmd(`set button-select ${this.txButton.replace(/ /g, '~')} ${on ? 1 : 0}`);
    if (r.toUpperCase() !== 'OK') throw new Error(`HRD answered "${r || 'nothing'}"`);
  }

  /** the command WSJT-X tunes with */
  protected async freq(hz: number) {
    const r = await this.cmd(`set frequency-hz ${hz}`);
    if (r.toUpperCase() !== 'OK') throw new Error(`HRD answered "${r || 'nothing'}"`);
  }

  /** HRD's mode names differ per radio, so this is refused. */
  protected async mode(_mode: string) { throw new Error('HRD: set the mode on the radio (only rigctld can set it from here)'); }
}

// ---------------------------------------------------------------- Hamlib rigctld

/** Hamlib's rigctld: a line of text each way. "RPRT 0" means that it worked. */
export class RigctldPtt extends TcpPtt {
  readonly kind = 'rigctld' as const;
  private buf = '';

  /** Each whole line goes to whoever is waiting. */
  protected onData(d: Buffer) {
    this.buf += d.toString('latin1');
    let i: number;
    while ((i = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, i).trim();
      this.buf = this.buf.slice(i + 1);
      this.replied(line);
    }
  }

  /** One command and the first line of its reply. */
  private cmd(text: string): Promise<string> { return this.ask(text + '\n', text); }

  /** Ask for the PTT state: it proves that rigctld reaches the radio. */
  protected async hello() { this.buf = ''; await this.cmd('t'); }

  /** "T 1" and "T 0". */
  protected async key(on: boolean) {
    const r = await this.cmd(`T ${on ? 1 : 0}`);
    if (r !== 'RPRT 0') throw new Error(`rigctld answered "${r}"`);
  }

  /** "F" and the frequency in Hz. */
  protected async freq(hz: number) {
    const r = await this.cmd(`F ${hz}`);
    if (r !== 'RPRT 0') throw new Error(`rigctld answered "${r}"`);
  }

  /** passband 0 = the radio's default for the mode */
  protected async mode(mode: string) {
    const r = await this.cmd(`M ${mode.trim().toUpperCase()} 0`);
    if (r !== 'RPRT 0') throw new Error(`rigctld answered "${r}"`);
  }
}

/**
 * The rig control for these settings with its usual port number, or null when there is none. `who` and `role` are for
 * the log.
 */
export function makePtt(who: string, kind: PttKind | undefined, host: string | undefined, port: number | undefined, role = 'keying'): Ptt | null {
  if (kind === 'hrd') return new HrdPtt(who, host || '127.0.0.1', port || 7809, role);
  if (kind === 'rigctld') return new RigctldPtt(who, host || '127.0.0.1', port || 4532, role);
  return null;
}
