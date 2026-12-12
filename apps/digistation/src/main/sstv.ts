/*
 * File Name sstv.ts
 *
 * DigiStation is free software: you can redistribute it and/or modify it under the terms of the GNU General
 * Public License as published by the Free Software Foundation, either version 3 of the License, or (at your
 * option) any later version.
 */
/*
/*
 * SSTV (slow-scan television), receive: the picture modes most used on the air, started by their VIS code or by
 * hand. Timings are the published ones (the same as MMSSTV and QSSTV's table); the receiver is written here.
 *
 *  - FM on audio: sync 1200 Hz, black 1500 Hz, white 2300 Hz.
 *  - VIS code before each picture: 1900 Hz for 300 ms, 1200 Hz 10 ms, 1900 Hz 300 ms, a 1200 Hz start bit,
 *    seven data bits and an even parity bit (1100 Hz a one, 1300 Hz a zero, low bit first), a 1200 Hz stop bit,
 *    30 ms each. The picture starts straight after it.
 *  - Martin 1 and 2, Scottie 1, 2 and DX, Robot 36 and 72, PD 50, 90, 120, 160, 180, 240 and 290, Wraase SC2-180,
 *    Pasokon P3, P5 and P7. Martin, Scottie, Wraase and Pasokon send green, blue and red; Robot and PD send
 *    brightness and colour difference (Y, R-Y, B-Y), Robot 36 and PD sharing the colour between two lines.
 *
 * The receiver: the audio mixed down and filtered, an FM discriminator (the frequency every sample), the VIS
 * code read from 1 ms averages (each part's median, with the 1900 Hz leader giving how far off tune the signal
 * is), then each picture line read from the samples where it should be. The sync pulses are found in every
 * line and a straight line fitted through them, so a sound card running a little fast or slow (slant) and a
 * start a few ms out are corrected as the picture comes in; when it ends, the whole picture is drawn again with
 * the final fit. A picture can also be started by hand (no VIS heard): the line start is found from the syncs.
 *
 * sstvWave sends a picture the same way, for the tests (and for sending SSTV later).
 */

import type { Detection } from '../shared/types';
import type { Detector } from './rsid';

export const SSTV_RATE = 12000;
type Ch = 'R' | 'G' | 'B' | 'Y0' | 'Y1' | 'U' | 'V';
interface Seg { ms: number; hz?: number; ch?: Ch; sync?: boolean }
export interface SstvMode {
  id: string; name: string; vis: number; width: number; height: number;
  /** picture lines in one unit (the part that repeats: one line, or two for Robot 36 and PD) */
  rows: number; color: 'RGB' | 'YUV';
  /** ms before the first unit (Scottie: one extra sync) */
  lead: number;
  segs: Seg[]; unitMs: number; syncMs: number; syncAt: number;
}

function mode(id: string, name: string, vis: number, width: number, height: number, rows: number, color: 'RGB' | 'YUV', segs: Seg[], lead = 0): SstvMode {
  let t = 0, syncAt = -1, syncMs = 0;
  for (const s of segs) { if (s.sync && syncAt < 0) { syncAt = t; syncMs = s.ms; } t += s.ms; }
  return { id, name, vis, width, height, rows, color, lead, segs, unitMs: t, syncMs, syncAt };
}
const S = (ms: number): Seg => ({ ms, hz: 1200, sync: true });
const P = (ms: number, hz = 1500): Seg => ({ ms, hz });
const C = (ch: Ch, ms: number): Seg => ({ ms, ch });
const martin = (scan: number) => [S(4.862), P(0.572), C('G', scan), P(0.572), C('B', scan), P(0.572), C('R', scan), P(0.572)];
const scottie = (scan: number) => [P(1.5), C('G', scan), P(1.5), C('B', scan), S(9), P(1.5), C('R', scan)];
const pd = (px: number, w: number) => [S(20), P(2.08), C('Y0', px * w), C('V', px * w), C('U', px * w), C('Y1', px * w)];
const pasokon = (sync: number, porch: number, scan: number) => [S(sync), P(porch), C('R', scan), P(porch), C('G', scan), P(porch), C('B', scan), P(porch)];

export const SSTV_MODES: SstvMode[] = [
  mode('M1', 'Martin 1', 44, 320, 256, 1, 'RGB', martin(146.432)),
  mode('M2', 'Martin 2', 40, 320, 256, 1, 'RGB', martin(73.216)),
  mode('S1', 'Scottie 1', 60, 320, 256, 1, 'RGB', scottie(138.24), 9),
  mode('S2', 'Scottie 2', 56, 320, 256, 1, 'RGB', scottie(88.064), 9),
  mode('SDX', 'Scottie DX', 76, 320, 256, 1, 'RGB', scottie(345.6), 9),
  mode('R36', 'Robot 36', 8, 320, 240, 2, 'YUV', [S(9), P(3), C('Y0', 88), P(4.5), P(1.5, 1900), C('V', 44), S(9), P(3), C('Y1', 88), P(4.5, 2300), P(1.5, 1900), C('U', 44)]),
  mode('R72', 'Robot 72', 12, 320, 240, 1, 'YUV', [S(9), P(3), C('Y0', 138), P(4.5), P(1.5, 1900), C('V', 69), P(4.5, 2300), P(1.5, 1900), C('U', 69)]),
  mode('PD50', 'PD 50', 93, 320, 256, 2, 'YUV', pd(0.286, 320)),
  mode('PD90', 'PD 90', 99, 320, 256, 2, 'YUV', pd(0.532, 320)),
  mode('PD120', 'PD 120', 95, 640, 496, 2, 'YUV', pd(0.19, 640)),
  mode('PD160', 'PD 160', 98, 512, 400, 2, 'YUV', pd(0.382, 512)),
  mode('PD180', 'PD 180', 96, 640, 496, 2, 'YUV', pd(0.286, 640)),
  mode('PD240', 'PD 240', 97, 640, 496, 2, 'YUV', pd(0.382, 640)),
  mode('PD290', 'PD 290', 94, 800, 616, 2, 'YUV', pd(0.286, 800)),
  mode('SC2180', 'Wraase SC2-180', 55, 320, 256, 1, 'RGB', [S(5.5225), P(0.5), C('R', 235), C('G', 235), C('B', 235)]),
  mode('P3', 'Pasokon P3', 113, 640, 496, 1, 'RGB', pasokon(5.208, 1.042, 133.333)),
  mode('P5', 'Pasokon P5', 114, 640, 496, 1, 'RGB', pasokon(7.813, 1.563, 200)),
  mode('P7', 'Pasokon P7', 115, 640, 496, 1, 'RGB', pasokon(10.417, 2.083, 266.667)),
];
export const SSTV_DEFAULT = 'M1';
export const sstvMode = (id: string | undefined) => SSTV_MODES.find(m => m.id === id);
export const sstvByVis = (vis: number) => SSTV_MODES.find(m => m.vis === vis);
/** seconds a picture takes */
export const sstvSeconds = (m: SstvMode) => (m.lead + (m.height / m.rows) * m.unitMs) / 1000;

const level = (f: number) => Math.max(0, Math.min(255, Math.round(((f - 1500) * 255) / 800)));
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

export interface SstvPicture { mode: SstvMode; rows: Uint8Array[]; why: string; vis: boolean; offsetHz: number }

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
  readonly units: number;
  constructor(readonly mode: SstvMode, readonly start: number, readonly offsetHz: number, readonly rate: number, readonly vis: boolean) {
    this.T0 = this.T = (mode.unitMs * rate) / 1000;
    this.s0 = (mode.lead * rate) / 1000;
    this.units = mode.height / mode.rows;
    this.buf = new Float32Array(Math.ceil(this.s0 + this.units * this.T0 * 1.01 + rate * 0.5));
    this.phased = vis;
  }
  get full() { return this.filled >= this.buf.length; }
  /** samples from the start of a unit to a time in it */
  at(u: number, ms: number) { return this.s0 + u * this.T + ((ms * this.rate) / 1000) * (this.T / this.T0); }

  /** how sync-like a stretch is: the sum of +1 (1200 Hz) … −1 (1500 Hz and up) */
  private g(i: number) { const f = this.buf[i] - this.offsetHz; return Math.max(-1, Math.min(1, (1400 - f) / 150)); }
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
  /** Robot 36: a unit is two lines with a sync each; the separator says which line carries R-Y */
  halfCheck(u = 0) { if (this.wrongHalf(u)) this.s0 += this.T / 2; }
  /** Robot 36: unit u's first separator is 2300 Hz (B-Y's), so the unit is being read from its second line */
  wrongHalf(u: number): boolean {
    if (this.mode.id !== 'R36') return false;
    const a = Math.round(this.at(u, 9 + 3 + 88)), b = Math.round(this.at(u, 9 + 3 + 88 + 4.5));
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
    // the line through the syncs before it or the one through those after it, whichever its own sync is nearer
    // (next to a jump, one of them is on the other side); with no sync of its own, the one through more
    const sa = (this.mode.syncAt * this.rate) / 1000, own = this.syncs[u];
    const fits = [this.lineFit(Math.max(0, u - 12), u + 1), this.lineFit(u, u + 13), this.lineFit(Math.max(0, u - 12), u + 13)]
      .filter((f): f is { a: number; b: number; n: number } => !!f);
    if (!fits.length) return this.at(u, 0);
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
          out[x] = level(s / (i1 - i0) - this.offsetHz);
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
  private cand: { t: number; err: number; code: number; off: number } | null = null;
  private quiet = 0;                               // ms count before which no new VIS is looked for
  pic: Picture | null = null;
  private keepUntil = 0;
  constructor(private rate = SSTV_RATE, private ev: SstvEvents = {}) { this.disc = new Discriminator(rate); }

  get receiving() { return !!this.pic; }
  get lines() { return this.pic ? this.pic.rows.length : 0; }
  get modeName() { return this.pic?.mode.name; }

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
    if (why === 'signal lost') { last = 0; p.syncs.forEach((s, u) => { if (s !== null && u < p.done) last = u + 1; }); }
    const rows: Uint8Array[] = [];
    for (let u = 0; u < last; u++) rows.push(...p.drawUnit(u, p.unitStart(u)));
    if (rows.length < 16) return null;
    const out = { mode: p.mode, rows, why, vis: p.vis, offsetHz: p.offsetHz };
    this.ev.image?.(out);
    return out;
  }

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

  private draw(p: Picture) {
    if (!p.phased && !p.phase()) { if (p.full) this.pic = null; return; }
    if (!p.checked && p.ready(0)) { p.checked = true; p.halfCheck(); }
    const sa = (p.mode.syncAt * this.rate) / 1000;
    while (p.done < p.units && p.ready(p.done)) {
      const u = p.done;
      const e = p.at(u, 0) + sa * (p.T / p.T0);
      let s = p.findSync(e, Math.min(p.T * 0.1, (15 * this.rate) / 1000));
      if (s === null) {
        // not where expected: the audio may have jumped (a dropout). Look wider (Robot 36 has a second sync half a
        // unit on); three units in a row the same amount out move the timing there
        s = p.findSync(e, p.T * (p.mode.id === 'R36' ? 0.2 : 0.45));
        if (s !== null) {
          p.jumps.push(s - e);
          const j = p.jumps.slice(-3);
          if (j.length === 3 && Math.max(...j) - Math.min(...j) < (2 * this.rate) / 1000) {
            p.s0 += j[1]; p.fitFrom = u - 2; p.jumps = [];
            p.halfCheck(u);
            for (let v = u - 2; v < u; v++) p.syncs[v] = p.findSync(p.at(v, 0) + sa * (p.T / p.T0), (3 * this.rate) / 1000);
          }
        }
      } else p.jumps = [];
      // Robot 36: a dropout of a whole line puts the next line's sync where this unit's was expected
      if (p.wrongHalf(u)) { if (++p.swapped >= 3) { p.s0 += p.T / 2; p.fitFrom = u; p.swapped = 0; s = p.findSync(p.at(u, 0), (3 * this.rate) / 1000); } }
      else p.swapped = 0;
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

  /** the VIS code: checked every ms, ending at the stop bit */
  private vis(): Detection | null {
    const ms = this.ms, n = ms.length;
    if (this.cand && this.msCount - this.cand.t >= 8) {
      const c = this.cand; this.cand = null;
      this.quiet = this.msCount + 400;
      return this.found(c.code, c.off, c.t);
    }
    if (n < 610 || this.msCount < this.quiet) return null;
    const base = n - 600;                          // where the second leader starts
    // first, cheaply: the stop bit and the leader near where they should be (most of the time they are not)
    const sb = ms[base + 585];
    if (sb < 900 || sb > 1500) return null;
    let near = 0;
    for (let j = 40; j < 290; j += 25) if (Math.abs(ms[base + j] - sb - 700) < 200) near++;
    if (near < 6) return null;
    const med = (a: number, b: number) => { const v = ms.slice(base + a, base + b).sort((x, y) => x - y); return v[v.length >> 1]; };
    const lead = med(30, 290);
    const off = lead - 1900;
    if (Math.abs(off) > 250) return null;
    let err = 0;
    const start = med(305, 325) - off, stop = med(575, 595) - off;
    if (Math.abs(start - 1200) > 60 || Math.abs(stop - 1200) > 60) return null;
    err += Math.abs(start - 1200) + Math.abs(stop - 1200);
    let code = 0, ones = 0;
    for (let k = 0; k < 8; k++) {
      const f = med(335 + 30 * k, 355 + 30 * k) - off;
      if (Math.abs(f - 1100) < 70) { code |= 1 << k; ones++; err += Math.abs(f - 1100); }
      else if (Math.abs(f - 1300) < 70) err += Math.abs(f - 1300);
      else return null;
    }
    if (ones % 2) return null;
    if (!this.cand || err < this.cand.err) this.cand = { t: this.msCount, err, code: code & 0x7f, off };
    return null;
  }

  /** the 1900 → 1200 Hz step nearest `e` (within 15 ms): where the mean of 5 ms before it most exceeds 5 ms after */
  private edge(e: number): number {
    const H = this.hist.length, L = Math.round(0.005 * this.rate), W = Math.round(0.015 * this.rate);
    const a = Math.max(this.n - H + L + 1, e - W), b = Math.min(this.n - L - 1, e + W);
    if (b <= a) return e;
    const f = (i: number) => this.hist[i % H];
    let before = 0, after = 0;
    for (let i = a - L; i < a; i++) before += f(i);
    for (let i = a; i < a + L; i++) after += f(i);
    let best = -Infinity, at = e;
    for (let p = a; p <= b; p++) {
      if (before - after > best) { best = before - after; at = p; }
      before += f(p) - f(p - L); after += f(p + L) - f(p);
    }
    return at;
  }

  private found(code: number, off: number, t: number): Detection {
    const m = sstvByVis(code);
    if (m) {
      // the picture starts at the end of the stop bit, 300 ms after the leader's sharp step down to the start
      // bit: timed from that step (the stop bit runs on into a 1200 Hz sync, so its own end can't be seen)
      const start = this.edge(Math.round(((t - 300) * this.rate) / 1000)) + Math.round(0.3 * this.rate);
      if (this.pic) this.end('a new picture');
      const p = new Picture(m, start, off, this.rate, true);
      const H = this.hist.length;
      for (let i = Math.max(start, this.n - H + 1); i < this.n && !p.full; i++) p.buf[p.filled++] = this.hist[i % H];
      this.pic = p;
      this.keepUntil = this.n + this.rate * 20;
      this.ev.begin?.(m, true);
    }
    return {
      source: 'vis', label: m ? `SSTV ${m.name}` : `SSTV (VIS code ${code}, a mode DigiStation does not have)`,
      hz: Math.round(1900 + off), at: Date.now(), reverse: false,
      ...(m ? { mode: 'SSTV' as const, settings: { sstvMode: m.id } } : {}),
    };
  }
}

// ------------------------------------------------------------------ sending (the tests)

/** a picture (RGB, width × height × 3) as SSTV audio, with its VIS code first */
export function sstvWave(m: SstvMode, rgb: Uint8Array, rate: number, amp = 0.3, vis = true): Float32Array {
  const tones: [number, number][] = [];      // [ms, Hz]
  if (vis) {
    tones.push([300, 1900], [10, 1200], [300, 1900], [30, 1200]);
    let ones = 0;
    for (let k = 0; k < 7; k++) { const b = (m.vis >> k) & 1; ones += b; tones.push([30, b ? 1100 : 1300]); }
    tones.push([30, ones % 2 ? 1100 : 1300], [30, 1200]);
  }
  if (m.lead) tones.push([m.lead, 1200]);
  const w = m.width, px = (x: number, y: number, c: number) => rgb[3 * (Math.min(m.height - 1, y) * w + x) + c];
  const Y = (x: number, y: number) => 0.299 * px(x, y, 0) + 0.587 * px(x, y, 1) + 0.114 * px(x, y, 2);
  const hz = (v: number) => 1500 + (Math.max(0, Math.min(255, v)) * 800) / 255;
  for (let u = 0; u < m.height / m.rows; u++) {
    const y0 = u * m.rows;
    for (const sg of m.segs) {
      if (!sg.ch) { tones.push([sg.ms, sg.hz ?? 1500]); continue; }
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
  const total = tones.reduce((s, t) => s + t[0], 0);
  const out = new Float32Array(Math.ceil((total * rate) / 1000));
  let k = 0, end = tones[0][0], ph = 0;
  for (let i = 0; i < out.length; i++) {
    const t = (i * 1000) / rate;
    while (t >= end && k < tones.length - 1) end += tones[++k][0];
    ph += (2 * Math.PI * tones[k][1]) / rate;
    if (ph > Math.PI) ph -= 2 * Math.PI;
    out[i] = amp * Math.sin(ph);
  }
  return out;
}

/** an RGB picture as a PNG (colour type 2) */
export function sstvPng(rows: Uint8Array[], width: number, deflate: (b: Uint8Array) => Uint8Array): Uint8Array {
  const raw = new Uint8Array(rows.length * (3 * width + 1));
  rows.forEach((r, i) => { raw[i * (3 * width + 1)] = 0; raw.set(r.subarray(0, 3 * width), i * (3 * width + 1) + 1); });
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
