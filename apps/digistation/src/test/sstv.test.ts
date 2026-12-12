/**
 * File Name sstv.test.ts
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
 * SSTV: every mode sent (sstvWave) and received (SstvReceiver), with its VIS code: the right mode is named, and
 * the picture comes back close to what was sent; a sound card a little fast (slant) and a signal off tune are
 * corrected; noise finds nothing; a picture started by hand finds its lines.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inflateSync, deflateSync } from 'node:zlib';
import { SSTV_MODES, SstvReceiver, sstvMode, sstvPng, sstvSeconds, sstvWave, type SstvMode, type SstvPicture } from '../main/sstv';

const RATE = 12000;
/** a test picture: smooth colour ramps and blocks (SSTV can't carry sharp edges in 3 kHz) */
function picture(m: SstvMode): Uint8Array {
  const out = new Uint8Array(m.width * m.height * 3);
  for (let y = 0; y < m.height; y++) for (let x = 0; x < m.width; x++) {
    const i = 3 * (y * m.width + x);
    out[i] = Math.round((255 * x) / (m.width - 1));
    out[i + 1] = Math.round((255 * y) / (m.height - 1));
    out[i + 2] = (Math.floor((4 * x) / m.width) + Math.floor((4 * y) / m.height)) % 2 ? 200 : 40;
  }
  return out;
}
let seed = 1;
const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296 - 0.5; };
/** audio with noise, optionally played back `clock` times as fast and moved `shiftHz` */
function air(w: Float32Array, noise: number, clock = 1, shiftHz = 0): Float32Array {
  const n = Math.floor(w.length / clock);
  const out = new Float32Array(n + RATE);
  // a frequency shift: the analytic signal turned (good enough for these tones: a Hilbert pair from phase)
  let ph = 0;
  for (let i = 0; i < n; i++) {
    const t = i * clock, k = Math.floor(t), f = t - k;
    let v = (w[k] ?? 0) * (1 - f) + (w[k + 1] ?? 0) * f;
    if (shiftHz) {
      // shift by mixing the tone's own phase: estimate it from v and its derivative
      ph += (2 * Math.PI * shiftHz) / RATE;
      const d = ((w[k + 1] ?? 0) - (w[k] ?? 0));
      v = v * Math.cos(ph) - (d / (2 * Math.PI * 1800 / RATE)) * Math.sin(ph);
    }
    out[i + RATE / 2] = v + noise * rnd();
  }
  return out;
}
function receive(audio: Float32Array, start?: string): { pics: SstvPicture[]; names: string[]; rows: number } {
  const pics: SstvPicture[] = []; let rows = 0;
  const r = new SstvReceiver(RATE, { image: p => pics.push(p), rows: (_f, rs) => { rows += rs.length; } });
  r.active = true;
  if (start) r.startNow(start);
  const names: string[] = [];
  for (let i = 0; i < audio.length; i += 1024) for (const d of r.push(audio.subarray(i, i + 1024))) names.push(d.label);
  if (r.receiving) r.end('ended');
  return { pics, names, rows };
}
/** mean difference per colour, 0 … 255, leaving out the picture's edges */
function diff(m: SstvMode, a: Uint8Array, rows: Uint8Array[]): number {
  let s = 0, n = 0;
  for (let y = 2; y < Math.min(m.height, rows.length) - 2; y++) for (let x = 8; x < m.width - 8; x++) for (let c = 0; c < 3; c++) {
    s += Math.abs(a[3 * (y * m.width + x) + c] - rows[y][3 * x + c]); n++;
  }
  return s / n;
}

test('sstv: every mode, with its VIS code, comes back as sent', () => {
  for (const m of SSTV_MODES) {
    const img = picture(m);
    const { pics, names } = receive(air(sstvWave(m, img, RATE), 0.02));
    assert.deepEqual(names, [`SSTV ${m.name}`], m.name);
    assert.equal(pics.length, 1, m.name);
    assert.equal(pics[0].rows.length, m.height, m.name);
    assert.equal(pics[0].why, 'complete');
    const d = diff(m, img, pics[0].rows);
    assert.ok(d < 6, `${m.name}: off by ${d.toFixed(1)}`);
  }
});

test('sstv: a sound card 0.2 % fast (slant) and a signal 60 Hz off tune are corrected', () => {
  for (const id of ['M1', 'S1', 'R36', 'PD120']) {
    const m = sstvMode(id)!, img = picture(m);
    const { pics } = receive(air(sstvWave(m, img, RATE), 0.02, 1.002));
    assert.ok(diff(m, img, pics[0].rows) < 6, `${m.name} slant: ${diff(m, img, pics[0].rows).toFixed(1)}`);
  }
  const m = sstvMode('M2')!, img = picture(m);
  const { pics, names } = receive(air(sstvWave(m, img, RATE), 0.02, 1, 60));
  assert.deepEqual(names, ['SSTV Martin 2']);
  assert.ok(diff(m, img, pics[0].rows) < 16, `off tune: ${diff(m, img, pics[0].rows).toFixed(1)}`);
});

test('sstv: a weak picture still comes; noise alone gives nothing', () => {
  const m = sstvMode('M2')!, img = picture(m);
  const { pics, names } = receive(air(sstvWave(m, img, RATE), 0.4));   // about 8 dB SNR in 3 kHz
  assert.deepEqual(names, ['SSTV Martin 2']);
  assert.ok(diff(m, img, pics[0].rows) < 32, `weak: ${diff(m, img, pics[0].rows).toFixed(1)}`);
  const noise = new Float32Array(RATE * 60).map(() => 0.5 * rnd());
  assert.deepEqual(receive(noise).names, []);
});

test('sstv: started by hand (no VIS heard), the lines are found from the syncs', () => {
  for (const id of ['M1', 'S2', 'R36', 'PD90']) {
    const m = sstvMode(id)!, img = picture(m);
    const w = sstvWave(m, img, RATE, 0.3, false);
    // pressed 0.4 s before it starts: the picture is a little longer than the buffer holds, so the end is cut
    const { pics, names } = receive(air(w, 0.02), id);
    assert.deepEqual(names, []);
    assert.equal(pics.length, 1, m.name);
    assert.ok(pics[0].rows.length >= m.height - 4, `${m.name}: ${pics[0].rows.length} lines`);
    assert.ok(diff(m, img, pics[0].rows) < 16, `${m.name} by hand: ${diff(m, img, pics[0].rows).toFixed(1)}`);
  }
});

test('sstv: a picture heard on another mode is kept a while, and drawn if the screen switches to SSTV', () => {
  const m = sstvMode('R36')!, img = picture(m);
  const audio = air(sstvWave(m, img, RATE), 0.02);
  const pics: SstvPicture[] = [];
  const r = new SstvReceiver(RATE, { image: p => pics.push(p) });
  const cut = Math.floor(audio.length / 3);
  r.push(audio.subarray(0, cut));
  assert.equal(pics.length, 0);
  r.active = true;
  r.push(audio.subarray(cut));
  assert.equal(pics.length, 1);
  assert.equal(pics[0].rows.length, 240);
  assert.ok(diff(m, img, pics[0].rows) < 14);
});

test('sstv: the timings are the published ones; the PNG is a colour PNG of the picture', () => {
  const secs = Object.fromEntries(SSTV_MODES.map(m => [m.id, Math.round(sstvSeconds(m) * 10) / 10]));
  assert.deepEqual(secs, { M1: 114.3, M2: 58.1, S1: 109.6, S2: 71.1, SDX: 268.9, R36: 36, R72: 72, PD50: 49.7, PD90: 90, PD120: 126.1, PD160: 160.9, PD180: 187.1, PD240: 248, PD290: 288.7, SC2180: 182, P3: 203, P5: 304.6, P7: 406.1 });
  assert.equal(new Set(SSTV_MODES.map(m => m.vis)).size, SSTV_MODES.length);
  const rows = [Uint8Array.from([255, 0, 0, 0, 255, 0]), Uint8Array.from([0, 0, 255, 9, 9, 9])];
  const png = sstvPng(rows, 2, b => deflateSync(b));
  assert.deepEqual([...png.subarray(1, 4)].map(c => String.fromCharCode(c)).join(''), 'PNG');
  const dv = new DataView(png.buffer, png.byteOffset);
  assert.equal(dv.getUint32(16), 2); assert.equal(dv.getUint32(20), 2); assert.equal(png[25], 2);
  const idat = png.subarray(41, 41 + dv.getUint32(33));
  assert.deepEqual([...inflateSync(idat)], [0, 255, 0, 0, 0, 255, 0, 0, 0, 0, 255, 9, 9, 9]);
});

test('sstv: a dropout in the audio (40 ms, or a whole Robot 36 line) spoils only the lines next to it', () => {
  for (const [id, ms] of [['M1', 40], ['PD120', 125], ['R36', 40], ['R36', 150]] as const) {
    const m = sstvMode(id)!, img = picture(m), w = sstvWave(m, img, RATE);
    const cut = Math.floor(w.length * 0.4), drop = (ms * RATE) / 1000;
    const holed = new Float32Array(w.length - drop);
    holed.set(w.subarray(0, cut)); holed.set(w.subarray(cut + drop), cut);
    const { pics } = receive(air(holed, 0.02));
    assert.equal(pics[0].rows.length, m.height, `${m.name}, ${ms} ms out: ${pics[0].rows.length} lines`);
    let bad = 0;
    for (let y = 0; y < m.height; y++) {
      let e = 0, n = 0;
      for (let x = 8; x < m.width - 8; x++) for (let c = 0; c < 3; c++) { e += Math.abs(img[3 * (y * m.width + x) + c] - pics[0].rows[y][3 * x + c]); n++; }
      if (e / n > 20) bad++;
    }
    // a few units (Robot 36: two lines each); a whole Robot 36 line takes three units to be sure of
    assert.ok(bad <= (id === 'R36' && ms === 150 ? 6 : 4) * m.rows, `${m.name}, ${ms} ms out: ${bad} lines spoilt`);
  }
});
