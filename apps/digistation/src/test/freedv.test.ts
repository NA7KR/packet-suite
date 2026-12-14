import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { FreeDvRx, FreeDvStation, FreeDvTx, Resampler, findTools, missingTools, type Spawn } from '../main/freedv';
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
  const t = findTools({ codec2Dir: '/c2', radeDir: '/rade' }, p => have.has(p), true);
  assert.equal(t.freedv_rx, path.join('/c2', 'build/src', 'freedv_rx.exe'));
  assert.deepEqual(missingTools('700D', t), []);
  assert.deepEqual(missingTools('RADE', t), ['rade_tx_iq', 'lpcnet_demo']);
  assert.deepEqual(findTools({}, () => true, false), {});
});

// ---------------------------------------------------------------- stand-in tools

/** fake codec2 tools: freedv_rx passes audio through and reports sync; freedv_tx passes audio through */
const FAKE = `
const tool = process.argv[2];
if (tool === 'freedv_rx') { let n = 0; process.stdin.on('data', d => { process.stdout.write(d); if (++n % 2 === 1) process.stderr.write('frame: ' + n + '  sync: 1  nin: 1280 snr: 12.50 dB  bit errors: 0\\n'); }); }
else process.stdin.pipe(process.stdout);
process.stdin.on('end', () => setTimeout(() => process.exit(0), 50));
`;

function standIns() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fdv-'));
  const exe = process.platform === 'win32' ? '.exe' : '';
  for (const t of ['freedv_rx', 'freedv_tx']) fs.writeFileSync(path.join(dir, t + exe), '');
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

async function roundTrip(mode: FreeDvMode, tools: ReturnType<typeof findTools>) {
  const rate = mode.startsWith('RADE') ? 16000 : 8000;
  const tx = new FreeDvTx(mode, tools, 0.5);
  const modem: Float32Array[] = [];
  tx.on('modem', (m: Float32Array) => modem.push(m));
  const v = voice(rate, 6);
  for (let i = 0; i < v.length; i += 1600) tx.push(v.subarray(i, i + 1600), rate);
  await tx.end();
  const all = Float32Array.from(modem.flatMap(m => [...m]));
  // through the sound card at 12 kHz, with a little noise, then the receiver
  const up = new Resampler(8000, 12000).push(all, 32767);
  const rx = new FreeDvRx(mode, tools);
  let speech = 0, synced = false, snr = NaN;
  rx.on('speech', (s: Int16Array) => { speech += s.length; });
  rx.on('sync', (x: { sync: boolean; snr?: number }) => { if (x.sync) { synced = true; snr = x.snr ?? NaN; } });
  const noisy = Int16Array.from(up, x => Math.round(x + (Math.random() - 0.5) * 300));
  for (let i = 0; i < noisy.length; i += 1200) rx.push(noisy.subarray(i, i + 1200), 12000);
  rx.push(new Int16Array(12000 * 2), 12000);
  await until(() => synced && speech > rate * 3, 30000).catch(() => undefined);
  rx.close();
  return { secs: all.length / 8000, peak: all.reduce((a, b) => Math.max(a, Math.abs(b)), 0), synced, snr, speech: speech / rate };
}

const C2 = process.env.FREEDV_CODEC2, RD = process.env.FREEDV_RADE;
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
