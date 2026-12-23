/**
 * File Name thor.test.ts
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
 * Purpose : Tests the THOR modem.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { THOR_K15, THOR_K15_POLY1, THOR_K15_POLY2, THOR_SPEEDS, ThorDemodulator, ThorModulator, thorShape } from '../main/thor';
import { ConvEncoder, Interleaver, MFSK_VARICODE, SoftViterbi, VariDecoder, variBits } from '../main/mfskcore';
import { THOR_BW_HZ, THOR_KEYBOARD_SPEEDS } from '../shared/types';

const TEXT = 'CQ CQ de K1ABC K1ABC pse k\nUR RST 599 - Name Kevin, QTH Salem OR 73! [test] 100%\n';

/** mulberry32: the narrow bins of the slow speeds show the pattern in a plain LCG's numbers as tones */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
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
  const m = new ThorModulator({ speed: o.speed ?? 'THOR16', centerHz: o.centerHz ?? 1500 }, 12000, 0.5);
  const x = join([new Float32Array(o.lead ?? 2000), m.preamble(), m.text(text), m.postamble(), new Float32Array(9000)]);
  return o.snrDb === undefined ? x : addNoise(x, o.snrDb, o.seed);
}
/** Runs audio through the receiver in pieces, as the sound card gives it. */
function decode(x: Float32Array, o: { speed?: string; centerHz?: number; squelch?: number } = {}) {
  let text = '';
  const d = new ThorDemodulator({ speed: o.speed ?? 'THOR16', centerHz: o.centerHz ?? 1500, squelch: o.squelch ?? 0 }, ch => { text += ch; });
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

test('MFSK varicode: 256 different codes, each starts with 1 and ends with 00, and no 001 inside (so 001 ends a character)', () => {
  assert.equal(new Set(MFSK_VARICODE).size, 256);
  for (let c = 0; c < 256; c++) {
    const b = variBits(c).join('');
    assert.match(b, /^1.*00$/, String(c));
    assert.equal((b + '1').indexOf('001'), b.length - 2, `${c}: ${b}`);
    const dec = new VariDecoder();
    let got: number | null = null;
    // the decoder starts as if it had seen a code's first 1 (it always is), as fldigi's does
    for (const bit of [...variBits(c).slice(1), 1]) got = dec.bit(bit) ?? got;
    assert.equal(got, c);
  }
});

test('K=7 code and interleaver: Viterbi gives back the bits through fldigi\'s interleaver, and corrects errors', () => {
  const r = rng(5);
  const bits = Array.from({ length: 400 }, () => (r() < 0.5 ? 1 : 0));
  const enc = new ConvEncoder();
  const tx = new Interleaver(4, 10, true), rx = new Interleaver(4, 10, false);
  const vit = new SoftViterbi();
  const coded: number[] = [];
  for (const b of [...bits, ...new Array(200).fill(0)]) { const d = enc.encode(b); coded.push(d & 1, (d >> 1) & 1); }
  const out: number[] = [];
  let pair: number[] = [];
  for (let i = 0; i + 4 <= coded.length; i += 4) {
    let v = 0; for (let k = 0; k < 4; k++) v = (v << 1) | coded[i + k];
    v = tx.bits(v);
    const sy: number[] = [0, 1, 2, 3].map(k => ((v >> (3 - k)) & 1 ? 255 : 0));
    if (i % 48 === 0) sy[1] = 255 - sy[1];           // a wrong bit now and then
    rx.symbols(sy);
    for (const s of sy) { pair.push(s); if (pair.length === 2) { const b = vit.decode(pair[0], pair[1]); pair = []; if (b >= 0) out.push(b); } }
  }
  // the interleaver delays 4 × 3 × 10 symbol bits = 60 decoded bits, the Viterbi 44 more
  const lag = out.findIndex((_, i) => bits.slice(0, 60).every((b, k) => out[i + k] === b));
  assert.ok(lag >= 0, 'bits found');
  assert.deepEqual(out.slice(lag, lag + bits.length), bits);
});

test('the screen\'s speed list and band widths match the modem', () => {
  assert.deepEqual([...THOR_KEYBOARD_SPEEDS], [...THOR_SPEEDS]);
  for (const s of THOR_SPEEDS) assert.ok(Math.abs(THOR_BW_HZ[s] - thorShape(s).bw) < 0.1, s);
  assert.equal(thorShape('THOR16').baud, 15.625);
  assert.equal(thorShape('THOR16').bw, 281.25);
});

test('THOR Micro … THOR100: clean signal decodes exactly', () => {
  for (const speed of THOR_SPEEDS) {
    const t = speed === 'THOR-M' ? 'CQ K1ABC' : speed === 'THOR4' || speed === 'THOR5' || speed === 'THOR8' ? 'CQ DE K1ABC 73\n' : TEXT;
    assert.equal(decode(signal(t, { speed }), { speed }).text, printed(t), speed);
  }
});

test('any timing, and tuned off by up to 3 tones: it still decodes (IFK+ only needs the steps)', () => {
  for (const lead of [0, 1234, 3500, 4100]) assert.equal(decode(signal(TEXT, { lead })).text, printed(TEXT), `lead ${lead}`);
  for (const off of [-45, -20, 7, 30, 45]) assert.equal(decode(signal(TEXT, { centerHz: 1500 + off })).text, printed(TEXT), `${off} Hz off`);
  assert.equal(decode(signal(TEXT, { speed: 'THOR22', centerHz: 900 }), { speed: 'THOR22', centerHz: 900 }).text, printed(TEXT), 'THOR22 at 900 Hz');
});

// copy falls off quickly past these: about 1 dB weaker, THOR16 copies 0-90 %, 2 dB weaker almost nothing
// (THOR16 was -12 with the plain LCG noise these tests used before; with mulberry32 noise -12 is at the edge)
test('weak signals: THOR16 copies at -11 dB SNR (3 kHz), THOR22 at -10 dB, THOR8 at -14 dB', () => {
  for (const [speed, snr, seed] of [['THOR16', -11, 1], ['THOR16', -11, 2], ['THOR22', -10, 3], ['THOR8', -14, 4]] as const) {
    const t = speed === 'THOR8' ? 'CQ DE K1ABC K1ABC PSE K\n' : TEXT;
    const got = decode(signal(t, { speed, snrDb: snr, seed }), { speed }).text;
    assert.ok(copy(got, t) > 0.95, `${speed} ${snr} dB: ${copy(got, t).toFixed(2)} ${JSON.stringify(got)}`);
  }
});

test('weak signals, the other speeds: THOR Micro at -19 dB, 25x4 at -9, 50x1 and 50x2 at -5, THOR100 at -2', () => {
  for (const [speed, snr] of [['THOR-M', -19], ['THOR25X4', -9], ['THOR50X1', -5], ['THOR50X2', -5], ['THOR100', -2]] as const) {
    const t = speed === 'THOR-M' ? 'CQ DE K1ABC K' : TEXT;
    for (const seed of [1, 2]) {
      const got = decode(signal(t, { speed, snrDb: snr, seed }), { speed }).text;
      assert.ok(copy(got, t) > 0.95, `${speed} ${snr} dB seed ${seed}: ${copy(got, t).toFixed(2)} ${JSON.stringify(got)}`);
    }
  }
});

test('noise alone: the squelch keeps the screen clean and the meter low', () => {
  for (const speed of ['THOR16', 'THOR-M', 'THOR25X4', 'THOR100']) {
    const x = addNoise(new Float32Array(12000 * 20), -100, 9);
    const { text, d } = decode(x, { speed, squelch: 0.5 });
    assert.equal(text, '', speed);
    assert.ok(d.quality < 0.5, `${speed} quality ${d.quality}`);
  }
});

test('reads fldigi\'s THOR16 transmitter (written out from thor.cxx at its own 8 kHz)', () => {
  // fldigi: sendchar → encoder → 4 bits → interleaver → sendsymbol: tone = (prev + 2 + sym) % 18,
  // f = (tone + 0.5) · spacing + txfreq − bw/2, 512 samples at 8 kHz
  const sr = 8000, symlen = 512, spacing = sr / symlen, bw = 18 * spacing, f0 = 1400;
  const enc = new ConvEncoder(), inlv = new Interleaver(4, 10, true);
  let prev = 0, ph = 0, state = 0, reg = 0;
  const out: number[] = [];
  const sendsymbol = (sym: number) => {
    prev = (prev + 2 + sym) % 18;
    const inc = (2 * Math.PI * ((prev + 0.5) * spacing + f0 - bw / 2)) / sr;
    for (let i = 0; i < symlen; i++) { out.push(0.5 * Math.cos(ph)); ph -= inc; if (ph < 0) ph += 2 * Math.PI; }
  };
  const sendchar = (c: number) => {
    for (const b of variBits(c)) {
      const data = enc.encode(b);
      for (let i = 0; i < 2; i++) { reg = (reg << 1) | ((data >> i) & 1); if (++state === 4) { sendsymbol(inlv.bits(reg)); state = 0; reg = 0; } }
    }
  };
  const d0 = enc.encode(0);
  for (let k = 0; k < 1400; k++) for (let i = 0; i < 2; i++) { reg = (reg << 1) | ((d0 >> i) & 1); if (++state === 4) { inlv.bits(reg); state = 0; reg = 0; } }
  for (let j = 0; j < 16; j++) sendsymbol(0);
  sendchar(0); sendchar(13); sendchar(2); sendchar(13);
  for (const ch of 'CQ DE K1ABC FLDIGI THOR16') sendchar(ch.charCodeAt(0));
  sendchar(13); sendchar(4); sendchar(13);
  for (let i = 0; i < 4; i++) sendchar(0);
  // 8 kHz → 12 kHz
  // fldigi ends with only 4 NULs: the receiver needs a little more audio (noise, here silence) to push the end through
  const x = new Float32Array(Math.floor(out.length * 1.5) + 30000);
  for (let i = 0; i < out.length * 1.5 - 2; i++) { const t = i / 1.5, k = Math.floor(t), a = t - k; x[i] = out[k] * (1 - a) + out[k + 1] * a; }
  assert.equal(decode(x, { centerHz: f0 }).text, '\nCQ DE K1ABC FLDIGI THOR16');
  // and ours sends the same tones: compare with our modulator at 8 kHz
  const ours = new ThorModulator({ speed: 'THOR16', centerHz: f0 }, 8000, 0.5);
  const w = join([ours.preamble(), ours.text('CQ DE K1ABC FLDIGI THOR16'), ours.postamble()]);
  let diff = 0;
  for (let i = 0; i < out.length - 1000; i++) diff = Math.max(diff, Math.abs(w[i] - out[i]));
  assert.ok(diff < 0.01, `largest difference ${diff}`);
});

test('reads fldigi\'s THOR Micro, 25x4 and 100 (written out from thor.cxx: interleaver depth 4 and 50, the K = 15 code, Micro without STX and EOT), and sends the same', () => {
  for (const [speed, symlen, spaced, depth, flush, text] of [['THOR-M', 4000, 1, 4, 4, 'CQ K1ABC'], ['THOR25X4', 320, 4, 50, 40, 'CQ DE K1ABC THOR25X4'], ['THOR100', 80, 1, 50, 40, 'CQ DE K1ABC FLDIGI THOR100']] as const) {
    const sr = 8000, spacing = (sr / symlen) * spaced, bw = 18 * spacing, f0 = 1500;
    const k15 = depth === 50, micro = speed === 'THOR-M';
    const enc = k15 ? new ConvEncoder(THOR_K15, THOR_K15_POLY1, THOR_K15_POLY2) : new ConvEncoder(), inlv = new Interleaver(4, depth, true);
    let prev = 0, ph = 0, state = 0, reg = 0;
    const out: number[] = [];
    const sendsymbol = (sym: number) => {
      prev = (prev + 2 + sym) % 18;
      const inc = (2 * Math.PI * ((prev + 0.5) * spacing + f0 - bw / 2)) / sr;
      for (let i = 0; i < symlen; i++) { out.push(0.5 * Math.cos(ph)); ph -= inc; if (ph < 0) ph += 2 * Math.PI; }
    };
    const sendchar = (c: number) => {
      for (const b of variBits(c)) {
        const data = enc.encode(b);
        for (let i = 0; i < 2; i++) { reg = (reg << 1) | ((data >> i) & 1); if (++state === 4) { sendsymbol(inlv.bits(reg)); state = 0; reg = 0; } }
      }
    };
    const d0 = enc.encode(0);
    for (let k = 0; k < 1400; k++) for (let i = 0; i < 2; i++) { reg = (reg << 1) | ((d0 >> i) & 1); if (++state === 4) { inlv.bits(reg); state = 0; reg = 0; } }
    for (let j = 0; j < 16; j++) sendsymbol(0);
    sendchar(0); sendchar(13); if (!micro) { sendchar(2); sendchar(13); }
    for (const ch of text) sendchar(ch.charCodeAt(0));
    sendchar(13); if (!micro) { sendchar(4); sendchar(13); }
    for (let i = 0; i < flush; i++) sendchar(0);
    const x = new Float32Array(Math.floor(out.length * 1.5) + 12 * symlen * 30);
    for (let i = 0; i < out.length * 1.5 - 2; i++) { const t = i / 1.5, k = Math.floor(t), a = t - k; x[i] = out[k] * (1 - a) + out[k + 1] * a; }
    assert.equal(decode(x, { speed, centerHz: f0 }).text, `\n${text}`, speed);
    const ours = new ThorModulator({ speed, centerHz: f0 }, 8000, 0.5);
    const w = join([ours.preamble(), ours.text(text), ours.postamble()]);
    let diff = 0;
    for (let i = 0; i < out.length - 2 * symlen; i++) diff = Math.max(diff, Math.abs(w[i] - out[i]));
    assert.ok(diff < 0.01, `${speed}: largest difference ${diff}`);
  }
});

test('engine: THOR16 keys up, sends, echoes, keys down after <RX>, and decodes', async () => {
  const { RttyEngine, RTTY_DEFAULTS } = await import('../main/rttyengine');
  const chunks: Float32Array[] = [];
  const ptt: boolean[] = [];
  const settings = { ...RTTY_DEFAULTS, mode: 'THOR' as const, thorSpeed: 'THOR16', thorHz: 1300 };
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
  // CR LF prints one new line; the idle NULs and the end's CR EOT CR print nothing
  assert.equal(decode(x, { centerHz: 1300 }).text, '\nCQ DE N0CALL\n');
  eng.stop();
});
