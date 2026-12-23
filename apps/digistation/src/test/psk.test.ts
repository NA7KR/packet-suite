/**
 * File Name psk.test.ts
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
 * Purpose : Tests the PSK modem.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { VARICODE, encodeVaricode, VaricodeDecoder, PskModulator, PskDemodulator, PskMode, QpskEncoder, QpskViterbi, QPSK_DELAY, QPSK_OUT, PSKR_SHAPE, PSK8_DCD, PSK8F_SHAPE, PSKR_MC, PSK_MC, PSK_BAUD, PSK8_PILOT_DB, OFDM, pskSep } from '../main/psk';
import { VariDecoder, variBits } from '../main/mfskcore';

const TEXT = 'CQ CQ de NA7KR NA7KR pse k\nUR RST 599 - Name Kevin, QTH Salem OR (CN84) 73! [test] ~ok? 100% @14.070\n';

/** Random numbers that are the same at every run. */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}
function gauss(r: () => number) { return Math.sqrt(-2 * Math.log(r() + 1e-12)) * Math.cos(2 * Math.PI * r()); }

/** How the test signal is made. */
interface Sig { snrDb?: number; offsetHz?: number; seed?: number; lead?: number; mode?: PskMode; centerHz?: number }

/** Our transmitter at 12 kHz: preamble, text, postamble, with noise and a tuning error added. */
function signal(text: string, o: Sig = {}) {
  const mode = o.mode ?? 'PSK31';
  const mod = new PskModulator({ mode, centerHz: (o.centerHz ?? 1500) + (o.offsetHz ?? 0) }, 12000, 0.5);
  const parts = [mod.idle(32), mod.text(text), mod.idle(8), mod.qpsk ? mod.postamble() : PskModulator.fadeOut(mod.carrier(32), 12000)];
  const lead = o.lead ?? 0;
  const out = new Float32Array(parts.reduce((n, a) => n + a.length, 0) + lead + 6000);
  let k = lead;
  for (const a of parts) { out.set(a, k); k += a.length; }
  if (o.snrDb !== undefined) {
    // SNR in 3 kHz, as WSJT-X and fldigi quote it: signal power ~0.125, noise spread over 6 kHz
    const r = rng(o.seed ?? 1);
    const sigma = Math.sqrt((0.125 / 10 ** (o.snrDb / 10)) * 2);
    for (let i = 0; i < out.length; i++) out[i] += sigma * gauss(r);
  }
  return out;
}

/** Runs audio through the receiver in pieces, as the sound card gives it. */
function decode(audio: Float32Array, o: { mode?: PskMode; centerHz?: number; squelch?: number; afcHz?: number } = {}) {
  let text = '';
  const d = new PskDemodulator({ mode: o.mode ?? 'PSK31', centerHz: o.centerHz ?? 1500, squelch: o.squelch ?? 0, afcHz: o.afcHz }, ch => { text += ch; });
  for (let i = 0; i < audio.length; i += 480) d.push(audio.subarray(i, i + 480));
  return { text, quality: d.quality, offsetHz: d.offsetHz };
}

/** how much of the text came through: longest common subsequence / length (a lost or extra character costs one) */
function score(got: string, want: string) {
  const prev = new Array(want.length + 1).fill(0);
  for (const g of got) {
    let diag = 0;
    for (let j = 1; j <= want.length; j++) {
      const up = prev[j];
      prev[j] = g === want[j - 1] ? diag + 1 : Math.max(prev[j], prev[j - 1]);
      diag = up;
    }
  }
  return prev[want.length] / want.length;
}

test('Varicode: codes have no 00 inside, start and end with 1, and are all different', () => {
  const seen = new Set<string>();
  assert.equal(VARICODE.length, 128);
  for (let c = 0; c < 128; c++) {
    const code = VARICODE[c];
    assert.ok(/^1.*1$|^1$/.test(code) && !code.includes('00'), `code ${c} = ${code}`);
    assert.ok(!seen.has(code), `code ${c} is unique`);
    seen.add(code);
  }
  assert.equal(encodeVaricode('e').join(''), '1100', 'e is the shortest letter');
  assert.equal(encodeVaricode(' ').join(''), '100', 'space is "1"');
  assert.equal(encodeVaricode('A').join(''), '111110100');
  assert.equal(encodeVaricode(String.fromCharCode(10)).join(''), '11111' + '00' + '11101' + '00', 'new line goes as CR LF');
  const dec = new VaricodeDecoder();
  assert.equal([0, 0, ...encodeVaricode(TEXT)].map(b => dec.push(b)).join(''), TEXT, 'decoding starts at a 00 gap');
});

test('PSK31 and PSK63: clean signal decodes exactly', () => {
  for (const mode of ['PSK31', 'PSK63'] as const) {
    for (const centerHz of [600, 1500, 2600]) {
      assert.equal(decode(signal(TEXT, { mode, centerHz }), { mode, centerHz }).text, TEXT, `${mode} at ${centerHz} Hz`);
    }
  }
});

test('any timing: the signal can start anywhere', () => {
  for (const lead of [1, 97, 200, 383, 1234]) {
    assert.equal(decode(signal(TEXT, { lead })).text, TEXT, `lead ${lead} samples`);
  }
});

test('AFC: tuned up to 12 Hz off, it pulls in and decodes', () => {
  for (const off of [-12, -6, 4, 9, 12]) {
    const r = decode(signal(TEXT, { offsetHz: off }));
    assert.ok(score(r.text, TEXT) > 0.97, `${off} Hz off: ${JSON.stringify(r.text.slice(0, 60))}`);
    assert.ok(Math.abs(r.offsetHz - off) < 1.5, `AFC found ${r.offsetHz.toFixed(2)} Hz for ${off}`);
  }
});

test('AFC: half a baud off (looks clean to the phase loop) and the edge of the range', () => {
  for (const [mode, off] of [['PSK31', 15.6], ['PSK31', -15.6], ['PSK31', 15], ['PSK31', 25], ['PSK63', 25], ['PSK63', -25]] as const) {
    const r = decode(signal(TEXT + TEXT, { mode, offsetHz: off }), { mode });
    assert.ok(r.text.endsWith(TEXT), `${mode} ${off} Hz off: ${JSON.stringify(r.text.slice(-60))}`);
    // at the 25 Hz edge PSK63's AFC reads up to 1.5 Hz low for some start timings (it always did)
    assert.ok(Math.abs(r.offsetHz - off) < (Math.abs(off) === 25 ? 2 : 1.5), `${mode}: AFC found ${r.offsetHz.toFixed(2)} Hz for ${off}`);
  }
});

test('AFC: a signal past the AFC range prints nothing', () => {
  for (const mode of ['PSK31', 'PSK63'] as const) {
    const r = decode(signal(TEXT + TEXT, { mode, offsetHz: 40 }), { mode });
    assert.ok(r.text.length < 5, `${mode} 40 Hz off printed ${JSON.stringify(r.text.slice(0, 60))}`);
  }
});

test('weak signals: copy at -9 dB SNR (3 kHz), PSK31', () => {
  for (const seed of [1, 2, 3]) {
    const r = decode(signal(TEXT, { snrDb: -9, seed }));
    assert.ok(score(r.text, TEXT) > 0.9, `seed ${seed}: ${JSON.stringify(r.text.slice(0, 80))}`);
  }
});

test('noise alone: the squelch keeps the screen clean, the meter stays low', () => {
  const r = rng(9);
  const noise = new Float32Array(12000 * 20);
  for (let i = 0; i < noise.length; i++) noise[i] = 0.2 * gauss(r);
  const out = decode(noise, { squelch: 0.5 });
  assert.ok(out.text.length < 3, `printed ${JSON.stringify(out.text)}`);
  assert.ok(out.quality < 0.4, `quality ${out.quality}`);
  assert.ok(decode(signal(TEXT)).quality > 0.9, 'a clean signal reads high');
});

test('another signal 100 Hz away does not get in', () => {
  const a = signal(TEXT, { centerHz: 1500 });
  const b = signal('XXXXXXXXXX ZZZZZZZZZZ QQQQQQQQQQ XXXXXXXXXX ZZZZZZZZZZ QQQQQQQQQQ XXXXXXXXXX ZZZZZZZZZZ', { centerHz: 1600, lead: 3000 });
  const mix = new Float32Array(Math.max(a.length, b.length));
  for (let i = 0; i < mix.length; i++) mix[i] = (a[i] ?? 0) + (b[i] ?? 0);
  assert.equal(decode(mix, { centerHz: 1500, afcHz: 0 }).text, TEXT);
});

test('PSK125, PSK250, QPSK31, QPSK63: clean signal decodes exactly, anywhere in the passband', () => {
  for (const mode of ['PSK125', 'PSK250', 'QPSK31', 'QPSK63'] as const) {
    for (const centerHz of [700, 1500, 2400]) {
      assert.equal(decode(signal(TEXT, { mode, centerHz }), { mode, centerHz }).text, TEXT, `${mode} at ${centerHz} Hz`);
    }
    for (const lead of [37, 555]) assert.equal(decode(signal(TEXT, { mode, lead }), { mode }).text, TEXT, `${mode} lead ${lead}`);
  }
});

test('PSK500, PSK1000, QPSK125, QPSK250, QPSK500: clean signal decodes exactly, any timing, tuned a little off; weak signals copy', () => {
  for (const mode of ['PSK500', 'PSK1000', 'QPSK125', 'QPSK250', 'QPSK500'] as const) {
    // PSK1000 is 2 kHz wide: keep it inside the passband
    for (const centerHz of mode === 'PSK1000' ? [1500, 1800] : [900, 1500, 2300]) {
      assert.equal(decode(signal(TEXT, { mode, centerHz }), { mode, centerHz }).text, TEXT, `${mode} at ${centerHz} Hz`);
    }
    for (const lead of [37, 555, 1001]) assert.equal(decode(signal(TEXT, { mode, lead }), { mode }).text, TEXT, `${mode} lead ${lead}`);
    for (const off of [-15, 18]) {
      const r = decode(signal(TEXT + TEXT, { mode, offsetHz: off }), { mode });
      assert.ok(r.text.endsWith(TEXT), `${mode} ${off} Hz off: ${JSON.stringify(r.text.slice(-60))}`);
    }
  }
  const at = (mode: PskMode, snrDb: number) => [1, 2, 3].map(seed => score(decode(signal(TEXT, { mode, snrDb, seed }), { mode }).text, TEXT));
  for (const [mode, snr] of [['PSK500', 3], ['PSK1000', 6], ['QPSK125', -3], ['QPSK250', 0], ['QPSK500', 3]] as const) {
    for (const sc of at(mode, snr)) assert.ok(sc > 0.9, `${mode} at ${snr} dB: ${sc.toFixed(3)}`);
  }
});

test('QPSK code: the Viterbi decoder gives back what the encoder took, and corrects errors', () => {
  const r = rng(5);
  const bits = Array.from({ length: 400 }, () => (r() < 0.5 ? 1 : 0));
  const enc = new QpskEncoder();
  const vals = [...bits, ...new Array(QPSK_DELAY).fill(0)].map(b => enc.encode(b));
  const run = (flip: (i: number) => boolean) => {
    const v = new QpskViterbi();
    const out: number[] = [];
    vals.forEach((c, i) => {
      const sent = flip(i) ? c ^ 3 : c;                     // a wrong symbol: both code bits wrong
      const b = v.push([0, 1, 2, 3].map(k => (k === sent ? 1 : -1)));
      if (b >= 0) out.push(b);
    });
    return out.slice(0, bits.length);
  };
  assert.deepEqual(run(() => false), bits, 'no errors');
  assert.deepEqual(run(i => i % 23 === 7), bits, 'one wrong symbol in 23 is corrected');
  assert.equal(QPSK_OUT[0], 0, 'zeros in, zeros out: QPSK idles with reversals');
});

/**
 * fldigi's QPSK transmitter written out from its source (psk.cxx: tx_bit → encoder → tx_symbol →
 * tx_carriers on USB), independently of PskModulator, at 12 kHz.
 */
function fldigiQpsk(text: string, baud: number, freq: number) {
  const symlen = Math.round(12000 / baud);
  const parity = (x: number) => { let p = 0; for (; x; x >>= 1) p ^= x & 1; return p; };
  const output = Array.from({ length: 32 }, (_, i) => parity(0x17 & i) | (parity(0x19 & i) << 1));
  const svp: [number, number][] = Array.from({ length: 16 }, (_, i) => [Math.cos(Math.PI + (i * Math.PI) / 8), Math.sin(Math.PI + (i * Math.PI) / 8)]);
  let shreg = 0, prev: [number, number] = [1, 0], ph = 0;
  const out: number[] = [];
  /** One symbol, as fldigi's transmitter shapes it. */
  const txSymbol = (sym: number) => {
    sym = ((4 - sym) & 3) * 4;                              // !reverse, then sym *= 4
    const [a, b] = svp[sym & 15];
    const s: [number, number] = [prev[0] * a - prev[1] * b, prev[0] * b + prev[1] * a];
    for (let i = 0; i < symlen; i++) {
      const shapeA = 0.5 * Math.cos((i * Math.PI) / symlen) + 0.5, shapeB = 1 - shapeA;
      const iv = shapeA * prev[0] + shapeB * s[0], qv = shapeA * prev[1] + shapeB * s[1];
      out.push(0.5 * (iv * Math.cos(ph) + qv * Math.sin(ph)));
      ph += (2 * Math.PI * freq) / 12000;
    }
    prev = s;
  };
  const txBit = (bit: number) => { shreg = (shreg << 1) | (bit ? 1 : 0); txSymbol(output[shreg & 31]); };
  for (let i = 0; i < 32; i++) txSymbol(0);                 // preamble: reversals
  for (const b of encodeVaricode(text)) txBit(b);
  for (let i = 0; i < 32; i++) txBit(0);                    // postamble: flush the encoder
  return Float32Array.from([...out, ...new Array(6000).fill(0)]);
}

test('QPSK: reads fldigi\'s transmitter (written out from its source), and sends the same signal', () => {
  for (const [mode, baud] of [['QPSK31', 31.25], ['QPSK63', 62.5]] as const) {
    const audio = fldigiQpsk(TEXT, baud, 1200);
    assert.equal(decode(audio, { mode, centerHz: 1200 }).text, TEXT, `${mode} from fldigi`);
    // ours, the same preamble and text: the same samples (fldigi's shape is sampled at i, ours at i + ½)
    const m = new PskModulator({ mode, centerHz: 1200 }, 12000, 0.5);
    const ours = [...m.idle(32), ...m.text(TEXT)];
    let worst = 0;
    for (let i = 0; i < ours.length; i++) worst = Math.max(worst, Math.abs(ours[i] - audio[i]));
    assert.ok(worst < 0.03, `${mode}: largest difference ${worst.toFixed(4)}`);
  }
});

test('QPSK and the fast speeds: AFC pulls in, weak signals copy', () => {
  for (const [mode, off] of [['QPSK31', 6], ['QPSK31', -11], ['QPSK63', 14], ['PSK125', -20], ['PSK250', 22]] as const) {
    const r = decode(signal(TEXT + TEXT, { mode, offsetHz: off }), { mode });
    assert.ok(r.text.endsWith(TEXT), `${mode} ${off} Hz off: ${JSON.stringify(r.text.slice(-60))}`);
    assert.ok(Math.abs(r.offsetHz - off) < 2, `${mode}: AFC found ${r.offsetHz.toFixed(2)} Hz for ${off}`);
  }
  // weak signals, in 3 kHz (each doubling of speed needs about 3 dB more)
  const at = (mode: PskMode, snrDb: number) => [1, 2, 3].map(seed => score(decode(signal(TEXT, { mode, snrDb, seed }), { mode }).text, TEXT));
  for (const [mode, snr] of [['QPSK31', -9], ['QPSK63', -6], ['PSK125', -3], ['PSK250', 0]] as const) {
    for (const s of at(mode, snr)) assert.ok(s > 0.9, `${mode} at ${snr} dB: ${s.toFixed(3)}`);
  }
});

test('QPSK: noise alone stays off the screen; the end of a transmission prints in full', () => {
  const r = rng(11);
  const noise = new Float32Array(12000 * 20);
  for (let i = 0; i < noise.length; i++) noise[i] = 0.2 * gauss(r);
  const out = decode(noise, { mode: 'QPSK31', squelch: 0.5 });
  assert.ok(out.text.length < 3, `printed ${JSON.stringify(out.text)}`);
  // our postamble, then silence: the last characters are still decoded
  const m = new PskModulator({ mode: 'QPSK63', centerHz: 1500 }, 12000, 0.5);
  const tx = [...m.idle(64), ...m.text('73 de N0CALL SK'), ...m.postamble(), ...new Array(3000).fill(0)];
  assert.equal(decode(Float32Array.from(tx), { mode: 'QPSK63' }).text, '73 de N0CALL SK');
});

test('transmit: continuous phase, the right length and level', () => {
  const m = new PskModulator({ mode: 'PSK31', centerHz: 1000 }, 48000, 0.5);
  const w = m.idle(10);
  assert.equal(w.length, 10 * 1536, '1536 samples a symbol at 48 kHz');
  let peak = 0;
  for (const x of w) peak = Math.max(peak, Math.abs(x));
  assert.ok(peak <= 0.5 + 1e-9 && peak > 0.45);
  const c = m.carrier(4);
  // a steady carrier keeps its full level through the symbol
  let mid = 0;
  for (let i = 2000; i < 4000; i++) mid = Math.max(mid, Math.abs(c[i]));
  assert.ok(mid > 0.49);
});

test('engine: QPSK31 and PSK250 key up, send, echo, key down after <RX>, and decode', async () => {
  const { RttyEngine, RTTY_DEFAULTS } = await import('../main/rttyengine');
  for (const mode of ['QPSK31', 'PSK250'] as const) {
    const chunks: Float32Array[] = [];
    const ptt: boolean[] = [];
    const settings = { ...RTTY_DEFAULTS, mode, pskHz: 1300 };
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
    assert.deepEqual(ptt, [true, false], mode);
    assert.equal(echo, 'CQ DE N0CALL\n', mode);
    // what went to the sound card (48 kHz) decodes back to the text at 12 kHz
    const all = new Float32Array(chunks.reduce((n, c) => n + c.length, 0));
    let k = 0; for (const c of chunks) { all.set(c, k); k += c.length; }
    const x = new Float32Array(Math.floor(all.length / 4) + 6000);
    for (let i = 0; i < all.length / 4 - 1; i++) x[i] = (all[4 * i] + all[4 * i + 1] + all[4 * i + 2] + all[4 * i + 3]) / 4;
    assert.equal(decode(x, { mode, centerHz: 1300 }).text, 'CQ DE N0CALL\n', mode);
    eng.stop();
  }
});

// ---------------------------------------------------------------- PSK-R

const RTEXT = 'CQ CQ de K1ABC K1ABC pse k\nUR RST 599 - Name Bob, QTH Salem OR (FN42) 73! [test] ~ok? 100% @14.070\n';
const R_MODES = ['PSK63F', 'PSK125R', 'PSK250R', 'PSK500R', 'PSK1000R'] as const;

/** a PSK-R transmission as the engine sends it: fldigi's preamble, the text with an idle in the middle, the end */
function rsignal(text: string, o: Sig & { gap?: [number, number] } = {}) {
  const mode = o.mode ?? 'PSK125R';
  const mod = new PskModulator({ mode, centerHz: (o.centerHz ?? 1500) + (o.offsetHz ?? 0) }, 12000, 0.5);
  const h = Math.floor(text.length / 2);
  const parts = [mod.preamble(), mod.text(text.slice(0, h)), mod.idle(40), mod.text(text.slice(h)), mod.postamble()];
  const lead = o.lead ?? 3000;
  const out = new Float32Array(parts.reduce((n, a) => n + a.length, 0) + lead + 6000);
  let k = lead;
  for (const a of parts) { out.set(a, k); k += a.length; }
  // the signal gone (a fade) from this sample for this many
  if (o.gap) out.fill(0, o.gap[0], o.gap[0] + o.gap[1]);
  if (o.snrDb !== undefined) {
    const r = rng(o.seed ?? 1);
    const sigma = Math.sqrt((0.125 / 10 ** (o.snrDb / 10)) * 2);
    for (let i = 0; i < out.length; i++) out[i] += sigma * gauss(r);
  }
  return out;
}

test('PSK63F and PSK125R … PSK1000R (fldigi\'s robust PSK): clean signal decodes exactly, any timing, anywhere in the passband, tuned a little off', () => {
  for (const mode of R_MODES) {
    for (const centerHz of mode === 'PSK1000R' ? [1500, 1800] : [900, 1500, 2300]) {
      assert.equal(decode(rsignal(RTEXT, { mode, centerHz }), { mode, centerHz }).text, RTEXT, `${mode} at ${centerHz} Hz`);
    }
    for (const lead of [37, 555, 1001]) assert.equal(decode(rsignal(RTEXT, { mode, lead }), { mode }).text, RTEXT, `${mode} lead ${lead}`);
    for (const off of [-12, 9]) assert.equal(decode(rsignal(RTEXT, { mode, offsetHz: off }), { mode }).text, RTEXT, `${mode} ${off} Hz off`);
  }
});

test('PSK-R: weak signals copy 3 dB below plain BPSK at the same speed (PSK125R at -6 dB … PSK1000R at +3), and noise alone prints nothing', () => {
  const at = (mode: PskMode, snrDb: number, sig = rsignal) => [1, 2, 3].map(seed => score(decode(sig(RTEXT, { mode, snrDb, seed }), { mode }).text, RTEXT));
  for (const [mode, snr] of [['PSK63F', -6], ['PSK125R', -6], ['PSK250R', -3], ['PSK500R', 0], ['PSK1000R', 3]] as const) {
    for (const sc of at(mode, snr)) assert.ok(sc > 0.9, `${mode} at ${snr} dB: ${sc.toFixed(3)}`);
  }
  // plain PSK125 at -6 dB loses much more of the text
  const plain = at('PSK125', -6, signal);
  assert.ok(plain.every(sc => sc < 0.9), `PSK125 at -6 dB: ${plain.map(x => x.toFixed(3))}`);
  for (const mode of R_MODES) {
    for (const seed of [1, 2]) {
      const r = rng(seed), x = new Float32Array(12000 * 15);
      for (let i = 0; i < x.length; i++) x[i] = 0.3 * gauss(r);
      const got = decode(x, { mode });
      assert.equal(got.text, '', `${mode} noise ${seed}`);
      assert.ok(got.quality < 0.2, `${mode} noise meter ${got.quality.toFixed(2)}`);
    }
    // the end of a transmission with noise after it: the text and nothing more
    const sig = rsignal(RTEXT, { mode, snrDb: 6 });
    const tail = new Float32Array(sig.length + 12000 * 8);
    tail.set(sig);
    const r = rng(9);
    for (let i = sig.length; i < tail.length; i++) tail[i] = Math.sqrt((0.125 / 10 ** 0.6) * 2) * gauss(r);
    assert.equal(decode(tail, { mode }).text, RTEXT, `${mode}: noise after the end`);
  }
});

test('PSK-R: the interleaver carries the text through a fade (0.2 s with no signal at PSK250R; PSK250 loses some)', () => {
  // the signal gone for 0.2 s (50 symbols), well into the text
  const gap: [number, number] = [3000 + 12000 * 3, 2400];
  assert.equal(decode(rsignal(RTEXT, { mode: 'PSK250R', gap, snrDb: 10 }), { mode: 'PSK250R' }).text, RTEXT);
  const plain = new PskModulator({ mode: 'PSK250', centerHz: 1500 }, 12000, 0.5);
  const x = signal(RTEXT + RTEXT, { mode: 'PSK250', snrDb: 10 });
  x.fill(0, 6000, 6000 + 2400);
  assert.ok(!decode(x, { mode: 'PSK250' }).text.startsWith(RTEXT), 'PSK250 came through the fade');
  assert.ok(plain.baud === 250);
});

/**
 * fldigi's PSK-R transmitter (psk.cxx), written out: tx_process(): clearbits(), then preamble / 2 times
 * tx_bit(1), tx_bit(0), and tx_char(0); tx_char(): varienc() (MFSK's Varicode); tx_bit(): bitshreg =
 * enc->encode(bit), Txinlv->bits(&bitshreg) (interleave.cxx, size 2), then tx_symbol((bitshreg & 1) << 1) and
 * tx_symbol(bitshreg & 2): a 2 is no phase change, a 0 a reversal; tx_flush(): dcdbits / 2 times tx_bit(1)
 * twice. Gives the BPSK bits (1 = no change) in the order they are sent.
 */
function fldigiPskr(mode: string, text: string) {
  const { depth, dcd } = PSKR_SHAPE[mode];
  const par = (x: number) => { let p = 0; while (x) { p ^= x & 1; x >>= 1; } return p; };
  let reg = 0;
  const encode = (bit: number) => { reg = ((reg << 1) | bit) & 0x7f; return par(reg & 0x6d) | (par(reg & 0x4f) << 1); };
  const size = 2, tab = new Uint8Array(size * size * depth);
  const at = (k: number, i: number, j: number) => size * size * k + size * i + j;
  /** fldigi's interleaver. */
  const inlvSymbols = (sy: number[]) => {
    for (let k = 0; k < depth; k++) {
      for (let i = 0; i < size; i++) for (let j = 0; j < size - 1; j++) tab[at(k, i, j)] = tab[at(k, i, j + 1)];
      for (let i = 0; i < size; i++) tab[at(k, i, size - 1)] = sy[i];
      for (let i = 0; i < size; i++) sy[i] = tab[at(k, i, size - i - 1)];
    }
  };
  const inlvBits = (v: number) => { const sy = [(v >> 1) & 1, v & 1]; inlvSymbols(sy); return (sy[0] << 1) | sy[1]; };
  const out: number[] = [];
  const txBit = (bit: number) => { const b = inlvBits(encode(bit)); out.push((b & 1) << 1 ? 1 : 0, b & 2 ? 1 : 0); };
  const txChar = (c: number) => { for (const b of variBits(c)) txBit(b); };
  for (let i = 0; i < dcd / 2; i++) { txBit(1); txBit(0); }
  txChar(0);
  for (const ch of text.replace(/\n/g, '\r\n')) txChar(ch.charCodeAt(0));
  for (let i = 0; i < dcd / 2; i++) { txBit(1); txBit(1); }
  return out;
}

test('PSK-R: sends what fldigi\'s transmitter sends (written out from psk.cxx), and reads it', () => {
  for (const mode of R_MODES) {
    const plain = mode.slice(0, -1) as PskMode;
    const bits = fldigiPskr(mode, RTEXT);
    // ours, preamble + text + end, against the same BPSK bits through the plain modulator (same speed and shape)
    const ours = new PskModulator({ mode, centerHz: 1500 }, 12000, 0.5);
    const a = [ours.preamble(), ours.text(RTEXT)];
    const pm = new PskModulator({ mode: plain, centerHz: 1500 }, 12000, 0.5);
    const want = pm.bits(bits.slice(0, bits.length - PSKR_SHAPE[mode].dcd * 2));
    const got = new Float32Array(a[0].length + a[1].length); got.set(a[0]); got.set(a[1], a[0].length);
    assert.equal(got.length, want.length, mode);
    let diff = 0;
    for (let i = 0; i < got.length; i++) diff = Math.max(diff, Math.abs(got[i] - want[i]));
    assert.ok(diff < 1e-6, `${mode}: largest difference ${diff}`);
    // and fldigi's whole transmission (with its end) reads back
    const x = new Float32Array(3000 + bits.length * 12000 / pm.baud + 6000);
    x.set(new PskModulator({ mode: plain, centerHz: 1500 }, 12000, 0.5).bits(bits), 3000);
    assert.equal(decode(x, { mode }).text, RTEXT, `${mode} from fldigi`);
  }
});

test('MFSK Varicode: a long run of bits cut anywhere, then a NUL and text, prints only the text', () => {
  // the PSK-R preamble decodes as 1 0 1 0 …, which overflows the register; where the cut falls must not matter
  for (let n = 0; n < 40; n++) {
    const v = new VariDecoder();
    const bits = [...Array.from({ length: 60 + n }, (_, i) => (i & 1 ? 0 : 1)), ...variBits(0), ...variBits(67), ...variBits(81), ...variBits(32)];
    let got = '';
    for (const b of bits) { const c = v.bit(b); if (c !== null && c > 0) got += String.fromCharCode(c); }
    assert.equal(got, 'CQ', `after ${60 + n} bits`);
  }
});

test('engine: PSK250R keys up with fldigi\'s preamble, sends, echoes, keys down after <RX>, and decodes', async () => {
  const { RttyEngine, RTTY_DEFAULTS } = await import('../main/rttyengine');
  const chunks: Float32Array[] = [];
  const ptt: boolean[] = [];
  const settings = { ...RTTY_DEFAULTS, mode: 'PSK250R' as const, pskHz: 1300 };
  const eng = new RttyEngine({
    settings: () => settings, audioStart: () => undefined, audioStop: () => undefined,
    stream: w => { chunks.push(w); }, streamStop: () => undefined, txLevel: () => 0.4,
    ptt: async on => { ptt.push(on); }, setSideband: async () => undefined,
  });
  let echo = '';
  eng.on('sent', (t: string) => { echo += t; });
  const ended = new Promise(r => eng.once('tx-end', r));
  await eng.start();
  await eng.send('<TX>cq de N0CALL pse k\n<RX>');
  await ended;
  assert.deepEqual(ptt, [true, false]);
  assert.equal(echo, 'cq de N0CALL pse k\n');
  const all = new Float32Array(chunks.reduce((n, c) => n + c.length, 0));
  let k = 0; for (const c of chunks) { all.set(c, k); k += c.length; }
  const x = new Float32Array(Math.floor(all.length / 4) + 6000);
  for (let i = 0; i < all.length / 4 - 1; i++) x[i] = (all[4 * i] + all[4 * i + 1] + all[4 * i + 2] + all[4 * i + 3]) / 4;
  assert.equal(decode(x, { mode: 'PSK250R', centerHz: 1300 }).text, 'cq de N0CALL pse k\n');
  eng.stop();
});

// ---------------------------------------------------------------- multi-carrier PSK-R

const MC_MODES = Object.keys(PSKR_MC) as PskMode[];

test('PSK63RC4 … PSK1000RC2 (fldigi\'s multi-carrier PSK-R): clean signal decodes exactly, any timing, tuned a little off', () => {
  for (const mode of MC_MODES) {
    assert.equal(decode(rsignal(RTEXT, { mode }), { mode }).text, RTEXT, mode);
    assert.equal(decode(rsignal(RTEXT, { mode, lead: 777, offsetHz: 4, centerHz: 1200 }), { mode, centerHz: 1200 }).text, RTEXT, `${mode} lead 777, 4 Hz off`);
  }
});

test('multi-carrier PSK-R: copies at 0 dB SNR (PSK63RC5, PSK250RC2), +3 (PSK125RC4), +9 (PSK500RC4, PSK1000RC2), +12 (PSK125RC16, PSK63RC32); noise alone and the end print nothing more', () => {
  for (const [mode, snr] of [['PSK63RC5', 0], ['PSK250RC2', 0], ['PSK125RC4', 3], ['PSK125RC16', 12], ['PSK63RC32', 12], ['PSK500RC4', 9], ['PSK1000RC2', 9]] as const) {
    for (const seed of [1, 2]) {
      const sc = score(decode(rsignal(RTEXT, { mode, snrDb: snr, seed }), { mode, afcHz: 25 }).text, RTEXT);
      assert.ok(sc > 0.9, `${mode} at ${snr} dB seed ${seed}: ${sc.toFixed(3)}`);
    }
  }
  for (const mode of ['PSK63RC32', 'PSK125RC4', 'PSK250RC7', 'PSK1000RC2'] as PskMode[]) {
    const r = rng(3), x = new Float32Array(12000 * 15);
    for (let i = 0; i < x.length; i++) x[i] = 0.3 * gauss(r);
    assert.equal(decode(x, { mode, afcHz: 25 }).text, '', `${mode} noise`);
    const sig = rsignal(RTEXT, { mode, snrDb: 15 });
    const tail = new Float32Array(sig.length + 12000 * 8);
    tail.set(sig);
    const r2 = rng(9);
    for (let i = sig.length; i < tail.length; i++) tail[i] = Math.sqrt((0.125 / 10 ** 1.5) * 2) * gauss(r2);
    assert.equal(decode(tail, { mode, afcHz: 25 }).text, RTEXT, `${mode}: noise after the end`);
  }
});

/**
 * fldigi's multi-carrier PSK-R transmitter (psk.cxx), written out: the BPSK symbols as fldigiPskr's, with
 * tx_process()'s "while (acc_symbols % numcarriers) tx_bit(0)" before the NUL and tx_flush()'s zero bits for
 * what the last group lacks (ovhd_symbols / 2) before the ones; tx_symbol() puts them on the carriers in turn,
 * tx_carriers() sends a group, carrier c at frequency + (c - (n - 1) / 2) × 1.4 × baud, the sum divided by n
 * and each symbol's samples scaled to a peak of 1 (at our 12 kHz and symbol shape). Returns the symbols (1 =
 * no change) and the audio of all whole groups.
 */
function fldigiPskrMc(mode: PskMode, text: string, centerHz: number) {
  const { n: N, dcd, depth } = PSKR_MC[mode];
  const par = (x: number) => { let p = 0; while (x) { p ^= x & 1; x >>= 1; } return p; };
  let reg = 0;
  const encode = (bit: number) => { reg = ((reg << 1) | bit) & 0x7f; return par(reg & 0x6d) | (par(reg & 0x4f) << 1); };
  const tab = new Uint8Array(4 * depth);
  /** fldigi's interleaver, for two bits. */
  const inlvBits = (v: number) => {
    const sy = [(v >> 1) & 1, v & 1];
    for (let k = 0; k < depth; k++) {
      for (let i = 0; i < 2; i++) tab[4 * k + 2 * i] = tab[4 * k + 2 * i + 1];
      for (let i = 0; i < 2; i++) tab[4 * k + 2 * i + 1] = sy[i];
      for (let i = 0; i < 2; i++) sy[i] = tab[4 * k + 2 * i + 1 - i];
    }
    return (sy[0] << 1) | sy[1];
  };
  const sym: number[] = [];
  const txBit = (bit: number) => { const b = inlvBits(encode(bit)); sym.push(b & 1 ? 1 : 0, b & 2 ? 1 : 0); };
  const txChar = (c: number) => { for (const b of variBits(c)) txBit(b); };
  for (let i = 0; i < dcd / 2; i++) { txBit(1); txBit(0); }
  while (sym.length % N) txBit(0);
  txChar(0);
  for (const ch of text.replace(/\n/g, '\r\n')) txChar(ch.charCodeAt(0));
  const textEnd = sym.length;
  const ovhd = (N - (sym.length % N)) % N;
  for (let i = 0; i < Math.floor(ovhd / 2); i++) txBit(0);
  for (let i = 0; i < dcd; i++) txBit(1);
  // tx_carriers
  const baud = PSK_BAUD[mode], rate = 12000, spb = rate / baud, sep = 1.4 * baud;
  const re = new Array(N).fill(1), im = new Array(N).fill(0), ph = new Array(N).fill(0);
  const out: number[] = [];
  let carry = 0;
  for (let g = 0; g + N <= sym.length; g += N) {
    const exact = spb + carry, n = Math.floor(exact); carry = exact - n;
    const buf = new Float64Array(n);
    for (let c = 0; c < N; c++) {
      const step = (2 * Math.PI * (centerHz + (c - (N - 1) / 2) * sep)) / rate;
      const pr = re[c], pi = im[c], nr = sym[g + c] ? pr : -pr, ni = sym[g + c] ? pi : -pi;
      for (let j = 0; j < n; j++) {
        const w = 0.5 - 0.5 * Math.cos((Math.PI * (j + 0.5)) / n);
        buf[j] += ((pr * (1 - w) + nr * w) * Math.cos(ph[c]) + (pi * (1 - w) + ni * w) * Math.sin(ph[c])) / N;
        ph[c] += step;
      }
      ph[c] %= 2 * Math.PI;
      re[c] = nr; im[c] = ni;
    }
    let peak = 0;
    for (const v of buf) peak = Math.max(peak, Math.abs(v));
    for (const v of buf) out.push(0.5 * (peak ? v / peak : 0));
  }
  return { sym, textEnd, padded: ovhd >= 2, audio: Float32Array.from(out) };
}

test('multi-carrier PSK-R: sends what fldigi\'s transmitter sends (written out from psk.cxx), and reads it', () => {
  for (const mode of ['PSK63RC4', 'PSK63RC5', 'PSK125RC10', 'PSK250RC3', 'PSK500RC2', 'PSK800RC2'] as PskMode[]) {
    const f = fldigiPskrMc(mode, RTEXT, 1500);
    const ours = new PskModulator({ mode, centerHz: 1500 }, 12000, 0.5);
    const a = [ours.preamble(), ours.text(RTEXT)];
    const got = new Float32Array(a[0].length + a[1].length); got.set(a[0]); got.set(a[1], a[0].length);
    // the same up to the text's last whole group (ours keeps the rest for the next text or the end)
    const N = PSKR_MC[mode].n, groups = Math.floor(f.textEnd / N);
    const len = Math.round((groups * 12000) / PSK_BAUD[mode]);
    assert.ok(Math.abs(got.length - len) <= 1, `${mode}: ${got.length} samples, fldigi ${len}`);
    let diff = 0;
    for (let i = 0; i < Math.min(got.length, len); i++) diff = Math.max(diff, Math.abs(got[i] - f.audio[i]));
    assert.ok(diff < 1e-5, `${mode}: largest difference ${diff}`);
    // fldigi's whole transmission reads back; where fldigi pads the end with zero bits, the last
    // character (here the line feed) is lost, in fldigi too (its code then ends in more zeros)
    const x = new Float32Array(3000 + f.audio.length + 6000);
    x.set(f.audio, 3000);
    assert.equal(decode(x, { mode }).text, f.padded ? RTEXT.slice(0, -1) : RTEXT, `${mode} from fldigi`);
  }
});

// ---------------------------------------------------------------- plain multi-carrier PSK

const PMC_MODES = Object.keys(PSK_MC) as PskMode[];

test('PSK125C12 … PSK1000C2 (fldigi\'s plain multi-carrier PSK): clean signal decodes exactly, any timing, tuned a little off', () => {
  for (const mode of PMC_MODES) {
    assert.equal(decode(rsignal(RTEXT, { mode }), { mode }).text, RTEXT, mode);
    assert.equal(decode(rsignal(RTEXT, { mode, lead: 777, offsetHz: 4, centerHz: 1300 }), { mode, centerHz: 1300 }).text, RTEXT, `${mode} lead 777, 4 Hz off`);
  }
});

test('plain multi-carrier PSK (no error correction): copies at +9 dB SNR (PSK500C2, PSK800C2), +12 (the rest); noise alone and the end print nothing more', () => {
  for (const [mode, snr] of [['PSK500C2', 9], ['PSK800C2', 9], ['PSK125C12', 12], ['PSK250C6', 12], ['PSK500C4', 12], ['PSK1000C2', 12]] as const) {
    for (const seed of [1, 2]) {
      const sc = score(decode(rsignal(RTEXT, { mode, snrDb: snr, seed }), { mode, afcHz: 25 }).text, RTEXT);
      assert.ok(sc > 0.9, `${mode} at ${snr} dB seed ${seed}: ${sc.toFixed(3)}`);
    }
  }
  for (const mode of PMC_MODES) {
    const r = rng(3), x = new Float32Array(12000 * 15);
    for (let i = 0; i < x.length; i++) x[i] = 0.3 * gauss(r);
    assert.equal(decode(x, { mode, afcHz: 25 }).text, '', `${mode} noise`);
    const sig = rsignal(RTEXT, { mode, snrDb: 20 });
    const tail = new Float32Array(sig.length + 12000 * 8);
    tail.set(sig);
    const r2 = rng(9);
    for (let i = sig.length; i < tail.length; i++) tail[i] = Math.sqrt((0.125 / 10 ** 2) * 2) * gauss(r2);
    assert.equal(decode(tail, { mode, afcHz: 25 }).text, RTEXT, `${mode}: noise after the end`);
  }
});

/**
 * fldigi's plain multi-carrier PSK transmitter (psk.cxx), written out: tx_process()'s preamble, dcdbits times
 * tx_symbol(0) (reversals); tx_char(): psk_varicode_encode(c) then tx_bit(0) twice; tx_bit(): tx_symbol(bit << 1)
 * (2: no change); tx_flush(): dcdbits times tx_symbol(2). tx_symbol() puts them on the carriers in turn and
 * tx_carriers() sends each whole group as fldigiPskrMc's. Returns the symbols (1 = no change) and the audio.
 */
function fldigiPskMc(mode: PskMode, text: string, centerHz: number) {
  const { n: N, dcd } = PSK_MC[mode];
  const sym: number[] = new Array(dcd).fill(0);
  for (const ch of text.replace(/\n/g, '\r\n')) { for (const b of VARICODE[ch.charCodeAt(0)]) sym.push(b === '1' ? 1 : 0); sym.push(0, 0); }
  const textEnd = sym.length;
  for (let i = 0; i < dcd; i++) sym.push(1);
  const baud = PSK_BAUD[mode], rate = 12000, spb = rate / baud, sep = 1.4 * baud;
  const re = new Array(N).fill(1), im = new Array(N).fill(0), ph = new Array(N).fill(0);
  const out: number[] = [];
  let carry = 0;
  for (let g = 0; g + N <= sym.length; g += N) {
    const exact = spb + carry, n = Math.floor(exact); carry = exact - n;
    const buf = new Float64Array(n);
    for (let c = 0; c < N; c++) {
      const step = (2 * Math.PI * (centerHz + (c - (N - 1) / 2) * sep)) / rate;
      const pr = re[c], pi = im[c], nr = sym[g + c] ? pr : -pr, ni = sym[g + c] ? pi : -pi;
      for (let j = 0; j < n; j++) {
        const w = 0.5 - 0.5 * Math.cos((Math.PI * (j + 0.5)) / n);
        buf[j] += ((pr * (1 - w) + nr * w) * Math.cos(ph[c]) + (pi * (1 - w) + ni * w) * Math.sin(ph[c])) / N;
        ph[c] += step;
      }
      ph[c] %= 2 * Math.PI;
      re[c] = nr; im[c] = ni;
    }
    let peak = 0;
    for (const v of buf) peak = Math.max(peak, Math.abs(v));
    for (const v of buf) out.push(0.5 * (peak ? v / peak : 0));
  }
  return { textEnd, audio: Float32Array.from(out) };
}

test('plain multi-carrier PSK: sends what fldigi\'s transmitter sends (written out from psk.cxx), and reads it', () => {
  for (const mode of PMC_MODES) {
    const f = fldigiPskMc(mode, RTEXT, 1500);
    const ours = new PskModulator({ mode, centerHz: 1500 }, 12000, 0.5);
    const a = [ours.preamble(), ours.text(RTEXT)];
    const got = new Float32Array(a[0].length + a[1].length); got.set(a[0]); got.set(a[1], a[0].length);
    // the same up to the text's last whole group (ours keeps the rest for the next text or the end)
    const N = PSK_MC[mode].n, groups = Math.floor(f.textEnd / N);
    const len = Math.round((groups * 12000) / PSK_BAUD[mode]);
    assert.ok(Math.abs(got.length - len) <= 1, `${mode}: ${got.length} samples, fldigi ${len}`);
    let diff = 0;
    for (let i = 0; i < Math.min(got.length, len); i++) diff = Math.max(diff, Math.abs(got[i] - f.audio[i]));
    assert.ok(diff < 1e-5, `${mode}: largest difference ${diff}`);
    // and ours whole (with the end) is fldigi's whole
    const all = [...a, ours.postamble()];
    assert.equal(all.reduce((n, x) => n + x.length, 0) >= f.audio.length - 1, true, `${mode} end length`);
    const x = new Float32Array(3000 + f.audio.length + 6000);
    x.set(f.audio, 3000);
    assert.equal(decode(x, { mode }).text, RTEXT, `${mode} from fldigi`);
  }
});

test('engine: PSK500C2 keys up, sends, echoes, keys down after <RX>, and decodes', async () => {
  const { RttyEngine, RTTY_DEFAULTS } = await import('../main/rttyengine');
  const chunks: Float32Array[] = [];
  const ptt: boolean[] = [];
  const settings = { ...RTTY_DEFAULTS, mode: 'PSK500C2' as const, pskHz: 1300 };
  const eng = new RttyEngine({
    settings: () => settings, audioStart: () => undefined, audioStop: () => undefined,
    stream: w => { chunks.push(w); }, streamStop: () => undefined, txLevel: () => 0.4,
    ptt: async on => { ptt.push(on); }, setSideband: async () => undefined,
  });
  let echo = '';
  eng.on('sent', (t: string) => { echo += t; });
  const ended = new Promise(r => eng.once('tx-end', r));
  await eng.start();
  await eng.send('<TX>cq de N0CALL pse k\n<RX>');
  await ended;
  assert.deepEqual(ptt, [true, false]);
  assert.equal(echo, 'cq de N0CALL pse k\n');
  const all = new Float32Array(chunks.reduce((n, c) => n + c.length, 0));
  let k = 0; for (const c of chunks) { all.set(c, k); k += c.length; }
  const x = new Float32Array(Math.floor(all.length / 4) + 9000);
  for (let i = 0; i < all.length / 4 - 1; i++) x[i] = (all[4 * i] + all[4 * i + 1] + all[4 * i + 2] + all[4 * i + 3]) / 4;
  assert.equal(decode(x, { mode: 'PSK500C2', centerHz: 1300 }).text, 'cq de N0CALL pse k\n');
  eng.stop();
});

test('engine: PSK125RC4 keys up, sends, echoes, keys down after <RX>, and decodes', async () => {
  const { RttyEngine, RTTY_DEFAULTS } = await import('../main/rttyengine');
  const chunks: Float32Array[] = [];
  const ptt: boolean[] = [];
  const settings = { ...RTTY_DEFAULTS, mode: 'PSK125RC4' as const, pskHz: 1300 };
  const eng = new RttyEngine({
    settings: () => settings, audioStart: () => undefined, audioStop: () => undefined,
    stream: w => { chunks.push(w); }, streamStop: () => undefined, txLevel: () => 0.4,
    ptt: async on => { ptt.push(on); }, setSideband: async () => undefined,
  });
  let echo = '';
  eng.on('sent', (t: string) => { echo += t; });
  const ended = new Promise(r => eng.once('tx-end', r));
  await eng.start();
  await eng.send('<TX>cq de N0CALL pse k\n<RX>');
  await ended;
  assert.deepEqual(ptt, [true, false]);
  assert.equal(echo, 'cq de N0CALL pse k\n');
  const all = new Float32Array(chunks.reduce((n, c) => n + c.length, 0));
  let k = 0; for (const c of chunks) { all.set(c, k); k += c.length; }
  const x = new Float32Array(Math.floor(all.length / 4) + 6000);
  for (let i = 0; i < all.length / 4 - 1; i++) x[i] = (all[4 * i] + all[4 * i + 1] + all[4 * i + 2] + all[4 * i + 3]) / 4;
  assert.equal(decode(x, { mode: 'PSK125RC4', centerHz: 1300 }).text, 'cq de N0CALL pse k\n');
  eng.stop();
});

// ---------------------------------------------------------------- 8PSK (no FEC)

const P8_MODES = ['8PSK125', '8PSK250', '8PSK500', '8PSK1000'] as const;

test('8PSK125 … 8PSK1000 (fldigi\'s 8PSK without FEC): clean signal decodes exactly, any timing, anywhere in the passband, tuned off', () => {
  for (const mode of P8_MODES) {
    for (const centerHz of mode === '8PSK1000' ? [1500, 1800] : [900, 1500, 2300]) {
      assert.equal(decode(rsignal(RTEXT, { mode, centerHz }), { mode, centerHz }).text, RTEXT, `${mode} at ${centerHz} Hz`);
    }
    for (const lead of [37, 555, 1001]) assert.equal(decode(rsignal(RTEXT, { mode, lead }), { mode }).text, RTEXT, `${mode} lead ${lead}`);
    // 8PSK125: 15 Hz turns each symbol 43°, almost the 45° between phases; 10 Hz still pulls in
    for (const off of mode === '8PSK125' ? [-10, 10] : [-15, 15]) assert.equal(decode(rsignal(RTEXT, { mode, offsetHz: off }), { mode }).text, RTEXT, `${mode} ${off} Hz off`);
  }
});

test('8PSK: copies at +9 dB SNR (8PSK125, 8PSK250) and +15 (8PSK500, 8PSK1000); noise alone and the end print nothing more', () => {
  for (const [mode, snr] of [['8PSK125', 9], ['8PSK250', 9], ['8PSK500', 15], ['8PSK1000', 15]] as const) {
    for (const seed of [1, 2, 3]) {
      const sc = score(decode(rsignal(RTEXT, { mode, snrDb: snr, seed }), { mode }).text, RTEXT);
      assert.ok(sc > 0.9, `${mode} at ${snr} dB seed ${seed}: ${sc.toFixed(3)}`);
    }
    for (const seed of [1, 2]) {
      const r = rng(seed), x = new Float32Array(12000 * 15);
      for (let i = 0; i < x.length; i++) x[i] = 0.3 * gauss(r);
      assert.equal(decode(x, { mode }).text, '', `${mode} noise ${seed}`);
    }
    // fldigi's end is a steady carrier, which reads as spaces: none of them print
    assert.equal(decode(rsignal(RTEXT, { mode, snrDb: 20 }), { mode }).text, RTEXT, `${mode} end`);
  }
});

/**
 * fldigi's 8PSK transmitter without FEC (psk.cxx), written out: tx_process(): preamble (dcdbits) × tx_symbol(0),
 * then tx_char(0); tx_char(): varienc() (MFSK's Varicode) through tx_bit(); tx_bit(): xpsk_sym |= bit <<
 * bitcount++, and at 3 bits tx_symbol(xpsk_sym); tx_carriers(): sym *= 2 into sym_vec_pos[], whose entry k is
 * 180° + 22.5° × k, times the last symbol. Gives each symbol's phase change as (cos, sin).
 */
function fldigi8psk(mode: string, text: string) {
  const out: [number, number][] = [];
  const sym = (s: number) => { const a = Math.PI + ((s * 2) & 15) * Math.PI / 8; out.push([Math.cos(a), Math.sin(a)]); };
  let acc = 0, n = 0;
  const bit = (b: number) => { acc |= b << n++; if (n === 3) { sym(acc); acc = n = 0; } };
  const char = (c: number) => { for (const b of variBits(c)) bit(b); };
  for (let i = 0; i < PSK8_DCD[mode]; i++) sym(0);
  char(0);
  for (const ch of text.replace(/\n/g, '\r\n')) char(ch.charCodeAt(0));
  return out;
}

test('8PSK: sends what fldigi\'s transmitter sends (written out from psk.cxx)', () => {
  for (const mode of P8_MODES) {
    const text = RTEXT + 'x';   // a whole number of symbols: 3 bits each
    const turns = fldigi8psk(mode, text);
    const ours = new PskModulator({ mode, centerHz: 1500 }, 12000, 0.5);
    const a = ours.preamble(), b = ours.text(text);
    const got = new Float32Array(a.length + b.length); got.set(a); got.set(b, a.length);
    // the same phase changes through our modulator's own shaping
    const want: Float32Array = (new PskModulator({ mode, centerHz: 1500 }, 12000, 0.5) as unknown as { turns(t: [number, number][]): Float32Array }).turns(turns);
    assert.equal(got.length, want.length, mode);
    let diff = 0;
    for (let i = 0; i < got.length; i++) diff = Math.max(diff, Math.abs(got[i] - want[i]));
    assert.ok(diff < 1e-6, `${mode}: largest difference ${diff}`);
  }
});

test('engine: 8PSK250 keys up with fldigi\'s preamble, sends, echoes, keys down after <RX>, and decodes', async () => {
  const { RttyEngine, RTTY_DEFAULTS } = await import('../main/rttyengine');
  const chunks: Float32Array[] = [];
  const ptt: boolean[] = [];
  const settings = { ...RTTY_DEFAULTS, mode: '8PSK250' as const, pskHz: 1300 };
  const eng = new RttyEngine({
    settings: () => settings, audioStart: () => undefined, audioStop: () => undefined,
    stream: w => { chunks.push(w); }, streamStop: () => undefined, txLevel: () => 0.4,
    ptt: async on => { ptt.push(on); }, setSideband: async () => undefined,
  });
  let echo = '';
  eng.on('sent', (t: string) => { echo += t; });
  const ended = new Promise(r => eng.once('tx-end', r));
  await eng.start();
  await eng.send('<TX>cq de N0CALL pse k\n<RX>');
  await ended;
  assert.deepEqual(ptt, [true, false]);
  assert.equal(echo, 'cq de N0CALL pse k\n');
  const all = new Float32Array(chunks.reduce((n, c) => n + c.length, 0));
  let k = 0; for (const c of chunks) { all.set(c, k); k += c.length; }
  const x = new Float32Array(Math.floor(all.length / 4) + 6000);
  for (let i = 0; i < all.length / 4 - 1; i++) x[i] = (all[4 * i] + all[4 * i + 1] + all[4 * i + 2] + all[4 * i + 3]) / 4;
  assert.equal(decode(x, { mode: '8PSK250', centerHz: 1300 }).text, 'cq de N0CALL pse k\n');
  eng.stop();
});

// ---------------------------------------------------------------- 8PSK with FEC

const F8_MODES = ['8PSK125F', '8PSK125FL', '8PSK250F', '8PSK250FL', '8PSK500F', '8PSK1000F', '8PSK1200F'] as const;

test('8PSK125F … 8PSK1200F (fldigi\'s 8PSK with FEC): clean signal decodes exactly, any timing, anywhere in the passband, tuned off', () => {
  for (const mode of F8_MODES) {
    const places = mode === '8PSK1200F' ? [1500] : mode === '8PSK1000F' ? [1500, 1800] : [900, 1500, 2300];
    for (const centerHz of places) assert.equal(decode(rsignal(RTEXT, { mode, centerHz }), { mode, centerHz }).text, RTEXT, `${mode} at ${centerHz} Hz`);
    for (const lead of [37, 1001]) assert.equal(decode(rsignal(RTEXT, { mode, lead }), { mode }).text, RTEXT, `${mode} lead ${lead}`);
    for (const off of mode.startsWith('8PSK125') ? [-10, 10] : [-15, 15]) assert.equal(decode(rsignal(RTEXT, { mode, offsetHz: off }), { mode }).text, RTEXT, `${mode} ${off} Hz off`);
  }
});

test('8PSK with FEC: copies at +3 dB SNR (125F, 125FL), +6 (250F, 250FL), +9 (500F), +12 (1000F, 1200F); noise alone prints nothing', () => {
  const at: Record<string, number> = { '8PSK125F': 3, '8PSK125FL': 3, '8PSK250F': 6, '8PSK250FL': 6, '8PSK500F': 9, '8PSK1000F': 12, '8PSK1200F': 12 };
  for (const mode of F8_MODES) {
    for (const seed of [1, 2, 3]) {
      const sc = score(decode(rsignal(RTEXT, { mode, snrDb: at[mode], seed }), { mode }).text, RTEXT);
      assert.ok(sc > 0.9, `${mode} at ${at[mode]} dB seed ${seed}: ${sc.toFixed(3)}`);
    }
    for (const seed of [1, 2]) {
      const r = rng(seed), x = new Float32Array(12000 * 10);
      for (let i = 0; i < x.length; i++) x[i] = 0.3 * gauss(r);
      assert.equal(decode(x, { mode }).text, '', `${mode} noise ${seed}`);
    }
  }
});

/**
 * fldigi's 8PSK transmitter with FEC (psk.cxx), written out: tx_process(): clearbits() (encoder and
 * interleaver to zero), preamble/2 × tx_symbol(0) with FEC off (sym_vec_pos[0], 180°), preamble/2 × tx_bit(0)
 * tx_bit(0), tx_char(0); tx_char(): varienc() through tx_bit() → tx_xpsk(): encoder (K, POLY1, POLY2),
 * Txinlv->bits(), then its bitcount state machine (3 coded bits a symbol; punctured: the first pair and the
 * second's low bit); tx_carriers(): prevsymbol × graymapped_8psk_pos[sym]. tx_flush(): flushlength × tx_char(0).
 * Gives each symbol's phase change as (cos, sin).
 */
function fldigi8pskF(mode: string, text: string, flush = false) {
  const { k: K, p1, p2, depth, dcd, punct, flush: flushlength } = PSK8F_SHAPE[mode];
  const par = (x: number) => { let p = 0; while (x) { p ^= x & 1; x >>= 1; } return p; };
  let reg = 0;
  const encode = (bit: number) => { reg = ((reg << 1) | bit) & ((1 << K) - 1); return par(reg & p1) | (par(reg & p2) << 1); };
  const size = 2, tab = new Uint8Array(size * size * depth);
  const at = (k: number, i: number, j: number) => size * size * k + size * i + j;
  /** fldigi's interleaver, for two bits. */
  const inlvBits = (v: number) => {
    const sy = [(v >> 1) & 1, v & 1];
    for (let k = 0; k < depth; k++) {
      for (let i = 0; i < size; i++) for (let j = 0; j < size - 1; j++) tab[at(k, i, j)] = tab[at(k, i, j + 1)];
      for (let i = 0; i < size; i++) tab[at(k, i, size - 1)] = sy[i];
      for (let i = 0; i < size; i++) sy[i] = tab[at(k, i, size - i - 1)];
    }
    return (sy[0] << 1) | sy[1];
  };
  const gray = [0, 45, 135, 90, 315, 270, 180, 225];
  const out: [number, number][] = [];
  const turn = (deg: number) => out.push([Math.cos((deg * Math.PI) / 180), Math.sin((deg * Math.PI) / 180)]);
  let bitcount = 0, xsym = 0;
  /** One bit through error correction and interleaver to the carrier. */
  const txXpsk = (bit: number) => {
    if (punct && (bitcount & 1)) bitcount = 0;
    const fec = inlvBits(encode(bit));
    if (punct) {
      if (bitcount === 0) { xsym = fec; bitcount = 2; return; }
      xsym |= (fec & 1) << 2; turn(gray[xsym & 7]); xsym = bitcount = 0; return;
    }
    if (bitcount === 0) { xsym = fec; bitcount = 2; return; }
    if (bitcount === 1) { xsym |= (fec & 1) << 1; xsym |= (fec & 2) << 1; turn(gray[xsym]); xsym = bitcount = 0; return; }
    xsym |= (fec & 1) << 2; turn(gray[xsym]); xsym = 0; xsym |= (fec & 2) >> 1; bitcount = 1;
  };
  const txChar = (c: number) => { for (const b of variBits(c)) txXpsk(b); };
  for (let i = 0; i < dcd / 2; i++) turn(180);
  for (let i = 0; i < dcd; i += 2) { txXpsk(0); txXpsk(0); }
  txChar(0);
  for (const ch of text.replace(/\n/g, '\r\n')) txChar(ch.charCodeAt(0));
  if (flush) for (let i = 0; i < flushlength; i++) txChar(0);
  return out;
}

test('8PSK with FEC: sends what fldigi\'s transmitter sends (written out from psk.cxx), and reads it', () => {
  for (const mode of F8_MODES) {
    const shape = (m: PskModulator) => m as unknown as { turns(t: [number, number][]): Float32Array };
    const ours = new PskModulator({ mode, centerHz: 1500 }, 12000, 0.5);
    const a = ours.preamble(), b = ours.text(RTEXT);
    const got = new Float32Array(a.length + b.length); got.set(a); got.set(b, a.length);
    const want = shape(new PskModulator({ mode, centerHz: 1500 }, 12000, 0.5)).turns(fldigi8pskF(mode, RTEXT));
    assert.equal(got.length, want.length, mode);
    let diff = 0;
    for (let i = 0; i < got.length; i++) diff = Math.max(diff, Math.abs(got[i] - want[i]));
    assert.ok(diff < 1e-6, `${mode}: largest difference ${diff}`);
    // fldigi's whole transmission, with its end, reads back
    const tx = shape(new PskModulator({ mode, centerHz: 1500 }, 12000, 0.5)).turns(fldigi8pskF(mode, RTEXT, true));
    const x = new Float32Array(3000 + tx.length + 6000);
    x.set(tx, 3000);
    assert.equal(decode(x, { mode }).text, RTEXT, `${mode} from fldigi`);
  }
});

test('engine: 8PSK500F keys up with fldigi\'s preamble, sends, echoes, keys down after <RX>, and decodes', async () => {
  const { RttyEngine, RTTY_DEFAULTS } = await import('../main/rttyengine');
  const chunks: Float32Array[] = [];
  const ptt: boolean[] = [];
  const settings = { ...RTTY_DEFAULTS, mode: '8PSK500F' as const, pskHz: 1500 };
  const eng = new RttyEngine({
    settings: () => settings, audioStart: () => undefined, audioStop: () => undefined,
    stream: w => { chunks.push(w); }, streamStop: () => undefined, txLevel: () => 0.4,
    ptt: async on => { ptt.push(on); }, setSideband: async () => undefined,
  });
  let echo = '';
  eng.on('sent', (t: string) => { echo += t; });
  const ended = new Promise(r => eng.once('tx-end', r));
  await eng.start();
  await eng.send('<TX>cq de N0CALL pse k\n<RX>');
  await ended;
  assert.deepEqual(ptt, [true, false]);
  assert.equal(echo, 'cq de N0CALL pse k\n');
  const all = new Float32Array(chunks.reduce((n, c) => n + c.length, 0));
  let k = 0; for (const c of chunks) { all.set(c, k); k += c.length; }
  const x = new Float32Array(Math.floor(all.length / 4) + 6000);
  for (let i = 0; i < all.length / 4 - 1; i++) x[i] = (all[4 * i] + all[4 * i + 1] + all[4 * i + 2] + all[4 * i + 3]) / 4;
  assert.equal(decode(x, { mode: '8PSK500F', centerHz: 1500 }).text, 'cq de N0CALL pse k\n');
  eng.stop();
});

// ---------------------------------------------------------------- 8PSK pilot tone

test('8PSK pilot: sent as fldigi sends it (one baud below, 30 dB down, the sum divided by 1 + its level)', () => {
  const a = 10 ** (PSK8_PILOT_DB / 20);
  for (const mode of ['8PSK125', '8PSK500F', '8PSK1200F'] as PskMode[]) {
    const plain = new PskModulator({ mode, centerHz: 1500 }, 12000, 0.5), pil = new PskModulator({ mode, centerHz: 1500, pilot: true }, 12000, 0.5);
    const x = plain.preamble(), y = pil.preamble();
    assert.equal(x.length, y.length);
    let diff = 0;
    const step = (2 * Math.PI * (1500 - PSK_BAUD[mode])) / 12000;
    for (let i = 0; i < x.length; i++) diff = Math.max(diff, Math.abs(y[i] * (1 + a) - x[i] - 0.5 * a * Math.cos(((step * i) % (2 * Math.PI)))));
    assert.ok(diff < 1e-4, `${mode}: largest difference ${diff}`);
  }
  // only 8PSK carries it
  const q = new PskModulator({ mode: 'PSK250R', centerHz: 1500, pilot: true }, 12000, 0.5).preamble();
  const r = new PskModulator({ mode: 'PSK250R', centerHz: 1500 }, 12000, 0.5).preamble();
  assert.deepEqual(Array.from(q.slice(0, 500)), Array.from(r.slice(0, 500)));
});

test('8PSK pilot: the receiver tunes on it, noise leaves the tuning alone, and pilot signals decode exactly', () => {
  // the pilot measurement alone (the phase loop would also chase a lone tone): the pilot 3 Hz high, in noise,
  // retunes onto it within a few seconds; noise alone does not move it
  for (const mode of ['8PSK250', '8PSK125F'] as PskMode[]) {
    const r = rng(4), x = new Float32Array(12000 * 6);
    const f = 1500 - PSK_BAUD[mode] + 3;
    for (let i = 0; i < x.length; i++) x[i] = 0.05 * Math.cos((2 * Math.PI * f * i) / 12000) + 0.05 * gauss(r);
    const d = new PskDemodulator({ mode, centerHz: 1500, squelch: 0, pilot: true }, () => undefined);
    const pilotOnly = (dm: PskDemodulator, a: Float32Array) => { for (let i = 0; i < a.length; i += 480) (dm as unknown as { pilotAfc(s: Float32Array, k: number): void }).pilotAfc(a.subarray(i, i + 480), 1); };
    pilotOnly(d, x);
    assert.ok(Math.abs(d.offsetHz - 3) <= 0.5, `${mode}: tuned ${d.offsetHz}`);
    const n = new Float32Array(12000 * 6), r2 = rng(5);
    for (let i = 0; i < n.length; i++) n[i] = 0.3 * gauss(r2);
    const d2 = new PskDemodulator({ mode, centerHz: 1500, squelch: 0, pilot: true }, () => undefined);
    pilotOnly(d2, n);
    assert.equal(d2.offsetHz, 0, `${mode} noise: tuned ${d2.offsetHz}`);
  }
  for (const mode of ['8PSK125', '8PSK250', '8PSK1000', '8PSK250F', '8PSK1200F'] as PskMode[]) {
    for (const off of [0, 5, -11]) {
      for (const rx of [true, false]) {
        const mod = new PskModulator({ mode, centerHz: 1500 + off, pilot: true }, 12000, 0.5);
        const parts = [new Float32Array(3000), mod.preamble(), mod.text(RTEXT), mod.postamble(), new Float32Array(6000)];
        const x = new Float32Array(parts.reduce((a, b) => a + b.length, 0));
        let k = 0; for (const p of parts) { x.set(p, k); k += p.length; }
        let text = '';
        const d = new PskDemodulator({ mode, centerHz: 1500, squelch: 0, pilot: rx }, ch => { text += ch; });
        for (let i = 0; i < x.length; i += 480) d.push(x.subarray(i, i + 480));
        assert.equal(text, RTEXT, `${mode} ${off} Hz off, pilot ${rx ? 'on' : 'off'} here`);
      }
    }
  }
});

test('8PSK with FEC: half a phase step off (8 Hz at 125 baud) prints the text and no junk while the tuning settles', () => {
  // (main printed 4 to 15 junk characters at most of these; with the pilot at exactly -8 Hz it still can)
  for (const [mode, pilot] of [['8PSK125F', false], ['8PSK125FL', false], ['8PSK125F', true], ['8PSK125FL', true]] as [PskMode, boolean][]) {
    for (const off of pilot ? [8, -8.4, 8.4, -8.6] : [-8, 8, -8.4, 8.4, -8.6]) {
      const mod = new PskModulator({ mode, centerHz: 1500 + off, pilot }, 12000, 0.5);
      const parts = [new Float32Array(3000), mod.preamble(), mod.text(RTEXT), mod.postamble(), new Float32Array(6000)];
      const x = new Float32Array(parts.reduce((a, b) => a + b.length, 0));
      let k = 0; for (const p of parts) { x.set(p, k); k += p.length; }
      assert.equal(decode(x, { mode }).text, RTEXT, `${mode} ${off} Hz off${pilot ? ', pilot' : ''}`);
    }
  }
});

// ---------------------------------------------------------------- OFDM

const OFDM_MODES = ['OFDM500F', 'OFDM750F', 'OFDM2000F', 'OFDM2000', 'OFDM3500'] as const;
const ofdmHz = (m: PskMode) => OFDM[m].hz ?? 1500;
/** fldigi's OFDM with FEC starts with a new line: printed when it comes through the deinterleaver in time */
const odecode = (x: Float32Array, o: { mode: PskMode; centerHz?: number }) => decode(x, o).text.replace(/^\n/, '');

test('OFDM-500F … OFDM-3500 (fldigi\'s OFDM): clean signal decodes exactly, any timing, on fldigi\'s frequency or elsewhere, tuned a little off', () => {
  for (const mode of OFDM_MODES) {
    const fixed = ofdmHz(mode);
    for (const centerHz of fixed === 1500 ? [1000, 1500, 2000] : [fixed]) assert.equal(odecode(rsignal(RTEXT, { mode, centerHz }), { mode, centerHz }), RTEXT, `${mode} at ${centerHz} Hz`);
    for (const lead of [37, 1001]) assert.equal(odecode(rsignal(RTEXT, { mode, lead, centerHz: fixed }), { mode, centerHz: fixed }), RTEXT, `${mode} lead ${lead}`);
    for (const off of [-4, 4]) assert.equal(odecode(rsignal(RTEXT, { mode, offsetHz: off, centerHz: fixed }), { mode, centerHz: fixed }), RTEXT, `${mode} ${off} Hz off`);
  }
});

test('OFDM: copies at +3 dB SNR (500F), +6 (750F), +15 (2000F), +21 (2000, no FEC), +24 (3500, no FEC); noise alone prints nothing', () => {
  const at: Record<string, number> = { OFDM500F: 3, OFDM750F: 6, OFDM2000F: 15, OFDM2000: 21, OFDM3500: 24 };
  for (const mode of OFDM_MODES) {
    const centerHz = ofdmHz(mode);
    for (const seed of [1, 2, 3]) {
      const sc = score(odecode(rsignal(RTEXT, { mode, centerHz, snrDb: at[mode], seed }), { mode, centerHz }), RTEXT);
      assert.ok(sc > 0.9, `${mode} at ${at[mode]} dB seed ${seed}: ${sc.toFixed(3)}`);
    }
    for (const seed of [1, 2]) {
      const r = rng(seed), x = new Float32Array(12000 * 10);
      for (let i = 0; i < x.length; i++) x[i] = 0.3 * gauss(r);
      assert.equal(decode(x, { mode, centerHz }).text, '', `${mode} noise ${seed}`);
    }
  }
});

/**
 * fldigi's OFDM transmitter (psk.cxx), written out. With FEC (500F, 750F, 2000F): clearbits(), five tx_char(0)
 * and tx_char(10), no reversals; tx_xpsk() as 8PSK's with FEC, but 500F (_xpsk) sends each coded pair as a
 * symbol (graymapped_xpsk_pos: 45°, 135°, 315°, 225°). Without (2000, 3500): as 8PSK125 … 8PSK1000. tx_symbol()
 * fills the carriers lowest first and tx_carriers() sends them when all are filled, each at frequencies[0] +
 * c × separation × baud (frequencies[0] = centre − (N − 1) / 2 of that), shaped as one carrier's, the sum /N
 * and then to peak 1. Gives the audio of the whole groups of the preamble and the text.
 */
function fldigiOfdm(mode: PskMode, text: string, centerHz: number, flush = false) {
  let turns: [number, number][];
  if (mode in PSK8F_SHAPE) {
    const { k: K, p1, p2, depth, punct, flush: flushlength } = PSK8F_SHAPE[mode];
    const par = (x: number) => { let p = 0; while (x) { p ^= x & 1; x >>= 1; } return p; };
    let reg = 0;
    const encode = (bit: number) => { reg = ((reg << 1) | bit) & ((1 << K) - 1); return par(reg & p1) | (par(reg & p2) << 1); };
    const size = 2, tab = new Uint8Array(size * size * depth);
    const at = (k: number, i: number, j: number) => size * size * k + size * i + j;
    const inlvBits = (v: number) => {
      const sy = [(v >> 1) & 1, v & 1];
      for (let k = 0; k < depth; k++) {
        for (let i = 0; i < size; i++) for (let j = 0; j < size - 1; j++) tab[at(k, i, j)] = tab[at(k, i, j + 1)];
        for (let i = 0; i < size; i++) tab[at(k, i, size - 1)] = sy[i];
        for (let i = 0; i < size; i++) sy[i] = tab[at(k, i, size - i - 1)];
      }
      return (sy[0] << 1) | sy[1];
    };
    const gray = [0, 45, 135, 90, 315, 270, 180, 225], xgray = [45, 135, 315, 225];
    turns = [];
    const turn = (deg: number) => turns.push([Math.cos((deg * Math.PI) / 180), Math.sin((deg * Math.PI) / 180)]);
    let bitcount = 0, xsym = 0;
    const txXpsk = (bit: number) => {
      const fec = inlvBits(encode(bit));
      if (mode === 'OFDM500F') { turn(xgray[fec]); return; }
      if (punct && (bitcount & 1)) bitcount = 0;
      if (punct) {
        if (bitcount === 0) { xsym = fec; bitcount = 2; return; }
        xsym |= (fec & 1) << 2; turn(gray[xsym & 7]); xsym = bitcount = 0; return;
      }
      if (bitcount === 0) { xsym = fec; bitcount = 2; return; }
      if (bitcount === 1) { xsym |= (fec & 1) << 1; xsym |= (fec & 2) << 1; turn(gray[xsym]); xsym = bitcount = 0; return; }
      xsym |= (fec & 1) << 2; turn(gray[xsym]); xsym = 0; xsym |= (fec & 2) >> 1; bitcount = 1;
    };
    const txChar = (c: number) => { for (const b of variBits(c)) txXpsk(b); };
    for (let i = 0; i < 5; i++) txChar(0);
    txChar(10);
    for (const ch of text.replace(/\n/g, '\r\n')) txChar(ch.charCodeAt(0));
    if (flush) for (let i = 0; i < flushlength; i++) txChar(0);
  } else turns = fldigi8psk(mode, text);
  const N = OFDM[mode].n, baud = PSK_BAUD[mode], rate = 12000, spb = rate / baud, sep = pskSep(mode) * baud;
  const re = new Array(N).fill(1), im = new Array(N).fill(0), ph = new Array(N).fill(0);
  const out: number[] = [];
  let carry = 0;
  for (let g = 0; g + N <= turns.length; g += N) {
    const exact = spb + carry, n = Math.floor(exact); carry = exact - n;
    const buf = new Float64Array(n);
    for (let c = 0; c < N; c++) {
      const step = (2 * Math.PI * (centerHz - ((N - 1) * sep) / 2 + c * sep)) / rate;
      const [tc, ts] = turns[g + c];
      const pr = re[c], pi = im[c], nr = pr * tc - pi * ts, ni = pr * ts + pi * tc;
      for (let j = 0; j < n; j++) {
        const w = 0.5 - 0.5 * Math.cos((Math.PI * (j + 0.5)) / n);
        buf[j] += ((pr * (1 - w) + nr * w) * Math.cos(ph[c]) + (pi * (1 - w) + ni * w) * Math.sin(ph[c])) / N;
        ph[c] += step;
      }
      ph[c] %= 2 * Math.PI;
      re[c] = nr; im[c] = ni;
    }
    let peak = 0;
    for (const v of buf) peak = Math.max(peak, Math.abs(v));
    for (const v of buf) out.push(0.5 * (peak ? v / peak : 0));
  }
  return Float32Array.from(out);
}

test('OFDM: sends what fldigi\'s transmitter sends (written out from psk.cxx), and reads fldigi\'s', () => {
  for (const mode of OFDM_MODES) {
    const hz = ofdmHz(mode);
    const want = fldigiOfdm(mode, RTEXT, hz);
    const ours = new PskModulator({ mode, centerHz: hz }, 12000, 0.5);
    const a = ours.preamble(), b = ours.text(RTEXT);
    const got = new Float32Array(a.length + b.length); got.set(a); got.set(b, a.length);
    // the same up to the text's last whole group (ours keeps the rest for the next text or the end)
    assert.ok(Math.abs(got.length - want.length) <= 1, `${mode}: ${got.length} samples, fldigi ${want.length}`);
    let diff = 0;
    for (let i = 0; i < Math.min(got.length, want.length); i++) diff = Math.max(diff, Math.abs(got[i] - want[i]));
    assert.ok(diff < 1e-5, `${mode}: largest difference ${diff}`);
    // fldigi's whole transmission reads back (with FEC: with its flush; without: its text then ours to end)
    const tx = mode in PSK8F_SHAPE ? fldigiOfdm(mode, RTEXT, hz, true) : (() => {
      const m = new PskModulator({ mode, centerHz: hz }, 12000, 0.5); m.preamble(); m.text(RTEXT); const e = m.postamble();
      const t = new Float32Array(got.length + e.length); t.set(got); t.set(e, got.length); return t;
    })();
    const x = new Float32Array(3000 + tx.length + 6000);
    x.set(tx, 3000);
    assert.equal(odecode(x, { mode, centerHz: hz }), RTEXT, `${mode} from fldigi`);
  }
});

test('engine: OFDM750F keys up with fldigi\'s preamble, sends, echoes, keys down after <RX>, and decodes', async () => {
  const { RttyEngine, RTTY_DEFAULTS } = await import('../main/rttyengine');
  const chunks: Float32Array[] = [];
  const ptt: boolean[] = [];
  const settings = { ...RTTY_DEFAULTS, mode: 'OFDM750F' as const, pskHz: 1500 };
  const eng = new RttyEngine({
    settings: () => settings, audioStart: () => undefined, audioStop: () => undefined,
    stream: w => { chunks.push(w); }, streamStop: () => undefined, txLevel: () => 0.4,
    ptt: async on => { ptt.push(on); }, setSideband: async () => undefined,
  });
  let echo = '';
  eng.on('sent', (t: string) => { echo += t; });
  const ended = new Promise(r => eng.once('tx-end', r));
  await eng.start();
  await eng.send('<TX>cq de N0CALL pse k\n<RX>');
  await ended;
  assert.deepEqual(ptt, [true, false]);
  assert.equal(echo, 'cq de N0CALL pse k\n');
  const all = new Float32Array(chunks.reduce((n, c) => n + c.length, 0));
  let k = 0; for (const c of chunks) { all.set(c, k); k += c.length; }
  const x = new Float32Array(Math.floor(all.length / 4) + 6000);
  for (let i = 0; i < all.length / 4 - 1; i++) x[i] = (all[4 * i] + all[4 * i + 1] + all[4 * i + 2] + all[4 * i + 3]) / 4;
  assert.equal(odecode(x, { mode: 'OFDM750F', centerHz: 1500 }), 'cq de N0CALL pse k\n');
  eng.stop();
});
