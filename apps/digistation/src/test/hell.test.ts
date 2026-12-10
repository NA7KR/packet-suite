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
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HELL_COLUMN, HELL_DOT_RATE, HellDemodulator, HellModulator, hellColumns, hellGlyph } from '../main/hell';

function rng(seed: number) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}
function join(parts: Float32Array[]) {
  const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
  let k = 0; for (const p of parts) { out.set(p, k); k += p.length; }
  return out;
}
function signal(text: string, o: { centerHz?: number; snrDb?: number } = {}) {
  const m = new HellModulator({ centerHz: o.centerHz ?? 1000 }, 12000, 0.5);
  const x = join([new Float32Array(1500), m.preamble(), m.text(text), m.postamble(), new Float32Array(3000)]);
  if (o.snrDb !== undefined) {
    const r = rng(3), sg = Math.sqrt((0.125 / 10 ** (o.snrDb / 10)) * 2);
    for (let i = 0; i < x.length; i++) x[i] += sg * Math.sqrt(-2 * Math.log(r() + 1e-12)) * Math.cos(2 * Math.PI * r());
  }
  return x;
}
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
