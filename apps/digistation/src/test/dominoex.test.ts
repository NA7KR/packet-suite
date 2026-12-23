/**
 * File Name dominoex.test.ts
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
 * Part of : Tests – npm test
 * Purpose : Tests the DominoEX modem.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DOMINO_SPEEDS, DominoDemodulator, DominoModulator, dominoDecode, dominoNibbles, dominoShape } from '../main/dominoex';
import { DOMINO_BW_HZ, DOMINO_KEYBOARD_SPEEDS } from '../shared/types';

const TEXT = 'CQ CQ de K1ABC K1ABC pse k\nUR RST 599 - Name Kevin, QTH Salem OR 73! [test] 100%\n';
const SHORT = 'CQ DE K1ABC 73\n';

/** Random numbers that are the same at every run. */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}
function gauss(r: () => number) { return Math.sqrt(-2 * Math.log(r() + 1e-12)) * Math.cos(2 * Math.PI * r()); }
/** Pieces of audio as one. */
function join(parts: Float32Array[]) {
  const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
  let k = 0; for (const p of parts) { out.set(p, k); k += p.length; }
  return out;
}
/** Adds noise for this signal-to-noise ratio. */
function addNoise(x: Float32Array, snrDb: number, seed = 1) {
  // SNR in 3 kHz: signal power 0.125, noise spread over 6 kHz
  const r = rng(seed), sigma = Math.sqrt((0.125 / 10 ** (snrDb / 10)) * 2);
  for (let i = 0; i < x.length; i++) x[i] += sigma * gauss(r);
  return x;
}
/** our transmitter as the engine sends it, at 12 kHz */
function signal(text: string, o: { speed?: string; centerHz?: number; lead?: number; snrDb?: number; seed?: number } = {}) {
  const m = new DominoModulator({ speed: o.speed ?? 'DOM16', centerHz: o.centerHz ?? 1500 }, 12000, 0.5);
  const x = join([new Float32Array(o.lead ?? 2000), m.preamble(), m.text(text), m.postamble(), new Float32Array(9000)]);
  return o.snrDb === undefined ? x : addNoise(x, o.snrDb, o.seed);
}
/** Runs audio through the receiver in pieces, as the sound card gives it. */
function decode(x: Float32Array, o: { speed?: string; centerHz?: number; squelch?: number } = {}) {
  let text = '';
  const d = new DominoDemodulator({ speed: o.speed ?? 'DOM16', centerHz: o.centerHz ?? 1500, squelch: o.squelch ?? 0 }, ch => { text += ch; });
  for (let i = 0; i < x.length; i += 1000) d.push(x.subarray(i, i + 1000));
  return { text, d };
}
/** the text as it prints: a new line (the CR after STX), then the text (the CRs around EOT print nothing) */
const printed = (t: string) => '\n' + t;
/** copy: the share of the text's characters that came out, in order */
function copy(got: string, want: string) {
  let j = 0, hit = 0;
  for (const c of want) { const k = got.indexOf(c, j); if (k >= 0 && k - j < 4) { hit++; j = k + 1; } }
  return hit / want.length;
}

test('DominoEX varicode: 1 to 3 nibbles, the first with its top bit clear, the rest set; every character decodes back', () => {
  const codes = new Set<number>();
  for (let c = 0; c < 256; c++) {
    for (const sec of [false, true]) {
      const n = dominoNibbles(c, sec);
      assert.ok(n.length >= 1 && n.length <= 3, `${c}`);
      assert.ok(n[0] < 8, `${c}: first nibble ${n[0]}`);
      for (const k of n.slice(1)) assert.ok(k >= 8, `${c}: continuation ${k}`);
      const code = n.reduce((v, k) => (v << 4) | k, 0);
      // fldigi's secondary '{' and '}' share a code (it gives '}'): every other character is its own
      if (!(sec && c === 123)) assert.equal(dominoDecode(code), c + (sec ? 256 : 0), `${c} ${sec}`);
      codes.add(code);
    }
  }
  assert.equal(codes.size, 511);
  // the common letters are one nibble: space, e, t, o, a …
  assert.deepEqual(dominoNibbles(32), [0]);
  assert.deepEqual(dominoNibbles(101), [1]);
  assert.deepEqual(dominoNibbles(13), [2, 13]);
  assert.deepEqual(dominoNibbles(0, true), [6, 15, 9]);
});

test('the screen\'s speed list and band widths match the modem', () => {
  assert.deepEqual([...DOMINO_KEYBOARD_SPEEDS], [...DOMINO_SPEEDS]);
  for (const s of DOMINO_SPEEDS) assert.ok(Math.abs(DOMINO_BW_HZ[s] - dominoShape(s).bw) < 0.1, s);
  assert.equal(dominoShape('DOM16').baud, 15.625);
  assert.equal(dominoShape('DOM16').bw, 281.25);
  assert.equal(dominoShape('DOM-M').baud, 2);
  assert.equal(dominoShape('DOM-M').bw, 36);
});

test('DominoEX Micro, 4, 5, 8, 11, 16, 22, 44, 88: clean signal decodes exactly', () => {
  for (const speed of DOMINO_SPEEDS) {
    const t = speed === 'DOM-M' ? 'CQ K1ABC\n' : speed === 'DOM4' || speed === 'DOM5' ? SHORT : TEXT;
    assert.equal(decode(signal(t, { speed }), { speed }).text, printed(t), speed);
  }
});

test('any timing, and tuned off by up to 3 tones: it still decodes (IFK+ only needs the steps)', () => {
  for (const lead of [0, 1234, 3500, 4100, 7777]) assert.equal(decode(signal(TEXT, { lead })).text, printed(TEXT), `lead ${lead}`);
  for (const off of [-45, -20, 7, 30, 45]) assert.equal(decode(signal(TEXT, { centerHz: 1500 + off })).text, printed(TEXT), `${off} Hz off`);
  assert.equal(decode(signal(TEXT, { speed: 'DOM11', centerHz: 1488 }), { speed: 'DOM11' }).text, printed(TEXT), 'DOM11 12 Hz off');
  assert.equal(decode(signal(TEXT, { speed: 'DOM22', centerHz: 900 }), { speed: 'DOM22', centerHz: 900 }).text, printed(TEXT), 'DOM22 at 900 Hz');
  assert.equal(decode(signal('CQ K1ABC\n', { speed: 'DOM-M', lead: 3000, centerHz: 1503 }), { speed: 'DOM-M' }).text, printed('CQ K1ABC\n'), 'Micro 3000 samples late, 1.5 tones off');
});

// no FEC: copy falls off quickly past these (2 dB weaker, mostly garbled)
test('weak signals: DominoEX 16 copies at -10 dB SNR (3 kHz), 11 at -12 dB, 8 at -10 dB, 4 at -14 dB', () => {
  for (const [speed, snr, seed] of [['DOM16', -10, 1], ['DOM16', -10, 2], ['DOM11', -12, 3], ['DOM8', -10, 4], ['DOM4', -14, 5]] as const) {
    const t = speed === 'DOM4' ? 'CQ DE K1ABC K1ABC PSE K\n' : TEXT;
    const got = decode(signal(t, { speed, snrDb: snr, seed }), { speed }).text;
    assert.ok(copy(got, t) > 0.95, `${speed} ${snr} dB: ${copy(got, t).toFixed(2)} ${JSON.stringify(got)}`);
  }
});

test('noise alone: the squelch keeps the screen clean and the meter low', () => {
  for (const speed of ['DOM16', 'DOM11'] as const) {
    const x = addNoise(new Float32Array(12000 * 20), -100, 9);
    const { text, d } = decode(x, { speed, squelch: 0.5 });
    assert.equal(text, '', speed);
    assert.ok(d.quality < 0.5, `${speed} quality ${d.quality}`);
  }
});

/**
 * fldigi's DominoEX transmitter, written out separately from dominoex.cxx and dominovar.cxx: its own copy of
 * the varicode rows (as the C array), sendchar(): the first nibble, then the ones with bit 3 set;
 * sendsymbol(): tone = (prev + 2 + sym) % 18; sendtone(): f = (tone + 0.5) · spacing + txfreq − bw/2,
 * symlen samples at fldigi's rate, txphase -= increment.
 */
const FLDIGI_PRIMARY: number[][] = [
  [1, 15, 9], [1, 15, 10], [1, 15, 11], [1, 15, 12], [1, 15, 13], [1, 15, 14], [1, 15, 15], [2, 8, 8],
  [2, 12, 0], [2, 8, 9], [2, 8, 10], [2, 8, 11], [2, 8, 12], [2, 13, 0], [2, 8, 13], [2, 8, 14],
  [2, 8, 15], [2, 9, 8], [2, 9, 9], [2, 9, 10], [2, 9, 11], [2, 9, 12], [2, 9, 13], [2, 9, 14],
  [2, 9, 15], [2, 10, 8], [2, 10, 9], [2, 10, 10], [2, 10, 11], [2, 10, 12], [2, 10, 13], [2, 10, 14],
  [0, 0, 0], [7, 11, 0], [0, 8, 14], [0, 10, 11], [0, 9, 10], [0, 9, 9], [0, 8, 15], [7, 10, 0],
  [0, 8, 12], [0, 8, 11], [0, 9, 13], [0, 8, 8], [2, 11, 0], [7, 14, 0], [7, 13, 0], [0, 8, 9],
  [3, 15, 0], [4, 10, 0], [4, 15, 0], [5, 9, 0], [6, 8, 0], [5, 12, 0], [5, 14, 0], [6, 12, 0],
  [6, 11, 0], [6, 14, 0], [0, 8, 10], [0, 8, 13], [0, 10, 8], [7, 15, 0], [0, 9, 15], [7, 12, 0],
  [0, 9, 8], [3, 9, 0], [4, 14, 0], [3, 12, 0], [3, 14, 0], [3, 8, 0], [4, 12, 0], [5, 8, 0],
  [5, 10, 0], [3, 10, 0], [7, 8, 0], [6, 10, 0], [4, 11, 0], [4, 8, 0], [4, 13, 0], [3, 11, 0],
  [4, 9, 0], [6, 15, 0], [3, 13, 0], [2, 15, 0], [2, 14, 0], [5, 11, 0], [6, 13, 0], [5, 13, 0],
  [5, 15, 0], [6, 9, 0], [7, 9, 0], [0, 10, 14], [0, 10, 9], [0, 10, 15], [0, 10, 10], [0, 9, 12],
  [0, 9, 11], [4, 0, 0], [1, 11, 0], [0, 12, 0], [0, 11, 0], [1, 0, 0], [0, 15, 0], [1, 9, 0],
  [0, 10, 0], [5, 0, 0], [2, 10, 0], [1, 14, 0], [0, 9, 0], [0, 14, 0], [6, 0, 0], [3, 0, 0],
  [1, 8, 0], [2, 8, 0], [7, 0, 0], [0, 8, 0], [2, 0, 0], [0, 13, 0], [1, 13, 0], [1, 12, 0],
  [1, 15, 0], [1, 10, 0], [2, 9, 0], [0, 10, 12], [0, 9, 14], [0, 10, 13], [0, 11, 8], [2, 10, 15],
];
const FLDIGI_SECONDARY_NUL = [6, 15, 9];

/** fldigi's DominoEX transmitter, written again from its source to check ours against. */
function fldigiDominoEx(o: { rate: number; symlen: number; doublespaced: number; txfreq: number; micro?: boolean }, text: string) {
  const NUMTONES = 18, tonespacing = (o.rate * o.doublespaced) / o.symlen, bandwidth = NUMTONES * tonespacing;
  let txprevtone = 0, txphase = 0;
  const out: number[] = [];
  /** One tone. */
  const sendtone = (tone: number) => {
    const f = (tone + 0.5) * tonespacing + o.txfreq - bandwidth / 2;
    const phaseincr = (2 * Math.PI * f) / o.rate;
    for (let i = 0; i < o.symlen; i++) { out.push(0.5 * Math.cos(txphase)); txphase -= phaseincr; if (txphase < 0) txphase += 2 * Math.PI; }
  };
  const sendsymbol = (sym: number) => { const tone = (txprevtone + 2 + sym) % NUMTONES; txprevtone = tone; sendtone(tone); };
  /** A character's symbols. */
  const sendcode = (code: number[]) => {
    sendsymbol(code[0]);
    for (let sym = 1; sym < 3; sym++) { if (code[sym] & 0x8) sendsymbol(code[sym]); else break; }
  };
  const sendchar = (c: number) => sendcode(FLDIGI_PRIMARY[c]);
  const sendidle = () => sendcode(FLDIGI_SECONDARY_NUL);
  // tx_process(): PREAMBLE, START, DATA, END, FLUSH
  sendidle();
  sendchar(13); if (!o.micro) { sendchar(2); sendchar(13); }
  for (const ch of text) sendchar(ch.charCodeAt(0));
  sendchar(13); if (!o.micro) { sendchar(4); sendchar(13); }
  for (let i = 0; i < 4; i++) sendidle();
  return Float32Array.from(out);
}
/** The audio at another sample rate. */
function resample(x: Float32Array, from: number, to: number, tail: number) {
  const k = from / to, y = new Float32Array(Math.floor(x.length / k) + tail);
  for (let i = 0; i < x.length / k - 2; i++) { const t = i * k, j = Math.floor(t), a = t - j; y[i] = x[j] * (1 - a) + x[j + 1] * a; }
  return y;
}

test('reads fldigi\'s DominoEX transmitter (written out from dominoex.cxx at its own rate), and ours sends the same', () => {
  const msg = 'CQ DE K1ABC FLDIGI DOMINOEX 0123';
  for (const [speed, rate, symlen, ds, f0] of [['DOM11', 11025, 1024, 1, 1400], ['DOM16', 8000, 512, 1, 1600], ['DOM8', 8000, 1024, 2, 1100], ['DOM44', 11025, 256, 2, 1500], ['DOM88', 11025, 128, 1, 1500]] as const) {
    const fl = fldigiDominoEx({ rate, symlen, doublespaced: ds, txfreq: f0 }, msg);
    // fldigi sends a single idle first: start the audio with a little silence and the receiver settles on its CR STX CR
    const x = resample(join([new Float32Array(500), fl]), rate, 12000, 24000);
    assert.equal(decode(x, { speed, centerHz: f0 }).text, '\n' + msg, `${speed} from fldigi`);
    // ours at fldigi's rate, with fldigi's one idle at the start, is the same audio
    const ours = new DominoModulator({ speed, centerHz: f0 }, rate, 0.5);
    const w = join([ours.preamble(1), ours.text(msg), ours.postamble()]);
    assert.equal(w.length, fl.length, `${speed} length`);
    let diff = 0;
    for (let i = 0; i < fl.length - 200; i++) diff = Math.max(diff, Math.abs(w[i] - fl[i]));
    assert.ok(diff < 0.01, `${speed}: largest difference ${diff}`);
  }
  // Micro: no STX / EOT, 4000 samples a symbol at 8 kHz
  const fl = fldigiDominoEx({ rate: 8000, symlen: 4000, doublespaced: 1, txfreq: 1000, micro: true }, 'K1ABC');
  const ours = new DominoModulator({ speed: 'DOM-M', centerHz: 1000 }, 8000, 0.5);
  const w = join([ours.preamble(1), ours.text('K1ABC'), ours.postamble()]);
  assert.equal(w.length, fl.length, 'Micro length');
  let diff = 0;
  for (let i = 0; i < fl.length - 200; i++) diff = Math.max(diff, Math.abs(w[i] - fl[i]));
  assert.ok(diff < 0.01, `Micro: largest difference ${diff}`);
});

test('engine: DominoEX 11 keys up, sends, echoes, keys down after <RX>, and decodes', async () => {
  const { RttyEngine, RTTY_DEFAULTS } = await import('../main/rttyengine');
  const chunks: Float32Array[] = [];
  const ptt: boolean[] = [];
  const settings = { ...RTTY_DEFAULTS, mode: 'DOMINO' as const, dominoSpeed: 'DOM11', dominoHz: 1300 };
  const eng = new RttyEngine({
    settings: () => settings, audioStart: () => undefined, audioStop: () => undefined,
    stream: w => { chunks.push(w); }, streamStop: () => undefined, txLevel: () => 0.4,
    ptt: async on => { ptt.push(on); }, setSideband: async () => undefined,
  });
  let echo = '';
  eng.on('sent', (t: string) => { echo += t; });
  const ended = new Promise(r => eng.once('tx-end', r));
  await eng.start();
  await eng.send('<TX>CQ DE N0CALL\n<RX>');
  await ended;
  assert.deepEqual(ptt, [true, false]);
  assert.equal(echo, 'CQ DE N0CALL\n');
  const all = join(chunks);
  const x = new Float32Array(Math.floor(all.length / 4) + 9000);
  for (let i = 0; i < all.length / 4 - 1; i++) x[i] = (all[4 * i] + all[4 * i + 1] + all[4 * i + 2] + all[4 * i + 3]) / 4;
  // CR LF prints one new line; the idles and the end's CR EOT CR print nothing
  assert.equal(decode(x, { speed: 'DOM11', centerHz: 1300 }).text, '\nCQ DE N0CALL\n');
  eng.stop();
});
