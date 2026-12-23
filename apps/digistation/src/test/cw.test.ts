/**
 * File Name cw.test.ts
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
 * Purpose : Tests the CW modem.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CwDemodulator, CwModulator, MORSE, morseToText, textToMorse, dotMs } from '../main/cw';

const TEXT = 'CQ CQ DE N0CALL N0CALL K UR RST 599 NAME BOB QTH SALEM OR = TNX 73 <SK>';

/** Random numbers that are the same at every run. */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}
function gauss(r: () => number) { return Math.sqrt(-2 * Math.log(r() + 1e-12)) * Math.cos(2 * Math.PI * r()); }

/** How the test signal is made. */
interface Sig { wpm?: number; hz?: number; snrDb?: number; seed?: number }

/** Our transmitter at 12 kHz with half a second of quiet either side, noise added (SNR in 3 kHz). */
function signal(text: string, o: Sig = {}) {
  const mod = new CwModulator({ centerHz: o.hz ?? 700, wpm: o.wpm ?? 20 }, 12000, 0.5);
  const body = mod.text(text);
  const out = new Float32Array(body.length + 12000);
  out.set(body, 6000);
  if (o.snrDb !== undefined) {
    // tone power 0.125 while keyed; noise spread over 6 kHz
    const r = rng(o.seed ?? 1);
    const sigma = Math.sqrt((0.125 / 10 ** (o.snrDb / 10)) * 2);
    for (let i = 0; i < out.length; i++) out[i] += sigma * gauss(r);
  }
  return out;
}

/** Runs audio through the receiver in pieces, as the sound card gives it. */
function decode(audio: Float32Array, o: { wpm?: number; hz?: number; squelch?: number } = {}) {
  let text = '';
  const d = new CwDemodulator({ centerHz: o.hz ?? 700, wpm: o.wpm ?? 20, squelch: o.squelch ?? 0 }, ch => { text += ch; });
  for (let i = 0; i < audio.length; i += 480) d.push(audio.subarray(i, i + 480));
  return { text: text.trim(), wpm: d.wpm, quality: d.quality };
}

test('every character has a code, and codes decode back', () => {
  const seen = new Set<string>();
  for (const [ch, code] of Object.entries(MORSE)) {
    assert.match(code, /^[.-]{1,7}$/);
    assert.ok(!seen.has(code), `code ${code} used twice`);
    seen.add(code);
    assert.equal(morseToText(code), ch);
  }
  assert.equal(morseToText('........'), '*');
});

test('text to Morse: case, spaces, prosigns, unknown characters', () => {
  assert.deepEqual(textToMorse('sos'), ['...', '---', '...']);
  assert.deepEqual(textToMorse('E  T\n'), ['.', '', '-', '']);
  assert.deepEqual(textToMorse('<SK>'), ['...-.-']);
  assert.deepEqual(textToMorse('A#B'), ['.-', '-...']);
  assert.deepEqual(textToMorse(' '), ['']);
});

test('text a character at a time keys the same as all at once (word gaps included)', () => {
  const whole = new CwModulator({ centerHz: 700, wpm: 25 }, 12000).text('CQ  DE N0CALL');
  const one = new CwModulator({ centerHz: 700, wpm: 25 }, 12000);
  const parts = [...'CQ  DE N0CALL'].map(c => one.text(c));
  assert.equal(parts.reduce((n, p) => n + p.length, 0), whole.length);
});

test('PARIS takes 50 dots: 1 minute at the set speed is that many words', () => {
  const rate = 12000;
  for (const wpm of [12, 20, 30]) {
    const w = new CwModulator({ centerHz: 700, wpm }, rate).text('PARIS ');
    const dots = w.length / ((rate * dotMs(wpm)) / 1000);
    assert.ok(Math.abs(dots - 50) < 0.5, `${wpm} WPM: ${dots} dots`);
  }
});

test('keyed tone starts and ends quietly (no clicks)', () => {
  const w = new CwModulator({ centerHz: 700, wpm: 20 }, 48000, 0.5).text('E');
  assert.ok(Math.abs(w[0]) < 0.01 && Math.abs(w[10]) < 0.05);
  let peak = 0;
  for (const x of w) peak = Math.max(peak, Math.abs(x));
  assert.ok(peak > 0.49 && peak <= 0.5);
});

test('decodes clean CW at 12, 20 and 35 WPM', () => {
  for (const wpm of [12, 20, 35]) {
    const r = decode(signal(TEXT, { wpm }), { wpm });
    assert.equal(r.text, TEXT, `${wpm} WPM`);
  }
});

test('follows a sender faster or slower than the setting', () => {
  assert.equal(decode(signal(TEXT, { wpm: 28 }), { wpm: 20 }).text, TEXT);
  const slow = decode(signal(TEXT, { wpm: 15 }), { wpm: 20 });
  assert.equal(slow.text, TEXT);
  assert.ok(Math.abs(slow.wpm - 15) <= 1, `measured ${slow.wpm} WPM`);
});

test('decodes in noise (0 dB and -6 dB SNR in 3 kHz)', () => {
  assert.equal(decode(signal(TEXT, { snrDb: 0, seed: 3 })).text, TEXT);
  const weak = decode(signal(TEXT, { snrDb: -6, seed: 5 })).text;
  let same = 0;
  for (let i = 0; i < Math.min(weak.length, TEXT.length); i++) if (weak[i] === TEXT[i]) same++;
  assert.ok(same / TEXT.length > 0.8, `-6 dB: "${weak}"`);
});

test('another tone frequency', () => {
  assert.equal(decode(signal(TEXT, { hz: 1200 }), { hz: 1200 }).text, TEXT);
});

test('keyboard engine: CW keys the radio, sends the text, decodes back, then unkeys', async () => {
  const { RttyEngine, RTTY_DEFAULTS } = await import('../main/rttyengine');
  const chunks: Float32Array[] = [];
  const ptt: boolean[] = [];
  const settings = { ...RTTY_DEFAULTS, mode: 'CW' as const, cwHz: 800, cwWpm: 40 };
  const eng = new RttyEngine({
    settings: () => settings, audioStart: () => undefined, audioStop: () => undefined,
    stream: w => { chunks.push(w); }, streamStop: () => undefined, txLevel: () => 0.4,
    ptt: async on => { ptt.push(on); }, setSideband: async () => undefined,
  });
  let echo = '';
  eng.on('sent', (t: string) => { echo += t; });
  await eng.start();
  const ended = new Promise(r => eng.once('tx-end', r));
  await eng.send('<TX>cq de n0call k<RX>');
  assert.equal(eng.transmitting, true);
  await ended;
  assert.deepEqual(ptt, [true, false]);
  assert.equal(echo, 'cq de n0call k');
  // the sound card's 48 kHz audio, taken down to 12 kHz, decodes back
  const all = new Float32Array(chunks.reduce((n, c) => n + c.length, 0));
  let k = 0; for (const c of chunks) { all.set(c, k); k += c.length; }
  const audio = new Float32Array(Math.floor(all.length / 4) + 12000);
  for (let i = 0; i < all.length / 4 - 1; i++) audio[i] = (all[4 * i] + all[4 * i + 1] + all[4 * i + 2] + all[4 * i + 3]) / 4;
  const pad = new Float32Array(audio.length + 6000);
  pad.set(audio, 6000);
  assert.equal(decode(pad, { hz: 800, wpm: 40 }).text, 'CQ DE N0CALL K');
  eng.stop();
});

test('squelch keeps noise off the screen, and lets a real signal through', () => {
  const r = rng(9);
  const noise = new Float32Array(12000 * 20);
  for (let i = 0; i < noise.length; i++) noise[i] = 0.05 * gauss(r);
  assert.equal(decode(noise, { squelch: 0.5 }).text, '');
  assert.equal(decode(signal(TEXT, { snrDb: 3, seed: 2 }), { squelch: 0.5 }).text, TEXT);
});
