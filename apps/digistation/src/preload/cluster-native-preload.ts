/**
 * File Name cluster-native-preload.ts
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
 * Purpose : Gives DigiStation's own cluster window its API.
 *
 * The native DX cluster window's API (renderer/cluster.ts).
 */
import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('dxc', {
  hello: () => ipcRenderer.invoke('dxn:hello'),
  send: (line: string) => ipcRenderer.invoke('dxn:send', line),
  reconnect: () => ipcRenderer.invoke('dxn:reconnect'),
  tune: (spot: { freqKHz: number; mode?: string; call?: string }) => ipcRenderer.invoke('dxn:tune', spot),
  watchAdd: (w: unknown) => ipcRenderer.invoke('dxn:watch:add', w),
  watchUpdate: (id: string, f: unknown) => ipcRenderer.invoke('dxn:watch:update', id, f),
  watchDelete: (id: string) => ipcRenderer.invoke('dxn:watch:delete', id),
  watchImport: (items: unknown[]) => ipcRenderer.invoke('dxn:watch:import', items),
  watchExport: () => ipcRenderer.invoke('dxn:watch:export'),
  sync: () => ipcRenderer.invoke('dxn:sync'),
  onEvent: (cb: (e: unknown) => void) => { ipcRenderer.on('dxn:event', (_e, ev) => cb(ev)); },
});
