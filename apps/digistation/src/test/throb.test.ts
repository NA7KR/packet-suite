/**
 * File Name throb.test.ts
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
 * Purpose : Tests the Throb modem.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { THROB_SPEEDS, ThrobDemodulator, ThrobModulator, throbName, throbShape } from '../main/throb';
import { THROB_BW_HZ, THROB_KEYBOARD_SPEEDS } from '../shared/types';

const TEXT = 'CQ CQ DE K1ABC K1ABC PSE K\n';

/** mulberry32: noise without the tones a simple generator leaves in narrow bins */
function rng(seed: number) {
  let a = seed | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function gauss(r: () => number) { return Math.sqrt(-2 * Math.log(r() + 1e-12)) * Math.cos(2 * Math.PI * r()); }
/** Pieces of audio as one. */
function join(parts: Float32Array[]) {
  const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
  let k = 0; for (const p of parts) { out.set(p, k); k += p.length; }
  return out;
}
/** Adds noise for this signal-to-noise ratio. */
function addNoise(x: Float32Array, snrDb: number, seed = 1) {
  // SNR in 3 kHz: signal power 0.125, noise spread over 6 kHz
  const r = rng(seed), sigma = Math.sqrt((0.125 / 10 ** (snrDb / 10)) * 2);
  for (let i = 0; i < x.length; i++) x[i] += sigma * gauss(r);
  return x;
}
/** our transmitter as the engine sends it, at 12 kHz */
function signal(text: string, o: { speed?: string; centerHz?: number; lead?: number; snrDb?: number; seed?: number } = {}) {
  const m = new ThrobModulator({ speed: o.speed ?? 'THROB2', centerHz: o.centerHz ?? 1500 }, 12000, 0.5);
  const x = join([new Float32Array(o.lead ?? 3000), m.preamble(), m.text(text), m.postamble(), new Float32Array(30000)]);
  return o.snrDb === undefined ? x : addNoise(x, o.snrDb, o.seed);
}
/** Runs audio through the receiver in pieces, as the sound card gives it. */
function decode(x: Float32Array, o: { speed?: string; centerHz?: number; squelch?: number } = {}) {
  let text = '';
  const d = new ThrobDemodulator({ speed: o.speed ?? 'THROB2', centerHz: o.centerHz ?? 1500, squelch: o.squelch ?? 0 }, ch => { text += ch; });
  for (let i = 0; i < x.length; i += 1000) d.push(x.subarray(i, i + 1000));
  return { text, d };
}
/** as it prints: ThrobX, like fldigi, prints one space when the idles start after a character */
const printed = (t: string, speed: string) => (speed.startsWith('THROBX') ? t + ' ' : t);
/** copy: the share of the text's characters that came out, in order */
function copy(got: string, want: string) {
  let j = 0, hit = 0;
  for (const c of want) { const k = got.indexOf(c, j); if (k >= 0 && k - j < 4) { hit++; j = k + 1; } }
  return hit / want.length;
}

test('the screen\'s speed list and band widths match the modem', () => {
  assert.deepEqual([...THROB_KEYBOARD_SPEEDS], [...THROB_SPEEDS]);
  for (const s of THROB_SPEEDS) assert.ok(Math.abs(THROB_BW_HZ[s] - throbShape(s).bw) < 0.1, s);
  assert.equal(throbShape('THROB1').baud, 8000 / 8192);
  assert.equal(throbShape('THROB2').spacing, 8);
  assert.equal(throbShape('THROB4').spacing, 16);
  assert.equal(throbShape('THROBX1').spacing, 7.8125);
  assert.equal(throbShape('THROBX4').tones.length, 11);
  assert.equal(throbName('THROBX2'), 'ThrobX 2');
  assert.equal(throbName('THROB4'), 'Throb 4');
});

test('Throb 1, 2, 4 and ThrobX 1, 2, 4: clean signal decodes exactly', () => {
  for (const speed of THROB_SPEEDS) assert.equal(decode(signal(TEXT, { speed }), { speed }).text, printed(TEXT, speed), speed);
});

test('every character: Throb\'s capitals, figures and signs (? @ - and new line after a shift), ThrobX\'s 53', () => {
  const throb = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ 0123456789 ,.\'/)( ?@-\n';
  assert.equal(decode(signal(throb, { speed: 'THROB4' }), { speed: 'THROB4' }).text, throb);
  // lower case goes as capitals; what Throb cannot send goes as a space, as fldigi does
  assert.equal(decode(signal('k1abc #73\n', { speed: 'THROB4' }), { speed: 'THROB4' }).text, 'K1ABC  73\n');
  const x = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ 0123456789 ,.\'/)(#"+-;:?!@=\n';
  assert.equal(decode(signal(x, { speed: 'THROBX4' }), { speed: 'THROBX4' }).text, x + ' ');
  // ThrobX: two spaces in a row print as one (the idle and the space swap, fldigi prints one space)
  assert.equal(decode(signal('CQ  DE K1ABC\n', { speed: 'THROBX2' }), { speed: 'THROBX2' }).text, 'CQ DE K1ABC\n ');
});

test('any timing, and tuned off: Throb 1, 4, ThrobX 1, 4 to 5 Hz; Throb 2 and ThrobX 2 to 2 Hz', () => {
  for (const lead of [0, 1234, 4100, 7777]) {
    assert.equal(decode(signal(TEXT, { lead })).text, TEXT, `lead ${lead}`);
    assert.equal(decode(signal(TEXT, { speed: 'THROBX1', lead }), { speed: 'THROBX1' }).text, TEXT + ' ', `X1 lead ${lead}`);
  }
  for (const speed of THROB_SPEEDS) {
    const offs = speed === 'THROB2' || speed === 'THROBX2' ? [-2, 2] : [-5, -3, 2, 4, 5];
    for (const off of offs) for (const lead of [777, 5555]) {
      const got = decode(signal(TEXT, { speed, lead, centerHz: 1500 + off }), { speed }).text;
      // the AFC pulls in during the preamble: at most a stray character before the text
      assert.ok(copy(got, TEXT) === 1 && got.length <= printed(TEXT, speed).length + 1, `${speed} ${off} Hz off, lead ${lead}: ${JSON.stringify(got)}`);
    }
  }
  assert.equal(decode(signal(TEXT, { speed: 'THROB4', centerHz: 900 }), { speed: 'THROB4', centerHz: 900 }).text, TEXT, 'THROB4 at 900 Hz');
});

// no FEC: copy falls off quickly past these
test('weak signals: Throb 1 and ThrobX 1 copy at -15 dB SNR (3 kHz), Throb 2 and ThrobX 2 at -12, Throb 4 at -6, ThrobX 4 at -5', () => {
  for (const [speed, snr] of [['THROB1', -15], ['THROB2', -12], ['THROBX1', -15], ['THROBX2', -12], ['THROB4', -6], ['THROBX4', -5]] as const) {
    for (const seed of [1, 2, 3]) {
      const got = decode(signal(TEXT, { speed, snrDb: snr, seed }), { speed }).text;
      assert.ok(copy(got, TEXT) > 0.95, `${speed} ${snr} dB seed ${seed}: ${copy(got, TEXT).toFixed(2)} ${JSON.stringify(got)}`);
    }
  }
});

test('noise alone: next to nothing prints even with the squelch open, nothing with it at 0.5, and the meter stays low', () => {
  for (const speed of THROB_SPEEDS) {
    const x = addNoise(new Float32Array(12000 * 60), -100, 9);
    assert.ok(decode(x, { speed }).text.length <= 2, `${speed} squelch open: ${JSON.stringify(decode(x, { speed }).text)}`);
    const { text, d } = decode(x, { speed, squelch: 0.5 });
    assert.equal(text, '', speed);
    assert.ok(d.quality < 0.5 && d.snrDb < 3, `${speed} quality ${d.quality} s/n ${d.snrDb}`);
  }
});

/**
 * fldigi's Throb transmitter, written out separately from throb.cxx: its own copy of the tone-pair tables and
 * character sets (as the C arrays); mk_semi_pulse / mk_full_pulse with C's integer len/5 and len*4/5; send():
 * txpulse[i] · (sin(w1·i) + sin(w2·i)) / 2 at 8000 Hz, the tones afresh each symbol; tx_process(): 4 idles
 * (flipping, in ThrobX), each character (Throb: ? @ - and new line after the shift symbol 5; spaces flip
 * ThrobX's idle and space), one idle at the end.
 */
const F_PAIRS = [[5, 5], [4, 5], [1, 2], [1, 3], [1, 4], [4, 6], [1, 5], [1, 6], [1, 7], [3, 7], [1, 8], [2, 3], [2, 4], [2, 8], [2, 5], [5, 6], [2, 6], [2, 9], [3, 4], [3, 5], [1, 9], [3, 6], [8, 9], [3, 8], [3, 3], [2, 2], [1, 1], [3, 9], [4, 7], [4, 8], [4, 9], [5, 7], [5, 8], [5, 9], [6, 7], [6, 8], [6, 9], [7, 8], [7, 9], [8, 8], [7, 7], [6, 6], [4, 4], [9, 9], [2, 7]];
const F_CHARS = ['\0', 'A', 'B', 'C', 'D', '\0', 'F', 'G', 'H', 'I', 'J', 'K', 'L', 'M', 'N', 'O', 'P', 'Q', 'R', 'S', 'T', 'U', 'V', 'W', 'X', 'Y', 'Z', '1', '2', '3', '4', '5', '6', '7', '8', '9', '0', ',', '.', '\'', '/', ')', '(', 'E', ' '];
const F_XPAIRS = [[6, 11], [1, 6], [2, 6], [2, 5], [2, 7], [2, 8], [5, 6], [2, 9], [2, 10], [4, 8], [4, 6], [2, 11], [3, 4], [3, 5], [3, 6], [6, 9], [6, 10], [3, 7], [3, 8], [3, 9], [6, 8], [6, 7], [3, 10], [3, 11], [4, 5], [4, 7], [4, 9], [4, 10], [1, 2], [1, 3], [1, 4], [1, 5], [1, 7], [1, 8], [1, 9], [1, 10], [2, 3], [2, 4], [4, 11], [5, 7], [5, 8], [5, 9], [5, 10], [5, 11], [7, 8], [7, 9], [7, 10], [7, 11], [8, 9], [8, 10], [8, 11], [9, 10], [9, 11], [10, 11], [1, 11]];
const F_XCHARS = ['\0', ' ', 'A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K', 'L', 'M', 'N', 'O', 'P', 'Q', 'R', 'S', 'T', 'U', 'V', 'W', 'X', 'Y', 'Z', '1', '2', '3', '4', '5', '6', '7', '8', '9', '0', ',', '.', '\'', '/', ')', '(', '#', '"', '+', '-', ';', ':', '?', '!', '@', '=', '\n'];
const F_NAR = [-32, -24, -16, -8, 0, 8, 16, 24, 32], F_WID = [-64, -48, -32, -16, 0, 16, 32, 48, 64];
const F_XNAR = [-39.0625, -31.25, -23.4375, -15.625, -7.8125, 0, 7.8125, 15.625, 23.4375, 31.25, 39.0625];
const F_XWID = [-78.125, -62.5, -46.875, -31.25, -15.625, 0, 15.625, 31.25, 46.875, 62.5, 78.125];

/** fldigi's Throb transmitter, written again from its source to check ours against. */
function fldigiThrob(mode: string, txfreq: number, text: string) {
  const x = mode.startsWith('THROBX'), n = Number(mode.slice(x ? 6 : 5));
  const symlen = n === 1 ? 8192 : n === 2 ? 4096 : 2048;
  const freqs = x ? (n === 4 ? F_XWID : F_XNAR) : (n === 4 ? F_WID : F_NAR);
  const pairs = x ? F_XPAIRS : F_PAIRS, chars = x ? F_XCHARS : F_CHARS, numChars = x ? 55 : 45;
  const txpulse = new Float64Array(symlen);
  for (let i = 0; i < symlen; i++) {
    if (n === 4) { txpulse[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / symlen)); continue; }
    const fifth = Math.floor(symlen / 5), four = Math.floor((symlen * 4) / 5);
    if (i < fifth) txpulse[i] = 0.5 * (1 - Math.cos((Math.PI * i) / (symlen / 5.0)));
    if (i >= fifth && i < four) txpulse[i] = 1.0;
    if (i >= four) txpulse[i] = 0.5 * (1 + Math.cos((Math.PI * (i - four)) / (symlen / 5.0)));
  }
  let idlesym = 0, spacesym = x ? 1 : 44;
  const flip = () => { if (x) { const t = idlesym; idlesym = spacesym; spacesym = t; } };
  const out: number[] = [];
  /** One symbol. */
  const send = (sym: number) => {
    if (sym < 0 || sym >= numChars) return;
    const w1 = (2 * Math.PI * (txfreq + freqs[pairs[sym][0] - 1])) / 8000, w2 = (2 * Math.PI * (txfreq + freqs[pairs[sym][1] - 1])) / 8000;
    for (let i = 0; i < symlen; i++) out.push((txpulse[i] * (Math.sin(w1 * i) + Math.sin(w2 * i))) / 2);
  };
  for (let p = 4; p > 0; p--) { send(idlesym); flip(); }
  for (let c of text) {
    if (!x) {
      if (c === '?') { send(5); send(20); continue; }
      if (c === '@') { send(5); send(13); continue; }
      if (c === '-') { send(5); send(9); continue; }
      if (c === '\r') continue;
      if (c === '\n') { send(5); send(0); continue; }
    }
    c = c.toUpperCase();
    let sym = -1;
    for (let i = 0; i < numChars; i++) if (c === chars[i]) sym = i;
    if (sym === -1) c = ' ';
    if (c === ' ') { sym = spacesym; flip(); }
    send(sym);
  }
  send(idlesym);   // GET_TX_CHAR_ETX
  return Float32Array.from(out);
}
/** The audio at another sample rate. */
function resample(x: Float32Array, from: number, to: number, tail: number) {
  const k = from / to, y = new Float32Array(Math.floor(x.length / k) + tail);
  for (let i = 0; i < x.length / k - 2; i++) { const t = i * k, j = Math.floor(t), a = t - j; y[i] = x[j] * (1 - a) + x[j + 1] * a; }
  return y;
}

test('reads fldigi\'s Throb transmitter (written out from throb.cxx at its own 8 kHz), and ours sends the same', () => {
  for (const [speed, f0, msg] of [['THROB1', 1500, 'CQ DE K1ABC?\n'], ['THROB2', 1200, 'FLDIGI THROB 73 @ K1ABC-1\n'], ['THROB4', 1800, 'CQ CQ DE K1ABC\n'],
    ['THROBX1', 1500, 'CQ DE K1ABC!\n'], ['THROBX2', 1000, 'k1abc: 599 #1 +73;\n'], ['THROBX4', 1600, 'CQ  CQ DE K1ABC = "OK"\n']] as const) {
    const fl = fldigiThrob(speed, f0, msg);
    const x = resample(join([new Float32Array(1000), fl]), 8000, 12000, 40000);
    // what fldigi's receiver would show: capitals; Throb shows its "-" as "-"; ThrobX one space for two, and one after the end
    let want = msg.toUpperCase();
    if (speed.startsWith('THROBX')) want = want.replace(/ {2}/g, ' ') + ' ';
    assert.equal(decode(x, { speed, centerHz: f0 }).text, want, `${speed} from fldigi`);
    // ours at fldigi's rate and level 1: the same audio, ours with one more idle at the end
    const ours = new ThrobModulator({ speed, centerHz: f0 }, 8000, 1);
    const w = join([ours.preamble(), ours.text(msg), ours.postamble()]);
    const symlen = throbShape(speed).symlen;
    assert.equal(w.length, fl.length + symlen, `${speed} length`);
    let diff = 0;
    for (let i = 0; i < fl.length; i++) diff = Math.max(diff, Math.abs(w[i] - fl[i]));
    assert.ok(diff < 1e-5, `${speed}: largest difference ${diff}`);
  }
});

test('engine: Throb 4 keys up, sends, echoes, keys down after <RX>, and decodes', async () => {
  const { RttyEngine, RTTY_DEFAULTS } = await import('../main/rttyengine');
  const chunks: Float32Array[] = [];
  const ptt: boolean[] = [];
  const settings = { ...RTTY_DEFAULTS, mode: 'THROB' as const, throbSpeed: 'THROB4', throbHz: 1300 };
  const eng = new RttyEngine({
    settings: () => settings, audioStart: () => undefined, audioStop: () => undefined,
    stream: w => { chunks.push(w); }, streamStop: () => undefined, txLevel: () => 0.4,
    ptt: async on => { ptt.push(on); }, setSideband: async () => undefined,
  });
  let echo = '';
  eng.on('sent', (t: string) => { echo += t; });
  const ended = new Promise(r => eng.once('tx-end', r));
  await eng.start();
  await eng.send('<TX>CQ DE N0CALL\n<RX>');
  await ended;
  assert.deepEqual(ptt, [true, false]);
  assert.equal(echo, 'CQ DE N0CALL\n');
  const all = join(chunks);
  const x = new Float32Array(Math.floor(all.length / 4) + 30000);
  for (let i = 0; i < all.length / 4 - 1; i++) x[i] = (all[4 * i] + all[4 * i + 1] + all[4 * i + 2] + all[4 * i + 3]) / 4;
  assert.equal(decode(x, { speed: 'THROB4', centerHz: 1300 }).text, 'CQ DE N0CALL\n');
  eng.stop();
});
