/**
 * File Name cluster-preload.ts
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
 * Purpose : Gives a DXCluster-NG page the one thing it may do: tune the radio.
 *
 * Preload for a DXCluster-NG web console shown in a DigiStation window. The page is the cluster's
 * own (remote) code, so it gets exactly one thing: window.digistation.tune(), which asks
 * DigiStation to tune the radio to a spot. The console shows tune buttons when it sees this.
 */
import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('digistation', {
  version: 1,
  tune: (spot: { freqKHz: number; mode?: string; call?: string }) =>
    ipcRenderer.invoke('dxc:tune', {
      freqKHz: Number(spot?.freqKHz),
      mode: String(spot?.mode ?? '').slice(0, 8),
      call: String(spot?.call ?? '').slice(0, 20),
    }),
});
