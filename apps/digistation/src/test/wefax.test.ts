/**
 * File Name wefax.test.ts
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
 * Purpose : Tests the weather fax receiver.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deflateSync, inflateSync } from 'node:zlib';
import { WEFAX_LPMS, WEFAX_MODES, WefaxDemodulator, WefaxModulator, wefaxPng, wefaxWidth } from '../main/wefax';
import { WEFAX_KEYBOARD_MODES } from '../shared/types';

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

/** a test chart: a grey ramp down the left quarter, a chequerboard, then a ramp across */
function chart(mode: string, height: number) {
  const width = wefaxWidth(mode), pixels = new Uint8Array(width * height);
  for (let r = 0; r < height; r++) {
    for (let c = 0; c < width; c++) {
      pixels[r * width + c] = c < width / 4 ? Math.round((255 * r) / (height - 1))
        : c < width / 2 ? ((Math.floor(c / 40) + Math.floor(r / 8)) % 2 ? 255 : 0)
          : Math.round((255 * (c - width / 2)) / (width / 2));
    }
  }
  return { pixels, width, height };
}

/** Runs audio through the receiver in pieces, as the sound card gives it. */
function receive(mode: string, lpm: number, o: { snrDb?: number; seed?: number; off?: number; height?: number; pad?: number } = {}) {
  const c = chart(mode, o.height ?? 40);
  const m = new WefaxModulator(mode, lpm, 12000, 0.5, 1900 + (o.off ?? 0));
  const sig = m.chart(c, { phasingLines: 10, aptSeconds: 5, blackSeconds: 2 });
  const x = new Float32Array(sig.length + 30000);
  x.set(sig, o.pad ?? 7000);
  if (o.snrDb !== undefined) {
    const r = mulberry(o.seed ?? 1), sg = Math.sqrt((0.125 / 10 ** (o.snrDb / 10)) * 2);
    for (let i = 0; i < x.length; i++) x[i] += sg * gauss(r);
  }
  const rows: Uint8Array[] = [];
  const images: { rows: Uint8Array[]; width: number; why: string }[] = [];
  const d = new WefaxDemodulator({ mode, lpm }, row => { rows.push(row.slice()); }, (r, width, why) => { images.push({ rows: r, width, why }); });
  // the states, in the order they came
  const states: string[] = [];
  for (let i = 0; i < x.length; i += 1000) { d.push(x.subarray(i, i + 1000)); if (states.at(-1) !== d.state) states.push(d.state); }
  return { c, rows, images, states, d };
}

/** the average difference (0 … 255) between what came and the chart, with the columns shifted by `shift`,
 *  leaving the edges of the line out; row 0 is the white line after phasing */
function difference(rows: Uint8Array[], c: { pixels: Uint8Array; width: number; height: number }, shift = 0) {
  let e = 0, n = 0;
  for (let r = 1; r <= c.height; r++) {
    for (let col = 50; col < c.width - 50; col++) { e += Math.abs(rows[r][col] - c.pixels[(r - 1) * c.width + col + shift]); n++; }
  }
  return e / n;
}
/** the column shift that fits best */
function bestShift(rows: Uint8Array[], c: { pixels: Uint8Array; width: number; height: number }) {
  let best = 0, bestE = Infinity;
  for (let s = -20; s <= 20; s++) {
    let e = 0;
    for (let r = 1; r <= c.height; r++) for (let col = 50; col < c.width - 50; col += 7) e += Math.abs(rows[r][col] - c.pixels[(r - 1) * c.width + col + s]);
    if (e < bestE) { bestE = e; best = s; }
  }
  return best;
}

test('WEFAX modes, widths (IOC · π) and the screen\'s list', () => {
  assert.deepEqual([...WEFAX_KEYBOARD_MODES], [...WEFAX_MODES]);
  assert.equal(wefaxWidth('WEFAX576'), 1809);
  assert.equal(wefaxWidth('WEFAX288'), 904);
  assert.deepEqual([...WEFAX_LPMS], [60, 90, 100, 120, 180, 240]);
});

test('a chart comes through APT start, phasing and APT stop, lined up to within a pixel, at IOC 576 and 288 and 60 to 240 lines a minute', () => {
  for (const [mode, lpm] of [['WEFAX576', 120], ['WEFAX288', 60], ['WEFAX576', 60], ['WEFAX576', 240]] as const) {
    const { c, rows, images, states } = receive(mode, lpm);
    assert.deepEqual(states, ['APT', 'PHASING', 'IMAGE', 'APT'], `${mode} ${lpm}`);
    assert.equal(images.length, 1, `${mode} ${lpm}`);
    assert.equal(images[0].why, 'apt stop');
    assert.equal(images[0].width, c.width);
    // the chart, the white line before it, and a few lines of APT stop before it is heard
    assert.ok(rows.length >= c.height + 1 && rows.length <= c.height + 8, `${mode} ${lpm}: ${rows.length} lines`);
    // the white line after phasing
    assert.ok(rows[0].slice(50, -50).every(v => v > 230), `${mode} ${lpm}: line 0`);
    assert.ok(Math.abs(bestShift(rows, c)) <= 1, `${mode} ${lpm}: shifted ${bestShift(rows, c)}`);
    assert.ok(difference(rows, c) < 16, `${mode} ${lpm}: difference ${difference(rows, c)}`);
  }
});

test('started at any point in the second, and 20 Hz off tune, the chart still lines up', () => {
  for (const pad of [1000, 3333, 8888]) {
    const { c, rows } = receive('WEFAX576', 120, { pad });
    assert.ok(Math.abs(bestShift(rows, c)) <= 1, `pad ${pad}`);
  }
  const { c, rows } = receive('WEFAX576', 120, { off: 20 });
  assert.ok(Math.abs(bestShift(rows, c)) <= 1);
  // 20 Hz is 2.5 % of the shift: a little lighter, no worse
  assert.ok(difference(rows, c) < 20, `20 Hz off: ${difference(rows, c)}`);
});

test('noisy (SNR in 3 kHz): at 10 dB and 5 dB the chart still starts and lines up; two minutes of noise start nothing', () => {
  for (const [snrDb, limit] of [[10, 36], [5, 52]] as const) {
    for (const seed of [1, 2]) {
      const { c, rows, images } = receive('WEFAX576', 120, { snrDb, seed });
      assert.equal(images.length, 1, `${snrDb} dB seed ${seed}`);
      assert.ok(Math.abs(bestShift(rows, c)) <= 2, `${snrDb} dB seed ${seed}: shifted ${bestShift(rows, c)}`);
      assert.ok(difference(rows, c) < limit, `${snrDb} dB seed ${seed}: ${difference(rows, c)}`);
    }
  }
  const r = mulberry(3);
  let lines = 0, pictures = 0, qmax = 0;
  const d = new WefaxDemodulator({ mode: 'WEFAX576', lpm: 120 }, () => { lines++; }, () => { pictures++; });
  for (let s = 0; s < 120; s++) {
    const b = new Float32Array(12000);
    for (let i = 0; i < b.length; i++) b[i] = 0.1 * gauss(r);
    d.push(b);
    qmax = Math.max(qmax, d.quality);
  }
  assert.equal(lines, 0);
  assert.equal(pictures, 0);
  assert.equal(d.state, 'APT');
  assert.ok(qmax < 0.3, `quality ${qmax}`);
});

test('the PNG is a greyscale picture of the lines', () => {
  const rows = [Uint8Array.from([0, 128, 255]), Uint8Array.from([10, 20, 30])];
  const png = wefaxPng(rows, 3, b => deflateSync(b));
  assert.deepEqual([...png.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
  const dv = new DataView(png.buffer, png.byteOffset);
  assert.equal(dv.getUint32(16), 3);
  assert.equal(dv.getUint32(20), 2);
  assert.equal(png[24], 8);
  assert.equal(png[25], 0);
  const idatLen = dv.getUint32(33);
  assert.equal(String.fromCharCode(...png.subarray(37, 41)), 'IDAT');
  assert.deepEqual([...inflateSync(png.subarray(41, 41 + idatLen))], [0, 0, 128, 255, 0, 10, 20, 30]);
});

test('engine: WEFAX receives a chart, hands each line on, keeps the picture, and will not transmit', async () => {
  const { RttyEngine, RTTY_DEFAULTS } = await import('../main/rttyengine');
  const settings = { ...RTTY_DEFAULTS, mode: 'WEFAX' as const, wefaxMode: 'WEFAX288', wefaxLpm: 120, wefaxHz: 1900 };
  const ptt: boolean[] = [];
  const eng = new RttyEngine({
    settings: () => settings, audioStart: () => undefined, audioStop: () => undefined,
    stream: () => undefined, streamStop: () => undefined, txLevel: () => 0.4,
    ptt: async on => { ptt.push(on); }, setSideband: async () => undefined,
  });
  let lines = 0;
  const pictures: { rows: Uint8Array[]; width: number }[] = [];
  eng.on('wefax-row', () => { lines++; });
  eng.on('wefax-image', (rows: Uint8Array[], width: number) => { pictures.push({ rows, width }); });
  await eng.start();
  const sig = new WefaxModulator('WEFAX288', 120, 12000, 0.5).chart(chart('WEFAX288', 30), { phasingLines: 10, aptSeconds: 5, blackSeconds: 2 });
  const x = new Float32Array(sig.length + 12000); x.set(sig, 5000);
  for (let i = 0; i < x.length; i += 1200) eng.push(Int16Array.from(x.subarray(i, i + 1200), v => Math.round(v * 32767)));
  assert.equal(pictures.length, 1);
  assert.equal(pictures[0].width, 904);
  assert.equal(lines, pictures[0].rows.length);
  assert.ok(lines >= 31, `${lines} lines`);
  const st = eng.status();
  assert.equal(st.wefaxState, 'APT');
  assert.equal(st.wefaxPictures, 1);
  await assert.rejects(eng.send('<TX>CQ<RX>'), /receive only/);
  assert.deepEqual(ptt, []);
  eng.stop();
});
