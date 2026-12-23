/**
 * File Name wefax.ts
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
 * Purpose : Weather fax receiver.
 *
 * WEFAX (HF weather fax), receive only: written from fldigi's src/wefax/wefax.cxx (GPL) and the WMO / ITU-T T.4
 * radio fax conventions it follows.
 *
 *  - FM on an audio carrier: 1900 Hz, black 1500 Hz, white 2300 Hz (800 Hz shift, as fldigi).
 *  - IOC 576 (1809 pixels a line) or IOC 288 (904), 120 lines a minute (also 60, 90, 100, 180, 240).
 *  - A chart: APT start (black and white alternating 300 times a second for IOC 576, 675 for IOC 288, 5 s),
 *    phasing lines (black with a white bar 5 % wide where the line starts), the picture, APT stop (450 a second,
 *    5 s), then black.
 *
 * The receiver is fldigi's: the carrier mixed down and filtered, an FM discriminator to 0 … 255, APT found by
 * counting black-white transitions over half a second (two half seconds in a row near 300 / 675 start, near 450
 * stop), the phasing bar found in each line (fldigi: a 16-sample average, a line 94 % black and 4 % white; here a
 * longer average and 85 % / 3 %, for noisy signals) to line up the picture, then each pixel the average of its
 * samples. A picture ends at APT stop, at new phasing lines, or after WEFAX_MAX_ROWS lines. Not done: fldigi's
 * AFC, slant correction, colour faxes, and its manual mode (here a picture starts only after APT start).
 *
 * WefaxModulator sends a chart the same way, for the tests: DigiStation does not transmit WEFAX.
 */

export const WEFAX_MODES = ['WEFAX576', 'WEFAX288'] as const;
/** The WEFAX modes. */
export type WefaxMode = typeof WEFAX_MODES[number];
export const WEFAX_DEFAULT: WefaxMode = 'WEFAX576';
export function isWefaxMode(s: unknown): s is WefaxMode { return WEFAX_MODES.includes(s as WefaxMode); }
export const WEFAX_LPMS = [60, 90, 100, 120, 180, 240] as const;
export const WEFAX_DEFAULT_LPM = 120;
export function isWefaxLpm(n: unknown): n is number { return WEFAX_LPMS.includes(n as typeof WEFAX_LPMS[number]); }
export function wefaxName(m: string) { return m === 'WEFAX288' ? 'WEFAX IOC 288' : 'WEFAX IOC 576'; }

/** fldigi's ioc_to_width: IOC · π, as an int */
export function wefaxWidth(mode: string) { return Math.trunc((mode === 'WEFAX288' ? 288 : 576) * Math.PI); }
export const WEFAX_CARRIER = 1900;
const DEVIATION = 400;
/** the whole signal, Hz */
export const WEFAX_BW = 2 * DEVIATION;
export const WEFAX_MAX_ROWS = 3000;
/** phasing: samples averaged (fldigi: 16 at 11025 Hz; more here, so that a noisy line still reads as black) */
const PH_AVG = 48;
function aptStartHz(mode: string) { return mode === 'WEFAX288' ? 675 : 300; }
const APT_STOP_HZ = 450;

// ---------------------------------------------------------------- transmit (for the tests)

/** A received chart. */
export interface WefaxChart {
  /** grey levels 0 (black) … 255 (white), rows of `width` */
  pixels: Uint8Array; width: number; height: number;
}

/** Chart to audio, for tests: DigiStation only receives WEFAX. */
export class WefaxModulator {
  private phase = 0;
  private out: number[] = [];
  constructor(private mode: string, private lpm: number, readonly rate: number, private level = 0.5, private centerHz = WEFAX_CARRIER) {}
  /** fldigi's modulate(): frequency = carrier + 2 (v - 0.5) · deviation, v 0 … 1 */
  private sample(v: number) {
    const f = this.centerHz + 2 * (v - 0.5) * DEVIATION;
    this.phase += (2 * Math.PI * f) / this.rate;
    if (this.phase > 2 * Math.PI) this.phase -= 2 * Math.PI;
    this.out.push(this.level * Math.sin(this.phase));
  }
  /** black and white alternating `hz` times a second (the standard APT) */
  private apt(hz: number, seconds: number) {
    const n = Math.round(seconds * this.rate);
    for (let i = 0; i < n; i++) this.sample(Math.floor((2 * hz * i) / this.rate) % 2 ? 0 : 1);
  }
  /** a chart: APT start 5 s, phasing lines (fldigi: a white bar 5 % wide around the line start, then one white
   *  line), the picture stretched to the line, APT stop 5 s, black */
  chart(c: WefaxChart, o: { phasingLines?: number; aptSeconds?: number; blackSeconds?: number } = {}): Float32Array {
    const spl = Math.trunc((this.rate * 60) / this.lpm);
    this.apt(aptStartHz(this.mode), o.aptSeconds ?? 5);
    for (let i = 0; i < spl * (o.phasingLines ?? 20); i++) {
      const pos = (i % spl) / spl;
      this.sample(pos < 0.025 || pos >= 0.975 ? 1 : 0);
    }
    for (let i = 0; i < spl; i++) this.sample(1);
    for (let i = 0; i < spl * c.height; i++) {
      const col = Math.trunc(((i % spl) * c.width) / spl), row = Math.trunc(i / spl);
      this.sample(c.pixels[row * c.width + col] / 256);
    }
    this.apt(APT_STOP_HZ, o.aptSeconds ?? 5);
    for (let i = 0; i < Math.round((o.blackSeconds ?? 10) * this.rate); i++) this.sample(0);
    const w = Float32Array.from(this.out); this.out = [];
    return w;
  }
}

// ---------------------------------------------------------------- receive

/** a windowed-sinc low pass, cut at `fc` (a fraction of the sample rate) */
function lowpass(taps: number, fc: number) {
  const h = new Float64Array(taps), m = (taps - 1) / 2;
  let sum = 0;
  for (let i = 0; i < taps; i++) {
    const t = i - m, x = t === 0 ? 2 * fc : Math.sin(2 * Math.PI * fc * t) / (Math.PI * t);
    h[i] = x * (0.42 - 0.5 * Math.cos((2 * Math.PI * i) / (taps - 1)) + 0.08 * Math.cos((4 * Math.PI * i) / (taps - 1)));
    sum += h[i];
  }
  for (let i = 0; i < taps; i++) h[i] /= sum;
  return h;
}

/** Waiting for a start tone, finding the line start, or drawing. */
export type WefaxState = 'APT' | 'PHASING' | 'IMAGE';
/** Receiver settings. */
export interface WefaxDemodOptions { mode: string; lpm: number; centerHz?: number }

/** Audio to charts; see the top of this file. */
export class WefaxDemodulator {
  private mode: string = WEFAX_DEFAULT;
  private lpm = WEFAX_DEFAULT_LPM;
  private center = WEFAX_CARRIER;
  private rate: number;
  // mixer, filter, discriminator
  private phase = 0;
  private fir: Float64Array;
  private bufRe: Float64Array; private bufIm: Float64Array; private bi = 0;
  private prevRe = 0; private prevIm = 0;
  private inPow = 0; private bandPow = 0;
  // APT
  private aptHigh = false; private aptTrans = 0; private aptCount = 0;
  private f1 = 0;
  // phasing
  private hist = new Int32Array(PH_AVG); private histN = 0; private histSum = 0;
  private phaseHigh = false; private phLen = 0; private phHi = 0; private phLo = 0;
  private phaseLines = 0;
  private lastEdge = -1;
  // the picture
  private sampleNo = 0;
  private origin = 0;
  /** the last two seconds of the discriminator, so that a picture found late still starts at its first line */
  private recent: Uint8Array;
  private lastCol = -1; private pixSum = 0; private pixN = 0;
  private row: Uint8Array;
  private rowNo = 0;
  private rows: Uint8Array[] = [];
  state: WefaxState = 'APT';
  /** the transition rate APT last measured, a second */
  aptHz = 0;
  quality = 0;

  /**
   * onRow: each line of the picture as it is complete (grey 0 … 255, `width` pixels);
   * onImage: the picture, when it ends (APT stop, new phasing, or the most lines), with why.
   */
  constructor(o: WefaxDemodOptions,
    private onRow: (row: Uint8Array, index: number) => void,
    private onImage: (rows: Uint8Array[], width: number, why: string) => void, rate = 12000) {
    this.rate = rate;
    this.fir = lowpass(65, 1100 / rate);
    this.bufRe = new Float64Array(this.fir.length); this.bufIm = new Float64Array(this.fir.length);
    this.recent = new Uint8Array(2 * rate);
    this.set(o);
    this.row = new Uint8Array(this.width);
  }
  /** Pixels in a line. */
  get width() { return wefaxWidth(this.mode); }
  /** lines received of the picture now being received */
  get lines() { return this.state === 'IMAGE' ? this.rowNo : 0; }
  /** Changes settings; a new mode or speed ends the chart. */
  set(o: Partial<WefaxDemodOptions>) {
    let changed = false;
    if (o.mode !== undefined && isWefaxMode(o.mode) && o.mode !== this.mode) { this.mode = o.mode; changed = true; }
    if (o.lpm !== undefined && isWefaxLpm(o.lpm) && o.lpm !== this.lpm) { this.lpm = o.lpm; changed = true; }
    if (o.centerHz !== undefined) this.center = o.centerHz;
    if (changed) { this.end('changed'); this.row = new Uint8Array(this.width); }
  }
  /** Ends the chart and starts over. */
  reset() { this.end('reset'); }
  /** Samples in a line. */
  private get spl() { return (this.rate * 60) / this.lpm; }

  /** Takes audio and turns it into brightness. */
  push(samples: Int16Array | Float32Array) {
    const scale = samples instanceof Int16Array ? 1 / 32768 : 1;
    const step = (2 * Math.PI * this.center) / this.rate, n = this.fir.length;
    for (let k = 0; k < samples.length; k++) {
      const v = samples[k] * scale;
      this.bufRe[this.bi] = v * Math.cos(this.phase);
      this.bufIm[this.bi] = -v * Math.sin(this.phase);
      this.bi = (this.bi + 1) % n;
      this.phase += step; if (this.phase > 2 * Math.PI) this.phase -= 2 * Math.PI;
      let re = 0, im = 0;
      for (let j = 0, p = this.bi; j < n; j++, p = p + 1 === n ? 0 : p + 1) { re += this.fir[j] * this.bufRe[p]; im += this.fir[j] * this.bufIm[p]; }
      // the discriminator: the phase step, as a part of the shift; white is the upper frequency
      const dRe = this.prevRe * re + this.prevIm * im, dIm = this.prevRe * im - this.prevIm * re;
      this.prevRe = re; this.prevIm = im;
      const df = (Math.atan2(dIm, dRe) * this.rate) / (2 * Math.PI);
      const x = Math.max(0, Math.min(255, Math.round(255 * (0.5 + df / (2 * DEVIATION)))));
      // the meter: how much of the power is in the fax band (noise: about a third)
      this.inPow += v * v; this.bandPow += 2 * (re * re + im * im);
      this.decode(x);
    }
  }

  /** One sample of brightness, for the step it is at. */
  private decode(x: number) {
    this.recent[this.sampleNo % this.recent.length] = x;
    this.apt(x);
    if (this.state === 'PHASING' || this.state === 'IMAGE') this.phasing(x);
    if (this.state === 'IMAGE') this.image(x);
    this.sampleNo++;
  }

  /** Whether two values are within the margin. */
  private near(f: number, g: number, margin: number) { return Math.abs(f - g) <= margin; }

  // fldigi's decode_apt(): black-white transitions over half a second
  private apt(x: number) {
    if (x > 215 && !this.aptHigh) { this.aptHigh = true; this.aptTrans++; } else if (x < 40 && this.aptHigh) this.aptHigh = false;
    if (++this.aptCount < this.rate / 2) return;
    const f = Math.round((this.rate * this.aptTrans) / this.aptCount);
    this.f1 = this.aptHz; this.aptHz = f;
    this.aptCount = this.aptTrans = 0;
    const frac = this.inPow > 0 ? this.bandPow / this.inPow : 0;
    this.inPow = this.bandPow = 0;
    this.quality = Math.max(0, Math.min(1, (frac - 0.45) / 0.45));
    const start = aptStartHz(this.mode);
    if (this.near(f, start, 8) && this.near(this.f1, start, 8)) {
      if (this.state === 'IMAGE') this.end('apt start');
      if (this.state === 'APT') this.toPhasing();
      return;
    }
    if (this.near(f, APT_STOP_HZ, 6) && this.near(this.f1, APT_STOP_HZ, 6)) {
      if (this.state !== 'APT') this.end('apt stop');
    }
  }

  /** Starts looking for the line start. */
  private toPhasing() {
    this.state = 'PHASING';
    this.phaseLines = 0; this.phLen = this.phHi = this.phLo = 0; this.lastEdge = -1; this.histN = 0; this.histSum = 0; this.hist.fill(0);
  }

  // fldigi's decode_phasing(): a line from one fall of the white bar to the next, mostly black with some white
  // (fldigi: 94 % and 4 %; here 85 % and 3 %, with a longer average, so that noisy lines still count)
  private phasing(x0: number) {
    const i = this.histN % PH_AVG;
    this.histSum += x0 - this.hist[i];
    this.hist[i] = x0;
    this.histN++;
    const x = this.histN >= PH_AVG ? this.histSum / PH_AVG : x0;
    this.phLen++;
    if (x > 160) this.phHi++; else if (x < 96) this.phLo++;
    if (x > 180 && !this.phaseHigh) { this.phaseHigh = true; return; }
    if (!(x < 70 && this.phaseHigh)) {
      // phasing over: the picture starts at the last bar
      if (this.state === 'PHASING' && this.phaseLines >= 3 && this.sampleNo - this.lastEdge > 1.1 * this.spl) this.toImage();
      else if (this.phLen > 5 * this.rate) this.phLen = this.phHi = this.phLo = 0;
      return;
    }
    this.phaseHigh = false;
    const line = this.phHi >= 0.03 * this.phLen && this.phLo >= 0.85 * this.phLen && this.phLen >= 0.2 * this.rate
      && Math.abs(this.phLen - this.spl) < 0.02 * this.spl;
    if (line) {
      if (this.state === 'IMAGE') {
        // phasing again in a picture: a new chart
        if (++this.phaseLines >= 4) { this.end('phasing'); this.state = 'PHASING'; this.phaseLines = 4; }
      } else this.phaseLines++;
      // the fall of the bar is 2.5 % into the line; the average above crosses 70 about 0.73 of its length late
      this.lastEdge = this.sampleNo - Math.round(0.73 * PH_AVG);
    } else if (this.state === 'IMAGE') this.phaseLines = 0;
    this.phLen = this.phHi = this.phLo = 0;
  }

  // the picture starts at the line after the last phasing line (the bar falls 2.5 % into a line); that was
  // a little over a line ago, so its samples so far are taken again from what was kept
  private toImage() {
    this.state = 'IMAGE';
    this.origin = this.lastEdge - 0.025 * this.spl + this.spl;
    this.rowNo = 0; this.rows = []; this.lastCol = -1; this.pixSum = this.pixN = 0;
    this.row = new Uint8Array(this.width);
    const now = this.sampleNo;
    for (let t = Math.max(Math.ceil(this.origin), now - this.recent.length + 1); t < now; t++) {
      this.sampleNo = t;
      this.image(this.recent[t % this.recent.length]);
    }
    this.sampleNo = now;
  }

  // fldigi's decode_image(): each pixel the average of its samples
  private image(x: number) {
    const pos = (this.sampleNo - this.origin) / this.spl;
    if (pos < 0) return;
    const r = Math.trunc(pos), col = Math.trunc(this.width * (pos - r));
    if (r !== this.rowNo) {
      this.flushPixel();
      this.rows.push(this.row);
      this.onRow(this.row, this.rowNo);
      this.row = new Uint8Array(this.width);
      this.rowNo = r;
      if (this.rowNo >= WEFAX_MAX_ROWS) { this.end('max'); return; }
    }
    if (col !== this.lastCol) { this.flushPixel(); this.lastCol = col; }
    this.pixSum += x; this.pixN++;
  }
  /** Puts the pixel's average in the line. */
  private flushPixel() {
    if (this.pixN && this.lastCol >= 0 && this.lastCol < this.width) this.row[this.lastCol] = Math.round(this.pixSum / this.pixN);
    this.pixSum = this.pixN = 0;
  }

  /** the picture ends: hand it over if it has lines, and wait for the next APT start or phasing */
  private end(why: string) {
    if (this.state === 'IMAGE' && this.rows.length) this.onImage(this.rows, this.width, why);
    this.rows = []; this.rowNo = 0;
    this.state = why === 'phasing' ? 'PHASING' : 'APT';
    if (this.state === 'APT') { this.phaseLines = 0; this.lastEdge = -1; }
  }
}

// ---------------------------------------------------------------- PNG (grey, 8 bits), for saving a picture

const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function crc32(b: Uint8Array) { let c = 0xffffffff; for (const x of b) c = CRC[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }

/** a greyscale PNG of the rows */
export function wefaxPng(rows: Uint8Array[], width: number, deflate: (b: Uint8Array) => Uint8Array): Uint8Array {
  const raw = new Uint8Array(rows.length * (width + 1));
  rows.forEach((r, i) => { raw[i * (width + 1)] = 0; raw.set(r.subarray(0, width), i * (width + 1) + 1); });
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
  dv.setUint32(0, width); dv.setUint32(4, rows.length); ihdr[8] = 8; ihdr[9] = 0; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const parts = [Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflate(raw)), chunk('IEND', new Uint8Array(0))];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0; for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}
