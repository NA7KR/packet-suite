/**
 * File Name navtex.ts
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
 * Purpose : NAVTEX and SITOR-B receiver.
 *
 * NAVTEX and SITOR-B (SITOR collective B mode, CCIR 476 / ITU-R M.476 and M.540), receive only: written out from
 * fldigi's src/navtex/navtex.cxx (GPL).
 *
 *  - 100 baud FSK, 170 Hz shift (the centre ± 85 Hz); the upper tone is 1 (as fldigi, receiving on USB).
 *  - Each character is a 7-bit code with exactly four 1 bits (CCIR 476), sent least significant bit first.
 *  - Forward error correction by time diversity: every character is sent twice, the second copy 5 characters
 *    (35 bits) after the first, the two streams interleaved ("rep" and "alpha" positions).
 *  - NAVTEX messages: "ZCZC B1B2B3B4" (station, subject, number), the text, "NNNN". SITOR-B is the same signal
 *    without the message framing.
 *
 * The receiver is fldigi's: mark and space mixed down and filtered (here: averaged over one bit), W7AY's automatic
 * threshold correction between them, early / prompt / late bit timing, a second of bits searched for the place
 * with the most valid characters and the rep copies where they should be, then each character taken from its
 * alpha copy, its rep copy, their sum, or with the least certain bit flipped, as fldigi does. Not done: fldigi's
 * AFC, its station list and its message log (ADIF / KML of stations).
 *
 * NavtexModulator is fldigi's transmitter, for the tests: DigiStation does not transmit NAVTEX.
 */

export const NAVTEX_MODES = ['NAVTEX', 'SITORB'] as const;
/** NAVTEX or SITOR-B. */
export type NavtexMode = typeof NAVTEX_MODES[number];
export const NAVTEX_DEFAULT: NavtexMode = 'NAVTEX';
export function isNavtexMode(s: unknown): s is NavtexMode { return NAVTEX_MODES.includes(s as NavtexMode); }
export function navtexName(m: string) { return m === 'SITORB' ? 'SITOR-B' : 'NAVTEX'; }

const BAUD = 100;
const DEVIATION = 85;
/** the meter's noise references, this far either side of the centre */
const REF_HZ = 400;
/** the whole signal, Hz */
export const NAVTEX_BW = 2 * DEVIATION + BAUD;

// ---------------------------------------------------------------- CCIR 476 (fldigi's tables)

const LTRS = [
  '_', '_', '_', '_', '_', '_', '_', '_', '_', '_', '_', '_', '_', '_', '_', '_',
  '_', '_', '_', '_', '_', '_', '_', 'J', '_', '_', '_', 'F', '_', 'C', 'K', '_',
  '_', '_', '_', '_', '_', '_', '_', 'W', '_', '_', '_', 'Y', '_', 'P', 'Q', '_',
  '_', '_', '_', '_', '_', 'G', '_', '_', '_', 'M', 'X', '_', 'V', '_', '_', '_',
  '_', '_', '_', '_', '_', '_', '_', 'A', '_', '_', '_', 'S', '_', 'I', 'U', '_',
  '_', '_', '_', 'D', '_', 'R', 'E', '_', '_', 'N', '_', '_', ' ', '_', '_', '_',
  '_', '_', '_', 'Z', '_', 'L', '_', '_', '_', 'H', '_', '_', '\n', '_', '_', '_',
  '_', 'O', 'B', '_', 'T', '_', '_', '_', '\r', '_', '_', '_', '_', '_', '_', '_',
];
const FIGS = [
  '_', '_', '_', '_', '_', '_', '_', '_', '_', '_', '_', '_', '_', '_', '_', '_',
  '_', '_', '_', '_', '_', '_', '_', '\'', '_', '_', '_', '!', '_', ':', '(', '_',
  '_', '_', '_', '_', '_', '_', '_', '2', '_', '_', '_', '6', '_', '0', '1', '_',
  '_', '_', '_', '_', '_', '&', '_', '_', '_', '.', '/', '_', ';', '_', '_', '_',
  '_', '_', '_', '_', '_', '_', '_', '-', '_', '_', '_', '\x07', '_', '8', '7', '_',
  '_', '_', '_', '$', '_', '4', '3', '_', '_', ',', '_', '_', ' ', '_', '_', '_',
  '_', '_', '_', '"', '_', ')', '_', '_', '_', '#', '_', '_', '\n', '_', '_', '_',
  '_', '9', '?', '_', '5', '_', '_', '_', '\r', '_', '_', '_', '_', '_', '_', '_',
];
const CODE_LTRS = 0x5a, CODE_FIGS = 0x36, CODE_ALPHA = 0x0f, CODE_BETA = 0x33, CODE_CHAR32 = 0x6a, CODE_REP = 0x66;

/** CCIR 476: a valid code has exactly four 1 bits */
export function ccirValid(code: number) { let n = 0; for (let v = code; v; v &= v - 1) n++; return n === 4; }
const LTRS_TO = new Map<string, number>(), FIGS_TO = new Map<string, number>();
for (let c = 0; c < 128; c++) {
  if (!ccirValid(c)) continue;
  if (FIGS[c] !== '_') FIGS_TO.set(FIGS[c], c);
  if (LTRS[c] !== '_') LTRS_TO.set(LTRS[c], c);
}

/** fldigi's encode(): characters to CCIR 476 codes, with LTRS / FIGS shifts as needed (upper case) */
export function ccirEncode(text: string): number[] {
  const out: number[] = [];
  let figs = false;
  for (const raw of text) {
    const ch = raw.toUpperCase();
    if (figs && FIGS_TO.has(ch)) out.push(FIGS_TO.get(ch)!);
    else if (!figs && LTRS_TO.has(ch)) out.push(LTRS_TO.get(ch)!);
    else if (FIGS_TO.has(ch)) { figs = true; out.push(CODE_FIGS, FIGS_TO.get(ch)!); }
    else if (LTRS_TO.has(ch)) { figs = false; out.push(CODE_LTRS, LTRS_TO.get(ch)!); }
  }
  return out;
}

/** fldigi's create_fec(): the codes twice, the second copy 2 pairs (5 characters) later, interleaved */
export function ccirFec(codes: number[]): number[] {
  const res: number[] = [];
  const offset = 2;
  for (let i = 0; i < offset; i++) res.push(CODE_REP, CODE_ALPHA);
  for (let i = 0; i < codes.length; i++) res.push(codes[i], i >= offset ? codes[i - offset] : CODE_ALPHA);
  for (let i = 0; i < offset; i++) res.push(CODE_CHAR32, codes[codes.length - offset + i]);
  return res;
}

/** fldigi's NAVTEX subjects (B2) */
export function navtexSubject(b2: string): string {
  return ({
    A: 'Navigational warning', B: 'Meteorological warning', C: 'Ice report', D: 'Search and rescue, pirate warnings',
    E: 'Meteorological forecast', F: 'Pilot service', G: 'AIS', H: 'LORAN', J: 'SATNAV', K: 'Other navaids',
    L: 'Navigational warnings', T: 'Test transmission', V: 'Notice to fishermen', W: 'Environmental',
    X: 'Special services', Y: 'Special services', Z: 'No message on hand',
  } as Record<string, string>)[b2] ?? 'Unknown subject';
}

// ---------------------------------------------------------------- transmit (for the tests)

/** Makes test signals. DigiStation does not transmit NAVTEX: only tests and the check script use this. */
export class NavtexModulator {
  private phase = 0;
  private out: number[] = [];
  private counter = 1;
  constructor(private centerHz: number, readonly rate: number, private level = 0.9, private sitorB = false) {}
  /** fldigi's send_sine(): sin(phase += step), the phase kept across calls */
  private sine(seconds: number, freq: number) {
    const n = Math.trunc(seconds * this.rate), ratio = (2 * Math.PI * freq) / this.rate;
    for (let i = 0; i < n; i++) {
      this.phase += ratio;
      this.out.push(this.level * Math.sin(this.phase));
      if (this.phase > 2 * Math.PI) this.phase -= 2 * Math.PI;
    }
  }
  /** Characters of 7 bits, the lowest first. */
  private bits(codes: number[]) {
    for (let c of codes) for (let j = 0; j < 7; j++, c >>= 1) this.sine(1 / BAUD, c & 1 ? this.centerHz + DEVIATION : this.centerHz - DEVIATION);
  }
  /** fldigi's send_message(): phasing (10 s first, 5 s after), "ZCZC ZI<nn>\r\n", the text, "\r\nNNNN\r\n\n", and 2 s
   *  of phasing after the last; SITOR-B: the text only. Origin and subject as fldigi's, or given. */
  message(text: string, o: { first?: boolean; last?: boolean; origin?: string; subject?: string; phasing?: number } = {}): Float32Array {
    if (this.sitorB) this.bits(ccirFec(ccirEncode(text)));
    else {
      this.sine(o.phasing ?? (o.first === false ? 5 : 10), this.centerHz);
      const head = `ZCZC ${o.origin ?? 'Z'}${o.subject ?? 'I'}${String(this.counter).padStart(2, '0')}\r\n`;
      this.counter = (this.counter + 1) % 100;
      this.bits(ccirFec(ccirEncode(head + text + '\r\nNNNN\r\n\n')));
      if (o.last !== false) this.sine(2, this.centerHz);
    }
    const w = Float32Array.from(this.out); this.out = [];
    return w;
  }
}

// ---------------------------------------------------------------- receive

const decayavg = (avg: number, v: number, w: number) => avg + (v - avg) / w;

/** a tone mixed down (fldigi's mixer: z = (v, v) times (cos φ, sin φ), φ going down) and averaged over one bit */
class Tone {
  private phase = 0;
  private re: Float64Array; private im: Float64Array;
  private i = 0; private sr = 0; private si = 0;
  constructor(n: number) { this.re = new Float64Array(n); this.im = new Float64Array(n); }
  /** Mixes one sample down by the tone and gives the average size over the last bit. */
  run(v: number, step: number): number {
    const c = Math.cos(this.phase), s = Math.sin(this.phase);
    const r = v * c - v * s, q = v * c + v * s;
    this.phase -= step; if (this.phase < -2 * Math.PI) this.phase += 2 * Math.PI;
    const i = this.i, n = this.re.length;
    this.sr += r - this.re[i]; this.si += q - this.im[i];
    this.re[i] = r; this.im[i] = q;
    this.i = (i + 1) % n;
    // now and then sum afresh, so rounding does not build up
    if (this.i === 0) { this.sr = this.re.reduce((a, b) => a + b, 0); this.si = this.im.reduce((a, b) => a + b, 0); }
    return Math.hypot(this.sr, this.si) / n;
  }
}

/** Receiver settings. */
export interface NavtexDemodOptions { mode: string; centerHz: number; reverse?: boolean }

/** the header of the message being received */
export interface NavtexHeader { origin: string; subject: string; number: number }

/** Audio to text; see "The receiver" at the top of this file. */
export class NavtexDemodulator {
  private sitorB = false;
  private center = 1000;
  private reverse = false;
  private rate: number;
  private bitLen: number;
  // mark, space, and two noise references 400 Hz either side of the centre (for the meter)
  private mark: Tone; private space: Tone; private lo: Tone; private hi: Tone;
  private pm = 0; private ps = 0; private pLo = 0; private pHi = 0;
  // fldigi's envelope, noise and timing
  private markEnv = 0; private spaceEnv = 0; private markNoise = 0; private spaceNoise = 0;
  private early = 0; private prompt = 0; private late = 0;
  private avgEarly = 0; private avgPrompt = 0; private avgLate = 0;
  private nextEarly = 0; private nextPrompt: number; private nextLate: number;
  private count = 0;
  private bits = new Int32Array(BAUD);
  private cursor = 0;
  private state: 'SYNC' | 'READ_DATA' = 'SYNC';
  private alphaPhase = false;
  private errors = 0;
  private shift = false;
  private lastCode = 0;
  // the message
  private msg = '';
  /** NAVTEX: what came after the end of a message, held until the next "ZCZC" or 10 clean characters in a row
   *  (fldigi prints it: the phasing between messages reads as a few junk letters) */
  private held: string | null = null;
  private clean = 0;
  private endCount = 0;
  /** the header of the message being received, or of the last one */
  header: NavtexHeader | null = null;
  /** a message is being received (its header was seen, its end not yet) */
  inMessage = false;
  /** messages received whole (header and NNNN) */
  messages = 0;
  /** signal to noise, dB (fldigi: mark and space power against the noise in 3 kHz) */
  snr = -30;
  quality = 0;
  private sig = 0; private noise = 1e-9;

  /** `onChar` gets each character with the quality. */
  constructor(o: NavtexDemodOptions, private onChar: (ch: string, quality: number) => void, rate = 12000) {
    this.rate = rate;
    this.bitLen = rate / BAUD;
    const n = Math.round(this.bitLen);
    this.mark = new Tone(n); this.space = new Tone(n); this.lo = new Tone(n); this.hi = new Tone(n);
    this.nextPrompt = this.bitLen / 5;
    this.nextLate = (this.bitLen * 2) / 5;
    this.set(o);
  }
  /** Changes settings while running. */
  set(o: Partial<NavtexDemodOptions>) {
    if (o.mode !== undefined) this.sitorB = o.mode === 'SITORB';
    if (o.centerHz !== undefined) this.center = o.centerHz;
    if (o.reverse !== undefined) this.reverse = o.reverse;
  }
  /** "synchronising" or "reading" */
  get locked() { return this.state === 'READ_DATA'; }
  /** Looks for a signal afresh. */
  reset() {
    this.bits.fill(0); this.cursor = 0; this.state = 'SYNC'; this.errors = 0; this.shift = false; this.msg = ''; this.inMessage = false;
    this.held = null; this.clean = 0;
  }

  /** Takes audio: filters both tones, and reads a bit early, on time and late to keep the clock. */
  push(samples: Int16Array | Float32Array) {
    const scale = samples instanceof Int16Array ? 32767 / 32768 : 32767;
    const w = (2 * Math.PI) / this.rate, c = this.center;
    for (let k = 0; k < samples.length; k++) {
      const v = samples[k] * scale;
      const m = this.mark.run(v, w * (c + DEVIATION)), sp = this.space.run(v, w * (c - DEVIATION));
      const l = this.lo.run(v, w * (c - REF_HZ)), h = this.hi.run(v, w * (c + REF_HZ));
      this.pm += m * m; this.ps += sp * sp; this.pLo += l * l; this.pHi += h * h;
      this.sample(m, sp);
    }
  }

  // fldigi's process_fft_output(), one sample
  private sample(markAbs: number, spaceAbs: number) {
    const b = this.bitLen;
    this.multicorrelator();
    // envelopes: fast up, slow down; noise: fast down, slow up
    this.markEnv = decayavg(this.markEnv, markAbs, markAbs > this.markEnv ? b / 4 : b * 16);
    this.spaceEnv = decayavg(this.spaceEnv, spaceAbs, spaceAbs > this.spaceEnv ? b / 4 : b * 16);
    this.markNoise = decayavg(this.markNoise, markAbs, markAbs < this.markNoise ? b / 4 : b * 48);
    this.spaceNoise = decayavg(this.spaceNoise, spaceAbs, spaceAbs < this.spaceNoise ? b / 4 : b * 48);
    const floor = (this.spaceNoise + this.markNoise) / 2;
    const m = Math.max(Math.min(markAbs, this.markEnv), floor), s = Math.max(Math.min(spaceAbs, this.spaceEnv), floor);
    const me = this.markEnv - floor, se = this.spaceEnv - floor;
    // W7AY's automatic threshold correction
    const logic = (m - floor) * me - (s - floor) * se - 0.5 * (me * me - se * se);
    let state = Math.trunc(Math.log(1 + Math.abs(logic)));
    if (logic < 0) state = -state;
    this.early += state; this.prompt += state; this.late += state;
    if (this.count >= this.nextEarly) { this.avgEarly = decayavg(this.avgEarly, Math.abs(this.early), 64); this.nextEarly += b; this.early = 0; }
    if (this.count >= this.nextLate) { this.avgLate = decayavg(this.avgLate, Math.abs(this.late), 64); this.nextLate += b; this.late = 0; }
    if (this.count >= this.nextPrompt) {
      this.avgPrompt = decayavg(this.avgPrompt, Math.abs(this.prompt), 64);
      this.nextPrompt += b;
      const bit = this.reverse ? -this.prompt : this.prompt;
      this.prompt = 0;
      this.bit(bit);
    }
    // the meter: signal (both tones' envelopes) against the noise floor
    if (this.count % Math.round(b) === Math.round(b) - 1) this.meter();
    this.count++;
  }

  // once a bit: the power in mark and space against the power in the quieter noise reference (each about 100 Hz
  // wide), as signal to noise in 3 kHz
  private meter() {
    const n = Math.round(this.bitLen);
    const ref = Math.min(this.pLo, this.pHi) / n, sig = Math.max(0, (this.pm + this.ps) / n - 2 * ref);
    this.pm = this.ps = this.pLo = this.pHi = 0;
    this.sig = decayavg(this.sig, sig, 50);
    this.noise = decayavg(this.noise, ref + 1e-12, 50);
    this.snr = Math.max(-30, 10 * Math.log10(this.sig / this.noise + 1e-6) - 10 * Math.log10(3000 / BAUD));
    // the screen's quality: 0 at -20 dB, 1 at 0 dB
    this.quality = Math.max(0, Math.min(1, (this.snr + 20) / 20));
  }

  // fldigi's process_multicorrelator(): every 8 bits, move the sampling towards the stronger of early and late
  private multicorrelator() {
    const b = this.bitLen;
    if (this.count % Math.trunc(b * 8)) return;
    let slope = this.avgLate - this.avgEarly;
    if (this.avgPrompt * 1.05 < this.avgEarly && this.avgPrompt * 1.05 < this.avgLate) {
      if (this.avgEarly > this.avgLate) {
        slope = this.nextEarly - this.nextPrompt;
        slope = fmod(slope - b, b);
        this.avgLate = this.avgPrompt; this.avgPrompt = this.avgEarly;
      } else {
        slope = this.nextLate - this.nextPrompt;
        slope = fmod(slope + b, b);
        this.avgEarly = this.avgPrompt; this.avgPrompt = this.avgLate;
      }
    } else slope /= 1024;
    if (slope) { this.nextEarly += slope; this.nextPrompt += slope; this.nextLate += slope; }
  }

  /** The 7 bits at a place as a code. */
  private code(at: number, v: ArrayLike<number> = this.bits) { let c = 0; for (let i = 0; i < 7; i++) if (v[at + i] > 0) c |= 1 << i; return c; }

  // fldigi's handle_bit_value()
  private bit(v: number) {
    const n = this.bits.length;
    this.bits.copyWithin(0, 1); this.bits[n - 1] = v;
    if (this.cursor > 0) this.cursor--;
    if (this.state === 'SYNC') {
      const off = this.findAlpha();
      if (off >= 0) { this.state = 'READ_DATA'; this.cursor = off; this.alphaPhase = true; this.errors = 0; }
    }
    if (this.state === 'READ_DATA' && this.cursor < n - 7) {
      if (this.alphaPhase) {
        this.errors -= this.bytes(this.cursor);
        if (this.errors > 5) { this.state = 'SYNC'; this.shift = false; if (this.held !== null) this.held = ''; }
        if (this.errors < 0) this.errors = 0;
      }
      this.alphaPhase = !this.alphaPhase;
      this.cursor += 7;
    }
  }

  // fldigi's find_alpha_characters(): the place with the most valid characters and rep copies where they belong
  private findAlpha() {
    let best = 0, bestOff = 0;
    for (let off = 35; off < 35 + 14; off++) {
      let score = 0, reps = 0;
      for (let i = off; i < this.bits.length - 7; i += 7) {
        if (!ccirValid(this.code(i))) continue;
        const code = this.code(i), rep = this.code(i - 35);
        score++;
        if (code === rep) {
          if (code === CODE_ALPHA || code === CODE_REP) { score = 0; continue; }
          reps++;
        } else if (code === CODE_ALPHA && this.code(i - 7) === CODE_REP) reps++;
      }
      if (reps >= 3 && score + reps > best) { best = score + reps; bestOff = off; }
    }
    return best > 8 ? bestOff : -1;
  }

  // fldigi's flip_smallest_bit()
  private flip(v: Int32Array | number[], at: number) {
    let minZero = -Infinity, minOne = Infinity, zPos = -1, oPos = -1, zeros = 0, ones = 1;
    for (let i = 0; i < 7; i++) {
      const x = v[at + i];
      if (x < 0) { zeros++; if (x > minZero) { minZero = x; zPos = i; } } else { ones++; if (x < minOne) { minOne = x; oPos = i; } }
    }
    if (zeros === 4) v[at + zPos] = -v[at + zPos];
    else if (ones === 5) v[at + oPos] = -v[at + oPos];
  }

  // fldigi's process_bytes(): 1 alpha good, 0 rep used, -1 worked out, -2 failed
  private bytes(at: number): number {
    let code = this.code(at);
    if (ccirValid(code)) { this.char(code, true); return 1; }
    const rp = at - 35;
    if (rp < 0) return -1;
    const rep = this.code(rp);
    if (ccirValid(rep)) {
      if (rep === CODE_REP) return 0;
      this.char(rep);
      return 0;
    }
    const avg: number[] = [];
    for (let i = 0; i < 7; i++) avg.push(this.bits[at + i] + this.bits[rp + i]);
    for (const tryIt of [
      () => this.code(0, avg),
      () => { this.flip(this.bits, at); return this.code(at); },
      () => { this.flip(this.bits, rp); return this.code(rp); },
      () => { this.flip(avg, 0); return this.code(0, avg); },
    ]) {
      code = tryIt();
      if (ccirValid(code)) { this.char(code); return -1; }
    }
    return -2;
  }

  // fldigi's process_char() and filter_print()
  private char(code: number, good = false) {
    this.clean = good ? this.clean + 1 : 0;
    switch (code) {
      case CODE_REP: if (this.lastCode === CODE_REP) this.alphaPhase = false; break;
      case CODE_ALPHA: case CODE_BETA: case CODE_CHAR32: break;
      case CODE_LTRS: this.shift = false; break;
      case CODE_FIGS: this.shift = true; break;
      default: {
        const c = (this.shift ? FIGS : LTRS)[code];
        if (c !== '_') {
          this.message(c);
          this.print(c === '\x07' ? '\'' : c);
        }
      }
    }
    this.lastCode = code;
  }

  /** Prints a character. Text before a start is held until ZCZC, or enough good characters, show that it is real. */
  private print(c: string) {
    if (c === '\r') return;
    if (this.held === null) { this.onChar(c, this.quality); return; }
    this.held += c;
    const z = this.held.indexOf('ZCZC');
    if (z >= 0 || this.clean >= 10) {
      const t = z >= 0 ? this.held.slice(z) : this.held;
      this.held = null;
      for (const ch of t) this.onChar(ch, this.quality);
    } else if (this.held.length > 200) this.held = this.held.slice(-10);
  }

  // fldigi's ccir_message detect_header() and detect_end()
  private message(c: string) {
    if (this.sitorB) return;
    this.msg = (this.msg + c).slice(-40);
    const h = /ZCZC ([A-Z0-9])([A-Z0-9])(\d\d)[\r\n]$/.exec(this.msg);
    if (h) { this.header = { origin: h[1], subject: h[2], number: Number(h[3]) }; this.inMessage = true; this.msg = ''; return; }
    if (this.msg.endsWith('NNNN')) {
      if (this.inMessage) this.messages++;
      this.inMessage = false; this.msg = '';
      // the rest of the end ("\r\n\n") prints, then what follows is held
      this.endCount = 4;
      return;
    }
    if (this.endCount > 0 && --this.endCount === 0) { this.held = ''; this.clean = 0; }
  }
}

function fmod(a: number, b: number) { return a % b; }
