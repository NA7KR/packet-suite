/**
 * File Name mt63.test.ts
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
 * Purpose : Tests the MT63 modem.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MT63_FFT, MT63_SHAPE, MT63_SPEEDS, Mt63Decoder, Mt63Demodulator, Mt63Encoder, Mt63Modulator, Mt63Tx, mt63DefaultHz, mt63Layout, mt63Random, mt63Shape } from '../main/mt63';
import { MT63_KEYBOARD_SPEEDS } from '../shared/types';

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
/** noise for an SNR in 3 kHz (the signal's average power over the noise power in 3 kHz; noise fills 6 kHz) */
function addNoise(x: Float32Array, snrDb: number, seed = 1) {
  let pw = 0, n = 0;
  for (const v of x) if (v !== 0) { pw += v * v; n++; }
  const r = rng(seed), sigma = Math.sqrt(((pw / n) / 10 ** (snrDb / 10)) * 2);
  for (let i = 0; i < x.length; i++) x[i] += sigma * gauss(r);
  return x;
}
/** our transmitter as the engine sends it (here straight at 12 kHz) */
function signal(text: string, o: { speed?: string; centerHz?: number; lead?: number; snrDb?: number; seed?: number } = {}) {
  const speed = o.speed ?? 'MT63-1KS';
  const m = new Mt63Modulator({ speed, centerHz: o.centerHz ?? mt63DefaultHz(speed) }, 12000, 0.5);
  const x = join([new Float32Array(o.lead ?? 3000), m.preamble(), m.text(text), m.postamble()]);
  return o.snrDb === undefined ? x : addNoise(x, o.snrDb, o.seed);
}
/** Runs audio through the receiver in pieces, as the sound card gives it. */
function decode(x: Float32Array, o: { speed?: string; centerHz?: number; squelch?: number } = {}) {
  let text = '', maxQ = 0;
  const speed = o.speed ?? 'MT63-1KS';
  const d = new Mt63Demodulator({ speed, centerHz: o.centerHz ?? mt63DefaultHz(speed), squelch: o.squelch ?? 0 }, ch => { text += ch; });
  for (let i = 0; i < x.length; i += 1200) { d.push(x.subarray(i, i + 1200)); maxQ = Math.max(maxQ, d.quality); }
  // what is still in its pipes, as before we transmit
  d.flush();
  return { text, d, maxQ };
}
/** copy: the share of the text's characters that came out, in order */
function copy(got: string, want: string) {
  let j = 0, hit = 0;
  for (const c of want) { const k = got.indexOf(c, j); if (k >= 0 && k - j < 4) { hit++; j = k + 1; } }
  return hit / want.length;
}

test('the screen\'s MT63 list matches the modem; fldigi\'s places and speeds', () => {
  assert.deepEqual([...MT63_KEYBOARD_SPEEDS], [...MT63_SPEEDS]);
  assert.deepEqual(MT63_SPEEDS.map(s => mt63DefaultHz(s)), [750, 750, 1000, 1000, 1500, 1500]);
  assert.deepEqual(MT63_SPEEDS.map(s => mt63Shape(s).symbolMs), [200, 200, 100, 100, 50, 50]);
  // fldigi's MT63rx/tx Preset: the first carrier's FFT bin
  assert.equal(mt63Layout(1000, 1000).first, 128);
  assert.equal(mt63Layout(750, 500).first, 256);
  assert.equal(mt63Layout(1500, 2000).first, 64);
});

test('fldigi\'s FFT (bit-reversed input, conjugated twiddles) is the plain DFT', () => {
  const N = 512, r = rng(5);
  const xr = Float64Array.from({ length: N }, () => r() - 0.5), xi = Float64Array.from({ length: N }, () => r() - 0.5);
  const br = new Float64Array(N), bi = new Float64Array(N);
  for (let i = 0; i < N; i++) { br[MT63_FFT.bitRev[i]] = xr[i]; bi[MT63_FFT.bitRev[i]] = xi[i]; }
  MT63_FFT.core(br, bi);
  for (const k of [0, 1, 7, 128, 255, 256, 400, 511]) {
    let sr = 0, si = 0;
    for (let n = 0; n < N; n++) { const a = (-2 * Math.PI * k * n) / N; sr += xr[n] * Math.cos(a) - xi[n] * Math.sin(a); si += xr[n] * Math.sin(a) + xi[n] * Math.cos(a); }
    assert.ok(Math.abs(br[k] - sr) < 1e-9 && Math.abs(bi[k] - si) < 1e-9, `bin ${k}`);
  }
});

test('Walsh code and interleave: all 128 characters go through the coder and come back, at each carrier offset', () => {
  for (const [intlv, long] of [[32, false], [64, true]] as const) {
    const patt = Array.from({ length: 64 }, (_, i) => (long ? (i + 1) & 63 : 4 + (i & 3)));
    // whole-carrier shifts of an even number keep each carrier on its own half of the symbol
    for (const shift of [-4, 0, 6]) {
      const enc = new Mt63Encoder(intlv, patt, null);
      const dec = new Mt63Decoder(intlv, patt, 8, 16);
      // 1 … 127 (NUL, 0, is what the decoder gives while it fills)
      const sent = Array.from({ length: 127 }, (_, i) => i + 1);
      const codes = [...sent, 1, 2, 3, ...new Array(intlv + 24).fill(0)];
      const got: number[] = [];
      // the demodulator gives +1 for "no flip" and -1 for a flip
      for (const c of codes) {
        enc.process(c);
        const d = new Float64Array(80);
        for (let i = 0; i < 64; i++) d[i + 8 + shift] = enc.out[i] ? 1 : -1;
        dec.process(d);
        got.push(dec.output);
      }
      const at = got.indexOf(1);
      assert.ok(at > 0, `${intlv}/${shift}: no output`);
      assert.deepEqual(got.slice(at, at + 127), sent, `${intlv}/${shift}`);
    }
  }
});

/**
 * fldigi's MT63 transmitter math, written out separately from mt63base.cxx and dsp.cxx without the FFT tricks:
 * each block of 512 (even carriers, then odd ones) is A·Σ e^{j2π(v + c·n)/512} directly, windowed with the
 * symbol shape and overlapped 100 apart, then each complex sample is spread with the I/Q band filter
 * (dspWinFirI, WinFirQ with the Blackman 3 window), Rate samples apart.
 */
function fldigiTxRef(freq: number, bw: number, bitsPerSymbol: Uint8Array[], shape: Float64Array) {
  const l = mt63Layout(freq, bw), N = 512, D = 100, A = 4 / 64;
  const v = new Array(64).fill(0);
  for (let s = 0, p = 0, i = 0; i < 64; i++) { v[i] = p; s += 1; p = (p + s) & 511; }
  const corr = Array.from({ length: 64 }, (_, i) => ((200 * l.first) + i * ((200 * 4) & 511)) & 511);
  const ovR = new Float64Array(N), ovI = new Float64Array(N);
  const baseR: number[] = [], baseI: number[] = [];
  for (const bits of bitsPerSymbol) {
    for (let i = 0; i < 64; i++) v[i] = (v[i] + corr[i] + (bits[i] ? 0 : 256)) & 511;
    for (let b = 0; b < 2; b++) {
      const xr = new Float64Array(N), xi = new Float64Array(N);
      for (let i = b; i < 64; i += 2) {
        const c = l.first + 4 * i;
        for (let n = 0; n < N; n++) { const a = (2 * Math.PI * ((v[i] + c * n) % N)) / N; xr[n] += A * Math.cos(a); xi[n] += A * Math.sin(a); }
      }
      for (let n = 0; n < N; n++) { xr[n] *= shape[n]; xi[n] *= shape[n]; }
      for (let n = 0; n < D; n++) { baseR.push(ovR[n] + xr[n]); baseI.push(ovI[n] + xi[n]); }
      for (let n = D; n < N; n++) { ovR[n - D] = (n < N - D ? ovR[n] : 0) + xr[n]; ovI[n - D] = (n < N - D ? ovI[n] : 0) + xi[n]; }
    }
  }
  const hbw = 0.75 * bw, lo = (Math.max(100, freq - hbw) * Math.PI) / 4000, hi = (Math.min(4000, freq + hbw) * Math.PI) / 4000;
  const len = l.aliasLen, SI: number[] = [], SQ: number[] = [];
  for (let i = 0; i < len; i++) {
    const t = i + 1 - len / 2, ph = (2 * Math.PI * t) / len;
    const w = 0.35875 + 0.48829 * Math.cos(ph) + 0.14128 * Math.cos(2 * ph) + 0.01168 * Math.cos(3 * ph);
    SI.push(((t === 0 ? hi - lo : (Math.sin(hi * t) - Math.sin(lo * t)) / t) * w) / Math.PI);
    SQ.push(((t === 0 ? 0 : (Math.cos(hi * t) - Math.cos(lo * t)) / t) * w) / Math.PI);
  }
  const out = new Float64Array(baseR.length * l.decim);
  for (let i = 0; i < baseR.length; i++) for (let r = 0; r < len; r++) {
    const m = i * l.decim + r;
    if (m < out.length) out[m] += baseR[i] * SI[r] + baseI[i] * SQ[r];
  }
  return out;
}

test('our transmitter makes the same 8 kHz audio as fldigi\'s transmitter math (written out from mt63base.cxx)', () => {
  for (const [speed, freq] of [['MT63-1KL', 1000], ['MT63-500S', 900], ['MT63-2KS', 1700]] as const) {
    const sh = mt63Shape(speed);
    const tx = new Mt63Tx(freq, sh.bw, sh.long, mt63Random(9));
    const bits: Uint8Array[] = [], audio: number[] = [];
    for (const c of [0, 0, 65, 66, 67, 10, 13, 0, 32, 126]) { audio.push(...tx.char(c)); bits.push(Uint8Array.from(tx.bits)); }
    const ref = fldigiTxRef(freq, sh.bw, bits, MT63_SHAPE as Float64Array);
    let max = 0, diff = 0;
    for (let i = 0; i < audio.length; i++) { max = Math.max(max, Math.abs(ref[i])); diff = Math.max(diff, Math.abs(ref[i] - audio[i])); }
    assert.ok(max > 0.01, `${speed}: no signal`);
    assert.ok(diff < 1e-9 * Math.max(1, max), `${speed}: differs by ${diff}`);
  }
});
test('the signal: 64 carriers in the band, 1.5 × as wide counts for nearly all the power', () => {
  for (const speed of ['MT63-500S', 'MT63-1KL', 'MT63-2KS']) {
    const sh = mt63Shape(speed), f0 = mt63DefaultHz(speed);
    const m = new Mt63Modulator({ speed, centerHz: f0 }, 12000, 0.5);
    m.preamble();
    const x = m.text('The quick brown fox jumps over the lazy dog 0123456789');
    let inBand = 0, all = 0;
    const N = 4096;
    for (let k = 0; k < N / 2; k++) {
      const f = (k * 12000) / N;
      let re = 0, im = 0;
      for (let n = 0; n < N; n++) { const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * n) / N); re += x[n] * w * Math.cos((2 * Math.PI * k * n) / N); im += x[n] * w * Math.sin((2 * Math.PI * k * n) / N); }
      const p = re * re + im * im;
      all += p;
      if (Math.abs(f - f0) <= 0.75 * sh.bw) inBand += p;
    }
    assert.ok(inBand / all > 0.99, `${speed}: ${(100 * inBand / all).toFixed(2)}% in band`);
    let peak = 0;
    for (const v of x) peak = Math.max(peak, Math.abs(v));
    assert.ok(peak <= 0.55 && peak > 0.3, `${speed}: peak ${peak}`);
  }
});

test('every MT63 speed: a clean signal decodes exactly, no fill junk at the start, nothing lost at the end', () => {
  for (const speed of MT63_SPEEDS) {
    assert.equal(decode(signal(TEXT, { speed }), { speed }).text, TEXT, speed);
  }
});

test('any timing, and tuned off: it still decodes (the receiver finds the carriers)', () => {
  for (const lead of [0, 777, 5555]) assert.equal(decode(signal(SHORT, { lead })).text, SHORT, `lead ${lead}`);
  for (const [speed, off] of [['MT63-1KS', 12], ['MT63-1KS', -12], ['MT63-500S', 6], ['MT63-2KS', -25]] as const) {
    const f0 = mt63DefaultHz(speed);
    assert.equal(decode(signal(SHORT, { speed, centerHz: f0 + off }), { speed, centerHz: f0 }).text, SHORT, `${speed} ${off} Hz off`);
  }
});

test('weak signals (SNR in 3 kHz): MT63-1000 long at -5 dB, 500 at -8 dB, 2000 at -2 dB', () => {
  for (const [speed, snr] of [['MT63-1KL', -5], ['MT63-500S', -8], ['MT63-2KL', -2]] as const) {
    const got = decode(signal(TEXT, { speed, snrDb: snr, seed: 4 }), { speed }).text;
    assert.ok(copy(got, TEXT) >= 0.9, `${speed} at ${snr} dB: ${JSON.stringify(got)}`);
  }
});

test('noise alone: nothing printed even with the squelch open, and the meter stays low', () => {
  for (const speed of ['MT63-1KL', 'MT63-500S', 'MT63-2KS']) {
    const r = rng(11), x = new Float32Array(12000 * 40);
    for (let i = 0; i < x.length; i++) x[i] = 0.1 * gauss(r);
    const { text, maxQ } = decode(x, { speed, squelch: 0 });
    assert.equal(text, '', speed);
    assert.ok(maxQ < 0.1, `${speed}: quality ${maxQ}`);
  }
});

test('engine: MT63-1000 short keys up, sends, echoes, keys down after <RX>, and decodes', async () => {
  const { RttyEngine, RTTY_DEFAULTS } = await import('../main/rttyengine');
  const chunks: Float32Array[] = [];
  const ptt: boolean[] = [];
  const settings = { ...RTTY_DEFAULTS, mode: 'MT63' as const, mt63Speed: 'MT63-1KS', mt63Hz: 1200 };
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
  const x = new Float32Array(Math.floor(all.length / 4));
  for (let i = 0; i < all.length / 4 - 1; i++) x[i] = (all[4 * i] + all[4 * i + 1] + all[4 * i + 2] + all[4 * i + 3]) / 4;
  assert.equal(decode(x, { speed: 'MT63-1KS', centerHz: 1200 }).text, 'CQ DE N0CALL\n');
  eng.stop();
});
