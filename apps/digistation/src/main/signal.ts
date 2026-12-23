/**
 * File Name signal.ts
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
 * Part of : Main process – Keyboard modes
 * Purpose : Where the keyboard screen's signal lies in the audio.
 *
 * Where the keyboard screen's signal is in the audio, and how wide it is, with its mode, speed and frequency as set:
 * for checking what goes on the air against the country's bands (shared/bandplan.ts).
 */
import { DOMINO_BW_HZ, FSQ_BW_HZ, HELL_WIDTH_HZ, IFKP_BW_HZ, MFSK_BW_HZ, THOR_BW_HZ, THROB_BW_HZ, modeHzKey, type RttySettings } from '../shared/types';
import type { AudioSignal } from '../shared/bandplan';
import { RTTY_DEFAULTS } from './rttyengine';
import { isPskMode, pskHalfWidth } from './psk';
import { CONTESTIA_DEFAULT, OLIVIA_DEFAULT, oliviaShape } from './olivia';
import { MT63_DEFAULT, mt63Shape } from './mt63';

/** Where the keyboard screen's signal lies in the audio, and how wide it is. */
export function keyboardSignal(rs: RttySettings): AudioSignal {
  const s = { ...RTTY_DEFAULTS, ...rs }, mode = s.mode ?? 'RTTY';
  // SSTV: from the sync tone (1200 Hz) to white (2300 Hz), and a little each side
  if (mode === 'SSTV') return { mid: 1750, width: 1200 };
  const key = modeHzKey(mode);
  const mid = (key && Number(s[key])) || (mode === 'WEFAX' ? 1900 : mode === 'NAVTEX' || mode === 'HELL' ? 1000 : mode === 'CW' ? 700 : 1500);
  return { mid, width: width() };

  /** The mode's bandwidth in Hz. */
  function width(): number {
    if (isPskMode(mode)) return 2 * pskHalfWidth(mode);
    switch (mode) {
      case 'RTTY': return s.shift + 2 * s.baud;
      case 'OLIVIA': return oliviaShape(s.oliviaPreset ?? OLIVIA_DEFAULT).bw;
      case 'CONTESTIA': return oliviaShape(s.contestiaPreset ?? CONTESTIA_DEFAULT, true).bw;
      case 'THOR': return THOR_BW_HZ[s.thorSpeed ?? ''] ?? 281;
      case 'DOMINO': return DOMINO_BW_HZ[s.dominoSpeed ?? ''] ?? 194;
      case 'MT63': return mt63Shape(s.mt63Speed ?? MT63_DEFAULT).bw;
      case 'THROB': return THROB_BW_HZ[s.throbSpeed ?? ''] ?? 72;
      case 'FSQ': return FSQ_BW_HZ;
      case 'IFKP': return IFKP_BW_HZ;
      case 'HELL': return HELL_WIDTH_HZ[s.hellMode ?? ''] ?? 295;
      case 'MFSK': return MFSK_BW_HZ[s.mfskSpeed ?? ''] ?? 250;
      case 'CW': return 100;
      case 'JTTY': return 125;
      case 'WEFAX': return 800;
      case 'NAVTEX': return 370;
      default: return 500;
    }
  }
}
