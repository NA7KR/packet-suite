/*
 * FT8/FT4 receive engine.
 *
 * Audio arrives as 12 kHz mono 16-bit samples stamped with wall-clock time.
 * At the end of each UTC slot (15 s for FT8, 7.5 s for FT4) the slot's audio
 * is written to a WAV file and decoded by WSJT-X's `jt9`. A running FFT feeds
 * the waterfall.
 *
 * Events: 'decodes' (Ft8Decode[] for one slot), 'spectrum' (Uint8Array row),
 * 'level' (dBFS), 'status' (Ft8Status), 'error' (text).
 */
import { EventEmitter } from 'node:events';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import type { DigiMode, Ft8Decode, Ft8Status } from '../shared/types';
export type { DigiMode, Ft8Decode, Ft8Status } from '../shared/types';

export const RATE = 12000;
const RING_SECONDS = 20;

export const SLOT_MS: Record<DigiMode, number> = { FT8: 15000, FT4: 7500 };
/** when to start decoding, ms into the slot (the signal itself ends at 12.6 s / 5.0 s) */
const DECODE_AT_MS: Record<DigiMode, number> = { FT8: 14200, FT4: 6800 };

// ---------------------------------------------------------------- jt9

const pad2 = (n: number) => String(n).padStart(2, '0');

export function utcStamp(ms: number) {
  const d = new Date(ms);
  return {
    ymd: `${pad2(d.getUTCFullYear() % 100)}${pad2(d.getUTCMonth() + 1)}${pad2(d.getUTCDate())}`,
    hms: `${pad2(d.getUTCHours())}${pad2(d.getUTCMinutes())}${pad2(d.getUTCSeconds())}`,
  };
}

/** One line of jt9 output: `hhmmss  snr   dt  freq ~  message` ('~' FT8, '+' FT4). */
export function parseJt9Line(line: string): { utc: string; snr: number; dt: number; freq: number; msg: string; doubtful: boolean } | null {
  const m = /^(\d{4,6})\s+(-?\d+)\s+(-?\d+\.\d)\s+(\d+)\s+[~+]\s+(.*?)\s*$/.exec(line);
  if (!m) return null;
  let msg = m[5];
  let doubtful = false;
  // trailing decoder flags: '?' (low confidence) or a priori info like 'a1'..'a7'
  const flag = /\s+(\?|a\d)\s*$/.exec(msg);
  if (flag) { doubtful = true; msg = msg.slice(0, flag.index).trimEnd(); }
  return { utc: m[1].padStart(6, '0'), snr: Number(m[2]), dt: Number(m[3]), freq: Number(m[4]), msg, doubtful };
}

export function wavBytes(samples: Int16Array, rate = RATE): Buffer {
  const data = Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength);
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + data.length, 4); h.write('WAVE', 8);
  h.write('fmt ', 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
  h.write('data', 36); h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}

/** Read a 12 kHz 16-bit mono WAV (like WSJT-X saves) — used by tests and "decode a file". */
export function readWav(buf: Buffer): Int16Array {
  let off = 12;
  while (off + 8 <= buf.length) {
    const id = buf.toString('ascii', off, off + 4);
    const len = buf.readUInt32LE(off + 4);
    if (id === 'data') {
      const bytes = buf.subarray(off + 8, off + 8 + len);
      const out = new Int16Array(bytes.length >> 1);
      for (let i = 0; i < out.length; i++) out[i] = bytes.readInt16LE(i * 2);
      return out;
    }
    off += 8 + len + (len & 1);
  }
  throw new Error('No audio data in WAV file');
}

/** Places WSJT-X usually puts jt9. */
export function findJt9(configured?: string): string | null {
  const cands = [
    configured,
    ...(process.platform === 'win32'
      ? ['C:\\WSJT\\wsjtx\\bin\\jt9.exe', 'C:\\Program Files\\wsjtx\\bin\\jt9.exe', 'C:\\Program Files (x86)\\wsjtx\\bin\\jt9.exe',
        path.join(process.env.LOCALAPPDATA ?? '', 'Programs', 'wsjtx', 'bin', 'jt9.exe')]
      : ['/usr/bin/jt9', '/usr/local/bin/jt9', '/opt/wsjtx/bin/jt9', '/Applications/wsjtx.app/Contents/MacOS/jt9']),
  ].filter((p): p is string => !!p);
  return cands.find(p => { try { return fs.statSync(p).isFile(); } catch { return false; } }) ?? null;
}

export function runJt9(jt9: string, wav: string, mode: DigiMode, workDir: string, depth = 3): Promise<string[]> {
  return new Promise((resolve, reject) => {
    const args = [mode === 'FT8' ? '-8' : '-5', '-p', mode === 'FT8' ? '15' : '7', '-d', String(depth), '-a', workDir, '-t', workDir, wav];
    const p = spawn(jt9, args, { cwd: workDir, windowsHide: true });
    let out = '';
    p.stdout.on('data', d => { out += d.toString('latin1'); });
    p.stderr.on('data', () => { /* jt9 chatters on stderr; ignore */ });
    const timer = setTimeout(() => p.kill(), 20000);
    p.on('error', e => { clearTimeout(timer); reject(e); });
    p.on('close', () => { clearTimeout(timer); resolve(out.split(/\r?\n/)); });
  });
}

// ---------------------------------------------------------------- spectrum

const FFT_N = 4096;
const WF_COLS = 640;
/** waterfall covers 0 .. WF_MAX_HZ */
export const WF_MAX_HZ = 3200;

function fftMag(re: Float64Array, im: Float64Array) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k, b = a + len / 2;
        const tr = re[b] * cr - im[b] * ci, ti = re[b] * ci + im[b] * cr;
        re[b] = re[a] - tr; im[b] = im[a] - ti;
        re[a] += tr; im[a] += ti;
        const t = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = t;
      }
    }
  }
}

const HANN = Float64Array.from({ length: FFT_N }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (FFT_N - 1)));

/** One waterfall row, 0..255 per column, relative to this row's noise floor. */
export function spectrumRow(block: Int16Array): Uint8Array {
  const re = new Float64Array(FFT_N), im = new Float64Array(FFT_N);
  for (let i = 0; i < FFT_N; i++) re[i] = (block[i] ?? 0) * HANN[i];
  fftMag(re, im);
  const maxBin = Math.floor((WF_MAX_HZ / RATE) * FFT_N);
  const db = new Float64Array(WF_COLS);
  for (let c = 0; c < WF_COLS; c++) {
    const b0 = Math.floor((c * maxBin) / WF_COLS), b1 = Math.max(b0 + 1, Math.floor(((c + 1) * maxBin) / WF_COLS));
    let p = 0;
    for (let b = b0; b < b1; b++) p = Math.max(p, re[b] * re[b] + im[b] * im[b]);
    db[c] = 10 * Math.log10(p + 1e-9);
  }
  const sorted = Float64Array.from(db).sort();
  const floor = sorted[Math.floor(WF_COLS * 0.4)];
  const out = new Uint8Array(WF_COLS);
  for (let c = 0; c < WF_COLS; c++) out[c] = Math.max(0, Math.min(255, Math.round((db[c] - floor + 3) * 9)));
  return out;
}

// ---------------------------------------------------------------- engine

export interface EngineOptions {
  jt9: () => string | null;
  workDir: () => string;
  depth?: () => number;
  /** wall clock, ms; tests replace it */
  now?: () => number;
  /** keep slot WAV files here (optional) */
  saveDir?: () => string | null;
}

export class Ft8Engine extends EventEmitter {
  mode: DigiMode = 'FT8';
  dialHz = 14_074_000;
  running = false;
  device?: string;
  error?: string;
  private ring = new Int16Array(RATE * RING_SECONDS);
  private total = 0; // samples ever written
  private endMs = 0; // wall time of the newest sample
  private sinceRow = 0;
  private timer: NodeJS.Timeout | null = null;
  private decoded = new Set<number>();
  private busy = false;
  private recent: Ft8Decode[] = [];
  private readonly now: () => number;

  constructor(private o: EngineOptions) {
    super();
    this.now = o.now ?? Date.now;
  }

  status(withRecent = false): Ft8Status {
    return {
      running: this.running, mode: this.mode, dialHz: this.dialHz, jt9: this.o.jt9(), device: this.device, error: this.error,
      recent: withRecent ? this.recent : undefined,
    };
  }

  start() {
    if (this.running) return;
    this.running = true;
    this.error = undefined;
    this.total = 0;
    this.decoded.clear();
    this.timer = setInterval(() => this.tick(), 100);
    this.emit('status', this.status());
  }

  stop() {
    this.running = false;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.emit('status', this.status());
  }

  setMode(mode: DigiMode) { this.mode = mode; this.decoded.clear(); this.emit('status', this.status()); }
  setDial(hz: number) { this.dialHz = hz; this.emit('status', this.status()); }

  fail(msg: string) {
    this.error = msg;
    this.emit('error', msg);
    this.emit('status', this.status());
  }

  /** New audio: `samples` ends at wall time `endMs`. */
  push(samples: Int16Array, endMs = this.now()) {
    if (!this.running) return;
    // A gap or jump (device restarted, clock change): start the ring over.
    const expected = this.endMs + (samples.length / RATE) * 1000;
    if (this.total === 0 || Math.abs(endMs - expected) > 250) {
      this.total = 0;
      this.ring.fill(0);
    } else {
      endMs = expected + (endMs - expected) * 0.02; // follow the clock slowly, ignore delivery jitter
    }
    for (let i = 0; i < samples.length; i++) this.ring[(this.total + i) % this.ring.length] = samples[i];
    this.total += samples.length;
    this.endMs = endMs;

    let sum = 0;
    for (const s of samples) sum += s * s;
    this.emit('level', 10 * Math.log10(sum / Math.max(1, samples.length) / 32768 / 32768 + 1e-12));

    this.sinceRow += samples.length;
    if (this.sinceRow >= 2048 && this.total >= FFT_N) {
      this.sinceRow = 0;
      this.emit('spectrum', spectrumRow(this.slice(this.total - FFT_N, this.total)));
    }
  }

  private slice(from: number, to: number): Int16Array {
    const out = new Int16Array(to - from);
    const n = this.ring.length;
    for (let i = Math.max(from, 0, this.total - n); i < Math.min(to, this.total); i++) out[i - from] = this.ring[i % n];
    return out;
  }

  /** Audio for [startMs, startMs + lenMs), zeros where we have none. */
  audioFor(startMs: number, lenMs: number): Int16Array {
    const startIdx = Math.round(this.total - ((this.endMs - startMs) * RATE) / 1000);
    return this.slice(startIdx, startIdx + Math.round((lenMs * RATE) / 1000));
  }

  private tick() {
    const slotMs = SLOT_MS[this.mode];
    const now = this.now();
    const slot = Math.floor(now / slotMs) * slotMs;
    // Decode the slot that just ended, or the current one once its signal is complete.
    for (const s of [slot - slotMs, slot]) {
      if (this.decoded.has(s) || now < s + DECODE_AT_MS[this.mode]) continue;
      if (now > s + slotMs + 5000) continue; // too late, skip
      if (this.endMs < s + DECODE_AT_MS[this.mode] - 200) continue; // audio not there yet
      // Need audio from most of the slot (started late? decode anyway; the decoder copes).
      if (this.total < RATE * 2) continue;
      this.decoded.add(s);
      this.decodeSlot(s).catch(e => this.fail(`Decoder: ${(e as Error).message}`));
    }
    for (const s of this.decoded) if (s < slot - 4 * slotMs) this.decoded.delete(s);
  }

  async decodeSlot(slot: number, samples?: Int16Array): Promise<Ft8Decode[]> {
    const jt9 = this.o.jt9();
    if (!jt9) { this.fail('WSJT-X decoder (jt9) not found — install WSJT-X or set its path in Settings'); return []; }
    if (this.busy) return []; // the previous decode is still running: skip rather than pile up
    this.busy = true;
    const mode = this.mode;
    const slotMs = SLOT_MS[mode];
    try {
      const audio = samples ?? this.audioFor(slot, slotMs);
      const full = new Int16Array(Math.round((slotMs / 1000) * RATE));
      full.set(audio.subarray(0, full.length));
      const dir = this.o.workDir();
      fs.mkdirSync(dir, { recursive: true });
      const { ymd, hms } = utcStamp(slot);
      const wav = path.join(dir, `${ymd}_${hms}.wav`);
      fs.writeFileSync(wav, wavBytes(full));
      const lines = await runJt9(jt9, wav, mode, dir, this.o.depth?.() ?? 3);
      const keep = this.o.saveDir?.();
      if (keep) { fs.mkdirSync(keep, { recursive: true }); fs.renameSync(wav, path.join(keep, path.basename(wav))); }
      else fs.rmSync(wav, { force: true });
      const decodes: Ft8Decode[] = [];
      for (const l of lines) {
        const p = parseJt9Line(l);
        if (p) decodes.push({ ...p, slot, utc: hms, mode });
      }
      decodes.sort((a, b) => a.freq - b.freq);
      this.recent.push(...decodes);
      if (this.recent.length > 3000) this.recent.splice(0, this.recent.length - 3000);
      if (this.error?.startsWith('Decoder')) { this.error = undefined; this.emit('status', this.status()); }
      this.emit('decodes', decodes);
      return decodes;
    } finally {
      this.busy = false;
    }
  }
}
