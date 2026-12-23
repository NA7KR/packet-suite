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

/** No reply in time. */
class NoAnswer extends Error {}

/**
 * What HRD and rigctld have in common: one connection kept open, tried again every 15 s, one question at a time. `up`
 * only after hello() has worked.
 */
abstract class TcpPtt implements Ptt {
  abstract readonly kind: PttKind;
  up = false;
  protected sock: net.Socket | null = null;
  protected q = new Queue();
  private stopped = true;
  private retry: NodeJS.Timeout | null = null;
  private warned = false;

  constructor(protected who: string, protected host: string, protected port: number, protected role = 'keying') {}

  /** Which program, where, and whether it answers. */
  detail() { return `${this.kind === 'hrd' ? 'HRD' : 'rigctld'} ${this.host}:${this.port}${this.up ? '' : ' (not connected)'}`; }

  /** Connect, and keep connecting. */
  start() { this.stopped = false; this.open(); }

  /** Let go of the radio. This does not unkey it: the caller sends set(false) first. */
  stop() {
    this.stopped = true;
    if (this.retry) clearTimeout(this.retry);
    this.sock?.destroy();
    this.sock = null;
    this.up = false;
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
    await this.answered(this.freq(Math.round(hz)));
  }

  /** Set the mode by the program's own name for it. */
  async setMode(mode: string) {
    if (!this.up) throw new Error(`${this.detail()}`);
    await this.answered(this.mode(mode));
  }

  /**
   * Replies carry nothing that says which command they are for. When one is late, the next command
   * would take it for its own and the radio would be thought to be on a frequency it is not on yet.
   * So after a missing reply start over on a new connection.
   */
  private async answered(p: Promise<void>) {
    try { await p; }
    catch (e) { if (e instanceof NoAnswer) { this.up = false; this.sock?.destroy(); } throw e; }
  }

  /** One connection. The first failure is logged, the following ones are not, until it has worked again. */
  private open() {
    if (this.stopped || this.sock) return;
    const s = net.connect({ host: this.host, port: this.port });
    this.sock = s;
    s.setNoDelay(true);
    s.on('data', d => this.onData(d));
    s.on('connect', () => {
      this.hello().then(() => {
        this.up = true;
        this.warned = false;
        bus.info('ptt', `${this.who}: ${this.role} through ${this.detail()}`);
        bus.emit('ports:changed');
      }).catch(e => { bus.warn('ptt', `${this.who}: ${this.kind}: ${(e as Error).message}`); s.destroy(); });
    });
    s.on('error', e => {
      if (!this.warned) bus.warn('ptt', `${this.who}: cannot reach ${this.kind === 'hrd' ? 'HRD' : 'rigctld'} at ${this.host}:${this.port} (${(e as NodeJS.ErrnoException).code ?? e.message}); ${this.role === 'keying' ? "the radio can't be keyed" : 'the radio is not tuned'} until it answers`);
      this.warned = true;
    });
    s.on('close', () => {
      if (this.sock !== s) return;
      this.sock = null;
      if (this.up) bus.warn('ptt', `${this.who}: lost ${this.detail()}`);
      this.up = false;
      bus.emit('ports:changed');
      if (!this.stopped) this.retry = setTimeout(() => this.open(), 15_000);
    });
  }

  /**
   * Key or unkey. When it is not connected nothing can be sent, in either direction. A PTT OFF that fails drops the
   * connection.
   */
  async set(on: boolean) {
    if (!this.up) { if (on) bus.warn('ptt', `${this.who}: PTT ON but ${this.detail()}: the radio is not keyed`); return; }
    try { await this.key(on); }
    catch (e) { bus.error('ptt', `${this.who}: PTT ${on ? 'ON' : 'OFF'} failed: ${(e as Error).message}`); if (!on) this.sock?.destroy(); }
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
  private waiting: ((t: string) => void) | null = null;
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
        const w = this.waiting; this.waiting = null;
        w?.(m.text);
      }
    } catch { this.rx = Buffer.alloc(0); this.sock?.destroy(); }
  }

  /** One command and its reply, at most 3 s. */
  private cmd(text: string, withContext = true): Promise<string> {
    return this.q.run(() => new Promise<string>((resolve, reject) => {
      if (!this.sock) { reject(new Error('HRD not connected')); return; }
      const t = setTimeout(() => { this.waiting = null; reject(new NoAnswer(`HRD did not answer "${text}"`)); }, 3000);
      this.waiting = r => { clearTimeout(t); resolve(r); };
      this.sock.write(hrdFrame(withContext ? this.ctx + text : text));
    }));
  }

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
  private waiting: ((line: string) => void) | null = null;

  /** Each whole line goes to whoever is waiting. */
  protected onData(d: Buffer) {
    this.buf += d.toString('latin1');
    let i: number;
    while ((i = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, i).trim();
      this.buf = this.buf.slice(i + 1);
      const w = this.waiting; this.waiting = null;
      w?.(line);
    }
  }

  /** One command and the first line of its reply, at most 3 s. */
  private cmd(text: string): Promise<string> {
    return this.q.run(() => new Promise<string>((resolve, reject) => {
      if (!this.sock) { reject(new Error('rigctld not connected')); return; }
      const t = setTimeout(() => { this.waiting = null; reject(new NoAnswer(`rigctld did not answer "${text}"`)); }, 3000);
      this.waiting = r => { clearTimeout(t); resolve(r); };
      this.sock.write(text + '\n');
    }));
  }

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
