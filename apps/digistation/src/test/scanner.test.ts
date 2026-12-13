/**
 * File Name scanner.test.ts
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
 * The mode scanner against our own transmitters: 6 s from the middle of a transmission, with noise, must be
 * named (and found at the right frequency); noise alone names nothing.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scanAudio, scanHere, ScanRunner, type Found } from '../main/scanner';
import type { Detection } from '../shared/types';
import { RttyModulator, encodeRtty, rttyIdle } from '../main/rtty';
import { PskModulator, type PskMode } from '../main/psk';
import { OliviaModulator, oliviaChars } from '../main/olivia';
import { CwModulator } from '../main/cw';
import { MfskModulator } from '../main/mfsk';
import { DominoModulator } from '../main/dominoex';
import { ThorModulator } from '../main/thor';
import { Mt63Modulator } from '../main/mt63';
import { HellModulator } from '../main/hell';
import { NavtexModulator } from '../main/navtex';

const TEXT = 'CQ CQ CQ DE N0CALL N0CALL PSE K THE QUICK BROWN FOX JUMPS OVER THE LAZY DOG 0123456789 ';
const LONG = TEXT.repeat(6);
const SEC = 12000;

function rng(seed: number) { let s = seed >>> 0; return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296); }
function gauss(r: () => number) { return Math.sqrt(-2 * Math.log(r() + 1e-12)) * Math.cos(2 * Math.PI * r()); }

/** 6 s from the middle of x (at least 6 s long), with noise for an SNR in 3 kHz (from the signal's own power) */
function cut(x: Float32Array, snrDb = 10, seed = 7) {
  assert.ok(x.length >= 6 * SEC, `signal only ${(x.length / SEC).toFixed(1)} s`);
  const s = Math.floor((x.length - 6 * SEC) / 2);
  const out = Float32Array.from(x.subarray(s, s + 6 * SEC));
  let pw = 0;
  for (let i = 0; i < out.length; i++) pw += out[i] * out[i];
  const r = rng(seed), sigma = Math.sqrt(((pw / out.length) / 10 ** (snrDb / 10)) * 2);
  for (let i = 0; i < out.length; i++) out[i] += sigma * gauss(r);
  return out;
}
function join(parts: Float32Array[]) {
  const out = new Float32Array(parts.reduce((n, a) => n + a.length, 0));
  let k = 0;
  for (const a of parts) { out.set(a, k); k += a.length; }
  return out;
}
/** text long enough for 6 s and more */
function enough(make: (t: string) => Float32Array) {
  let t = TEXT, x = make(t);
  while (x.length < 9 * SEC) { t += TEXT; x = make(t); }
  return x;
}
function one(found: Found[], hz: number, tol = 40) {
  const near = found.filter(f => Math.abs(f.hz - hz) < tol);
  assert.equal(near.length, 1, `one signal near ${hz} Hz: ${JSON.stringify(found.map(f => [Math.round(f.hz), f.label, f.measured]))}`);
  return near[0];
}

const rtty = (baud: number, shift: number, hz: number) => {
  const m = new RttyModulator({ centerHz: hz, shift, baud }, 12000, 0.5);
  const st = { figs: false };
  return m.wave([rttyIdle(5), rttyIdle(5), ...encodeRtty(LONG, st, { bits: 5 })]);
};
const psk = (mode: PskMode, hz: number) => enough(t => { const m = new PskModulator({ mode, centerHz: hz }, 12000, 0.5); return join([m.idle(32), m.text(t), m.idle(8)]); });
const olivia = (preset: string, hz: number, contestia = false) => enough(t => {
  const m = new OliviaModulator({ preset, centerHz: hz, contestia }, 48000, 0.5);
  const chars = oliviaChars(t, contestia), parts: Float32Array[] = [];
  for (let i = 0; i < chars.length; i += m.bps) parts.push(m.block(chars.slice(i, i + m.bps)));
  const hi = join(parts), out = new Float32Array(Math.floor(hi.length / 4));
  for (let i = 0; i < out.length; i++) out[i] = (hi[4 * i] + hi[4 * i + 1] + hi[4 * i + 2] + hi[4 * i + 3]) / 4;
  return out;
});

const cases: [string, () => Float32Array, number, RegExp][] = [
  ['RTTY 45.45/170', () => rtty(45.45, 170, 1500), 1500, /^RTTY 45\.45\/170$/],
  ['RTTY 75/850', () => rtty(75, 850, 1700), 1700, /^RTTY 75\/850$/],
  ['PSK31', () => psk('PSK31', 1000), 1000, /^PSK31$/],
  ['PSK125', () => psk('PSK125', 1800), 1800, /^PSK125\b/],
  ['QPSK63', () => psk('QPSK63', 1200), 1200, /^QPSK63$/],
  ['8PSK250', () => psk('8PSK250', 1500), 1500, /^8PSK250\b/],
  ['CW', () => enough(t => new CwModulator({ centerHz: 700, wpm: 20 }, 12000, 0.5).text(t)), 700, /^CW (1[89]|2[012]) WPM$/],
  ['Olivia 8/250', () => olivia('8/250', 1500), 1500, /^Olivia 8\/250 or Contestia 8\/250/],
  ['Olivia 32/1000', () => olivia('32/1000', 1500), 1500, /^Olivia 32\/1000\b/],
  ['MFSK16', () => enough(t => { const m = new MfskModulator({ speed: 'MFSK16', centerHz: 1500 }, 12000, 0.5); return join([m.preamble(), m.text(t)]); }), 1500, /^MFSK16\b/],
  ['DominoEX 16', () => enough(t => { const m = new DominoModulator({ speed: 'DOM16', centerHz: 1500 }, 12000, 0.5); return join([m.preamble(), m.text(t)]); }), 1500, /^DominoEX 16 or THOR16|^DominoEX 16$/],
  ['THOR 22', () => enough(t => { const m = new ThorModulator({ speed: 'THOR22', centerHz: 1500 }, 12000, 0.5); return join([m.preamble(), m.text(t)]); }), 1500, /THOR22/],
  ['MT63-1K', () => enough(t => { const m = new Mt63Modulator({ speed: 'MT63-1KL', centerHz: 1500 }, 12000, 0.5); return join([m.preamble(), m.text(t)]); }), 1500, /^MT63-1000/],
  ['Feld Hell', () => enough(t => { const m = new HellModulator({ centerHz: 1000 }, 12000, 0.5); return m.text(t); }), 1000, /^Feld Hell$/],
  ['NAVTEX', () => enough(t => new NavtexModulator(1000, 12000, 0.5).message(t)), 1000, /^NAVTEX/],
];

for (const [name, make, hz, want] of cases) {
  test(`scanner: ${name}`, () => {
    const f = one(scanAudio(cut(make(), 15)), hz, 60);
    assert.match(f.label, want, `${f.label} (${f.measured})`);
  });
}

test('scanner: noise alone names nothing', () => {
  const x = new Float32Array(6 * SEC), r = rng(3);
  for (let i = 0; i < x.length; i++) x[i] = 0.05 * gauss(r);
  assert.deepEqual(scanAudio(x).map(f => f.label), []);
});

test('scanner: three signals at once', () => {
  const a = cut(psk('PSK31', 800), 30), b = cut(rtty(45.45, 170, 1500), 30), c = cut(olivia('8/250', 2300), 30);
  const x = new Float32Array(6 * SEC);
  for (let i = 0; i < x.length; i++) x[i] = a[i] + b[i] + c[i];
  const found = scanAudio(x);
  assert.match(one(found, 800).label, /^PSK31$/);
  assert.match(one(found, 1500).label, /^RTTY 45\.45\/170$/);
  assert.match(one(found, 2300).label, /^Olivia 8\/250/);
});

test('scanner: the multi-carrier modes (PSK-R and OFDM carriers, MT63 block)', () => {
  for (const [mode, hz, want] of [['PSK250RC3', 1500, /^PSK250RC3$/], ['PSK500C4', 1500, /^PSK500C4/], ['OFDM750F', 1500, /^OFDM750F$/]] as const) {
    const f = one(scanAudio(cut(psk(mode as PskMode, hz), 15)), hz, 80);
    assert.match(f.label, want, `${mode}: ${f.label} (${f.measured})`);
  }
});

test('scanner: the receive screen\'s runner scans every 2 s, off the audio path', async () => {
  const got: Detection[][] = [];
  const run = new ScanRunner(() => scanHere, d => got.push(d), () => 1000);
  const x = psk('PSK31', 1200);
  const pcm = new Int16Array(8 * SEC);
  for (let i = 0; i < pcm.length; i++) pcm[i] = Math.round(x[(i + 2 * SEC) % x.length] * 32767);
  for (let i = 0; i < pcm.length; i += 1200) run.push(pcm.subarray(i, i + 1200));
  for (let k = 0; k < 50 && !got.length; k++) await new Promise(r => setTimeout(r, 20));
  assert.equal(got.length, 1);
  const d = got[0].find(s => Math.abs(s.hz - 1200) < 30);
  assert.ok(d, JSON.stringify(got[0]));
  assert.equal(d.source, 'scan');
  assert.equal(d.label, 'PSK31');
  assert.equal(d.mode, 'PSK31');
  assert.equal(d.at, 1000);
});
