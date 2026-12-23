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
 * Part of : Tests – npm test
 * Purpose : Tests the mode scanner.
 *
 * The mode scanner against our own transmitters: 6 s from the middle of a transmission, with noise, must be
 * named (and found at the right frequency); noise alone names nothing.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scanAudio, scanHere, ScanRunner, type Found } from '../main/scanner';
import type { Detection } from '../shared/types';
import { fcs, fcsOk, ftHeard, packetHeard } from '../main/scandetect';
import { encodeFrame } from '../main/ax25';
import { WefaxModulator } from '../main/wefax';
import { sstvMode, sstvWave } from '../main/sstv';
import { ft8Wave } from '../main/ft8tx';
import { ft4Wave, ft4Tones } from '../main/txmodes';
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
import { IfkpModulator, IFKP_SPEEDS } from '../main/ifkp';
import { FsqModulator, FSQ_SPEEDS } from '../main/fsq';
import { hellHeard } from '../main/scanhell';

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
/** Pieces of audio as one. */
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
/** The one signal found near a frequency. */
function one(found: Found[], hz: number, tol = 40) {
  const near = found.filter(f => Math.abs(f.hz - hz) < tol);
  assert.equal(near.length, 1, `one signal near ${hz} Hz: ${JSON.stringify(found.map(f => [Math.round(f.hz), f.label, f.measured]))}`);
  return near[0];
}

/** An RTTY signal. */
const rtty = (baud: number, shift: number, hz: number) => {
  const m = new RttyModulator({ centerHz: hz, shift, baud }, 12000, 0.5);
  const st = { figs: false };
  return m.wave([rttyIdle(5), rttyIdle(5), ...encodeRtty(LONG, st, { bits: 5 })]);
};
const psk = (mode: PskMode, hz: number) => enough(t => { const m = new PskModulator({ mode, centerHz: hz }, 12000, 0.5); return join([m.idle(32), m.text(t), m.idle(8)]); });
/** An Olivia or Contestia signal. */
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
  ['NAVTEX', () => enough(t => new NavtexModulator(1000, 12000, 0.5).message(t)), 1000, /^NAVTEX \/ SITOR-B$/],
];

for (const [name, make, hz, want] of cases) {
  test(`scanner: ${name}`, () => {
    const f = one(scanAudio(cut(make(), 15)), hz, 60);
    assert.match(f.label, want, `${f.label} (${f.measured})`);
  });
}

// every Hell mode, by its letters' doubled rows (scanhell.ts): named and sure, and nothing else named over it
const HELLS = [['FELDHELL', /^Feld Hell$/], ['SLOWHELL', /^Slow Hell$/], ['HELLX5', /^Feld Hell X5$/], ['HELLX9', /^Feld Hell X9$/],
  ['FSKH245', /^FSK Hell-245$/], ['FSKH105', /^FSK Hell-105$/], ['HELL80', /^Hell 80$/]] as const;
test('scanner: every Hell mode, sure, at 15 and 5 dB', () => {
  for (const [mode, want] of HELLS) {
    const x = enough(t => new HellModulator({ centerHz: 1000, mode }, 12000, 0.5).text(t));
    for (const snr of [15, 5]) {
      const found = scanAudio(cut(x, snr));
      const f = one(found, 1000, 120);
      assert.match(f.label, want, `${mode} at ${snr} dB: ${f.label} (${f.measured})`);
      assert.ok(f.sure, `${mode} at ${snr} dB not sure`);
      assert.equal(found.length, 1, `${mode}: ${found.map(q => q.label).join(' | ')}`);
    }
  }
});

test('scanner: no Hell found in signals that are not Hell', () => {
  const others: [string, Float32Array, number][] = [
    ['PSK31', psk('PSK31', 1000), 60], ['CW', enough(t => new CwModulator({ centerHz: 1000, wpm: 30 }, 12000, 0.5).text(t)), 80],
    ['RTTY', rtty(45.45, 170, 1000), 250], ['MFSK16', enough(t => { const m = new MfskModulator({ speed: 'MFSK16', centerHz: 1000 }, 12000, 0.5); return join([m.preamble(), m.text(t)]); }), 300],
  ];
  for (const [name, x, width] of others) for (const seed of [7, 8]) assert.equal(hellHeard(cut(x, 15, seed), 1000, width), null, name);
});

// IFKP and FSQ, every speed: named (the slow ones send too few symbols in 6 s to be sure), and never taken for a picture
test('scanner: IFKP and FSQ at every speed, not SSTV or WEFAX', () => {
  for (const sp of IFKP_SPEEDS) {
    const x = enough(t => { const m = new IfkpModulator({ speed: sp, centerHz: 1500 }, 12000, 0.5); return join([m.preamble(), m.text(t)]); });
    const f = one(scanAudio(cut(x, 15)), 1500, 80);
    assert.match(f.label, new RegExp(`^IFKP ${sp.slice(5).replace('.', '\\.')}$`), `${sp}: ${f.label} (${f.measured})`);
  }
  for (const sp of FSQ_SPEEDS) {
    const x = enough(t => { const m = new FsqModulator({ speed: sp, centerHz: 1500, mycall: 'N0CALL' }, 12000, 0.5); return join([m.preamble(), m.text(t)]); });
    const f = one(scanAudio(cut(x, 15)), 1500, 80);
    assert.match(f.label, new RegExp(`^FSQ ${sp.slice(4).replace('.', '\\.')}$`), `${sp}: ${f.label} (${f.measured})`);
  }
});

test('scanner: FT8 / FT4 by their tones alone are not sure (their time slots make them sure)', () => {
  const x = enough(t => new HellModulator({ centerHz: 1000, mode: 'FSKH105' }, 12000, 0.5).text(t));
  for (const f of scanAudio(cut(x, 15))) assert.ok(!(/^FT[48]$/.test(f.label) && f.sure), f.label);
});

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

// ---------------------------------------------------------------- the exact detectors

/** AX.25 frames as AFSK: flags, each frame with its FCS and bit stuffing, NRZI, phase-continuous tones */
function afsk(frames: Buffer[], mark: number, space: number, baud: number): Float32Array {
  const bits: number[] = [], flag = () => bits.push(0, 1, 1, 1, 1, 1, 1, 0);
  for (let i = 0; i < Math.round((baud * 0.15) / 8); i++) flag();
  for (const f of frames) {
    const c = fcs(f);
    let ones = 0;
    for (const v of [...f, c & 255, c >> 8]) for (let i = 0; i < 8; i++) {
      const b = (v >> i) & 1;
      bits.push(b);
      if (b && ++ones === 5) { bits.push(0); ones = 0; } else if (!b) ones = 0;
    }
    flag(); flag();
  }
  const out: number[] = [];
  let tone = 0, ph = 0, t = 0;
  for (const b of bits) {
    if (!b) tone ^= 1;
    const end = Math.round(++t * (SEC / baud));
    while (out.length < end) { ph += (2 * Math.PI * (tone ? space : mark)) / SEC; out.push(0.5 * Math.sin(ph)); }
  }
  return Float32Array.from(out);
}
const aprs = (ssid: number) => encodeFrame({ dest: { call: 'APRS', ssid: 0 }, src: { call: 'N0CALL', ssid }, command: true, control: 0x03, pid: 0xf0, info: Buffer.from(`!4740.00N/12200.00W-test ${ssid}`) });
/** 6 s: a second of quiet, the burst, quiet; noise for the SNR during the burst */
function burst(w: Float32Array, snrDb: number, seed = 3) {
  const x = new Float32Array(6 * SEC);
  x.set(w.subarray(0, 5 * SEC), SEC);
  let pw = 0;
  for (const v of w) pw += v * v;
  const r = rng(seed), sigma = Math.sqrt(((pw / w.length) / 10 ** (snrDb / 10)) * 2);
  for (let i = 0; i < x.length; i++) x[i] += sigma * gauss(r);
  return x;
}

test('scanner: AX.25 FCS (CRC-16/X.25)', () => {
  const b = Buffer.from('123456789');
  assert.equal(fcs(b), 0x906e);
  const c = fcs(b);
  assert.ok(fcsOk(Buffer.concat([b, Buffer.from([c & 255, c >> 8])])));
  assert.ok(!fcsOk(Buffer.concat([b, Buffer.from([c & 255, (c >> 8) ^ 1])])));
});

test('scanner: packet 1200 Bd (Bell 202) is read and named by who sent it', () => {
  const found = scanAudio(burst(afsk([aprs(1), aprs(2)], 1200, 2200, 1200), 10), 1_800_000_003_000);
  const f = one(found, 1700, 50);
  assert.match(f.label, /^Packet 1200 Bd \(AX\.25 N0CALL-1>APRS, N0CALL-2>APRS\)$/);
  assert.ok(f.sure);
  assert.equal(found.length, 1, found.map(q => `${Math.round(q.hz)}/${Math.round(q.width)}:${q.label}${q.sure ? "*" : ""} [${q.measured}]`).join(" | "));
});

test('scanner: packet 300 Bd (HF, 200 Hz shift)', () => {
  const f = one(scanAudio(burst(afsk([aprs(7)], 1600, 1800, 300), 6)), 1700, 50);
  assert.match(f.label, /^Packet 300 Bd \(AX\.25 N0CALL-7>APRS\)$/);
});

test('scanner: noise and an RTTY signal have no packet in them', () => {
  const x = cut(rtty(45.45, 170, 1500), 10);
  assert.deepEqual(packetHeard(x, [1500]), []);
});

test('scanner: WEFAX start tones and line rate', () => {
  const W = 200, H = 60, pixels = new Uint8Array(W * H).map((_, i) => (Math.floor(i / W) * 7 + (i % W) * 3) % 256);
  for (const [mode, lpm, label] of [['WEFAX576', 120, /^WEFAX IOC 576, APT start$/], ['WEFAX288', 60, /^WEFAX IOC 288, APT start$/]] as const) {
    const w = new WefaxModulator(mode, lpm, SEC, 0.5).chart({ width: W, height: H, pixels });
    assert.match(one(scanAudio(cut(w.subarray(0, 8 * SEC), 6)), 1900, 50).label, label);
    const pic = w.subarray(Math.round(SEC * (5 + (23 * 60) / lpm)));
    const f = one(scanAudio(cut(pic.subarray(0, 8 * SEC), 6)), 1900, 50);
    assert.equal(f.label, `WEFAX, ${lpm} lines a minute`);
    assert.equal(f.guesses[0].settings?.wefaxLpm, lpm);
  }
});

test('scanner: SSTV by its line timing', () => {
  for (const [id, label] of [['M1', /^SSTV Martin 1 or SSTV Martin 3/], ['R36', /^SSTV Robot 36/], ['PD120', /^SSTV PD 120$/]] as const) {
    const m = sstvMode(id)!;
    const w = sstvWave(m, new Uint8Array(m.width * m.height * 3).map((_, i) => (i * 13) % 256), SEC);
    const found = scanAudio(cut(w.subarray(3 * SEC, 11 * SEC), 6));
    const f = one(found, 1900, 50);
    assert.match(f.label, label);
    assert.equal(f.guesses[0].settings?.sstvMode, f.guesses[0].label === `SSTV ${m.name}` ? id : f.guesses[0].settings?.sstvMode);
  }
});

test('scanner: FT8 on its 15 s slots (and a clock that is off)', () => {
  const r = rng(5), C = [3, 1, 4, 0, 6, 5, 2], d = Array.from({ length: 58 }, () => Math.floor(r() * 8));
  const T0 = 1_800_000_000_000;      // a minute's start
  const x = new Float32Array(20 * SEC);
  x.set(ft8Wave([...C, ...d.slice(0, 29), ...C, ...d.slice(29), ...C], 1000, SEC, 0.3), 2.5 * SEC);   // T0 + 0.5 s
  for (let i = 0; i < x.length; i++) x[i] += 0.02 * gauss(r);
  const start = x.subarray(0, 6 * SEC);    // T0 − 2 s … T0 + 4 s
  let f = one(scanAudio(start, T0 + 4000), 1000, 40);
  assert.equal(f.label, 'FT8');
  assert.match(f.measured, /starts on the 15 s slot/);
  f = one(scanAudio(x.subarray(10 * SEC, 16 * SEC), T0 + 14000), 1000, 40);
  assert.match(f.measured, /ends 12\.64 s after its slot/);
  f = one(scanAudio(start, T0 + 9000), 1000, 40);
  assert.match(f.label, /^FT8\? \(not on the 15 s slots/);
  assert.ok(!f.sure);
});

test('scanner: a short burst is not FT4 or FT8', () => {
  const found = scanAudio(burst(afsk([aprs(1), aprs(2)], 1200, 2200, 1200), 6), 1_800_000_003_000);
  assert.ok(!found.some(f => /^FT[48]/.test(f.label)), found.map(q => q.label).join(' | '));
});

/** an FT8 signal's 79 tones, its data at random */
const ft8Tones = (r: () => number) => {
  const C = [3, 1, 4, 0, 6, 5, 2], d = Array.from({ length: 58 }, () => Math.floor(r() * 8));
  return [...C, ...d.slice(0, 29), ...C, ...d.slice(29), ...C];
};
/** a busy FT8 band: two slots of signals from 12 to 30 dB apart in strength, some overlapping, in noise */
function ft8Band(seed: number, per = 12) {
  const r = rng(seed), x = new Float32Array(30 * SEC), at: number[] = [];
  for (const slot of [0, 15]) for (let i = 0; i < per; i++) {
    const hz = 300 + r() * 2300, amp = 0.3 * 10 ** (-(r() * 18) / 20), w = ft8Wave(ft8Tones(r), hz, SEC, amp);
    at.push(hz);
    const k = Math.round((slot + 0.5 + (r() - 0.5) * 0.6) * SEC);
    for (let j = 0; j < w.length && k + j < x.length; j++) x[k + j] += w[j];
  }
  for (let i = 0; i < x.length; i++) x[i] += 0.15 * gauss(r);
  return { x, at };
}

test('scanner: a busy FT8 band is FT8, not Contestia, Olivia or MT63', async () => {
  const T0 = 1_800_000_000_000, names = new Map<string, number>();
  for (const seed of [11, 12, 13]) {
    const { x } = ft8Band(seed);
    let t = 0;
    const got: Detection[][] = [];
    const run = new ScanRunner(() => scanHere, d => got.push(d), () => T0 + (t / SEC) * 1000);
    for (; t < x.length;) { const n = got.length, part = x.subarray(t, t + SEC / 2); t += part.length; run.push(part); if (t >= 6 * SEC && t % (2 * SEC) === 0) for (let k = 0; k < 400 && got.length === n; k++) await new Promise(q => setTimeout(q, 10)); }
    for (const d of got.flat()) { const k = d.label.replace(/\d+ Hz wide/, ''); names.set(k, (names.get(k) ?? 0) + 1); }
  }
  const all = [...names.values()].reduce((a, v) => a + v, 0), ft8 = names.get('FT8') ?? 0;
  assert.ok(ft8 > 60 && ft8 / all > 0.9, `FT8 ${ft8} of ${all}: ${JSON.stringify([...names])}`);
});

test('scanner: FT8 and FT4 by their sync tones, and neither in noise or other modes', () => {
  const r = rng(21), x = new Float32Array(6 * SEC);
  x.set(ft8Wave(ft8Tones(r), 1200, SEC, 0.1).subarray(0, 5 * SEC), SEC);
  for (let i = 0; i < x.length; i++) x[i] += 0.1 * gauss(r);
  let h = ftHeard(x);
  assert.deepEqual(h.map(q => q.label), ['FT8'], JSON.stringify(h));
  assert.ok(Math.abs(h[0].hz - 1200 - 21.9) < 6, String(h[0].hz));
  const y = new Float32Array(6 * SEC);
  y.set(ft4Wave(ft4Tones(Array.from({ length: 77 }, () => Math.floor(r() * 2))), 900, SEC, 0.1).subarray(0, 5 * SEC), SEC / 2);
  for (let i = 0; i < y.length; i++) y[i] += 0.1 * gauss(r);
  h = ftHeard(y);
  assert.deepEqual(h.map(q => q.label), ['FT4'], JSON.stringify(h));
  for (let s = 0; s < 10; s++) assert.deepEqual(ftHeard(Float32Array.from({ length: 6 * SEC }, () => 0.1 * gauss(r))), [], 'noise');
  for (const [name, make] of cases) assert.deepEqual(ftHeard(make().subarray(SEC, 7 * SEC)), [], name);
});
