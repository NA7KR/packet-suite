/**
 * File Name fsq.test.ts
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
 * Purpose : Tests the FSQ modem.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FSQ_SPEEDS, FsqDemodulator, FsqModulator, fsqBaud, fsqCrc, fsqSymbols, fsqSymlen, fsqValidCall } from '../main/fsq';
import { FSQ_KEYBOARD_SPEEDS } from '../shared/types';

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
const TEXT = 'allcall hello from k1abc, 599 in Boston? The Quick Brown Fox 0123456789';

/** A transmission of this text, with noise and off tune if asked. */
function signal(speed: string, text: string, o: { off?: number; snrDb?: number; seed?: number; call?: string } = {}) {
  const m = new FsqModulator({ speed, centerHz: 1500 + (o.off ?? 0), mycall: o.call ?? 'K1ABC' }, 12000, 0.5);
  const x = join([new Float32Array(12000), m.preamble(), m.text(text), m.postamble(), new Float32Array(24000)]);
  if (o.snrDb !== undefined) {
    const r = mulberry(o.seed ?? 1), sg = Math.sqrt((0.125 / 10 ** (o.snrDb / 10)) * 2);
    for (let i = 0; i < x.length; i++) x[i] += sg * gauss(r);
  }
  return x;
}
/** Runs audio through the receiver in pieces, as the sound card gives it. */
function receive(speed: string, x: Float32Array, squelch = 0, mycall = '') {
  let text = '';
  const d = new FsqDemodulator({ speed, centerHz: 1500, squelch, mycall }, c => { text += c; });
  for (let i = 0; i < x.length; i += 500) d.push(x.subarray(i, i + 500));
  return { text, d };
}

test('FSQ speeds, symbol lengths (fldigi\'s, at 12 kHz), the screen\'s list, and fldigi\'s CRC-8', () => {
  assert.deepEqual([...FSQ_KEYBOARD_SPEEDS], [...FSQ_SPEEDS]);
  assert.deepEqual(FSQ_SPEEDS.map(fsqSymlen), [8192, 6144, 4096, 3072, 2048]);
  assert.deepEqual(FSQ_SPEEDS.map(s => Math.round(fsqBaud(s) * 100) / 100), [1.46, 1.95, 2.93, 3.91, 5.86]);
  // fldigi's CRC8 (polynomial 7, start 0, "%02x"), done here separately
  const crc = (s: string) => {
    const table: number[] = [];
    for (let i = 0; i < 256; i++) { let c = i; for (let j = 0; j < 8; j++) c = ((c << 1) ^ ((c & 0x80) ? 0x07 : 0)) & 0xff; table.push(c); }
    let v = 0; for (const ch of s) v = table[v ^ ch.charCodeAt(0)];
    return v.toString(16).padStart(2, '0');
  };
  for (const c of ['K1ABC', 'n0call', 'W1AW', 'allcall']) assert.equal(fsqCrc(c), crc(c), c);
  assert.ok(fsqValidCall('K1ABC') && fsqValidCall('allcall') && fsqValidCall('cqcqcq') && !fsqValidCall('hello'));
  // lower case and space take one symbol, capitals and figures two
  assert.equal(fsqSymbols('e'.charCodeAt(0)).length, 1);
  assert.equal(fsqSymbols(' '.charCodeAt(0)).length, 1);
  assert.equal(fsqSymbols('E'.charCodeAt(0)).length, 2);
});

test('every character FSQ has comes back, at every speed; the header prints as "call: "; tuned 3 Hz off still reads', () => {
  let all = '';
  for (let c = 32; c < 127; c++) all += String.fromCharCode(c);
  all += '\nnew line';
  const { text } = receive('FSQ-6', signal('FSQ-6', all));
  assert.equal(text, `\nK1ABC: ${all}\n`);
  for (const sp of FSQ_SPEEDS) {
    const { text: t, d } = receive(sp, signal(sp, TEXT));
    assert.equal(t, `\nK1ABC: ${TEXT}\n`, sp);
    assert.equal(d.heard, 'K1ABC', sp);
    for (const off of [3, -3]) assert.ok(receive(sp, signal(sp, TEXT, { off })).text.includes(TEXT), `${sp} ${off} Hz off`);
  }
});

test('a header whose CRC is wrong prints as sent, and nothing is heard', () => {
  // a station that sends someone else's CRC
  const m = new FsqModulator({ speed: 'FSQ-4.5', centerHz: 1500, mycall: 'K1ABC' }, 12000, 0.5);
  const x = join([new Float32Array(12000), m.text('  \nK1ABC:00hello'), m.postamble(), new Float32Array(12000)]);
  const { text, d } = receive('FSQ-4.5', x);
  assert.ok(text.includes('K1ABC:00hello'), text);
  assert.equal(d.heard, '');
});

test('weak signals (SNR in 3 kHz) with the squelch at 0.5: every speed at -10 dB; FSQ 4.5 with the squelch off at -13 dB', () => {
  for (const sp of FSQ_SPEEDS) {
    for (const seed of [1, 2]) {
      const { text } = receive(sp, signal(sp, TEXT, { snrDb: -10, seed }), 0.5);
      // the text (a wrong letter in the call is caught by the CRC: the header then prints as it came)
      assert.ok(text.includes(TEXT), `${sp} seed ${seed}: ${JSON.stringify(text)}`);
    }
  }
  for (const seed of [1, 2]) assert.ok(receive('FSQ-4.5', signal('FSQ-4.5', TEXT, { snrDb: -13, seed })).text.includes(TEXT), `-13 dB seed ${seed}`);
});

test('noise alone: a minute of it prints nothing with the squelch at 0.5, and the meter stays under 0.4', () => {
  for (const seed of [1, 2]) {
    const r = mulberry(seed), x = new Float32Array(12000 * 60);
    for (let i = 0; i < x.length; i++) x[i] = 0.1 * gauss(r);
    let text = '', qmax = 0;
    const d = new FsqDemodulator({ speed: 'FSQ-4.5', centerHz: 1500, squelch: 0.5 }, c => { text += c; });
    for (let i = 0; i < x.length; i += 500) { d.push(x.subarray(i, i + 500)); if (i > 12000 * 5) qmax = Math.max(qmax, d.quality); }
    assert.equal(text, '', `seed ${seed}`);
    assert.ok(qmax < 0.4, `seed ${seed}: quality ${qmax}`);
  }
});

/**
 * fldigi's FSQ transmitter, written out separately from fsq.cxx at its 12 kHz: tx_process() sends " " + " \n"
 * + mycall + ":" + crc (directed), the text with send_char() (fsq_varicode: the second symbol only when > 28),
 * then "  \b  " and flush_buffer() (64 zeros); send_symbol(): tone = (prevtone + sym + 1) % 33; send_tone():
 * freq = (tx_basetone + tone · 3) · 12000 / 4096, cos(txphase), then txphase -= its step; set_freq(): basetone =
 * ceil((f - bandwidth / 2) · 4096 / 12000), less basetone % 3, bandwidth = 33 · 3 · 12000 / 4096.
 */
function fldigiFsq(speed: string, frequency: number, mycall: string, text: string) {
  const samplerate = 12000, FSQ_SYMLEN = 4096, spacing = 3;
  const symlen = ({ 'FSQ-1.5': 8192, 'FSQ-2': 6144, 'FSQ-3': 4096, 'FSQ-4.5': 3072, 'FSQ-6': 2048 } as Record<string, number>)[speed];
  const bandwidth = (33 * spacing * samplerate) / FSQ_SYMLEN;
  let basetone = Math.ceil(((frequency - bandwidth / 2) * FSQ_SYMLEN) / samplerate);
  let tx_basetone = Math.ceil(((frequency - bandwidth / 2) * FSQ_SYMLEN) / samplerate);
  const incr = basetone % spacing; basetone -= incr; tx_basetone -= incr;
  let txphase = 0, prevtone = 0;
  const out: number[] = [];
  /** One tone. */
  const sendTone = (tone: number) => {
    const freq = ((tx_basetone + tone * spacing) * samplerate) / FSQ_SYMLEN;
    const phaseincr = (2.0 * Math.PI * freq) / samplerate;
    prevtone = tone;
    for (let i = 0; i < symlen; i++) { out.push(Math.cos(txphase)); txphase -= phaseincr; if (txphase < 0) txphase += 2 * Math.PI; }
  };
  const sendSymbol = (sym: number) => sendTone((prevtone + sym + 1) % 33);
  /** A character's symbols. */
  const sendChar = (ch: number) => {
    if (!ch) { sendSymbol(28); sendSymbol(30); return; }
    const [sym1, sym2] = (() => { const s = fsqSymbols(ch); return [s[0], s[1] ?? 0]; })();
    sendSymbol(sym1);
    if (sym2 > 28) sendSymbol(sym2);
  };
  const sendString = (s: string) => { for (const c of s) sendChar(c.charCodeAt(0)); };
  sendString(' ' + ' \n' + mycall + ':' + fsqCrc(mycall));
  sendString(text);
  sendString('  \b  ');
  for (let i = 0; i < 64; i++) out.push(0);
  return Float32Array.from(out);
}

test('each speed sends what fldigi\'s transmitter (written out from fsq.cxx) sends at its 12 kHz, and it decodes', () => {
  const text = 'cq cq de K1ABC? 73';
  for (const sp of FSQ_SPEEDS) {
    const fl = fldigiFsq(sp, 1500, 'K1ABC', text);
    const m = new FsqModulator({ speed: sp, centerHz: 1500, mycall: 'K1ABC' }, 12000, 1);
    const ours = join([m.preamble(), m.text(text), m.postamble()]);
    assert.equal(ours.length, fl.length, `${sp} length`);
    let diff = 0;
    for (let i = 0; i < fl.length; i++) diff = Math.max(diff, Math.abs(ours[i] - fl[i]));
    assert.ok(diff < 1e-5, `${sp}: largest difference ${diff}`);
    const x = join([new Float32Array(12000), fl.map(v => v * 0.5), new Float32Array(12000)]);
    assert.equal(receive(sp, x, 0.5).text, `\nK1ABC: ${text}\n`, `${sp} from fldigi`);
  }
});

test('engine: FSQ keys up, sends the call and CRC first, echoes the text, keys down after <RX>, and it decodes', async () => {
  const { RttyEngine, RTTY_DEFAULTS } = await import('../main/rttyengine');
  const chunks: Float32Array[] = [];
  const ptt: boolean[] = [];
  const settings = { ...RTTY_DEFAULTS, mode: 'FSQ' as const, fsqSpeed: 'FSQ-6', fsqHz: 1500 };
  const eng = new RttyEngine({
    settings: () => settings, audioStart: () => undefined, audioStop: () => undefined,
    stream: w => { chunks.push(w); }, streamStop: () => undefined, txLevel: () => 0.4,
    ptt: async on => { ptt.push(on); }, setSideband: async () => undefined, mycall: () => 'N0CALL',
  });
  let echo = '';
  eng.on('sent', (t: string) => { echo += t; });
  const ended = new Promise(r => eng.once('tx-end', r));
  await eng.start();
  await eng.send('<TX>allcall hi from n0call<RX>');
  await ended;
  assert.deepEqual(ptt, [true, false]);
  assert.equal(echo, 'allcall hi from n0call');
  const all = join(chunks);
  const x = new Float32Array(Math.floor(all.length / 4) + 12000);
  for (let i = 0; i < all.length / 4 - 1; i++) x[i] = (all[4 * i] + all[4 * i + 1] + all[4 * i + 2] + all[4 * i + 3]) / 4;
  const { text } = receive('FSQ-6', x, 0.5);
  assert.ok(text.includes('N0CALL: allcall hi from n0call'), JSON.stringify(text));
  eng.stop();
});
