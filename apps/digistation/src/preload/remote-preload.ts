/**
 * File Name remote-preload.ts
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
 * Purpose : Gives the window with the phone connections its API.
 *
 * The window that holds the direct connections to phones (main/remote.ts): messages to and from the main process only.
 */
import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('station', {
  intro: (m: object) => ipcRenderer.send('remote:intro', m),
  state: (id: number, s: string) => ipcRenderer.send('remote:state', id, s),
  heard: (id: number, text: string) => ipcRenderer.send('remote:heard', id, text),
  onNew: (f: (id: number, stun: string[]) => void) => { ipcRenderer.on('remote:new', (_e, id, stun) => f(id, stun)); },
  onIntro: (f: (m: object) => void) => { ipcRenderer.on('remote:intro', (_e, m) => f(m)); },
  onDrop: (f: (id: number) => void) => { ipcRenderer.on('remote:drop', (_e, id) => f(id)); },
  onSend: (f: (m: object) => void) => { ipcRenderer.on('remote:send', (_e, m) => f(m)); },
});
