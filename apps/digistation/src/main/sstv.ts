/**
 * File Name sstv.ts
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
 * Part of : Main process – Keyboard modes
 * Purpose : SSTV modem.
 *
 * SSTV (slow-scan television), receive: the picture modes most used on the air, started by their VIS code or by
 * hand. Timings are the published ones (the same as MMSSTV and QSSTV's table); the receiver is written here.
 *
 *  - FM on audio: sync 1200 Hz, black 1500 Hz, white 2300 Hz.
 *  - VIS code before each picture: 1900 Hz for 300 ms, 1200 Hz 10 ms, 1900 Hz 300 ms, a 1200 Hz start bit,
 *    seven data bits and an even parity bit (1100 Hz a one, 1300 Hz a zero, low bit first), a 1200 Hz stop bit,
 *    30 ms each. The picture starts straight after it. MMSSTV's own modes (MR, MP, ML) send 16 bits: 0x23 (which
 *    has the wrong parity, so no 8-bit code is read from it) and then the mode's byte, no parity.
 *  - Martin 1 to 4, Scottie 1 to 4 and DX, Robot 24, 36 and 72 and Robot B&W 8 and 12, PD 50 to 290, Wraase SC2-60,
 *    120 and 180, Pasokon P3, P5 and P7, MMSSTV's MR, MP and ML, MMSSTV's narrow MN and MC, AVT 90, and FAX480.
 *    Martin, Scottie, Wraase, Pasokon, MC and AVT send green, blue and red (MC and AVT red first); Robot, PD and
 *    MMSSTV's others send brightness and colour difference (Y, R-Y, B-Y), Robot 36, PD, MP and MN sharing the colour
 *    between two lines; B&W and FAX480 brightness only.
 *  - FAX480 has no VIS code: it starts with 1500 and 2300 Hz in turn, 2.05 ms each, for 5 s (heard here too).
 *  - MMSSTV's narrow modes (MN73, MN110, MN140, MC110, MC140, MC180) are in another band: sync 1900 Hz, black
 *    2044, white 2300, and their own VIS: 1900 Hz 300 ms, 2100 Hz 100 ms, a 1900 Hz start bit, then 24 bits of
 *    22 ms (1900 a one, 2100 a zero, low bit first): 0x2D, 0x15, the mode's 6 bits and those xor 0x15, 6 bits each.
 *  - AVT 90 has no syncs in its lines (red, green, blue, 125 ms each). Its VIS code (68) is sent three times, then a
 *    header: 32 words of a 1900 Hz bit and 16 data bits (1600 Hz a one, 2200 a zero, high bit first, 9.7646 ms
 *    each), counting the words down to the picture, which starts 0.3 ms after the last. Where the lines start is
 *    found from that header, and the lines are then read by the clock alone (as MMSSTV does: slant is not corrected).
 *  - Timings are MMSSTV's (its source, sstv.cpp); FAX480 is QSSTV's.
 *
 * The receiver: the audio mixed down and filtered, an FM discriminator (the frequency every sample), the VIS
 * code read from 1 ms averages (each part's median, with the 1900 Hz leader giving how far off tune the signal
 * is), then each picture line read from the samples where it should be. The sync pulses are found in every
 * line and a straight line fitted through them, so a sound card running a little fast or slow (slant) and a
 * start a few ms out are corrected as the picture comes in; when it ends, the whole picture is drawn again with
 * the final fit. A picture can also be started by hand (no VIS heard): the line start is found from the syncs.
 *
 * Sending: sstvTones (the VIS code, AVT's header, then the lines, as MMSSTV sends them), made into audio by
 * SstvSender a piece at a time; sstvWave all at once (the tests).
 */

import type { Detection } from '../shared/types';
import type { Detector } from './rsid';

export const SSTV_RATE = 12000;
/** What a stretch of the line carries: a colour, brightness (of the first or second line) or colour difference. */
type Ch = 'R' | 'G' | 'B' | 'Y0' | 'Y1' | 'U' | 'V';
/** A piece of the line in time: a fixed tone, or a channel's pixels. */
interface Seg { ms: number; hz?: number; ch?: Ch; sync?: boolean }
/** One SSTV mode's timing. */
export interface SstvMode {
  id: string; name: string; vis: number; width: number; height: number;
  /** picture lines in one unit (the part that repeats: one line, or two for Robot 36 and PD) */
  rows: number; color: 'RGB' | 'YUV' | 'BW';
  /** ms before the first unit (Scottie: one extra sync) */
  lead: number;
  segs: Seg[]; unitMs: number; syncMs: number; syncAt: number;
  /** black and sync, Hz: 1500 and 1200, or 2044 and 1900 for MMSSTV's narrow modes (white is 2300 in both) */
  black: number; syncHz: number;
  /** MMSSTV's narrow modes (their own VIS), or AVT (no syncs: a coded header gives where the lines start) */
  kind?: 'narrow' | 'avt';
}

/** vis: the 7-bit code, or 0x23nn for MMSSTV's 16-bit ones, or the 24 bits (low bit first) of a narrow mode's, or −1
 *  for none (FAX480) */
function mode(id: string, name: string, vis: number, width: number, height: number, rows: number, color: SstvMode['color'], segs: Seg[], lead = 0, kind?: SstvMode['kind']): SstvMode {
  let t = 0, syncAt = -1, syncMs = 0;
  for (const s of segs) { if (s.sync && syncAt < 0) { syncAt = t; syncMs = s.ms; } t += s.ms; }
  const narrow = kind === 'narrow';
  return { id, name, vis, width, height, rows, color, lead, segs, unitMs: t, syncMs, syncAt, black: narrow ? 2044 : 1500, syncHz: narrow ? 1900 : 1200, ...(kind ? { kind } : {}) };
}
const S = (ms: number): Seg => ({ ms, hz: 1200, sync: true });
const P = (ms: number, hz = 1500): Seg => ({ ms, hz });
const C = (ch: Ch, ms: number): Seg => ({ ms, ch });
const martin = (scan: number) => [S(4.862), P(0.572), C('G', scan), P(0.572), C('B', scan), P(0.572), C('R', scan), P(0.572)];
const scottie = (scan: number) => [P(1.5), C('G', scan), P(1.5), C('B', scan), S(9), P(1.5), C('R', scan)];
const pd = (px: number, w: number) => [S(20), P(2.08), C('Y0', px * w), C('V', px * w), C('U', px * w), C('Y1', px * w)];
const pasokon = (sync: number, porch: number, scan: number) => [S(sync), P(porch), C('R', scan), P(porch), C('G', scan), P(porch), C('B', scan), P(porch)];
/** Wraase SC2: sync and porch (MMSSTV's offset), red, green and blue */
const wraase = (off: number, scan: number) => [S(off - 0.5), P(0.5), C('R', scan), C('G', scan), C('B', scan)];
/** Robot 24 and 72: Y, then R-Y and B-Y at half its length, each after a separator (its first part says which) */
const robot = (sync: number, porch: number, y: number, gap: number) => [S(sync), P(porch), C('Y0', y), P(gap * 0.75), P(gap * 0.25, 1900), C('V', y / 2), P(gap * 0.75, 2300), P(gap * 0.25, 1900), C('U', y / 2)];
/** MMSSTV's MR and ML: Y, R-Y, B-Y (half length), 0.1 ms between */
const mmr = (y: number) => [S(9), P(1), C('Y0', y), P(0.1), C('V', y / 2), P(0.1), C('U', y / 2), P(0.1)];
/** MMSSTV's MP: as PD, two lines' Y with their shared R-Y and B-Y */
const mmp = (scan: number) => [S(9), P(1), C('Y0', scan), C('V', scan), C('U', scan), C('Y1', scan)];
const bw = (scan: number) => [S(6), P(2), C('Y0', scan)];
// MMSSTV's narrow modes: sync 1900 Hz, black 2044 (MMSSTV's LineMN and LineMC)
const SN = (ms: number): Seg => ({ ms, hz: 1900, sync: true });
const PN = (ms: number): Seg => ({ ms, hz: 2044 });
const mn = (scan: number) => [SN(9), PN(1), C('Y0', scan), C('V', scan), C('U', scan), C('Y1', scan)];
const mc = (scan: number) => [SN(8), PN(0.5), C('R', scan), C('G', scan), C('B', scan)];
/** a narrow mode's 24-bit VIS from its 6-bit code: 0x2D, 0x15, the code, the code xor 0x15 (6 bits each, low first) */
const nvis = (d: number) => 0x56d | (d << 12) | ((d ^ 0x15) << 18);
/** AVT's header: a 1900 Hz bit and 16 data bits, 9.7646 ms each, 32 times; the picture 0.305 ms after it */
export const AVT_BIT_MS = 9.7646;
const AVT_HEADER_MS = 32 * 17 * AVT_BIT_MS + 0.30514375;

export const SSTV_MODES: SstvMode[] = [
  mode('M1', 'Martin 1', 44, 320, 256, 1, 'RGB', martin(146.432)),
  mode('M2', 'Martin 2', 40, 320, 256, 1, 'RGB', martin(73.216)),
  mode('S1', 'Scottie 1', 60, 320, 256, 1, 'RGB', scottie(138.24), 9),
  mode('S2', 'Scottie 2', 56, 320, 256, 1, 'RGB', scottie(88.064), 9),
  mode('SDX', 'Scottie DX', 76, 320, 256, 1, 'RGB', scottie(345.6), 9),
  mode('M3', 'Martin 3', 36, 320, 128, 1, 'RGB', martin(146.432)),
  mode('M4', 'Martin 4', 32, 320, 128, 1, 'RGB', martin(73.216)),
  mode('S3', 'Scottie 3', 52, 320, 128, 1, 'RGB', scottie(138.24), 9),
  mode('S4', 'Scottie 4', 48, 320, 128, 1, 'RGB', scottie(88.064), 9),
  mode('R24', 'Robot 24', 4, 160, 120, 1, 'YUV', robot(6, 2, 92, 4)),
  mode('R36', 'Robot 36', 8, 320, 240, 2, 'YUV', [S(9), P(3), C('Y0', 88), P(4.5), P(1.5, 1900), C('V', 44), S(9), P(3), C('Y1', 88), P(4.5, 2300), P(1.5, 1900), C('U', 44)]),
  mode('R72', 'Robot 72', 12, 320, 240, 1, 'YUV', robot(9, 3, 138, 6)),
  mode('BW8', 'Robot B&W 8', 2, 160, 120, 1, 'BW', bw(58.89709)),
  mode('BW12', 'Robot B&W 12', 6, 160, 120, 1, 'BW', bw(92)),
  mode('PD50', 'PD 50', 93, 320, 256, 2, 'YUV', pd(0.286, 320)),
  mode('PD90', 'PD 90', 99, 320, 256, 2, 'YUV', pd(0.532, 320)),
  mode('PD120', 'PD 120', 95, 640, 496, 2, 'YUV', pd(0.19, 640)),
  mode('PD160', 'PD 160', 98, 512, 400, 2, 'YUV', pd(0.382, 512)),
  mode('PD180', 'PD 180', 96, 640, 496, 2, 'YUV', pd(0.286, 640)),
  mode('PD240', 'PD 240', 97, 640, 496, 2, 'YUV', pd(0.382, 640)),
  mode('PD290', 'PD 290', 94, 800, 616, 2, 'YUV', pd(0.286, 800)),
  mode('SC260', 'Wraase SC2-60', 59, 320, 256, 1, 'RGB', wraase(6.0006, 78.128)),
  mode('SC2120', 'Wraase SC2-120', 63, 320, 256, 1, 'RGB', wraase(6.02248, 156.5)),
  mode('SC2180', 'Wraase SC2-180', 55, 320, 256, 1, 'RGB', wraase(6.0437, 235)),
  mode('P3', 'Pasokon P3', 113, 640, 496, 1, 'RGB', pasokon(5.208, 1.042, 133.333)),
  mode('P5', 'Pasokon P5', 114, 640, 496, 1, 'RGB', pasokon(7.813, 1.563, 200)),
  mode('P7', 'Pasokon P7', 115, 640, 496, 1, 'RGB', pasokon(10.417, 2.083, 266.667)),
  mode('MR73', 'MMSSTV MR73', 0x2345, 320, 256, 1, 'YUV', mmr(138)),
  mode('MR90', 'MMSSTV MR90', 0x2346, 320, 256, 1, 'YUV', mmr(171)),
  mode('MR115', 'MMSSTV MR115', 0x2349, 320, 256, 1, 'YUV', mmr(220)),
  mode('MR140', 'MMSSTV MR140', 0x234a, 320, 256, 1, 'YUV', mmr(269)),
  mode('MR175', 'MMSSTV MR175', 0x234c, 320, 256, 1, 'YUV', mmr(337)),
  mode('MP73', 'MMSSTV MP73', 0x2325, 320, 256, 2, 'YUV', mmp(140)),
  mode('MP115', 'MMSSTV MP115', 0x2329, 320, 256, 2, 'YUV', mmp(223)),
  mode('MP140', 'MMSSTV MP140', 0x232a, 320, 256, 2, 'YUV', mmp(270)),
  mode('MP175', 'MMSSTV MP175', 0x232c, 320, 256, 2, 'YUV', mmp(340)),
  mode('ML180', 'MMSSTV ML180', 0x2385, 640, 496, 1, 'YUV', mmr(176.5)),
  mode('ML240', 'MMSSTV ML240', 0x2386, 640, 496, 1, 'YUV', mmr(236.5)),
  mode('ML280', 'MMSSTV ML280', 0x2389, 640, 496, 1, 'YUV', mmr(277.5)),
  mode('ML320', 'MMSSTV ML320', 0x238a, 640, 496, 1, 'YUV', mmr(317.5)),
  mode('MN73', 'MMSSTV MN73', nvis(0x02), 320, 256, 2, 'YUV', mn(140), 0, 'narrow'),
  mode('MN110', 'MMSSTV MN110', nvis(0x04), 320, 256, 2, 'YUV', mn(212), 0, 'narrow'),
  mode('MN140', 'MMSSTV MN140', nvis(0x05), 320, 256, 2, 'YUV', mn(270), 0, 'narrow'),
  mode('MC110', 'MMSSTV MC110', nvis(0x14), 320, 256, 1, 'RGB', mc(140), 0, 'narrow'),
  mode('MC140', 'MMSSTV MC140', nvis(0x15), 320, 256, 1, 'RGB', mc(180), 0, 'narrow'),
  mode('MC180', 'MMSSTV MC180', nvis(0x16), 320, 256, 1, 'RGB', mc(232), 0, 'narrow'),
  // no syncs; lead: the two more VIS codes after the first (910 ms each) and the header
  mode('AVT90', 'AVT 90', 68, 320, 240, 1, 'RGB', [C('R', 125), C('G', 125), C('B', 125)], 2 * 910 + AVT_HEADER_MS, 'avt'),
  // the line ends with its sync (QSSTV): 500 lines in 133.633 s
  mode('FAX480', 'FAX480', -1, 512, 500, 1, 'BW', [C('Y0', 133633 / 500 - 5.12), S(5.12)]),
];
export const SSTV_DEFAULT = 'M1';
export const sstvMode = (id: string | undefined) => SSTV_MODES.find(m => m.id === id);
export const sstvByVis = (vis: number) => (vis < 0 ? undefined : SSTV_MODES.find(m => m.vis === vis));
/** seconds a picture takes */
export const sstvSeconds = (m: SstvMode) => (m.lead + (m.height / m.rows) * m.unitMs) / 1000;

const level = (f: number, black = 1500) => Math.max(0, Math.min(255, Math.round(((f - black) * 255) / (2300 - black))));
const clamp8 = (v: number) => Math.max(0, Math.min(255, Math.round(v)));

// ------------------------------------------------------------------ the FM discriminator

/** 12 kHz audio in, its frequency (Hz) every sample out: mixed down at 1700 Hz, low-pass filtered, phase steps */
class Discriminator {
  private static readonly N = 31;
  private taps: Float32Array;
  private re = new Float32Array(2 * Discriminator.N);
  private im = new Float32Array(2 * Discriminator.N);
  private k = 0;
  private oc = 1; private os = 0; private dc: number; private ds: number; private nrm = 0;
  private lr = 0; private li = 0;
  /** Makes the low-pass filter. */
  constructor(private rate: number) {
    const N = Discriminator.N, fc = 1000 / rate;
    this.taps = new Float32Array(N);
    let sum = 0;
    for (let i = 0; i < N; i++) {
      const x = i - (N - 1) / 2;
      const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (N - 1));
      this.taps[i] = (x === 0 ? 2 * fc : Math.sin(2 * Math.PI * fc * x) / (Math.PI * x)) * w;
      sum += this.taps[i];
    }
    for (let i = 0; i < N; i++) this.taps[i] /= sum;
    this.dc = Math.cos((2 * Math.PI * 1700) / rate); this.ds = Math.sin((2 * Math.PI * 1700) / rate);
  }
  /** One sample in, its frequency in Hz out. */
  run(x: number): number {
    const N = Discriminator.N;
    const c = this.oc * this.dc - this.os * this.ds, sn = this.os * this.dc + this.oc * this.ds;
    this.oc = c; this.os = sn;
    if (++this.nrm >= 1024) { this.nrm = 0; const g = 1 / Math.hypot(c, sn); this.oc *= g; this.os *= g; }
    // each sample goes in twice, N apart, so the last N are always in a row
    this.re[this.k] = this.re[this.k + N] = x * c;
    this.im[this.k] = this.im[this.k + N] = -x * sn;
    this.k = (this.k + 1) % N;
    let r = 0, i = 0;
    const re = this.re, im = this.im, taps = this.taps, k = this.k;
    for (let j = 0; j < N; j++) { const t = taps[j]; r += re[k + j] * t; i += im[k + j] * t; }
    // the phase step from the last sample
    const dr = r * this.lr + i * this.li, di = i * this.lr - r * this.li;
    this.lr = r; this.li = i;
    return 1700 + (Math.atan2(di, dr) * this.rate) / (2 * Math.PI);
  }
}

// ------------------------------------------------------------------ a picture being received

/** A received picture. `why` says how it ended, `offsetHz` how far off tune it was. */
export interface SstvPicture { mode: SstvMode; rows: Uint8Array[]; why: string; vis: boolean; offsetHz: number }

/** A picture being received: its audio (as frequencies), its timing and the lines drawn so far. */
class Picture {
  readonly T0: number;
  T: number;
  s0: number;
  buf: Float32Array;
  filled = 0;
  done = 0;                  // units drawn
  syncs: (number | null)[] = [];
  rows: Uint8Array[] = [];
  phased: boolean;           // where the lines start is known
  checked = false;           // Robot 36's line order looked at
  missed = 0;                // units in a row with no sync
  fitFrom = 0;               // syncs before this unit are left out of the fit (the audio jumped there)
  jumps: number[] = [];      // how far the syncs found by the wide search are from where they were expected
  /** the stretches between jumps in the audio, all but the last (from fitFrom on): their units and their timing */
  stretches: { from: number; to: number; s0: number; T: number }[] = [];
  /** the audio jumped at unit u: the timing so far is kept for the units before it, then moved by `by` samples */
  jumpAt(u: number, by: number) {
    if (u > this.fitFrom) this.stretches.push({ from: this.fitFrom, to: u, s0: this.s0, T: this.T });
    else {
      // at or before the last jump: a correction of it (Robot 36's line order put right after the wide search moved
      // the timing), so the stretch before it ends here instead
      this.stretches = this.stretches.filter(x => x.from < u);
      const last = this.stretches[this.stretches.length - 1];
      if (last && last.to > u) last.to = u;
    }
    this.s0 += by; this.fitFrom = u;
  }
  readonly units: number;
  /** Makes room for the whole picture; `start` is its first sample. */
  constructor(readonly mode: SstvMode, readonly start: number, readonly offsetHz: number, readonly rate: number, readonly vis: boolean) {
    this.T0 = this.T = (mode.unitMs * rate) / 1000;
    this.s0 = (mode.lead * rate) / 1000;
    this.units = mode.height / mode.rows;
    this.buf = new Float32Array(Math.ceil(this.s0 + this.units * this.T0 * 1.01 + rate * 0.5));
    this.phased = vis && mode.kind !== 'avt';
    // AVT started by hand: drawn from here unless its header is heard
    if (mode.kind === 'avt' && !vis) this.s0 = 0;
    this.gMid = mode.syncHz + ((mode.black - mode.syncHz) * 2) / 3;
    this.gScale = (mode.black - mode.syncHz) / 2;
  }
  private gMid: number; private gScale: number;
  private avtTried = 0;      // AVT: samples there were when the header was last looked for
  /** All its audio is in. */
  get full() { return this.filled >= this.buf.length; }
  /** samples from the start of a unit to a time in it */
  at(u: number, ms: number) { return this.s0 + u * this.T + ((ms * this.rate) / 1000) * (this.T / this.T0); }

  /** how sync-like a stretch is: the sum of +1 (1200 Hz) … −1 (1500 Hz and up); narrow modes 1900 … 2044 */
  private g(i: number) { const f = this.buf[i] - this.offsetHz; return Math.max(-1, Math.min(1, (this.gMid - f) / this.gScale)); }
  /** the best place for a sync near `e`, or null */
  findSync(e: number, win: number): number | null {
    const L = Math.max(1, Math.round((this.mode.syncMs * this.rate) / 1000));
    const a = Math.max(0, Math.floor(e - win)), b = Math.min(this.filled - L, Math.ceil(e + win));
    if (b <= a) return null;
    let s = 0;
    for (let i = a; i < a + L; i++) s += this.g(i);
    let best = s, at = a;
    for (let p = a + 1; p <= b; p++) { s += this.g(p + L - 1) - this.g(p - 1); if (s > best) { best = s; at = p; } }
    return best > 0.5 * L ? at : null;
  }
  /** started by hand: where the lines start, from the syncs of the units so far */
  phase(): boolean {
    if (this.mode.kind === 'avt') return this.avtPhase();
    const L = Math.max(1, Math.round((this.mode.syncMs * this.rate) / 1000));
    const n = Math.floor(this.filled / this.T) - 1;
    if (n < 2) return false;
    const T = Math.round(this.T);
    const score = new Float32Array(T);
    for (let u = 0; u < n; u++) {
      const base = Math.round(u * this.T);
      let s = 0;
      for (let i = 0; i < L; i++) s += this.g(base + i);
      for (let p = 0; p < T; p++) { score[p] += s; s += this.g(base + p + L) - this.g(base + p); }
    }
    let best = 0;
    for (let p = 1; p < T; p++) if (score[p] > score[best]) best = p;
    if (score[best] < 0.4 * L * n) return false;
    let s0 = best - (this.mode.syncAt * this.rate) / 1000;
    while (s0 < 0) s0 += this.T;
    this.s0 = s0;
    this.halfCheck();
    this.checked = true;
    this.phased = true;
    return true;
  }
  /** AVT: where the lines start, from the header's words (each says how many come after it). Looked for every
   *  0.25 s; until the whole header from the first word found is here. None found by the time the picture should
   *  have started: from where it would start after the first VIS code (or, started by hand, from the start) */
  avtPhase(): boolean {
    const r = this.rate, B = AVT_BIT_MS, W = 17 * B;
    if (this.filled - this.avtTried < r / 4 && !this.full) return false;
    this.avtTried = this.filled;
    const msN = Math.floor((this.filled * 1000) / r);
    const ms = new Float32Array(msN);
    for (let k = 0; k < msN; k++) {
      const a = Math.round((k * r) / 1000), b = Math.round(((k + 1) * r) / 1000);
      let s = 0; for (let i = a; i < b; i++) s += this.buf[i];
      ms[k] = s / (b - a) - this.offsetHz;
    }
    // the mean of a bit's middle (from ms t to t + B)
    const val = (t: number) => { const a = Math.ceil(t + 2), b = Math.floor(t + B - 2); let s = 0; for (let k = a; k < b; k++) s += ms[k]; return s / (b - a); };
    /** the word starting at ms t: its number (0 … 31), or −1 */
    const word = (t: number): number => {
      if (t < 0 || t + W > msN || Math.abs(val(t) - 1900) > 120) return -1;
      let w = 0;
      for (let j = 1; j <= 16; j++) {
        const f = val(t + j * B);
        if (f < 1780) w = (w << 1) | 1; else if (f > 2020) w <<= 1; else return -1;
      }
      const h = w >> 8, l = w & 0xff;
      return h + l === 0xff && l >= 0xa0 && l <= 0xbf ? l - 0xa0 : -1;
    };
    // a word reads the same over a few ms (each bit's middle is read): the middle of the best run of them
    let best = { score: 0, t: 0, n: 0, run: 0 };
    for (let t = 0; t + W <= msN; t++) {
      const n = word(t);
      if (n < 0 || t + (32 - n) * W > msN) continue;      // not a word, or the header from it not all here yet
      let score = 0;
      for (let k = 0; k < 32 - n; k++) if (word(t + k * W) === n + k) score++;
      if (score > best.score) best = { score, t, n, run: 1 };
      else if (score === best.score && n === best.n && t === best.t + best.run) best.run++;
    }
    best.t += (best.run - 1) / 2;
    if (best.score >= Math.min(4, 32 - best.n)) {
      // to the sample: the header as sent against what is heard, ±2 ms
      const at = (best.t * r) / 1000, bs = (B * r) / 1000;
      const want = (q: number): number => {     // q: samples from the start of the found word
        const k = Math.floor(q / (17 * bs)), j = Math.floor((q - k * 17 * bs) / bs);
        if (j === 0) return 1900;
        const w = ((0x5f - (best.n + k)) << 8) | (0xa0 + best.n + k);
        return (w >> (16 - j)) & 1 ? 1600 : 2200;
      };
      const span = Math.floor((32 - best.n) * 17 * bs);
      let bestErr = Infinity, bestD = 0;
      for (let d = -Math.round((2 * r) / 1000); d <= Math.round((2 * r) / 1000); d++) {
        let e = 0;
        for (let q = 0; q < span; q++) { const i = Math.round(at) + d + q; if (i < 0 || i >= this.filled) continue; const x = this.buf[i] - this.offsetHz - want(q); e += x * x; }
        if (e < bestErr) { bestErr = e; bestD = d; }
      }
      this.s0 = Math.round(at) + bestD + span + (0.30514375 * r) / 1000;
      this.phased = true;
      return true;
    }
    // none heard by a second after the picture would start after the first VIS code: the timing by the VIS code (or,
    // started by hand, from where it was started)
    if (this.filled > (this.mode.lead * r) / 1000 + r) { this.phased = true; return true; }
    return false;
  }
  /** Robot 36: a unit is two lines with a sync each; the separator says which line carries R-Y */
  halfCheck(u = 0) { if (this.wrongHalf(u)) this.s0 += this.T / 2; }
  /** Robot 36: unit u's first separator is 2300 Hz (B-Y's), so the unit is being read from its second line. Measured
   *  from the sync found for it when there is one (`sync`), not where the timing so far puts it: straight after a
   *  jump in the audio, before the timing has moved, that would look at the wrong place */
  wrongHalf(u: number, sync?: number | null): boolean {
    if (this.mode.id !== 'R36') return false;
    const k = this.T / this.T0, ms = (x: number) => ((x * this.rate) / 1000) * k;
    const start = sync !== null && sync !== undefined ? sync - ms(this.mode.syncAt) : this.at(u, 0);
    const a = Math.round(start + ms(9 + 3 + 88)), b = Math.round(start + ms(9 + 3 + 88 + 4.5));
    if (b >= this.filled || a < 0) return false;
    let s = 0;
    for (let i = a; i < b; i++) s += this.buf[i] - this.offsetHz;
    return s / Math.max(1, b - a) > 1900;
  }
  swapped = 0;               // Robot 36: units in a row read from their second line
  /** the timing now: a straight line through the syncs of the last 32 units (since any jump in the audio) */
  fit(): void {
    const f = this.lineFit(Math.max(this.fitFrom, this.done - 32), this.done + 1);
    if (!f) return;
    this.T = f.b;
    this.s0 = f.a - ((this.mode.syncAt * this.rate) / 1000) * (f.b / this.T0);
  }
  /** where unit u starts, from the syncs near it (a line through units u − 12 … u + 12): for the final drawing, so
   *  a jump in the audio (a dropout) spoils only the lines next to it */
  unitStart(u: number): number {
    // only syncs on its own side of any jump the audio was seen to make (a stretch); in it, the line through the
    // syncs before it or the one through those after it, whichever its own sync is nearer (next to a jump not seen,
    // one of them is on the other side); with no sync of its own, the one through more
    const sa = (this.mode.syncAt * this.rate) / 1000, own = this.syncs[u];
    const st = this.stretches.find(x => u >= x.from && u < x.to);
    const lo = st ? st.from : this.fitFrom, hi = st ? st.to : Infinity;
    const fits = [this.lineFit(Math.max(lo, u - 12), Math.min(hi, u + 1)), this.lineFit(u, Math.min(hi, u + 13)), this.lineFit(Math.max(lo, u - 12), Math.min(hi, u + 13))]
      .filter((f): f is { a: number; b: number; n: number } => !!f);
    // too few syncs in its stretch for a line: the timing it was read with (a stretch before a jump keeps its own)
    if (!fits.length) return st ? st.s0 + u * st.T : this.at(u, 0);
    const pred = (f: { a: number; b: number }) => f.a + f.b * u;
    const f = own !== null && own !== undefined ? fits.reduce((x, y) => (Math.abs(pred(y) - own) < Math.abs(pred(x) - own) ? y : x))
      : fits.reduce((x, y) => (y.n > x.n ? y : x));
    return pred(f) - sa * (f.b / this.T0);
  }
  /** a straight line through the syncs found in units lo … hi − 1, leaving out ones well off it */
  lineFit(lo: number, hi: number): { a: number; b: number; n: number } | null {
    let pts: [number, number][] = [];
    for (let u = lo; u < Math.min(hi, this.syncs.length); u++) { const p = this.syncs[u]; if (p !== null && p !== undefined) pts.push([u, p]); }
    if (pts.length < 6) return null;
    let a = 0, b = this.T;
    for (let pass = 0; pass < 2; pass++) {
      const n = pts.length; let sx = 0, sy = 0, sxx = 0, sxy = 0;
      for (const [x, y] of pts) { sx += x; sy += y; sxx += x * x; sxy += x * y; }
      const d = n * sxx - sx * sx;
      if (d <= 0) return null;
      b = (n * sxy - sx * sy) / d; a = (sy - b * sx) / n;
      const res = pts.map(([x, y]) => Math.abs(y - a - b * x));
      const lim = Math.max(3 * [...res].sort((p, q) => p - q)[Math.floor(res.length / 2)], this.rate / 1000);
      pts = pts.filter((_, i) => res[i] <= lim);
      if (pts.length < 6) return null;
    }
    if (Math.abs(b / this.T0 - 1) > 0.01) return null;     // more than 1 %: not a sound card's clock
    return { a, b, n: pts.length };
  }
  /** a unit's picture lines from where they are now thought to be */
  drawUnit(u: number, start?: number): Uint8Array[] {
    const m = this.mode, w = m.width, val: Partial<Record<Ch, Uint8Array>> = {};
    const k = this.T / this.T0, s = start ?? this.at(u, 0), pos = (ms: number) => s + ((ms * this.rate) / 1000) * k;
    let t = 0;
    for (const sg of m.segs) {
      if (sg.ch) {
        const out = new Uint8Array(w);
        for (let x = 0; x < w; x++) {
          const p0 = pos(t + (sg.ms * x) / w), p1 = pos(t + (sg.ms * (x + 1)) / w);
          let i0 = Math.floor(p0), i1 = Math.floor(p1);
          if (i1 <= i0) i1 = i0 + 1;
          i0 = Math.max(0, Math.min(this.filled - 1, i0)); i1 = Math.max(i0 + 1, Math.min(this.filled, i1));
          let s = 0; for (let i = i0; i < i1; i++) s += this.buf[i];
          out[x] = level(s / (i1 - i0) - this.offsetHz, m.black);
        }
        val[sg.ch] = out;
      }
      t += sg.ms;
    }
    const rows: Uint8Array[] = [];
    for (let r = 0; r < m.rows; r++) {
      const row = new Uint8Array(w * 3);
      for (let x = 0; x < w; x++) {
        if (m.color === 'RGB') { row[3 * x] = val.R![x]; row[3 * x + 1] = val.G![x]; row[3 * x + 2] = val.B![x]; continue; }
        if (m.color === 'BW') { row[3 * x] = row[3 * x + 1] = row[3 * x + 2] = val.Y0![x]; continue; }
        const Y = (r === 0 ? val.Y0! : val.Y1!)[x], U = val.U![x] - 128, V = val.V![x] - 128;
        row[3 * x] = clamp8(Y + 1.402 * V); row[3 * x + 1] = clamp8(Y - 0.344 * U - 0.714 * V); row[3 * x + 2] = clamp8(Y + 1.772 * U);
      }
      rows.push(row);
    }
    return rows;
  }
  /** units whose samples are all here */
  ready(u: number) { return this.at(u + 1, 0) + (this.T * 0.01) + this.rate * 0.02 <= this.filled || (this.full && u < this.units); }
}

// ------------------------------------------------------------------ the receiver

/** What the receiver tells. */
export interface SstvEvents {
  /** picture lines, the first being line `first` */
  rows?(first: number, rows: Uint8Array[], mode: SstvMode): void;
  /** the whole picture, drawn again with the final timing, when it ends */
  image?(p: SstvPicture): void;
  /** a picture started */
  begin?(mode: SstvMode, vis: boolean): void;
}

/**
 * Hears the audio all the time for VIS codes (a Detector, like RSID). While `active` (the SSTV screen is on),
 * pictures are drawn as they come; otherwise a picture heard is kept for a while, so switching to SSTV after its
 * VIS still gets it from the start.
 */
export class SstvReceiver implements Detector {
  active = false;
  private disc: Discriminator;
  private n = 0;                                   // samples heard
  private hist = new Float32Array(1 << 14);        // the last 1.4 s of frequencies
  private ms: number[] = [];                       // 1 ms averages (the last second)
  private acc = 0; private accN = 0; private msCount = 0;
  private cand: { t: number; err: number; code: number; off: number; bits: number } | null = null;
  private fax = { run: 0, peak: 0, off: 0 };       // FAX480's start signal: checks in a row that heard it
  private quiet = 0;                               // ms count before which no new VIS is looked for
  pic: Picture | null = null;
  private keepUntil = 0;
  constructor(private rate = SSTV_RATE, private ev: SstvEvents = {}) { this.disc = new Discriminator(rate); }

  /** A picture is coming in. */
  get receiving() { return !!this.pic; }
  /** Lines drawn so far. */
  get lines() { return this.pic ? this.pic.rows.length : 0; }
  /** The mode of the picture coming in. */
  get modeName() { return this.pic?.mode.name; }

  /** Forgets the picture and what was heard. */
  reset() { this.pic = null; this.cand = null; this.ms = []; }

  /** start a picture now in this mode (no VIS heard) */
  startNow(id: string) {
    const m = sstvMode(id) ?? sstvMode(SSTV_DEFAULT)!;
    this.end('a new picture');
    this.pic = new Picture(m, this.n, 0, this.rate, false);
    this.ev.begin?.(m, false);
  }
  /** end the picture now (saved if it has a few lines) */
  end(why = 'ended'): SstvPicture | null {
    const p = this.pic;
    if (!p) return null;
    this.pic = null;
    // heard while the screen was on another mode and not switched to, or ended before a line: dropped
    if (!this.active || p.done === 0) return null;
    p.fit();
    let last = p.done;
    // cut short (the signal gone, or another picture's VIS): the lines after the last sync heard are noise
    if ((why === 'signal lost' || why === 'a new picture') && p.mode.syncAt >= 0) { last = 0; p.syncs.forEach((s, u) => { if (s !== null && u < p.done) last = u + 1; }); }
    const rows: Uint8Array[] = [];
    for (let u = 0; u < last; u++) rows.push(...p.drawUnit(u, p.unitStart(u)));
    if (rows.length < 16) return null;
    const out = { mode: p.mode, rows, why, vis: p.vis, offsetHz: p.offsetHz };
    this.ev.image?.(out);
    return out;
  }

  /** Takes audio; gives the VIS codes heard. */
  push(samples: Int16Array | Float32Array): Detection[] {
    const found: Detection[] = [];
    const scale = samples instanceof Int16Array ? 1 / 32768 : 1;
    const H = this.hist.length;
    for (let i = 0; i < samples.length; i++) {
      const f = this.disc.run(samples[i] * scale);
      this.hist[this.n % H] = f;
      this.n++;
      if (this.pic && !this.pic.full) this.pic.buf[this.pic.filled++] = f;
      this.acc += f; this.accN++;
      if (this.accN * 1000 >= this.rate) {
        this.ms.push(this.acc / this.accN); this.acc = 0; this.accN = 0; this.msCount++;
        if (this.ms.length > 2000) this.ms.splice(0, 1000);
        const d = this.vis();
        if (d) found.push(d);
      }
    }
    const p = this.pic;
    if (p) {
      if (this.active) this.draw(p);
      else if (this.n > this.keepUntil) this.pic = null;   // not wanted
    }
    return found;
  }

  /** Draws the lines whose audio is in, following the sync pulses. */
  private draw(p: Picture) {
    if (!p.phased && !p.phase()) { if (p.full) this.pic = null; return; }
    if (!p.checked && p.ready(0)) { p.checked = true; p.halfCheck(); }
    const sa = (p.mode.syncAt * this.rate) / 1000;
    while (p.done < p.units && p.ready(p.done)) {
      const u = p.done;
      if (p.mode.syncAt < 0) {
        // no syncs (AVT): by the clock
        p.syncs[u] = null;
        const rows = p.drawUnit(u), first = p.rows.length;
        p.rows.push(...rows); p.done++;
        this.ev.rows?.(first, rows, p.mode);
        continue;
      }
      const e = p.at(u, 0) + sa * (p.T / p.T0);
      let s = p.findSync(e, Math.min(p.T * 0.1, (15 * this.rate) / 1000));
      if (s === null) {
        // not where expected: the audio may have jumped (a dropout). Look wider (Robot 36 has a second sync half a
        // unit on); three units in a row the same amount out move the timing there
        // (Robot 36: its lines are half a unit apart, so 0.3 of a unit always reaches a sync, of one line or the other)
        s = p.findSync(e, p.T * (p.mode.id === 'R36' ? 0.3 : 0.45));
        // Robot 36: a sync half a unit from another is the other line of the same pair, so a jump of about half a line
        // can be found as either; count both as the one jump (within a quarter unit; which line is checked after)
        if (s !== null && p.mode.id === 'R36') s += s - e > p.T / 4 ? -p.T / 2 : s - e <= -p.T / 4 ? p.T / 2 : 0;
        if (s !== null) {
          p.jumps.push(s - e);
          const j = p.jumps.slice(-3);
          if (j.length === 3 && Math.max(...j) - Math.min(...j) < (2 * this.rate) / 1000) {
            p.jumpAt(u - 2, j[1]); p.jumps = [];
            // Robot 36: now on the second line of each pair: the audio lost a line more (back half a unit)
            if (p.wrongHalf(u)) p.jumpAt(u - 2, -p.T / 2);
            p.swapped = 0;
            for (let v = u - 2; v < u; v++) p.syncs[v] = p.findSync(p.at(v, 0) + sa * (p.T / p.T0), (3 * this.rate) / 1000);
            s = p.findSync(p.at(u, 0) + sa * (p.T / p.T0), (3 * this.rate) / 1000);
          }
        }
      } else p.jumps = [];
      // Robot 36: a dropout of a whole line puts the next line's sync where this unit's was expected: each unit is
      // then read from its second line. Three in a row: the timing goes back half a unit (the line that was lost), so
      // each unit's rows are still its own lines (forward would put them a pair, two lines, too far on)
      if (p.wrongHalf(u, s)) {
        if (++p.swapped >= 3) {
          p.jumpAt(u - 2, -p.T / 2); p.swapped = 0; p.jumps = [];
          for (let v = u - 2; v < u; v++) p.syncs[v] = p.findSync(p.at(v, 0) + sa * (p.T / p.T0), (3 * this.rate) / 1000);
          s = p.findSync(p.at(u, 0) + sa * (p.T / p.T0), (3 * this.rate) / 1000);
        }
      } else p.swapped = 0;
      p.syncs[u] = s;
      p.missed = s === null ? p.missed + 1 : 0;
      if (u >= 7 && u % 4 === 3) p.fit();
      const rows = p.drawUnit(u);
      const first = p.rows.length;
      p.rows.push(...rows);
      p.done++;
      this.ev.rows?.(first, rows, p.mode);
      if (p.missed >= 32 && p.done > 40) { this.end('signal lost'); return; }
    }
    if (p.done >= p.units) this.end('complete');
  }

  /** the VIS code: checked every ms, ending at the stop bit (8 bits, or MMSSTV's 16) */
  private vis(): Detection | null {
    const ms = this.ms, n = ms.length;
    if (this.cand && this.msCount - this.cand.t >= 8) {
      const c = this.cand; this.cand = null;
      this.quiet = this.msCount + 400;
      // AVT sends its VIS code three times: the picture already started by the first one goes on
      const p = this.pic, m = sstvByVis(c.code);
      if (m?.kind === 'avt' && p?.mode === m && !p.phased && p.filled < this.rate * 2.5) return null;
      return this.found(c.code, c.off, c.t, c.bits);
    }
    if (this.msCount < this.quiet) return null;
    const fax = this.faxStart();
    if (fax) return fax;
    for (const bits of [8, 16]) {
      const len = 360 + 30 * bits;                 // leader, start bit, the bits, stop bit
      if (n < len + 10) continue;
      const base = n - len;                        // where the second leader starts
      // first, cheaply: the stop bit and the leader near where they should be (most of the time they are not)
      const sb = ms[base + len - 15];
      if (sb < 900 || sb > 1500) continue;
      let near = 0;
      for (let j = 40; j < 290; j += 25) if (Math.abs(ms[base + j] - sb - 700) < 200) near++;
      if (near < 6) continue;
      const med = (a: number, b: number) => { const v = ms.slice(base + a, base + b).sort((x, y) => x - y); return v[v.length >> 1]; };
      const lead = med(30, 290);
      const off = lead - 1900;
      if (Math.abs(off) > 250) continue;
      let err = 0;
      const start = med(305, 325) - off, stop = med(len - 25, len - 5) - off;
      // tight enough that a window half a bit out (a median on an edge, 1250 or so) is not taken: 16 bits read out of
      // step gave a false 8-bit code
      if (Math.abs(start - 1200) > 45 || Math.abs(stop - 1200) > 45) continue;
      err += Math.abs(start - 1200) + Math.abs(stop - 1200);
      let code = 0, ones = 0, ok = true;
      for (let k = 0; k < bits && ok; k++) {
        const f = med(335 + 30 * k, 355 + 30 * k) - off;
        if (Math.abs(f - 1100) < 50) { code |= 1 << k; ones++; err += Math.abs(f - 1100); }
        else if (Math.abs(f - 1300) < 50) err += Math.abs(f - 1300);
        else ok = false;
      }
      if (!ok) continue;
      if (bits === 8) { if (ones % 2) continue; code &= 0x7f; }
      else { if ((code & 0xff) !== 0x23) continue; code = 0x2300 | (code >> 8); }
      if (!this.cand || err < this.cand.err) this.cand = { t: this.msCount, err, code, off, bits };
    }
    this.visNarrow();
    return null;
  }

  /** MMSSTV's narrow modes' VIS: 1900 Hz 300 ms, 2100 Hz 100 ms, a 1900 Hz start bit and 24 bits of 22 ms (1900 Hz a
   *  one, 2100 a zero, low bit first): 0x2D and 0x15, then the mode's 6 bits and those xor 0x15. The picture follows
   *  straight on. */
  private visNarrow() {
    const ms = this.ms, n = ms.length, len = 950;
    if (n < len + 10) return;
    const base = n - len;
    // first, cheaply: the 2100 Hz gap 200 Hz above the leader
    const lead0 = ms[base + 150], gap0 = ms[base + 350];
    if (Math.abs(gap0 - lead0 - 200) > 60 || Math.abs(ms[base + 50] - lead0) > 60 || Math.abs(ms[base + 250] - lead0) > 60) return;
    const med = (a: number, b: number) => { const v = ms.slice(base + a, base + b).sort((x, y) => x - y); return v[v.length >> 1]; };
    const off = med(30, 290) - 1900;
    if (Math.abs(off) > 250) return;
    const gap = med(315, 385) - off, start = med(405, 417) - off;
    if (Math.abs(gap - 2100) > 40 || Math.abs(start - 1900) > 40) return;
    let err = Math.abs(gap - 2100) + Math.abs(start - 1900), code = 0;
    for (let k = 0; k < 24; k++) {
      const f = med(427 + 22 * k, 439 + 22 * k) - off;
      if (Math.abs(f - 1900) < 50) { code |= 1 << k; err += Math.abs(f - 1900); }
      else if (Math.abs(f - 2100) < 50) err += Math.abs(f - 2100);
      else return;
    }
    if ((code & 0xfff) !== 0x56d || (((code >> 12) & 0x3f) ^ 0x15) !== ((code >> 18) & 0x3f)) return;
    if (!this.cand || err < this.cand.err) this.cand = { t: this.msCount, err, code, off, bits: 24 };
  }

  /** FAX480 has no VIS code: it starts with 1500 and 2300 Hz in turn, 2.05 ms each (a 244 Hz swing) for 5 s.
   *  Heard over the last 400 ms every 50 ms; when it has been heard for a while and stops, the picture starts. */
  private faxStart(): Detection | null {
    if (this.msCount % 50 || this.ms.length < 400 || this.pic?.mode.id === 'FAX480') return null;
    const ms = this.ms, n = ms.length;
    let mean = 0;
    for (let i = n - 400; i < n; i++) mean += ms[i];
    mean /= 400;
    let re = 0, im = 0;
    for (let i = n - 400; i < n; i++) { const d = ms[i] - mean, a = (2 * Math.PI * i) / 4.1; re += d * Math.cos(a); im += d * Math.sin(a); }
    const amp = (2 * Math.hypot(re, im)) / 400;    // about 460 Hz for the start signal (its swing, seen in 1 ms steps)
    const fx = this.fax;
    if (amp > 250 && Math.abs(mean - 1900) < 250) {
      fx.run++;
      // how far off tune: from the check where it is strongest (all 400 ms of it the start signal, none of the picture)
      if (amp > fx.peak) { fx.peak = amp; fx.off = mean - 1900; }
      return null;
    }
    if (fx.run < 10) { fx.run = 0; fx.peak = 0; return null; }   // not heard for long enough
    if (amp >= fx.peak / 2) return null;           // going: wait until half gone (it ended about 200 ms ago)
    fx.run = 0; fx.peak = 0;
    this.quiet = this.msCount + 400;
    const m = sstvMode('FAX480')!;
    // from 400 ms back: the lines' start is found from their syncs (as a picture started by hand)
    this.begin(m, this.n - Math.round(0.4 * this.rate), fx.off, false);
    return { source: 'vis', label: `SSTV ${m.name}`, hz: Math.round(1900 + fx.off), at: Date.now(), reverse: false, mode: 'SSTV', settings: { sstvMode: m.id } };
  }

  /** the 1900 → 1200 Hz step nearest `e` (within 15 ms): where the mean of 5 ms before it most exceeds 5 ms after */
  /** a picture from sample `start` (its samples since then taken from the history) */
  private begin(m: SstvMode, start: number, off: number, vis: boolean) {
    if (this.pic) this.end('a new picture');
    const p = new Picture(m, start, off, this.rate, vis);
    const H = this.hist.length;
    for (let i = Math.max(start, this.n - H + 1); i < this.n && !p.full; i++) p.buf[p.filled++] = this.hist[i % H];
    this.pic = p;
    this.keepUntil = this.n + this.rate * 20;
    this.ev.begin?.(m, vis);
  }

  /** Finds the exact sample of a step in frequency near `e` (`up`: a step upwards). */
  private edge(e: number, up = false): number {
    const H = this.hist.length, L = Math.round(0.005 * this.rate), W = Math.round(0.015 * this.rate);
    const a = Math.max(this.n - H + L + 1, e - W), b = Math.min(this.n - L - 1, e + W);
    if (b <= a) return e;
    const f = (i: number) => this.hist[i % H];
    let before = 0, after = 0;
    for (let i = a - L; i < a; i++) before += f(i);
    for (let i = a; i < a + L; i++) after += f(i);
    let best = -Infinity, at = e;
    for (let p = a; p <= b; p++) {
      const d = up ? after - before : before - after;
      if (d > best) { best = d; at = p; }
      before += f(p) - f(p - L); after += f(p + L) - f(p);
    }
    return at;
  }

  /** A VIS code was heard: starts the picture if DigiStation has the mode. */
  private found(code: number, off: number, t: number, bits: number): Detection {
    const m = sstvByVis(code);
    if (m && bits === 24) {
      // narrow: 650 ms after the leader's step up to 2100 Hz
      this.begin(m, this.edge(Math.round(((t - 650) * this.rate) / 1000), true) + Math.round((650 * this.rate) / 1000), off, true);
    } else if (m) {
      // the picture starts at the end of the stop bit, 300 ms (540 for 16 bits) after the leader's sharp step down
      // to the start bit: timed from that step (the stop bit runs on into a 1200 Hz sync, so its own end can't be seen)
      const span = 60 + 30 * bits;
      this.begin(m, this.edge(Math.round(((t - span) * this.rate) / 1000)) + Math.round((span * this.rate) / 1000), off, true);
    }
    const name = bits === 24 ? `0x${code.toString(16).toUpperCase().padStart(6, '0')}, narrow` : code > 0xff ? `0x23 0x${(code & 0xff).toString(16).padStart(2, '0')}` : String(code);
    return {
      source: 'vis', label: m ? `SSTV ${m.name}` : `SSTV (VIS code ${name}, a mode DigiStation does not have)`,
      hz: Math.round(1900 + off), at: Date.now(), reverse: false,
      ...(m ? { mode: 'SSTV' as const, settings: { sstvMode: m.id } } : {}),
    };
  }
}

// ------------------------------------------------------------------ sending

/** a picture (RGB, width × height × 3) as SSTV tones [ms, Hz] (0 Hz: nothing), with its VIS code first */
export function sstvTones(m: SstvMode, rgb: Uint8Array, vis = true): [number, number][] {
  const tones: [number, number][] = [];      // [ms, Hz]
  if (vis && m.vis < 0) for (let i = 0; i < 1220; i++) tones.push([2.05, 1500], [2.05, 2300]);   // FAX480's start
  else if (vis && m.kind === 'narrow') {
    tones.push([300, 1900], [100, 2100], [22, 1900]);
    for (let k = 0; k < 24; k++) tones.push([22, (m.vis >> k) & 1 ? 1900 : 2100]);
  } else if (vis) for (let rep = 0; rep < (m.kind === 'avt' ? 3 : 1); rep++) {
    tones.push([300, 1900], [10, 1200], [300, 1900], [30, 1200]);
    if (m.vis > 0xff) {
      // MMSSTV's 16 bits: 0x23, then the mode's byte
      const v = ((m.vis & 0xff) << 8) | 0x23;
      for (let k = 0; k < 16; k++) tones.push([30, (v >> k) & 1 ? 1100 : 1300]);
    } else {
      let ones = 0;
      for (let k = 0; k < 7; k++) { const b = (m.vis >> k) & 1; ones += b; tones.push([30, b ? 1100 : 1300]); }
      tones.push([30, ones % 2 ? 1100 : 1300]);
    }
    tones.push([30, 1200]);
  }
  if (m.kind === 'avt') {
    // the header (MMSSTV's): word n is 0x5F − n, 0xA0 + n; then 0.3 ms of nothing
    if (vis) for (let n = 0; n < 32; n++) {
      const w = ((0x5f - n) << 8) | (0xa0 + n);
      tones.push([AVT_BIT_MS, 1900]);
      for (let j = 15; j >= 0; j--) tones.push([AVT_BIT_MS, (w >> j) & 1 ? 1600 : 2200]);
    }
    if (vis) tones.push([0.30514375, 0]);
  } else if (m.lead) tones.push([m.lead, 1200]);
  const w = m.width, px = (x: number, y: number, c: number) => rgb[3 * (Math.min(m.height - 1, y) * w + x) + c];
  const Y = (x: number, y: number) => 0.299 * px(x, y, 0) + 0.587 * px(x, y, 1) + 0.114 * px(x, y, 2);
  const hz = (v: number) => m.black + (Math.max(0, Math.min(255, v)) * (2300 - m.black)) / 255;
  for (let u = 0; u < m.height / m.rows; u++) {
    const y0 = u * m.rows;
    for (const sg of m.segs) {
      if (!sg.ch) { tones.push([sg.ms, sg.hz ?? m.black]); continue; }
      for (let x = 0; x < w; x++) {
        let v: number;
        const ys = m.rows === 2 ? [y0, y0 + 1] : [y0];
        switch (sg.ch) {
          case 'R': v = px(x, y0, 0); break;
          case 'G': v = px(x, y0, 1); break;
          case 'B': v = px(x, y0, 2); break;
          case 'Y0': v = Y(x, y0); break;
          case 'Y1': v = Y(x, y0 + 1); break;
          case 'V': v = 128 + ys.reduce((s, y) => s + (px(x, y, 0) - Y(x, y)) / 1.402, 0) / ys.length; break;
          default: v = 128 + ys.reduce((s, y) => s + (px(x, y, 2) - Y(x, y)) / 1.772, 0) / ys.length; break;
        }
        tones.push([sg.ms / w, hz(v)]);
      }
    }
  }
  return tones;
}

/** SSTV audio from its tones, a piece at a time (a picture takes up to 7 minutes), the phase running on from one
 *  tone to the next */
export class SstvSender {
  readonly samples: number;
  private i = 0; private k = 0; private end: number; private ph = 0;
  /** `tones` is a list of milliseconds and Hz (sstvTones). */
  constructor(private tones: [number, number][], private rate: number, private amp = 0.3) {
    this.samples = Math.ceil((tones.reduce((s, t) => s + t[0], 0) * rate) / 1000);
    this.end = tones[0][0];
  }
  /** a new level, for what is made from now on */
  setLevel(amp: number) { this.amp = amp; }
  /** how much has been made, 0 … 1 */
  get done() { return this.samples ? this.i / this.samples : 1; }
  /** the next `ms` (the rest if less), or null when all is sent */
  next(ms: number): Float32Array | null {
    const n = Math.min(this.samples - this.i, Math.max(1, Math.round((ms * this.rate) / 1000)));
    if (n <= 0) return null;
    const out = new Float32Array(n), tones = this.tones;
    for (let j = 0; j < n; j++, this.i++) {
      const t = (this.i * 1000) / this.rate;
      while (t >= this.end && this.k < tones.length - 1) this.end += tones[++this.k][0];
      this.ph += (2 * Math.PI * tones[this.k][1]) / this.rate;
      if (this.ph > Math.PI) this.ph -= 2 * Math.PI;
      out[j] = tones[this.k][1] ? this.amp * Math.sin(this.ph) : 0;
    }
    return out;
  }
}

/** a picture (RGB, width × height × 3) as SSTV audio, with its VIS code first */
export function sstvWave(m: SstvMode, rgb: Uint8Array, rate: number, amp = 0.3, vis = true): Float32Array {
  const s = new SstvSender(sstvTones(m, rgb, vis), rate, amp);
  return s.next((s.samples * 1000) / rate) ?? new Float32Array(0);
}

/** an RGB picture as a PNG (colour type 2) */
export function sstvPng(rows: Uint8Array[], width: number, deflate: (b: Uint8Array) => Uint8Array): Uint8Array {
  const raw = new Uint8Array(rows.length * (3 * width + 1));
  rows.forEach((r, i) => { raw[i * (3 * width + 1)] = 0; raw.set(r.subarray(0, 3 * width), i * (3 * width + 1) + 1); });
  /** One PNG chunk with its length and check sum. */
  const chunk = (type: string, data: Uint8Array) => {
    const b = new Uint8Array(12 + data.length), dv = new DataView(b.buffer);
    dv.setUint32(0, data.length);
    for (let i = 0; i < 4; i++) b[4 + i] = type.charCodeAt(i);
    b.set(data, 8);
    dv.setUint32(8 + data.length, crc32(b.subarray(4, 8 + data.length)));
    return b;
  };
  const ihdr = new Uint8Array(13), dv = new DataView(ihdr.buffer);
  dv.setUint32(0, width); dv.setUint32(4, rows.length); ihdr[8] = 8; ihdr[9] = 2;
  const parts = [Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflate(raw)), chunk('IEND', new Uint8Array(0))];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0; for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}
const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function crc32(b: Uint8Array) { let c = 0xffffffff; for (const x of b) c = CRC[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
