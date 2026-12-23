/**
 * File Name cw.ts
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
 * Purpose : CW modem.
 *
 * CW (Morse) through the sound card: an audio tone keyed on and off, sent on USB like the other
 * keyboard modes, so the radio puts it on the dial + the tone.
 *
 * Timing is the PARIS standard: a dot is 1200 / WPM ms, a dash 3 dots, 1 dot between the parts of a
 * character, 3 between characters, 7 between words. Each element rises and falls over 5 ms (raised
 * cosine) so it does not click.
 *
 * Receive: the audio is mixed down at the tone and averaged over a third of a dot (about 50 Hz wide at
 * 20 WPM), giving the tone's envelope every 2 ms. The noise level is followed while the key is up and
 * the signal level while it is down; the key is "down" above 60 % of the way from noise to signal and
 * "up" below 40 %. Marks shorter than 2 dots are dots, longer ones dashes; a gap of 2 dots ends a
 * character and 5 dots a word. The dot length follows the sender, so the speed setting only has to be
 * roughly right.
 */

/** Morse for the characters CW sends; prosigns are written <AR> <SK> <KN> <BT> <BK> in the text. */
export const MORSE: Record<string, string> = {
  A: '.-', B: '-...', C: '-.-.', D: '-..', E: '.', F: '..-.', G: '--.', H: '....', I: '..', J: '.---',
  K: '-.-', L: '.-..', M: '--', N: '-.', O: '---', P: '.--.', Q: '--.-', R: '.-.', S: '...', T: '-',
  U: '..-', V: '...-', W: '.--', X: '-..-', Y: '-.--', Z: '--..',
  0: '-----', 1: '.----', 2: '..---', 3: '...--', 4: '....-', 5: '.....', 6: '-....', 7: '--...', 8: '---..', 9: '----.',
  '.': '.-.-.-', ',': '--..--', '?': '..--..', '/': '-..-.', '=': '-...-', '+': '.-.-.', '-': '-....-',
  '(': '-.--.', ')': '-.--.-', "'": '.----.', ':': '---...', '"': '.-..-.', '@': '.--.-.', '!': '-.-.--',
  '&': '.-...', ';': '-.-.-.', _: '..--.-', $: '...-..-',
};

/** Prosigns sent as one run-together character. <AR> is "+", <BT> "=", <KN> "(" on the air. */
export const PROSIGNS: Record<string, string> = {
  AR: '.-.-.', SK: '...-.-', KN: '-.--.', BT: '-...-', BK: '-...-.-', AS: '.-...', SN: '...-.', CT: '-.-.-',
};

const DECODE: Record<string, string> = (() => {
  const d: Record<string, string> = {};
  for (const [k, v] of Object.entries(MORSE)) d[v] = k;
  d[PROSIGNS.SK] = '<SK>';
  d[PROSIGNS.BK] = '<BK>';
  d[PROSIGNS.CT] = '<CT>';
  return d;
})();

/** The text as Morse codes, one per character ('' for a word gap). Unknown characters are left out. */
export function textToMorse(text: string): string[] {
  const out: string[] = [];
  const t = text.toUpperCase();
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (c === '<') {
      const m = /^<([A-Z]{2})>/.exec(t.slice(i));
      if (m && PROSIGNS[m[1]]) { out.push(PROSIGNS[m[1]]); i += m[0].length - 1; continue; }
    }
    if (c === ' ' || c === '\n' || c === '\t') { if (out[out.length - 1] !== '') out.push(''); continue; }
    const code = MORSE[c];
    if (code) out.push(code);
  }
  return out;
}

/** The character a code stands for ("*" when it is no known character). */
export function morseToText(code: string): string { return DECODE[code] ?? '*'; }

export const CW_DEFAULT_WPM = 20;
export const CW_DEFAULT_HZ = 700;
export const dotMs = (wpm: number) => 1200 / wpm;

/** The tone and the speed. */
export interface CwParams { centerHz: number; wpm: number }

// ---------------------------------------------------------------- transmit

/** Text to keyed tone. The phase runs on between calls, so pieces join without a click. */
export class CwModulator {
  private phase = 0;
  /** a word gap was the last thing sent (or nothing was sent yet): another space adds nothing */
  private spaced = true;
  constructor(private p: CwParams, private rate = 48000, private level = 0.5) {}

  /** Changes tone, speed or level, from the next character on. */
  set(p: Partial<CwParams> & { level?: number }) {
    if (p.centerHz !== undefined) this.p.centerHz = p.centerHz;
    if (p.wpm !== undefined) this.p.wpm = p.wpm;
    if (p.level !== undefined) this.level = p.level;
  }

  /** The speed in words a minute. */
  get wpm() { return this.p.wpm; }
  /** samples in one dot */
  private get dot() { return Math.round((this.rate * dotMs(this.p.wpm)) / 1000); }

  /** Key-down tone for `dots` dots, with 5 ms raised-cosine edges (shorter at very high speed). */
  private tone(dots: number): Float32Array {
    const n = this.dot * dots;
    const ramp = Math.min(Math.round(this.rate * 0.005), Math.floor(this.dot / 3));
    const w = new Float32Array(n);
    const step = (2 * Math.PI * this.p.centerHz) / this.rate;
    for (let i = 0; i < n; i++) {
      let a = 1;
      if (i < ramp) a = 0.5 - 0.5 * Math.cos((Math.PI * i) / ramp);
      else if (i >= n - ramp) a = 0.5 - 0.5 * Math.cos((Math.PI * (n - 1 - i)) / ramp);
      w[i] = this.level * a * Math.sin(this.phase);
      this.phase += step;
    }
    this.phase %= 2 * Math.PI;
    return w;
  }

  /** Key up for `dots` dots. */
  private gap(dots: number) { return new Float32Array(this.dot * dots); }

  /** The text keyed: each character followed by a 3-dot gap, a space adds 4 more (7 in all). Text may
   * come a character at a time: a space on its own still makes the word gap. */
  text(t: string): Float32Array {
    const parts: Float32Array[] = [];
    for (const code of textToMorse(t)) {
      if (code === '') {
        if (!this.spaced) parts.push(this.gap(4));
        this.spaced = true;
        continue;
      }
      this.spaced = false;
      [...code].forEach((el, i) => {
        if (i) parts.push(this.gap(1));
        parts.push(this.tone(el === '-' ? 3 : 1));
      });
      parts.push(this.gap(3));
    }
    return concat(parts);
  }

  /** Key up for this long (the transmitter stays on, sending nothing). */
  silence(ms: number) { return new Float32Array(Math.round((this.rate * ms) / 1000)); }
}

/** Joins pieces of audio into one. */
function concat(parts: Float32Array[]) {
  const out = new Float32Array(parts.reduce((n, a) => n + a.length, 0));
  let k = 0;
  for (const a of parts) { out.set(a, k); k += a.length; }
  return out;
}

// ---------------------------------------------------------------- receive

/** Receiver settings. */
export interface CwDemodOptions extends CwParams {
  /** 0..1, characters less clear than this are not printed */
  squelch: number;
}

/** envelope every 2 ms */
const STEP_MS = 2;
/** no keying for the first 200 ms, while the noise level settles */
const WARMUP_MS = 200;

/** Audio at 12 kHz to text; see "Receive" at the top of this file. */
export class CwDemodulator {
  /** 0..1, how far the signal stands above the noise */
  quality = 0;
  private o: CwDemodOptions;
  private ph = 0;
  private win = 0;
  private ri: Float64Array = new Float64Array(1);
  private rq: Float64Array = new Float64Array(1);
  private si = 0;
  private sq = 0;
  private k = 0;
  private filled = 0;
  private step = 0;
  private sinceStep = 0;
  private t = 0;
  private noise = -1;
  private sig = 0;
  private down = false;
  private since = 0;
  private prevUpSince = 0;
  private prevDownSince = 0;
  private pattern = '';
  private printed = false;
  private spaced = true;
  private dot: number;

  /** `onChar` gets each character with its quality, 0 to 1. */
  constructor(o: CwDemodOptions, private onChar: (ch: string, quality: number) => void, private rate = 12000) {
    this.o = { ...o };
    this.dot = dotMs(o.wpm);
    this.setup();
  }

  /** the speed the decoder has measured, WPM */
  get wpm() { return Math.round(1200 / this.dot); }
  /** a character has been decoded since the tone was last moved, so `wpm` is measured, not the setting */
  heard = false;

  /** Changes settings while running. A new speed starts the dot length over; a new tone forgets the old signal. */
  set(p: Partial<CwDemodOptions>) {
    const speed = p.wpm !== undefined && p.wpm !== this.o.wpm;
    if (p.centerHz !== undefined && p.centerHz !== this.o.centerHz) this.heard = false;
    this.o = { ...this.o, ...p };
    if (speed) { this.dot = dotMs(this.o.wpm); this.setup(); }
  }

  /** filter length: a third of a dot at the set speed */
  private setup() {
    this.win = Math.max(24, Math.round((this.rate * dotMs(this.o.wpm)) / 3000));
    this.ri = new Float64Array(this.win);
    this.rq = new Float64Array(this.win);
    this.si = 0; this.sq = 0; this.k = 0; this.filled = 0;
    this.step = Math.round((this.rate * STEP_MS) / 1000);
  }

  /** Takes audio, mixes the tone down to 0 Hz and hands the averaged envelope on every 2 ms. */
  push(samples: Int16Array | Float32Array) {
    const scale = samples instanceof Int16Array ? 1 / 32768 : 1;
    const w = (2 * Math.PI * this.o.centerHz) / this.rate;
    for (let n = 0; n < samples.length; n++) {
      const x = samples[n] * scale;
      const i = x * Math.cos(this.ph), q = -x * Math.sin(this.ph);
      this.ph += w;
      if (this.ph > 2 * Math.PI) this.ph -= 2 * Math.PI;
      this.si += i - this.ri[this.k]; this.sq += q - this.rq[this.k];
      this.ri[this.k] = i; this.rq[this.k] = q;
      this.k = (this.k + 1) % this.win;
      if (this.filled < this.win) this.filled++;
      if (++this.sinceStep >= this.step) {
        this.sinceStep = 0;
        this.envelope(Math.hypot(this.si, this.sq) / this.win);
      }
    }
  }

  /** One envelope value: follows noise and signal levels, and decides key down or up. */
  private envelope(e: number) {
    this.t += STEP_MS;
    if (this.filled < this.win) return;
    if (this.noise < 0) { this.noise = e; return; }
    if (this.t < WARMUP_MS) { this.noise += (e - this.noise) * 0.1; return; }
    // the signal is taken to stand at least 3 times above the noise, so noise alone rarely keys
    const sig = Math.max(this.sig, 3 * this.noise);
    const span = sig - this.noise;
    if (!this.down && e > this.noise + 0.6 * span) this.keyDown();
    else if (this.down && e < this.noise + 0.4 * span) this.keyUp();
    if (this.down) this.sig += (e - this.sig) * 0.08;
    else {
      this.noise += (e - this.noise) * (STEP_MS / 300);
      this.sig *= Math.exp(-STEP_MS / 4000);
      this.idle();
    }
    this.quality = Math.max(0, Math.min(1, (Math.max(this.sig, this.noise) / Math.max(this.noise, 1e-9) - 2) / 6));
  }

  /** The key went down: the gap before it may have ended a character or a word. */
  private keyDown() {
    const gap = this.t - this.since;
    // a gap far shorter than a dot is a flicker in the middle of a mark: carry on with that mark
    if (gap < 0.3 * this.dot && this.pattern) {
      this.pattern = this.pattern.slice(0, -1);
      this.down = true;
      this.since = this.prevDownSince;
      return;
    }
    this.prevUpSince = this.since;
    this.down = true;
    this.since = this.t;
    this.prevDownSince = this.t;
  }

  /** The key went up: the mark was a dot or a dash, and corrects the dot length. */
  private keyUp() {
    const mark = this.t - this.since;
    this.down = false;
    // a flicker of noise, far shorter than a dot: as if the key never went down
    if (mark < 0.3 * this.dot) { this.since = this.prevUpSince; return; }
    this.since = this.t;
    if (mark > 10 * this.dot) return;               // a long carrier (tuning): no character
    const dash = mark >= 2 * this.dot;
    this.pattern += dash ? '-' : '.';
    // follow the sender's speed (5 to 60 WPM)
    this.dot += ((dash ? mark / 3 : mark) - this.dot) * 0.2;
    this.dot = Math.min(240, Math.max(20, this.dot));
  }

  /** key up: end the character after 2 dots, the word after 5 */
  private idle() {
    const gap = this.t - this.since;
    if (this.pattern && gap > 2 * this.dot) {
      const ok = this.quality >= this.o.squelch;
      if (ok && this.pattern.length <= 8) { this.heard = true; this.onChar(morseToText(this.pattern), this.quality); }
      this.printed = ok;
      this.spaced = false;
      this.pattern = '';
    }
    if (!this.spaced && !this.pattern && gap > 5 * this.dot) {
      if (this.printed) this.onChar(' ', this.quality);
      this.spaced = true;
    }
  }
}
