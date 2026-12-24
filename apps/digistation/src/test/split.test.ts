/**
 * File Name split.test.ts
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
/*
 * Part of : Tests – npm test
 * Purpose : Tests Split (None / Fake It / Rig) with a pretend rigctld: the signal is always on the frequency asked for.
 *
 * The pretend radio has two VFOs, each with a mode of its own, as a real one. What counts is where the signal is on the
 * air: the frequency of the VFO that transmits plus the tone that is played.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { HamlibRig } from '../main/rig';
import { Ft8Tx } from '../main/ft8tx';

const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
async function until(what: string, f: () => boolean, ms = 4000) {
  for (const end = Date.now() + ms; !f();) { if (Date.now() > end) assert.fail(`timed out: ${what}`); await sleep(5); }
}
const DIAL = 14_074_000;

/** A radio behind rigctld. `refuse`: commands it does not know. `hold`: commands it answers only when let go. */
async function radio() {
  const st = { a: DIAL, b: 7_030_000, modeA: 'PKTUSB', modeB: 'CW', split: false, keyed: false, refuse: [] as string[], hold: '', letGo: () => undefined as void,
    keyings: [] as { hz: number; mode: string }[], asked: [] as string[], sock: null as net.Socket | null };
  const srv = net.createServer(c => {
    st.sock = c;
    let buf = '';
    c.on('error', () => undefined);
    c.on('data', async d => {
      buf += d;
      for (let i; (i = buf.indexOf('\n')) >= 0;) {
        const line = buf.slice(0, i), w = line.split(' '); buf = buf.slice(i + 1);
        st.asked.push(line);
        if (st.hold === w[0]) await new Promise<void>(r => { st.letGo = () => { st.hold = ''; r(); }; });
        if (st.refuse.includes(w[0])) { c.write('RPRT -11\n'); continue; }
        if (w[0] === 'f') { c.write(`${st.a}\n`); continue; }
        if (w[0] === 'F') st.a = Number(w[1]);
        else if (w[0] === 'M') st.modeA = w[1];
        else if (w[0] === 'S') st.split = w[1] === '1';
        else if (w[0] === 'I') st.b = Number(w[1]);
        else if (w[0] === 'X') st.modeB = w[1];
        else if (w[0] === 'T') {
          st.keyed = w[1] === '1';
          if (st.keyed) st.keyings.push({ hz: st.split ? st.b : st.a, mode: st.split ? st.modeB : st.modeA });
        }
        c.write('RPRT 0\n');
      }
    });
  });
  await new Promise<void>(r => srv.listen(0, '127.0.0.1', r));
  const port = (srv.address() as net.AddressInfo).port;
  return Object.assign(st, { connect: async () => { const rig = new HamlibRig({ host: '127.0.0.1', port }); await rig.open(); return rig; }, end: () => { st.sock?.destroy(); srv.close(); } });
}

/** The tone in a wave, from its zero crossings in the middle. */
function toneOf(w: Float32Array, rate: number) {
  const from = Math.floor(w.length / 4), to = Math.floor(w.length / 2);
  let n = 0;
  for (let i = from; i < to; i++) if (w[i] <= 0 && w[i + 1] > 0) n++;
  return Math.round((n * rate) / (to - from));
}

/** The transmitter on that radio, on 700 Hz, just before a period of its own. */
async function station(split: 'none' | 'fake' | 'rig', mode: 'DATA' | 'USB' = 'DATA') {
  const r = await radio(), t0 = Date.UTC(2026, 10, 17, 12, 0, 0);
  const s = { r, now: t0 + 14_000, dial: DIAL, rig: await r.connect() as HamlibRig | null, tones: [] as number[], said: [] as string[], encoded: 0, end: () => undefined as void, playing: false };
  const tx = new Ft8Tx({
    me: () => 'N0CALL', myGrid: () => 'CN84', ft8code: () => 'x', encode: async m => { s.encoded++; return { tones: new Array(79).fill(0), decoded: m, kind: 'test' } as never; },
    rig: () => s.rig, rigLabel: () => 'test', split: () => split, rigMode: () => mode,
    play: (w, rate) => { s.tones.push(toneOf(w, rate)); s.playing = true; return new Promise<void>(d => { s.end = () => { s.playing = false; d(); }; }); },
    stopPlay: () => s.end(), level: () => 0.3, stopCalls: () => 10, autoStopMin: () => 60, autoLog: () => true,
    dialHz: () => s.dial, log: async () => 'log', now: () => s.now,
  });
  tx.on('error', (e: string) => s.said.push(e));
  tx.set({ txFreq: 700, parity: 1 });
  tx.start();
  tx.callCq();
  return Object.assign(s, { tx, onAir: () => { s.now = t0 + 15_050; }, close: () => { tx.stop(); s.rig?.close(); r.end(); } });
}

const near = (got: number, want: number, what: string) => assert.ok(Math.abs(got - want) <= 5, `${what}: ${got}, not ${want}`);

for (const split of ['none', 'fake', 'rig'] as const) for (const mode of ['DATA', 'USB'] as const) {
  test(`Split ${split}, transmit mode ${mode}: on the right frequency and in the right mode, and all is put back`, async () => {
    const s = await station(split, mode);
    s.r.modeA = mode === 'DATA' ? 'PKTUSB' : 'USB';
    try {
      s.onAir();
      await until('on the air', () => s.playing);
      const k = s.r.keyings[0];
      near(k.hz + s.tones[0], DIAL + 700, 'on the air');
      near(s.tones[0], split === 'none' ? 700 : 1500, 'tone');
      assert.equal(k.mode, mode === 'DATA' ? 'PKTUSB' : 'USB', 'mode of the VFO that transmits');
      s.end();
      await until('back to receive', () => !s.r.keyed && !s.tx.state().transmitting);
      await until('split off and the dial back', () => !s.r.split && s.r.a === DIAL);
      assert.deepEqual(s.said, []);
    } finally { s.close(); }
  });
}

test('Split: the message is made before the period starts, with the tone that is really sent', async () => {
  const s = await station('fake');
  try {
    await until('made beforehand', () => s.encoded > 0);
    await sleep(150);
    s.onAir();
    await until('on the air', () => s.playing);
    assert.equal(s.encoded, 1, 'not made a second time');
    near(s.tones[0], 1500, 'tone');
  } finally { s.close(); }
});

test('Split Rig, but the radio has none: Fake It instead', async () => {
  const s = await station('rig');
  s.r.refuse = ['S'];
  try {
    s.onAir();
    await until('on the air', () => s.playing);
    near(s.r.keyings[0].hz + s.tones[0], DIAL + 700, 'on the air');
    s.end();
    await until('the dial is back', () => !s.r.keyed && s.r.a === DIAL);
  } finally { s.close(); }
});

test('Split that cannot be set at all: sent without it, still on the right frequency, and said', async () => {
  const s = await station('rig');
  s.r.refuse = ['S', 'F'];
  try {
    s.onAir();
    await until('on the air', () => s.playing);
    near(s.r.keyings[0].hz + s.tones[0], DIAL + 700, 'on the air');
    near(s.tones[0], 700, 'tone');
    assert.match(s.said.join(), /Split/);
  } finally { s.close(); }
});

for (const [split, cmd] of [['fake', 'F'], ['rig', 'I']] as const) test(`Halt TX while split ${split} is being set: the radio is not keyed at all, and all is put back`, async () => {
  const s = await station(split);
  s.r.hold = cmd;
  try {
    s.onAir();
    await until('split is being set', () => s.r.asked.some(a => a.startsWith(cmd + ' ')));
    s.tx.halt();
    s.r.letGo();
    await until('put back', () => !s.r.split && s.r.a === DIAL && s.r.asked.at(-1) !== undefined);
    await sleep(200);
    assert.deepEqual(s.r.keyings, []); assert.deepEqual(s.tones, []);
    assert.equal(s.r.a, DIAL); assert.equal(s.r.split, false);
  } finally { s.close(); }
});

test('Fake It: another frequency chosen while transmitting: the radio goes there, not back to the old one', async () => {
  const s = await station('fake');
  try {
    s.onAir();
    await until('on the air', () => s.playing);
    s.dial = 7_074_000;
    s.end();
    await until('on the new frequency', () => s.r.a === 7_074_000);
  } finally { s.close(); }
});

test('Fake It: the radio is lost while transmitting: its dial is put back when it is there again', async () => {
  const s = await station('fake');
  try {
    s.onAir();
    await until('on the air', () => s.playing);
    assert.notEqual(s.r.a, DIAL);
    s.r.sock?.destroy();
    s.rig = null;
    s.tx.halt();
    await until('over', () => !s.tx.state().transmitting);
    await sleep(100);
    s.rig = await s.r.connect();
    await s.tx.splitBack(s.rig);
    assert.equal(s.r.a, DIAL);
    const n = s.r.asked.length;
    await s.tx.splitBack(s.rig);
    assert.equal(s.r.asked.length, n, 'only once');
  } finally { s.close(); }
});
