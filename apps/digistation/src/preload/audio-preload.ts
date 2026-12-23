/**
 * File Name audio-preload.ts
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
 * Part of : Preload – Bridge between windows and main process
 * Purpose : Gives the hidden audio window its API.
 */
import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('audioBridge', {
  samples: (buf: ArrayBuffer, endMs: number, rate: number) => ipcRenderer.send('audio:samples', buf, endMs, rate),
  mic: (buf: ArrayBuffer, rate: number) => ipcRenderer.send('audio:mic', buf, rate),
  micError: (text: string) => ipcRenderer.send('audio:micerr', text),
  status: (s: unknown) => ipcRenderer.send('audio:status', s),
  devices: (d: unknown) => ipcRenderer.send('audio:devices', d),
  played: (id: number, error?: string) => ipcRenderer.send('audio:played', id, error),
  alarm: (id: number, r: unknown) => ipcRenderer.send('audio:alarm', id, r),
  onCommand: (cb: (c: unknown) => void) => { ipcRenderer.on('audio:cmd', (_e, c) => cb(c)); },
});
