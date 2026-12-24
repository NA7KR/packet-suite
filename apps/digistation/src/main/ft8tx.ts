/**
 * File Name ft8tx.ts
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
 * Part of : Main process – FT8 and WSJT-X modes
 * Purpose : Transmits them: messages, QSO sequence, timing and keying.
 *
 * FT8 transmit: messages, the standard QSO sequence, tone generation and the
 * slot-timed transmit controller.
 *
 * Tones come from WSJT-X's ft8code (it does the message packing and LDPC
 * encoding for every message type); the audio is synthesised here with the
 * same Gaussian frequency shaping WSJT-X uses (BT = 2.0).
 */
import { EventEmitter } from 'node:events';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { AutoSettings, DigiMode, FoxSettings, Ft8Decode, Ft8Qso, Ft8Role, Ft8TxState } from '../shared/types';
import { DEFAULT_AUTO, DEFAULT_FOX, gridKm } from '../shared/modes';
import { baseCall, Fox, FOX_MAX, FOX_STEP, foxMessage, foxTooClose, HOUND_MIN, sortCallers, toMe, type Caller, type FoxPlan } from './foxhound';
import { makeTxAudio } from './txmodes';
import { PASS_HIGH, PASS_LOW, pickSpot, signalShape, WSPR_HIGH, WSPR_LOW, type Heard, type SignalShape, type SpotAnswer } from './clearspot';
import type { Rig } from './rig';

// ---------------------------------------------------------------- messages

/** A signal report as FT8 sends it: sign and two digits, limited to -30 … +49. */
export const fmtReport = (snr: number) => {
  const n = Math.max(-30, Math.min(49, Math.round(snr)));
  return `${n < 0 ? '-' : '+'}${String(Math.abs(n)).padStart(2, '0')}`;
};

const grid4 = (g?: string) => (g ?? '').toUpperCase().slice(0, 4);

/** Tx1..Tx6, as WSJT-X lays them out. `cqWord` makes Tx6 "CQ DX …", "CQ POTA …". */
export function standardMessages(me: string, myGrid: string | undefined, dx: string, report: number, cqWord = ''): string[] {
  const g = grid4(myGrid);
  const r = fmtReport(report);
  const d = dx || 'DX';
  const cq = cqWord.trim() ? `CQ ${cqWord.trim().toUpperCase()}` : 'CQ';
  return [
    `${d} ${me} ${g}`.trim(),
    `${d} ${me} ${r}`,
    `${d} ${me} R${r}`,
    `${d} ${me} RR73`,
    `${d} ${me} 73`,
    `${cq} ${me} ${g}`.trim(),
  ];
}

const words = (s?: string) => (s ?? '').toUpperCase().split(/[\s,;]+/).filter(Boolean);

/** A station available to call: calling CQ, or (if wanted) just finishing with 73 / RR73. */
export interface Candidate { dec: Ft8Decode; call: string; grid: string; target: string; cq: boolean }

/** Stations in these decodes that could be called: those calling CQ and, if wanted, those just ending a QSO with 73. */
export function candidates(me: string, decodes: Ft8Decode[], treat73AsCq: boolean): Candidate[] {
  const out: Candidate[] = [];
  for (const d of decodes) {
    if (d.doubtful) continue;
    const p = parseMsg(d.msg);
    if (!p || !isCall(p.from) || p.from === me.toUpperCase()) continue;
    if (p.cq) {
      const w = d.msg.toUpperCase().split(/\s+/);
      const target = w.length > 3 && !isCall(w[1]) ? w[1] : '';
      out.push({ dec: d, call: p.from, grid: isGrid(p.extra) ? p.extra : '', target, cq: true });
    } else if (treat73AsCq && p.to !== me.toUpperCase() && /^(RR73|73|RRR)$/.test(p.extra)) {
      out.push({ dec: d, call: p.from, grid: '', target: '', cq: false });
    }
  }
  return out;
}

/**
 * Auto Call: the station to call from a period's decodes, or null.
 * Filters (WSJT-Z style): minimum SNR, ignore lists, worked before (via `skip`),
 * CQ target include/exclude/prefer, prefix include/exclude. Then the priority:
 * last decoded, strongest, or farthest from `myGrid`.
 */
export function pickStation(me: string, decodes: Ft8Decode[], o: AutoSettings, skip: (call: string, grid: string) => boolean, myGrid = ''): Ft8Decode | null {
  const ignore = new Set(words(o.ignore));
  const targets = new Set(words(o.cqTargets));
  const prefixes = words(o.prefixes);
  const ok = candidates(me, decodes, !!o.treat73AsCq).filter(c => {
    if (c.dec.snr < o.callMinSnr || ignore.has(c.call) || skip(c.call, c.grid)) return false;
    if (o.cqTargetMode === 'include' && c.target && !targets.has(c.target)) return false;
    if (o.cqTargetMode === 'exclude' && c.target && targets.has(c.target)) return false;
    const pfx = prefixes.some(x => c.call.startsWith(x));
    if (o.prefixMode === 'include' && prefixes.length && !pfx) return false;
    if (o.prefixMode === 'exclude' && pfx) return false;
    return true;
  });
  if (!ok.length) return null;
  const km = (c: Candidate) => (c.grid && myGrid ? gridKm(myGrid, c.grid) ?? 0 : 0);
  const score = (c: Candidate, i: number) =>
    (o.cqTargetMode === 'prefer' && targets.has(c.target) ? 1e9 : 0)
    + (o.priority === 'last' ? i : o.priority === 'distance' ? km(c) : c.dec.snr + 100);
  let best = 0;
  ok.forEach((c, i) => { if (score(c, i) > score(ok[best], best)) best = i; });
  return ok[best].dec;
}

/** A message taken apart. */
export interface Parsed {
  to: string;
  from: string;
  /** grid, report (-12), R-report (R-12), RRR, RR73, 73, or '' */
  extra: string;
  cq: boolean;
}

const isGrid = (w: string) => /^[A-R]{2}\d{2}$/i.test(w) && w.toUpperCase() !== 'RR73';
const isCall = (w: string) => /\d/.test(w) && /[A-Z]/i.test(w) && w.length >= 3;

/** Takes a standard message apart; null when it has no two calls. */
export function parseMsg(msg: string): Parsed | null {
  const w = msg.trim().toUpperCase().split(/\s+/);
  if (w[0] === 'CQ') {
    // CQ CALL GRID | CQ DX CALL GRID | CQ POTA CALL GRID
    const i = w[1] && !isCall(w[1]) && w.length > 2 ? 2 : 1;
    return w[i] ? { to: 'CQ', from: w[i].replace(/[<>]/g, ''), extra: w[i + 1] ?? '', cq: true } : null;
  }
  if (w.length < 2) return null;
  return { to: w[0].replace(/[<>]/g, ''), from: w[1].replace(/[<>]/g, ''), extra: w.slice(2).join(' '), cq: false };
}

/** What the sequence says to do after a message to us: nothing, send message number `next`, or the QSO is done. */
export type SeqAction =
  | { kind: 'none' }
  | { kind: 'send'; next: number; dx?: string; grid?: string; report?: number; rstRcvd?: string }
  | { kind: 'done'; send?: number; rstRcvd?: string };

/**
 * The automatic sequence: what to send next after hearing `d`, given what we last sent.
 * `sent` is the index (0–5) of our last message; `dx` the station we're working ('' when calling CQ).
 */
export function sequence(me: string, dx: string, sent: number, d: Ft8Decode): SeqAction {
  const p = parseMsg(d.msg);
  if (!p || p.cq || p.to !== me.toUpperCase()) return { kind: 'none' };
  if (dx && p.from !== dx.toUpperCase()) return { kind: 'none' }; // someone else calling us mid-QSO
  const x = p.extra;
  if (!dx || sent === 5) {
    // answering our CQ
    if (isGrid(x) || x === '') return { kind: 'send', next: 1, dx: p.from, grid: isGrid(x) ? x : '', report: d.snr };
    if (/^[+-]\d\d$/.test(x)) return { kind: 'send', next: 2, dx: p.from, report: d.snr, rstRcvd: x };
    return { kind: 'none' };
  }
  if (/^[+-]\d\d$/.test(x)) return { kind: 'send', next: 2, report: d.snr, rstRcvd: x }; // their report → R+report
  if (/^R[+-]\d\d$/.test(x)) return { kind: 'done', send: 3, rstRcvd: x.slice(1) }; // R-report → RR73, QSO done
  if (x === 'RRR' || x === 'RR73') return { kind: 'done', send: 4 }; // → 73
  if (x === '73') return { kind: 'done' };
  if (isGrid(x) && (sent === 1 || sent === 0)) return { kind: 'send', next: 1, report: d.snr };
  return { kind: 'none' };
}

/** Double-clicking a decode: who to work and where to start. */
export function callFor(me: string, d: Ft8Decode): { dx: string; grid: string; next: number; rstRcvd?: string } | null {
  const p = parseMsg(d.msg);
  if (!p) return null;
  if (p.cq) return { dx: p.from, grid: isGrid(p.extra) ? p.extra : '', next: 0 };
  if (p.to === me.toUpperCase()) {
    const x = p.extra;
    if (/^[+-]\d\d$/.test(x)) return { dx: p.from, grid: '', next: 2, rstRcvd: x };
    if (/^R[+-]\d\d$/.test(x)) return { dx: p.from, grid: '', next: 3, rstRcvd: x.slice(1) };
    if (x === 'RRR' || x === 'RR73') return { dx: p.from, grid: '', next: 4 };
    return { dx: p.from, grid: isGrid(x) ? x : '', next: 1 };
  }
  return isCall(p.from) ? { dx: p.from, grid: isGrid(p.extra) ? p.extra : '', next: 0 } : null;
}

// ---------------------------------------------------------------- tones and audio

/** WSJT-X's ft8code next to jt9. */
export function findFt8code(jt9: string | null): string | null {
  const cands = [
    jt9 ? path.join(path.dirname(jt9), process.platform === 'win32' ? 'ft8code.exe' : 'ft8code') : '',
    '/usr/bin/ft8code', '/usr/local/bin/ft8code',
  ].filter(Boolean);
  return cands.find(p => { try { return fs.statSync(p).isFile(); } catch { return false; } }) ?? null;
}

/** What the encoder answered: the tones, and the message as the other side will read it. */
export interface Encoded { tones: number[]; decoded: string; kind: string }

const toneCache = new Map<string, Encoded>();

/** 79 channel tones (0–7) for a message, and how ft8code understood it. */
export function encodeFt8(ft8code: string, msg: string): Promise<Encoded> {
  const key = msg.toUpperCase();
  const hit = toneCache.get(key);
  if (hit) return Promise.resolve(hit);
  return new Promise((resolve, reject) => {
    execFile(ft8code, [key], { windowsHide: true, timeout: 5000 }, (err, out) => {
      if (err && !out) { reject(err); return; }
      const text = String(out);
      const lines = text.split(/\r?\n/);
      const row = lines.find(l => /^\s*1\.\s/.test(l)) ?? '';
      // " 1. CQ NA7KR CN84        CQ NA7KR CN84        1.  Standard msg"
      const cols = row.replace(/^\s*1\.\s+/, '').split(/\s{2,}/);
      const i = lines.findIndex(l => /Channel symbols/i.test(l));
      const digits = lines.slice(i + 1).join('').replace(/\D/g, '').slice(0, 79);
      if (i < 0 || digits.length !== 79) { reject(new Error(`ft8code could not encode "${msg}"`)); return; }
      const enc = { tones: [...digits].map(Number), decoded: (cols[1] ?? key).trim(), kind: (cols[3] ?? cols[2] ?? '').trim() };
      toneCache.set(key, enc);
      resolve(enc);
    });
  });
}

/** The error function, for the Gaussian shaping of the tones. */
function erf(x: number): number {
  // Abramowitz & Stegun 7.1.26
  const s = Math.sign(x); x = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * x);
  const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
  return s * y;
}

/** GFSK waveform for FT8 tones (6.25 baud, 6.25 Hz spacing), like WSJT-X gen_ft8wave. */
export function ft8Wave(tones: number[], f0: number, rate = 48000, amplitude = 0.5): Float32Array {
  return gfskWave(tones, f0, Math.round(rate * 0.16), rate, amplitude);
}

/**
 * WSJT-X's GFSK (gen_ft8wave_samples): `nsps` samples a symbol, tone spacing = baud (h = 1),
 * BT 2.0, tone 0 at `f0`, raised-cosine ramps of nsps/8 at both ends. Also used for JTTY.
 */
export function gfskWave(tones: number[], f0: number, nsps: number, rate = 48000, amplitude = 0.5): Float32Array {
  const nsym = tones.length;
  const bt = 2.0;
  const c = Math.PI * Math.sqrt(2 / Math.log(2));
  const pulse = new Float64Array(3 * nsps);
  for (let i = 0; i < 3 * nsps; i++) {
    const t = (i - 1.5 * nsps) / nsps;
    pulse[i] = 0.5 * (erf(c * bt * (t + 0.5)) - erf(c * bt * (t - 0.5)));
  }
  const peak = (2 * Math.PI) / nsps; // hmod = 1
  const dphi = new Float64Array((nsym + 2) * nsps);
  for (let j = 0; j < nsym; j++) for (let i = 0; i < 3 * nsps; i++) dphi[j * nsps + i] += peak * pulse[i] * tones[j];
  // dummy symbols at both ends keep the first and last tones steady
  for (let i = 0; i < 2 * nsps; i++) {
    dphi[i] += peak * tones[0] * pulse[nsps + i];
    dphi[nsym * nsps + i] += peak * tones[nsym - 1] * pulse[i];
  }
  const ofs = (2 * Math.PI * f0) / rate;
  const n = nsym * nsps;
  const out = new Float32Array(n);
  let phi = 0;
  for (let k = 0; k < n; k++) {
    out[k] = amplitude * Math.sin(phi);
    phi = (phi + dphi[nsps + k] + ofs) % (2 * Math.PI);
  }
  const ramp = Math.round(nsps / 8);
  for (let i = 0; i < ramp; i++) {
    const g = (1 - Math.cos((Math.PI * i) / ramp)) / 2;
    out[i] *= g;
    out[n - 1 - i] *= g;
  }
  return out;
}

/** A plain sine, for tuning. */
export function toneWave(f: number, seconds: number, rate = 48000, amplitude = 0.5): Float32Array {
  const n = Math.round(seconds * rate);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = amplitude * Math.sin((2 * Math.PI * f * i) / rate);
  return out;
}

// ---------------------------------------------------------------- controller

/**
 * What the transmitter needs from core.ts (settings, radio, sound, log). Functions, so the values are always the
 * current ones; tests pass stand-ins.
 */
export interface TxDeps {
  me(): string;
  myGrid(): string | undefined;
  ft8code(): string | null;
  rig(): Rig | null;
  /** split operation for the transmit frequency: 'none' (default), 'fake' or 'rig' */
  split?(): 'none' | 'fake' | 'rig';
  /** the radio mode to transmit in (Settings → Radio → Transmit mode), for the VFO a split transmits on */
  rigMode?(): 'DATA' | 'USB';
  rigLabel(): string;
  /** play at wall time startMs; resolves when done (or stopped) */
  play(samples: Float32Array, rate: number, startMs: number): Promise<void>;
  stopPlay(): void;
  /** is Tune's steady carrier on: no call starts until it is over */
  carrier?(): boolean;
  level(): number;
  /** by hand: stop after this many calls without an answer; 0 = no limit */
  stopCalls(): number;
  /** Auto CQ, Auto Call and the WSPR beacon: stop after this many minutes without an answer; 0 = no limit */
  autoStopMin(): number;
  autoLog(): boolean;
  /** clear the DX call and grid after logging (Settings → Logging) */
  clearAfterLog?(): boolean;
  dialHz(): number;
  log(q: Ft8Qso): Promise<string>;
  /** Auto CQ / Auto Call options */
  auto?(): AutoSettings;
  /** is this call already in the log — on the current band, or on any band */
  worked?(call: string, anyBand?: boolean): boolean;
  /** is this grid already in the log — on the current band, or on any band */
  workedGrid?(grid: string, anyBand?: boolean): boolean;
  /** a station's grid, if it was heard before */
  gridOf?(call: string): string | undefined;
  /** my settings as the Fox */
  fox?(): FoxSettings;
  /** current mode, T/R period (s) and submode; FT8 / 15 s if not given */
  mode?(): DigiMode;
  period?(): number;
  submode?(): string | undefined;
  /** WSJT-X's jt9 (its encoders sit beside it) */
  jt9?(): string | null;
  /** WSPR beacon: power to report, and share of periods to transmit in */
  wspr?(): { dbm: number; pct: number };
  now?: () => number;
  /** the periods heard lately on this dial frequency and in this mode, to find a clear spot in */
  heard?(): Heard[];
  /** FT8 tones for a message; WSJT-X's ft8code if not given */
  encode?(msg: string): Promise<Encoded>;
}

const RATE_OUT = 48000;
/** after its dial was moved, a radio may still give the old frequency for this long */
export const DIAL_SETTLE_MS = 2500;
/** Split keeps the transmitted audio tone here (Hz), in the flat middle of the SSB passband. */
const SPLIT_HZ = 1500;
/** between the messages of one Fox transmission */
const FOX_JOIN = ' | ';
/** a caller not heard for this many periods is gone */
const CALLER_PERIODS = 12;
/** RR73 goes out again this often at most for one QSO */
const MAX_AGAIN = 4;
/** a Hound stops calling after this time, as WSJT-X */
const HOUND_MIN_CALLING = 5;

/** Several signals as one, its peak at `amplitude`. */
export function mixWaves(waves: Float32Array[], amplitude: number): Float32Array {
  const out = new Float32Array(Math.max(...waves.map(w => w.length)));
  for (const w of waves) for (let i = 0; i < w.length; i++) out[i] += w[i];
  let peak = 0;
  for (const v of out) peak = Math.max(peak, Math.abs(v));
  if (peak) for (let i = 0; i < out.length; i++) out[i] *= amplitude / peak;
  return out;
}

/** A transmission ready to be played, and where in the period it starts. */
interface Audio { wave: Float32Array; rate: number; startMs: number; decoded: string; kind: string }

/** JT65, JT9 and JT4 end with RRR (their 72-bit messages have no RR73). */
const JT_STYLE = new Set<DigiMode>(['JT65', 'JT9', 'JT4']);

/** Events: 'state' (Ft8TxState), 'logged' ({qso, where}), 'error' and 'info' (text). */
export class Ft8Tx extends EventEmitter {
  st: Ft8TxState = {
    enabled: false, transmitting: false, tuning: false, parity: 0, txFreq: 1500,
    dxCall: '', dxGrid: '', report: -10, msgs: [], next: 5, freeText: '', rig: '', autoCq: false, autoCall: false, role: 'normal',
  };
  /** stations calling me that wait their turn, and what to send each first (Tx index) */
  private queue = new Map<string, Caller & { next: number; rst?: string }>();
  /** QSOs finished lately: one that repeats its R-report missed our RR73 and gets it again */
  private finished = new Map<string, { at: number; grid: string; qso: Ft8Tx['qso']; again: number }>();
  /** after our RR73 / 73 (or the last try): the period we sent in, and how long to listen before going on */
  private listen: { slot: number; until: number } | null = null;
  /** the same message sent this often in a row without hearing from them */
  private tries = 0;
  /** the queue belongs to this mode and frequency */
  private queueFor = '';
  private readonly fox = new Fox();
  /** Hound: where I called, to go back to after the QSO */
  private houndFreq = 0;
  /** Auto Call: unanswered Tx1 calls per station, and stations given up on */
  private calls = new Map<string, number>();
  private gaveUp = new Set<string>();
  private timer: NodeJS.Timeout | null = null;
  private lastTxSlot = 0;
  /** when we were on the air (sending or tuning), newest last; `to` is unset while still on */
  private onAirTimes: { from: number; to?: number }[] = [];

  /** Notes when we go on and off the air (sentDuring asks), and undoes the split after each transmission. */
  private onAir(on: boolean) {
    const last = this.onAirTimes[this.onAirTimes.length - 1];
    if (on) {
      if (last && last.to === undefined) return;
      this.onAirTimes.push({ from: this.now() });
      if (this.onAirTimes.length > 20) this.onAirTimes.shift();
    } else {
      if (last && last.to === undefined) last.to = this.now();
      void this.splitBack(); // put the dial / split back on unkey
    }
  }

  /**
   * Split: keep the transmitted audio tone near SPLIT_HZ (the flat part of the passband) while the real RF stays at
   * dial + txFreq. Returns the audio offset to actually send, and what sets the radio before keying. 'none', Fox, WSPR,
   * MSK144 (it fills the passband), no rig, or a tone already near SPLIT_HZ → the user's txFreq, no move. `apply` tells
   * whether the radio did it: if not, `playHz` would be on the wrong frequency, and the user's own tone must be sent.
   */
  private splitPlan(): { playHz: number; apply: () => Promise<boolean> } {
    const want = this.st.txFreq;
    const none = { playHz: want, apply: async () => true };
    const mode = this.d.split?.() ?? 'none';
    if (mode === 'none' || this.st.role === 'fox' || this.isWspr() || this.mode() === 'MSK144') return none;
    const rig = this.d.rig();
    const dial = this.d.dialHz();
    if (!rig || !dial || Math.abs(want - SPLIT_HZ) < 1) return none;
    const txHz = dial + want - SPLIT_HZ;           // real RF stays dial + want, audio moves to SPLIT_HZ
    const halts = this.halts;
    const apply = async () => {
      if (mode === 'rig' && rig.setSplit) {
        this.splitRestore = r => r.setSplit?.(null) ?? Promise.resolve();
        try { await rig.setSplit(txHz, this.d.rigMode?.() ?? 'DATA'); return true; } catch { /* a radio without it: Fake It */ }
        await rig.setSplit(null).catch(() => undefined);
        if (halts !== this.halts) return false;
      }
      // fake it (and 'rig' on a radio without its own split): move the single VFO for the transmission, then put it back
      this.splitRestore = r => r.setFreq(this.d.dialHz()); // the dial of then: another may have been chosen meanwhile
      try { await rig.setFreq(txHz); return true; } catch (e) {
        this.emit('error', `Split does not work with this radio, sent without it: ${(e as Error).message}`);
        if (halts === this.halts) await this.splitBack(rig); // it may have moved all the same
        return false;
      }
    };
    return { playHz: SPLIT_HZ, apply };
  }

  /**
   * Puts the dial, or the radio's split, back after a transmission. When the radio is lost at that moment it is still
   * due: core.ts calls this again once the radio is open.
   */
  async splitBack(rig = this.d.rig()): Promise<void> {
    const back = this.splitRestore;
    if (!back || !rig) return;
    this.splitRestore = null;
    this.splitMoving++;
    try { await back(rig); } catch (e) {
      if (this.splitRestore || this.st.transmitting) return; // the next transmission sees to it
      if (this.d.rig() !== rig) this.splitRestore = back;    // lost: due when it is there again
      else this.emit('error', `Split: the radio was not put back, check its frequency: ${(e as Error).message}`);
    } finally { this.splitMoving--; this.splitBackAt = Date.now(); }
  }
  private splitMoving = 0;
  private splitBackAt = 0;
  /** The dial is on its way back from a split, or was a moment ago: what the radio says now does not count. */
  get splitBusy() { return this.splitMoving > 0 || Date.now() - this.splitBackAt < DIAL_SETTLE_MS; }

  /** Were we on the air for more than a second between these times? What is heard then is our own signal. */
  sentDuring(from: number, to: number): boolean {
    const now = this.now();
    return this.onAirTimes.some(t => Math.min(to, t.to ?? now) - Math.max(from, t.from) > 1000);
  }
  private callingSince = 0;
  /** transmissions since the last progress, for the limit on calling by hand */
  private callsSent = 0;
  /** when Auto was switched on, or last had an answer: another station to call is no answer */
  private autoSince = 0;

  /** A new start of calling. */
  private restart() { this.callingSince = this.now(); this.callsSent = 0; }

  /** Somebody answers us: all limits start again. */
  private progress() { this.restart(); this.autoSince = this.now(); }
  private qso: { rstSent?: string; rstRcvd?: string; timeOn?: number; logged?: boolean } = {};
  private stopTune: (() => void) | null = null;
  /** Split: undo the transmit-time VFO shift / rig split; run on every off-air transition (also on halt) */
  private splitRestore: ((rig: Rig) => Promise<void>) | null = null;
  private readonly now: () => number;

  /** Nothing is keyed and no timer runs until start. */
  constructor(private d: TxDeps) {
    super();
    this.now = d.now ?? Date.now;
    this.remake();
  }

  /** The transmit panel's state. A copy: changing it changes nothing here. */
  state(): Ft8TxState {
    return { ...this.st, rig: this.d.rigLabel(), msgs: [...this.st.msgs], autoIgnored: [...this.ignored.keys()],
      callers: (this.st.role === 'fox' ? this.fox.callers(this.foxSet().order) : this.callers()).map(c => ({ call: c.call, grid: c.grid, snr: c.snr, km: c.km })),
      working: this.st.role === 'fox' ? this.fox.working() : undefined };
  }

  /** Clear the auto-ignore list (or one station). */
  unignore(call?: string) {
    if (call) this.ignored.delete(call.toUpperCase()); else this.ignored.clear();
    this.changed();
  }
  /** Tells the screens. */
  private changed() { this.emit('state', this.state()); }

  /** The Fox settings over the defaults. */
  private foxSet(): FoxSettings { return { ...DEFAULT_FOX, ...this.d.fox?.() }; }
  /** Whether Auto CQ or Auto Call is on. */
  private autoOn() { return this.st.autoCq || this.st.autoCall; }

  /** The Auto… settings over the defaults. */
  private auto(): AutoSettings { return { ...DEFAULT_AUTO, ...this.d.auto?.() }; }

  /**
   * Makes the standard messages again after a change of call, report or CQ word. JT modes end with RRR instead of
   * RR73.
   */
  private remake() {
    this.st.msgs = standardMessages(this.d.me() || 'MYCALL', this.d.myGrid(), this.st.dxCall, this.st.report, this.auto().cqWord);
    if (JT_STYLE.has(this.mode())) this.st.msgs[3] = this.st.msgs[3].replace(/RR73$/, 'RRR');
  }

  /** Working a station (not just calling CQ or idle). */
  private inQso() { return this.st.enabled && !!this.st.dxCall && this.st.next !== 5; }

  /** Turn Auto CQ / Auto Call on or off. */
  setAuto(p: { cq?: boolean; call?: boolean }) {
    if (this.st.role !== 'normal' && (p.cq || p.call)) { this.emit('error', `Auto CQ and Auto Call are not for ${this.st.role === 'fox' ? 'the Fox: Enable TX works the callers' : 'a Hound'}`); this.changed(); return; }
    if (p.cq || p.call) this.held = false;
    const wasOn = this.st.autoCq || this.st.autoCall;
    if (p.cq !== undefined) this.st.autoCq = p.cq;
    if (p.call !== undefined) { this.st.autoCall = p.call; if (p.call) { this.calls.clear(); this.gaveUp.clear(); } }
    const isOn = this.st.autoCq || this.st.autoCall;
    // "stop after N QSOs" counts from when the automation is switched on
    if (isOn && !wasOn) { this.st.autoLeft = this.auto().stopAfter || undefined; this.autoSince = this.now(); }
    if (!isOn) this.st.autoLeft = undefined;
    if (wasOn && !isOn) this.restart(); // a QSO that goes on by hand gets its full number of calls
    if (p.cq && !this.st.enabled && !this.st.transmitting) {
      this.callCq();
      const c = this.callers()[0];
      if (c && this.st.enabled) this.work(c); // someone waits already
    }
    if (p.cq === false && !this.st.autoCall && this.st.enabled && this.st.next === 5) this.enable(false);
    this.changed();
  }

  /** Starts the 0.1 s timer that watches the periods. Nothing is sent before Enable TX. */
  start() {
    if (!this.timer) this.timer = setInterval(() => this.tick(), 100);
  }

  /** Halts, and stops the timer. */
  stop() {
    this.halt();
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Changes from the transmit panel. A new DX call starts a new QSO. */
  set(p: Partial<Pick<Ft8TxState, 'parity' | 'txFreq' | 'dxCall' | 'dxGrid' | 'report' | 'next' | 'freeText'>>) {
    if (p.dxCall !== undefined && p.dxCall.toUpperCase() !== this.st.dxCall) { this.qso = {}; this.restart(); }
    Object.assign(this.st, p);
    this.st.dxCall = this.st.dxCall.toUpperCase();
    this.st.dxGrid = this.st.dxGrid.toUpperCase();
    this.st.txFreq = Math.max(200, Math.min(3000, Math.round(this.st.txFreq)));
    if (this.st.role !== 'normal' && this.mode() !== 'FT8') this.setRole('normal');
    if (this.st.role === 'fox') { this.st.parity = 0; this.st.txFreq = Math.min(FOX_MAX, this.st.txFreq); }
    if (this.st.role === 'hound') {
      this.st.parity = 1;
      if (this.st.next !== 0 && this.st.next !== 2) this.st.next = 0; // a Hound sends Tx1 and Tx3 only
      if (p.txFreq !== undefined) this.houndFreq = this.st.txFreq;
    }
    this.remake();
    this.changed();
  }

  /** Why the transmit frequency must stay where it is now, in words for the user, or null. */
  private cannotMove(): string | null {
    if (this.st.role === 'hound') return 'A Hound moves by itself: no clear spot to look for';
    if (this.st.transmitting || this.st.tuning) return 'Transmitting now: look for a clear spot afterwards';
    // `listen`: our RR73 is out, but they may not have got it
    if (this.inQso() || this.listen || (this.st.role === 'fox' && this.fox.working().length)) return 'In a QSO: the transmit frequency stays until it is done';
    return null;
  }

  /** The room our signal takes in this mode; the Fox's signals lie side by side. Null: no transmit frequency to choose. */
  private shape(): SignalShape | null {
    const s = signalShape(this.mode(), this.d.period?.() ?? 15, this.d.submode?.());
    return s && this.st.role === 'fox' ? { ...s, width: s.width + (this.foxSet().slots - 1) * FOX_STEP } : s;
  }

  /** Looks for a clear spot for a signal of this shape in what was heard lately. */
  private findSpot(shape: SignalShape, calm: boolean): SpotAnswer {
    const wspr = this.isWspr(), fox = this.st.role === 'fox'; // the Fox's first signal goes up to FOX_MAX
    return pickSpot(this.d.heard?.() ?? [], {
      ...shape, freq: this.st.txFreq, now: this.now(), periodMs: this.periodMs(), calm,
      low: wspr ? WSPR_LOW : PASS_LOW, high: wspr ? WSPR_HIGH : fox ? FOX_MAX + shape.width : PASS_HIGH,
      parity: wspr ? null : this.st.parity,
    });
  }

  /**
   * Moves the transmit frequency to a clear spot and says so. `auto`: before a CQ, with the option on. Then it stays
   * more readily, and says something only when it moves.
   */
  clearSpot(auto = false) {
    const no = this.cannotMove();
    if (no) { if (!auto) this.emit('error', no); return; }
    const shape = this.shape();
    if (!shape) { if (!auto) this.emit('info', `${this.mode()} has no transmit frequency to choose`); return; }
    const a = this.findSpot(shape, auto);
    if (a.kind === 'move' || a.kind === 'stay') {
      if (a.kind === 'move') this.set({ txFreq: a.freq });
      this.st.clearSpot = { freq: this.st.txFreq, from: this.st.txFreq + shape.offset, to: this.st.txFreq + shape.offset + shape.width, at: this.now() };
      this.changed();
    }
    if (a.kind === 'move') this.emit('info', `Clear spot found: TX is now on ${a.freq} Hz (${a.gap} Hz free)`);
    else if (auto) return;
    else if (a.kind === 'stay') this.emit('info', `${a.freq} Hz is already clear: TX stays there`);
    else if (a.kind === 'full') this.emit('info', `No clear spot found: TX stays on ${this.st.txFreq} Hz`);
    else this.emit('info', a.ownSlot ? 'The slot you transmit in was not heard lately: stop transmitting for a few periods, then try again'
      : 'Not enough received yet to find a clear spot: try again after a few periods');
  }

  /** Enable TX on or off; switched on only when nothing prevents transmitting. */
  enable(on: boolean) {
    if (on) {
      const err = this.cannotTransmit();
      if (err) { this.emit('error', err); return; }
      this.held = false;
      if (!this.st.enabled && this.st.next === 5 && !this.st.freeText && this.st.role === 'normal' && !this.isWspr() && this.auto().clearSpot) this.clearSpot(true);
      this.restart();
      if (this.st.role === 'hound' && this.st.next === 0) this.houndMove();
    }
    this.st.enabled = on;
    this.houndOn = on;
    this.listen = null;
    // turned off by hand: Auto CQ and Auto Call would only switch it straight back on
    if (!on) { this.st.autoCq = false; this.st.autoCall = false; }
    this.changed();
  }

  /** Why transmitting is not possible, in words for the user, or null. */
  private cannotTransmit(): string | null {
    if (!this.d.me()) return 'Set your callsign in Settings before transmitting';
    const mode = this.mode();
    if (mode === 'FT8' && !this.d.ft8code()) return 'WSJT-X ft8code not found — it comes with WSJT-X, next to jt9';
    if (mode !== 'FT8' && !this.d.jt9?.()) return 'WSJT-X not found — its encoders are needed to transmit';
    if (this.st.role === 'fox') return this.foxCannot();
    if (this.st.role === 'hound' && !this.st.dxCall) return 'Double-click the Fox in the decode list first, or type its call';
    return null;
  }

  /** The Fox's extra rule: not on the usual FT8 frequencies. */
  private foxCannot(): string | null {
    const hz = this.d.dialHz();
    return foxTooClose(hz) ? `A Fox must stay off the usual FT8 frequencies: move the dial at least 3 kHz away from ${(hz / 1e6).toFixed(3)} MHz` : null;
  }

  /** FT8 DXpedition mode: the Fox sends in the even periods, the Hounds in the odd ones. */
  setRole(role: Ft8Role) {
    if (role === this.st.role) return;
    if (role !== 'normal' && this.mode() !== 'FT8') { this.emit('error', 'Fox and Hound is for FT8 only'); this.changed(); return; }
    this.halt();
    this.st.role = role;
    this.fox.reset();
    this.queue.clear();
    this.qso = {};
    this.st.dxCall = this.st.dxGrid = this.st.freeText = '';
    this.st.next = role === 'hound' ? 0 : 5;
    if (role === 'fox') { this.st.parity = 0; if (this.st.txFreq > FOX_MAX) this.st.txFreq = 300 + Math.floor(Math.random() * 300); }
    if (role === 'hound') { this.st.parity = 1; this.houndFreq = this.st.txFreq; this.houndMove(); }
    if (role === 'normal' && this.st.txFreq < 300) this.st.txFreq = 1500;
    this.remake();
    this.changed();
  }

  /** A Hound calls at 1000 Hz or above: below that is the Fox's. */
  private houndMove() {
    if (this.houndFreq < HOUND_MIN) this.houndFreq = HOUND_MIN + Math.floor(Math.random() * 1900);
    this.st.txFreq = this.houndFreq;
  }

  /** The stations waiting, the next one first. */
  private callers() { return sortCallers([...this.queue.values()], this.auto().callerOrder ?? 'distance'); }

  /** A waiting caller: work it now (or next, when busy), or drop it. */
  caller(call: string, drop = false) {
    const c = this.queue.get(call.toUpperCase());
    if (this.st.role === 'fox') { if (drop) this.fox.drop(call); else this.fox.first(call); }
    else if (c && drop) this.queue.delete(c.call);
    else if (c && (this.inQso() || this.listen)) c.first = true;
    else if (c) { const err = this.cannotTransmit(); if (err) this.emit('error', err); else { this.held = false; this.work(c); } }
    this.changed();
  }

  /** counts the halts: one that comes while a message is being made or the radio is being keyed counts too */
  private halts = 0;
  /** nothing arms the transmitter by itself until someone does it by hand */
  private held = false;
  /** Halt, and stay off: also when the station being worked calls again, or "always answer" is on. For when nobody may be watching. */
  hold() { this.held = true; this.halt(); }

  /** Stop transmitting now and disarm. */
  halt() {
    this.halts++;
    this.st.enabled = false;
    this.houndOn = false;
    this.listen = null;
    this.st.autoCq = false; // or it would call CQ again at once
    this.st.autoCall = false;
    this.d.stopPlay();
    this.stopTune?.();
    if (this.st.transmitting || this.st.tuning) this.d.rig()?.ptt(false).catch(() => undefined);
    this.st.transmitting = false;
    this.st.tuning = false;
    this.onAir(false);
    this.changed();
  }

  /** Steady carrier at the TX frequency for adjusting drive (up to 30 s). */
  async tune(on: boolean) {
    if (!on) { this.halt(); return; }
    if (this.st.transmitting || this.st.tuning) return;
    this.st.tuning = true;
    this.onAir(true);
    this.changed();
    let stopped = false;
    this.stopTune = () => { stopped = true; };
    try {
      const sp = this.splitPlan();
      const hz = await sp.apply() ? sp.playHz : this.st.txFreq;
      if (stopped) return; // halted while the split was being set
      await this.d.rig()?.ptt(true);
      if (stopped) return; // halted while the radio was being keyed
      await this.d.play(toneWave(hz, 30, RATE_OUT, this.d.level()), RATE_OUT, this.now() + 150);
    } catch (e) {
      this.emit('error', `Tune: ${(e as Error).message}`);
    } finally {
      await this.d.rig()?.ptt(false).catch(() => undefined);
      this.stopTune = null;
      this.st.tuning = false;
      this.onAir(false);
      if (!stopped) this.changed();
      else this.changed();
    }
  }

  /** Answer a decode the user double-clicked. */
  callStation(dec: Ft8Decode) {
    const me = this.d.me();
    if (this.st.role === 'fox') { this.foxPick(dec); return; }
    if (this.st.role === 'hound') { this.houndCall(dec); return; }
    const c = callFor(me, dec);
    if (!c) return;
    const slotIdx = Math.floor(dec.slot / this.periodMs());
    this.qso = { rstRcvd: c.rstRcvd, timeOn: this.now() };
    this.tries = 0;
    this.queue.delete(c.dx.toUpperCase());
    this.st.dxCall = c.dx.toUpperCase();
    this.st.dxGrid = c.grid.toUpperCase();
    this.st.report = dec.snr;
    this.st.next = c.next;
    this.st.freeText = '';
    this.st.parity = ((slotIdx + 1) % 2) as 0 | 1; // transmit in the other slot
    this.restart();
    this.remake();
    this.enable(true);
  }

  /** Calls CQ, dropping the DX station. */
  callCq() {
    if (this.st.role === 'hound') { this.emit('error', 'A Hound does not call CQ: double-click the Fox to call it'); return; }
    if (this.st.role === 'fox') { this.enable(true); return; } // the Fox calls CQ by itself when nobody waits
    this.tries = 0;
    this.st.dxCall = '';
    this.st.dxGrid = '';
    this.st.next = 5;
    this.st.freeText = '';
    this.qso = {};
    this.remake();
    this.enable(true);
  }

  /** New decodes: follow the QSO, keep the list of callers, and pick the next station. */
  onDecodes(decodes: Ft8Decode[]) {
    const me = this.d.me();
    if (!me) return;
    if (this.st.role === 'fox') { this.foxHears(me, decodes); return; }
    if (this.st.role === 'hound') { this.houndHears(me, decodes); return; }
    const o = this.auto();
    const armed = this.st.enabled;
    this.gather(me, decodes);
    if (this.held) { this.changed(); return; }
    // heard the period after our RR73 or last try: no need to wait any longer
    if (this.listen && (this.now() >= this.listen.slot + 1.5 * this.periodMs() || decodes.some(d => d.slot > this.listen!.slot))) this.listen = null;
    let acted = this.follow(me, decodes, armed);
    // Free: the next caller. Without Auto only one that calls now, as WSJT-X; with it everyone who waits.
    if (!acted && !this.listen && !this.inQso() && (armed || o.alwaysAnswer || this.autoOn())) {
      const c = this.callers().find(x => this.autoOn() || decodes.some(d => d.slot === x.slot));
      if (c) { this.work(c); acted = true; }
    }
    if (!acted) this.again(armed, o);
    this.changed();
    if (acted || this.listen || this.inQso() || this.st.transmitting || this.st.tuning) return;
    // Pounce: the station in the DX box is heard calling CQ or signing 73 — call it now.
    if (o.pounce && this.st.dxCall && !this.qso.logged) {
      const hit = candidates(me, decodes, true).find(c => c.call === this.st.dxCall);
      // you chose this station, so worked-before filters don't apply — but auto-ignore after the watchdog does
      if (hit && !this.isIgnored(hit.call, o)) { this.callStation(hit.dec); return; }
    }
    // Auto Call: free (idle or just calling CQ)? Call the best qualifying station.
    if (this.st.autoCall) {
      const pick = pickStation(me, decodes, o, (call, grid) => this.skip(call, grid, o), this.d.myGrid() ?? '');
      if (pick) this.callStation(pick);
    }
  }

  /** What the station we are working (or just worked) sends. True when it changes what goes out next. */
  private follow(me: string, decodes: Ft8Decode[], armed: boolean): boolean {
    const dx = this.st.dxCall;
    if (!dx) return false;
    for (const dec of decodes) {
      if (parseMsg(dec.msg)?.from !== dx) continue;
      this.st.report = dec.snr; // keep the report current
      const sent = this.st.next;
      const a = sequence(me, dx, sent, dec);
      if (a.kind === 'none') continue;
      if (a.kind === 'send') {
        if (!armed) this.st.enabled = true;
        if (a.dx) this.qso = { timeOn: this.now() };
        if (a.grid) this.st.dxGrid = a.grid;
        if (a.report !== undefined) this.st.report = a.report;
        if (a.rstRcvd) this.qso.rstRcvd = a.rstRcvd;
        this.st.next = a.next;
        if (a.dx) this.st.parity = this.other(dec.slot);
      } else {
        if (a.rstRcvd) this.qso.rstRcvd = a.rstRcvd;
        if (a.send !== undefined) {
          // missed our RR73 or 73 again and again: leave it, others may be waiting
          const f = this.finished.get(dx);
          if (this.qso.logged && this.autoOn() && f && ++f.again > MAX_AGAIN) return false;
          this.st.next = a.send;
          // They need our RR73 / 73 (again, if they missed it): make sure it goes out.
          if (sent >= 2) this.st.enabled = true;
        } else { this.st.enabled = false; this.complete(); } // their 73: done
      }
      if (a.kind === 'done' || a.next !== sent) this.tries = 0; // asking for the same again is no progress
      this.queue.delete(dx);
      this.progress();
      this.st.freeText = '';
      this.listen = null;
      this.remake();
      return true;
    }
    return false;
  }

  /** Who calls me besides the station I am working. */
  private gather(me: string, decodes: Ft8Decode[]) {
    const where = `${this.mode()}|${this.d.dialHz()}`;
    if (where !== this.queueFor) { this.queueFor = where; this.queue.clear(); this.finished.clear(); }
    const now = this.now();
    const myGrid = this.d.myGrid() ?? '';
    for (const d of decodes) {
      const p = parseMsg(d.msg);
      if (!p || p.cq || d.doubtful || !isCall(p.from)) continue;
      if (p.to !== me.toUpperCase()) { this.queue.delete(p.from); continue; } // working someone else now
      if (p.from === this.st.dxCall && (this.inQso() || this.listen)) continue;
      const x = p.extra;
      const r = /^(R?)([+-]\d\d)$/.exec(x);
      const next = isGrid(x) || x === '' ? 1 : !r ? -1 : r[1] ? (this.finished.has(p.from) ? 3 : -1) : 2;
      if (next < 0) continue;
      if (next === 3 && ++this.finished.get(p.from)!.again > MAX_AGAIN) continue;
      const was = this.queue.get(p.from);
      const grid = isGrid(x) ? x : was?.grid || this.finished.get(p.from)?.grid || this.d.gridOf?.(p.from) || '';
      this.queue.set(p.from, {
        call: p.from, grid, snr: d.snr, km: (myGrid && grid ? gridKm(myGrid, grid) : null) ?? -1,
        since: was?.since ?? d.slot, slot: d.slot, next, rst: r?.[2],
        first: was?.first || next === 3, // a missed RR73 takes one transmission: first
        later: this.gaveUp.has(p.from),
      });
    }
    for (const [call, c] of this.queue) if (now - c.slot > CALLER_PERIODS * this.periodMs()) this.queue.delete(call);
    for (const [call, f] of this.finished) if (now - f.at > 600_000) this.finished.delete(call);
  }

  /** The parity to answer in: the opposite of the period a message was heard in. */
  private other(slot: number) { return ((Math.floor(slot / this.periodMs()) + 1) % 2) as 0 | 1; }

  /** Answer a caller: its turn now. */
  private work(c: Caller & { next: number; rst?: string }) {
    const old = c.next === 3 ? this.finished.get(c.call) : undefined;
    this.queue.delete(c.call);
    this.qso = old ? { ...old.qso } : { timeOn: this.now(), rstRcvd: c.rst };
    this.st.dxCall = c.call;
    this.st.dxGrid = c.grid;
    this.st.report = c.snr;
    this.st.next = c.next;
    this.st.freeText = '';
    this.st.parity = this.other(c.slot);
    this.st.enabled = true;
    this.progress();
    this.tries = 0;
    this.listen = null;
    this.remake();
  }

  /** Not armed and not automatic: a finished QSO whose partner repeats its R-report still gets the RR73 again. */
  private again(armed: boolean, o: AutoSettings) {
    if (armed || o.alwaysAnswer || this.autoOn()) return;
    const c = this.callers().find(x => x.next === 3);
    if (c) this.work(c);
  }

  // ---------------- the Fox

  private foxKm = (call: string, grid: string) => {
    const g = grid || this.d.gridOf?.(call) || '', my = this.d.myGrid() ?? '';
    return (g && my ? gridKm(my, g) : null) ?? -1;
  };

  /** Decodes for the Fox: new callers, and answers in its QSOs. */
  private foxHears(me: string, decodes: Ft8Decode[]) {
    if (this.fox.hear(me, decodes, this.now(), this.foxKm, call => !!this.d.worked?.(call, false))) this.progress();
    this.changed();
  }

  /** Double-click as the Fox: that Hound is next. */
  private foxPick(dec: Ft8Decode) {
    const m = toMe(this.d.me(), dec.msg);
    if (!m) { this.emit('error', 'As the Fox you work the stations that call you'); return; }
    this.fox.hear(this.d.me(), [{ ...dec, slot: this.now() }], this.now(), this.foxKm, () => false);
    this.fox.first(m.from);
    this.changed();
  }

  // ---------------- a Hound

  /** A Hound double-clicked a decode: calls the Fox named in it. */
  private houndCall(dec: Ft8Decode) {
    if (this.other(dec.slot) !== 1) { this.emit('error', 'That is another Hound: the Fox sends in the even periods (:00 and :30)'); return; }
    const f = foxMessage(dec.msg), p = parseMsg(dec.msg);
    const call = f ? f.fox : p?.from ?? '';
    if (!isCall(call)) { this.emit('error', 'The Fox\'s call is not in that message: wait for its CQ, or type the call'); return; }
    if (call !== this.st.dxCall || this.qso.logged) this.qso = {};
    this.qso.timeOn ??= this.now();
    this.st.dxCall = call;
    this.st.dxGrid = p?.cq && isGrid(p.extra) ? p.extra : this.d.gridOf?.(call) ?? '';
    this.st.report = dec.snr;
    this.st.next = 0;
    this.st.freeText = '';
    this.houndMove();
    this.remake();
    this.enable(true);
    this.houndHears(this.d.me(), [dec]);
  }

  /** Decodes for a Hound: the Fox's report moves it to the Fox's frequency, RR73 ends the QSO. */
  private houndHears(me: string, decodes: Ft8Decode[]) {
    const fox = baseCall(this.st.dxCall);
    if (!fox) return;
    for (const dec of decodes) {
      const m = toMe(me, dec.msg);
      // '...': the Fox's call came as a hash we can't read; down there it is the Fox
      if (!m || dec.doubtful || !(baseCall(m.from) === fox || (/^\.+$/.test(m.from) && dec.freq < HOUND_MIN))) continue;
      if (/^[+-]\d\d$/.test(m.extra) && this.houndOn && !this.qso.logged) {
        // its report: answer on the Fox's own frequency
        this.qso.rstRcvd = m.extra;
        this.st.report = dec.snr;
        this.st.next = 2;
        this.st.txFreq = Math.max(200, dec.freq);
        this.houndFox = dec.freq;
        this.st.enabled = true;
        this.progress();
      } else if (/^(RR73|RRR)$/.test(m.extra) && this.qso.rstRcvd) {
        // done: a Hound sends no 73
        this.st.enabled = this.houndOn = false;
        this.st.next = 0;
        this.complete();
        this.st.txFreq = this.houndFreq;
      } else continue;
      this.remake();
      break;
    }
    this.changed();
  }
  private houndFox = 0;
  /** calling a Fox, also when the 5 minutes are over; off once TX is switched off by hand */
  private houndOn = false;

  /** stations ignored after the watchdog, with when */
  private ignored = new Map<string, number>();

  /** auto-ignored after the watchdog, and not yet expired */
  private isIgnored(call: string, o: AutoSettings): boolean {
    const t = this.ignored.get(call);
    if (t === undefined) return false;
    if (o.ignoreResetMin && this.now() - t > o.ignoreResetMin * 60_000) { this.ignored.delete(call); return false; }
    return true;
  }

  /** Whether Auto passes this station by: given up, ignored, or worked before as the settings say. */
  private skip(call: string, grid: string, o: AutoSettings): boolean {
    if (this.gaveUp.has(call) || this.isIgnored(call, o)) return true;
    if (o.skipWorked && this.d.worked?.(call, false)) return true;
    if (o.skipCallAny && this.d.worked?.(call, true)) return true;
    if (grid && o.skipGridBand && this.d.workedGrid?.(grid, false)) return true;
    if (grid && o.skipGridAny && this.d.workedGrid?.(grid, true)) return true;
    return false;
  }

  /** The QSO is done: logs it, or asks to, and counts it for Auto's limit. Runs once per QSO. */
  private complete() {
    if (!this.st.dxCall || this.qso.logged) return;
    this.qso.logged = true;
    this.finished.set(this.st.dxCall, { at: this.now(), grid: this.st.dxGrid, qso: this.qso, again: 0 });
    // Auto CQ and Auto Call run unattended: their QSOs are logged without asking
    const byAuto = this.st.autoCq || this.st.autoCall;
    if (byAuto && this.st.autoLeft !== undefined) {
      this.st.autoLeft--;
      if (this.st.autoLeft <= 0) {
        this.st.autoCq = false;
        this.st.autoCall = false;
        this.st.autoLeft = undefined;
        this.emit('error', 'Auto CQ / Auto Call finished: QSO limit reached');
      }
    }
    const now = this.now();
    const q: Ft8Qso = {
      call: this.st.dxCall, grid: this.st.dxGrid || undefined,
      rstSent: this.qso.rstSent ?? fmtReport(this.st.report), rstRcvd: this.qso.rstRcvd,
      freqHz: this.d.dialHz() + this.st.txFreq, mode: this.mode(), timeOn: this.qso.timeOn ?? now, timeOff: now,
      myCall: this.d.me(), myGrid: this.d.myGrid(),
    };
    if (this.st.pendingLog?.call === q.call) return; // already waiting
    if (this.d.autoLog() || byAuto) this.logQso(q).catch(e => this.emit('error', `Log: ${(e as Error).message}`));
    else { this.st.pendingLog = q; this.changed(); }
  }

  /** Logs a finished QSO (the pending one unless given) and tells where it went. */
  async logQso(q = this.st.pendingLog) {
    if (!q) return;
    const where = await this.d.log(q);
    if (this.st.pendingLog === q) this.st.pendingLog = undefined;
    this.emit('logged', { qso: q, where });
    // Settings → Logging: clear the DX call and grid (only if still on this QSO)
    if (this.d.clearAfterLog?.() && this.st.dxCall === q.call.toUpperCase()) { this.set({ dxCall: '', dxGrid: '' }); return; }
    this.changed();
  }

  /** The user does not want this QSO logged. */
  dismissLog() { this.st.pendingLog = undefined; this.changed(); }

  /** audio made ahead of our next slot, so keying isn't delayed by encoding */
  private prepared: { slot: number; key: string; audio: Audio } | null = null;

  /** The mode of the FT8 screen. */
  private mode(): DigiMode { return this.d.mode?.() ?? 'FT8'; }
  /** The T/R period in ms. */
  private periodMs() { return Math.round((this.d.period?.() ?? 15) * 1000); }
  /** WSPR is a beacon: no QSOs, and only some periods are used. */
  private isWspr() { return this.mode() === 'WSPR'; }

  /** The Fox's messages for the next transmission. */
  private foxPlan(): FoxPlan { return this.fox.plan(this.d.me(), this.st.msgs[5].toUpperCase(), this.foxSet()); }

  /** The text that goes out next: Fox, WSPR, free text or the chosen standard message. */
  private nextMsg() {
    if (this.st.role === 'fox') return this.foxPlan().messages.join(FOX_JOIN);
    if (this.isWspr()) {
      const w = this.d.wspr?.() ?? { dbm: 37, pct: 20 };
      return `${this.d.me()} ${grid4(this.d.myGrid())} ${w.dbm}`.toUpperCase();
    }
    return (this.st.freeText || this.st.msgs[this.st.next]).toUpperCase();
  }

  /** Tones and waveform for `msg` in the current mode. */
  private async makeAudio(msg: string, freq: number): Promise<Audio> {
    const mode = this.mode();
    if (mode === 'FT8') {
      const code = this.d.ft8code();
      if (!code) throw new Error('ft8code not found');
      const encode = (m: string) => this.d.encode?.(m) ?? encodeFt8(code, m);
      const parts = msg.split(FOX_JOIN);
      if (parts.length > 1) {
        // the Fox: one signal each, 60 Hz apart, together as loud as one alone
        const encs = await Promise.all(parts.map(encode));
        return { wave: mixWaves(encs.map((e, i) => ft8Wave(e.tones, freq + i * FOX_STEP, RATE_OUT, 1)), this.d.level()),
          rate: RATE_OUT, startMs: 500, decoded: encs.map(e => e.decoded).join(FOX_JOIN), kind: 'Fox' };
      }
      const enc = await encode(msg);
      return { wave: ft8Wave(enc.tones, freq, RATE_OUT, this.d.level()), rate: RATE_OUT, startMs: 500, decoded: enc.decoded, kind: enc.kind };
    }
    const jt9 = this.d.jt9?.();
    if (!jt9) throw new Error('WSJT-X not found');
    const a = await makeTxAudio({ jt9, mode, period: this.d.period?.() ?? 15, submode: this.d.submode?.(), msg, f0: freq, rate: RATE_OUT, amplitude: this.d.level() });
    return { wave: a.samples, rate: a.rate, startMs: a.startMs, decoded: a.decoded, kind: a.kind };
  }

  /** Everything the audio depends on; prepared audio is only used while this is unchanged. */
  private audioKey(msg: string, hz: number) { return `${this.mode()}|${this.d.period?.()}|${this.d.submode?.()}|${hz}|${msg}`; }

  /** Makes the audio before its period starts: the encoder is an outside program and takes a moment. */
  private async prepare(slot: number) {
    const msg = this.nextMsg();
    const hz = this.splitPlan().playHz, key = this.audioKey(msg, hz);
    if (this.prepared?.slot === slot && this.prepared.key === key) return;
    this.prepared = { slot, key, audio: await this.makeAudio(msg, hz) };
  }

  /** WSPR: transmit in a random share of periods (never two in a row), like WSJT-X. */
  private wsprWants(slot: number) {
    // asked many times, for this period and the next one: drawn once for each, and only a period that was sent in holds back the next
    let want = this.wsprDrawn.get(slot);
    if (want === undefined) {
      want = Math.random() * 100 < (this.d.wspr?.().pct ?? 20);
      this.wsprDrawn.set(slot, want);
      for (const s of this.wsprDrawn.keys()) if (this.wsprDrawn.size > 3) this.wsprDrawn.delete(s);
    }
    return want && this.lastTxSlot !== slot - this.periodMs();
  }
  private wsprDrawn = new Map<number, boolean>();

  /** Why calling must stop now, in words for the user, or null. These limits are a safety stop. */
  private limitReached(): string | null {
    const now = this.now();
    const autoMin = this.d.autoStopMin(), calls = this.d.stopCalls();
    const over = (since: number, min: number) => min > 0 && now - since > min * 60_000;
    if (this.isWspr()) return over(this.callingSince, autoMin) ? `WSPR beacon stopped after ${autoMin} minutes` : null;
    if (this.autoOn()) return over(this.autoSince, autoMin) ? `Auto CQ / Auto Call turned off: no answer in ${autoMin} minutes` : null;
    if (this.st.role === 'hound' && over(this.callingSince, HOUND_MIN_CALLING)) return `Stopped calling: no answer in ${HOUND_MIN_CALLING} minutes`;
    return calls > 0 && this.callsSent >= calls ? `Stopped calling: no answer to ${calls} call${calls === 1 ? '' : 's'}` : null;
  }

  /** Ends calling at a limit, and the automation with it. */
  private stopAtLimit(why: string) {
    // WSJT-Z "Auto ignore": don't call this station again for a while
    if (this.st.enabled && this.st.role !== 'hound' && this.auto().autoIgnore && this.st.dxCall && this.st.next !== 5) this.ignored.set(this.st.dxCall, this.now());
    this.st.enabled = false;
    this.st.autoCq = false;
    this.st.autoCall = false;
    this.st.autoLeft = undefined;
    this.listen = null;
    this.emit('error', why);
    this.changed();
  }

  /**
   * Every 0.1 s: lets Auto pick the next station, prepares the audio, and starts a transmission when its period
   * begins.
   */
  private tick() {
    if (this.listen && this.now() > this.listen.until) this.listen = null;
    // Auto stops on time, also while it only listens for a station to call
    if (this.autoOn() && !this.st.transmitting && !this.st.tuning) {
      const why = this.limitReached();
      if (why) { this.stopAtLimit(why); return; }
    }
    // Auto, and free (a QSO done and heard out, or a station given up): the next caller, and CQ when nobody waits
    if (!this.st.enabled && this.autoOn() && !this.listen && !this.st.transmitting && !this.st.tuning && this.d.me() && !this.isWspr()) {
      const c = this.callers()[0];
      if (c) { this.work(c); this.changed(); } else if (this.st.autoCq) this.callCq();
    }
    if (!this.st.enabled || this.st.transmitting || this.st.tuning || this.d.carrier?.()) return;
    const now = this.now();
    const P = this.periodMs();
    const slot = Math.floor(now / P) * P;
    const upcoming = slot + P;
    const ours = (s: number) => (this.isWspr() ? this.wsprWants(s) : (s / P) % 2 === this.st.parity);
    if (upcoming - now < 1500 && ours(upcoming)) this.prepare(upcoming).catch(() => undefined);
    if (!ours(slot) || slot === this.lastTxSlot) return;
    if (now - slot > (P >= 15000 ? 2500 : 1000)) return; // too late to start in this slot
    // checked when a call is due, so the answer to the last one has been heard
    const why = this.limitReached();
    if (why) { this.stopAtLimit(why); return; }
    this.lastTxSlot = slot;
    this.callsSent++;
    this.transmit(slot).catch(e => {
      this.emit('error', `Transmit: ${(e as Error).message}`);
      this.d.rig()?.ptt(false).catch(() => undefined);
      this.st.transmitting = false;
      this.onAir(false);
      this.changed();
    });
  }

  /**
   * One transmission: keys the radio, plays the audio, unkeys. `halts` is compared after every wait, so Halt TX in
   * between stops it.
   */
  private async transmit(slot: number) {
    const fox = this.st.role === 'fox' ? this.foxPlan() : null;
    const no = fox && this.foxCannot();
    if (no) { this.halt(); this.emit('error', no); return; }
    const halts = this.halts;
    const msg = fox ? fox.messages.join(FOX_JOIN) : this.nextMsg();
    const sentIdx = fox || this.st.freeText || this.isWspr() ? -1 : this.st.next;
    const sp = this.splitPlan();
    const p = this.prepared;
    let audio = p && p.slot === slot && p.key === this.audioKey(msg, sp.playHz) ? p.audio : await this.makeAudio(msg, sp.playHz);
    this.prepared = null;
    if (halts !== this.halts) return; // halted while the message was being made
    if (audio.decoded.replace(/\s+/g, ' ') !== msg.replace(/\s+/g, ' ')) this.emit('error', `Sent as "${audio.decoded}" (${audio.kind})`);
    this.st.transmitting = true;
    this.onAir(true);
    this.st.lastSent = msg;
    if (sentIdx === 1 || sentIdx === 2) this.qso.rstSent = fmtReport(this.st.report);
    this.changed();
    const rig = this.d.rig();
    // no split after all: the tone the user chose, or the signal would be on another frequency
    if (!await sp.apply() && halts === this.halts) audio = await this.makeAudio(msg, this.st.txFreq);
    if (halts !== this.halts) return; // halted while the split was being set: halt has put it back
    await rig?.ptt(true);
    if (halts !== this.halts) { await rig?.ptt(false); return; } // halted while the radio was being keyed
    // each mode's signal starts a set time into the period (FT8 0.5 s, FT4 0.3 s, most others 1 s)
    await this.d.play(audio.wave, audio.rate, Math.max(slot + audio.startMs, this.now() + 200));
    await rig?.ptt(false);
    const halted = !this.st.transmitting;
    this.st.transmitting = false;
    this.onAir(false);
    if (fox) { if (!halted) this.foxSent(fox); this.changed(); return; }
    if (this.st.role === 'hound') {
      // not heard on the Fox's own frequency: the next R-report goes out 300 Hz away
      if (sentIdx === 2 && this.st.next === 2) this.st.txFreq = this.houndFox <= 600 ? this.houndFox + 300 : this.houndFox - 300;
      this.changed();
      return;
    }
    const P = this.periodMs();
    // before anything else goes out: hear what they send in the next period
    const hearOut = () => { if (!halted) this.listen = { slot, until: slot + 2 * P + (P >= 15000 ? 1500 : 600) }; };
    // RR73 or 73 sent: the QSO is complete. Stop; if they repeat their
    // R-report (missed our RR73), the sequencer re-arms and sends it again.
    if (sentIdx === 3 || sentIdx === 4) {
      this.complete();
      this.st.enabled = false;
      hearOut();
    }
    // Auto: a caller we answered that went quiet doesn't hold up the others.
    if ((sentIdx === 1 || sentIdx === 2) && this.autoOn() && this.st.enabled && ++this.tries >= this.auto().maxCalls) {
      this.gaveUp.add(this.st.dxCall); // its next turn comes after the others'
      this.st.enabled = false;
      hearOut();
      this.emit('error', `Nothing more from ${this.st.dxCall} after ${this.tries} tries — moving on`);
    }
    // Auto Call: a station that doesn't answer gets maxCalls tries, then we move on.
    if (sentIdx === 0 && this.st.autoCall && this.st.dxCall) {
      const n = (this.calls.get(this.st.dxCall) ?? 0) + 1;
      this.calls.set(this.st.dxCall, n);
      if (n >= this.auto().maxCalls) {
        this.gaveUp.add(this.st.dxCall);
        this.st.enabled = false;
        hearOut();
        this.emit('error', `No answer from ${this.st.dxCall} after ${n} calls — moving on`);
      }
    }
    this.changed();
  }

  /** The Fox's transmission is out: log the QSOs it finished. */
  private foxSent(plan: FoxPlan) {
    const now = this.now();
    for (const q of this.fox.sent(plan, now)) {
      this.progress();
      this.logQso({
        call: q.call, grid: q.grid || undefined, rstSent: q.sent, rstRcvd: q.rcvd, freqHz: this.d.dialHz() + this.st.txFreq,
        mode: 'FT8', timeOn: q.start, timeOff: now, myCall: this.d.me(), myGrid: this.d.myGrid(),
      }).catch(e => this.emit('error', `Log: ${(e as Error).message}`));
    }
  }
}
