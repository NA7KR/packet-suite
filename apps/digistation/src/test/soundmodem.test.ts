/**
 * File Name soundmodem.test.ts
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
 * Purpose : Tests the packet modem.
 *
 * DigiStation's own packet modem: frames out and back in at 1200, 300 and 9600 Bd, in noise and with a sound card
 * a little fast; our 1200 Bd audio read by the scanner's separate packet decoder; the channel kept clear.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { encodeFrame } from '../main/ax25';
import { afskFrames } from '../main/scandetect';
import { HdlcReceiver, SoundModem, SPEED, hdlcLine, stuffedBits, type PacketSpeed } from '../main/soundmodem';

function rng(seed: number) { let s = seed >>> 0; return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296); }
function gauss(r: () => number) { return Math.sqrt(-2 * Math.log(r() + 1e-12)) * Math.cos(2 * Math.PI * r()); }
/** noise for an SNR over the audio band (the signal's own power) */
function noisy(x: Float32Array, snrDb: number, seed = 3) {
  let p = 0;
  for (const v of x) p += v * v;
  const r = rng(seed), sg = Math.sqrt((p / x.length) / 10 ** (snrDb / 10));
  return Float32Array.from(x, v => v + sg * gauss(r));
}
/** played on a sound card `ppm` fast (linear interpolation) */
function skew(x: Float32Array, ppm: number) {
  const f = 1 + ppm / 1e6, n = Math.floor(x.length / f), out = new Float32Array(n);
  for (let i = 0; i < n; i++) { const t = i * f, k = Math.floor(t), a = t - k; out[i] = x[k] * (1 - a) + (x[k + 1] ?? 0) * a; }
  return out;
}
const frames = (n: number) => Array.from({ length: n }, (_, i) =>
  new Uint8Array(encodeFrame({ dest: { call: 'APRS', ssid: 0 }, src: { call: 'N0CALL', ssid: i % 16 }, digis: [], control: 0x03, pid: 0xf0, info: Buffer.from(`Test frame ${i}: THE QUICK BROWN FOX JUMPS OVER THE LAZY DOG 0123456789 ~~~~~ |||||`) } as never)));

/** Frames through the modem and back, with noise and a sound card that is a little off. */
function loop(speed: PacketSpeed, snrDb: number, ppm = 0, n = 8) {
  const sent = frames(n);
  const m = new SoundModem({ speed, txDelayMs: 100 }, async () => {});
  const got: Buffer[] = [];
  m.on('frame', (f: Buffer) => got.push(f));
  const quiet = new Float32Array(m.rate / 5);
  const x = skew(noisy(Float32Array.from([...quiet, ...m.wave(sent), ...quiet]), snrDb), ppm);
  for (let i = 0; i < x.length; i += 1200) m.push(x.subarray(i, i + 1200));
  return { sent, got };
}

test('HDLC: bit stuffing after five 1s, and the receiver takes the frame back with its FCS checked', () => {
  const bits = stuffedBits(new Uint8Array([0xff, 0xff]));
  let run = 0;
  for (const b of bits) { run = b ? run + 1 : 0; assert.ok(run <= 5); }
  const f = frames(1)[0], got: Uint8Array[] = [];
  const rx = new HdlcReceiver(x => got.push(x));
  for (const b of hdlcLine([f], 4)) rx.bit(b);
  assert.deepEqual([...got[0]], [...f]);
  // a bit wrong: the FCS throws it away
  const line = hdlcLine([f], 4); line[200] ^= 1; line[201] ^= 1;
  const rx2 = new HdlcReceiver(x => got.push(x));
  for (const b of line) rx2.bit(b);
  assert.equal(got.length, 1);
});

for (const [speed, snr] of [['1200', 12], ['300', 9], ['9600', 14]] as const) {
  test(`sound modem ${SPEED[speed].label}: every frame back at ${snr} dB SNR, and with the sound card 200 ppm fast`, () => {
    for (const ppm of [0, 200]) {
      const { sent, got } = loop(speed, snr, ppm);
      assert.equal(got.length, sent.length, `${speed} Bd, ${ppm} ppm: ${got.length} of ${sent.length}`);
      got.forEach((g, i) => assert.deepEqual([...g], [...sent[i]]));
    }
  });
}

test('sound modem: 1200 Bd audio is read by the scanner\'s own packet decoder too', () => {
  const sent = frames(3), m = new SoundModem({ speed: '1200' }, async () => {});
  const got = afskFrames(m.wave(sent), 1200, 2200, 1200);
  assert.equal(got.length, 3);
});

test('sound modem: noise alone gives no frames', () => {
  for (const speed of ['1200', '300', '9600'] as const) {
    const m = new SoundModem({ speed }, async () => {});
    let n = 0;
    m.on('frame', () => n++);
    const r = rng(9);
    m.push(Float32Array.from({ length: m.rate * 10 }, () => 0.3 * gauss(r)));
    assert.equal(n, 0, speed);
  }
});

test('sound modem: waits for a clear channel, then sends everything queued in one go', async () => {
  const plays: number[] = [];
  const m = new SoundModem({ speed: '1200', slotMs: 5, persist: 255 }, async w => { plays.push(w.length); }, () => 0);
  // flags on the channel: someone else is sending
  const busy = new SoundModem({ speed: '1200' }, async () => {}).wave([frames(1)[0]]);
  m.push(busy.subarray(0, 6000));
  assert.ok(m.busy);
  m.send(frames(1)[0]); m.send(frames(2)[1]);
  await new Promise(r => setTimeout(r, 40));
  assert.equal(plays.length, 0, 'sent over someone else');
  m.push(new Float32Array(12000));   // quiet again
  await new Promise(r => setTimeout(r, 60));
  assert.equal(plays.length, 1);
  assert.ok(plays[0] > 12000 * 0.25, 'both frames, with the key-up flags');
  m.close();
});

test('a KISS connection on DigiStation\'s sound card: the monitor hears a frame, a connect sends a SABM', async () => {
  const { setSoundModemProvider, KissTransport } = await import('../main/kiss');
  const { EventEmitter } = await import('node:events');
  const { decodeFrame } = await import('../main/ax25');
  const air: Float32Array[] = [];     // what our modem sent
  let modem: SoundModem | null = null;
  setSoundModemProvider(spec => {
    const m = new SoundModem({ speed: spec.speed ?? '1200', slotMs: 1, persist: 255 }, async w => { air.push(w); }, () => 0);
    modem = m;
    const link = Object.assign(new EventEmitter(), { describe: 'test', send: (f: Buffer) => m.send(f), close: () => m.close() });
    m.on('frame', (f: Buffer) => link.emit('frame', f));   // as the core's link does
    return link as never;
  });
  // the monitor: a frame from another station, on the air
  const mon = new KissTransport({ link: 'soundcard', speed: '1200', kissPort: 0, mycall: 'N0CALL', monitor: true });
  const heard: string[] = [];
  mon.on('data', (d: Buffer) => heard.push(d.toString('latin1')));
  mon.open();
  await new Promise(r => setTimeout(r, 10));
  const other = new SoundModem({ speed: '1200' }, async () => {});
  modem!.push(other.wave(frames(1)));
  assert.match(heard.join(''), /N0CALL.*APRS/);
  mon.close();
  await new Promise(r => setTimeout(r, 10));
  // a connect: the SABM goes out as audio another modem reads
  const c = new KissTransport({ link: 'soundcard', speed: '1200', kissPort: 0, mycall: 'N0CALL', target: 'N1CALL' });
  c.on('system', () => undefined);
  c.open();
  await new Promise(r => setTimeout(r, 50));
  assert.ok(air.length >= 1, 'nothing sent');
  const rx = new SoundModem({ speed: '1200' }, async () => {}), got: Buffer[] = [];
  rx.on('frame', (f: Buffer) => got.push(f));
  rx.push(air[0]);
  const f = decodeFrame(got[0]);
  assert.equal(f?.kind, 'U');
  assert.equal((f?.control ?? 0) & 0xef, 0x2f, 'SABM');
  c.close(); c.close();
});

test('48 kHz down to 12 kHz for FT8 and the keyboard modes: a 1 kHz tone passes, 9 kHz does not', async () => {
  const { Decimator } = await import('../main/soundmodem');
  const tone = (hz: number) => Int16Array.from({ length: 48000 }, (_, i) => Math.round(10000 * Math.sin((2 * Math.PI * hz * i) / 48000)));
  const rms = (x: Int16Array) => Math.sqrt(x.slice(200).reduce((s, v) => s + v * v, 0) / (x.length - 200));
  const a = new Decimator(4).push(tone(1000)), b = new Decimator(4).push(tone(9000));
  assert.equal(a.length, 12000);
  assert.ok(rms(a) > 6500, `1 kHz: ${rms(a)}`);
  assert.ok(rms(b) < 300, `9 kHz: ${rms(b)}`);
});
