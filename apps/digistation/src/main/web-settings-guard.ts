/**
 * File Name web-settings-guard.ts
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
 * Part of : Main process – Web and remote access
 * Purpose : Says which changes of the web interface's settings may not come from the web.
 */
import type { Settings } from '../shared/types';

/**
 * A signed-in web/phone client may change most settings, but not the ones that
 * reach outside the app: the data folder (download/read target), the external
 * programs DigiStation launches (jt9, rigctld) and the TLS certificate/key
 * files. A browser session should not be able to point those at an arbitrary
 * file or binary on the machine. Those fields are forced back to what is
 * currently stored; the desktop Settings screen (local IPC, not this path)
 * still sets them.
 */
export function guardWebSettings(incoming: Settings, current: Settings): Settings {
  const out: Settings = { ...incoming, dataDir: current.dataDir };
  if (incoming.ft8 || current.ft8) out.ft8 = { ...(incoming.ft8 ?? current.ft8)!, jt9Path: current.ft8?.jt9Path };
  if (incoming.rig || current.rig) out.rig = { ...(incoming.rig ?? current.rig)!, rigctldPath: current.rig?.rigctldPath };
  if (incoming.web || current.web) out.web = { ...(incoming.web ?? current.web)!, certPath: current.web?.certPath, keyPath: current.web?.keyPath };
  return out;
}
