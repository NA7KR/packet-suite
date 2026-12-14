/**
 * File Name audio.ts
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
 * Hidden audio window: captures the radio's audio input at 12 kHz and streams
 * it to the main process. Runs with no user gesture (autoplay policy relaxed
 * for this window only).
 */
interface PlayCmd { cmd: 'play'; id: number; samples: Float32Array; rate: number; startMs: number; label?: string }
interface StreamCmd { cmd: 'stream'; samples: Float32Array; rate: number; label?: string }
interface SpeakCmd { cmd: 'speak'; samples: Float32Array; rate: number; label?: string }
interface MicCmd { cmd: 'micStart'; label?: string; rate: number }
interface AudioBridge {
  samples(buf: ArrayBuffer, endMs: number, rate: number): void;
  mic(buf: ArrayBuffer, rate: number): void;
  micError(text: string): void;
  status(s: { running: boolean; device?: string; error?: string }): void;
  devices(d: { inputs: { id: string; label: string }[]; outputs: { id: string; label: string }[] }): void;
  played(id: number, error?: string): void;
  onCommand(cb: (c: { cmd: 'start' | 'stop' | 'devices' | 'stopPlay' | 'streamStop' | 'micStop' | 'speakStop'; label?: string; rate?: number } | PlayCmd | StreamCmd | SpeakCmd | MicCmd) => void): void;
}
const bridge = (window as unknown as { audioBridge: AudioBridge }).audioBridge;

let ctx: AudioContext | null = null;
let stream: MediaStream | null = null;

async function listDevices() {
  let devs = await navigator.mediaDevices.enumerateDevices();
  if (devs.some(d => d.kind === 'audioinput' && !d.label)) {
    // Labels appear only once we've opened a device.
    const s = await navigator.mediaDevices.getUserMedia({ audio: true });
    s.getTracks().forEach(t => t.stop());
    devs = await navigator.mediaDevices.enumerateDevices();
  }
  const map = (kind: MediaDeviceKind) => devs.filter(d => d.kind === kind).map(d => ({ id: d.deviceId, label: d.label || d.deviceId }));
  return { inputs: map('audioinput'), outputs: map('audiooutput') };
}

async function stop() {
  stream?.getTracks().forEach(t => t.stop());
  stream = null;
  if (ctx) await ctx.close().catch(() => undefined);
  ctx = null;
}

/** the input at `rate` (12 kHz for everything but 9600 Bd packet, which needs 48 kHz) */
async function start(label?: string, rate = 12000) {
  await stop();
  try {
    const { inputs } = await listDevices();
    // Device ids can change between runs; the label (e.g. "USB Audio CODEC") is what we remember.
    const dev = (label && inputs.find(d => d.label === label)) || inputs.find(d => d.id === 'default') || inputs[0];
    if (!dev) throw new Error('No audio input found');
    stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        deviceId: { exact: dev.id },
        echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1,
      },
    });
    ctx = new AudioContext({ sampleRate: rate });
    await ctx.audioWorklet.addModule('capture.worklet.js');
    const src = ctx.createMediaStreamSource(stream);
    const node = new AudioWorkletNode(ctx, 'capture');
    node.port.onmessage = (e: MessageEvent<Float32Array>) => {
      const f = e.data;
      const out = new Int16Array(f.length);
      for (let i = 0; i < f.length; i++) out[i] = Math.max(-32768, Math.min(32767, Math.round(f[i] * 32767)));
      bridge.samples(out.buffer, Date.now(), rate);
    };
    // Keep the graph pulled: route through a silent gain to the output.
    const mute = ctx.createGain();
    mute.gain.value = 0;
    src.connect(node).connect(mute).connect(ctx.destination);
    await ctx.resume();
    bridge.status({ running: true, device: dev.label });
    if (label && dev.label !== label) bridge.status({ running: true, device: dev.label, error: `"${label}" not found; using ${dev.label}` });
  } catch (e) {
    await stop();
    bridge.status({ running: false, error: `Audio input: ${(e as Error).message}` });
  }
}

// ---------------------------------------------------------------- transmit audio

let out: { ctx: AudioContext; label: string; rate: number } | null = null;
let playing: { src: AudioBufferSourceNode; id: number } | null = null;

async function outputCtx(rate: number, label = '') {
  if (out && out.label === label && out.rate === rate && out.ctx.state !== 'closed') return out.ctx;
  if (out) await out.ctx.close().catch(() => undefined);
  const ctx = new AudioContext({ sampleRate: rate, latencyHint: 'playback' });
  if (label) {
    const { outputs } = await listDevices();
    const dev = outputs.find(d => d.label === label);
    if (!dev) throw new Error(`Audio output "${label}" not found`);
    await (ctx as AudioContext & { setSinkId(id: string): Promise<void> }).setSinkId(dev.id);
  }
  out = { ctx, label, rate };
  return ctx;
}

function stopPlay() {
  if (!playing) return;
  const p = playing;
  playing = null;
  try { p.src.stop(); } catch { /* not started */ }
  bridge.played(p.id);
}

async function play(c: PlayCmd) {
  stopPlay();
  try {
    const ctx = await outputCtx(c.rate, c.label);
    await ctx.resume();
    const buf = ctx.createBuffer(1, c.samples.length, c.rate);
    buf.copyToChannel(new Float32Array(c.samples), 0);
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.connect(ctx.destination);
    // Start at the wall-clock moment asked for, allowing for the device's output delay.
    const lead = (c.startMs - Date.now()) / 1000 - (ctx.outputLatency || ctx.baseLatency || 0);
    playing = { src, id: c.id };
    src.onended = () => { if (playing?.id === c.id) { playing = null; bridge.played(c.id); } };
    src.start(ctx.currentTime + Math.max(0, lead));
  } catch (e) {
    playing = null;
    bridge.played(c.id, (e as Error).message);
  }
}

/*
 * Streaming (RTTY): chunks go out back to back, each scheduled exactly where the last one ends in
 * the same output context, so there is no gap or click between them.
 */
let streamEnd = 0;
let streamSrcs: AudioBufferSourceNode[] = [];
async function streamChunk(c: StreamCmd) {
  try {
    const ctx = await outputCtx(c.rate, c.label);
    await ctx.resume();
    const buf = ctx.createBuffer(1, c.samples.length, c.rate);
    buf.copyToChannel(new Float32Array(c.samples), 0);
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.connect(ctx.destination);
    // a new stream (or one that ran dry) starts a little ahead, so the first chunk isn't cut
    if (streamEnd < ctx.currentTime + 0.01) streamEnd = ctx.currentTime + 0.1;
    src.start(streamEnd);
    streamEnd += buf.duration;
    streamSrcs.push(src);
    src.onended = () => { streamSrcs = streamSrcs.filter(x => x !== src); };
  } catch { /* the next chunk tries again */ }
}
function streamStop() {
  for (const s of streamSrcs) { try { s.stop(); } catch { /* not started */ } }
  streamSrcs = [];
  streamEnd = 0;
}

// ---------------------------------------------------------------- FreeDV: a microphone and a speaker, apart from the radio

let mic: { ctx: AudioContext; stream: MediaStream } | null = null;
async function micStop() {
  if (!mic) return;
  const m = mic;
  mic = null;
  m.stream.getTracks().forEach(t => t.stop());
  await m.ctx.close().catch(() => undefined);
}
async function micStart(c: MicCmd) {
  await micStop();
  try {
    const { inputs } = await listDevices();
    const dev = (c.label && inputs.find(d => d.label === c.label)) || inputs.find(d => d.id === 'default') || inputs[0];
    if (!dev) throw new Error('No microphone found');
    // voice: the browser's echo and noise processing stays off, as for the radio input
    const s = await navigator.mediaDevices.getUserMedia({ audio: { deviceId: { exact: dev.id }, echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 } });
    const ctx = new AudioContext({ sampleRate: c.rate });
    await ctx.audioWorklet.addModule('capture.worklet.js');
    const node = new AudioWorkletNode(ctx, 'capture');
    node.port.onmessage = (e: MessageEvent<Float32Array>) => {
      const f = e.data, o = new Int16Array(f.length);
      for (let i = 0; i < f.length; i++) o[i] = Math.max(-32768, Math.min(32767, Math.round(f[i] * 32767)));
      bridge.mic(o.buffer, c.rate);
    };
    const mute = ctx.createGain();
    mute.gain.value = 0;
    ctx.createMediaStreamSource(s).connect(node).connect(mute).connect(ctx.destination);
    await ctx.resume();
    mic = { ctx, stream: s };
  } catch (e) {
    bridge.micError(`Microphone: ${(e as Error).message}`);
  }
}

let spk: { ctx: AudioContext; label: string; rate: number; end: number; srcs: AudioBufferSourceNode[] } | null = null;
async function speak(c: SpeakCmd) {
  try {
    const label = c.label ?? '';
    if (!spk || spk.label !== label || spk.rate !== c.rate || spk.ctx.state === 'closed') {
      if (spk) await spk.ctx.close().catch(() => undefined);
      const ctx = new AudioContext({ sampleRate: c.rate, latencyHint: 'playback' });
      if (label) {
        const { outputs } = await listDevices();
        const dev = outputs.find(d => d.label === label);
        if (dev) await (ctx as AudioContext & { setSinkId(id: string): Promise<void> }).setSinkId(dev.id);
      }
      spk = { ctx, label, rate: c.rate, end: 0, srcs: [] };
    }
    const sp = spk;
    await sp.ctx.resume();
    const buf = sp.ctx.createBuffer(1, c.samples.length, c.rate);
    buf.copyToChannel(new Float32Array(c.samples), 0);
    const src = sp.ctx.createBufferSource();
    src.buffer = buf;
    src.connect(sp.ctx.destination);
    // the decoder's output comes in bursts: start a quarter second ahead so it plays smoothly
    if (sp.end < sp.ctx.currentTime + 0.02) sp.end = sp.ctx.currentTime + 0.25;
    src.start(sp.end);
    sp.end += buf.duration;
    sp.srcs.push(src);
    src.onended = () => { sp.srcs = sp.srcs.filter(x => x !== src); };
  } catch { /* the next chunk tries again */ }
}
function speakStop() {
  if (!spk) return;
  for (const s of spk.srcs) { try { s.stop(); } catch { /* not started */ } }
  spk.srcs = [];
  spk.end = 0;
}

bridge.onCommand(async c => {
  if (c.cmd === 'micStart') { await micStart(c); return; }
  if (c.cmd === 'micStop') { await micStop(); return; }
  if (c.cmd === 'speak') { await speak(c); return; }
  if (c.cmd === 'speakStop') { speakStop(); return; }
  if (c.cmd === 'play') { await play(c); return; }
  if (c.cmd === 'stream') { await streamChunk(c); return; }
  if (c.cmd === 'streamStop') { streamStop(); return; }
  if (c.cmd === 'stopPlay') { stopPlay(); return; }
  if (c.cmd === 'start') await start(c.label, c.rate);
  else if (c.cmd === 'stop') { await stop(); bridge.status({ running: false }); }
  else if (c.cmd === 'devices') {
    try { bridge.devices(await listDevices()); } catch { bridge.devices({ inputs: [], outputs: [] }); }
  }
});
