/**
 * File Name ifkp.test.ts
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
 * Purpose : Tests the IFKP modem.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { IFKP_BW, IFKP_SPEEDS, IfkpDemodulator, IfkpModulator, ifkpBaud, ifkpSymbols, ifkpSymlen } from '../main/ifkp';
import { IFKP_KEYBOARD_SPEEDS } from '../shared/types';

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
/** Pieces of audio as one. */
function join(parts: Float32Array[]) {
  const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
  let k = 0; for (const p of parts) { out.set(p, k); k += p.length; }
  return out;
}
const TEXT = 'cq cq de k1abc k1abc, 599 in Boston? The Quick Brown Fox 0123456789';

/** A transmission of this text, with noise and off tune if asked. */
function signal(speed: string, text: string, o: { off?: number; snrDb?: number; seed?: number } = {}) {
  const m = new IfkpModulator({ speed, centerHz: 1500 + (o.off ?? 0) }, 12000, 0.5);
  const x = join([new Float32Array(12000), m.preamble(), m.text(text), m.postamble(), new Float32Array(24000)]);
  if (o.snrDb !== undefined) {
    const r = mulberry(o.seed ?? 1), sg = Math.sqrt((0.125 / 10 ** (o.snrDb / 10)) * 2);
    for (let i = 0; i < x.length; i++) x[i] += sg * gauss(r);
  }
  return x;
}
/** Runs audio through the receiver in pieces, as the sound card gives it. */
function receive(speed: string, x: Float32Array, squelch = 0) {
  let text = '';
  const d = new IfkpDemodulator({ speed, centerHz: 1500, squelch }, c => { text += c; });
  for (let i = 0; i < x.length; i += 500) d.push(x.subarray(i, i + 500));
  return { text, d };
}

test('IFKP speeds, symbol lengths (fldigi\'s, at 16 kHz), bandwidth and the screen\'s list', () => {
  assert.deepEqual([...IFKP_KEYBOARD_SPEEDS], [...IFKP_SPEEDS]);
  assert.deepEqual(IFKP_SPEEDS.map(ifkpSymlen), [8192, 4096, 2048]);
  assert.deepEqual(IFKP_SPEEDS.map(s => Math.round(ifkpBaud(s) * 100) / 100), [1.95, 3.91, 7.81]);
  assert.equal(Math.round(IFKP_BW), 387);
  // lower case and space take one symbol, capitals and figures two
  assert.equal(ifkpSymbols('e'.charCodeAt(0)).length, 1);
  assert.equal(ifkpSymbols(' '.charCodeAt(0)).length, 1);
  assert.equal(ifkpSymbols('E'.charCodeAt(0)).length, 2);
  assert.equal(ifkpSymbols('\n'.charCodeAt(0)).length, 2);
});

test('every character IFKP has comes back, at every speed, with no junk at the start; "de k1abc" is heard; 3 Hz off still reads', () => {
  let all = '';
  for (let c = 32; c < 127; c++) all += String.fromCharCode(c);
  all += '\nnew line';
  assert.equal(receive('IFKP-2.0', signal('IFKP-2.0', all)).text, all);
  for (const sp of IFKP_SPEEDS) {
    const { text, d } = receive(sp, signal(sp, TEXT));
    assert.equal(text, TEXT, sp);
    assert.equal(d.heard, 'K1ABC', sp);
    for (const off of [3, -4]) assert.equal(receive(sp, signal(sp, TEXT, { off })).text, TEXT, `${sp} ${off} Hz off`);
  }
});

test('weak signals (SNR in 3 kHz) with the squelch at 0.5: IFKP 0.5 and 1.0 at -10 dB, IFKP 2.0 at -8 dB; IFKP 1.0 with the squelch off at -13 dB', () => {
  for (const [sp, snrDb] of [['IFKP-0.5', -10], ['IFKP-1.0', -10], ['IFKP-2.0', -8]] as const) {
    for (const seed of [1, 2]) {
      const { text } = receive(sp, signal(sp, TEXT, { snrDb, seed }), 0.5);
      assert.ok(text.includes('The Quick Brown Fox 0123456789'), `${sp} seed ${seed}: ${JSON.stringify(text)}`);
    }
  }
  for (const seed of [1, 2]) {
    const { text } = receive('IFKP-1.0', signal('IFKP-1.0', TEXT, { snrDb: -13, seed }));
    assert.ok(text.includes('The Quick Brown Fox 0123456789'), `-13 dB seed ${seed}: ${JSON.stringify(text)}`);
  }
});

test('noise alone: a minute of it prints nothing with the squelch at 0.5, and the meter stays under 0.4', () => {
  for (const [sp, seed] of [['IFKP-1.0', 1], ['IFKP-1.0', 2], ['IFKP-2.0', 3]] as const) {
    const r = mulberry(seed), x = new Float32Array(12000 * 60);
    for (let i = 0; i < x.length; i++) x[i] = 0.1 * gauss(r);
    let text = '', qmax = 0;
    const d = new IfkpDemodulator({ speed: sp, centerHz: 1500, squelch: 0.5 }, c => { text += c; });
    for (let i = 0; i < x.length; i += 500) { d.push(x.subarray(i, i + 500)); if (i > 12000 * 5) qmax = Math.max(qmax, d.quality); }
    assert.equal(text, '', `${sp} seed ${seed}`);
    assert.ok(qmax < 0.4, `${sp} seed ${seed}: quality ${qmax}`);
  }
});

/**
 * fldigi's IFKP transmitter, written out separately from ifkp.cxx at its 16 kHz: tx_process() sends send_char(0)
 * twice (send_bot), the text with send_char() (ifkp_varicode: the second symbol only when > 28), then send_char(0)
 * at the end; send_char(0) is send_idle(), send_symbol(0); send_symbol(): tone = (prevtone + sym + 1) % 33;
 * send_tone(): frequency = (basetone + tone · 3) · 16000 / 4096, cos(txphase), then txphase -= its step, for
 * symlen · (2 at IFKP 0.5, 0.5 at IFKP 2.0) samples; set_freq(): basetone = ceil((f - bandwidth / 2) · 4096 /
 * 16000), bandwidth = 33 · 3 · 16000 / 4096.
 */
function fldigiIfkp(speed: string, frequency: number, text: string) {
  const samplerate = 16000, symlen = 4096, IFKP_SPACING = 3;
  const bandwidth = (33 * IFKP_SPACING * samplerate) / symlen;
  const basetone = Math.ceil(((frequency - bandwidth / 2) * symlen) / samplerate);
  const sendSymlen = symlen * (speed === 'IFKP-2.0' ? 0.5 : speed === 'IFKP-0.5' ? 2.0 : 1.0);
  let txphase = 0, prevtone = 0;
  const out: number[] = [];
  /** One tone. */
  const sendTone = (tone: number) => {
    const f = ((basetone + tone * IFKP_SPACING) * samplerate) / symlen;
    const phaseincr = (2.0 * Math.PI * f) / samplerate;
    prevtone = tone;
    for (let i = 0; i < sendSymlen; i++) { out.push(Math.cos(txphase)); txphase -= phaseincr; if (txphase < 0) txphase += 2 * Math.PI; }
  };
  const sendSymbol = (sym: number) => sendTone((prevtone + sym + 1) % 33);
  /** A character's symbols. */
  const sendChar = (ch: number) => {
    if (ch <= 0) { sendSymbol(0); return; }
    const s = ifkpSymbols(ch), sym1 = s[0], sym2 = s[1] ?? 0;
    sendSymbol(sym1);
    if (sym2 > 28) sendSymbol(sym2);
  };
  sendChar(0); sendChar(0);
  for (const c of text) sendChar(c.charCodeAt(0));
  sendChar(0);
  return Float32Array.from(out);
}

/** 16 kHz to 12 kHz (windowed sinc) */
function to12k(x: Float32Array) {
  const y = new Float32Array(Math.floor((x.length * 3) / 4));
  for (let n = 0; n < y.length; n++) {
    const t = (n * 4) / 3, c = Math.floor(t);
    let s = 0;
    for (let k = c - 24; k <= c + 24; k++) {
      if (k < 0 || k >= x.length) continue;
      const d = (t - k) * 0.75, w = 0.5 + 0.5 * Math.cos((Math.PI * (t - k)) / 25);
      s += x[k] * (d === 0 ? 1 : Math.sin(Math.PI * d) / (Math.PI * d)) * w * 0.75;
    }
    y[n] = s;
  }
  return y;
}

test('each speed sends what fldigi\'s transmitter (written out from ifkp.cxx) sends at its 16 kHz, and it decodes', () => {
  const text = 'cq cq de K1ABC? 73';
  for (const sp of IFKP_SPEEDS) {
    const fl = fldigiIfkp(sp, 1500, text);
    const m = new IfkpModulator({ speed: sp, centerHz: 1500 }, 16000, 1);
    const ours = join([m.preamble(), m.text(text), m.postamble()]);
    assert.equal(ours.length, fl.length, `${sp} length`);
    let diff = 0;
    for (let i = 0; i < fl.length; i++) diff = Math.max(diff, Math.abs(ours[i] - fl[i]));
    assert.ok(diff < 1e-5, `${sp}: largest difference ${diff}`);
    const x = join([new Float32Array(12000), to12k(fl.map(v => v * 0.5)), new Float32Array(12000)]);
    const { text: t, d } = receive(sp, x, 0.5);
    assert.equal(t, text, `${sp} from fldigi`);
    assert.equal(d.heard, 'K1ABC');
  }
});

test('engine: IFKP keys up, echoes the text, keys down after <RX>, and it decodes', async () => {
  const { RttyEngine, RTTY_DEFAULTS } = await import('../main/rttyengine');
  const chunks: Float32Array[] = [];
  const ptt: boolean[] = [];
  const settings = { ...RTTY_DEFAULTS, mode: 'IFKP' as const, ifkpSpeed: 'IFKP-2.0', ifkpHz: 1500 };
  const eng = new RttyEngine({
    settings: () => settings, audioStart: () => undefined, audioStop: () => undefined,
    stream: w => { chunks.push(w); }, streamStop: () => undefined, txLevel: () => 0.4,
    ptt: async on => { ptt.push(on); }, setSideband: async () => undefined,
  });
  let echo = '';
  eng.on('sent', (t: string) => { echo += t; });
  const ended = new Promise(r => eng.once('tx-end', r));
  await eng.start();
  await eng.send('<TX>cq cq de n0call pse k<RX>');
  await ended;
  assert.deepEqual(ptt, [true, false]);
  assert.equal(echo, 'cq cq de n0call pse k');
  const all = join(chunks);
  const x = new Float32Array(Math.floor(all.length / 4) + 12000);
  for (let i = 0; i < all.length / 4 - 1; i++) x[i] = (all[4 * i] + all[4 * i + 1] + all[4 * i + 2] + all[4 * i + 3]) / 4;
  const { text, d } = receive('IFKP-2.0', x, 0.5);
  assert.ok(text.includes('cq cq de n0call pse k'), JSON.stringify(text));
  assert.equal(d.heard, 'N0CALL');
  eng.stop();
});
