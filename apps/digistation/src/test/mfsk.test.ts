/**
 * File Name mfsk.test.ts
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
 * Purpose : Tests the MFSK modem.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MFSK_SPEEDS, MfskDemodulator, MfskModulator, mfskShape } from '../main/mfsk';
import { ConvEncoder, Interleaver, VariDecoder, variBits } from '../main/mfskcore';
import { MFSK_BW_HZ, MFSK_KEYBOARD_SPEEDS } from '../shared/types';

const TEXT = 'CQ CQ de K1ABC K1ABC pse k\nUR RST 599 - Name Bob, QTH Salem OR 73! [test] 100%\n';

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
/** our transmitter as the engine sends it (with an idle in the middle), at 12 kHz */
function signal(text: string, o: { speed?: string; centerHz?: number; lead?: number; snrDb?: number; seed?: number } = {}) {
  const m = new MfskModulator({ speed: o.speed ?? 'MFSK16', centerHz: o.centerHz ?? 1500 }, 12000, 0.5);
  const half = Math.floor(text.length / 2);
  const x = join([new Float32Array(o.lead ?? 2000), m.preamble(), m.text(text.slice(0, half)), m.idle(), m.text(text.slice(half)), m.postamble(), new Float32Array(9000)]);
  return o.snrDb === undefined ? x : addNoise(x, o.snrDb, o.seed);
}
/** Runs audio through the receiver in pieces, as the sound card gives it. */
function decode(x: Float32Array, o: { speed?: string; centerHz?: number; squelch?: number } = {}) {
  let text = '';
  const d = new MfskDemodulator({ speed: o.speed ?? 'MFSK16', centerHz: o.centerHz ?? 1500, squelch: o.squelch ?? 0 }, ch => { text += ch; });
  for (let i = 0; i < x.length; i += 1000) d.push(x.subarray(i, i + 1000));
  return { text, d };
}
const printed = (t: string) => '\n' + t;

test('the screen\'s speed list and band widths match the modem', () => {
  assert.deepEqual([...MFSK_KEYBOARD_SPEEDS], [...MFSK_SPEEDS]);
  for (const s of MFSK_SPEEDS) assert.equal(MFSK_BW_HZ[s], mfskShape(s).bw + mfskShape(s).spacing);
  assert.equal(mfskShape('MFSK16').baud, 15.625);
  assert.equal(mfskShape('MFSK32').baud, 31.25);
  // fldigi's shapes: tones, bits per symbol, interleaver depth
  const shape = (sp: string) => { const s = mfskShape(sp); return [s.baud, s.tones, s.bits, s.depth]; };
  assert.deepEqual(shape('MFSK4'), [3.90625, 32, 5, 5]);
  assert.deepEqual(shape('MFSK8'), [7.8125, 32, 5, 5]);
  assert.deepEqual(shape('MFSK11'), [11025 / 1024, 16, 4, 10]);
  assert.deepEqual(shape('MFSK22'), [11025 / 512, 16, 4, 10]);
  assert.deepEqual(shape('MFSK31'), [31.25, 8, 3, 10]);
  assert.deepEqual(shape('MFSK64'), [62.5, 16, 4, 10]);
  assert.deepEqual(shape('MFSK128'), [125, 16, 4, 20]);
  assert.deepEqual(shape('MFSK64L'), [62.5, 16, 4, 400]);
  assert.deepEqual(shape('MFSK128L'), [125, 16, 4, 800]);
});

test('varicode decoder: fldigi\'s idle (a 1 and 32 zero bits) prints nothing', () => {
  const v = new VariDecoder();
  const out: number[] = [];
  // the decoder starts as if it had seen a code's first 1, as fldigi's does
  for (const b of [...variBits(65).slice(1), ...variBits(0), 1, ...new Array(32).fill(0), ...variBits(66), ...variBits(32)]) {
    const c = v.bit(b);
    if (c !== null && c > 0) out.push(c);
  }
  assert.deepEqual(out, [65, 66]);
});

test('MFSK4 … MFSK128: clean signal decodes exactly, idle in the middle and the silence after print nothing', () => {
  for (const speed of MFSK_SPEEDS) assert.equal(decode(signal(TEXT, { speed }), { speed }).text, printed(TEXT), speed);
});

test('any start time, and tuned off by up to 2½ tones: the receiver finds the tones', () => {
  for (const lead of [0, 333, 700]) assert.equal(decode(signal(TEXT, { lead })).text, printed(TEXT), `lead ${lead}`);
  for (const off of [-40, -7, 7, 20, 40]) {
    const r = decode(signal(TEXT, { centerHz: 1500 + off }));
    assert.equal(r.text, printed(TEXT), `MFSK16 ${off} Hz`);
    assert.ok(Math.abs(r.d.centerHz - (1500 + off)) < 4, `found ${r.d.centerHz}`);
  }
  assert.equal(decode(signal(TEXT, { speed: 'MFSK32', centerHz: 1580 }), { speed: 'MFSK32' }).text, printed(TEXT), 'MFSK32 +80 Hz');
  for (const [speed, off, lead] of [['MFSK4', 8, 777], ['MFSK8', -15, 100], ['MFSK11', 20, 0], ['MFSK22', -45, 500], ['MFSK31', 60, 333], ['MFSK64', -150, 50], ['MFSK128', 250, 1234]] as const) {
    assert.equal(decode(signal(TEXT, { speed, centerHz: 1500 + off, lead }), { speed }).text, printed(TEXT), `${speed} ${off} Hz lead ${lead}`);
  }
});

/** how much of the text came through: longest common subsequence / its length */
function found(got: string, want: string) {
  const p = new Array(want.length + 1).fill(0);
  for (const c of got) { let d = 0; for (let j = 1; j <= want.length; j++) { const t = p[j]; p[j] = c === want[j - 1] ? d + 1 : Math.max(p[j], p[j - 1]); d = t; } }
  return p[want.length] / want.length;
}

test('weak signals: MFSK16 copies at -12 dB SNR (3 kHz), MFSK32 at -10 dB', () => {
  for (const seed of [1, 2, 3]) {
    assert.equal(decode(signal(TEXT, { snrDb: -12, seed, centerHz: 1505 })).text, printed(TEXT), `MFSK16 seed ${seed}`);
    assert.ok(found(decode(signal(TEXT, { speed: 'MFSK32', snrDb: -10, seed, centerHz: 1510 }), { speed: 'MFSK32' }).text, printed(TEXT)) >= 0.95, `MFSK32 seed ${seed}`);
  }
});

test('weak signals, the other speeds: MFSK4 at -18 dB, MFSK8 and MFSK11 at -14, MFSK22 and MFSK31 at -10, MFSK64 at -6, MFSK128 at -2, MFSK64L at -7, MFSK128L at -4', () => {
  for (const [speed, snrDb] of [['MFSK4', -18], ['MFSK8', -14], ['MFSK11', -14], ['MFSK22', -10], ['MFSK31', -10], ['MFSK64', -6], ['MFSK128', -2], ['MFSK64L', -7], ['MFSK128L', -4]] as const) {
    for (const seed of [1, 2, 3]) {
      const f = found(decode(signal(TEXT, { speed, snrDb, seed }), { speed }).text, printed(TEXT));
      assert.ok(f >= 0.9, `${speed} at ${snrDb} dB seed ${seed}: ${f.toFixed(3)}`);
    }
  }
});

test('MFSK64L and MFSK128L: the long interleave carries the text through 2 s with no signal (MFSK64 and MFSK128 lose some)', () => {
  const dropout = (speed: string) => {
    const m = new MfskModulator({ speed, centerHz: 1500 }, 12000, 0.5);
    const pre = m.preamble(), txt = m.text(TEXT), post = m.postamble();
    const x = join([new Float32Array(2000), pre, txt, post, new Float32Array(9000)]);
    // the signal gone for 2 s from the middle of the text, in noise 10 dB down
    const at = 2000 + pre.length + Math.floor(txt.length / 2);
    x.fill(0, at, at + 24000);
    return decode(addNoise(x, 10, 1), { speed }).text;
  };
  for (const speed of ['MFSK64L', 'MFSK128L']) assert.ok(dropout(speed).endsWith(printed(TEXT)), `${speed}: ${JSON.stringify(dropout(speed))}`);
  for (const speed of ['MFSK64', 'MFSK128']) assert.ok(found(dropout(speed), printed(TEXT)) < 0.9, speed);
});

test('noise alone: the squelch keeps the screen clean and the meter low', () => {
  for (const speed of MFSK_SPEEDS) {
    const { text, d } = decode(addNoise(new Float32Array(12000 * 30), -100, 9), { speed, squelch: 0.5 });
    assert.equal(text, '', speed);
    assert.ok(d.quality < 0.3, `${speed} quality ${d.quality}`);
  }
});

test('reads fldigi\'s MFSK16 transmitter (written out from mfsk.cxx at its own 8 kHz), and sends the same', () => {
  // fldigi: sendchar → encoder → 4 bits → interleaver → sendsymbol: tone = gray(sym),
  // f = txfreq − bandwidth/2 + tone · spacing, 512 samples at 8 kHz, the phase running on
  const sr = 8000, symlen = 512, spacing = sr / symlen, bandwidth = 15 * spacing, f0 = 1400;
  const enc = new ConvEncoder(), inlv = new Interleaver(4, 10, true);
  let ph = 0, state = 0, reg = 0;
  const out: number[] = [];
  const sendsymbol = (sym: number) => {
    const tone = (sym & 15) ^ ((sym & 15) >> 1);
    const inc = (2 * Math.PI * (f0 - bandwidth / 2 + tone * spacing)) / sr;
    for (let i = 0; i < symlen; i++) { out.push(0.5 * Math.cos(ph)); ph -= inc; if (ph < 0) ph += 2 * Math.PI; }
  };
  const sendbit = (b: number, send = true) => {
    const data = enc.encode(b);
    for (let i = 0; i < 2; i++) { reg = (reg << 1) | ((data >> i) & 1); if (++state === 4) { const s = inlv.bits(reg); if (send) sendsymbol(s); state = 0; reg = 0; } }
  };
  const sendchar = (c: number) => { for (const b of variBits(c)) sendbit(b); };
  for (let k = 0; k < 107; k++) sendbit(0, false);              // clearbits
  for (let i = 0; i < 35; i++) sendbit(0);                       // preamble / 3
  sendchar(13); sendchar(2); sendchar(13);
  for (const ch of 'CQ DE K1ABC FLDIGI MFSK16') sendchar(ch.charCodeAt(0));
  sendchar(0); sendbit(1); for (let i = 0; i < 32; i++) sendbit(0);   // sendidle
  for (const ch of ' K') sendchar(ch.charCodeAt(0));
  sendchar(13); sendchar(4); sendchar(13);
  sendbit(1); for (let i = 0; i < 107; i++) sendbit(0);          // flushtx
  const x = new Float32Array(Math.floor(out.length * 1.5) + 9000);
  for (let i = 0; i < out.length * 1.5 - 2; i++) { const t = i / 1.5, k = Math.floor(t), a = t - k; x[i] = out[k] * (1 - a) + out[k + 1] * a; }
  assert.equal(decode(x, { centerHz: f0 }).text, '\nCQ DE K1ABC FLDIGI MFSK16 K');
  // ours sends the same tones (cos and −phase are the same wave): compare at 8 kHz
  const ours = new MfskModulator({ speed: 'MFSK16', centerHz: f0 }, 8000, 0.5);
  const w = join([ours.preamble(), ours.text('CQ DE K1ABC FLDIGI MFSK16'), ours.idle(), ours.text(' K'), ours.postamble()]);
  assert.equal(w.length, out.length);
  let diff = 0;
  for (let i = 0; i < out.length - 1000; i++) diff = Math.max(diff, Math.abs(w[i] - out[i]));
  assert.ok(diff < 0.01, `largest difference ${diff}`);
});

test('reads fldigi\'s transmitter at the other shapes (8 tones of 3 bits, 32 of 5, 11025 Hz, depth 20, the long 400 and 800), and sends the same', () => {
  // as above, with fldigi's numbers for each mode (mfsk.cxx: samplerate, symlen, symbits, depth, numtones, preamble)
  for (const [speed, sr, symlen, bits, depth, tones, pre] of [['MFSK31', 8000, 256, 3, 10, 8, 107], ['MFSK4', 8000, 2048, 5, 5, 32, 107], ['MFSK11', 11025, 1024, 4, 10, 16, 107], ['MFSK128', 8000, 64, 4, 20, 16, 214], ['MFSK64L', 8000, 128, 4, 400, 16, 2500], ['MFSK128L', 8000, 64, 4, 800, 16, 5000]] as const) {
    const spacing = sr / symlen, bandwidth = (tones - 1) * spacing, f0 = 1400;
    const enc = new ConvEncoder(), inlv = new Interleaver(bits, depth, true);
    let ph = 0, state = 0, reg = 0;
    const out: number[] = [];
    const sendsymbol = (sym: number) => {
      const v = sym & (tones - 1), tone = v ^ (v >> 1);
      const inc = (2 * Math.PI * (f0 - bandwidth / 2 + tone * spacing)) / sr;
      for (let i = 0; i < symlen; i++) { out.push(0.5 * Math.cos(ph)); ph -= inc; if (ph < 0) ph += 2 * Math.PI; }
    };
    const sendbit = (b: number, send = true) => {
      const data = enc.encode(b);
      for (let i = 0; i < 2; i++) { reg = (reg << 1) | ((data >> i) & 1); if (++state === bits) { const s = inlv.bits(reg); if (send) sendsymbol(s); state = 0; reg = 0; } }
    };
    const sendchar = (c: number) => { for (const b of variBits(c)) sendbit(b); };
    for (let k = 0; k < pre; k++) sendbit(0, false);              // clearbits (bitstate carries on, as fldigi's)
    for (let i = 0; i < Math.floor(pre / 3); i++) sendbit(0);
    sendchar(13); sendchar(2); sendchar(13);
    for (const ch of `CQ DE K1ABC ${speed}`) sendchar(ch.charCodeAt(0));
    sendchar(13); sendchar(4); sendchar(13);
    sendbit(1); for (let i = 0; i < pre; i++) sendbit(0);          // flushtx(preamble)
    // to 12 kHz, linearly
    const ratio = 12000 / sr, x = new Float32Array(Math.floor(out.length * ratio) + 12000);
    for (let i = 0; i < Math.floor(out.length * ratio) - 2; i++) { const t = i / ratio, k = Math.floor(t), a = t - k; x[i] = out[k] * (1 - a) + out[k + 1] * a; }
    assert.equal(decode(x, { speed, centerHz: f0 }).text, `\nCQ DE K1ABC ${speed}`, speed);
    const ours = new MfskModulator({ speed, centerHz: f0 }, sr, 0.5);
    const w = join([ours.preamble(), ours.text(`CQ DE K1ABC ${speed}`), ours.postamble()]);
    assert.equal(w.length, out.length, `${speed} length`);
    let diff = 0;
    for (let i = 0; i < out.length - 2 * symlen; i++) diff = Math.max(diff, Math.abs(w[i] - out[i]));
    assert.ok(diff < 0.01, `${speed}: largest difference ${diff}`);
  }
});

test('engine: MFSK16 keys up, sends, echoes, keys down after <RX>, and decodes', async () => {
  const { RttyEngine, RTTY_DEFAULTS } = await import('../main/rttyengine');
  const chunks: Float32Array[] = [];
  const ptt: boolean[] = [];
  const settings = { ...RTTY_DEFAULTS, mode: 'MFSK' as const, mfskSpeed: 'MFSK16', mfskHz: 1300 };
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
  assert.equal(decode(x, { centerHz: 1300 }).text, '\nCQ DE N0CALL\n');
  eng.stop();
});
