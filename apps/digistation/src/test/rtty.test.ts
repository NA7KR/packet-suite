/**
 * File Name rtty.test.ts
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
import { encodeBaudot, BaudotDecoder, RttyModulator, RttyDemodulator, RttyParams } from '../main/rtty';
import { RTTY_BAUDS, RTTY_SHIFTS } from '../shared/types';

const TEXT = 'CQ CQ DE NA7KR NA7KR K\nRST 599 5NN CN84 OR - TEST 73? $100 (QRP) 14.080 MHZ!\n';

/** seeded noise, so a failure can be repeated */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}
function gauss(r: () => number) { return Math.sqrt(-2 * Math.log(r() + 1e-12)) * Math.cos(2 * Math.PI * r()); }

/** Our transmitter at 12 kHz, with idle mark around it, noise and a tuning error added. */
function signal(text: string, p: RttyParams, o: { snrDb?: number; offsetHz?: number; seed?: number; lead?: number } = {}) {
  const mod = new RttyModulator({ ...p, centerHz: p.centerHz + (o.offsetHz ?? 0) }, 12000, 0.5);
  const st = { figs: false };
  const parts = [mod.wave([], 300), mod.wave([31, 31, ...encodeBaudot(text, st)]), mod.wave([], 300)];
  const len = parts.reduce((n, a) => n + a.length, 0) + (o.lead ?? 0);
  const out = new Float32Array(len);
  let k = o.lead ?? 0;
  for (const a of parts) { out.set(a, k); k += a.length; }
  if (o.snrDb !== undefined) {
    // SNR in a 3 kHz bandwidth: signal power 0.125 (sine 0.5), noise spread over 6 kHz (12 kHz sampling)
    const r = rng(o.seed ?? 1);
    const sigma = Math.sqrt((0.125 / 10 ** (o.snrDb / 10)) * 2);
    for (let i = 0; i < out.length; i++) out[i] += sigma * gauss(r);
  }
  return out;
}

function decode(audio: Float32Array, p: RttyParams, squelch = 0) {
  let text = '';
  const d = new RttyDemodulator({ ...p, squelch }, ch => { text += ch; });
  for (let i = 0; i < audio.length; i += 512) d.push(audio.subarray(i, i + 512));
  return { text, quality: d.quality };
}

const P: RttyParams = { centerHz: 2210, shift: 170, baud: 45.45 };

test('Baudot: letters, figures, shifts and unshift-on-space', () => {
  const st = { figs: false };
  const codes = encodeBaudot('A1 B', st);
  assert.deepEqual(codes, [3, 27, 23, 4, 25], 'A FIGS 1 SP B (USOS: no LTRS needed after the space)');
  const dec = new BaudotDecoder();
  assert.equal(codes.map(c => dec.decode(c)).join(''), 'A1 B');
  assert.deepEqual(encodeBaudot('1 2', { figs: false }, { usos: true }), [27, 23, 4, 27, 19]);
  assert.deepEqual(encodeBaudot('1 2', { figs: false }, { usos: false }), [27, 23, 4, 19]);
  assert.deepEqual(encodeBaudot('a\nb', { figs: false }), [3, 8, 2, 25], 'newline is CR LF');
});

test('clean signal decodes exactly at 45.45, 50, 75 and 100 baud', () => {
  for (const baud of [45.45, 50, 75, 100]) {
    const p = { ...P, baud };
    assert.equal(decode(signal(TEXT, p), p).text, TEXT, `${baud} baud`);
  }
});

test('reverse, 850 Hz shift, another audio frequency', () => {
  for (const p of [{ ...P, reverse: true }, { ...P, shift: 850, centerHz: 1700 }, { ...P, centerHz: 1000, shift: 200 }]) {
    assert.equal(decode(signal(TEXT, p), p).text, TEXT, JSON.stringify(p));
    // the wrong way round gives garbage, not the text
    assert.notEqual(decode(signal(TEXT, p), { ...p, reverse: !p.reverse }).text, TEXT);
  }
});

test('noise and mistuning: few errors at 5 dB SNR (3 kHz), and ±15 Hz off still reads', () => {
  const cer = (a: string, b: string) => { let e = Math.abs(a.length - b.length); for (let i = 0; i < Math.min(a.length, b.length); i++) if (a[i] !== b[i]) e++; return e / b.length; };
  const long = TEXT.repeat(4);
  const n5 = decode(signal(long, P, { snrDb: 5, seed: 7 }), P).text;
  assert.ok(cer(n5, long) < 0.05, `5 dB: ${(cer(n5, long) * 100).toFixed(1)} % errors`);
  for (const off of [-15, 15]) {
    const t = decode(signal(TEXT, P, { offsetHz: off, snrDb: 15, seed: 3 }), P).text;
    assert.ok(cer(t, TEXT) < 0.03, `${off} Hz off: ${t}`);
  }
});

test('squelch keeps noise off the screen but lets a signal through', () => {
  const noise = new Float32Array(12000 * 20);
  const r = rng(11);
  for (let i = 0; i < noise.length; i++) noise[i] = 0.1 * gauss(r);
  const open = decode(noise, P, 0).text.length, shut = decode(noise, P, 0.6).text.length;
  assert.ok(open > 10, `no squelch prints noise (${open})`);
  assert.ok(shut <= 2, `squelch 0.6 on 20 s of noise printed ${shut} characters`);
  assert.equal(decode(signal(TEXT, P, { snrDb: 15, seed: 5 }), P, 0.6).text, TEXT);
});

test('a start in the middle of a character, and timing drift of 1 %, still sync', () => {
  const sig = signal(TEXT + TEXT, P, { lead: 0 });
  const t = decode(sig.subarray(Math.round(12000 / 45.45 * 3.3)), P).text;   // cut 3.3 bits in
  assert.ok(t.endsWith(TEXT.slice(-30)), t);
  const fast = { ...P, baud: 45.45 * 1.01 };
  assert.equal(decode(signal(TEXT, fast), P).text, TEXT, '1 % fast');
});

test('engine: keys up, streams text then idles, echoes what went out, keys down after <RX>', async () => {
  const { RttyEngine, RTTY_DEFAULTS, expandMacro } = await import('../main/rttyengine');
  const chunks: Float32Array[] = [];
  const ptt: boolean[] = [];
  const settings = { ...RTTY_DEFAULTS, centerHz: 1500 };
  const eng = new RttyEngine({
    settings: () => settings, audioStart: () => undefined, audioStop: () => undefined,
    stream: w => { chunks.push(w); }, streamStop: () => undefined, txLevel: () => 0.4,
    ptt: async on => { ptt.push(on); }, setSideband: async () => undefined,
  });
  let echo = '';
  eng.on('sent', (t: string) => { echo += t; });
  const ended = new Promise(r => eng.once('tx-end', r));
  await eng.start();
  const msg = expandMacro('<TX>CQ DE <MYCALL> K\n<RX>', { MYCALL: 'NA7KR' });
  assert.equal(msg, '<TX>CQ DE NA7KR K\n<RX>');
  await eng.send(msg);
  await ended;
  assert.deepEqual(ptt, [true, false]);
  assert.equal(echo, 'CQ DE NA7KR K\n');
  assert.equal(eng.transmitting, false);
  // what went to the sound card decodes back to the text
  const all = new Float32Array(chunks.reduce((n, c) => n + c.length, 0));
  let k = 0; for (const c of chunks) { all.set(c, k); k += c.length; }
  let text = '';
  const d = new RttyDemodulator({ centerHz: 1500, shift: 170, baud: 45.45 }, ch => { text += ch; }, 48000);
  d.push(all);
  assert.equal(text, 'CQ DE NA7KR K\n');
  eng.stop();
});

test('decodes RTTY made by minimodem 0.24 (an independent implementation)', async () => {
  const fs = await import('node:fs');
  const path = await import('node:path');
  // made with: minimodem --tx -f minimodem-rtty-45.wav --baudot -M 2125 -S 2295 -R 12000 45.45
  const b = fs.readFileSync(path.join(__dirname, '..', '..', 'test-fixtures', 'minimodem-rtty-45.wav'));
  let p = 12, rate = 0, data = Buffer.alloc(0);
  while (p < b.length) {
    const id = b.toString('ascii', p, p + 4), sz = b.readUInt32LE(p + 4);
    if (id === 'fmt ') rate = b.readUInt32LE(p + 12);
    if (id === 'data') data = b.subarray(p + 8, p + 8 + sz);
    p += 8 + sz + (sz & 1);
  }
  const s = new Float32Array(data.length / 2);
  for (let i = 0; i < s.length; i++) s[i] = data.readInt16LE(i * 2) / 32768;
  let text = '';
  new RttyDemodulator({ centerHz: 2210, shift: 170, baud: 45.45 }, ch => { text += ch; }, rate).push(s);
  assert.equal(text, 'THE QUICK BROWN FOX JUMPS OVER THE LAZY DOG 0123456789\nCQ DE NA7KR K\n');
});

// ---------------- fldigi's speeds and shifts, a custom shift, and fldigi's transmitter

const SHORT = 'CQ DE K1ABC 599 73? $100\n';
const errRate = (got: string, want: string) => {
  const d = Array.from({ length: want.length + 1 }, (_, i) => [i]);
  for (let j = 1; j <= got.length; j++) d[0][j] = j;
  for (let i = 1; i <= want.length; i++) for (let j = 1; j <= got.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (want[i - 1] === got[j - 1] ? 0 : 1));
  return d[want.length][got.length] / want.length;
};

test('every one of fldigi\'s speeds (45 … 300 baud) with every one of its shifts (23 … 850 Hz) decodes exactly', () => {
  assert.deepEqual([...RTTY_BAUDS], [45, 45.45, 50, 56, 75, 100, 110, 150, 200, 300]);
  assert.deepEqual([...RTTY_SHIFTS], [23, 85, 160, 170, 182, 200, 240, 350, 425, 850]);
  for (const baud of RTTY_BAUDS) {
    for (const shift of RTTY_SHIFTS) {
      const p = { centerHz: 1500, shift, baud };
      assert.equal(decode(signal(SHORT, p), p).text, SHORT, `${baud} baud, ${shift} Hz`);
    }
  }
});

test('a custom shift (120 Hz, 600 Hz, 1000 Hz) decodes', () => {
  for (const shift of [120, 600, 1000]) {
    const p = { centerHz: 1600, shift, baud: 45.45 };
    assert.equal(decode(signal(TEXT, p), p).text, TEXT, `${shift} Hz`);
  }
});

test('weak signals (SNR in 3 kHz, three seeds): 45.45 and 50 baud at -6 dB, 75 and 100 baud at -3 dB, 300 baud at +6 dB', () => {
  const cases: [number, number, number, number][] = [
    // baud, shift, SNR, most errors allowed (mean)
    [45.45, 170, -6, 0.05], [45.45, 85, -6, 0.08], [45.45, 850, -6, 0.05], [50, 170, -6, 0.05],
    [75, 170, -3, 0.05], [100, 170, -3, 0.08], [100, 850, -3, 0.1], [300, 850, 6, 0.01],
  ];
  for (const [baud, shift, snrDb, most] of cases) {
    const p = { centerHz: 1500, shift, baud };
    let sum = 0;
    for (const seed of [1, 2, 3]) {
      const t = decode(signal(TEXT, p, { snrDb, seed }), p).text;
      const i = t.indexOf('CQ');
      sum += errRate((i < 0 ? t : t.slice(i)).slice(0, TEXT.length), TEXT);
    }
    assert.ok(sum / 3 <= most, `${baud} baud ${shift} Hz at ${snrDb} dB: ${((sum / 3) * 100).toFixed(1)} % errors`);
  }
});

/**
 * fldigi's RTTY transmitter as it is in its src/cw_rtty/rtty.cxx (the usual, unshaped one), written out
 * separately: at its 8 kHz, symbollen = (int)(samplerate / baud + 0.5) and stoplen = (int)(1.5 · samplerate /
 * baud + 0.5); send_char(): a start bit (0), the 5 bits from the lowest, then send_stop(); send_symbol(): mark (1)
 * on txfreq + shift / 2, space on txfreq − shift / 2; nco(): the phase moves on, then cos(phase).
 * Returns the audio and, for each sample, the phase and the step it used.
 */
function fldigiRtty(codes: number[], txfreq: number, shift: number, baud: number) {
  const samplerate = 8000, symbollen = Math.trunc(samplerate / baud + 0.5), stoplen = Math.trunc((1.5 * samplerate) / baud + 0.5);
  const TWOPI = 2 * Math.PI;
  let phaseacc = 0;
  const out: number[] = [], phase: number[] = [], step: number[] = [];
  const nco = (freq: number) => { phaseacc += (TWOPI * freq) / samplerate; if (phaseacc > TWOPI) phaseacc -= TWOPI; phase.push(phaseacc); step.push((TWOPI * freq) / samplerate); return Math.cos(phaseacc); };
  const sendSymbol = (symbol: number, len: number) => { const freq = symbol ? txfreq + shift / 2.0 : txfreq - shift / 2.0; for (let i = 0; i < len; i++) out.push(nco(freq)); };
  const sendStop = () => { const freq = txfreq + shift / 2.0; for (let i = 0; i < stoplen; i++) out.push(nco(freq)); };
  for (const c of codes) {
    sendSymbol(0, symbollen);
    for (let i = 0; i < 5; i++) sendSymbol((c >> i) & 1, symbollen);
    sendStop();
  }
  return { out: Float64Array.from(out), phase, step };
}

test('fldigi\'s transmitter (written out from rtty.cxx): ours sends the same tones and bit times, and its audio decodes at every speed', () => {
  const codes = [31, 31, ...encodeBaudot(SHORT, { figs: false })];
  // fldigi puts mark on the upper tone: that is our "reverse"
  for (const baud of [50, 100, 200]) {
    for (const shift of [85, 170, 850]) {
      const fl = fldigiRtty(codes, 1500, shift, baud);
      const ours = new RttyModulator({ centerHz: 1500, shift, baud, reverse: true }, 8000, 1).wave(codes);
      assert.equal(ours.length, fl.out.length, `${baud}/${shift} length`);
      // ours is sin(phase) before the step, fldigi's cos(phase) after it: the same phase track
      let diff = 0;
      for (let i = 0; i < ours.length; i++) diff = Math.max(diff, Math.abs(ours[i] - Math.sin(fl.phase[i] - fl.step[i])));
      assert.ok(diff < 1e-5, `${baud} baud ${shift} Hz: largest difference ${diff}`);
    }
  }
  for (const baud of RTTY_BAUDS) {
    const fl = fldigiRtty(codes, 1500, 170, baud).out;
    // to 12 kHz, with mark before and after it
    const k = 8000 / 12000, pad = 3000;
    const x = new Float32Array(Math.floor(fl.length / k) + 2 * pad);
    const markLead = new RttyModulator({ centerHz: 1500, shift: 170, baud, reverse: true }, 12000, 0.5).wave([], 250);
    x.set(markLead, pad - markLead.length);
    for (let i = 0; i < fl.length / k - 2; i++) { const t = i * k, j = Math.floor(t), a = t - j; x[pad + i] = 0.5 * (fl[j] * (1 - a) + fl[j + 1] * a); }
    assert.equal(decode(x, { centerHz: 1500, shift: 170, baud, reverse: true }).text, SHORT, `${baud} baud from fldigi`);
  }
});
