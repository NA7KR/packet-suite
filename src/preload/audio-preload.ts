import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('audioBridge', {
  samples: (buf: ArrayBuffer, endMs: number) => ipcRenderer.send('audio:samples', buf, endMs),
  status: (s: unknown) => ipcRenderer.send('audio:status', s),
  devices: (d: unknown) => ipcRenderer.send('audio:devices', d),
  played: (id: number, error?: string) => ipcRenderer.send('audio:played', id, error),
  onCommand: (cb: (c: unknown) => void) => { ipcRenderer.on('audio:cmd', (_e, c) => cb(c)); },
});
