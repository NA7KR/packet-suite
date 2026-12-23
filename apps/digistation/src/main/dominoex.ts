/**
 * File Name dominoex.ts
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
 * Purpose : DominoEX modem.
 *
 * DominoEX (fldigi's IFK+ keyboard mode without FEC), written out from fldigi's src/dominoex/dominoex.cxx
 * and dominovar.cxx (GPL) so it works with fldigi:
 *
 *  - 18 tones; each symbol is 2 + (a 4-bit nibble) tones above the last one, round the 18, so the
 *    receiver only needs the difference between two tones (THOR, its sibling, adds FEC to the same);
 *  - each character is 1 to 3 nibbles of DominoEX's own varicode: a character's first nibble has its
 *    top bit clear, the ones after it set, so the receiver finds the characters by themselves;
 *  - a transmission: idle characters, CR STX CR, the text, CR EOT CR and 4 idles (Micro: no STX, EOT).
 *    While waiting fldigi sends its "secondary" text; we send the secondary NUL, which prints nothing.
 *  - DominoEX 4, 5, 8, 11, 16, 22 and Micro. fldigi's optional MultiPSK FEC is not here.
 *
 * Receive (12 kHz audio): the same as THOR's (thor.ts): sliding DFTs one symbol long at 5 points per tone
 * spacing, the strongest bin is the tone, its difference to the last one the nibble.
 */

export const DOMINO_SPEEDS = ['DOM-M', 'DOM4', 'DOM5', 'DOM8', 'DOM11', 'DOM16', 'DOM22', 'DOM44', 'DOM88'] as const;
/** A DominoEX mode by its name. */
export type DominoSpeed = typeof DOMINO_SPEEDS[number];
export const DOMINO_DEFAULT: DominoSpeed = 'DOM11';
export const DOMINO_TONES = 18;

/**
 * One mode's numbers: fldigi's sample rate and symbol length, tone spacing factor, and what follows from them in baud
 * and Hz.
 */
export interface DominoShape { rate: number; symlen: number; spaced: number; baud: number; spacing: number; bw: number }

/** fldigi's sample rate, symbol length and tone spacing (in tone widths) for each speed */
const RAW: Record<DominoSpeed, [number, number, number]> = {
  'DOM-M': [8000, 4000, 1],
  DOM4: [8000, 2048, 2], DOM5: [11025, 2048, 2], DOM8: [8000, 1024, 2],
  DOM11: [11025, 1024, 1], DOM16: [8000, 512, 1], DOM22: [11025, 512, 1],
  // fldigi's "experimental" fast speeds (dominoex.cxx): 44 double spaced, 88 not; both 1550 Hz wide
  DOM44: [11025, 256, 2], DOM88: [11025, 128, 1],
};

export function isDominoSpeed(s: unknown): s is DominoSpeed { return DOMINO_SPEEDS.includes(s as DominoSpeed); }

/** what the screen calls a speed: "DominoEX 11", "DominoEX Micro" */
export function dominoName(s: string) { return s === 'DOM-M' ? 'DominoEX Micro' : `DominoEX ${s.slice(3)}`; }

/** The numbers of a mode; an unknown name gives the default mode. */
export function dominoShape(speed: string): DominoShape {
  const [rate, symlen, spaced] = RAW[isDominoSpeed(speed) ? speed : DOMINO_DEFAULT];
  const baud = rate / symlen;
  return { rate, symlen, spaced, baud, spacing: baud * spaced, bw: DOMINO_TONES * baud * spaced };
}

/**
 * fldigi's varicode table (dominovar.cxx): 256 primary characters, then 256 secondary ones, 3 nibbles
 * each in hex. Only the first nibble and the ones after it with the top bit set are sent.
 */
const TABLE =
  '1f91fa1fb1fc1fd1fe1ff2882c028928a28b28c2d028d28e28f29829929a29b29c29d29e29f2a82a92aa2ab2ac2ad2ae' +
  '0007b008e0ab09a09908f7a008c08b09d0882b07e07d00893f04a04f05906805c05e06c06b06e008a08d0a87f009f7c0' +
  '0983904e03c03e03804c05805a03a07806a04b04804d03b04906f03d02f02e05b06d05d05f06907900ae0a90af0aa09c' +
  '09b4001b00c00b01000f01900a05002a01e00900e06003001802807000802000d01d01c01f01a02900ac09e0ad0b82af' +
  '2b82b92ba2bb2bc2bd2be2bf2c82c92ca2cb2cc2cd2ce2cf2d82d92da2db2dc2dd2de2df2e82e92ea2eb2ec2ed2ee2ef' +
  '0b90ba0bb0bc0bd0be0bf0c80c90ca0cb0cc0cd0ce0cf0d80d90da0db0dc0dd0de0df0e80e90ea0eb0ec0ed0ee0ef0f8' +
  '0f90fa0fb0fc0fd0fe0ff18818918a18b18c18d18e18f19819919a19b19c19d19e19f1a81a91aa1ab1ac1ad1ae1af1b8' +
  '1b91ba1bb1bc1bd1be1bf1c81c91ca1cb1cc1cd1ce1cf1d81d91da1db1dc1dd1de1df1e81e91ea1eb1ec1ed1ee1ef1f8' +
  '6f96fa6fb6fc6fd6fe6ff7884ac78978a78b78c4ad78d78e78f79879979a79b79c79d79e79f7a87a97aa7ab7ac7ad7ae' +
  '3884fb58e5ab59a59958f4fa58c58b59d5884ab4fe4fd5894bf4ca4cf4d94e84dc4de4ec4eb4ee58a58d5a84ff59f4fc' +
  '5984b94ce4bc4be4b84cc4d84da4ba4f84ea4cb4c84cd4bb4c94ef4bd4af4ae4db4ed4dd4df4e94f95ae5a95af5aa59c' +
  '59b38c49b48c48b38948f49948a38d4aa49e48948e38e38b4984a838f48838a48d49d49c49f49a4a95ac59e5ac5b87af' +
  '7b87b97ba7bb7bc7bd7be7bf7c87c97ca7cb7cc7cd7ce7cf7d87d97da7db7dc7dd7de7df7e87e97ea7eb7ec7ed7ee7ef' +
  '5b95ba5bb5bc5bd5be5bf5c85c95ca5cb5cc5cd5ce5cf5d85d95da5db5dc5dd5de5df5e85e95ea5eb5ec5ed5ee5ef5f8' +
  '5f95fa5fb5fc5fd5fe5ff68868968a68b68c68d68e68f69869969a69b69c69d69e69f6a86a96aa6ab6ac6ad6ae6af6b8' +
  '6b96ba6bb6bc6bd6be6bf6c86c96ca6cb6cc6cd6ce6cf6d86d96da6db6dc6dd6de6df6e86e96ea6eb6ec6ed6ee6ef6f8';

/** the nibbles sent for a character (secondary: fldigi's second alphabet, for the idle text) */
export function dominoNibbles(c: number, secondary = false): number[] {
  const i = ((c & 0xff) + (secondary ? 256 : 0)) * 3;
  const out = [parseInt(TABLE[i], 16)];
  for (let k = 1; k < 3; k++) {
    const n = parseInt(TABLE[i + k], 16);
    if (!(n & 8)) break;
    out.push(n);
  }
  return out;
}

/** received nibbles (oldest in the high bits, as fldigi's varidecode) → character; 256 + c is secondary */
const DECODE = new Map<number, number>();
// (the secondary '{' and '}' share a code: the later one wins, '}', as in fldigi's table)
for (let c = 0; c < 512; c++) {
  const nib = dominoNibbles(c & 0xff, c >= 256);
  DECODE.set(nib.reduce((v, n) => (v << 4) | n, 0), c);
}
export function dominoDecode(code: number): number { return DECODE.get(code) ?? -1; }

const CHAR_STX = 2, CHAR_EOT = 4;
const FLUSH_IDLES = 4;

/** Mode and centre frequency. */
export interface DominoParams { speed: string; centerHz: number }

/** Text to audio. */
export class DominoModulator {
  private shape: DominoShape;
  private micro: boolean;
  private center: number;
  private prevTone = 0;
  private phase = 0;
  private due = 0;           // fractional samples owed to the symbol clock
  private out: number[] = [];
  /** `rate` is the output sample rate (48 kHz in DigiStation). */
  constructor(p: DominoParams, readonly rate: number, private level = 0.5) {
    this.shape = dominoShape(p.speed);
    this.micro = p.speed === 'DOM-M';
    this.center = p.centerHz;
  }
  /** Symbols a second. */
  get baud() { return this.shape.baud; }
  /** Changes frequency or level; a new speed needs a new modulator. */
  set(p: Partial<DominoParams> & { level?: number }) {
    if (p.centerHz !== undefined) this.center = p.centerHz;
    if (p.level !== undefined) this.level = p.level;
  }
  /** Hands over the audio made so far. */
  private take(): Float32Array { const w = Float32Array.from(this.out); this.out = []; return w; }

  /**
   * One symbol of one tone. Symbols are not a whole number of samples: `due` carries the fraction, so the speed stays
   * exact.
   */
  private tone(t: number) {
    const s = this.shape;
    const f = this.center - s.bw / 2 + (t + 0.5) * s.spacing;
    const inc = (2 * Math.PI * f) / this.rate;
    this.due += (this.rate * s.symlen) / s.rate;
    const n = Math.floor(this.due);
    this.due -= n;
    for (let i = 0; i < n; i++) {
      this.out.push(this.level * Math.cos(this.phase));
      this.phase += inc;
      if (this.phase > 2 * Math.PI) this.phase -= 2 * Math.PI;
    }
  }
  /** One nibble: moves 2 + nibble tones up from the last tone, round the 18 (IFK+). */
  private symbol(sym: number) {
    this.prevTone = (this.prevTone + 2 + sym) % DOMINO_TONES;
    this.tone(this.prevTone);
  }
  /** One character as its 1 to 3 nibbles. */
  private char(c: number, secondary = false) { for (const n of dominoNibbles(c, secondary)) this.symbol(n); }

  /**
   * The start of a transmission: idles, then CR STX CR (Micro: CR). fldigi sends one idle; we send 4 so
   * the other side's receiver has its symbol timing before the CR (fldigi just sees idle characters).
   */
  preamble(idles = 4): Float32Array {
    for (let i = 0; i < idles; i++) this.char(0, true);
    this.char(13);
    if (!this.micro) { this.char(CHAR_STX); this.char(13); }
    return this.take();
  }
  /** text (a new line goes out as CR LF) */
  text(t: string): Float32Array {
    for (const ch of t) {
      if (ch === '\n') { this.char(13); this.char(10); continue; }
      const c = ch.charCodeAt(0);
      this.char(c < 256 ? c : 63);
    }
    return this.take();
  }
  /** nothing to send: secondary NULs (the receiver prints nothing) */
  idle(chars = 1): Float32Array { for (let i = 0; i < chars; i++) this.char(0, true); return this.take(); }
  /** the end: CR EOT CR (Micro: CR) and idles that push the last character out of the other side's decoder, then a fade */
  postamble(): Float32Array {
    this.char(13);
    if (!this.micro) { this.char(CHAR_EOT); this.char(13); }
    for (let i = 0; i < FLUSH_IDLES; i++) this.char(0, true);
    const w = this.take();
    const fade = Math.min(w.length, Math.round(this.rate * 0.01));
    for (let i = 0; i < fade; i++) w[w.length - 1 - i] *= i / fade;
    return w;
  }
}

/** Receiver settings. */
export interface DominoDemodOptions extends DominoParams { squelch?: number }

const RATE_IN = 12000;
const PATHS = 5;
const EXTRA = 9;            // tones searched beyond each side of the signal (fldigi: NUMTONES / 2)
const MAX_NIBBLES = 3;
const START_HOLD = 8;

/** Audio at 12 kHz to text; see "Receive" at the top of this file. */
export class DominoDemodulator {
  private shape!: DominoShape;
  private center = 1500;
  private squelch = 0;
  private N = 0;             // DFT length (samples, one symbol)
  private symExact = 0;      // one symbol in samples at 12 kHz, exactly
  private klo = 0;
  private bins = 0;          // tone bins searched
  private nb = 0;            // bins × paths
  private cosT!: Float64Array;
  private sinT!: Float64Array;
  private re!: Float64Array;
  private im!: Float64Array;
  private zre!: Float64Array;   // per path, the last N mixed samples
  private zim!: Float64Array;
  private ph!: Float64Array;
  private phInc!: Float64Array;
  private n = 0;             // sample count mod N
  private pipe!: Float32Array;  // 2N vectors of nb magnitudes
  private pp = 0;
  private clock = 0;
  private prev1 = 0;
  private sig = 0;
  private noise = 0;
  private metric = 0;
  private nSym = 0;
  private nibbles: number[] = [];
  private bad = false;       // a nibble of the character being received was lost in a burst
  private waitStart = START_HOLD;  // after silence: characters still to drop unless the sender's CR or STX comes first
  private acc = new Float64Array(1);
  private since = 0;
  private off = 0;
  private pendCr = false;
  private afterEot = false;
  private speedName: DominoSpeed = DOMINO_DEFAULT;
  quality = 0;
  heard = false;

  constructor(o: DominoDemodOptions, private onChar: (ch: string, quality: number) => void) {
    this.set(o);
  }

  /** Changes settings; a new speed or frequency starts the receiver over. */
  set(o: Partial<DominoDemodOptions>) {
    if (o.squelch !== undefined) this.squelch = o.squelch;
    const speed = o.speed ?? this.speedName;
    const center = o.centerHz ?? this.center;
    if (speed !== this.speedName || center !== this.center || !this.shape) {
      this.speedName = isDominoSpeed(speed) ? speed : DOMINO_DEFAULT;
      this.center = center;
      this.init();
    }
  }

  /** start afresh (after we transmitted): the timing is found again, and what prints waits for the sender's CR or STX */
  reset() { this.init(); }

  /** Sets up the sliding DFTs for the mode and frequency. */
  private init() {
    const s = this.shape = dominoShape(this.speedName);
    this.symExact = (RATE_IN * s.symlen) / s.rate;
    const N = this.N = Math.round(this.symExact);
    const binHz = RATE_IN / N;
    this.klo = -EXTRA * s.spaced;
    this.bins = (DOMINO_TONES + 2 * EXTRA) * s.spaced;
    this.nb = this.bins * PATHS;
    this.cosT = new Float64Array(N);
    this.sinT = new Float64Array(N);
    for (let m = 0; m < N; m++) { this.cosT[m] = Math.cos((2 * Math.PI * m) / N); this.sinT[m] = Math.sin((2 * Math.PI * m) / N); }
    this.re = new Float64Array(this.nb);
    this.im = new Float64Array(this.nb);
    this.zre = new Float64Array(N * PATHS);
    this.zim = new Float64Array(N * PATHS);
    this.ph = new Float64Array(PATHS);
    this.phInc = new Float64Array(PATHS);
    // tone 0 sits on bin 0 of path 0; each path is a fifth of a bin higher
    const f0 = this.center - s.bw / 2 + s.spacing / 2;
    for (let p = 0; p < PATHS; p++) this.phInc[p] = (2 * Math.PI * (f0 + (p / PATHS) * binHz)) / RATE_IN;
    this.pipe = new Float32Array(2 * N * this.nb);
    this.acc = new Float64Array(N);
    this.since = 0;
    this.off = 0;
    this.pp = 0;
    this.n = 0;
    this.clock = N;
    this.prev1 = 0;
    this.waitStart = START_HOLD;
    this.sig = this.noise = this.metric = this.nSym = 0;
    this.nibbles = [];
    this.bad = false;
    this.pendCr = this.afterEot = false;
    this.quality = 0;
    this.heard = false;
  }

  /** Takes audio: updates every bin with each sample, and decides a symbol at each symbol's end. */
  push(samples: Int16Array | Float32Array) {
    const N = this.N, P = PATHS, nb = this.nb, bins = this.bins, klo = this.klo;
    const scale = samples instanceof Int16Array ? 1 / 32768 : 1;
    for (let si = 0; si < samples.length; si++) {
      const x = samples[si] * scale;
      const zoff = this.n * P;
      const base = this.pp * nb;
      let peak = 0;
      for (let p = 0; p < P; p++) {
        const a = this.ph[p];
        const zr = x * Math.cos(a), zi = -x * Math.sin(a);
        this.ph[p] = a + this.phInc[p] > 2 * Math.PI ? a + this.phInc[p] - 2 * Math.PI : a + this.phInc[p];
        const dr = zr - this.zre[zoff + p], di = zi - this.zim[zoff + p];
        this.zre[zoff + p] = zr; this.zim[zoff + p] = zi;
        // X_k += (z - z_old) · e^(-j2πkn/N); the reference phase moves with n, the magnitude does not
        for (let b = 0; b < bins; b++) {
          let m = ((klo + b) * this.n) % N;
          if (m < 0) m += N;
          const c = this.cosT[m], s = this.sinT[m];
          const idx = b * P + p;
          this.re[idx] += dr * c + di * s;
          this.im[idx] += di * c - dr * s;
          const v = Math.hypot(this.re[idx], this.im[idx]);
          this.pipe[base + idx] = v;
          if (v > peak) peak = v;
        }
      }
      // how peaked the spectrum is at this point of the symbol (see timing())
      const k = (this.since + this.off) % N;
      this.acc[k] += 0.4 * (peak - this.acc[k]);
      this.since++;
      if (--this.clock <= 0) {
        this.clock += this.symExact;
        this.decide();
        this.since = 0;
      }
      this.n = (this.n + 1) % N;
      this.pp = (this.pp + 1) % (2 * N);
    }
  }

  /** A bin's magnitude `age` samples ago (at most two symbols are kept). */
  private mag(age: number, i: number) {
    const N2 = 2 * this.N;
    return this.pipe[(((this.pp - age) % N2 + N2) % N2) * this.nb + i];
  }

  /** One symbol: finds its tone, and the nibble from the step since the last one. */
  private decide() {
    const nb = this.nb, P = PATHS;
    let avg = 0;
    for (let i = 1; i < nb - 1; i++) avg += this.mag(0, i);
    avg = Math.max(1e-10, avg / (nb - 2));
    // the strongest bin, but not the last tone again (IFK+ never repeats a tone)
    let max = 0, cur = 0;
    for (let i = 1; i < nb - 1; i++) {
      if (Math.abs(i - this.prev1) < P) continue;
      const m = this.mag(0, i);
      if (m > max) { max = m; cur = i; }
    }
    // fldigi: a "static burst" when the strongest bin is hardly above the rest
    const burst = max / avg < 1.2;
    // signal to noise: this tone now, against the same bin a symbol ago (another tone then)
    const s = this.mag(0, cur), n = (DOMINO_TONES - 1) * this.mag(this.N, cur);
    this.nSym = Math.min(64, this.nSym + 1);
    this.sig += (s - this.sig) / Math.min(this.nSym, s > this.sig ? 4 : 20);
    this.noise += (n - this.noise) / this.nSym;
    const s2n = this.noise > 0 ? 20 * Math.log10(this.sig / this.noise) : 0;
    this.metric = Math.max(0, Math.min(100, 6 * (s2n + 18.4)));
    this.quality = this.metric / 100;

    // the IFK+ step to a nibble, as fldigi's decodesymbol()
    const step = Math.floor((cur - this.prev1) / P / this.shape.spaced + 0.5);
    let c = step - 2;
    if (c < 0) c += DOMINO_TONES;
    // a step of 0 or 1 tone (or more than 17) can't be sent: this nibble is noise
    const outOfRange = step < -16 || step === 0 || step === 1 || step > 17 || c > 15;
    // after silence, a transmission starts: the first symbols come before the timing is found
    if (burst) this.waitStart = START_HOLD;
    this.nibble(c & 15, burst || outOfRange);
    this.timing(burst);
    this.prev1 = cur;
  }

  /** fldigi's decodeDomino(): a nibble with its top bit clear starts a character and ends the last one */
  private nibble(c: number, lost: boolean) {
    if (!(c & 8)) {
      if (this.nibbles.length && this.nibbles.length <= MAX_NIBBLES && !this.bad) {
        const ch = dominoDecode(this.nibbles.reduce((v, n) => (v << 4) | n, 0));
        // the secondary alphabet (fldigi's idle text) goes to fldigi's status line: not printed here
        if (ch >= 0 && ch < 256) this.char(ch);
      }
      this.nibbles = [];
      this.bad = false;
    }
    if (this.nibbles.length <= MAX_NIBBLES) this.nibbles.push(c);
    if (lost) this.bad = true;
  }

  /**
   * A received character to the screen. fldigi frames a transmission with CR STX CR … CR EOT CR: the CR
   * before STX and the CRs around EOT are dropped, so a transmission prints as a new line and the text.
   * A CR waits for the next character (CR LF is one new line), NULs print nothing.
   */
  private char(c: number) {
    // a transmission starts with CR STX CR (Micro: CR): until then what comes out is the receiver settling
    if (this.waitStart > 0) {
      if (c !== 13 && c !== CHAR_STX) { this.waitStart--; return; }
      this.waitStart = 0;
    }
    if (this.squelch > 0 && this.quality < this.squelch) return;
    if (c === 0) return;
    if (c === CHAR_STX) { this.pendCr = false; return; }
    if (c === CHAR_EOT) { this.pendCr = false; this.afterEot = true; return; }
    if (c === 13) {
      if (this.afterEot) { this.afterEot = false; return; }
      if (this.pendCr) this.out('\n');
      this.pendCr = true;
      return;
    }
    this.afterEot = false;
    if (c === 10) { this.pendCr = false; this.out('\n'); return; }
    if (this.pendCr) { this.pendCr = false; this.out('\n'); }
    if (c === 9) { this.out(' '); return; }
    if (c < 32 || c === 127) return;            // other control characters print nothing
    this.out(String.fromCharCode(c));
  }
  /** Hands a character on, with the quality. */
  private out(ch: string) { this.heard = true; this.onChar(ch, this.quality); }

  /**
   * Symbol timing, as THOR's: for each point of the symbol, how high the strongest bin is, averaged over
   * many symbols; the decisions move to where it is highest (a window lined up with a symbol has all
   * its energy in one bin).
   */
  private timing(burst: boolean) {
    const N = this.N;
    if (burst) return;
    let best = -1, at = 0;
    for (let i = 0; i < N; i++) if (this.acc[i] > best) { best = this.acc[i]; at = i; }
    let e = ((at - this.off) % N + N) % N;
    if (e > N / 2) e -= N;
    const d = Math.round(Math.abs(e) > N / 8 ? 0.8 * e : 0.2 * e);
    if (!d) return;
    this.clock += d;
    this.off = ((this.off + d) % N + N) % N;
  }
}
