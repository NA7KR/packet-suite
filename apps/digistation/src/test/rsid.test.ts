/**
 * File Name rsid.test.ts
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
 * Purpose : Tests RSID.
 *
 * RSID (fldigi's mode ID): our transmitter's audio, through noise, read back by our receiver.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RSID_TABLE_1, RSID_TABLE_2, RsidDetector, rsidEncode, rsidFor, rsidWave, type RsidEntry } from '../main/rsid';
import type { Detection, RttySettings } from '../shared/types';
import { RTTY_DEFAULTS, RttyEngine } from '../main/rttyengine';

const RATE = 12000;
let seed = 1;
const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
const gauss = () => Math.sqrt(-2 * Math.log(rnd() + 1e-12)) * Math.cos(2 * Math.PI * rnd());

/** the RSID at centerHz with noise (snr: dB in 3 kHz), half a second of noise before and after, read in 1024-sample blocks */
function hear(e: RsidEntry, centerHz: number, snr: number, reverse = false): Detection[] {
  const w = rsidWave(e, centerHz, RATE, 0.5, reverse);
  const pad = RATE / 2, n = w.length + 2 * pad;
  // tone power 0.125; noise power in 3 kHz: 0.125 / 10^(snr/10), so per sample (6 kHz) twice that
  const sigma = Math.sqrt((0.125 / Math.pow(10, snr / 10)) * 2);
  const a = new Int16Array(n);
  for (let i = 0; i < n; i++) a[i] = Math.max(-32767, Math.min(32767, Math.round(((i >= pad && i < pad + w.length ? w[i - pad] : 0) + sigma * gauss()) * 8000)));
  const d = new RsidDetector(RATE), out: Detection[] = [];
  d.reverse = reverse;
  for (let i = 0; i < n; i += 1024) out.push(...d.push(a.subarray(i, i + 1024)));
  return out;
}

test('rsid: the code is fldigi\'s (15 symbols, 0 … 15, every code different)', () => {
  const all = [...RSID_TABLE_1, ...RSID_TABLE_2];
  const seen = new Set<string>();
  for (const e of all) {
    const t = rsidEncode(e.code);
    assert.equal(t.length, 15);
    assert.ok(t.every(k => k >= 0 && k < 16));
    const k = t.join(',');
    assert.ok(!seen.has(k), `${e.tag} repeats`);
    seen.add(k);
  }
  // codes differ in many symbols (Reed-Solomon), so one wrong symbol cannot turn one into another
  const codes = all.map(e => rsidEncode(e.code));
  let min = 15;
  for (let i = 0; i < codes.length; i++) for (let j = i + 1; j < codes.length; j++) min = Math.min(min, codes[i].filter((v, k) => v !== codes[j][k]).length);
  assert.ok(min >= 10, `closest codes differ in ${min} symbols`);
});

test('rsid: every mode we have is named and found at its frequency, from 0 dB SNR', () => {
  // (SSTV has no frequency to set: a picture is read wherever it is in 1200 … 2300 Hz)
  const ours = [...RSID_TABLE_1, ...RSID_TABLE_2].filter(e => e.mode && e.mode !== 'SSTV');
  assert.ok(ours.length > 90, `${ours.length} of our modes have an RSID`);
  ours.forEach((e, i) => {
    const hz = 800 + (i % 16) * 100;
    const d = hear(e, hz, 0);
    assert.equal(d.length, 1, `${e.label}: ${JSON.stringify(d)}`);
    assert.equal(d[0].label, e.label);
    assert.equal(d[0].mode, e.mode);
    assert.deepEqual(d[0].settings, e.set ?? {});
    // fldigi's precision: half a bin either way, and its formula sits a quarter tone high
    assert.ok(Math.abs(d[0].hz - hz) <= 6, `${e.label}: ${d[0].hz} Hz for ${hz}`);
  });
});

test('rsid: modes we do not have are still named (packet, OFDM …); SSTV switches to the SSTV screen', () => {
  const sstv = hear(RSID_TABLE_1.find(x => x.tag === 'SSTV')!, 1500, 6);
  assert.equal(sstv[0]?.mode, 'SSTV');
  for (const tag of ['PACKET_300', 'PACKET_1200', 'JT65_A', 'PSK220F']) {
    const e = [...RSID_TABLE_1, ...RSID_TABLE_2].find(x => x.tag === tag)!;
    const d = hear(e, 1500, 6);
    assert.equal(d.length, 1, tag);
    assert.equal(d[0].label, e.label);
    assert.equal(d[0].mode, undefined);
  }
});

test('rsid: the fldigi modes added in 0.1.27 switch: DominoEX 44 and 88, PSK63F, PSK125C12 … PSK1000C2', () => {
  for (const [tag, mode, set] of [['DOMINOEX_44', 'DOMINO', { dominoSpeed: 'DOM44' }], ['DOMINOEX_88', 'DOMINO', { dominoSpeed: 'DOM88' }], ['PSK63F', 'PSK63F'],
    ['PSK125X12', 'PSK125C12'], ['PSK250X6', 'PSK250C6'], ['PSK500X2', 'PSK500C2'], ['PSK500X4', 'PSK500C4'], ['PSK800X2', 'PSK800C2'], ['PSK1000X2', 'PSK1000C2']] as const) {
    const e = [...RSID_TABLE_1, ...RSID_TABLE_2].find(x => x.tag === tag)!;
    const d = hear(e, 1500, 6);
    assert.equal(d.length, 1, tag);
    assert.equal(d[0].mode, mode, tag);
    if (set) assert.deepEqual(d[0].settings, set, tag);
  }
});

test('rsid: on LSB the codes are upside down, and found that way', () => {
  const e = RSID_TABLE_1.find(x => x.tag === 'RTTY_45')!;
  const d = hear(e, 2210, 3, true);
  assert.equal(d.length, 1);
  assert.equal(d[0].label, 'RTTY 45.45 Bd 170 Hz');
  assert.equal(d[0].reverse, true);
  assert.ok(Math.abs(d[0].hz - 2210) <= 6);
  const x = RSID_TABLE_2.find(y => y.tag === 'PSK8P250F')!;
  assert.equal(hear(x, 1500, 3, true)[0]?.label, '8PSK250F');
  // fldigi's mirror pairs: PSK31 upside down is OFDM-750F's code, so each is read only the way the radio is
  const psk31 = RSID_TABLE_1.find(y => y.tag === 'BPSK31')!;
  assert.equal(hear(psk31, 1500, 6)[0]?.label, 'PSK31');
  assert.equal(hear(psk31, 1500, 6, true)[0]?.label, 'PSK31');
});

test('rsid: noise alone and a steady carrier find nothing', () => {
  const d = new RsidDetector(RATE);
  const n = RATE * 30, a = new Int16Array(n);
  for (let i = 0; i < n; i++) a[i] = Math.round(gauss() * 3000 + (i < n / 2 ? 0 : 6000 * Math.sin((2 * Math.PI * 1500 * i) / RATE)));
  const out: Detection[] = [];
  for (let i = 0; i < n; i += 1024) out.push(...d.push(a.subarray(i, i + 1024)));
  assert.deepEqual(out, []);
});

test('rsid: we send the RSID that names the screen\'s mode and settings', () => {
  assert.equal(rsidFor({ mode: 'PSK31' })?.tag, 'BPSK31');
  assert.equal(rsidFor({ mode: '8PSK250F' })?.tag, 'PSK8P250F');
  assert.equal(rsidFor({ mode: 'OLIVIA', oliviaPreset: '8/250' })?.tag, 'OLIVIA_8_250');
  assert.equal(rsidFor({ mode: 'OLIVIA' })?.tag, 'OLIVIA_16_500');
  assert.equal(rsidFor({ mode: 'DOMINO', dominoSpeed: 'DOM16' })?.tag, 'DOMINOEX_16');
  assert.equal(rsidFor({ mode: 'MT63', mt63Speed: 'MT63-2KS' })?.tag, 'MT63_2000_ST');
  assert.equal(rsidFor({ mode: 'RTTY', baud: 45.45, shift: 170 })?.tag, 'RTTY_45');
  assert.equal(rsidFor({ mode: 'RTTY', baud: 45.45, shift: 425 }), null);
  assert.equal(rsidFor({ mode: 'QPSK500' }), null);
  assert.equal(rsidFor({ mode: 'FSQ' }), null);
  assert.equal(rsidFor({ mode: 'HELL', hellMode: 'SLOWHELL' }), null);
});

/** what our engine sends with TxID on (or off), heard by the RSID receiver at 12 kHz */
async function sent(over: Partial<RttySettings>, reverse = false): Promise<Detection[]> {
  const chunks: Float32Array[] = [];
  const settings = { ...RTTY_DEFAULTS, ...over };
  const eng = new RttyEngine({
    settings: () => settings, audioStart: () => undefined, audioStop: () => undefined,
    stream: w => { chunks.push(w); }, streamStop: () => undefined, txLevel: () => 0.4,
    ptt: async () => undefined, setSideband: async () => undefined,
  });
  await eng.start();
  const ended = new Promise(r => eng.once('tx-end', r));
  await eng.send('<TX>de n0call k<RX>');
  await ended;
  eng.stop();
  const all = new Float32Array(chunks.reduce((n, c) => n + c.length, 0));
  let k = 0; for (const c of chunks) { all.set(c, k); k += c.length; }
  const audio = new Float32Array(Math.floor(all.length / 4) + 12000);
  for (let i = 0; i < all.length / 4 - 1; i++) audio[i] = (all[4 * i] + all[4 * i + 1] + all[4 * i + 2] + all[4 * i + 3]) / 4;
  const d = new RsidDetector(RATE);
  d.reverse = reverse;
  return d.push(audio);
}

test('rsid: with TxID on, a transmission starts with the RSID for its mode, on its frequency', async () => {
  const psk = await sent({ mode: 'PSK63', pskHz: 1200, rsidTx: true });
  assert.equal(psk.length, 1);
  assert.equal(psk[0].label, 'PSK63');
  assert.ok(Math.abs(psk[0].hz - 1200) <= 6, String(psk[0].hz));
  const ol = await sent({ mode: 'OLIVIA', oliviaPreset: '8/250', oliviaHz: 1800, rsidTx: true });
  assert.equal(ol[0]?.label, 'Olivia 8/250');
  assert.ok(Math.abs(ol[0].hz - 1800) <= 6);
  // RTTY on LSB: sent upside down, so on the air it is the right way up
  const rt = await sent({ mode: 'RTTY', sideband: 'LSB', baud: 45.45, shift: 170, centerHz: 2210, rsidTx: true }, true);
  assert.equal(rt[0]?.label, 'RTTY 45.45 Bd 170 Hz');
  // off (the default): nothing
  assert.deepEqual(await sent({ mode: 'PSK63', pskHz: 1200 }), []);
});
