/**
 * File Name fec.test.ts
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
 * Purpose : Tests FX.25 and IL2P.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ReedSolomon, fx25Bits, Fx25Receiver, il2pBytes, Il2pReceiver, il2pScramble, il2pDescramble } from '../main/fec';
import { Nrzi, SoundModem, type PacketSpeed } from '../main/soundmodem';
import { encodeFrame, decodeFrame } from '../main/ax25';

const call = (c: string, ssid = 0) => ({ call: c, ssid });
const ui = (text: string, digis: string[] = []) => new Uint8Array(encodeFrame({
  dest: call('APRS'), src: call('N0CALL', 7), digis: digis.map(d => call(d)), control: 0x03, pid: 0xf0, info: Buffer.from(text), command: true,
} as never));
const rng = (seed: number) => () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };

test('Reed-Solomon: corrects up to half the check bytes, refuses more', () => {
  for (const [n, fcr] of [[16, 1], [32, 1], [64, 1], [2, 0], [8, 0], [16, 0]] as const) {
    const rs = new ReedSolomon(n, fcr), r = rng(n + fcr);
    const data = Uint8Array.from({ length: 255 - n }, () => Math.floor(r() * 256));
    const block = Uint8Array.from([...data, ...rs.parity(data)]);
    const bad = block.slice();
    const where = new Set<number>();
    while (where.size < n / 2) where.add(Math.floor(r() * 255));
    for (const p of where) bad[p] ^= 1 + Math.floor(r() * 255);
    assert.equal(rs.decode(bad), n / 2, `RS ${n}`);
    assert.deepEqual(bad, block);
    if (n >= 8) {
      const worse = block.slice();
      for (let p = 0; p < n; p++) worse[p * 3] ^= 0x5a;
      assert.notEqual(rs.decode(worse), n);   // too many: refused, or read as some other block
    }
  }
});

test('IL2P scrambler: descrambles back', () => {
  const x = Uint8Array.from({ length: 40 }, (_, i) => (i * 37) & 255);
  assert.deepEqual(il2pDescramble(il2pScramble(x)), x);
});

/** the line levels (NRZI) for FX.25 frames, with flags around */
function fxLine(frames: Uint8Array[]) {
  const flag = [0, 1, 1, 1, 1, 1, 1, 0], bits: number[] = [];
  for (let i = 0; i < 4; i++) bits.push(...flag);
  for (const f of frames) bits.push(...fx25Bits(f)!);
  bits.push(...flag, ...flag);
  return new Nrzi().encode(bits);
}

test('FX.25: frames of every size, with errors put right', () => {
  for (const len of [0, 10, 40, 100, 180]) {
    const f = ui('x'.repeat(len)), line = fxLine([f]);
    // flip bits in the data: up to 8 bytes for 16 check bytes
    const bad = line.slice(), r = rng(len + 1);
    for (let k = 0; k < 6; k++) { const at = 32 + 64 + Math.floor(r() * 30) * 8 + 3; bad[at] ^= 1; }
    const got: Uint8Array[] = [], fixed: number[] = [];
    const rx = new Fx25Receiver((g, n) => { got.push(g); fixed.push(n); });
    for (const b of bad) rx.bit(b);
    assert.equal(got.length, 1, `length ${len}`);
    assert.deepEqual(Buffer.from(got[0]), Buffer.from(f));
    assert.ok(fixed[0] > 0);
  }
  assert.equal(fx25Bits(ui('x'.repeat(250))), null, 'too long for one block: plain AX.25');
});

test('IL2P: compact headers (UI, I, S, U) and full frames (digipeaters) both ways, either polarity, with errors', () => {
  const frames = [
    ui('hello'), ui(''), ui('via a digi', ['WIDE1', 'WIDE2']), ui('x'.repeat(600)),
    new Uint8Array(encodeFrame({ dest: call('N1CALL'), src: call('N0CALL'), digis: [], control: 0x3f, command: true } as never)),       // SABM+P
    new Uint8Array(encodeFrame({ dest: call('N1CALL', 3), src: call('N0CALL'), digis: [], control: 0x41, command: false } as never)),   // RR nr=2
    new Uint8Array(encodeFrame({ dest: call('N1CALL'), src: call('N0CALL'), digis: [], control: 0x22, pid: 0xf0, info: Buffer.from('data'), command: true } as never)), // I
  ];
  for (const maxFec of [true, false]) for (const f of frames) for (const inv of [0, 1]) {
    const bytes = il2pBytes(f, maxFec)!, bits: number[] = [0, 1, 0, 1, 0, 1, 0, 1];
    for (const v of bytes) for (let j = 7; j >= 0; j--) bits.push((v >> j) & 1);
    bits.push(0, 1, 0, 1);
    bits[8 + 24 + 8 * 20 + 2] ^= 1;   // a bad bit in the payload
    const got: Uint8Array[] = [], rx = new Il2pReceiver(g => got.push(g));
    for (const b of bits) rx.bit(b ^ inv);
    assert.equal(got.length, 1, `${decodeFrame(Buffer.from(f))?.kind} ${f.length} fec ${maxFec} inv ${inv}`);
    assert.deepEqual(decodeFrame(Buffer.from(got[0])), decodeFrame(Buffer.from(f)));
  }
});

/** frames heard out of `tries` sent at this SNR (noise over the whole band), the same noise for each format */
function trial(speed: PacketSpeed, fec: 'none' | 'fx25' | 'il2p', snr: number, tries: number) {
  const f = ui('error correction on the air, a longer line so more can go wrong');
  const wave = new SoundModem({ speed, fec, txDelayMs: 100 }, async () => {}).wave([f]);
  const r = rng(7), p = wave.reduce((s, v) => s + v * v, 0) / wave.length, sd = Math.sqrt(p / 10 ** (snr / 10));
  let hit = 0;
  for (let k = 0; k < tries; k++) {
    const noisy = Float32Array.from(wave, v => v + sd * Math.sqrt(-2 * Math.log(r() + 1e-12)) * Math.cos(2 * Math.PI * r()));
    const rx = new SoundModem({ speed }, async () => {}), got: Buffer[] = [];
    rx.on('frame', (g: Buffer) => got.push(g));
    rx.push(noisy); rx.push(new Float32Array(2000));
    assert.ok(got.length <= 1, 'heard once');
    if (got.length === 1 && got[0].equals(Buffer.from(f))) hit++;
  }
  return hit;
}

for (const [speed, snr] of [['1200', 3], ['300', -2], ['9600', 2]] as [PacketSpeed, number][]) {
  test(`FX.25 and IL2P at ${speed} Bd, ${snr} dB: more frames through than plain AX.25`, () => {
    const plain = trial(speed, 'none', snr, 16), fx = trial(speed, 'fx25', snr, 16), il = trial(speed, 'il2p', snr, 16);
    assert.ok(fx > plain && il > plain, `plain ${plain}, FX.25 ${fx}, IL2P ${il} of 16`);
  });
}
for (const speed of ['1200', '300', '9600'] as PacketSpeed[]) {
  test(`FX.25 and IL2P at ${speed} Bd, clean: every frame`, () => {
    for (const fec of ['fx25', 'il2p'] as const) assert.equal(trial(speed, fec, 20, 3), 3, fec);
  });
}

test('a clean FX.25 frame is heard once (the plain receiver reads it too)', () => {
  const tx = new SoundModem({ speed: '1200', fec: 'fx25' }, async () => {}), rx = new SoundModem({ speed: '1200' }, async () => {});
  const got: Buffer[] = [];
  rx.on('frame', (g: Buffer) => got.push(g));
  rx.push(tx.wave([ui('one'), ui('two')]));
  assert.deepEqual(got.map(g => decodeFrame(g)?.info?.toString()), ['one', 'two']);
});
