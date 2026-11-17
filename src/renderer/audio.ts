/*
 * Hidden audio window: captures the radio's audio input at 12 kHz and streams
 * it to the main process. Runs with no user gesture (autoplay policy relaxed
 * for this window only).
 */
interface AudioBridge {
  samples(buf: ArrayBuffer, endMs: number): void;
  status(s: { running: boolean; device?: string; error?: string }): void;
  devices(d: { inputs: { id: string; label: string }[]; outputs: { id: string; label: string }[] }): void;
  onCommand(cb: (c: { cmd: 'start' | 'stop' | 'devices'; label?: string }) => void): void;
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

async function start(label?: string) {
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
    ctx = new AudioContext({ sampleRate: 12000 });
    await ctx.audioWorklet.addModule('capture.worklet.js');
    const src = ctx.createMediaStreamSource(stream);
    const node = new AudioWorkletNode(ctx, 'capture');
    node.port.onmessage = (e: MessageEvent<Float32Array>) => {
      const f = e.data;
      const out = new Int16Array(f.length);
      for (let i = 0; i < f.length; i++) out[i] = Math.max(-32768, Math.min(32767, Math.round(f[i] * 32767)));
      bridge.samples(out.buffer, Date.now());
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

bridge.onCommand(async c => {
  if (c.cmd === 'start') await start(c.label);
  else if (c.cmd === 'stop') { await stop(); bridge.status({ running: false }); }
  else if (c.cmd === 'devices') {
    try { bridge.devices(await listDevices()); } catch { bridge.devices({ inputs: [], outputs: [] }); }
  }
});
