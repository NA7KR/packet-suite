/**
 * File Name scanner.ts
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
 * Part of : Main process – Mode scanner
 * Purpose : Names signals by their shape.
 *
 * The mode scanner ("what is that signal?"): listens to the whole passband and says what each signal is and
 * where, from the signal's shape alone (no RSID or VIS code needed; those are the other detectors).
 *
 * Every 2 s it looks at the last 6 s of audio:
 *  1. The spectrum (4096-point FFTs, 2.9 Hz bins, averaged): signals are the runs of bins well above the noise
 *     floor (the 20th percentile of the band). Two narrow runs a usual FSK shift apart are tried as one signal.
 *  2. Each signal is mixed down to 0 Hz and filtered to its width. From that:
 *     - on/off keying (the envelope goes off and on, many times a second, on one frequency): CW, or Hell
 *       when the elements are a few ms long;
 *     - the frequency in short blocks (2/width s): one frequency all the time is a carrier (PSK); two that take
 *       turns are FSK (RTTY, NAVTEX, packet); many are MFSK-like; no steady ones in 1100 to 2400 Hz is SSTV
 *       or WEFAX;
 *     - many tones at once (a short FFT has its energy spread over the whole width, not in one tone): MT63 or
 *       multi-carrier PSK.
 *  3. Then the details, against the modes' own numbers (taken from each modem's code, so they stay right):
 *     - PSK: the baud from the symbol clock (a line at the baud in |z(t) − z(t − T/2)|²), then BPSK, QPSK or
 *       8PSK from the phase changes between symbols (raised to the 2nd, 4th or 8th power they line up);
 *     - two tones: the shift, and the baud from the shortest common run of one tone; NAVTEX (synchronous) has
 *       a clock line at 100 Bd that RTTY (start and stop bits) has not;
 *     - many tones: each mode's tone grid is tried, one FFT a symbol at that mode's baud: the right baud and
 *       spacing put each symbol's energy into one tone of the grid. IFK modes (DominoEX, THOR, IFKP, FSQ)
 *       never send the same tone twice in a row; MFSK and Olivia do now and then;
 *     - MT63 by its flat block 500, 1000 or 2000 Hz wide.
 * Where two modes look the same on the air (Olivia 16/500 and MFSK32's tones, DominoEX and THOR at a speed,
 * Olivia and Contestia, PSK63 and PSK63F), it names them all, the likely one first, and says it is not sure.
 */
import type { Detection, KeyboardMode, RttySettings } from '../shared/types';
import type { Detector } from './rsid';
import { ftHeard, packetHeard, navtexLocks } from './scandetect';
import { SSTV_MODES } from './sstv';
import { hellShape } from './hell';
import { hellHeard } from './scanhell';
import { WEFAX_LPMS } from './wefax';
import { PSK_MODES, PSK_BAUD, pskCarriers, pskSep, is8psk, isQpsk, isXpsk, type PskMode } from './psk';
import { OLIVIA_PRESETS, CONTESTIA_PRESETS, oliviaShape } from './olivia';
import { DOMINO_SPEEDS, DOMINO_TONES, dominoShape } from './dominoex';
import { THOR_SPEEDS, THOR_TONES, thorShape } from './thor';
import { MFSK_SPEEDS, mfskShape } from './mfsk';
import { IFKP_SPEEDS, ifkpBaud, IFKP_BW } from './ifkp';
import { FSQ_SPEEDS, fsqBaud, FSQ_BW } from './fsq';
import { MT63_SPEEDS, mt63Shape, mt63Name } from './mt63';
import { THROB_SPEEDS, throbShape } from './throb';

const RATE = 12000;
/** audio looked at each time, s */
const WINDOW_S = 6;
/** how often, s */
const EVERY_S = 2;
/** how long an FT8 or FT4 signal heard by its sync is remembered, ms: its slot and the pause after it */
const FT_KEEP_MS = 16_000;
const NFFT = 4096;
const BIN = RATE / NFFT;
/** the band searched, Hz */
const LO_HZ = 150, HI_HZ = 3850;
/** a signal: this far above the noise floor, dB */
const ABOVE_DB = 6;
/** symbols looked at, at most, for each timing phase of a tone grid (the CPU time) */
const MAXSYM = 160;

/** What the scanner says about one signal. */
export interface Found {
  /** middle of the signal, Hz */
  hz: number;
  /** its width, Hz */
  width: number;
  /** for people: "PSK31", "Olivia or Contestia 8/250 (likely Olivia)", "Unknown, 600 Hz wide" */
  label: string;
  /** the modes it may be, likely first (empty: unknown) */
  guesses: Guess[];
  /** one mode (or modes no receiver can tell apart only by listening, e.g. PSK63 and PSK63F, named together) */
  sure: boolean;
  /** how far above the noise floor, dB */
  snrDb: number;
  /** what was measured, for people: "BPSK, 31.2 Bd" */
  measured: string;
  /** a tone grid's fit (0 … 1), for the scanner itself */
  fit?: number;
}
/** A mode it may be, with the settings that go to it. */
export interface Guess { label: string; mode?: KeyboardMode; settings?: Partial<RttySettings> }

// ------------------------------------------------------------------ the modes' numbers

/** What an MFSK-like mode looks like: tones, spacing and speed. */
interface Tones { label: string; mode?: KeyboardMode; settings?: Partial<RttySettings>; tones: number; spacing: number; baud: number; ifk: boolean; family: string; /** two tones at once (Throb) */ pair?: boolean }
/** What a PSK mode looks like: speed, phases and carriers. */
interface Carrier { label: string; mode: PskMode; baud: number; order: 2 | 4 | 8; carriers: number; sep: number }

const tonesList: Tones[] = (() => {
  const out: Tones[] = [];
  for (const p of OLIVIA_PRESETS) {
    const s = oliviaShape(p);
    out.push({ label: `Olivia ${p}`, mode: 'OLIVIA', settings: { oliviaPreset: p }, tones: s.tones, spacing: s.spacing, baud: s.spacing, ifk: false, family: 'olivia' });
  }
  for (const p of CONTESTIA_PRESETS) {
    const s = oliviaShape(p, true);
    out.push({ label: `Contestia ${p}`, mode: 'CONTESTIA', settings: { contestiaPreset: p }, tones: s.tones, spacing: s.spacing, baud: s.spacing, ifk: false, family: 'olivia' });
  }
  for (const sp of MFSK_SPEEDS) {
    const s = mfskShape(sp);
    out.push({ label: sp, mode: 'MFSK', settings: { mfskSpeed: sp }, tones: s.tones, spacing: s.spacing, baud: s.baud, ifk: false, family: 'mfsk' });
  }
  for (const sp of DOMINO_SPEEDS) {
    const s = dominoShape(sp);
    out.push({ label: sp === 'DOM-M' ? 'DominoEX Micro' : `DominoEX ${sp.slice(3)}`, mode: 'DOMINO', settings: { dominoSpeed: sp }, tones: DOMINO_TONES, spacing: s.spacing, baud: s.baud, ifk: true, family: 'domino' });
  }
  for (const sp of THOR_SPEEDS) {
    const s = thorShape(sp);
    out.push({ label: sp === 'THOR-M' ? 'THOR Micro' : sp, mode: 'THOR', settings: { thorSpeed: sp }, tones: THOR_TONES, spacing: s.spacing, baud: s.baud, ifk: true, family: 'domino' });
  }
  for (const sp of IFKP_SPEEDS) out.push({ label: `IFKP ${sp.slice(5)}`, mode: 'IFKP', settings: { ifkpSpeed: sp }, tones: 33, spacing: IFKP_BW / 33, baud: ifkpBaud(sp), ifk: true, family: 'ifkp' });
  for (const sp of FSQ_SPEEDS) out.push({ label: `FSQ ${sp.slice(4)}`, mode: 'FSQ', settings: { fsqSpeed: sp }, tones: 33, spacing: FSQ_BW / 33, baud: fsqBaud(sp), ifk: true, family: 'fsq' });
  // WSJT-X's (their own screen)
  out.push({ label: 'FT8', tones: 8, spacing: 6.25, baud: 6.25, ifk: false, family: 'ft8' });
  out.push({ label: 'FT4', tones: 4, spacing: 12000 / 576, baud: 12000 / 576, ifk: false, family: 'ft4' });
  for (const sp of THROB_SPEEDS) {
    const s = throbShape(sp);
    out.push({ label: sp.replace('THROBX', 'ThrobX ').replace('THROB', 'Throb '), mode: 'THROB', settings: { throbSpeed: sp }, tones: s.tones.length, spacing: s.spacing, baud: s.baud, ifk: false, family: 'throb', pair: true });
  }
  return out;
})();

const carrierList: Carrier[] = PSK_MODES.map(m => ({
  label: m, mode: m, baud: PSK_BAUD[m], carriers: pskCarriers(m), sep: pskSep(m),
  order: (isXpsk(m) || isQpsk(m) ? 4 : is8psk(m) ? 8 : 2) as 2 | 4 | 8,
}));

/** two-tone FSK: [label, shift Hz, baud, mode, settings] */
const FSK2: { label: string; shift: number; baud: number; mode?: KeyboardMode; settings?: Partial<RttySettings>; sync?: boolean }[] = [
  ...[45.45, 50, 56.88, 75, 100, 110, 150, 200, 300].flatMap(baud => [85, 170, 200, 425, 450, 850].map(shift => ({
    label: `RTTY ${baud}/${shift}`, shift, baud, mode: 'RTTY' as KeyboardMode, settings: { baud, shift } as Partial<RttySettings>,
  }))),
  { label: 'NAVTEX / SITOR-B', shift: 170, baud: 100, mode: 'NAVTEX', sync: true },
  { label: 'Packet 300 Bd', shift: 200, baud: 300, sync: true },
  { label: 'Packet 1200 Bd', shift: 1000, baud: 1200, sync: true },
  // FSK Hell: the pixels as two tones (fldigi's FSK Hell-245, -105 and Hell 80)
  { label: 'FSK Hell-245', shift: 122.5, baud: 245, mode: 'HELL', settings: { hellMode: 'FSKH245' } },
  { label: 'FSK Hell-105', shift: 55, baud: 245, mode: 'HELL', settings: { hellMode: 'FSKH105' } },
  { label: 'Hell 80', shift: 300, baud: 490, mode: 'HELL', settings: { hellMode: 'HELL80' } },
];

// ------------------------------------------------------------------ small tools

/** An FFT in place; the length must be a power of two. */
function fft(re: Float64Array, im: Float64Array) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const a = (-2 * Math.PI) / len, wr = Math.cos(a), wi = Math.sin(a);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const p = i + k, q = p + len / 2;
        const tr = re[q] * cr - im[q] * ci, ti = re[q] * ci + im[q] * cr;
        re[q] = re[p] - tr; im[q] = im[p] - ti; re[p] += tr; im[p] += ti;
        const nr = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = nr;
      }
    }
  }
}
const pow2 = (n: number) => { let m = 1; while (m < n) m <<= 1; return m; };
/** The value below which the share p (0 to 1) of the values lies. */
function percentile(a: ArrayLike<number>, p: number) {
  const s = Array.from(a).sort((x, y) => x - y);
  return s.length ? s[Math.min(s.length - 1, Math.max(0, Math.floor(p * (s.length - 1))))] : 0;
}
const median = (a: number[]) => percentile(a, 0.5);
const db = (x: number) => 10 * Math.log10(x + 1e-30);

/** the averaged power spectrum (Hann), NFFT/2 bins */
export function spectrum(x: ArrayLike<number>): Float64Array {
  const psd = new Float64Array(NFFT / 2), re = new Float64Array(NFFT), im = new Float64Array(NFFT);
  const win = new Float64Array(NFFT).map((_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / NFFT));
  let frames = 0;
  for (let s = 0; s + NFFT <= x.length; s += NFFT / 2) {
    for (let i = 0; i < NFFT; i++) { re[i] = x[s + i] * win[i]; im[i] = 0; }
    fft(re, im);
    for (let k = 0; k < NFFT / 2; k++) psd[k] += re[k] * re[k] + im[k] * im[k];
    frames++;
  }
  if (frames) for (let k = 0; k < psd.length; k++) psd[k] /= frames;
  return psd;
}

/** A signal mixed down to 0 Hz around `hz`, filtered to ±half Hz and decimated. */
interface Base { re: Float64Array; im: Float64Array; fs: number; hz: number }
/** Mixes the signal at `hz` down to 0 and filters it to ± `half` Hz, at a rate to match. */
export function baseband(x: ArrayLike<number>, hz: number, half: number): Base {
  const d = Math.max(1, Math.floor(RATE / (5 * half)));
  const fs = RATE / d;
  const cut = Math.min(half * 1.15 + 8, fs / 2 * 0.9);
  let taps = Math.min(4001, Math.round((4 * RATE) / cut) | 1);
  if (taps % 2 === 0) taps++;
  const h = new Float64Array(taps), mid = (taps - 1) / 2;
  let sum = 0;
  for (let i = 0; i < taps; i++) {
    const t = i - mid, w = 0.42 - 0.5 * Math.cos((2 * Math.PI * i) / (taps - 1)) + 0.08 * Math.cos((4 * Math.PI * i) / (taps - 1));
    h[i] = (t === 0 ? (2 * cut) / RATE : Math.sin((2 * Math.PI * cut * t) / RATE) / (Math.PI * t)) * w;
    sum += h[i];
  }
  for (let i = 0; i < taps; i++) h[i] /= sum;
  // mix down (a rotating phasor, renormalised now and then)
  const n = x.length, mr = new Float64Array(n), mi = new Float64Array(n);
  const step = (-2 * Math.PI * hz) / RATE, sr = Math.cos(step), si = Math.sin(step);
  let pr = 1, pi = 0;
  for (let i = 0; i < n; i++) {
    mr[i] = x[i] * pr; mi[i] = x[i] * pi;
    const nr = pr * sr - pi * si; pi = pr * si + pi * sr; pr = nr;
    if ((i & 1023) === 0) { const g = 1 / Math.hypot(pr, pi); pr *= g; pi *= g; }
  }
  const m = Math.floor((n - taps) / d) + 1;
  const re = new Float64Array(Math.max(0, m)), im = new Float64Array(Math.max(0, m));
  for (let o = 0; o < m; o++) {
    let ar = 0, ai = 0;
    const s = o * d;
    for (let k = 0; k < taps; k++) { ar += h[k] * mr[s + k]; ai += h[k] * mi[s + k]; }
    re[o] = ar; im[o] = ai;
  }
  return { re, im, fs, hz };
}

// ------------------------------------------------------------------ 1. where the signals are

/** A stretch of the spectrum that stands out of the noise. */
interface Seg { lo: number; hi: number; hz: number; width: number; peakDb: number; snrDb: number }

/** Finds the stretches above the noise floor. */
export function findSignals(psd: Float64Array): { segs: Seg[]; floorDb: number; sm: Float64Array } {
  const lo = Math.ceil(LO_HZ / BIN), hi = Math.floor(HI_HZ / BIN);
  const sm = new Float64Array(psd.length);
  for (let k = lo; k <= hi; k++) { let s = 0; for (let j = -2; j <= 2; j++) s += psd[k + j] ?? 0; sm[k] = db(s / 5); }
  const floorDb = percentile(Array.from(sm.subarray(lo, hi + 1)), 0.2);
  const gap = Math.round(35 / BIN);
  const runs: [number, number][] = [];
  let start = -1, last = -1;
  for (let k = lo; k <= hi; k++) {
    if (sm[k] > floorDb + ABOVE_DB) {
      if (start < 0) start = k;
      else if (k - last > gap) { runs.push([start, last]); start = k; }
      last = k;
    }
  }
  if (start >= 0) runs.push([start, last]);
  const segs: Seg[] = [];
  for (const [a, b] of runs) {
    let peak = -Infinity;
    for (let k = a; k <= b; k++) peak = Math.max(peak, sm[k]);
    if (peak < floorDb + ABOVE_DB + 2) continue;
    // edges: where it is within 25 dB of its own peak (a strong signal's skirts are not its width)
    const thr = Math.max(floorDb + ABOVE_DB, peak - 25);
    let l = a, r = b;
    while (l < r && sm[l] < thr) l++;
    while (r > l && sm[r] < thr) r--;
    let wsum = 0, fsum = 0;
    for (let k = l; k <= r; k++) { const p = 10 ** (sm[k] / 10) - 10 ** (floorDb / 10); if (p > 0) { wsum += p; fsum += p * k * BIN; } }
    segs.push({ lo: l * BIN, hi: r * BIN, hz: wsum ? fsum / wsum : ((l + r) / 2) * BIN, width: (r - l + 1) * BIN, peakDb: peak, snrDb: peak - floorDb });
  }
  return { segs, floorDb, sm };
}

// ------------------------------------------------------------------ 2. what each one is

/** Frequency and level in short blocks of time. */
interface Blocks { f: number[]; e: number[]; active: boolean[] }
/** the frequency (Hz, from 0 = the mixing frequency) and energy of short blocks */
export function blocksOf(b: Base, len: number): Blocks {
  const f: number[] = [], e: number[] = [];
  for (let s = 1; s + len <= b.re.length; s += len) {
    let pr = 0, pi = 0, en = 0;
    for (let i = s; i < s + len; i++) {
      pr += b.re[i] * b.re[i - 1] + b.im[i] * b.im[i - 1];
      pi += b.im[i] * b.re[i - 1] - b.re[i] * b.im[i - 1];
      en += b.re[i] * b.re[i] + b.im[i] * b.im[i];
    }
    f.push((Math.atan2(pi, pr) * b.fs) / (2 * Math.PI));
    e.push(en);
  }
  const top = percentile(e, 0.9);
  return { f, e, active: e.map(v => v > 0.25 * top) };
}

/** the energy-weighted histogram of the blocks' frequencies: its peaks (Hz) and the share of energy near each */
export function peaksOf(bl: Blocks, width: number, res: number) {
  const span = width * 0.75 + 20, nb = Math.ceil((2 * span) / res);
  const h = new Float64Array(nb);
  let total = 0;
  for (let j = 0; j < bl.f.length; j++) {
    if (!bl.active[j]) continue;
    total += bl.e[j];
    const k = Math.floor((bl.f[j] + span) / res);
    if (k >= 0 && k < nb) h[k] += bl.e[j];
  }
  // smoothed over ±width/32, so a tone's spread is one peak, not its ripples
  const near = Math.max(2, Math.round(width / 16 / res)), sw = Math.max(1, Math.round(near / 2));
  const hs = new Float64Array(nb);
  for (let k = 0; k < nb; k++) for (let j = -sw; j <= sw; j++) hs[k] += (h[k + j] ?? 0) * (1 - Math.abs(j) / (sw + 1));
  const max = Math.max(...hs);
  // peaks, strongest first, at least `near` apart
  const order = Array.from(hs.keys()).filter(k => hs[k] >= 0.12 * max && hs[k] >= (hs[k - 1] ?? 0) && hs[k] > (hs[k + 1] ?? 0)).sort((a, b) => hs[b] - hs[a]);
  const taken: number[] = [];
  for (const k of order) if (taken.every(t => Math.abs(t - k) > near)) taken.push(k);
  const peaks = taken.map(k => {
    let s = 0;
    for (let j = Math.max(0, k - near); j <= Math.min(nb - 1, k + near); j++) s += h[j];
    return { hz: (k + 0.5) * res - span, share: total ? s / total : 0 };
  }).sort((a, b) => b.share - a.share);
  return { peaks, total };
}

/** the line at `baud` in v (as a share of v's mean: 0 none, 1 all of it on the line) and its phase */
function line(v: ArrayLike<number>, fs: number, baud: number) {
  let sr = 0, si = 0, s = 0;
  const w = (2 * Math.PI * baud) / fs;
  for (let n = 0; n < v.length; n++) { sr += v[n] * Math.cos(w * n); si -= v[n] * Math.sin(w * n); s += v[n]; }
  return { mag: s ? Math.hypot(sr, si) / s : 0, phase: Math.atan2(si, sr) };
}

const SPEED_OF = (b: number) => (b >= 100 ? b.toFixed(0) : b.toFixed(b < 10 ? 2 : 1));

/** Puts a finding together: one guess is named, several are listed. */
function result(seg: { hz: number; width: number; snrDb: number }, guesses: Guess[], measured: string, sure: boolean, why?: string): Found {
  let label: string;
  if (!guesses.length) label = `Unknown, ${Math.round(seg.width)} Hz wide`;
  else if (guesses.length === 1) label = guesses[0].label;
  else label = `${guesses.map(g => g.label).join(' or ')}${why ? ` (${why})` : ` (likely ${guesses[0].label})`}`;
  return { hz: seg.hz, width: seg.width, label, guesses, sure, snrDb: seg.snrDb, measured };
}

/** on/off keying: CW or Hell, else null */
function onOff(b: Base, seg: Seg): Found | null {
  const n = b.re.length, avg = Math.max(1, Math.round(b.fs * 0.0004));
  const a = new Float64Array(n);
  let acc = 0;
  for (let i = 0; i < n; i++) {
    acc += Math.hypot(b.re[i], b.im[i]) - (i >= avg ? Math.hypot(b.re[i - avg], b.im[i - avg]) : 0);
    a[i] = acc / avg;
  }
  const top = percentile(a, 0.95);
  const ons: number[] = [], offs: number[] = [];
  let on = a[0] > 0.45 * top, run = 0, first = true;
  for (let i = 0; i < n; i++) {
    const now = on ? a[i] > 0.3 * top : a[i] > 0.45 * top;
    if (now !== on) { if (!first) (on ? ons : offs).push(run / b.fs); first = false; on = now; run = 0; }
    run++;
  }
  const secs = n / b.fs;
  const offTime = offs.reduce((s, v) => s + v, 0);
  if (ons.length / secs < 2.5 || ons.length < 6 || offTime / secs < 0.12 || offTime / secs > 0.88) return null;
  const mOn = median(ons), mOff = median(offs), offFrac = offTime / secs;
  // keyed on and off: little time halfway (many carriers at once, or Throb's shaped pulses, spend much of it there)
  let mid = 0;
  for (let i = 0; i < n; i++) if (a[i] > 0.4 * top && a[i] < 0.7 * top) mid++;
  if (mid / n > 0.2) return null;
  const dot = percentile(ons, 0.25);
  if (dot < 0.015) {
    // Hell: the elements are pixels (a few ms, X5 and X9 under 1 ms), off much of the time (the letters' gaps);
    // a fast PSK's envelope dips are short but rare
    if (offFrac < 0.3) return null;
    const rate = 1 / dot;
    const hell = [['Feld Hell', 245, 'FELDHELL'], ['Feld Hell X5', 1225, 'HELLX5'], ['Feld Hell X9', 2205, 'HELLX9']] as const;
    const best = hell.reduce((p, q) => (Math.abs(Math.log(q[1] / rate)) < Math.abs(Math.log(p[1] / rate)) ? q : p));
    if (Math.abs(Math.log(best[1] / rate)) > 0.6) return null;
    return result(seg, [{ label: best[0], mode: 'HELL', settings: { hellMode: best[2] } }], `on/off keyed, ${Math.round(rate)} elements/s`, Math.abs(Math.log(best[1] / rate)) < 0.4);
  }
  // CW: gaps of a dot or more (PSK's envelope dips last a few ms)
  if (mOn > 0.35 || mOff < 0.015 || seg.width > 150) return null;
  const wpm = Math.round(1.2 / dot);
  // Slow Hell's pixels (30.6 a second) are CW's dots at 37 WPM
  const slow = Math.abs(dot * 30.625 - 1) < 0.12;
  const g: Guess[] = [{ label: `CW ${wpm} WPM`, mode: 'CW' }, ...(slow ? [{ label: 'Slow Hell', mode: 'HELL' as KeyboardMode, settings: { hellMode: 'SLOWHELL' } }] : [])];
  return result(seg, g, `on/off keyed, dots ${Math.round(dot * 1000)} ms`, !slow);
}

/** one carrier: PSK, its order from carrierLines (several carriers are found elsewhere) */
function psk(x: ArrayLike<number>, seg: Seg, order: 2 | 4 | 8, lines: Record<2 | 4 | 8, number>): Found | null {
  const bauds = [...new Set(carrierList.filter(c => c.carriers === 1).map(c => c.baud))].filter(bd => seg.width / bd < 6 && seg.width / bd > 0.4).sort((p, q) => p - q);
  let best = { baud: 0, mag: 0, phase: 0 };
  for (const bd of bauds) {
    // filtered to this baud's own width, so the noise around it does not hide the clock
    const b = baseband(x, seg.hz, 0.75 * bd + 5), n = b.re.length;
    const half = Math.max(1, Math.round(b.fs / bd / 2));
    const v = new Float64Array(n);
    for (let i = half; i < n; i++) { const dr = b.re[i] - b.re[i - half], di = b.im[i] - b.im[i - half]; v[i] = dr * dr + di * di; }
    const l = line(v, b.fs, bd);
    // the clock line is weaker at a multiple of the real baud: take a higher baud only if clearly stronger
    if (l.mag > best.mag * (best.baud ? 1.35 : 1)) best = { baud: bd, ...l };
  }
  if (best.mag < 0.2) return null;
  const kind = order === 2 ? 'BPSK' : order === 4 ? 'QPSK' : '8PSK';
  const lines_ = `lines ${lines[2].toFixed(2)} / ${lines[4].toFixed(2)} / ${lines[8].toFixed(2)}`;
  const measured = `${kind}, ${SPEED_OF(best.baud)} Bd (clock ${best.mag.toFixed(2)}, ${lines_})`;
  const list = carrierList.filter(c => c.carriers === 1 && c.baud === best.baud && c.order === order);
  const guesses = list.map(c => ({ label: c.label, mode: c.mode as KeyboardMode }));
  return result(seg, guesses, measured, best.mag > 0.15, guesses.length > 1 ? 'the same on the air; only the error correction differs' : undefined);
}

/** two tones that take turns: RTTY, NAVTEX, packet */
function twoTone(b: Base, seg: Seg, shift: number, mid: number): Found | null {
  // which tone, each sample: the frequency (from the phase change) above or below the middle
  const n = b.re.length, tone = new Int8Array(n);
  const sm = Math.max(1, Math.round(b.fs / shift / 2));
  let pr = 0, pi = 0;
  const hist: [number, number][] = [];
  for (let i = 1; i < n; i++) {
    const r = b.re[i] * b.re[i - 1] + b.im[i] * b.im[i - 1], q = b.im[i] * b.re[i - 1] - b.re[i] * b.im[i - 1];
    hist.push([r, q]); pr += r; pi += q;
    if (hist.length > sm) { const [r0, q0] = hist.shift()!; pr -= r0; pi -= q0; }
    tone[i] = (Math.atan2(pi, pr) * b.fs) / (2 * Math.PI) > mid ? 1 : 0;
  }
  // runs of one tone; the baud from the shortest common run
  const runs: number[] = [];
  let run = 0;
  for (let i = 2; i < n; i++) { run++; if (tone[i] !== tone[i - 1]) { runs.push(run / b.fs); run = 0; } }
  runs.shift();
  const rate = 1 / percentile(runs, 0.2);
  const v = new Float64Array(n);
  for (let i = 1; i < n; i++) v[i] = tone[i] !== tone[i - 1] ? 1 : 0;
  // the baud whose bit the runs fit: whole or half bits (RTTY's 1.5 stop bits), the shortest about one bit
  const fit = (baud: number) => {
    const half = 0.5 / baud;
    let ok = 0;
    for (const r of runs) { const k = r / half; if (Math.abs(k - Math.round(k)) < 0.22 && Math.round(k) >= 1) ok++; }
    return runs.length ? ok / runs.length : 0;
  };
  const cands = FSK2.filter(f => Math.abs(f.shift - shift) / f.shift < 0.15 && Math.abs(Math.log(f.baud / rate)) < 0.35);
  let best: typeof FSK2[number] | undefined, bestFit = 0;
  for (const f of cands) {
    const q = fit(f.baud);
    if (q > bestFit + 0.02 || (q > bestFit - 0.02 && best && Math.abs(Math.log(f.baud / rate)) < Math.abs(Math.log(best.baud / rate)))) { bestFit = Math.max(q, bestFit); best = f; }
  }
  const measured = `2 tones, shift ${Math.round(shift)} Hz, ${(best?.baud ?? rate).toFixed(1)} Bd (shortest run ${rate.toFixed(1)} Bd, fit ${bestFit.toFixed(2)})`;
  if (!best || bestFit < 0.4) return null;
  void measured;
  const bestErr = bestFit > 0.6 ? 0 : 1;
  let pick = best;
  if (best.baud === 100 && Math.abs(best.shift - 170) < 30) {
    // NAVTEX is synchronous (a clock line at 100 Bd); RTTY's characters start anywhere
    const l = line(v, b.fs, 100).mag;
    pick = l > 0.25 ? FSK2.find(f => f.label.startsWith('NAVTEX'))! : best;
  }
  const g: Guess = { label: pick.label, mode: pick.mode, settings: pick.settings };
  return result(seg, [g], measured, bestErr < 0.12);
}

/** many tones, one at a time: each mode's tone grid tried at its own baud */
function manyTones(b: Base, seg: Seg): Found | null {
  const cands = tonesList.filter(t => {
    const w = t.tones * t.spacing + t.baud;
    return w > seg.width * 0.6 && w < seg.width * 1.6 && t.baud < b.fs / 3;
  });
  if (!cands.length) return null;
  const n = b.re.length;
  const byBaud = new Map<number, Tones[]>();
  for (const c of cands) byBaud.set(c.baud, [...(byBaud.get(c.baud) ?? []), c]);
  const scored: { t: Tones; score: number; repeats: number; syms: number }[] = [];
  for (const [baud, list] of byBaud) {
    const L = b.fs / baud, Lr = Math.round(L);
    if (Lr < 4 || n / L < 5) continue;
    const M = pow2(Lr) * 4, hz = b.fs / M;
    const PH = 8;
    const K = Math.floor((n - Lr) / L), first = K > MAXSYM ? Math.floor((K - MAXSYM) / 2) * L : 0, last = first + Math.min(K, MAXSYM) * L;
    // each timing phase: every symbol's power spectrum and energy
    const spec: { p: Float64Array; e: number }[][] = [];
    const re = new Float64Array(M), im = new Float64Array(M);
    for (let ph = 0; ph < PH; ph++) {
      const row: { p: Float64Array; e: number }[] = [];
      for (let s = first + (ph * L) / PH; s + Lr <= n && s < last; s += L) {
        re.fill(0); im.fill(0);
        let e = 0;
        const s0 = Math.round(s);
        for (let i = 0; i < Lr; i++) { re[i] = b.re[s0 + i]; im[i] = b.im[s0 + i]; e += re[i] * re[i] + im[i] * im[i]; }
        fft(re, im);
        const p = new Float64Array(M);
        for (let k = 0; k < M; k++) p[k] = re[k] * re[k] + im[k] * im[k];
        row.push({ p, e: e * Lr });
      }
      spec.push(row);
    }
    for (const t of list) {
      const step = t.spacing / hz;
      let bestScore = 0, bestRep = 0, bestSyms = 0;
      for (let ph = 0; ph < PH; ph++) {
        const row = spec[ph];
        const top = percentile(row.map(r => r.e), 0.9);
        for (let off = -step / 2; off < step / 2; off += Math.max(1, step / 8)) {
          let sum = 0, cnt = 0, rep = 0, prev = -1;
          for (const r of row) {
            if (r.e < 0.25 * top) { prev = -1; continue; }
            let mx = 0, mx2 = 0, at = -1;
            for (let i = 0; i < t.tones; i++) {
              const k = Math.round((i - (t.tones - 1) / 2) * step + off);
              const v = r.p[((k % M) + M) % M];
              if (v > mx) { mx2 = mx; mx = v; at = i; } else if (v > mx2) mx2 = v;
            }
            // Throb sends two tones at once (or one, twice as strong): their sum; a pair-mode with no second tone counts less
            sum += (t.pair ? (mx2 > 0.2 * mx ? mx + mx2 : 0.7 * mx) : mx) / r.e; cnt++;
            if (at === prev) rep++;
            prev = at;
          }
          const score = cnt ? sum / cnt : 0;
          if (score > bestScore) { bestScore = score; bestRep = cnt ? rep / cnt : 0; bestSyms = cnt; }
        }
      }
      scored.push({ t, score: bestScore, repeats: bestRep, syms: bestSyms });
    }
  }
  if (!scored.length) return null;
  // IFK modes never repeat a tone; the others now and then (1 in the number of tones, for random data)
  for (const s of scored) {
    if (s.t.ifk && s.repeats > 0.025) s.score *= 0.6;
    if (!s.t.ifk && !s.t.pair && s.repeats < 0.015) s.score *= 0.8;
  }
  const max = Math.max(...scored.map(s => s.score));
  if (max < 0.3) return null;
  // the lowest baud near the best: a shorter window (a higher baud) fits a tone as well, a longer one splits it
  const good = scored.filter(s => s.score >= 0.85 * max);
  const baud = Math.min(...good.map(s => s.t.baud));
  const atBaud = good.filter(s => s.t.baud === baud).sort((p, q) => q.score - p.score);
  let top = atBaud[0];
  if (top.t.family === 'throb') {
    // Throb's symbols are shaped pulses: its envelope has a line at 3 × the baud (measured on our transmitter, all six speeds)
    const env = new Float64Array(n);
    for (let i = 0; i < n; i++) env[i] = Math.hypot(b.re[i], b.im[i]);
    const same = scored.filter(s => s.t.family === 'throb' && s.t.tones === top.t.tones);
    let bestLine = 0;
    for (const s of same.sort((p, q) => p.t.baud - q.t.baud)) {
      const l = line(env, b.fs, 3 * s.t.baud).mag;
      if (l > bestLine * 1.35) { bestLine = l; top = s; }
    }
  }
  // modes with the same tones (spacing and number): all of them, the likely one first
  const same = scored.filter(s => Math.abs(s.t.baud - top.t.baud) < 1e-6 && Math.abs(s.t.spacing - top.t.spacing) < 1e-6 && s.t.tones === top.t.tones && s.t.ifk === top.t.ifk)
    .sort((p, q) => q.score - p.score || PREFER.indexOf(p.t.family) - PREFER.indexOf(q.t.family));
  const ordered = [...same].sort((p, q) => PREFER.indexOf(p.t.family) - PREFER.indexOf(q.t.family));
  const guesses = ordered.map(s => ({ label: s.t.label, mode: s.t.mode, settings: s.t.settings }));
  const measured = `${top.t.tones} tones ${top.t.spacing.toFixed(1)} Hz apart, ${SPEED_OF(top.t.baud)} Bd${top.t.ifk ? ', IFK (no tone twice)' : ''} (fit ${top.score.toFixed(2)})`;
  // sure only with enough symbols seen (the slowest modes send a handful in 6 s)
  // (FT8 and FT4 are sure only from their time slots: onSlots. Other signals have 4 or 8 tones too: Slow Hell, FSK Hell)
  const ft = top.t.family === 'ft8' || top.t.family === 'ft4';
  return { ...result(seg, guesses, measured, !ft && guesses.length === 1 && top.score > 0.5 && top.syms >= 20), fit: top.score };
}
/** when two families send the same tones, the more used first */
const PREFER = ['olivia', 'mfsk', 'domino', 'ifkp', 'fsq', 'throb', 'ft8', 'ft4'];

/** MT63: a flat block 500, 1000 or 2000 Hz wide, all its carriers at once */
function mt63(seg: Seg, psd: Float64Array, floorDb: number): Found | null {
  const widths = [500, 1000, 2000];
  const w = widths.find(x => Math.abs(seg.width - x) / x < 0.15);
  if (!w) return null;
  // flat: the middle 80% within a few dB
  const a = Math.round((seg.hz - 0.4 * w) / BIN), z = Math.round((seg.hz + 0.4 * w) / BIN);
  const vals: number[] = [];
  for (let k = a; k <= z; k++) vals.push(db(psd[k]));
  const spread = percentile(vals, 0.9) - percentile(vals, 0.1);
  if (spread > 8 || percentile(vals, 0.5) < floorDb + ABOVE_DB) return null;
  const list = MT63_SPEEDS.filter(s => mt63Shape(s).bw === w);
  const guesses = list.map(s => ({ label: mt63Name(s), mode: 'MT63' as KeyboardMode, settings: { mt63Speed: s } }));
  return result(seg, guesses, `flat, ${w} Hz wide (spread ${spread.toFixed(1)} dB)`, false, 'short and long interleave sound the same');
}

/** how much of a short FFT's energy is in its strongest bin, on average: low when many tones are on at once */
function oneAtATime(b: Base, width: number): number {
  // windows from 4 to 256 ms: one of them fits a one-at-a-time mode's symbol and puts its energy in one bin
  let best = 0;
  for (let ms = 4; ms <= 256; ms *= 2) {
    const len = Math.round((b.fs * ms) / 1000);
    if (len < 8 || len * 6 > b.re.length) continue;
    const M = pow2(len), re = new Float64Array(M), im = new Float64Array(M);
    const shares: number[] = [];
    const hop = Math.max(len, Math.floor(b.re.length / 60));
    for (let s = 0; s + len <= b.re.length; s += hop) {
      re.fill(0); im.fill(0);
      for (let i = 0; i < len; i++) { re[i] = b.re[s + i]; im[i] = b.im[s + i]; }
      fft(re, im);
      let mx = 0, sum = 0;
      for (let k = 0; k < M; k++) { const p = re[k] * re[k] + im[k] * im[k]; sum += p; if (p > mx) mx = p; }
      if (sum > 0) shares.push(mx / sum);
    }
    // noise (or many carriers) over B bins still has a strongest bin: about H(B)/B of the energy
    const B = Math.max(1, Math.round((width * M) / b.fs));
    if (B < 4) continue;
    let h = 0;
    for (let k = 1; k <= B; k++) h += 1 / k;
    const base = h / B;
    best = Math.max(best, (median(shares) - base) / (1 - base));
  }
  return best;
}

/**
 * A PSK carrier: raised to the M-th power (M = 2 for BPSK, 4 for QPSK, 8 for 8PSK) its phase changes are all
 * multiples of 360°, so what is left is one steady line. Each M's line, as a share of the signal (0 none, 1 all).
 */
function carrierLines(b: Base): Record<2 | 4 | 8, number> {
  const n = b.re.length, N = pow2(n);
  const out = { 2: 0, 4: 0, 8: 0 } as Record<2 | 4 | 8, number>;
  for (const m of [2, 4, 8] as const) {
    const re = new Float64Array(N), im = new Float64Array(N);
    let sum = 0;
    for (let i = 0; i < n; i++) {
      const a = Math.hypot(b.re[i], b.im[i]);
      if (!a) continue;
      const ang = m * Math.atan2(b.im[i], b.re[i]);
      re[i] = a * Math.cos(ang); im[i] = a * Math.sin(ang); sum += a;
    }
    fft(re, im);
    let mx = 0;
    for (let k = 0; k < N; k++) mx = Math.max(mx, re[k] * re[k] + im[k] * im[k]);
    out[m] = sum ? Math.sqrt(mx) / sum : 0;
  }
  return out;
}

/** what one signal is */
function classify(x: ArrayLike<number>, seg: Seg, psd: Float64Array, floorDb: number): Found {
  const b = baseband(x, seg.hz, seg.width / 2 + 20);
  // on/off keying first (its gaps are a dot or more; PSK's envelope dips last a few ms), then PSK: a power line
  // and a symbol clock
  const lines = carrierLines(b), top = Math.max(lines[2], lines[4], lines[8]);
  // CW and Hell are one steady carrier keyed on and off (Throb's pulses hop between tones)
  const ook = lines[2] > 0.25 ? onOff(b, seg) : null;
  if (ook) return ook;
  if (seg.width < 2600) {
    const p = top > 0.2 ? psk(x, seg, lines[2] >= 0.6 * top ? 2 : lines[4] >= 0.6 * top ? 4 : 8, lines) : null;
    if (p) return p;
  }
  const bl = blocksOf(b, Math.max(2, Math.round((b.fs * 2) / Math.max(seg.width, 30))));
  const { peaks } = peaksOf(bl, seg.width, Math.max(0.5, seg.width / 80));
  // two tones: of the strongest three peaks, the pair a usual shift apart with the most energy (noise and the
  // moments between tones make a small peak in the middle)
  const pairs2: { p: number; q: number; sh: number }[] = [];
  for (let i = 0; i < Math.min(3, peaks.length); i++) {
    for (let j = i + 1; j < Math.min(3, peaks.length); j++) {
      const [p, q] = [peaks[i].hz, peaks[j].hz].sort((u, v) => u - v), sh = peaks[i].share + peaks[j].share;
      if (peaks[j].share > 0.15 && FSK2.some(f => Math.abs(f.shift - (q - p)) / f.shift < 0.15)) pairs2.push({ p, q, sh });
    }
  }
  // close in energy: the wider pair (the narrower one would have the middle peak as a tone)
  const most = Math.max(0, ...pairs2.map(x => x.sh));
  const pair = pairs2.filter(x => x.sh > most - 0.12).sort((u, v) => (v.q - v.p) - (u.q - u.p))[0];
  // many carriers at once first: their frequency, block by block, averages to the middle and looks like a tone
  const conc = oneAtATime(b, seg.width);
  if (conc < 0.2) {
    const m = mt63(seg, psd, floorDb);
    if (m) return m;
  }
  const two = pair && pair.sh > 0.6 ? twoTone(b, seg, pair.q - pair.p, (pair.p + pair.q) / 2) : null;
  if (two) return two;
  const many = manyTones(b, seg);
  if (many) return many;
  if (seg.hz > 1300 && seg.hz < 2300 && seg.width > 300) {
    return result(seg, [{ label: 'SSTV or WEFAX picture' }], `frequency sweeps, ${Math.round(seg.width)} Hz wide, no steady tones`, false, 'a picture; the VIS code or start tones tell which');
  }
  return result(seg, [], `${peaks.length} frequencies, ${Math.round(seg.width)} Hz wide, one-at-a-time ${conc.toFixed(2)}`, false);
}

/** two narrow signals a usual FSK shift apart that take turns: one FSK signal */
function pairs(x: ArrayLike<number>, segs: Seg[]): { seg: Seg; shift: number }[] {
  const out: { seg: Seg; shift: number }[] = [];
  const used = new Set<number>();
  for (let i = 0; i < segs.length; i++) {
    for (let j = i + 1; j < segs.length; j++) {
      if (used.has(i) || used.has(j)) continue;
      const a = segs[i], c = segs[j], shift = c.hz - a.hz;
      if (a.width > shift || c.width > shift || Math.abs(a.peakDb - c.peakDb) > 10) continue;
      if (!FSK2.some(f => f.shift >= 150 && Math.abs(f.shift - shift) / f.shift < 0.12)) continue;
      // take turns: the two envelopes go opposite ways
      const half = Math.min(Math.max(a.width, c.width) / 2 + 20, shift / 2 - 5);
      const ba = baseband(x, a.hz, half), bc = baseband(x, c.hz, half);
      const n = Math.min(ba.re.length, bc.re.length);
      let sa = 0, sc = 0, saa = 0, scc = 0, sac = 0;
      for (let k = 0; k < n; k++) {
        const ea = Math.hypot(ba.re[k], ba.im[k]), ec = Math.hypot(bc.re[k], bc.im[k]);
        sa += ea; sc += ec; saa += ea * ea; scc += ec * ec; sac += ea * ec;
      }
      const corr = (sac / n - (sa / n) * (sc / n)) / Math.sqrt(Math.max(1e-30, (saa / n - (sa / n) ** 2) * (scc / n - (sc / n) ** 2)));
      if (corr > -0.3) continue;
      used.add(i); used.add(j);
      const lo = a.lo, hi = c.hi;
      out.push({ seg: { lo, hi, hz: (a.hz + c.hz) / 2, width: hi - lo, peakDb: Math.max(a.peakDb, c.peakDb), snrDb: Math.max(a.snrDb, c.snrDb) }, shift });
    }
  }
  return [...out, ...segs.filter((_, k) => !used.has(k)).map(seg => ({ seg, shift: 0 }))];
}

// ------------------------------------------------------------------ 3. signals made of several pieces

/** the multi-carrier modes (PSK C and RC, OFDM): carriers, baud, spacing */
const MULTI = carrierList.filter(c => c.carriers > 1);

/**
 * Several carriers equally spaced, alike in strength and width, the spacing and count of a multi-carrier mode
 * (fldigi's carriers are 1.4 baud apart, OFDM's 2): one signal, if the middle carrier has that mode's symbol clock.
 */
type Part = { hz: number; width: number; peakDb: number; lo?: number; hi?: number };
/** Looks for PSK signals of several carriers: equal spacing and one symbol clock. */
export function multiCarrier(x: ArrayLike<number>, parts: Part[], snrDb: number, clocks = new Map<string, number>()): { found: Found; used: Set<number>; clock: number } | null {
  const order = parts.map((p, k) => ({ ...p, k })).sort((a, b) => a.hz - b.hz);
  let best: { found: Found; used: Set<number>; n: number; clock: number } | null = null;
  for (let i = 0; i < order.length; i++) {
    for (let j = i + 1; j < order.length; j++) {
      const sp = order[j].hz - order[i].hz;
      if (sp < 40) continue;
      // the chain to the right, one carrier missed at most (a hump not seen in noise)
      const chain = [order[i], order[j]];
      let skipped = 0;
      for (let want = order[j].hz + sp; ;) {
        let next = order.find(o => Math.abs(o.hz - want) < 0.05 * sp);
        if (!next && !skipped) { next = order.find(o => Math.abs(o.hz - want - sp) < 0.05 * sp); if (next) skipped++; }
        if (!next) break;
        chain.push(next); want = next.hz + sp;
      }
      const count = Math.round((chain[chain.length - 1].hz - chain[0].hz) / sp) + 1;
      // the chain is the whole signal: it spans the signals (or wide signal) its carriers are in
      const los = chain.map(c => c.lo ?? c.hz - c.width / 2), his = chain.map(c => c.hi ?? c.hz + c.width / 2);
      const span = Math.max(...his) - Math.min(...los), covered = (count + 0.5) * sp;
      if (covered < 0.6 * span) continue;
      // alike: within 8 dB (widths are not compared: a hump's width, between dips, is not a carrier's)
      const pk = chain.map(c => c.peakDb);
      if (Math.max(...pk) - Math.min(...pk) > 8) continue;
      const modes = MULTI.filter(m => m.carriers === count && Math.abs(m.sep * m.baud - sp) / sp < 0.06);
      if (!modes.length || (best && best.n >= count)) continue;
      // the middle carrier's clock at that baud
      const mid = chain[Math.floor(chain.length / 2)];
      const baud = modes[0].baud;
      const key = `${Math.round(mid.hz / 5)}:${baud}`;
      let clock = clocks.get(key);
      if (clock === undefined) {
        const b = baseband(x, mid.hz, 0.75 * baud + 5);
        const half = Math.max(1, Math.round(b.fs / baud / 2)), v = new Float64Array(b.re.length);
        for (let k = half; k < v.length; k++) { const dr = b.re[k] - b.re[k - half], di = b.im[k] - b.im[k - half]; v[k] = dr * dr + di * di; }
        clock = line(v, b.fs, baud).mag;
        clocks.set(key, clock);
      }
      if (clock < 0.15) continue;
      const lo = chain[0].hz - baud, hi = chain[chain.length - 1].hz + baud;
      const guesses = modes.map(m => ({ label: m.label, mode: m.mode as KeyboardMode }));
      const found = result({ hz: (lo + hi) / 2, width: hi - lo, snrDb }, guesses,
        `${count} carriers ${Math.round(sp)} Hz apart, ${SPEED_OF(baud)} Bd (clock ${clock.toFixed(2)})`, guesses.length === 1,
        guesses.length > 1 ? 'the same carriers; the error correction differs' : undefined);
      best = { found, used: new Set(chain.map(c => c.k)), n: count, clock };
    }
  }
  return best;
}

/**
 * The humps inside one wide signal (carriers that ran together): peaks of the spectrum smoothed over `kernelHz`,
 * 0.8 dB above the dips beside them (spectra averaged this long are smooth to a few tenths of a dB). (Smoothed less than a carrier's width, a PSK carrier shows two peaks of its
 * own, half a baud either side: so several widths are tried.)
 */
export function humps(seg: Seg, psd: Float64Array, kernelHz: number): { hz: number; width: number; peakDb: number }[] {
  const a = Math.round(seg.lo / BIN), z = Math.round(seg.hi / BIN), out: { hz: number; width: number; peakDb: number }[] = [];
  const kw = Math.max(1, Math.round(kernelHz / BIN / 2)), sm = new Float64Array(psd.length);
  for (let k = Math.max(0, a - 1); k <= Math.min(psd.length - 1, z + 1); k++) {
    let t = 0, c = 0;
    for (let j = -kw; j <= kw; j++) if (psd[k + j] !== undefined) { t += psd[k + j]; c++; }
    sm[k] = db(t / c);
  }
  for (let k = a; k <= z; k++) {
    if (!(sm[k] > sm[k - 1] && sm[k] >= sm[k + 1])) continue;
    // its prominence: out each side until higher ground (or the signal's edge), the lowest point on the way
    let l = k, r = k, lo = k, ro = k;
    while (l > a && sm[l - 1] <= sm[k]) { l--; if (sm[l] < sm[lo]) lo = l; }
    while (r < z && sm[r + 1] <= sm[k]) { r++; if (sm[r] < sm[ro]) ro = r; }
    // the outer side of the first and last carriers falls to the signal's edge, not to a dip: judged by the inner one
    const dips = [l > a ? sm[lo] : -Infinity, r < z ? sm[ro] : -Infinity];
    if (dips[0] === -Infinity && dips[1] === -Infinity) { if (lo === k && ro === k) continue; dips[0] = Math.max(sm[lo], sm[ro]); }
    if (sm[k] - Math.max(...dips) < 0.8) continue;
    // width between its dips; at the signal's edge, twice the inner half
    const width = l <= a ? 2 * (ro - k) * BIN : r >= z ? 2 * (k - lo) * BIN : (ro - lo) * BIN;
    out.push({ hz: k * BIN, width, peakDb: sm[k] });
  }
  return out;
}

/** Everything in a stretch of 12 kHz audio. */
/**
 * Every signal in these 6 s of audio (12 kHz), named by its shape, and then by what only some modes send (packet's
 * frames with a right FCS, …: scandetect.ts), which are sure.
 */
export function scanAudio(x: ArrayLike<number>, endMs?: number): Found[] {
  let found = scanShapes(x);
  if (!found.length) return found;
  // Hell: its letters' doubled rows, read by our own receiver (scanhell.ts). Its fast modes are wide and come in
  // pieces (each named something else): the strongest piece is tried, and the others it covers go
  for (const f of [...found].sort((p, q) => q.snrDb - p.snrDb)) {
    // (not where a signal is sure by what Hell can't have: a PSK clock, a multi-carrier set, RTTY's bits)
    if (!found.includes(f) || (f.sure && /^(PSK|QPSK|8PSK|OFDM|MT63|RTTY|NAVTEX)/.test(f.label))) continue;
    const h = hellHeard(x, f.hz, f.width);
    if (!h) {
      if (/Hell/.test(f.label)) f.sure = false;   // on/off keyed at Hell's speed, but not its letters
      continue;
    }
    // (hard-keyed X5 and X9 spread further than their filter: their side pieces too)
    const w = hellShape(h.mode).width, reach = (/X[59]/.test(h.mode) ? 0.7 : 0.5) * w + 60;
    found = found.filter(q => q === f || /^Packet/.test(q.label) || Math.abs(q.hz - h.hz) > reach);
    Object.assign(f, {
      hz: h.hz, width: Math.max(f.width, w), label: h.label, sure: true, guesses: [{ label: h.label, mode: 'HELL', settings: { hellMode: h.mode } }],
      measured: `${f.measured}; its letters' rows pair up in our Hell receiver (${h.pairing.toFixed(2)})`,
    });
  }
  // packet: Bell 202 always (its two tones can look like anything); HF packet on any signal of about its width
  // (in noise its shape passes for RTTY or MFSK)
  const hf = found.filter(f => f.width > 120 && f.width < 700 && !/^(PSK|QPSK|8PSK|OFDM|MT63)/.test(f.label));
  for (const p of packetHeard(x, hf.map(f => f.hz))) {
    const lo = p.markHz - p.baud / 2, hi = p.spaceHz + p.baud / 2;
    const who = [...new Set(p.frames)];
    const f: Found = {
      hz: (lo + hi) / 2, width: hi - lo, label: `Packet ${p.baud} Bd (AX.25 ${who.slice(0, 2).join(', ')}${who.length > 2 ? ' …' : ''})`,
      guesses: [{ label: `Packet ${p.baud} Bd` }], sure: true, snrDb: Math.max(0, ...found.map(q => q.snrDb)),
      measured: `${p.frames.length} frame${p.frames.length > 1 ? 's' : ''} with a right FCS, ${p.markHz} / ${p.spaceHz} Hz`,
    };
    // the packet signal's pieces, as the shape saw them (between its tones, and just outside), go
    found = found.filter(q => !(q.hz > p.markHz - 100 && q.hz < p.spaceHz + 100));
    found.push(f);
  }
  // a picture: everything in 1100 … 2700 Hz (its band and its strongest sidebands) is the one signal, whatever its
  // pieces looked like
  // (one signal a few hundred Hz wide, or Hell, isn't a picture: IFKP and slow FSQ were taken for SSTV or WEFAX)
  const band = found.filter(f => f.hz > 1100 && f.hz < 2700 && !/^Packet|Hell/.test(f.label));
  const span = band.length ? Math.max(...band.map(f => f.hz + f.width / 2)) - Math.min(...band.map(f => f.hz - f.width / 2)) : 0;
  if (band.some(f => f.hz > 1300 && f.hz < 2500) && span > 450) {
    const pic = picture(x);
    if (pic) {
      pic.snrDb = Math.max(0, ...found.filter(q => q.hz > 1100 && q.hz < 2700).map(q => q.snrDb));
      found = found.filter(q => !(q.hz > 1100 && q.hz < 2700 && !/^Packet/.test(q.label)));
      // and its weaker sidebands further out: single lines, keyed as the picture goes
      found = found.filter(q => !(q.width < 60 && /^(Unknown|CW)/.test(q.label)));
      found.push(pic);
    }
  }
  // FT8 and FT4: on the clock's slots, for their length (when the 6 s ending at endMs show where one starts or ends)
  if (endMs !== undefined) found = found.map(f => (/^FT[48]$/.test(f.label) ? onSlots(x, f, endMs) : f)).filter((f): f is Found => !!f);
  // and by their sync tones, which tell them apart from anything, also where they overlap
  found = withFt(found, ftHeard(x).map(h => ({
    hz: h.hz, width: h.width, label: h.label, guesses: [{ label: h.label }], sure: true,
    snrDb: Math.max(0, ...found.filter(f => Math.abs(f.hz - h.hz) < (f.width + h.width) / 2).map(f => f.snrDb)),
    measured: `its sync tones, ${h.db.toFixed(0)} dB above the others`,
  })));
  // NAVTEX: our receiver locks on
  for (const f of found.filter(q => /^NAVTEX/.test(q.label))) {
    const l = navtexLocks(x, f.hz);
    if (l.locked) Object.assign(f, { sure: true, label: 'NAVTEX / SITOR-B', measured: `${f.measured}; our receiver locked on (${l.chars} characters)` });
  }
  return found.sort((p, q) => p.hz - q.hz);
}

/**
 * What was found, with the FT8 and FT4 signals heard by their sync tones (`ft`) in place of what their shapes were
 * taken for: an unsure signal any of them is in goes, and so does a sure one no wider than they are, or a tone grid
 * (MFSK, Contestia …) they fill a quarter of: that is two or three of them side by side. A signal already
 * named FT8 or FT4 on its own stays as it is (it may say more: that its clock is off). Between three or more of them,
 * on a busy band, what nobody is sure of is the weaker ones, too many together to tell: not shown as another mode.
 */
export function withFt(found: Found[], ft: Found[]): Found[] {
  if (!ft.length) return found;
  const named = (f: Found) => /^FT[48]/.test(f.label) && f.width < 130;
  const fresh = ft.filter(h => !found.some(f => named(f) && f.label.startsWith(h.label) && Math.abs(f.hz - h.hz) < h.width / 2));
  const lo = Math.min(...ft.map(h => h.hz)) - 100, hi = Math.max(...ft.map(h => h.hz)) + 100;
  const kept = found.filter(f => {
    if (/^Packet .*AX\.25/.test(f.label)) return true;
    // (its shape says FT4 where FT8's sync was heard, or the other way round: the sync is right)
    if (named(f) && ft.some(h => f.label.startsWith(h.label))) return !ft.some(h => !f.label.startsWith(h.label) && Math.abs(f.hz - h.hz) < h.width / 2);
    const over = ft.some(h => Math.abs(f.hz - h.hz) < (f.width + h.width) / 2);
    if (f.sure) {
      if (/ tones .* Hz apart/.test(f.measured)) {
        const fill = ft.reduce((a, h) => a + Math.max(0, Math.min(f.hz + f.width / 2, h.hz + h.width / 2) - Math.max(f.hz - f.width / 2, h.hz - h.width / 2)), 0);
        return fill < f.width / 4;
      }
      return !(over && f.width < 100 && ft.some(h => Math.abs(f.hz - h.hz) < h.width / 2));
    }
    return !over && !(ft.length >= 3 && f.hz > lo && f.hz < hi);
  });
  return [...kept, ...fresh];
}

/**
 * A picture on 1500 … 2300 Hz (FM): which one, from its frequency over time.
 *  - WEFAX's APT start or stop: black and white alternating 300 (IOC 576), 675 (IOC 288) or 450 (stop) times a second.
 *  - SSTV: a sync at 1200 Hz (below black) at the start of every line, as often as its mode's lines come.
 *  - WEFAX picture: no sync below black, and the picture repeating at one of WEFAX's line rates.
 */
export function picture(x: ArrayLike<number>): Found | null {
  const b = baseband(x, 1850, 700), fs = b.fs, n = b.re.length;
  // the frequency, sample by sample (where there is signal)
  const f = new Float32Array(n), on = new Uint8Array(n);
  let pw = 0;
  for (let i = 0; i < n; i++) pw += b.re[i] * b.re[i] + b.im[i] * b.im[i];
  pw /= n;
  for (let i = 1; i < n; i++) {
    const re = b.re[i] * b.re[i - 1] + b.im[i] * b.im[i - 1], im = b.im[i] * b.re[i - 1] - b.re[i] * b.im[i - 1];
    f[i] = 1850 + (Math.atan2(im, re) * fs) / (2 * Math.PI);
    on[i] = b.re[i] * b.re[i] + b.im[i] * b.im[i] > 0.1 * pw ? 1 : 0;
  }
  // (smoothed over 2 ms: noise makes the frequency jump about; SSTV's shortest sync is 4.9 ms)
  const k = Math.max(1, Math.round(0.002 * fs));
  for (let i = n - 1; i >= k; i--) { let t = 0; for (let j = 0; j < k; j++) t += f[i - j]; f[i] = t / k; }
  const lit = on.reduce((a, v) => a + v, 0);
  if (lit < 0.3 * n) return null;
  const hz = 1900, width = 800, snrDb = 0;
  // APT: the strongest second of a ±1 square wave (white or black) at each rate
  const sq = Float32Array.from(f, v => (v > 1900 ? 1 : -1)), sec = Math.round(fs);
  /** How strong the black and white alternation is at this rate (WEFAX's start and stop signals). */
  const apt = (rate: number) => {
    let best = 0;
    for (let a = 0; a + sec <= n; a += Math.round(sec / 2)) {
      let sr = 0, si = 0;
      for (let i = a; i < a + sec; i++) { sr += sq[i] * Math.cos((2 * Math.PI * rate * i) / fs); si -= sq[i] * Math.sin((2 * Math.PI * rate * i) / fs); }
      best = Math.max(best, Math.hypot(sr, si) / sec);
    }
    return best;
  };
  for (const [rate, label, settings] of [[300, 'WEFAX IOC 576, APT start', { wefaxMode: 'WEFAX576' }], [675, 'WEFAX IOC 288, APT start', { wefaxMode: 'WEFAX288' }], [450, 'WEFAX, APT stop (the chart ends)', {}]] as const) {
    const a = apt(rate);
    if (a > 0.4) return result({ hz, width, snrDb }, [{ label, mode: 'WEFAX', settings }], `black and white ${rate} times a second (${a.toFixed(2)})`, true);
  }
  // how alike the signal is one period apart
  const alike = (v: Float32Array, lagS: number) => {
    const lag = Math.round(lagS * fs);
    if (lag >= n / 2) return 0;
    let m = 0;
    for (let i = 0; i < n; i++) m += v[i];
    m /= n;
    let sab = 0, saa = 0, sbb = 0;
    for (let i = lag; i < n; i++) { const p = v[i] - m, q = v[i - lag] - m; sab += p * q; saa += p * p; sbb += q * q; }
    return saa && sbb ? sab / Math.sqrt(saa * sbb) : 0;
  };
  // SSTV: syncs below black
  const sync = Float32Array.from(f, (v, i) => (on[i] && v < 1350 ? 1 : 0));
  const syncShare = sync.reduce((a, v) => a + v, 0) / lit;
  if (syncShare > 0.005 && syncShare < 0.2) {
    const scored = SSTV_MODES.filter(m => m.syncHz === 1200 && m.kind !== 'avt').map(m => ({ m, c: alike(sync, m.unitMs / 1000) }));
    const top = Math.max(...scored.map(q => q.c));
    if (top > 0.4) {
      // a mode's lines repeat at its multiples too (Robot 36's syncs every 150 ms fit Scottie DX's 1050): the
      // shortest that fits about as well; modes with the same line timing (Martin 1 and 3, …) can't be told apart
      const pick = scored.filter(q => q.c > top - 0.1).sort((p, q) => p.m.unitMs - q.m.unitMs)[0];
      const ms = scored.filter(q => q.c > pick.c - 0.02 && Math.abs(q.m.unitMs - pick.m.unitMs) < 1);
      const guesses = ms.map(q => ({ label: `SSTV ${q.m.name}`, mode: 'SSTV' as KeyboardMode, settings: { sstvMode: q.m.id } }));
      return result({ hz, width, snrDb }, guesses, `a 1200 Hz sync every ${ms[0].m.unitMs.toFixed(1)} ms (${pick.c.toFixed(2)})`, true, ms.length > 1 ? 'the same line timing; the VIS code tells which' : undefined);
    }
  } else if (syncShare <= 0.005) {
    const scored = WEFAX_LPMS.map(lpm => ({ lpm, c: alike(f, 60 / lpm) }));
    const best = scored.reduce((p, q) => (q.c > p.c ? q : p));
    // (a line rate's multiples repeat too: the fastest that does)
    const pick = [...scored].sort((p, q) => q.lpm - p.lpm).find(q => q.c > best.c - 0.05)!;
    if (pick.c > 0.5) return result({ hz, width, snrDb }, [{ label: `WEFAX, ${pick.lpm} lines a minute`, mode: 'WEFAX', settings: { wefaxLpm: pick.lpm } }], `the picture repeats every ${(60000 / pick.lpm).toFixed(0)} ms (${pick.c.toFixed(2)})`, true);
  }
  return null;
}

/**
 * FT8 (15 s slots, 12.64 s long) and FT4 (7.5 s slots, 4.48 s long) start half a second after a slot starts (give or
 * take the clocks: ±2 s here). Where the 6 s ending at `endMs` (ms since 1970, UTC) show the signal start or stop:
 * on time, it says so; a burst of another length is not FT8 or FT4 (null); off time, it may be, if a clock is wrong.
 */
export function onSlots(x: ArrayLike<number>, f: Found, endMs: number): Found | null {
  const ft8 = f.label === 'FT8', slot = ft8 ? 15 : 7.5, len = ft8 ? 12.64 : 4.48;
  const b = baseband(x, f.hz, f.width / 2 + 10), blk = Math.round(b.fs * 0.05), env: number[] = [];
  for (let a = 0; a + blk <= b.re.length; a += blk) { let p = 0; for (let i = a; i < a + blk; i++) p += b.re[i] * b.re[i] + b.im[i] * b.im[i]; env.push(p / blk); }
  const sorted = [...env].sort((p, q) => p - q), lo = sorted[Math.floor(env.length * 0.1)], hi = sorted[Math.floor(env.length * 0.9)];
  if (hi < 4 * lo) return f;     // on all the time (or too weak to see an edge): nothing to go by
  const mid = Math.sqrt(lo * hi), startS = (endMs - x.length / (RATE / 1000)) / 1000;
  const smooth = env.map((_, i) => { let t = 0, c = 0; for (let j = Math.max(0, i - 2); j <= Math.min(env.length - 1, i + 2); j++) { t += env[j]; c++; } return t / c; });
  let on = -1, off = -1;
  for (let i = 1; i < smooth.length; i++) {
    if (on < 0 && smooth[i - 1] < mid && smooth[i] >= mid) on = i * 0.05;
    if (smooth[i - 1] >= mid && smooth[i] < mid) off = i * 0.05;
  }
  const late = (t: number) => { const s = ((((startS + t - 0.5) % slot) + slot) % slot); return s > slot / 2 ? s - slot : s; };
  if (on >= 0 && off > on && Math.abs(off - on - len) > 1) return null;
  const notes: string[] = [];
  const offTime = (d: number) => ({ ...f, sure: false, label: `${f.label}? (not on the ${slot} s slots: is the PC's clock right?)`, measured: `${f.measured}; ${d.toFixed(1)} s off its slot` });
  if (on >= 0) { const d = late(on); if (Math.abs(d) > 2) return offTime(d); notes.push(`starts on the ${slot} s slot (${d >= 0 ? '+' : ''}${d.toFixed(1)} s)`); }
  if (off >= 0) { const d = late(off - len); if (Math.abs(d) > 2) return offTime(d); notes.push(`ends ${len} s after its slot (${d >= 0 ? '+' : ''}${d.toFixed(1)} s)`); }
  return notes.length ? { ...f, sure: true, measured: `${f.measured}; ${notes.join(', ')}` } : f;
}

/** Every signal in the passband, by shape. */
function scanShapes(x: ArrayLike<number>): Found[] {
  const psd = spectrum(x);
  const { segs, floorDb } = findSignals(psd);
  const found: Found[] = [];
  // multi-carrier signals first: their carriers would each be taken for a PSK signal of its own. The carriers are
  // the narrow signals and the humps in wide ones (carriers that ran together), searched together
  // MT63's flat block (its ripples could pass for a few carriers): MT63, unless carriers covering it have a clear
  // symbol clock
  const mts = new Map<Seg, Found>();
  for (const seg of segs) {
    const m = seg.width > 400 ? mt63(seg, psd, floorDb) : null;
    if (!m) continue;
    // (and no power line: a fast PSK carrier is flat and wide too)
    const bb = baseband(x, seg.hz, seg.width / 2 + 20), ln = carrierLines(bb);
    if (Math.max(ln[2], ln[4], ln[8]) < 0.2 && oneAtATime(bb, seg.width) < 0.2) mts.set(seg, m);
  }
  let rest: Seg[] = segs, mcRest: Seg[] = segs;
  const clocks = new Map<string, number>();
  for (;;) {
    let mc: ReturnType<typeof multiCarrier> = null, parts: (Part & { seg: Seg })[] = [];
    for (const kernel of [15, 25, 40, 60, 90, 120, 180, 250, 350]) {
      const ps: typeof parts = [];
      for (const seg of mcRest) {
        const h = seg.width > 300 ? humps(seg, psd, kernel) : [];
        // (more than 40: ripples, not carriers; the most carriers a mode has is 32)
        if (h.length >= 2 && h.length <= 40) ps.push(...h.map(p => ({ ...p, lo: seg.lo, hi: seg.hi, seg })));
        else ps.push({ hz: seg.hz, width: seg.width, peakDb: seg.peakDb, lo: seg.lo, hi: seg.hi, seg });
      }
      const m = multiCarrier(x, ps, Math.max(0, ...mcRest.map(r => r.snrDb)), clocks);
      if (m && (!mc || m.used.size > mc.used.size)) { mc = m; parts = ps; }
    }
    if (!mc) break;
    const gone = new Set([...mc.used].map(i => parts[i].seg));
    if (mc.clock < 0.25 && [...gone].some(g => mts.has(g))) { mcRest = mcRest.filter(g => !gone.has(g)); continue; }
    found.push(mc.found);
    for (const g of gone) mts.delete(g);
    rest = rest.filter(g => !gone.has(g));
    mcRest = mcRest.filter(g => !gone.has(g));
  }
  for (const [seg, m] of mts) { found.push(m); rest = rest.filter(g => g !== seg); }
  const left = rest;
  const one: { seg: Seg; f: Found }[] = [];
  for (const { seg, shift } of pairs(x, left)) {
    if (shift) {
      const b = baseband(x, seg.hz, seg.width / 2 + 20);
      // (two pieces that take turns but fit no FSK baud: a slow IFK mode, IFKP-0.5 or FSQ-1.5, seen as two tones)
      one.push({ seg, f: twoTone(b, seg, shift, 0) ?? manyTones(b, seg) ?? result(seg, [], `2 tones, shift ${Math.round(shift)} Hz, no usual baud`, false) });
    } else one.push({ seg, f: classify(x, seg, psd, floorDb) });
  }
  // neighbouring narrow pieces nobody is sure of: the tones of one slow or wide MFSK signal, seen apart in noise
  one.sort((p, q) => p.seg.hz - q.seg.hz);
  for (let i = 0; i < one.length;) {
    let j = i;
    while (j + 1 < one.length && one[j + 1].seg.lo - one[j].seg.hi < 120 && one[j + 1].seg.width < 120 && one[j].seg.width < 120 && Math.abs(one[j + 1].seg.peakDb - one[i].seg.peakDb) < 6) j++;
    const unsure = one.slice(i, j + 1).every(o => !o.f.sure);
    if (j > i && (unsure || j - i >= 2)) {
      const lo = one[i].seg.lo, hi = one[j].seg.hi;
      const merged: Seg = { lo, hi, hz: (lo + hi) / 2, width: hi - lo, peakDb: Math.max(...one.slice(i, j + 1).map(o => o.seg.peakDb)), snrDb: Math.max(...one.slice(i, j + 1).map(o => o.seg.snrDb)) };
      const b = baseband(x, merged.hz, merged.width / 2 + 20);
      const m = manyTones(b, merged);
      if (m && m.guesses.length && (unsure || (m.fit ?? 0) > 0.5)) { found.push(m); i = j + 1; continue; }
    }
    found.push(one[i].f);
    i++;
  }
  return found.sort((p, q) => p.hz - q.hz);
}

/** The scanner as a detector: hears all the receive audio and every 2 s says what it found. */
/** What the scanner found, as the screen gets it. */
export function toDetection(f: Found, at: number): Detection {
  return {
    source: 'scan', label: f.label, hz: f.hz, at, mode: f.guesses[0]?.mode, settings: f.guesses[0]?.settings,
    width: f.width, sure: f.sure, measured: f.measured, guesses: f.guesses.map(g => g.label), snrDb: f.snrDb,
  };
}

/** scanAudio on the next turn of the event loop (where there is no scanner process) */
export const scanHere = (x: Float32Array, endMs?: number): Promise<Found[]> => new Promise(done => setImmediate(() => done(scanAudio(x, endMs))));

/**
 * The receive screen's scanner: keeps the last 6 s of audio and every 2 s has `run` scan it (in a process of its
 * own, in the app). A scan still going when the next is due: that one is skipped.
 */
export class ScanRunner {
  private ring = new Float32Array(WINDOW_S * RATE);
  private total = 0;
  private since = 0;
  private busy = false;
  /** the FT8 and FT4 signals heard by their sync, for a slot after: not every 6 s show a whole sync */
  private ft: { at: number; f: Found }[] = [];
  constructor(private run: () => (x: Float32Array, endMs: number) => Promise<Found[]>, private out: (found: Detection[]) => void, private now = () => Date.now()) {}
  /** Takes audio; every EVERY_S seconds a scan starts in the other process, unless one is still running. */
  push(samples: Int16Array | Float32Array) {
    const scale = samples instanceof Int16Array ? 1 / 32768 : 1;
    for (let i = 0; i < samples.length; i++) this.ring[(this.total + i) % this.ring.length] = samples[i] * scale;
    this.total += samples.length;
    this.since += samples.length;
    if (this.since < EVERY_S * RATE || this.total < this.ring.length || this.busy) return;
    this.since = 0;
    const x = new Float32Array(this.ring.length);
    for (let i = 0; i < x.length; i++) x[i] = this.ring[(this.total + i) % this.ring.length];
    const at = this.now();
    this.busy = true;
    this.run()(x, at).then(found => this.out(this.remember(found, at).map(f => toDetection(f, at))), () => { /* the next scan */ }).finally(() => { this.busy = false; });
  }
  /** the signals of this scan, those where FT8 or FT4 was heard in the last slot still called that */
  private remember(found: Found[], at: number): Found[] {
    const now = found.filter(f => f.sure && /^FT[48]$/.test(f.label));
    this.ft = this.ft.filter(q => at - q.at < FT_KEEP_MS && !now.some(f => Math.abs(f.hz - q.f.hz) < f.width / 2));
    // (only where something is on now: between the slots there is nothing to name)
    const still = this.ft.filter(q => found.some(f => (!f.sure || / tones .* Hz apart/.test(f.measured)) && Math.abs(f.hz - q.f.hz) < (f.width + q.f.width) / 2)).map(q => q.f);
    const out = still.length ? withFt(found, [...now, ...still]) : found;
    this.ft.push(...now.map(f => ({ at, f })));
    return out.sort((p, q) => p.hz - q.hz);
  }
  /** Forgets the audio so far. */
  reset() { this.ring.fill(0); this.total = 0; this.since = 0; this.ft = []; }
  /** the last 6 s, oldest first (null until there are 6 s) */
  latest(): Float32Array | null {
    if (this.total < this.ring.length) return null;
    const x = new Float32Array(this.ring.length);
    for (let i = 0; i < x.length; i++) x[i] = this.ring[(this.total + i) % this.ring.length];
    return x;
  }
}

/** The scanner in this process, for tests; the app uses ScanRunner, which does not hold it up. */
export class ModeScanner implements Detector {
  private ring: Float32Array;
  private total = 0;
  private since = 0;
  constructor(private rate = RATE) { this.ring = new Float32Array(WINDOW_S * RATE); }
  /** Takes audio; gives what was found. */
  push(samples: Int16Array | Float32Array): Detection[] {
    const scale = samples instanceof Int16Array ? 1 / 32768 : 1;
    for (let i = 0; i < samples.length; i++) this.ring[(this.total + i) % this.ring.length] = samples[i] * scale;
    this.total += samples.length;
    this.since += samples.length;
    if (this.since < EVERY_S * this.rate || this.total < this.ring.length) return [];
    this.since = 0;
    const x = new Float32Array(this.ring.length);
    for (let i = 0; i < x.length; i++) x[i] = this.ring[(this.total + i) % this.ring.length];
    const at = Date.now();
    return scanAudio(x).map(f => toDetection(f, at));
  }
  /** Forgets the audio so far. */
  reset() { this.ring.fill(0); this.total = 0; this.since = 0; }
}
