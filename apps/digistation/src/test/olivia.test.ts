/**
 * File Name olivia.test.ts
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
 * Purpose : Tests the Olivia and Contestia modem.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CONTESTIA_PRESETS, OLIVIA_PRESETS, OliviaDemodulator, contestiaChar, contestiaCode, OliviaModulator, oliviaChars, oliviaDecodeBlock, oliviaEncodeBlock, oliviaShape,
} from '../main/olivia';

// Most of these tests prove that our transmitter and receiver agree with each other (and how they cope with
// noise, timing and tuning). The first one checks the block coding against a copy of fldigi's encoder.

const TEXT = 'CQ CQ de NA7KR NA7KR pse k\nUR RST 599 - Name Kevin, QTH Salem OR (CN84) 73! [test] ~ok? 100% @14.070\n';

/** Random numbers that are the same at every run. */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}
function gauss(r: () => number) { return Math.sqrt(-2 * Math.log(r() + 1e-12)) * Math.cos(2 * Math.PI * r()); }

/** Our transmitter, the way the engine sends: two blocks of NULs, the text, a NUL block, the faded tail; 12 kHz out. */
function signal(text: string, o: { preset?: string; snrDb?: number; centerHz?: number; lead?: number; seed?: number; trail?: number; contestia?: boolean } = {}) {
  const preset = o.preset ?? '16/500';
  const mod = new OliviaModulator({ preset, centerHz: o.centerHz ?? 1500, contestia: o.contestia }, 48000, 0.5);
  const chars = oliviaChars(text, o.contestia);
  const parts: Float32Array[] = [mod.block([]), mod.block([])];
  for (let i = 0; i < chars.length; i += mod.bps) parts.push(mod.block(chars.slice(i, i + mod.bps)));
  parts.push(mod.block([]), mod.flush());
  const lead = (o.lead ?? 0) * 4;
  const n48 = parts.reduce((n, a) => n + a.length, 0) + lead + 4 * (o.trail ?? 12000);
  const hi = new Float32Array(n48);
  let k = lead;
  for (const a of parts) { hi.set(a, k); k += a.length; }
  const out = new Float32Array(Math.floor(n48 / 4));
  for (let i = 0; i < out.length; i++) out[i] = (hi[4 * i] + hi[4 * i + 1] + hi[4 * i + 2] + hi[4 * i + 3]) / 4;
  if (o.snrDb !== undefined) {
    // SNR in 3 kHz, as WSJT-X and fldigi quote it: signal power 0.125, noise spread over 6 kHz
    const r = rng(o.seed ?? 1);
    const sigma = Math.sqrt((0.125 / 10 ** (o.snrDb / 10)) * 2);
    for (let i = 0; i < out.length; i++) out[i] += sigma * gauss(r);
  }
  return out;
}

/** Runs audio through the receiver in pieces, as the sound card gives it. */
function decode(audio: Float32Array, o: { preset?: string; centerHz?: number; squelch?: number; contestia?: boolean } = {}) {
  let text = '';
  const d = new OliviaDemodulator({ preset: o.preset ?? '16/500', centerHz: o.centerHz ?? 1500, squelch: o.squelch ?? 0, contestia: o.contestia }, ch => { text += ch; });
  for (let i = 0; i < audio.length; i += 480) d.push(audio.subarray(i, i + 480));
  return { text, locked: d.isLocked, quality: d.quality };
}

/** how much of the text came through: longest common subsequence / length */
function score(got: string, want: string) {
  const prev = new Array(want.length + 1).fill(0);
  for (let i = 1; i <= got.length; i++) {
    let diag = 0;
    for (let j = 1; j <= want.length; j++) {
      const t = prev[j];
      prev[j] = got[i - 1] === want[j - 1] ? diag + 1 : Math.max(prev[j], prev[j - 1]);
      diag = t;
    }
  }
  return prev[want.length] / Math.max(got.length, want.length);
}

/** fldigi's MFSK_Encoder::EncodeBlock (pj_mfsk.h), written out: the bits of each symbol before Gray coding */
function fldigiBlock(chars: number[], bps: number, contestia: boolean) {
  const N = contestia ? 32 : 64, code = contestia ? 0xEDB88320n : 0xE257E6D0291574ECn, shift = contestia ? 5 : 13;
  const out = new Array<number>(N).fill(0);
  for (let fb = 0; fb < bps; fb++) {
    const c = chars[fb] & (2 * N - 1);
    const buf = new Array<number>(N).fill(0);
    if (c < N) buf[c] = 1; else buf[c - N] = -1;
    // IFHT
    for (let st = N / 2; st; st >>= 1) for (let p = 0; p < N; p += 2 * st) for (let q = p; q - p < st; q++) { const a = buf[q], b = buf[q + st]; buf[q] = a - b; buf[q + st] = a + b; }
    let cb = (fb * shift) & (N - 1);
    for (let t = 0; t < N; t++) { if ((code >> BigInt(cb)) & 1n) buf[t] = -buf[t]; cb = (cb + 1) & (N - 1); }
    let rot = 0;
    for (let t = 0; t < N; t++) { if (buf[t] < 0) out[t] |= 1 << ((fb + rot) % bps); rot = (rot + 1) % bps; }
  }
  return out;
}

test('block coding: the same tones as fldigi\'s encoder, Olivia and Contestia', () => {
  const r = rng(5), gray = (x: number) => x ^ (x >> 1);
  for (const contestia of [false, true]) {
    for (let k = 0; k < 300; k++) {
      const bps = [2, 3, 4, 5][k % 4];
      const chars = Array.from({ length: bps }, () => Math.floor(r() * (contestia ? 64 : 128)));
      assert.deepEqual(oliviaEncodeBlock(chars, bps, contestia), fldigiBlock(chars, bps, contestia).map(gray), `${contestia} ${chars}`);
    }
  }
});

test('Contestia: fldigi\'s character table both ways (capitals; space 59, CR 60; new line sent as CR)', () => {
  assert.equal(contestiaCode('A'.charCodeAt(0)), 33);
  assert.equal(contestiaCode('a'.charCodeAt(0)), 33);
  assert.equal(contestiaCode(32), 59);
  assert.equal(contestiaCode(13), 60);
  assert.equal(contestiaCode('~'.charCodeAt(0)), '?'.charCodeAt(0) - 32);
  for (let c = 33; c <= 90; c++) assert.equal(contestiaChar(contestiaCode(c)), c);
  assert.deepEqual(oliviaChars('ok 73\n', true), [47, 43, 59, 23, 19, 60]);
});

test('Contestia: every speed copies clean, 8/250 at −12 dB SNR; text comes out in capitals', () => {
  const T = 'cq cq de k1abc k1abc pse k\nur 599 tu 73\n';
  for (const p of CONTESTIA_PRESETS) {
    const r = decode(signal(T, { preset: p, contestia: true }), { preset: p, contestia: true });
    assert.equal(r.text, T.toUpperCase(), p);
  }
  const weak = decode(signal(T, { preset: '8/250', contestia: true, snrDb: -12, seed: 3 }), { preset: '8/250', contestia: true });
  assert.ok(score(weak.text, T.toUpperCase()) > 0.95, JSON.stringify(weak.text));
});

test('Contestia: noise alone prints nothing; an Olivia signal is not taken for Contestia', () => {
  const r = rng(12);
  const x = new Float32Array(12000 * 90);
  for (let i = 0; i < x.length; i++) x[i] = 0.2 * gauss(r);
  assert.equal(decode(x, { preset: '8/250', contestia: true }).text, '');
  const o = decode(signal(TEXT, { preset: '8/250' }), { preset: '8/250', contestia: true });
  assert.equal(o.text.replace(/[^\x20-\x7e]/g, '').length, 0, JSON.stringify(o.text));
});

test('shapes: tones, bits per symbol and tone spacing of the presets', () => {
  assert.deepEqual(oliviaShape('16/500'), { tones: 16, bw: 500, bps: 4, spacing: 31.25 });
  assert.deepEqual(oliviaShape('8/250'), { tones: 8, bw: 250, bps: 3, spacing: 31.25 });
  assert.deepEqual(oliviaShape('32/1000'), { tones: 32, bw: 1000, bps: 5, spacing: 31.25 });
  assert.equal(oliviaShape('16/1000').spacing, 62.5);
  assert.equal(oliviaShape('nonsense').tones, 16, 'an unknown preset falls back to 16/500');
});

test('block coding: every character, in every position, comes back from soft bits', () => {
  for (const preset of OLIVIA_PRESETS) {
    const { bps } = oliviaShape(preset);
    for (let base = 0; base < 128; base += bps) {
      const chars = Array.from({ length: bps }, (_, j) => (base + j) % 128);
      const tones = oliviaEncodeBlock(chars, bps);
      assert.equal(tones.length, 64);
      // soft bits as the receiver builds them: +1 for a 1, −1 for a 0, from the Gray-coded tone
      const soft = tones.map(t => {
        let v = t; for (let s = 1; s < 8; s <<= 1) v ^= v >> s;
        return Array.from({ length: bps }, (_, b) => (((v >> b) & 1) ? 1 : -1));
      });
      const r = oliviaDecodeBlock(soft, bps);
      assert.deepEqual(r.chars, chars, `${preset} base ${base}`);
      assert.ok(r.ratio.every(x => x > 20), 'a clean vector stands far above the rest');
    }
  }
});

test('block coding: a block of NULs is not a steady tone (the scrambling code spreads it)', () => {
  const tones = oliviaEncodeBlock([], 4);
  assert.ok(new Set(tones).size >= 8, `only ${new Set(tones).size} different tones`);
});

test('block coding: a few wrong tones are corrected by the Walsh code', () => {
  const chars = [67, 81, 32, 100];
  const tones = oliviaEncodeBlock(chars, 4);
  const r = rng(7);
  const soft: number[][] = tones.map(t => {
    let v = t; for (let s = 1; s < 8; s <<= 1) v ^= v >> s;
    return Array.from({ length: 4 }, (_, b) => (((v >> b) & 1) ? 1 : -1));
  });
  for (let n = 0; n < 12; n++) { const i = Math.floor(r() * 64); soft[i] = soft[i].map(x => -x); }   // 12 symbols turned over
  assert.deepEqual(oliviaDecodeBlock(soft, 4).chars, chars);
});

test('text: new lines become one LF, odd characters are dropped or become ?', () => {
  assert.deepEqual(oliviaChars('A\r\nB\rC'), [65, 10, 66, 10, 67]);
  assert.deepEqual(oliviaChars('é\u0001x'), [63, 120]);
});

test('transmit: the audio keeps a steady level and stays on the tones', () => {
  const mod = new OliviaModulator({ preset: '16/500', centerHz: 1500 }, 48000, 0.5);
  const a = mod.block(oliviaChars('TEST'));
  assert.equal(a.length, 64 * 1536);
  let peak = 0;
  for (let i = 3000; i < a.length - 3000; i++) peak = Math.max(peak, Math.abs(a[i]));
  assert.ok(peak > 0.4 && peak <= 0.51, `peak ${peak}`);
  // one tone at a time (two while a symbol hands over to the next): the mean power is about that of one
  // tone at this level, 0.5² / 2 = 0.125
  let mean = 0;
  for (let i = 3000; i < a.length - 3000; i++) mean += a[i] ** 2;
  mean /= a.length - 6000;
  assert.ok(mean > 0.07 && mean < 0.14, `mean power ${mean}`);
  assert.equal(mod.flush().length, 1536);
});

for (const preset of OLIVIA_PRESETS) {
  test(`${preset}: clean loopback with an odd start, any text`, () => {
    const r = decode(signal(TEXT, { preset, lead: 4321 }), { preset });
    assert.ok(r.text.includes(TEXT), `got ${JSON.stringify(r.text)}`);
  });
}

test('16/500: copies at −10 dB SNR (3 kHz) over several noise runs and start times', () => {
  for (const seed of [1, 2, 3]) {
    const r = decode(signal(TEXT, { snrDb: -10, seed, lead: seed * 2345 }));
    assert.ok(score(r.text, TEXT) >= 0.97, `seed ${seed}: ${JSON.stringify(r.text)}`);
  }
});

test('8/250: copies at −12 dB SNR', () => {
  const r = decode(signal(TEXT, { preset: '8/250', snrDb: -12, seed: 4, lead: 999 }), { preset: '8/250' });
  assert.ok(score(r.text, TEXT) >= 0.97, JSON.stringify(r.text));
});

test('copies with the carrier set a few Hz off the signal', () => {
  for (const off of [-6, 6]) {
    const r = decode(signal(TEXT, { snrDb: -4, seed: 5, centerHz: 1500 + off, lead: 777 }));
    assert.ok(score(r.text, TEXT) >= 0.97, `off ${off}: ${JSON.stringify(r.text)}`);
  }
});

test('a second transmission after a gap is found again', () => {
  const one = signal(TEXT, { snrDb: -6, seed: 8, trail: 12000 * 40 });
  const two = signal('SECOND OVER\n', { snrDb: -6, seed: 9, lead: 1000 });
  const all = new Float32Array(one.length + two.length);
  all.set(one, 0); all.set(two, one.length);
  const r = decode(all);
  assert.ok(r.text.includes(TEXT), 'first');
  assert.ok(r.text.includes('SECOND OVER'), `second: ${JSON.stringify(r.text.slice(-60))}`);
});

test('noise alone prints nothing and does not lock', () => {
  const r = rng(11);
  const x = new Float32Array(12000 * 90);
  for (let i = 0; i < x.length; i++) x[i] = 0.2 * gauss(r);
  const d = decode(x);
  assert.equal(d.text, '');
  assert.equal(d.locked, false);
});

test('the wrong preset prints nothing', () => {
  const r = decode(signal(TEXT, { preset: '16/500' }), { preset: '32/1000' });
  assert.equal(r.text.replace(/[^\x20-\x7e]/g, '').length, 0, JSON.stringify(r.text));
});

test('engine: sends blocks in Olivia mode, echoes what went out, keys down after <RX>, and it decodes', async () => {
  const { RttyEngine, RTTY_DEFAULTS } = await import('../main/rttyengine');
  const chunks: Float32Array[] = [];
  const ptt: boolean[] = [];
  const settings = { ...RTTY_DEFAULTS, mode: 'OLIVIA' as const, oliviaPreset: '8/250', oliviaHz: 1400 };
  const eng = new RttyEngine({
    settings: () => settings, audioStart: () => undefined, audioStop: () => undefined,
    stream: w => { chunks.push(w); }, streamStop: () => undefined, txLevel: () => 0.4,
    ptt: async on => { ptt.push(on); }, setSideband: async () => undefined,
  });
  let echo = '';
  eng.on('sent', (t: string) => { echo += t; });
  const ended = new Promise(r => eng.once('tx-end', r));
  await eng.start();
  await eng.send('<TX>CQ DE NA7KR\n<RX>');
  await ended;
  assert.deepEqual(ptt, [true, false]);
  assert.equal(echo, 'CQ DE NA7KR\n');
  assert.equal(eng.transmitting, false);
  // what went to the sound card (48 kHz) decodes back to the text at 12 kHz
  const all = new Float32Array(chunks.reduce((n, c) => n + c.length, 0));
  let k = 0; for (const c of chunks) { all.set(c, k); k += c.length; }
  const x = new Float32Array(Math.floor(all.length / 4) + 24000);
  for (let i = 0; i < all.length / 4 - 1; i++) x[i] = (all[4 * i] + all[4 * i + 1] + all[4 * i + 2] + all[4 * i + 3]) / 4;
  const r = decode(x, { preset: '8/250', centerHz: 1400 });
  assert.equal(r.text, 'CQ DE NA7KR\n');
  eng.stop();
});

test('engine: Contestia mode sends 32-symbol blocks that decode as Contestia', async () => {
  const { RttyEngine, RTTY_DEFAULTS } = await import('../main/rttyengine');
  const chunks: Float32Array[] = [];
  const ptt: boolean[] = [];
  const settings = { ...RTTY_DEFAULTS, mode: 'CONTESTIA' as const, contestiaPreset: '8/250', contestiaHz: 1300 };
  const eng = new RttyEngine({
    settings: () => settings, audioStart: () => undefined, audioStop: () => undefined,
    stream: w => { chunks.push(w); }, streamStop: () => undefined, txLevel: () => 0.4,
    ptt: async on => { ptt.push(on); }, setSideband: async () => undefined,
  });
  const ended = new Promise(r => eng.once('tx-end', r));
  await eng.start();
  await eng.send('<TX>cq de n0call\n<RX>');
  await ended;
  assert.deepEqual(ptt, [true, false]);
  const all = new Float32Array(chunks.reduce((n, c) => n + c.length, 0));
  let k = 0; for (const c of chunks) { all.set(c, k); k += c.length; }
  const x = new Float32Array(Math.floor(all.length / 4) + 24000);
  for (let i = 0; i < all.length / 4 - 1; i++) x[i] = (all[4 * i] + all[4 * i + 1] + all[4 * i + 2] + all[4 * i + 3]) / 4;
  assert.equal(decode(x, { preset: '8/250', centerHz: 1300, contestia: true }).text, 'CQ DE N0CALL\n');
  assert.equal(decode(x, { preset: '8/250', centerHz: 1300 }).text, '');
  eng.stop();
});
