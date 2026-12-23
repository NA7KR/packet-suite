/**
 * File Name blynclight.ts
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
 * Part of : Shared – Used by main process and user interface
 * Purpose : The Blynclight's USB report.
 *
 * Layout as the open-source busylight project (github.com/JnyJny/busylight) has it.
 */
import type { AlarmCmd, LightFlash } from './types';

/** Embrava's USB vendor ids: 0x2C0D, and 0x0E53 on older lights */
export const BLYNC_VENDORS = [0x2c0d, 0x0e53];

const SPEED: Record<LightFlash, number> = { steady: 0, slow: 1, medium: 2, fast: 4 };

/**
 * The Blynclight's output report (after the report id 0), as the open-source busylight project has it:
 * [0, red, blue, green, light, music, volume, 0xFF, 0x22]. light: bit 0 off, bit 2 flash, bits 3-5 speed (1, 2, 4);
 * music: bits 0-3 tune, bit 4 play, bit 5 repeat; volume: bits 0-3, bit 4 mute.
 */
export function blynclightReport(c: AlarmCmd | null): number[] {
  if (!c || !c.on || !c.light) return [0, 0, 0, 0, 0x01, 0, 0x10, 0xff, 0x22];
  const n = parseInt(c.color.slice(1), 16), r = n >> 16 & 255, g = n >> 8 & 255, b = n & 255;
  const sp = SPEED[c.flash] ?? 4;
  const black = !r && !g && !b;
  const light = (black ? 0x01 : 0) | (sp && !black ? 0x04 | sp << 3 : 0);
  const music = c.tune > 0 ? (c.tune - 1 & 0x0f) | 0x10 | 0x20 : 0;
  const vol = c.tune > 0 ? c.lightVolume & 0x0f : 0x10;
  return [0, r, b, g, light, music, vol, 0xff, 0x22];
}
