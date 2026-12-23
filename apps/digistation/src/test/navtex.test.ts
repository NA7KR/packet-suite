/**
 * File Name navtex.test.ts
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
 * Purpose : Tests the NAVTEX receiver.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NAVTEX_MODES, NavtexDemodulator, NavtexModulator, ccirEncode, ccirFec, ccirValid, navtexSubject } from '../main/navtex';
import { NAVTEX_KEYBOARD_MODES } from '../shared/types';

/** Random numbers that are the same at every run (mulberry32). */
function mulberry(seed: number) {
  let a = seed | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const gauss = (r: () => number) => Math.sqrt(-2 * Math.log(r() + 1e-12)) * Math.cos(2 * Math.PI * r());
const TEXT = 'NAVAREA XII 123/26. GALE WARNING: WINDS 35 KT, SEAS 4 M (52-08.5N 003-18.0E)?';

/** The signal with silence around it, and noise if asked. */
function noisy(x: Float32Array, snrDb?: number, seed = 1) {
  const y = new Float32Array(x.length + 30000);
  y.set(x, 6000);
  if (snrDb !== undefined) {
    // x is at level 0.5: power 0.125
    const r = mulberry(seed), sg = Math.sqrt((0.125 / 10 ** (snrDb / 10)) * 2);
    for (let i = 0; i < y.length; i++) y[i] += sg * gauss(r);
  }
  return y;
}
/** Runs audio through the receiver in pieces, as the sound card gives it. */
function receive(x: Float32Array, mode = 'NAVTEX', centerHz = 1000) {
  let text = '';
  const d = new NavtexDemodulator({ mode, centerHz }, c => { text += c; });
  for (let i = 0; i < x.length; i += 600) d.push(x.subarray(i, i + 600));
  return { text, d };
}
const message = (text: string, o: { off?: number; origin?: string; subject?: string } = {}) =>
  new NavtexModulator(1000 + (o.off ?? 0), 12000, 0.5).message(text, { origin: o.origin ?? 'E', subject: o.subject ?? 'A', phasing: 3 });

test('CCIR 476: every code has four 1 bits, the shifts, and fldigi\'s FEC order ("rep alpha rep alpha N alpha A alpha U N")', () => {
  assert.deepEqual([...NAVTEX_KEYBOARD_MODES], [...NAVTEX_MODES]);
  const codes = ccirEncode('NAUTICAL 12 A');
  assert.ok(codes.every(ccirValid));
  // letters, FIGS (0x36) before figures, LTRS (0x5a) back
  assert.equal(codes.length, 13 + 2);
  assert.ok(codes.includes(0x36) && codes.includes(0x5a));
  const fec = ccirFec(ccirEncode('NAUTICAL'));
  const [N, A, U, T] = ccirEncode('NAUT');
  assert.deepEqual(fec.slice(0, 12), [0x66, 0x0f, 0x66, 0x0f, N, 0x0f, A, 0x0f, U, N, T, A]);
  assert.equal(navtexSubject('A'), 'Navigational warning');
  assert.equal(navtexSubject('E'), 'Meteorological forecast');
});

test('a NAVTEX message reads whole with its header, tuned up to 8 Hz off; two in a row; SITOR-B as it comes', () => {
  for (const off of [0, 8, -8]) {
    const { text, d } = receive(noisy(message(TEXT, { off })));
    assert.equal(text, `ZCZC EA01\n${TEXT}\nNNNN\n\n`, `${off} Hz`);
    assert.deepEqual(d.header, { origin: 'E', subject: 'A', number: 1 });
    assert.equal(d.messages, 1);
    assert.equal(d.inMessage, false);
  }
  const m = new NavtexModulator(1000, 12000, 0.5);
  const two = new Float32Array([...m.message('FIRST', { first: true, last: false, origin: 'K', subject: 'B' }), ...m.message('SECOND', { first: false, last: true, origin: 'K', subject: 'E' })]);
  const r2 = receive(noisy(two));
  assert.equal(r2.text, 'ZCZC KB01\nFIRST\nNNNN\n\nZCZC KE02\nSECOND\nNNNN\n\n');
  assert.equal(r2.d.messages, 2);
  assert.deepEqual(r2.d.header, { origin: 'K', subject: 'E', number: 2 });
  const sb = new NavtexModulator(1000, 12000, 0.5, true).message(TEXT);
  const r3 = receive(noisy(sb), 'SITORB');
  assert.equal(r3.text, TEXT);
  assert.equal(r3.d.header, null);
});

test('weak signals (SNR in 3 kHz): -5 dB reads whole, three times out of three; the meter reads about right', () => {
  for (const seed of [1, 2, 3]) {
    const { text, d } = receive(noisy(message(TEXT), -5, seed));
    assert.ok(text.includes(TEXT), `seed ${seed}: ${JSON.stringify(text)}`);
    assert.equal(d.messages, 1, `seed ${seed}`);
  }
  // the meter during a clean-ish signal at +10 dB: within a few dB
  const x = noisy(message(TEXT), 10, 4);
  const d = new NavtexDemodulator({ mode: 'NAVTEX', centerHz: 1000 }, () => undefined);
  d.push(x.subarray(0, 6000 + 12000 * 6));
  assert.ok(Math.abs(d.snr - 10) < 4, `meter ${d.snr}`);
  assert.ok(d.quality > 0.9);
});

test('noise alone: two minutes of it print nothing and the meter stays under 0.5', () => {
  for (const seed of [1, 2]) {
    const r = mulberry(seed);
    let text = '', qmax = 0;
    const d = new NavtexDemodulator({ mode: 'NAVTEX', centerHz: 1000 }, c => { text += c; });
    for (let s = 0; s < 120; s++) {
      const b = new Float32Array(12000);
      for (let i = 0; i < b.length; i++) b[i] = 0.1 * gauss(r);
      d.push(b);
      if (s > 5) qmax = Math.max(qmax, d.quality);
    }
    assert.equal(text, '', `seed ${seed}`);
    assert.ok(qmax < 0.5, `seed ${seed}: quality ${qmax}`);
  }
});

/**
 * fldigi's NAVTEX transmitter, written out separately from navtex.cxx at 12 kHz: send_message() sends
 * send_phasing(10 s) (a sine at the centre), then send_string("ZCZC " + origin + subject + "%02d\r\n" + text +
 * "\r\nNNNN\r\n\n") and send_phasing(2 s); send_string(): encode() (char_to_code(), upper case, FIGS / LTRS
 * only when needed), create_fec(), then 7 bits a code, least significant first; send_bit(): send_sine(1/100 s,
 * bit ? centre + 85 : centre - 85); send_sine(): nb = seconds · rate, 0.9 · sin(phase += step), phase kept.
 */
function fldigiNavtex(center: number, text: string, phasing = 10) {
  const rate = 12000, out: number[] = [];
  const ltrs: Record<string, number> = {}, figs: Record<string, number> = {};
  // code_to_ltrs / code_to_figs, the four-bit codes only (written out from fldigi's tables)
  const L = '_______________________J___F_CK________W___Y_PQ______G___MX_V__________A___S_IU____D_RE__N__ ______Z_L___H__\n____OB_T___\r_______';
  const F = '_______________________\'___!_:(________2___6_01______&___./_;__________-___\x07_87____$_43__,__ ______"_)___#__\n____9?_5___\r_______';
  for (let c = 0; c < 128; c++) {
    let n = 0; for (let v = c; v; v &= v - 1) n++;
    if (n !== 4) continue;
    if (L[c] !== '_') ltrs[L[c]] = c;
    if (F[c] !== '_') figs[F[c]] = c;
  }
  let phase = 0;
  /** A tone. */
  const sine = (seconds: number, freq: number) => {
    const n = Math.trunc(seconds * rate), ratio = (2 * Math.PI * freq) / rate;
    for (let i = 0; i < n; i++) { out.push(0.9 * Math.sin((phase += ratio))); if (phase > 2 * Math.PI) phase -= 2 * Math.PI; }
  };
  /** Text as SITOR codes, with letter and figure shifts. */
  const encode = (s: string) => {
    const res: number[] = []; let shift = false;
    for (const ch0 of s) {
      const ch = ch0.toUpperCase();
      if (shift && figs[ch] !== undefined) res.push(figs[ch]);
      else if (!shift && ltrs[ch] !== undefined) res.push(ltrs[ch]);
      else if (figs[ch] !== undefined) { shift = true; res.push(0x36, figs[ch]); }
      else if (ltrs[ch] !== undefined) { shift = false; res.push(0x5a, ltrs[ch]); }
    }
    return res;
  };
  /** Every code twice, as FEC sends it. */
  const fec = (str: number[]) => {
    const res: number[] = [];
    for (let i = 0; i < 2; i++) res.push(0x66, 0x0f);
    for (let i = 0; i < str.length; i++) res.push(str[i], i >= 2 ? str[i - 2] : 0x0f);
    for (let i = 0; i < 2; i++) res.push(0x6a, str[str.length - 2 + i]);
    return res;
  };
  sine(phasing, center);
  for (let c of fec(encode('ZCZC ZI01\r\n' + text + '\r\nNNNN\r\n\n'))) for (let j = 0; j < 7; j++, c >>= 1) sine(1 / 100, c & 1 ? center + 85 : center - 85);
  sine(2, center);
  return Float32Array.from(out);
}

test('our transmitter (for these tests) is fldigi\'s, sample by sample, and what fldigi sends reads', () => {
  const text = 'TEST MSG 73 DE W1AW 1234?';
  const fl = fldigiNavtex(1000, text, 3);
  const ours = new NavtexModulator(1000, 12000, 0.9).message(text, { phasing: 3 });
  assert.equal(ours.length, fl.length);
  let diff = 0;
  for (let i = 0; i < fl.length; i++) diff = Math.max(diff, Math.abs(ours[i] - fl[i]));
  assert.ok(diff < 1e-5, `largest difference ${diff}`);
  const { text: got, d } = receive(noisy(fl.map(v => v * 0.5)));
  assert.equal(got, `ZCZC ZI01\n${text}\nNNNN\n\n`);
  assert.equal(navtexSubject(d.header!.subject), 'Unknown subject');
});

test('engine: NAVTEX receives, shows the header and the lock, and will not transmit', async () => {
  const { RttyEngine, RTTY_DEFAULTS } = await import('../main/rttyengine');
  const settings = { ...RTTY_DEFAULTS, mode: 'NAVTEX' as const, navtexMode: 'NAVTEX', navtexHz: 1000 };
  const ptt: boolean[] = [];
  const eng = new RttyEngine({
    settings: () => settings, audioStart: () => undefined, audioStop: () => undefined,
    stream: () => undefined, streamStop: () => undefined, txLevel: () => 0.4,
    ptt: async on => { ptt.push(on); }, setSideband: async () => undefined,
  });
  let rx = '';
  eng.on('rx', (c: string) => { rx += c; });
  await eng.start();
  const x = noisy(message(TEXT, { origin: 'K', subject: 'B' }));
  for (let i = 0; i < x.length; i += 1200) eng.push(Int16Array.from(x.subarray(i, i + 1200), v => Math.round(v * 32767)));
  assert.ok(rx.includes(`ZCZC KB01\n${TEXT}\nNNNN`), JSON.stringify(rx));
  const st = eng.status();
  assert.equal(st.navtexHeader, 'KB01 Meteorological warning');
  assert.equal(st.navtexInMessage, false);
  assert.equal(typeof st.navtexSnr, 'number');
  await assert.rejects(eng.send('<TX>CQ<RX>'), /receive only/);
  assert.deepEqual(ptt, []);
  eng.stop();
});
