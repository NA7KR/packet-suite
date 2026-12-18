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
import type { AutoSettings, DigiMode, Ft8Decode, Ft8Qso, Ft8TxState } from '../shared/types';
import { DEFAULT_AUTO, gridKm } from '../shared/modes';
import { makeTxAudio } from './txmodes';
import type { Rig } from './rig';

// ---------------------------------------------------------------- messages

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

export interface Parsed {
  to: string;
  from: string;
  /** grid, report (-12), R-report (R-12), RRR, RR73, 73, or '' */
  extra: string;
  cq: boolean;
}

const isGrid = (w: string) => /^[A-R]{2}\d{2}$/i.test(w) && w.toUpperCase() !== 'RR73';
const isCall = (w: string) => /\d/.test(w) && /[A-Z]/i.test(w) && w.length >= 3;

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

export function toneWave(f: number, seconds: number, rate = 48000, amplitude = 0.5): Float32Array {
  const n = Math.round(seconds * rate);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = amplitude * Math.sin((2 * Math.PI * f * i) / rate);
  return out;
}

// ---------------------------------------------------------------- controller

export interface TxDeps {
  me(): string;
  myGrid(): string | undefined;
  ft8code(): string | null;
  rig(): Rig | null;
  rigLabel(): string;
  /** play at wall time startMs; resolves when done (or stopped) */
  play(samples: Float32Array, rate: number, startMs: number): Promise<void>;
  stopPlay(): void;
  level(): number;
  watchdogMin(): number;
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
  /** current mode, T/R period (s) and submode; FT8 / 15 s if not given */
  mode?(): DigiMode;
  period?(): number;
  submode?(): string | undefined;
  /** WSJT-X's jt9 (its encoders sit beside it) */
  jt9?(): string | null;
  /** WSPR beacon: power to report, and share of periods to transmit in */
  wspr?(): { dbm: number; pct: number };
  now?: () => number;
}

const RATE_OUT = 48000;

interface Audio { wave: Float32Array; rate: number; startMs: number; decoded: string; kind: string }

/** JT65, JT9 and JT4 end with RRR (their 72-bit messages have no RR73). */
const JT_STYLE = new Set<DigiMode>(['JT65', 'JT9', 'JT4']);

/** Events: 'state' (Ft8TxState), 'logged' ({qso, where}), 'error' (text). */
export class Ft8Tx extends EventEmitter {
  st: Ft8TxState = {
    enabled: false, transmitting: false, tuning: false, parity: 0, txFreq: 1500,
    dxCall: '', dxGrid: '', report: -10, msgs: [], next: 5, freeText: '', rig: '', autoCq: false, autoCall: false,
  };
  /** Auto Call: unanswered Tx1 calls per station, and stations given up on */
  private calls = new Map<string, number>();
  private gaveUp = new Set<string>();
  private timer: NodeJS.Timeout | null = null;
  private lastTxSlot = 0;
  /** when we were on the air (sending or tuning), newest last; `to` is unset while still on */
  private onAirTimes: { from: number; to?: number }[] = [];

  private onAir(on: boolean) {
    const last = this.onAirTimes[this.onAirTimes.length - 1];
    if (on) {
      if (last && last.to === undefined) return;
      this.onAirTimes.push({ from: this.now() });
      if (this.onAirTimes.length > 20) this.onAirTimes.shift();
    } else if (last && last.to === undefined) last.to = this.now();
  }

  /** Were we on the air for more than a second between these times? What is heard then is our own signal. */
  sentDuring(from: number, to: number): boolean {
    const now = this.now();
    return this.onAirTimes.some(t => Math.min(to, t.to ?? now) - Math.max(from, t.from) > 1000);
  }
  private callingSince = 0;
  private qso: { rstSent?: string; rstRcvd?: string; timeOn?: number; logged?: boolean } = {};
  private stopTune: (() => void) | null = null;
  private readonly now: () => number;

  constructor(private d: TxDeps) {
    super();
    this.now = d.now ?? Date.now;
    this.remake();
  }

  state(): Ft8TxState {
    return { ...this.st, rig: this.d.rigLabel(), msgs: [...this.st.msgs], autoIgnored: [...this.ignored.keys()] };
  }

  /** Clear the auto-ignore list (or one station). */
  unignore(call?: string) {
    if (call) this.ignored.delete(call.toUpperCase()); else this.ignored.clear();
    this.changed();
  }
  private changed() { this.emit('state', this.state()); }

  private auto(): AutoSettings { return { ...DEFAULT_AUTO, ...this.d.auto?.() }; }

  private remake() {
    this.st.msgs = standardMessages(this.d.me() || 'MYCALL', this.d.myGrid(), this.st.dxCall, this.st.report, this.auto().cqWord);
    if (JT_STYLE.has(this.mode())) this.st.msgs[3] = this.st.msgs[3].replace(/RR73$/, 'RRR');
  }

  /** Working a station (not just calling CQ or idle). */
  private inQso() { return this.st.enabled && !!this.st.dxCall && this.st.next !== 5; }

  /** Turn Auto CQ / Auto Call on or off. */
  setAuto(p: { cq?: boolean; call?: boolean }) {
    const wasOn = this.st.autoCq || this.st.autoCall;
    if (p.cq !== undefined) this.st.autoCq = p.cq;
    if (p.call !== undefined) { this.st.autoCall = p.call; if (p.call) { this.calls.clear(); this.gaveUp.clear(); } }
    const isOn = this.st.autoCq || this.st.autoCall;
    // "stop after N QSOs" counts from when the automation is switched on
    if (isOn && !wasOn) this.st.autoLeft = this.auto().stopAfter || undefined;
    if (!isOn) this.st.autoLeft = undefined;
    if (p.cq && !this.st.enabled && !this.st.transmitting) this.callCq();
    if (p.cq === false && !this.st.autoCall && this.st.enabled && this.st.next === 5) this.enable(false);
    this.changed();
  }

  start() {
    if (!this.timer) this.timer = setInterval(() => this.tick(), 100);
  }

  stop() {
    this.halt();
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  set(p: Partial<Pick<Ft8TxState, 'parity' | 'txFreq' | 'dxCall' | 'dxGrid' | 'report' | 'next' | 'freeText'>>) {
    if (p.dxCall !== undefined && p.dxCall.toUpperCase() !== this.st.dxCall) { this.qso = {}; this.callingSince = this.now(); }
    Object.assign(this.st, p);
    this.st.dxCall = this.st.dxCall.toUpperCase();
    this.st.dxGrid = this.st.dxGrid.toUpperCase();
    this.st.txFreq = Math.max(200, Math.min(3000, Math.round(this.st.txFreq)));
    this.remake();
    this.changed();
  }

  enable(on: boolean) {
    if (on) {
      const err = this.cannotTransmit();
      if (err) { this.emit('error', err); return; }
      this.callingSince = this.now();
    }
    this.st.enabled = on;
    // turned off by hand: Auto CQ and Auto Call would only switch it straight back on
    if (!on) { this.st.autoCq = false; this.st.autoCall = false; }
    this.changed();
  }

  private cannotTransmit(): string | null {
    if (!this.d.me()) return 'Set your callsign in Settings before transmitting';
    const mode = this.mode();
    if (mode === 'FT8' && !this.d.ft8code()) return 'WSJT-X ft8code not found — it comes with WSJT-X, next to jt9';
    if (mode !== 'FT8' && !this.d.jt9?.()) return 'WSJT-X not found — its encoders are needed to transmit';
    return null;
  }

  /** Stop transmitting now and disarm. */
  halt() {
    this.st.enabled = false;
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
      await this.d.rig()?.ptt(true);
      await this.d.play(toneWave(this.st.txFreq, 30, RATE_OUT, this.d.level()), RATE_OUT, this.now() + 150);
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
    const c = callFor(me, dec);
    if (!c) return;
    const slotIdx = Math.floor(dec.slot / this.periodMs());
    this.qso = { rstRcvd: c.rstRcvd, timeOn: this.now() };
    this.st.dxCall = c.dx.toUpperCase();
    this.st.dxGrid = c.grid.toUpperCase();
    this.st.report = dec.snr;
    this.st.next = c.next;
    this.st.freeText = '';
    this.st.parity = ((slotIdx + 1) % 2) as 0 | 1; // transmit in the other slot
    this.callingSince = this.now();
    this.remake();
    this.enable(true);
  }

  callCq() {
    this.st.dxCall = '';
    this.st.dxGrid = '';
    this.st.next = 5;
    this.st.freeText = '';
    this.qso = {};
    this.remake();
    this.enable(true);
  }

  /** New decodes: follow the QSO. */
  onDecodes(decodes: Ft8Decode[]) {
    const me = this.d.me();
    if (!me) return;
    const o = this.auto();
    const armed = this.st.enabled;
    let acted = false;
    for (const dec of decodes) {
      // keep the report current for the station we're working
      const p = parseMsg(dec.msg);
      if (p && this.st.dxCall && p.from === this.st.dxCall) this.st.report = dec.snr;
      const fromDx = !!p && !!this.st.dxCall && p.from === this.st.dxCall;
      // Not armed: still follow up with our last station, and answer callers if allowed.
      const sent = armed || fromDx ? this.st.next : o.alwaysAnswer ? 5 : -1;
      if (sent < 0) continue;
      const a = sequence(me, armed || fromDx ? this.st.dxCall : '', sent, dec);
      if (a.kind === 'none') continue;
      acted = true;
      if (a.kind === 'send') {
        if (!armed) { this.st.enabled = true; this.callingSince = this.now(); }
        if (a.dx) { this.st.dxCall = a.dx; this.qso = { timeOn: this.now() }; }
        if (a.grid !== undefined && a.grid) this.st.dxGrid = a.grid;
        if (a.report !== undefined) this.st.report = a.report;
        if (a.rstRcvd) this.qso.rstRcvd = a.rstRcvd;
        this.st.next = a.next;
        if (a.dx) this.st.parity = ((Math.floor(dec.slot / this.periodMs()) + 1) % 2) as 0 | 1;
        this.callingSince = this.now();
      } else {
        if (a.rstRcvd) this.qso.rstRcvd = a.rstRcvd;
        if (a.send !== undefined) {
          this.st.next = a.send;
          this.callingSince = this.now();
          // They need our RR73 / 73 (again, if they missed it): make sure it goes out.
          if (sent >= 2) this.st.enabled = true;
        } else { this.st.enabled = false; this.complete(); } // their 73: done
      }
      this.st.freeText = '';
      this.remake();
      this.changed();
      break;
    }
    if (acted || this.inQso() || this.st.transmitting || this.st.tuning) return;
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

  /** stations ignored after the watchdog, with when */
  private ignored = new Map<string, number>();

  /** auto-ignored after the watchdog, and not yet expired */
  private isIgnored(call: string, o: AutoSettings): boolean {
    const t = this.ignored.get(call);
    if (t === undefined) return false;
    if (o.ignoreResetMin && this.now() - t > o.ignoreResetMin * 60_000) { this.ignored.delete(call); return false; }
    return true;
  }

  private skip(call: string, grid: string, o: AutoSettings): boolean {
    if (this.gaveUp.has(call) || this.isIgnored(call, o)) return true;
    if (o.skipWorked && this.d.worked?.(call, false)) return true;
    if (o.skipCallAny && this.d.worked?.(call, true)) return true;
    if (grid && o.skipGridBand && this.d.workedGrid?.(grid, false)) return true;
    if (grid && o.skipGridAny && this.d.workedGrid?.(grid, true)) return true;
    return false;
  }

  private complete() {
    if (!this.st.dxCall || this.qso.logged) return;
    this.qso.logged = true;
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

  async logQso(q = this.st.pendingLog) {
    if (!q) return;
    const where = await this.d.log(q);
    if (this.st.pendingLog === q) this.st.pendingLog = undefined;
    this.emit('logged', { qso: q, where });
    // Settings → Logging: clear the DX call and grid (only if still on this QSO)
    if (this.d.clearAfterLog?.() && this.st.dxCall === q.call.toUpperCase()) { this.set({ dxCall: '', dxGrid: '' }); return; }
    this.changed();
  }

  dismissLog() { this.st.pendingLog = undefined; this.changed(); }

  /** audio made ahead of our next slot, so keying isn't delayed by encoding */
  private prepared: { slot: number; key: string; audio: Audio } | null = null;

  private mode(): DigiMode { return this.d.mode?.() ?? 'FT8'; }
  private periodMs() { return Math.round((this.d.period?.() ?? 15) * 1000); }
  private isWspr() { return this.mode() === 'WSPR'; }

  private nextMsg() {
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
      const enc = await encodeFt8(code, msg);
      return { wave: ft8Wave(enc.tones, freq, RATE_OUT, this.d.level()), rate: RATE_OUT, startMs: 500, decoded: enc.decoded, kind: enc.kind };
    }
    const jt9 = this.d.jt9?.();
    if (!jt9) throw new Error('WSJT-X not found');
    const a = await makeTxAudio({ jt9, mode, period: this.d.period?.() ?? 15, submode: this.d.submode?.(), msg, f0: freq, rate: RATE_OUT, amplitude: this.d.level() });
    return { wave: a.samples, rate: a.rate, startMs: a.startMs, decoded: a.decoded, kind: a.kind };
  }

  private audioKey(msg: string) { return `${this.mode()}|${this.d.period?.()}|${this.d.submode?.()}|${this.st.txFreq}|${msg}`; }

  private async prepare(slot: number) {
    const msg = this.nextMsg();
    const key = this.audioKey(msg);
    if (this.prepared?.slot === slot && this.prepared.key === key) return;
    this.prepared = { slot, key, audio: await this.makeAudio(msg, this.st.txFreq) };
  }

  /** WSPR: transmit in a random share of periods (never two in a row), like WSJT-X. */
  private wsprWants(slot: number) {
    if (this.wsprSlot?.slot !== slot) {
      const pct = this.d.wspr?.().pct ?? 20;
      const prevTx = this.wsprSlot?.tx && this.wsprSlot.slot === slot - this.periodMs();
      this.wsprSlot = { slot, tx: !prevTx && Math.random() * 100 < pct };
    }
    return this.wsprSlot.tx;
  }
  private wsprSlot: { slot: number; tx: boolean } | null = null;

  private tick() {
    // Auto CQ: back to CQ whenever we're idle (after a QSO, or after giving up on a station)
    if (!this.st.enabled && this.st.autoCq && !this.st.transmitting && !this.st.tuning && this.d.me() && !this.isWspr()) this.callCq();
    if (!this.st.enabled || this.st.transmitting || this.st.tuning) return;
    const now = this.now();
    const P = this.periodMs();
    const slot = Math.floor(now / P) * P;
    const upcoming = slot + P;
    const ours = (s: number) => (this.isWspr() ? this.wsprWants(s) : (s / P) % 2 === this.st.parity);
    if (upcoming - now < 1500 && ours(upcoming)) this.prepare(upcoming).catch(() => undefined);
    if (!ours(slot) || slot === this.lastTxSlot) return;
    if (now - slot > (P >= 15000 ? 2500 : 1000)) return; // too late to start in this slot
    const wd = this.d.watchdogMin();
    if (wd > 0 && now - this.callingSince > wd * 60_000) {
      this.st.enabled = false;
      // WSJT-Z "Auto ignore": don't call this station again for a while
      if (this.auto().autoIgnore && this.st.dxCall && this.st.next !== 5) this.ignored.set(this.st.dxCall, now);
      // the watchdog is a safety stop: it ends the automation too
      const wasAuto = this.st.autoCq || this.st.autoCall;
      this.st.autoCq = false;
      this.st.autoCall = false;
      this.emit('error', `Stopped calling: no progress in ${wd} minutes (watchdog)${wasAuto ? '; Auto CQ / Auto Call turned off' : ''}`);
      this.changed();
      return;
    }
    this.lastTxSlot = slot;
    this.transmit(slot).catch(e => {
      this.emit('error', `Transmit: ${(e as Error).message}`);
      this.d.rig()?.ptt(false).catch(() => undefined);
      this.st.transmitting = false;
      this.onAir(false);
      this.changed();
    });
  }

  private async transmit(slot: number) {
    const msg = this.nextMsg();
    const sentIdx = this.st.freeText || this.isWspr() ? -1 : this.st.next;
    const p = this.prepared;
    const audio = p && p.slot === slot && p.key === this.audioKey(msg) ? p.audio : await this.makeAudio(msg, this.st.txFreq);
    this.prepared = null;
    if (audio.decoded.replace(/\s+/g, ' ') !== msg.replace(/\s+/g, ' ')) this.emit('error', `Sent as "${audio.decoded}" (${audio.kind})`);
    this.st.transmitting = true;
    this.onAir(true);
    this.st.lastSent = msg;
    if (sentIdx === 1 || sentIdx === 2) this.qso.rstSent = fmtReport(this.st.report);
    this.changed();
    const rig = this.d.rig();
    await rig?.ptt(true);
    // each mode's signal starts a set time into the period (FT8 0.5 s, FT4 0.3 s, most others 1 s)
    await this.d.play(audio.wave, audio.rate, Math.max(slot + audio.startMs, this.now() + 200));
    await rig?.ptt(false);
    this.st.transmitting = false;
    this.onAir(false);
    // RR73 or 73 sent: the QSO is complete. Stop; if they repeat their
    // R-report (missed our RR73), the sequencer re-arms and sends it again.
    if (sentIdx === 3 || sentIdx === 4) {
      this.complete();
      this.st.enabled = false;
    }
    // Auto Call: a station that doesn't answer gets maxCalls tries, then we move on.
    if (sentIdx === 0 && this.st.autoCall && this.st.dxCall) {
      const n = (this.calls.get(this.st.dxCall) ?? 0) + 1;
      this.calls.set(this.st.dxCall, n);
      if (n >= this.auto().maxCalls) {
        this.gaveUp.add(this.st.dxCall);
        this.st.enabled = false;
        this.emit('error', `No answer from ${this.st.dxCall} after ${n} calls — moving on`);
      }
    }
    this.changed();
  }
}
