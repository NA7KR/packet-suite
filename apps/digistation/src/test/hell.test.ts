/**
 * File Name hell.test.ts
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
 * Purpose : Tests the Hell modems.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HELL_COLUMN, HELL_DOT_RATE, HELL_MODES, HellDemodulator, HellModulator, hellColumns, hellGlyph, hellName, hellShape } from '../main/hell';
import { HELL_KEYBOARD_MODES, HELL_WIDTH_HZ } from '../shared/types';

/** Random numbers that are the same at every run. */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}
/** Pieces of audio as one. */
function join(parts: Float32Array[]) {
  const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
  let k = 0; for (const p of parts) { out.set(p, k); k += p.length; }
  return out;
}
/** A transmission of this text, with noise and off tune if asked. */
function signal(text: string, o: { centerHz?: number; snrDb?: number } = {}) {
  const m = new HellModulator({ centerHz: o.centerHz ?? 1000 }, 12000, 0.5);
  const x = join([new Float32Array(1500), m.preamble(), m.text(text), m.postamble(), new Float32Array(3000)]);
  if (o.snrDb !== undefined) {
    const r = rng(3), sg = Math.sqrt((0.125 / 10 ** (o.snrDb / 10)) * 2);
    for (let i = 0; i < x.length; i++) x[i] += sg * Math.sqrt(-2 * Math.log(r() + 1e-12)) * Math.cos(2 * Math.PI * r());
  }
  return x;
}
/** Runs audio through the receiver in pieces, as the sound card gives it. */
function receive(x: Float32Array, o: { centerHz?: number; squelch?: number } = {}) {
  const cols: Uint8Array[] = [];
  const d = new HellDemodulator({ centerHz: o.centerHz ?? 1000, squelch: o.squelch ?? 0 }, c => cols.push(c));
  for (let i = 0; i < x.length; i += 700) d.push(x.subarray(i, i + 700));
  return { cols, d };
}
/** the dots sent for a text, one after the other */
function sentDots(text: string) {
  const out: number[] = [];
  for (const ch of '...' + text + '... ') for (const c of hellColumns(ch)) for (let i = 0; i < HELL_COLUMN; i++) out.push((c >> i) & 1);
  return out;
}
/** how well the received dots (on above half way) match what was sent, at the best lining up */
function match(cols: Uint8Array[], text: string) {
  const got: number[] = [];
  for (const c of cols) for (const v of c) got.push(v > 127 ? 1 : 0);
  const want = sentDots(text);
  let best = 0;
  for (let lag = 0; lag + want.length <= got.length; lag++) {
    let m = 0;
    for (let i = 0; i < want.length; i++) if (got[lag + i] === want[i]) m++;
    best = Math.max(best, m / want.length);
  }
  return best;
}

test('font: fldigi\'s 7x7 glyphs, bottom dot in bit 0; a character is framed by empty columns, a space is 5', () => {
  // 'A' in fldigi's 7x7 font is 5 columns wide, 2 dots per font row
  assert.equal(hellGlyph('A').length, 5);
  // '!': font rows 2-7 and 10-11 from the top, so dots 2-3 and 6-11 from the bottom
  assert.deepEqual(hellGlyph('!'), [0b111111001100]);
  assert.deepEqual(hellColumns(' '), [0, 0, 0, 0, 0]);
  assert.deepEqual(hellColumns('I').slice(0, 1), [0]);
  assert.equal(hellColumns('I').at(-1), 0);
  for (let c = 33; c < 127; c++) assert.ok(hellGlyph(String.fromCharCode(c)).length >= 1, String.fromCharCode(c));
  assert.equal(HELL_DOT_RATE, 245);
});

test('transmit: 245 dots a second, the carrier on only for the dots that are set', () => {
  const m = new HellModulator({ centerHz: 1000 }, 48000, 0.5);
  const w = m.text('I');
  const cols = hellColumns('I').length;
  assert.ok(Math.abs(w.length - (cols * HELL_COLUMN * 48000) / HELL_DOT_RATE) < 2, `${w.length}`);
  // the empty first column is silent, the glyph is not
  const dot = 48000 / HELL_DOT_RATE;
  assert.ok(Math.max(...w.subarray(0, Math.floor(HELL_COLUMN * dot)).map(Math.abs)) < 1e-6);
  assert.ok(Math.max(...w.map(Math.abs)) > 0.45);
});

test('receive: the dots come back as sent (clean, and tuned 20 Hz off)', () => {
  const text = 'CQ DE K1ABC 599';
  assert.ok(match(receive(signal(text)).cols, text) > 0.97, 'clean');
  assert.ok(match(receive(signal(text, { centerHz: 1020 })).cols, text) > 0.95, '20 Hz off');
});

// (dots on the edge of a column come out half on, so even a clean signal is not 100 %)
test('receive: still readable at -3 dB SNR (3 kHz): most dots right', () => {
  const text = 'CQ DE K1ABC 599';
  const m = match(receive(signal(text, { snrDb: -3 })).cols, text);
  assert.ok(m > 0.85, `${m}`);
});

test('noise alone: the squelch paints nothing', () => {
  const x = new Float32Array(12000 * 6);
  const r = rng(9);
  for (let i = 0; i < x.length; i++) x[i] = 0.1 * Math.sqrt(-2 * Math.log(r() + 1e-12)) * Math.cos(2 * Math.PI * r());
  const { cols, d } = receive(x, { squelch: 0.5 });
  assert.ok(cols.length > 50);
  assert.ok(cols.slice(10).every(c => c.every(v => v === 0)), `quality ${d.quality}`);
});

test('engine: Feld Hell keys up, sends, echoes, keys down after <RX>, and paints it', async () => {
  const { RttyEngine, RTTY_DEFAULTS } = await import('../main/rttyengine');
  const chunks: Float32Array[] = [];
  const ptt: boolean[] = [];
  const settings = { ...RTTY_DEFAULTS, mode: 'HELL' as const, hellHz: 1200 };
  const eng = new RttyEngine({
    settings: () => settings, audioStart: () => undefined, audioStop: () => undefined,
    stream: w => { chunks.push(w); }, streamStop: () => undefined, txLevel: () => 0.4,
    ptt: async on => { ptt.push(on); }, setSideband: async () => undefined,
  });
  let echo = '';
  eng.on('sent', (t: string) => { echo += t; });
  const ended = new Promise(r => eng.once('tx-end', r));
  await eng.start();
  await eng.send('<TX>CQ N0CALL<RX>');
  await ended;
  assert.deepEqual(ptt, [true, false]);
  assert.equal(echo, 'CQ N0CALL');
  const all = join(chunks);
  const x = new Float32Array(Math.floor(all.length / 4) + 3000);
  for (let i = 0; i < all.length / 4 - 1; i++) x[i] = (all[4 * i] + all[4 * i + 1] + all[4 * i + 2] + all[4 * i + 3]) / 4;
  assert.ok(match(receive(x, { centerHz: 1200 }).cols, 'CQ N0CALL') > 0.95);
  eng.stop();
});

// ---------------- the variants: Slow Hell, Feld Hell X5 and X9, FSK Hell-245 and -105, Hell 80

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
/** the wide modes (Hell X9 is 2.6 kHz wide) sit higher up */
const placeOf = (mode: string) => (hellShape(mode).width > 1500 ? 1700 : 1000);
/** A transmission in one of the other Hell modes. */
function variant(mode: string, text: string, o: { off?: number; snrDb?: number; seed?: number } = {}) {
  const c = placeOf(mode), lead = Math.round(((12000 * HELL_COLUMN) / hellShape(mode).dotRate) * 3);
  const m = new HellModulator({ centerHz: c + (o.off ?? 0), mode }, 12000, 0.5);
  const x = join([new Float32Array(lead), m.preamble(), m.text(text), m.postamble(), new Float32Array(lead)]);
  if (o.snrDb !== undefined) {
    const r = mulberry(o.seed ?? 1), sg = Math.sqrt((0.125 / 10 ** (o.snrDb / 10)) * 2);
    for (let i = 0; i < x.length; i++) x[i] += sg * Math.sqrt(-2 * Math.log(r() + 1e-12)) * Math.cos(2 * Math.PI * r());
  }
  return x;
}
/** Receives it. */
function receiveVariant(mode: string, x: Float32Array, squelch = 0) {
  const cols: Uint8Array[] = [];
  const d = new HellDemodulator({ centerHz: placeOf(mode), mode, squelch }, c => cols.push(c));
  for (let i = 0; i < x.length; i += 700) d.push(x.subarray(i, i + 700));
  return { cols, d };
}

test('the variants: fldigi\'s column rates and filters, and the screen\'s list', () => {
  assert.deepEqual([...HELL_KEYBOARD_MODES], [...HELL_MODES]);
  const want: Record<string, [number, number, number]> = {
    FELDHELL: [17.5, 0, 295], SLOWHELL: [2.1875, 0, 35], HELLX5: [87.5, 0, 1470], HELLX9: [157.5, 0, 2645],
    FSKH245: [17.5, 122.5, 490], FSKH105: [17.5, 55, 220], HELL80: [35, 300, 1200],
  };
  for (const m of HELL_MODES) {
    const s = hellShape(m);
    assert.deepEqual([s.colRate, s.shift, s.filterHz], want[m], m);
    assert.equal(HELL_WIDTH_HZ[m], s.width, m);
  }
  assert.equal(hellName('FSKH105'), 'FSK Hell-105');
  assert.ok(hellShape('HELLX9').hard && !hellShape('SLOWHELL').hard && hellShape('HELL80').fsk);
});

test('the variants: clean signals paint as sent, and tuned 20 Hz off', () => {
  const text = 'CQ DE K1ABC 599';
  for (const m of HELL_MODES) {
    const clean = match(receiveVariant(m, variant(m, text)).cols, text);
    assert.ok(clean > 0.92, `${m} clean ${clean}`);
    const off = match(receiveVariant(m, variant(m, text, { off: 20 })).cols, text);
    assert.ok(off > 0.9, `${m} 20 Hz off ${off}`);
  }
});

test('the variants at -3 dB SNR (3 kHz): FSK Hell-105 0.95 of the dots right, Slow Hell 0.92, FSK Hell 0.88, Hell 80 0.83, X5 0.72, X9 0.70', () => {
  const text = 'CQ DE K1ABC 599';
  const want: Record<string, number> = { FELDHELL: 0.85, SLOWHELL: 0.92, HELLX5: 0.72, HELLX9: 0.7, FSKH245: 0.88, FSKH105: 0.95, HELL80: 0.83 };
  for (const m of HELL_MODES) {
    for (const seed of [1, 2]) {
      const got = match(receiveVariant(m, variant(m, text, { snrDb: -3, seed })).cols, text);
      assert.ok(got > want[m], `${m} seed ${seed}: ${got}`);
    }
  }
});

test('the variants: noise alone keeps the meter low and the squelch paints nothing; a signal lifts the meter', () => {
  for (const m of HELL_MODES) {
    const r = mulberry(9), x = new Float32Array(12000 * (m === 'SLOWHELL' ? 40 : 8));
    for (let i = 0; i < x.length; i++) x[i] = 0.1 * Math.sqrt(-2 * Math.log(r() + 1e-12)) * Math.cos(2 * Math.PI * r());
    const qs: number[] = [];
    const d = new HellDemodulator({ centerHz: placeOf(m), mode: m, squelch: 0.5 }, (c, q) => { qs.push(q); assert.ok(qs.length < 10 || c.every(v => v === 0), `${m} painted noise`); });
    for (let i = 0; i < x.length; i += 700) d.push(x.subarray(i, i + 700));
    assert.ok(Math.max(...qs.slice(10)) < 0.3, `${m} noise quality ${Math.max(...qs.slice(10))}`);
    const { d: s } = receiveVariant(m, variant(m, 'CQ DE K1ABC K1ABC', { snrDb: 6 }).subarray(0, -Math.round((12000 * HELL_COLUMN * 3) / hellShape(m).dotRate)));
    assert.ok(s.quality > 0.8, `${m} +6 dB quality ${s.quality}`);
  }
});

/**
 * fldigi's Hell transmitter, written out separately from feld.cxx at its 8 kHz: tx_char() (an empty column,
 * the glyph's columns, an empty column; a space three more empty ones), send_symbol() for each dot from the
 * bottom (the next bit from the same column, 0 above the top), its txcounter (a dot ends when it passes 1),
 * OnShape / OffShape (hardkeying 0: a raised cosine over 32 samples, π·i/33) for Feld and Slow Hell, Amp = the
 * bit for X5 and X9, and for the FSK modes the tone moved by ∓ bandwidth / 2 (a set dot on the lower tone),
 * nco(): sin(phase), then the phase moves on.
 */
function fldigiFeld(mode: string, txfreq: number, text: string) {
  const colRate = { FELDHELL: 17.5, SLOWHELL: 2.1875, HELLX5: 87.5, HELLX9: 157.5, FSKH245: 17.5, FSKH105: 17.5, HELL80: 35 }[mode]!;
  const bandwidth = { FSKH245: 122.5, FSKH105: 55, HELL80: 300 }[mode as 'FSKH245'] ?? 0;
  const samplerate = 8000, upsampleinc = (14 * colRate) / samplerate;
  const OnShape = new Float64Array(512).fill(1), OffShape = new Float64Array(512).fill(0);
  for (let i = 0; i < 32; i++) { OnShape[i] = 0.5 * (1.0 - Math.cos((Math.PI * i) / 33)); OffShape[31 - i] = OnShape[i]; }
  let txphacc = 0, txcounter = 0, prevsymb = 0;
  const out: number[] = [];
  const nco = (freq: number) => { const x = Math.sin(txphacc); txphacc += (2.0 * Math.PI * freq) / samplerate; if (txphacc > 2 * Math.PI) txphacc -= 2 * Math.PI; return x; };
  /** One dot, as fldigi's transmitter shapes it. */
  const sendSymbol = (currsymb: number, nextsymb: number) => {
    let tone = txfreq, outlen = 0, Amp = 1.0;
    if (bandwidth) tone += (currsymb ? -1 : 1) * bandwidth / 2.0;
    for (;;) {
      if (bandwidth) { /* FSK: Amp 1 */ } else if (mode === 'HELLX5' || mode === 'HELLX9') Amp = currsymb;
      else if (prevsymb === 0 && currsymb === 1) Amp = OnShape[outlen];
      else if (currsymb === 1 && nextsymb === 0) Amp = OffShape[outlen];
      else Amp = currsymb;
      out.push(Amp * nco(tone)); outlen++;
      txcounter += upsampleinc;
      if (txcounter < 1.0) continue;
      txcounter -= 1.0;
      break;
    }
    prevsymb = currsymb;
  };
  const nullColumn = () => { for (let i = 0; i < 14; i++) sendSymbol(0, 0); };
  for (const c of text) {
    nullColumn();
    if (c === ' ') { nullColumn(); nullColumn(); nullColumn(); } else {
      for (const bits of hellGlyph(c)) {
        let colbits = bits;
        for (let i = 0; i < 14; i++) { const currbit = colbits & 1; colbits >>= 1; sendSymbol(currbit, colbits & 1); }
      }
    }
    nullColumn();
  }
  return Float32Array.from(out);
}

test('each variant sends what fldigi\'s transmitter (written out from feld.cxx) sends at its 8 kHz, and paints it', () => {
  const text = 'CQ DE K1ABC';
  for (const m of HELL_MODES) {
    const f0 = m === 'HELLX9' ? 1700 : 1200;
    const fl = fldigiFeld(m, f0, text);
    const ours = new HellModulator({ centerHz: f0, mode: m }, 8000, 1).text(text);
    assert.equal(ours.length, fl.length, `${m} length`);
    let diff = 0;
    for (let i = 0; i < fl.length; i++) diff = Math.max(diff, Math.abs(ours[i] - fl[i]));
    assert.ok(diff < 1e-6, `${m}: largest difference ${diff}`);
    // fldigi's audio, brought to 12 kHz, paints as sent
    const k = 8000 / 12000, pad = Math.round(((12000 * HELL_COLUMN) / hellShape(m).dotRate) * 3);
    const x = new Float32Array(Math.floor(fl.length / k) + 2 * pad);
    for (let i = 0; i < fl.length / k - 2; i++) { const t = i * k, j = Math.floor(t), a = t - j; x[pad + i] = fl[j] * (1 - a) + fl[j + 1] * a; }
    const cols: Uint8Array[] = [];
    const d = new HellDemodulator({ centerHz: f0, mode: m }, c => cols.push(c));
    for (let i = 0; i < x.length; i += 700) d.push(x.subarray(i, i + 700));
    const got: number[] = []; for (const c of cols) for (const v of c) got.push(v > 127 ? 1 : 0);
    const want: number[] = []; for (const ch of text) for (const c of hellColumns(ch)) for (let i = 0; i < HELL_COLUMN; i++) want.push((c >> i) & 1);
    let best = 0;
    for (let lag = 0; lag + want.length <= got.length; lag++) { let n = 0; for (let i = 0; i < want.length; i++) if (got[lag + i] === want[i]) n++; best = Math.max(best, n / want.length); }
    assert.ok(best > 0.92, `${m} from fldigi: ${best}`);
  }
});

test('engine: FSK Hell-245 keys up, sends, keys down after <RX>, and paints it', async () => {
  const { RttyEngine, RTTY_DEFAULTS } = await import('../main/rttyengine');
  const chunks: Float32Array[] = [];
  const ptt: boolean[] = [];
  const settings = { ...RTTY_DEFAULTS, mode: 'HELL' as const, hellMode: 'FSKH245', hellHz: 1000 };
  const eng = new RttyEngine({
    settings: () => settings, audioStart: () => undefined, audioStop: () => undefined,
    stream: w => { chunks.push(w); }, streamStop: () => undefined, txLevel: () => 0.4,
    ptt: async on => { ptt.push(on); }, setSideband: async () => undefined,
  });
  const ended = new Promise(r => eng.once('tx-end', r));
  await eng.start();
  await eng.send('<TX>CQ N0CALL<RX>');
  await ended;
  assert.deepEqual(ptt, [true, false]);
  const all = join(chunks);
  const x = new Float32Array(Math.floor(all.length / 4) + 3000);
  for (let i = 0; i < all.length / 4 - 1; i++) x[i] = (all[4 * i] + all[4 * i + 1] + all[4 * i + 2] + all[4 * i + 3]) / 4;
  assert.ok(match(receiveVariant('FSKH245', x).cols, 'CQ N0CALL') > 0.95);
  eng.stop();
});
