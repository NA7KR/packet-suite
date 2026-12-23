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
 * Part of : Tests – npm test
 * Purpose : Tests the SSTV modem.
 *
 * SSTV: every mode sent (sstvWave) and received (SstvReceiver), with its VIS code (8 bits, MMSSTV's 16, or FAX480's
 * start signal): the right mode is named, and the picture comes back close to what was sent; a sound card a little
 * fast (slant) and a signal off tune are corrected; noise finds nothing; a picture started by hand finds its lines.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inflateSync, deflateSync } from 'node:zlib';
import { SSTV_KEYBOARD_MODES } from '../shared/types';
import { SSTV_MODES, SstvReceiver, SstvSender, sstvMode, sstvPng, sstvSeconds, sstvTones, sstvWave, type SstvMode, type SstvPicture } from '../main/sstv';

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
/** moved `hz` exactly (a 201-tap Hilbert pair), with noise: air()'s quick shift is good to a few Hz only near 1800 Hz,
 *  enough for 800 Hz wide pictures but not the narrow modes' 256 Hz */
function shifted(w: Float32Array, hz: number, noise: number): Float32Array {
  const N = 201, h = new Float32Array(N);
  for (let i = 0; i < N; i++) { const k = i - 100; h[i] = k % 2 ? (2 / (Math.PI * k)) * (0.54 - 0.46 * Math.cos((2 * Math.PI * i) / (N - 1))) : 0; }
  const out = new Float32Array(w.length + RATE);
  for (let n = 0; n < w.length; n++) {
    let q = 0;
    for (let i = 0; i < N; i++) { const j = n - i + 100; if (j >= 0 && j < w.length) q += h[i] * w[j]; }
    const ph = (2 * Math.PI * hz * n) / RATE;
    out[n + RATE / 2] = w[n] * Math.cos(ph) - q * Math.sin(ph) + noise * rnd();
  }
  return out;
}
/** Runs audio through the receiver in pieces, as the sound card gives it. */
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
/** mean difference per colour, 0 … 255, leaving out the picture's edges (B&W modes: from the picture's brightness) */
function diff(m: SstvMode, a: Uint8Array, rows: Uint8Array[]): number {
  let s = 0, n = 0;
  for (let y = 2; y < Math.min(m.height, rows.length) - 2; y++) for (let x = 8; x < m.width - 8; x++) for (let c = 0; c < 3; c++) {
    const i = 3 * (y * m.width + x);
    const want = m.color === 'BW' ? 0.299 * a[i] + 0.587 * a[i + 1] + 0.114 * a[i + 2] : a[i + c];
    s += Math.abs(want - rows[y][3 * x + c]); n++;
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
    // the narrow modes swing 256 Hz from black to white, not 800, so the same noise moves them three times as far
    assert.ok(d < (m.kind === 'narrow' ? 9 : 6), `${m.name}: off by ${d.toFixed(1)}`);
  }
});

test('sstv: a sound card 0.2 % fast (slant) and a signal 60 Hz off tune are corrected', () => {
  for (const id of ['M1', 'S1', 'R36', 'PD120', 'MR73', 'MP73', 'BW12', 'FAX480']) {
    const m = sstvMode(id)!, img = picture(m);
    const { pics } = receive(air(sstvWave(m, img, RATE), 0.02, 1.002));
    assert.ok(diff(m, img, pics[0].rows) < 6, `${m.name} slant: ${diff(m, img, pics[0].rows).toFixed(1)}`);
  }
  const m = sstvMode('M2')!, img = picture(m);
  const { pics, names } = receive(air(sstvWave(m, img, RATE), 0.02, 1, 60));
  assert.deepEqual(names, ['SSTV Martin 2']);
  assert.ok(diff(m, img, pics[0].rows) < 16, `off tune: ${diff(m, img, pics[0].rows).toFixed(1)}`);
  // MMSSTV's 16-bit VIS and FAX480's start signal, off tune too
  for (const id of ['MP73', 'FAX480']) {
    const m = sstvMode(id)!, img = picture(m);
    const { pics, names } = receive(air(sstvWave(m, img, RATE), 0.02, 1, -60));
    assert.deepEqual(names, [`SSTV ${m.name}`]);
    assert.ok(diff(m, img, pics[0].rows) < 16, `${m.name} off tune: ${diff(m, img, pics[0].rows).toFixed(1)}`);
  }
});

test('sstv: MMSSTV 16-bit VIS codes: weak still read, one not known is named, and no 8-bit code is read from one', () => {
  const m = sstvMode('MR73')!, img = picture(m);
  const { pics, names } = receive(air(sstvWave(m, img, RATE), 0.4));
  assert.deepEqual(names, ['SSTV MMSSTV MR73']);
  // colour difference (as Robot 72, 39 here too) carries the noise further than Martin's green, blue and red
  assert.ok(diff(m, img, pics[0].rows) < 45, `weak: ${diff(m, img, pics[0].rows).toFixed(1)}`);
  const unknown = { ...sstvMode('MR73')!, vis: 0x2399, height: 16 };
  assert.deepEqual(receive(air(sstvWave(unknown, picture(unknown), RATE), 0.02)).names, ['SSTV (VIS code 0x23 0x99, a mode DigiStation does not have)']);
  // every 16-bit code we have: heard as itself and nothing else
  for (const mm of SSTV_MODES.filter(x => x.vis > 0xff && x.vis <= 0xffff)) {
    const short = { ...mm, height: 2 * mm.rows };
    assert.deepEqual(receive(air(sstvWave(short, picture(short), RATE), 0.02)).names, [`SSTV ${mm.name}`]);
  }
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
  for (const id of ['M1', 'S2', 'R36', 'PD90', 'R24', 'MR73', 'BW8', 'FAX480']) {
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

test('sstv: a picture cut short by another VIS keeps only the lines that were sent', () => {
  const m = { ...sstvMode('BW12')!, height: 40 }, img = picture(m), next = sstvMode('BW8')!;
  const a = sstvWave(m, img, RATE), b = sstvWave(next, picture(next), RATE);
  const w = new Float32Array(a.length + 3 * RATE + b.length);
  w.set(a); w.set(b, a.length + 3 * RATE);
  const { pics, names } = receive(air(w, 0.02), undefined);
  assert.deepEqual(names, ['SSTV Robot B&W 12', 'SSTV Robot B&W 8']);
  assert.ok(['a new picture', 'signal lost'].includes(pics[0].why), pics[0].why);   // whichever comes first
  assert.equal(pics[0].rows.length, 40);
  assert.ok(diff(m, img, pics[0].rows) < 6);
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
  assert.deepEqual(secs, {
    M1: 114.3, M2: 58.1, S1: 109.6, S2: 71.1, SDX: 268.9, M3: 57.1, M4: 29, S3: 54.8, S4: 35.6, R24: 24, R36: 36, R72: 72, BW8: 8, BW12: 12,
    PD50: 49.7, PD90: 90, PD120: 126.1, PD160: 160.9, PD180: 187.1, PD240: 248, PD290: 288.7, SC260: 61.5, SC2120: 121.7, SC2180: 182,
    P3: 203, P5: 304.6, P7: 406.1, MR73: 73.3, MR90: 90.2, MR115: 115.3, MR140: 140.4, MR175: 175.2, MP73: 73, MP115: 115.5, MP140: 139.5,
    MP175: 175.4, ML180: 180.2, ML240: 239.7, ML280: 280.4, ML320: 320.1, MN73: 73, MN110: 109.8, MN140: 139.5, MC110: 109.7,
    MC140: 140.4, MC180: 180.4, FAX480: 133.6,
    // AVT 90: 90 s of picture, after the two more VIS codes and the header (7.1 s)
    AVT90: 97.1,
  });
  // and each line as long as MMSSTV's (QSSTV's for FAX480), ms
  const line: Record<string, number> = { M3: 446.446, M4: 226.798, S3: 428.22, S4: 277.692, R24: 200, BW8: 66.89709, BW12: 100, SC260: 240.3846,
    SC2120: 475.52248, SC2180: 711.0437, MR73: 286.3, MR90: 352.3, MR115: 450.3, MR140: 548.3, MR175: 684.3, MP73: 570, MP115: 902, MP140: 1090,
    MP175: 1370, ML180: 363.3, ML240: 483.3, ML280: 565.3, ML320: 645.3, MN73: 570, MN110: 858, MN140: 1090, MC110: 428.5, MC140: 548.5,
    MC180: 704.5, AVT90: 375, FAX480: 267.266 };
  for (const [id, ms] of Object.entries(line)) assert.ok(Math.abs(sstvMode(id)!.unitMs - ms) < 1e-6, `${id}: ${sstvMode(id)!.unitMs}`);
  assert.equal(new Set(SSTV_MODES.map(m => m.vis)).size, SSTV_MODES.length);
  // the screen's list is the same modes, in the same order
  assert.deepEqual(SSTV_KEYBOARD_MODES.map(x => [...x]), SSTV_MODES.map(m => [m.id, m.name, m.width, m.height]));
  const rows = [Uint8Array.from([255, 0, 0, 0, 255, 0]), Uint8Array.from([0, 0, 255, 9, 9, 9])];
  const png = sstvPng(rows, 2, b => deflateSync(b));
  assert.deepEqual([...png.subarray(1, 4)].map(c => String.fromCharCode(c)).join(''), 'PNG');
  const dv = new DataView(png.buffer, png.byteOffset);
  assert.equal(dv.getUint32(16), 2); assert.equal(dv.getUint32(20), 2); assert.equal(png[25], 2);
  const idat = png.subarray(41, 41 + dv.getUint32(33));
  assert.deepEqual([...inflateSync(idat)], [0, 255, 0, 0, 0, 255, 0, 0, 0, 0, 255, 9, 9, 9]);
});

test('sstv: a dropout in the audio (40 ms, or a whole Robot 36 line, early or late) spoils only the lines next to it', () => {
  // [mode, ms dropped, where (fraction of the audio)]: early ones too, before there are enough syncs to fit a line
  // through on that side (the real-app test's fake sound card once skipped 50 ms at MP73's fourth unit)
  for (const [id, ms, at] of [['M1', 40, 0.4], ['PD120', 125, 0.4], ['R36', 40, 0.4], ['R36', 150, 0.4], ['MP73', 50, 0.04], ['M1', 40, 0.03], ['PD120', 125, 0.02]] as const) {
    const m = sstvMode(id)!, img = picture(m), w = sstvWave(m, img, RATE);
    const cut = Math.floor(w.length * at), drop = (ms * RATE) / 1000;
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
    // early: at most the unit it is in and the next (the timing before the jump is kept for the units before it)
    assert.ok(bad <= (at < 0.1 ? 2 : id === 'R36' && ms === 150 ? 6 : 4) * m.rows, `${m.name}, ${ms} ms out: ${bad} lines spoilt`);
  }
});

test('sstv: Robot 36 after a dropout: every line after it is still its own line (none a line or two off), and it goes on', () => {
  // grey, one brightness level per line: a row's mean brightness minus its line number is how many lines off it is
  const m = sstvMode('R36')!, img = new Uint8Array(m.width * m.height * 3);
  for (let y = 0; y < m.height; y++) img.fill(y + 8, 3 * y * m.width, 3 * (y + 1) * m.width);
  const w = sstvWave(m, img, RATE);
  // less than a line, about half a line (lines are 150 ms: the gap falls between the two syncs of a unit), a line,
  // more than a line; at line 92
  for (const ms of [40, 70, 75, 80, 110, 150, 200]) {
    const cut = Math.floor(w.length * 0.4), drop = (ms * RATE) / 1000;
    const holed = new Float32Array(w.length - drop);
    holed.set(w.subarray(0, cut)); holed.set(w.subarray(cut + drop), cut);
    const { pics } = receive(air(holed, 0.02));
    assert.equal(pics[0].rows.length, 240, `${ms} ms out: ${pics[0].rows.length} lines (${pics[0].why})`);
    const off = pics[0].rows.map((row, y) => {
      let sum = 0;
      for (let x = 20; x < 300; x++) sum += 0.299 * row[3 * x] + 0.587 * row[3 * x + 1] + 0.114 * row[3 * x + 2];
      return Math.round(sum / 280 - (y + 8));
    });
    // the unit the gap is in (lines 92 and 93, and with half a line the next) may be spoiled; the rest, not a line out
    const wrong = off.map((d, y) => [y, d]).filter(([y, d]) => d !== 0 && (y < 92 || y > 95));
    assert.deepEqual(wrong, [], `${ms} ms out: lines off ${JSON.stringify(wrong.slice(0, 6))}`);
  }
});


test('sstv: MMSSTV narrow modes: every VIS heard as itself and no other, one not known named, off tune, slant, by hand', () => {
  for (const mm of SSTV_MODES.filter(x => x.kind === 'narrow')) {
    const short = { ...mm, height: 2 * mm.rows };
    assert.deepEqual(receive(air(sstvWave(short, picture(short), RATE), 0.02)).names, [`SSTV ${mm.name}`]);
  }
  // as MMSSTV checks it: 0x2D, 0x15, then the code and the code xor 0x15; 7 is not a mode
  const unknown = { ...sstvMode('MN73')!, vis: 0x56d | (7 << 12) | ((7 ^ 0x15) << 18), height: 16 };
  assert.deepEqual(receive(air(sstvWave(unknown, picture(unknown), RATE), 0.02)).names, ['SSTV (VIS code 0x48756D, narrow, a mode DigiStation does not have)']);
  for (const [id, shift, clock] of [['MN73', 60, 1], ['MC110', -60, 1], ['MC140', 0, 1.002], ['MN110', 0, 0.998]] as const) {
    const m = sstvMode(id)!, img = picture(m), w = sstvWave(m, img, RATE);
    const { pics, names } = receive(shift ? shifted(w, shift, 0.02) : air(w, 0.02, clock));
    assert.deepEqual(names, [`SSTV ${m.name}`]);
    assert.ok(diff(m, img, pics[0].rows) < 16, `${m.name} ${shift} Hz, clock ${clock}: ${diff(m, img, pics[0].rows).toFixed(1)}`);
  }
  for (const id of ['MN73', 'MC180']) {
    const m = sstvMode(id)!, img = picture(m);
    const { pics } = receive(air(sstvWave(m, img, RATE, 0.3, false), 0.02), id);
    assert.ok(pics[0].rows.length >= m.height - 4 && diff(m, img, pics[0].rows) < 16, `${m.name} by hand: ${diff(m, img, pics[0].rows).toFixed(1)}`);
  }
});

test('sstv: AVT 90: its lines found from the header, whichever of its three VIS codes is heard, with words lost, or started by hand', () => {
  const m = sstvMode('AVT90')!, img = picture(m), w = sstvWave(m, img, RATE);
  for (const cutMs of [0, 910, 1820]) {
    // the audio from the first, second or third VIS code: heard once, the same picture
    const { pics, names } = receive(air(w.subarray(Math.round((cutMs * RATE) / 1000)), 0.02));
    assert.deepEqual(names, ['SSTV AVT 90'], `from ${cutMs} ms`);
    assert.equal(pics.length, 1);
    assert.equal(pics[0].rows.length, 240);
    assert.ok(diff(m, img, pics[0].rows) < 4, `from ${cutMs} ms: ${diff(m, img, pics[0].rows).toFixed(1)}`);
  }
  // most of the header lost under a burst of noise: the words left still give it
  const a = air(w, 0.02), from = RATE / 2 + Math.round(2.75 * RATE);
  for (let i = from; i < from + 4 * RATE; i++) a[i] += 2 * rnd();
  let r = receive(a);
  assert.ok(diff(m, img, r.pics[0].rows) < 4, `header mostly lost: ${diff(m, img, r.pics[0].rows).toFixed(1)}`);
  // weak
  r = receive(air(w, 0.4));
  assert.deepEqual(r.names, ['SSTV AVT 90']);
  assert.ok(diff(m, img, r.pics[0].rows) < 32, `weak: ${diff(m, img, r.pics[0].rows).toFixed(1)}`);
  // started by hand during the header (no VIS heard)
  r = receive(air(w.subarray(Math.round(3.5 * RATE)), 0.02), 'AVT90');
  assert.deepEqual(r.names, []);
  assert.ok(diff(m, img, r.pics[0].rows) < 4, `by hand: ${diff(m, img, r.pics[0].rows).toFixed(1)}`);
});

test('sstv: sending, a piece at a time, is the same audio as all at once', () => {
  const m = sstvMode('R36')!, img = picture(m), whole = sstvWave(m, img, 48000, 0.4);
  const s = new SstvSender(sstvTones(m, img), 48000, 0.4);
  const parts: Float32Array[] = [];
  for (let w = s.next(300); w; w = s.next(300)) parts.push(w);
  assert.equal(s.done, 1);
  const all = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
  let k = 0; for (const p of parts) { all.set(p, k); k += p.length; }
  assert.equal(all.length, whole.length);
  let worst = 0; for (let i = 0; i < all.length; i++) worst = Math.max(worst, Math.abs(all[i] - whole[i]));
  assert.ok(worst < 1e-6, String(worst));
});

test('engine: SSTV sends a picture (Robot B&W 8): keys up, sends its VIS code and lines, keys down; it reads back', async () => {
  const { RttyEngine, RTTY_DEFAULTS } = await import('../main/rttyengine');
  const chunks: Float32Array[] = [];
  const ptt: boolean[] = [];
  const settings = { ...RTTY_DEFAULTS, mode: 'SSTV' as const, sstvMode: 'BW8' };
  const eng = new RttyEngine({
    settings: () => settings, audioStart: () => undefined, audioStop: () => undefined,
    stream: w => { chunks.push(w); }, streamStop: () => undefined, txLevel: () => 0.4,
    ptt: async on => { ptt.push(on); }, setSideband: async () => undefined,
  });
  const m = sstvMode('BW8')!, img = picture(m);
  await eng.start();
  await assert.rejects(eng.sendPicture(new Uint8Array(10), 'BW8'), /160 × 120/);
  await assert.rejects(eng.send('hi'), /Send picture/);
  const ended = new Promise(r => eng.once('tx-end', r));
  await eng.sendPicture(img, 'BW8');
  assert.equal(eng.status().sstvSending, 'Robot B&W 8');
  await ended;
  assert.deepEqual(ptt, [true, false]);
  assert.equal(eng.status().sstvSending, undefined);
  const all = new Float32Array(chunks.reduce((n, c) => n + c.length, 0));
  let k = 0; for (const c of chunks) { all.set(c, k); k += c.length; }
  const x = new Float32Array(Math.floor(all.length / 4));
  for (let i = 0; i < x.length; i++) x[i] = all[4 * i];
  const { pics, names } = receive(air(x, 0.02));
  assert.deepEqual(names, ['SSTV Robot B&W 8']);
  assert.ok(diff(m, img, pics[0].rows) < 6, `sent: ${diff(m, img, pics[0].rows).toFixed(1)}`);
  // Stop: keys down at once
  const stopped = new Promise(r => eng.once('tx-end', r));
  await eng.sendPicture(img, 'BW8');
  eng.abort();
  await stopped;
  assert.deepEqual(ptt, [true, false, true, false]);
  assert.equal(eng.status().transmitting, false);
  eng.stop();
});
