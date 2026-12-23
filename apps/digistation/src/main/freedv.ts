/**
 * File Name freedv.ts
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
 * Part of : Main process – Digital voice
 * Purpose : FreeDV, RADE and M17 through outside programs.
 *
 * FreeDV digital voice through the codec2 and RADE command-line tools, which the user builds or
 * installs (codec2: freedv_rx, freedv_tx; rade_c: rade_rx_iq, rade_tx_iq, lpcnet_demo). DigiStation
 * runs them as pipes and does the audio around them:
 *
 *   receive  radio audio → 8 kHz → freedv_rx MODE - -                          → 8 kHz speech  → speaker
 *                                → rade_rx_iq | lpcnet_demo -fargan-synthesis  → 16 kHz speech → speaker
 *   talk     microphone → freedv_tx MODE - -                       → 8 kHz modem audio → radio, keyed
 *                       → lpcnet_demo -features | rade_tx_iq       → IQ, real part     → radio, keyed
 *
 * RADE's IQ is complex float32 at 8 kHz; real audio goes in as I = sample × 2 / 16384, Q = 0, and
 * comes out as the real part × 16384 (RADE_INT16_SCALE in rade_api.h; the negative-frequency image
 * of real audio is rejected by RADE's correlators, so no Hilbert filter is needed).
 */
import { spawn, type ChildProcess, type SpawnOptions } from 'child_process';
import { EventEmitter } from 'events';
import fs from 'fs';
import path from 'path';
import type { FreeDvMode, FreeDvSettings, FreeDvStatus } from '../shared/types';

export const isRade = (m: FreeDvMode) => m === 'RADE' || m === 'RADE2';
export const isM17 = (m: FreeDvMode) => m === 'M17';
/** speech in and out: 16 kHz for RADE, 8 kHz for the codec2 modes */
export const speechRate = (m: FreeDvMode) => (isRade(m) ? 16000 : 8000);
/** the modem audio on the radio side: 8 kHz, but M17's baseband is 48 kHz */
export const modemRate = (m: FreeDvMode) => (isM17(m) ? 48000 : 8000);

/** what the M17 tools need besides audio */
export interface VoiceOpts { mycall?: string; m17Can?: number; m17Invert?: boolean }
const RADE_SCALE = 16384;

/** The outside programs, by file name without .exe. */
export type FreeDvTool = 'freedv_rx' | 'freedv_tx' | 'rade_rx_iq' | 'rade_tx_iq' | 'lpcnet_demo' | 'm17-mod' | 'm17-demod';
const CODEC2_TOOLS: FreeDvTool[] = ['freedv_rx', 'freedv_tx'];
const RADE_TOOLS: FreeDvTool[] = ['rade_rx_iq', 'rade_tx_iq', 'lpcnet_demo'];
const M17_TOOLS: FreeDvTool[] = ['m17-mod', 'm17-demod'];
export const toolsFor = (m: FreeDvMode): FreeDvTool[] => (isRade(m) ? RADE_TOOLS : isM17(m) ? M17_TOOLS : CODEC2_TOOLS);
/** The programs found, with their full paths. */
export type FreeDvTools = Partial<Record<FreeDvTool, string>>;

/** the tools that come with DigiStation (the Windows installer): folders codec2, rade and m17 in here */
const INCLUDED = process.resourcesPath ? path.join(process.resourcesPath, 'voice') : '';
/** all of them came along, so there is nothing to build or to set */
export const toolsIncluded = () => { const t = findTools({}); return [...CODEC2_TOOLS, ...RADE_TOOLS, ...M17_TOOLS].every(x => t[x]); };

/** the tools in a folder, its build folder (build/src, build/apps) or src, apps or bin; `.exe` on Windows. The folders set come first, then the included ones. */
export function findTools(s: Pick<FreeDvSettings, 'codec2Dir' | 'radeDir' | 'm17Dir'>, exists = (p: string) => fs.existsSync(p), win = process.platform === 'win32', included = INCLUDED): FreeDvTools {
  const out: FreeDvTools = {};
  /** Looks for programs in the folder and the usual build subfolders. The first one found is kept. */
  const look = (dir: string | undefined, tools: FreeDvTool[]) => {
    if (!dir) return;
    for (const t of tools) for (const sub of ['', 'build/src', 'build/apps', 'src', 'apps', 'bin', 'build/bin', 'build']) {
      const p = path.join(dir, sub, win ? `${t}.exe` : t);
      if (!out[t] && exists(p)) out[t] = p;
    }
  };
  look(s.codec2Dir, CODEC2_TOOLS);
  look(s.radeDir, RADE_TOOLS);
  look(s.m17Dir, M17_TOOLS);
  if (included) { look(path.join(included, 'codec2'), CODEC2_TOOLS); look(path.join(included, 'rade'), RADE_TOOLS); look(path.join(included, 'm17'), M17_TOOLS); }
  return out;
}
export const missingTools = (m: FreeDvMode, t: FreeDvTools) => toolsFor(m).filter(x => !t[x]);

// ---------------------------------------------------------------- resampling

/**
 * Any rate to any rate: a windowed-sinc (Blackman) low-pass at 46 % of the lower rate, from a table.
 * Output is in the input's units; the first `taps` output samples are the filter filling.
 */
export class Resampler {
  private buf: Float32Array;
  private t: number;
  private readonly step: number;
  private readonly half: number;
  private readonly table: Float32Array;
  private static readonly RES = 256;

  /** A windowed-sinc filter in a table; when going down in rate it also cuts what would alias. */
  constructor(readonly from: number, readonly to: number, taps = 16) {
    this.step = from / to;
    const down = Math.min(1, to / from);
    const fc = 0.46 * down; // cycles per input sample
    this.half = Math.ceil(taps / down);
    const n = this.half * Resampler.RES;
    this.table = new Float32Array(n + 2);
    for (let i = 0; i <= n + 1; i++) {
      const d = i / Resampler.RES, u = Math.min(1, d / this.half);
      const sinc = d === 0 ? 1 : Math.sin(2 * Math.PI * fc * d) / (2 * Math.PI * fc * d);
      const w = 0.42 + 0.5 * Math.cos(Math.PI * u) + 0.08 * Math.cos(2 * Math.PI * u);
      this.table[i] = 2 * fc * sinc * w;
    }
    this.buf = new Float32Array(this.half);
    this.t = this.half;
  }

  /** The filter's value at distance d, interpolated from the table. */
  private k(d: number): number {
    const x = Math.abs(d) * Resampler.RES, i = Math.floor(x);
    if (i >= this.table.length - 1) return 0;
    return this.table[i] + (this.table[i + 1] - this.table[i]) * (x - i);
  }

  /** Resamples a piece; what is needed for the next one is kept, so pieces join without a gap. */
  push(x: ArrayLike<number>, scale = 1): Float32Array {
    if (this.from === this.to) { const o = new Float32Array(x.length); for (let i = 0; i < x.length; i++) o[i] = x[i] * scale; return o; }
    const b = new Float32Array(this.buf.length + x.length);
    b.set(this.buf);
    for (let i = 0; i < x.length; i++) b[this.buf.length + i] = x[i] * scale;
    const H = this.half, out: number[] = [];
    while (this.t + H < b.length) {
      const c = Math.floor(this.t), frac = this.t - c;
      let s = 0;
      for (let k = -H + 1; k <= H; k++) s += b[c + k] * this.k(k - frac);
      out.push(s);
      this.t += this.step;
    }
    const keep = Math.max(0, Math.floor(this.t) - H);
    this.buf = b.slice(keep);
    this.t -= keep;
    return Float32Array.from(out);
  }
}

/** Rounds and clips to 16 bits. */
const toInt16 = (x: Float32Array) => {
  const o = new Int16Array(x.length);
  for (let i = 0; i < x.length; i++) o[i] = Math.max(-32768, Math.min(32767, Math.round(x[i])));
  return o;
};

// ---------------------------------------------------------------- the tools, as a pipe

/** Starts a program; tests pass their own. */
export type Spawn = (cmd: string, args: string[], opts: SpawnOptions) => ChildProcess;

/** programs piped one into the next; 'data' from the last one's stdout, 'line' from any stderr, 'error' */
class Chain extends EventEmitter {
  private procs: ChildProcess[] = [];
  private stopping = false;
  readonly done: Promise<void>;

  /** Starts the programs, each one's output piped into the next. */
  constructor(steps: [string, string[]][], spawnFn: Spawn = spawn) {
    super();
    let resolve!: () => void;
    this.done = new Promise(r => { resolve = r; });
    steps.forEach(([cmd, args], i) => {
      const name = path.basename(cmd);
      // its own folder: rade_tx_iq reads an optional eoo_tx.f32 from where it runs
      const p = spawnFn(cmd, args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, cwd: path.dirname(cmd) });
      p.on('error', e => { if (!this.stopping) this.emit('error', new Error(`${name}: ${e.message}`)); if (i === steps.length - 1) resolve(); });
      p.stdin?.on('error', () => undefined);
      p.stdout?.on('error', () => undefined);
      let line = '';
      p.stderr?.on('data', (d: Buffer) => {
        line += d.toString('latin1');
        const parts = line.split(/\r?\n|\r/);
        line = parts.pop()!.slice(-4096);
        for (const l of parts) if (l.trim()) this.emit('line', l, i);
      });
      if (i > 0) this.procs[i - 1].stdout?.pipe(p.stdin!);
      p.on('close', (code: number | null) => {
        if (code && !this.stopping) this.emit('error', new Error(`${name} stopped (exit ${code})`));
        if (i === steps.length - 1) resolve();
      });
      this.procs.push(p);
    });
    this.procs[this.procs.length - 1].stdout?.on('data', (d: Buffer) => this.emit('data', d));
  }

  /** Feeds the first program, unless it has ended. */
  write(b: Buffer) { const s = this.procs[0]?.stdin; if (s && !s.destroyed && !s.writableEnded) s.write(b); }

  /** no more input: resolves when the last program has written everything and closed (or after `ms`) */
  end(ms = 15000): Promise<void> {
    this.procs[0]?.stdin?.end();
    return Promise.race([this.done, new Promise<void>(r => setTimeout(r, ms).unref?.())]).then(() => this.kill());
  }

  /** Stops all the programs at once. */
  kill() {
    this.stopping = true;
    for (const p of this.procs) if (p.exitCode === null && !p.killed) p.kill();
  }
}

/** bytes → int16 samples (little-endian), keeping an odd byte for the next chunk */
class Int16Reader {
  private carry: Buffer | null = null;
  /** Bytes to samples. An odd byte at the end is kept: pipes cut anywhere. */
  read(d: Buffer): Int16Array {
    const b = this.carry ? Buffer.concat([this.carry, d]) : d;
    const n = b.length >> 1;
    this.carry = b.length & 1 ? b.subarray(n * 2) : null;
    const o = new Int16Array(n);
    for (let i = 0; i < n; i++) o[i] = b.readInt16LE(i * 2);
    return o;
  }
}

// ---------------------------------------------------------------- receive

/**
 * Radio audio in, speech out. Events: 'speech' (Int16Array, rate), 'sync' ({ sync, snr }) when it
 * changes or at most twice a second, 'error' (Error).
 */
export class FreeDvRx extends EventEmitter {
  private chain: Chain;
  private rs: Resampler | null = null;
  private reader = new Int16Reader();
  private last = { sync: false, snr: NaN, at: 0 };
  private lockAt = 0;

  /** Starts the receiving programs for a mode; throws when one is missing. */
  constructor(readonly mode: FreeDvMode, tools: FreeDvTools, spawnFn?: Spawn, private now = () => Date.now(), opts: VoiceOpts = {}) {
    super();
    const miss = missingTools(mode, tools);
    if (miss.length) throw new Error(`not found: ${miss.join(', ')}`);
    const steps: [string, string[]][] = isRade(mode)
      ? [[tools.rade_rx_iq!, mode === 'RADE2' ? ['--v2', '-v', '2'] : ['-v', '1']], [tools.lpcnet_demo!, ['-fargan-synthesis', '-', '-']]]
      : isM17(mode) ? [[tools['m17-demod']!, ['-l', '-d', ...(opts.m17Invert ? ['-i'] : [])]]]
      : [[tools.freedv_rx!, ['-v', mode, '-', '-']]];
    this.chain = new Chain(steps, spawnFn);
    this.chain.on('data', (d: Buffer) => { const s = this.reader.read(d); if (s.length) this.emit('speech', s, speechRate(mode)); });
    this.chain.on('error', (e: Error) => this.emit('error', e));
    this.chain.on('line', (l: string, i: number) => { if (i === 0) this.statusLine(l); });
  }

  /**
   * freedv_rx -v: "frame: 3  sync: 1  nin: 1280 snr: 38.33 dB …"; rade_rx_iq -v 1 (V1): "82 state:  sync valid: 1 … SNRdB: 35.49";
   * rade_rx_iq --v2 -v 2: "196   91 sync sig: 1 f_off:  0.07 snr:  20.7 dB …";
   * m17-demod -l -d: "dcd: 1, evm: 0.5%, … locked:   true, …" and "SRC: N0CALL, DEST: BROADCAST, …"
   */
  private statusLine(l: string) {
    let sync: boolean, snr: number;
    const src = /\bSRC:\s*([A-Z0-9/-]+)/i.exec(l);
    if (src) this.emit('caller', src[1].toUpperCase());
    const m = /\blocked:\s*(true|false)\b/.exec(l);
    const c = /\bsync:\s*(\d)\b.*?\bsnr:\s*(-?[\d.]+)/.exec(l);
    const r = /\bstate:\s*(\w+).*?\bSNRdB:\s*(-?[\d.]+)/.exec(l) ?? /\b(\w+)\s+sig:\s*\d.*?\bsnr:\s*(-?[\d.]+)/.exec(l);
    if (m) { sync = m[1] === 'true'; snr = NaN; }
    else if (c) { sync = c[1] !== '0'; snr = Number(c[2]); }
    else if (r) { sync = r[1] === 'sync'; snr = Number(r[2]); }
    else return;
    const t = this.now();
    // m17-demod says "not locked" for a moment between frames: a lock is lost after a second without one
    if (m) { if (sync) this.lockAt = t; else if (this.last.sync && t - this.lockAt < 1000) return; }
    if (sync === this.last.sync && t - this.last.at < 500) return;
    this.last = { sync, snr, at: t };
    this.emit('sync', { sync, snr: sync && Number.isFinite(snr) ? snr : undefined });
  }

  /** radio audio (int16 at any rate) */
  push(s: Int16Array, rate: number) {
    if (!this.rs || this.rs.from !== rate) this.rs = new Resampler(rate, modemRate(this.mode));
    const x = this.rs.push(s);
    if (!x.length) return;
    if (isRade(this.mode)) {
      const f = new Float32Array(x.length * 2);
      for (let i = 0; i < x.length; i++) f[2 * i] = (x[i] * 2) / RADE_SCALE;
      this.chain.write(Buffer.from(f.buffer));
    } else {
      // m17-demod never locks again after exact digital silence (a virtual cable, a squelched radio): a little dither
      if (isM17(this.mode)) for (let i = 0; i < x.length; i++) x[i] += (Math.random() - 0.5) * 4;
      this.chain.write(Buffer.from(toInt16(x).buffer));
    }
  }

  /** Stops receiving. */
  close() { this.chain.kill(); }
}

// ---------------------------------------------------------------- transmit

/**
 * Microphone in, modem audio out (Float32Array at modemRate(mode), peaks near `level`): 'modem' events.
 * end() lets the encoder finish (RADE sends its end-of-over) and resolves when it has.
 */
export class FreeDvTx extends EventEmitter {
  private chain: Chain;
  private rs: Resampler | null = null;
  private reader = new Int16Reader();
  private iqCarry = Buffer.alloc(0);

  /** Starts the transmitting programs for a mode; throws when one is missing. */
  constructor(readonly mode: FreeDvMode, tools: FreeDvTools, private level: number, spawnFn?: Spawn, opts: VoiceOpts = {}) {
    super();
    const miss = missingTools(mode, tools);
    if (miss.length) throw new Error(`not found: ${miss.join(', ')}`);
    const steps: [string, string[]][] = isRade(mode)
      ? [[tools.lpcnet_demo!, ['-features', '-', '-']], [tools.rade_tx_iq!, mode === 'RADE2' ? ['--v2'] : []]]
      : isM17(mode) ? [[tools['m17-mod']!, ['-S', (opts.mycall || 'N0CALL').toUpperCase(), '-C', String(opts.m17Can ?? 10), ...(opts.m17Invert ? ['-i'] : [])]]]
      : [[tools.freedv_tx!, [mode, '-', '-']]];
    this.chain = new Chain(steps, spawnFn);
    this.chain.on('error', (e: Error) => this.emit('error', e));
    this.chain.on('data', (d: Buffer) => {
      // RADE and codec2 put their nominal level at 16384; m17-mod's baseband peaks near full scale
      const g = this.level / (isM17(this.mode) ? 32000 : RADE_SCALE);
      let out: Float32Array;
      if (isRade(this.mode)) {
        const b = this.iqCarry.length ? Buffer.concat([this.iqCarry, d]) : d;
        const n = Math.floor(b.length / 8);
        this.iqCarry = Buffer.from(b.subarray(n * 8));
        out = new Float32Array(n);
        for (let i = 0; i < n; i++) out[i] = b.readFloatLE(i * 8) * RADE_SCALE * g;
      } else {
        const s = this.reader.read(d);
        out = new Float32Array(s.length);
        for (let i = 0; i < s.length; i++) out[i] = s[i] * g;
      }
      for (let i = 0; i < out.length; i++) out[i] = Math.max(-1, Math.min(1, out[i]));
      if (out.length) this.emit('modem', out);
    });
  }

  /** a new transmit level, for what comes out from now on */
  setLevel(level: number) { this.level = level; }

  /** microphone audio (int16 at any rate) */
  push(s: Int16Array, rate: number) {
    const want = speechRate(this.mode);
    if (!this.rs || this.rs.from !== rate) this.rs = new Resampler(rate, want);
    const x = this.rs.push(s);
    if (x.length) this.chain.write(Buffer.from(toInt16(x).buffer));
  }

  /** No more speech: resolves when the programs have put out everything. */
  end(): Promise<void> { return this.chain.end(); }
  /** Stops at once. */
  close() { this.chain.kill(); }
}

// ---------------------------------------------------------------- the station: receive, talk, the radio

/** What the station needs from core.ts (sound, radio, settings); tests pass stand-ins. */
export interface FreeDvDeps {
  settings(): FreeDvSettings;
  /** transmit level, 0–1 (the digital modes' one) */
  level(): number;
  /** the radio's audio input on or off, at least `rate` (48 kHz for M17's baseband) */
  radioIn(on: boolean, rate: number): void;
  /** your callsign (M17 sends it) */
  mycall?(): string;
  /** received speech to the speaker; speakStop drops what is queued */
  speak(s: Float32Array, rate: number): void;
  speakStop(): void;
  /** the microphone on (at `rate`) or off */
  mic(on: boolean, rate: number): void;
  /** modem audio to the radio, back to back */
  radioOut(s: Float32Array, rate: number): void;
  radioOutStop(): void;
  ptt(on: boolean): Promise<void>;
  /** open the radio (for PTT) if it isn't */
  openRig(): Promise<void>;
  spawn?: Spawn;
  now?: () => number;
  /** waits (tests make it instant) */
  sleep?: (ms: number) => Promise<void>;
}

/** modem audio held back before the first is sent, so the stream to the radio never runs dry */
const TX_LEAD_S = 0.4;

/** Events: 'status' (FreeDvStatus) on every change. */
export class FreeDvStation extends EventEmitter {
  private rx: FreeDvRx | null = null;
  private tx: FreeDvTx | null = null;
  private running = false;
  private talking = false;
  private sync = false;
  private snr?: number;
  private caller?: string;
  private error?: string;
  private keyed = false;
  private held: Float32Array[] = [];
  private heldN = 0;
  private sentN = 0;
  private sendStart = 0;
  private micN = 0;
  private runRate = 12000;
  private txRate = 8000;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;

  /** Clock and sleep can be replaced by tests. */
  constructor(private d: FreeDvDeps) {
    super();
    this.now = d.now ?? (() => Date.now());
    this.sleep = d.sleep ?? (ms => new Promise(r => setTimeout(r, ms)));
  }

  /** The mode as set. */
  get mode(): FreeDvMode { return this.d.settings().mode ?? 'RADE'; }
  /** Whether digital voice is on (receiving or talking). */
  get isRunning() { return this.running; }
  /** Looks the programs up afresh: the user may have just installed them. */
  private tools() { return findTools(this.d.settings()); }
  /** M17's settings. */
  private opts(): VoiceOpts { const s = this.d.settings(); return { mycall: this.d.mycall?.(), m17Can: s.m17Can, m17Invert: s.m17Invert }; }
  /** the radio input's rate: a 48 kHz baseband for M17, else the usual 12 kHz */
  private inRate(m = this.mode) { return isM17(m) ? 48000 : 12000; }

  /** The screen's state, with the programs that are missing. */
  status(): FreeDvStatus {
    const miss = missingTools(this.mode, this.tools());
    return { running: this.running, talking: this.talking, mode: this.mode, sync: this.sync, snr: this.snr, caller: this.caller, error: this.error, missing: miss.length ? miss : undefined, included: toolsIncluded() || undefined };
  }
  /** Tells the screen. */
  private changed() { this.emit('status', this.status()); }
  /** a problem outside the tools (the microphone) */
  problem(text: string) { this.fail(text); }
  /** Shows an error on the screen. */
  private fail(e: Error | string) { this.error = typeof e === 'string' ? e : e.message; this.changed(); }

  /** Starts the receiving programs, in place of any that run. */
  private openRx() {
    this.rx?.close();
    this.rx = null;
    this.sync = false;
    this.snr = undefined;
    const rx = new FreeDvRx(this.mode, this.tools(), this.d.spawn, this.now, this.opts());
    rx.on('speech', (s: Int16Array, rate: number) => {
      if (this.talking) return;
      const f = new Float32Array(s.length);
      for (let i = 0; i < s.length; i++) f[i] = s[i] / 32768;
      this.d.speak(f, rate);
    });
    rx.on('sync', ({ sync, snr }: { sync: boolean; snr?: number }) => { this.sync = sync; this.snr = snr; this.changed(); });
    rx.on('caller', (c: string) => { if (c !== this.caller) { this.caller = c; this.changed(); } });
    rx.on('error', (e: Error) => this.fail(e));
    this.rx = rx;
  }

  /** start receiving: the radio's audio through the decoder to the speaker */
  start(): FreeDvStatus {
    if (this.running) return this.status();
    this.error = undefined;
    // tools not there: status() names them (no error on top)
    if (missingTools(this.mode, this.tools()).length) { this.changed(); return this.status(); }
    if (isM17(this.mode) && !this.d.mycall?.()) { this.fail('M17 sends your callsign: set it in Settings first.'); return this.status(); }
    this.caller = undefined;
    try { this.openRx(); } catch (e) { this.fail(`FreeDV ${this.mode}: ${(e as Error).message}. Set the tools' folders on this screen.`); return this.status(); }
    this.running = true;
    this.runRate = this.inRate();
    this.d.radioIn(true, this.runRate);
    void this.d.openRig().catch(() => undefined);
    this.changed();
    return this.status();
  }

  /** Stops talking first, so the radio is unkeyed, then receiving. */
  async stop(): Promise<FreeDvStatus> {
    if (this.talking) await this.talk(false);
    this.rx?.close();
    this.rx = null;
    if (this.running) this.d.radioIn(false, this.runRate);
    this.running = false;
    this.sync = false;
    this.snr = undefined;
    this.d.speakStop();
    this.changed();
    return this.status();
  }

  /** a new mode or new folders: start the decoder again if it runs */
  async reconfigure(): Promise<FreeDvStatus> {
    if (!this.running) { this.changed(); return this.status(); }
    await this.stop();
    return this.start();
  }

  /** radio audio from the sound card */
  radioAudio(s: Int16Array, rate: number) { if (this.running && !this.talking) this.rx?.push(s, rate); }
  /** microphone audio */
  micAudio(s: Int16Array, rate: number) { if (this.talking) { this.micN += s.length; this.tx?.push(s, rate); } }

  /** Audio for the radio. TX_LEAD_S seconds are collected before the radio is keyed, so the sound never runs dry. */
  private sendModem(m: Float32Array) {
    if (!this.keyed) {
      this.held.push(m);
      this.heldN += m.length;
      if (this.heldN < TX_LEAD_S * this.txRate) return;
      this.keyed = true;
      this.sendStart = this.now();
      for (const h of this.held) { this.d.radioOut(h, this.txRate); this.sentN += h.length; }
      this.held = [];
      return;
    }
    this.d.radioOut(m, this.txRate);
    this.sentN += m.length;
  }

  /** back to receiving at once: what was not sent yet is dropped */
  cut() {
    const tx = this.tx;
    if (!this.talking || !tx) return;
    this.tx = null;
    this.talking = this.keyed = false;
    this.held = [];
    this.d.mic(false, speechRate(this.mode));
    this.d.radioOutStop();
    void this.d.ptt(false).catch(() => undefined);
    tx.close();
    if (this.running) { try { this.openRx(); } catch (e) { this.fail(e as Error); } }
    this.changed();
  }

  /** the transmit level changed: also for the over that is on the air */
  levelChanged() { this.tx?.setLevel(this.d.level()); }

  /** talk (key the radio, microphone through the encoder) or go back to receiving */
  async talk(on: boolean): Promise<FreeDvStatus> {
    if (on === this.talking) return this.status();
    if (on) {
      if (!this.running) { this.start(); if (!this.running) return this.status(); }
      if (missingTools(this.mode, this.tools()).length) { this.changed(); return this.status(); }
      let tx: FreeDvTx;
      try { tx = new FreeDvTx(this.mode, this.tools(), this.d.level(), this.d.spawn, this.opts()); } catch (e) { this.fail(`FreeDV ${this.mode}: ${(e as Error).message}`); return this.status(); }
      this.error = undefined;
      this.tx = tx;
      this.talking = true;
      this.keyed = false;
      this.held = [];
      this.heldN = this.sentN = this.micN = 0;
      this.txRate = modemRate(this.mode);
      this.d.speakStop();
      this.changed();
      tx.on('error', (e: Error) => this.fail(e));
      tx.on('modem', (m: Float32Array) => this.sendModem(m));
      try { await this.d.ptt(true); } catch (e) { this.fail(`PTT: ${(e as Error).message}`); }
      // stopped while the radio was being keyed
      if (this.tx !== tx) { if (!this.talking) await this.d.ptt(false).catch(() => undefined); return this.status(); }
      this.d.mic(true, speechRate(this.mode));
      return this.status();
    }
    const tx = this.tx!;
    this.d.mic(false, speechRate(this.mode));
    await tx.end();
    if (this.tx !== tx) return this.status();   // cut off meanwhile
    // nothing came out: say why, as far as we can tell
    const silent = this.sentN === 0 && this.heldN === 0;
    const why = !silent ? '' : this.micN === 0 ? 'No sound came from the microphone (Microphone, on this screen).'
      : `The ${this.mode} encoder gave no audio.${process.platform === 'win32' ? ' On Windows the tools must be built with binary stdin and stdout: scripts/freedv-tools-windows.ps1 does that.' : ''}`;
    // what is still held (a short over) goes now
    if (!this.keyed && this.held.length) { this.keyed = true; this.sendStart = this.now(); for (const h of this.held) { this.d.radioOut(h, this.txRate); this.sentN += h.length; } this.held = []; }
    // let what is queued play out (it starts about 0.1 s after the first chunk), then unkey
    const endAt = this.sendStart + 100 + (this.sentN / this.txRate) * 1000 + 200;
    if (this.keyed) { const wait = endAt - this.now(); if (wait > 0) await this.sleep(wait); }
    if (this.tx !== tx) return this.status();
    this.d.radioOutStop();
    await this.d.ptt(false).catch(() => undefined);
    this.tx = null;
    this.talking = false;
    this.keyed = false;
    // the decoder starts clean: it heard nothing while we talked
    if (this.running) { try { this.openRx(); } catch (e) { this.fail(e as Error); } }
    if (why) this.error = why;
    this.changed();
    return this.status();
  }
}
