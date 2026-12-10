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
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { VARICODE, encodeVaricode, VaricodeDecoder, PskModulator, PskDemodulator, PskMode, QpskEncoder, QpskViterbi, QPSK_DELAY, QPSK_OUT } from '../main/psk';

const TEXT = 'CQ CQ de NA7KR NA7KR pse k\nUR RST 599 - Name Kevin, QTH Salem OR (CN84) 73! [test] ~ok? 100% @14.070\n';

function rng(seed: number) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}
function gauss(r: () => number) { return Math.sqrt(-2 * Math.log(r() + 1e-12)) * Math.cos(2 * Math.PI * r()); }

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
