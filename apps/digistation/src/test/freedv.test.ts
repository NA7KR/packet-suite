/**
 * File Name freedv.test.ts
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
 * Purpose : Tests digital voice.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { FreeDvRx, FreeDvStation, FreeDvTx, Resampler, findTools, missingTools, modemRate, type Spawn } from '../main/freedv';
import type { FreeDvMode, FreeDvSettings, FreeDvStatus } from '../shared/types';

const tone = (hz: number, rate: number, n: number, a = 10000) => Int16Array.from({ length: n }, (_, i) => Math.round(a * Math.sin(2 * Math.PI * hz * i / rate)));
/** amplitude of `hz` in x (Goertzel), skipping the filter's start */
function amp(x: ArrayLike<number>, hz: number, rate: number, skip = 200) {
  let re = 0, im = 0, n = 0;
  for (let i = skip; i < x.length; i++, n++) { re += x[i] * Math.cos(2 * Math.PI * hz * i / rate); im -= x[i] * Math.sin(2 * Math.PI * hz * i / rate); }
  return (2 * Math.hypot(re, im)) / n;
}

test('resampler: tones keep their level and frequency, what the new rate cannot carry is removed', () => {
  for (const [from, to] of [[12000, 8000], [48000, 8000], [8000, 16000], [16000, 8000], [8000, 8000]]) {
    const r = new Resampler(from, to);
    const out: number[] = [];
    // in uneven pieces, as the sound card sends them
    const x = tone(1000, from, from);
    for (let i = 0; i < x.length; i += 1237) out.push(...r.push(x.subarray(i, i + 1237)));
    assert.ok(Math.abs(out.length - to) < 64, `${from}→${to}: ${out.length} samples`);
    assert.ok(Math.abs(amp(out, 1000, to) - 10000) < 250, `${from}→${to}: level ${amp(out, 1000, to)}`);
  }
  // 5 kHz at 12 kHz has no place at 8 kHz: it must not fold down to 3 kHz
  const r = new Resampler(12000, 8000), out = r.push(tone(5000, 12000, 12000));
  assert.ok(amp(out, 3000, 8000) < 30, `alias ${amp(out, 3000, 8000)}`);
});

test('tools: found in the folder or its build folder, .exe on Windows; what a mode lacks is named', () => {
  const have = new Set([path.join('/c2', 'build/src', 'freedv_rx.exe'), path.join('/c2', 'build/src', 'freedv_tx.exe'), path.join('/rade', 'src', 'rade_rx_iq.exe')]);
  have.add(path.join('/m17', 'build/apps', 'm17-mod.exe')).add(path.join('/m17', 'build/apps', 'm17-demod.exe'));
  const t = findTools({ codec2Dir: '/c2', radeDir: '/rade', m17Dir: '/m17' }, p => have.has(p), true);
  assert.deepEqual(missingTools('M17', t), []);
  assert.equal(t.freedv_rx, path.join('/c2', 'build/src', 'freedv_rx.exe'));
  assert.deepEqual(missingTools('700D', t), []);
  assert.deepEqual(missingTools('RADE', t), ['rade_tx_iq', 'lpcnet_demo']);
  assert.deepEqual(findTools({}, () => true, false), {});
  // the ones that came with DigiStation: found without settings, but a folder that was set goes first
  const mine = (p: string) => have.has(p) || p.startsWith(path.join('/app', 'voice') + path.sep);
  const inc = findTools({ codec2Dir: '/c2', radeDir: '/gone' }, mine, true, path.join('/app', 'voice'));
  assert.equal(inc.freedv_rx, path.join('/c2', 'build/src', 'freedv_rx.exe'));
  assert.equal(inc.rade_tx_iq, path.join('/app/voice', 'rade', 'rade_tx_iq.exe'));
  assert.equal(inc['m17-mod'], path.join('/app/voice', 'm17', 'm17-mod.exe'));
});

// ---------------------------------------------------------------- stand-in tools

/** fake codec2 tools: freedv_rx passes audio through and reports sync; freedv_tx passes audio through */
const FAKE = `
const tool = process.argv[2];
if (tool === 'm17-demod') { let n = 0; process.stdin.on('data', d => { process.stdout.write(d.subarray(0, d.length - (d.length % 12))); if (++n === 1) process.stderr.write('dcd: 1, evm: 0.5%, deviation: 1.6, freq offset: 0, locked:   true, clock: 1, sample: 0, 0, 0, cost: 0\\r\\nSRC: N1CALL, DEST: BROADCAST, STR:V/V, ENC:NONE, CAN:10\\n'); }); }
else if (tool === 'freedv_rx') { let n = 0; process.stdin.on('data', d => { process.stdout.write(d); if (++n % 2 === 1) process.stderr.write('frame: ' + n + '  sync: 1  nin: 1280 snr: 12.50 dB  bit errors: 0\\n'); }); }
else process.stdin.pipe(process.stdout);
process.stdin.on('end', () => setTimeout(() => process.exit(0), 50));
`;

/** Fake voice programs, so that the test needs none installed. */
function standIns() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fdv-'));
  const exe = process.platform === 'win32' ? '.exe' : '';
  for (const t of ['freedv_rx', 'freedv_tx', 'm17-mod', 'm17-demod']) fs.writeFileSync(path.join(dir, t + exe), '');
  const script = path.join(dir, 'fake.js');
  fs.writeFileSync(script, FAKE);
  const sp: Spawn = (cmd, _args, opts) => spawn(process.execPath, [script, path.basename(cmd, exe)], opts);
  return { dir, sp };
}

const until = async (f: () => boolean, ms = 5000) => { const t = Date.now(); while (!f()) { if (Date.now() - t > ms) throw new Error('timed out'); await new Promise(r => setTimeout(r, 20)); } };

test('station: receive to the speaker with sync, talk keys the radio and sends the microphone, then unkeys', async () => {
  const { dir, sp } = standIns();
  const s: FreeDvSettings = { mode: '700D', codec2Dir: dir };
  const log: string[] = [];
  let spoken = 0, sent = 0, radioIn = false, mic = false;
  const st = new FreeDvStation({
    settings: () => s, level: () => 0.5,
    radioIn: on => { radioIn = on; }, speak: x => { spoken += x.length; }, speakStop: () => log.push('speakStop'),
    mic: on => { mic = on; log.push(`mic ${on}`); }, radioOut: x => { if (!sent) log.push('audio'); sent += x.length; }, radioOutStop: () => log.push('outStop'),
    ptt: async on => { log.push(`ptt ${on}`); }, openRig: async () => undefined, spawn: sp,
  });
  const seen: FreeDvStatus[] = [];
  st.on('status', (x: FreeDvStatus) => seen.push(x));
  assert.equal(st.start().running, true);
  assert.equal(radioIn, true);
  for (let i = 0; i < 10; i++) st.radioAudio(tone(1000, 12000, 1200), 12000);
  await until(() => spoken >= 7000 && seen.some(x => x.sync));
  assert.equal(seen.find(x => x.sync)?.snr, 12.5);

  await st.talk(true);
  assert.deepEqual(log.slice(-3), ['speakStop', 'ptt true', 'mic true']);
  assert.equal(st.status().talking, true);
  const before = spoken;
  st.radioAudio(tone(1000, 12000, 1200), 12000); // not decoded while talking
  for (let i = 0; i < 10; i++) st.micAudio(tone(500, 8000, 800), 8000);
  await until(() => sent >= 0.4 * 8000);
  const t0 = Date.now();
  const end = await st.talk(false);
  assert.equal(end.talking, false);
  assert.equal(spoken, before);
  const i = log.indexOf('ptt false');
  assert.ok(i > log.indexOf('audio') && i > log.indexOf('outStop') && log.includes('mic false'), log.join(', '));
  // it waited for the queued audio (about a second) to play before unkeying
  assert.ok(Date.now() - t0 >= 400, `${Date.now() - t0} ms`);
  await st.stop();
  assert.equal(radioIn, false);
  assert.equal(st.status().running, false);
});

test('station: cut() ends Talk at once, also while the radio is being keyed', async () => {
  const { dir, sp } = standIns(), s: FreeDvSettings = { mode: '700D', codec2Dir: dir };
  let mic = false, sent = 0, keyed: (() => void) | null = null, slow = false; const ptt: boolean[] = [];
  const st = new FreeDvStation({
    settings: () => s, level: () => 0.5, radioIn: () => undefined, speak: () => undefined, speakStop: () => undefined, mic: on => { mic = on; }, radioOut: x => { sent += x.length; }, radioOutStop: () => undefined,
    ptt: on => { ptt.push(on); return on && slow ? new Promise(r => { keyed = r; }) : Promise.resolve(); }, openRig: async () => undefined, spawn: sp,
  });
  st.start(); await st.talk(true);
  for (let i = 0; i < 30; i++) st.micAudio(tone(500, 8000, 800), 8000);
  await until(() => sent > 0);
  const over = st.talk(false); st.cut();        // the over is still playing out
  assert.equal(st.status().talking, false); assert.equal(ptt.at(-1), false);
  await over; const was = sent; st.micAudio(tone(500, 8000, 800), 8000); await new Promise(r => setTimeout(r, 200)); assert.equal(sent, was);
  slow = true; const t = st.talk(true); st.cut(); keyed!(); await t;
  assert.equal(mic, false, 'the microphone stays off'); assert.equal(ptt.at(-1), false); assert.equal(st.status().talking, false);
  await st.stop();
});

test('station: M17 needs a callsign, listens at 48 kHz, and names the station heard', async () => {
  const { dir, sp } = standIns();
  let call = '', rate = 0;
  const st = new FreeDvStation({
    settings: () => ({ mode: 'M17', m17Dir: dir }), level: () => 0.3, mycall: () => call,
    radioIn: (on, r) => { if (on) rate = r; }, speak: () => undefined, speakStop: () => undefined, mic: () => undefined,
    radioOut: () => undefined, radioOutStop: () => undefined, ptt: async () => undefined, openRig: async () => undefined, spawn: sp,
  });
  let s = st.start();
  assert.equal(s.running, false);
  assert.match(s.error ?? '', /callsign/);
  call = 'N0CALL';
  s = st.start();
  assert.equal(s.running, true);
  assert.equal(rate, 48000);
  for (let i = 0; i < 4; i++) st.radioAudio(tone(1000, 48000, 4800), 48000);
  await until(() => st.status().sync && st.status().caller === 'N1CALL');
  assert.equal(st.status().snr, undefined);
  await st.stop();
});

test('station: Talk with nothing from the microphone says so', async () => {
  const { dir, sp } = standIns();
  const st = new FreeDvStation({
    settings: () => ({ mode: '700D', codec2Dir: dir }), level: () => 0.3,
    radioIn: () => undefined, speak: () => undefined, speakStop: () => undefined, mic: () => undefined,
    radioOut: () => undefined, radioOutStop: () => undefined, ptt: async () => undefined, openRig: async () => undefined, spawn: sp,
  });
  await st.talk(true);
  const s = await st.talk(false);
  assert.equal(s.talking, false);
  assert.match(s.error ?? '', /No sound came from the microphone/);
  await st.stop();
});

test('station: a mode whose tools are missing says so and does not start', () => {
  const st = new FreeDvStation({
    settings: () => ({ mode: 'RADE', radeDir: path.join(os.tmpdir(), 'no-such-rade') }), level: () => 0.3,
    radioIn: () => undefined, speak: () => undefined, speakStop: () => undefined, mic: () => undefined,
    radioOut: () => undefined, radioOutStop: () => undefined, ptt: async () => undefined, openRig: async () => undefined,
  });
  const s = st.start();
  assert.equal(s.running, false);
  assert.deepEqual(s.missing, ['rade_rx_iq', 'rade_tx_iq', 'lpcnet_demo']);
  assert.equal(s.error, undefined);
});

// ---------------------------------------------------------------- the real tools (FREEDV_CODEC2, FREEDV_RADE: their build folders)

/** something speech-like: a 140 Hz buzz with formants that move, at `rate` */
function voice(rate: number, seconds: number) {
  const n = rate * seconds, out = new Int16Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / rate, f0 = 140 + 20 * Math.sin(2 * Math.PI * 0.7 * t);
    let v = 0;
    for (let k = 1; k < 25; k++) {
      const f = k * f0; if (f > rate / 2 - 200) break;
      const g = Math.exp(-((f - (600 + 200 * Math.sin(t * 3))) ** 2) / 8e4) + 0.6 * Math.exp(-((f - 1700) ** 2) / 2e5) + 0.05;
      v += g * Math.sin(2 * Math.PI * f * t) / k ** 0.3;
    }
    out[i] = Math.round(4000 * v * (0.6 + 0.4 * Math.sin(2 * Math.PI * 2 * t) ** 2));
  }
  return out;
}

/** Voice through the transmitter and back through the receiver. */
async function roundTrip(mode: FreeDvMode, tools: ReturnType<typeof findTools>) {
  const rate = mode.startsWith('RADE') ? 16000 : 8000, mr = modemRate(mode), card = mode === 'M17' ? 48000 : 12000;
  const opts = { mycall: 'N0CALL', m17Can: 10 };
  const tx = new FreeDvTx(mode, tools, 0.5, undefined, opts);
  const modem: Float32Array[] = [];
  tx.on('modem', (m: Float32Array) => modem.push(m));
  const v = voice(rate, 6);
  for (let i = 0; i < v.length; i += 1600) tx.push(v.subarray(i, i + 1600), rate);
  await tx.end();
  const all = Float32Array.from(modem.flatMap(m => [...m]));
  // through the sound card (12 kHz, or 48 kHz for M17), with a little noise, then the receiver
  const up = new Resampler(mr, card).push(all, 32767);
  const rx = new FreeDvRx(mode, tools, undefined, undefined, opts);
  let speech = 0, synced = false, snr = NaN, caller = '';
  rx.on('caller', (c: string) => { caller = c; });
  rx.on('speech', (s: Int16Array) => { speech += s.length; });
  rx.on('sync', (x: { sync: boolean; snr?: number }) => { if (x.sync) { synced = true; snr = x.snr ?? NaN; } });
  const noisy = Int16Array.from(up, x => Math.round(x + (Math.random() - 0.5) * 300));
  // exact silence first, as a virtual cable or a squelched radio gives (m17-demod never locked after it)
  rx.push(new Int16Array(card), card);
  for (let i = 0; i < noisy.length; i += card / 10) rx.push(noisy.subarray(i, i + card / 10), card);
  rx.push(new Int16Array(card * 2), card);
  await until(() => synced && speech > rate * 3, 30000).catch(() => undefined);
  rx.close();
  return { secs: all.length / mr, peak: all.reduce((a, b) => Math.max(a, Math.abs(b)), 0), synced, snr, speech: speech / rate, caller };
}

const C2 = process.env.FREEDV_CODEC2, RD = process.env.FREEDV_RADE, M17 = process.env.FREEDV_M17;
test('real M17 tools: out and back in through the sound card, with the callsign', { skip: !M17 && 'set FREEDV_M17 to the m17-tools build folder' }, async () => {
  const r = await roundTrip('M17', findTools({ m17Dir: M17 }));
  assert.ok(r.secs > 5, `modem ${r.secs} s`);
  assert.ok(r.peak > 0.3 && r.peak <= 1, `peak ${r.peak}`);
  assert.ok(r.synced, 'no lock');
  assert.equal(r.caller, 'N0CALL');
  assert.ok(r.speech > 3, `speech ${r.speech} s`);
});
for (const mode of ['700D', '700E', '1600'] as FreeDvMode[]) {
  test(`real codec2 tools: ${mode} out and back in through the sound card`, { skip: !C2 && 'set FREEDV_CODEC2 to the codec2 build folder' }, async () => {
    const r = await roundTrip(mode, findTools({ codec2Dir: C2 }));
    assert.ok(r.secs > 5, `modem ${r.secs} s`);
    assert.ok(r.peak > 0.2 && r.peak <= 1, `peak ${r.peak}`);
    assert.ok(r.synced, 'no sync');
    assert.ok(r.speech > 3, `speech ${r.speech} s`);
  });
}
for (const mode of ['RADE', 'RADE2'] as FreeDvMode[]) {
  test(`real RADE tools: ${mode} out and back in through the sound card`, { skip: !RD && 'set FREEDV_RADE to the rade_c build folder' }, async () => {
    const r = await roundTrip(mode, findTools({ radeDir: RD }));
    assert.ok(r.secs > 5, `modem ${r.secs} s`);
    assert.ok(r.peak > 0.2 && r.peak <= 1, `peak ${r.peak}`);
    assert.ok(r.synced, 'no sync');
    assert.ok(Number.isFinite(r.snr), `snr ${r.snr}`);
    assert.ok(r.speech > 3, `speech ${r.speech} s`);
  });
}
