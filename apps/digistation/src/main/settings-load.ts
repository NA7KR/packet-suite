/**
 * File Name settings-load.ts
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
 * Part of : Main process – Start and settings
 * Purpose : Parses settings.json over the defaults and says whether it was damaged.
 */
/**
 * Parse the settings file over the defaults. `corrupt` is true only when there
 * was text that would not parse as JSON — the caller then keeps a copy of the
 * bad file instead of overwriting it on the next save. An empty string (no file
 * yet) is not corrupt: the defaults are used quietly.
 */
export function parseSettings<T>(raw: string, defaults: T): { settings: T; corrupt: boolean } {
  const text = raw.replace(/^\uFEFF/, '').trim();
  if (!text) return { settings: defaults, corrupt: false };
  try {
    return { settings: { ...defaults, ...JSON.parse(text) }, corrupt: false };
  } catch {
    return { settings: defaults, corrupt: true };
  }
}
