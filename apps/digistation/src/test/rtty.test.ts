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
/*
 * Part of : Tests – npm test
 * Purpose : Tests the RTTY modem.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { encodeBaudot, encodeRtty, framing, rttyIdle, rttyParity, BaudotDecoder, RttyModulator, RttyDemodulator, RttyParams, RTTY_PARITIES, RTTY_STOPS, type RttyParity } from '../main/rtty';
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
  const idle = rttyIdle(p.bits);
  const parts = [mod.wave([], 300), mod.wave([idle, idle, ...encodeRtty(text, st, { bits: p.bits })]), mod.wave([], 300)];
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

/** Runs audio through the receiver in pieces, as the sound card gives it. */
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

test('engine: a stop while the radio is still being keyed counts', async () => {
  const { RttyEngine, RTTY_DEFAULTS } = await import('../main/rttyengine');
  for (const what of ['text', 'picture'] as const) {
    const settings = { ...RTTY_DEFAULTS, ...(what === 'picture' ? { mode: 'SSTV' as const } : {}) }, ptt: boolean[] = [];
    let chunks = 0, keyed = () => {};
    const eng = new RttyEngine({
      settings: () => settings, audioStart: () => undefined, audioStop: () => undefined, stream: () => { chunks++; }, streamStop: () => undefined, txLevel: () => 0.4,
      ptt: on => { ptt.push(on); return on ? new Promise<void>(r => { keyed = r; }) : Promise.resolve(); }, setSideband: async () => undefined,
    });
    await eng.start();
    const sent = what === 'text' ? eng.send('CQ') : eng.sendPicture(new Uint8Array(320 * 256 * 3), 'M1');
    eng.abort(); keyed(); await sent;
    await new Promise(r => setTimeout(r, 250));
    assert.equal(chunks, 0, `${what}: nothing is sent after the stop`);
    assert.equal(ptt.at(-1), false, 'and the radio is left receiving'); assert.equal(eng.transmitting, false);
    eng.stop();
  }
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
/** The share of characters that are wrong (edit distance). */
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
 * baud + 0.5), with 1, 1.5 or 2 bits for stoplen; send_char(): a start bit (0), the nbits data bits from the lowest,
 * the parity bit from rttyparity() if there is one, then send_stop(); send_symbol(): mark (1)
 * on txfreq + shift / 2, space on txfreq − shift / 2; nco(): the phase moves on, then cos(phase).
 * Returns the audio and, for each sample, the phase and the step it used.
 */
/** fldigi's rttyparity(): rparity() is 1 when the data has an odd number of ones */
function fldigiParity(c: number, nbits: number, parity: RttyParity) {
  c &= (1 << nbits) - 1;
  let w = c, p = 0;
  while (w) { p += w & 1; w >>= 1; }
  const rparity = p & 1;
  return parity === 'odd' ? rparity : parity === 'even' ? (rparity ? 0 : 1) : parity === 'one' ? 1 : 0;
}
/** fldigi's RTTY transmitter, written again from its source to check ours against. */
function fldigiRtty(codes: number[], txfreq: number, shift: number, baud: number, nbits = 5, parity: RttyParity = 'none', stl = 1.5) {
  const samplerate = 8000, symbollen = Math.trunc(samplerate / baud + 0.5), stoplen = Math.trunc((stl * samplerate) / baud + 0.5);
  const TWOPI = 2 * Math.PI;
  let phaseacc = 0;
  const out: number[] = [], phase: number[] = [], step: number[] = [];
  const nco = (freq: number) => { phaseacc += (TWOPI * freq) / samplerate; if (phaseacc > TWOPI) phaseacc -= TWOPI; phase.push(phaseacc); step.push((TWOPI * freq) / samplerate); return Math.cos(phaseacc); };
  const sendSymbol = (symbol: number, len: number) => { const freq = symbol ? txfreq + shift / 2.0 : txfreq - shift / 2.0; for (let i = 0; i < len; i++) out.push(nco(freq)); };
  const sendStop = () => { const freq = txfreq + shift / 2.0; for (let i = 0; i < stoplen; i++) out.push(nco(freq)); };
  for (const c of codes) {
    sendSymbol(0, symbollen);
    for (let i = 0; i < nbits; i++) sendSymbol((c >> i) & 1, symbollen);
    if (parity !== 'none') sendSymbol(fldigiParity(c, nbits, parity), symbollen);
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

const ASCII = 'cq cq de K1ABC K1ABC k\nUR rst 599 - Name Bob, QTH {Salem} OR 73! [test] 100% ~_|@\n';

test('7 and 8 bits (fldigi\'s ASCII RTTY), with every parity and stop length: clean signal decodes exactly, lower case and all', () => {
  for (const bits of [7, 8]) for (const parity of RTTY_PARITIES) for (const stop of RTTY_STOPS) {
    const p: RttyParams = { ...P, baud: 50, bits, parity, stop };
    assert.equal(decode(signal(ASCII, p), p).text, ASCII, `${bits} bits, ${parity} parity, ${stop} stop`);
  }
  // 5 bits has no parity bit, whatever is asked (as fldigi), and 1 or 2 stop bits work too
  for (const stop of RTTY_STOPS) {
    const p: RttyParams = { ...P, bits: 5, parity: 'even', stop };
    assert.equal(decode(signal(TEXT, p), p).text, TEXT, `5 bits, ${stop} stop`);
  }
  assert.deepEqual(framing({ bits: 5, parity: 'even', stop: 2 }), { bits: 5, parity: 'none', stop: 2, length: 8 });
  assert.deepEqual(framing({ bits: 6, parity: 'mark' as RttyParity, stop: 3 }), { bits: 5, parity: 'none', stop: 1.5, length: 7.5 });
  assert.deepEqual(framing({ bits: 8, parity: 'odd', stop: 1 }), { bits: 8, parity: 'odd', stop: 1, length: 11 });
  // 8 bits carries Latin-1, 7 bits sends what does not fit as ?
  const p8: RttyParams = { ...P, bits: 8 };
  assert.equal(decode(signal('café 25°\n', p8), p8).text, 'café 25°\n');
  assert.deepEqual(encodeRtty('é\n', { figs: false }, { bits: 7 }), [63, 13, 10]);
  assert.deepEqual([rttyIdle(5), rttyIdle(7), rttyIdle(8)], [31, 0, 0]);
});

test('parity as fldigi works it out; a wrong parity bit drops the character, and parity keeps some noise off the screen', () => {
  for (const nbits of [7, 8]) for (const parity of RTTY_PARITIES) for (let c = 0; c < 1 << nbits; c++)
    assert.equal(rttyParity(c, nbits, parity), fldigiParity(c, nbits, parity), `${c} ${nbits} ${parity}`);
  // sent with even parity, read as odd: every parity bit is wrong, nothing prints
  const even: RttyParams = { ...P, bits: 7, parity: 'even' };
  assert.equal(decode(signal(ASCII, even), { ...even, parity: 'odd' }).text, '');
  // with parity, noise prints fewer wrong characters than without: about half of them are caught
  const junk = (parity: RttyParity) => {
    const p: RttyParams = { ...P, bits: 7, parity };
    let n = 0;
    for (const seed of [1, 2, 3]) {
      const x = new Float32Array(12000 * 20);
      const r = rng(seed);
      for (let i = 0; i < x.length; i++) x[i] = 0.3 * gauss(r);
      n += decode(x, p).text.length;
    }
    return n;
  };
  const none = junk('none'), odd = junk('odd');
  assert.ok(odd < none * 0.7, `noise: ${none} characters without parity, ${odd} with`);
});

test('fldigi\'s 7- and 8-bit transmitter with parity and 1 or 2 stop bits (written out from rtty.cxx): ours sends the same, and its audio decodes', () => {
  for (const [nbits, parity, stl] of [[7, 'none', 1], [7, 'even', 1.5], [8, 'odd', 2], [8, 'zero', 1], [7, 'one', 2], [5, 'none', 1], [5, 'none', 2]] as const) {
    const codes = [0, 0, ...encodeRtty(nbits === 5 ? SHORT : ASCII, { figs: false }, { bits: nbits })];
    const fl = fldigiRtty(codes, 1500, 170, 50, nbits, parity, stl);
    const p: RttyParams = { centerHz: 1500, shift: 170, baud: 50, reverse: true, bits: nbits, parity, stop: stl };
    const ours = new RttyModulator(p, 8000, 1).wave(codes);
    const what = `${nbits} bits ${parity} ${stl} stop`;
    assert.equal(ours.length, fl.out.length, `${what}: length`);
    let diff = 0;
    for (let i = 0; i < ours.length; i++) diff = Math.max(diff, Math.abs(ours[i] - Math.sin(fl.phase[i] - fl.step[i])));
    assert.ok(diff < 1e-5, `${what}: largest difference ${diff}`);
    // fldigi's audio, to 12 kHz with mark before and after it, reads back
    const k = 8000 / 12000, pad = 3000;
    const x = new Float32Array(Math.floor(fl.out.length / k) + 2 * pad);
    const markLead = new RttyModulator(p, 12000, 0.5).wave([], 250);
    x.set(markLead, pad - markLead.length);
    for (let i = 0; i < fl.out.length / k - 2; i++) { const t = i * k, j = Math.floor(t), a = t - j; x[pad + i] = 0.5 * (fl.out[j] * (1 - a) + fl.out[j + 1] * a); }
    assert.equal(decode(x, p).text, nbits === 5 ? SHORT : ASCII, `${what} from fldigi`);
  }
});

test('engine: 8 bits, even parity, 2 stop bits — sends ASCII with NUL idles, and its audio decodes', async () => {
  const { RttyEngine, RTTY_DEFAULTS } = await import('../main/rttyengine');
  const chunks: Float32Array[] = [];
  const settings = { ...RTTY_DEFAULTS, centerHz: 1500, rttyBits: 8 as const, rttyParity: 'even' as const, rttyStop: 2 as const };
  const eng = new RttyEngine({
    settings: () => settings, audioStart: () => undefined, audioStop: () => undefined,
    stream: w => { chunks.push(w); }, streamStop: () => undefined, txLevel: () => 0.4,
    ptt: async () => undefined, setSideband: async () => undefined,
  });
  let echo = '';
  eng.on('sent', (t: string) => { echo += t; });
  const ended = new Promise(r => eng.once('tx-end', r));
  await eng.start();
  await eng.send('<TX>cq de K1ABC {k}\n<RX>');
  await ended;
  assert.equal(echo, 'cq de K1ABC {k}\n');
  const all = new Float32Array(chunks.reduce((n, c) => n + c.length, 0));
  let k = 0; for (const c of chunks) { all.set(c, k); k += c.length; }
  let text = '';
  new RttyDemodulator({ centerHz: 1500, shift: 170, baud: 45.45, bits: 8, parity: 'even', stop: 2 }, ch => { text += ch; }, 48000).push(all);
  assert.equal(text, 'cq de K1ABC {k}\n');
  // read as 5-bit Baudot it is not the text
  let baudot = '';
  new RttyDemodulator({ centerHz: 1500, shift: 170, baud: 45.45 }, ch => { baudot += ch; }, 48000).push(all);
  assert.notEqual(baudot, text);
  eng.stop();
});
