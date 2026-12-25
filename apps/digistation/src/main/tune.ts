/**
 * File Name tune.ts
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
 * Part of : Main process – DX cluster
 * Purpose : Works out the dial and mode for a spot.
 *
 * Click a DX spot, tune the radio: where to put the dial and which mode, from the spot's
 * frequency and mode (as a DX cluster gives them: CW, SSB, FT8, FT4, RTTY, DIGI, FM, AM, or none).
 */
import type { RadioMode } from './rig';
import type { DigiMode } from '../shared/types';
import { modeDef } from '../shared/modes';

/** What to set on the radio for a spot. */
export interface TunePlan {
  /** dial frequency, Hz */
  hz: number;
  /** radio mode, or none to leave the radio's mode alone */
  mode?: RadioMode;
  /** a WSJT-X mode: DigiStation's digital window can switch to it at this dial */
  digi?: DigiMode;
  /** sent as sound on USB or in data mode: the caller sets the mode the user chose for it, and says so in the note */
  data?: 'wsjt' | 'keyboard' | 'sstv';
  /** an RTTY spot (the mark frequency): the caller puts the dial so the mark lands on the RTTY tones */
  rtty?: boolean;
  /** what was done, for the user */
  note: string;
}

/** 60 m channels are USB although they are below 10 MHz. */
const sixtyMetres = (hz: number) => hz >= 5_250_000 && hz <= 5_450_000;

/** Works out the dial and radio mode for a spot; throws when it can't be tuned. */
export function tunePlan(freqKHz: number, spotMode: string): TunePlan {
  const hz = Math.round(freqKHz * 1000);
  if (!(hz >= 100_000 && hz <= 1_300_000_000)) throw new Error(`${freqKHz} kHz is not a frequency a radio can tune`);
  const m = spotMode.trim().toUpperCase();
  const khz = (x: number) => `${(x / 1000).toFixed(1)} kHz`;
  switch (m) {
    case 'CW': return { hz, mode: 'CW', note: `${khz(hz)} CW` };
    case 'SSB': {
      const sb: RadioMode = hz < 10_000_000 && !sixtyMetres(hz) ? 'LSB' : 'USB';
      return { hz, mode: sb, note: `${khz(hz)} ${sb}` };
    }
    case 'FT8': case 'FT4': {
      // The signal is somewhere in the band's FT8/FT4 window: put the dial where WSJT-X does.
      const digi = m as DigiMode;
      const bands = modeDef(digi).bands;
      const best = bands.map(([, d]) => d).filter(d => hz >= d && hz <= d + 3_500)[0];
      const dial = best ?? hz - 1_500;
      return { hz: dial, mode: 'DATA', data: 'wsjt', digi: best ? digi : undefined, note: `${khz(dial)} ${m}` };
    }
    case 'RTTY': return { hz, mode: 'LSB', rtty: true, note: `${khz(hz)} RTTY` };
    case 'DIGI': case 'PSK': case 'PSK31': case 'PSK63': case 'PSK125': case 'PSK250': case 'PSK500': case 'PSK1000': case 'QPSK31': case 'QPSK63': case 'QPSK125': case 'QPSK250': case 'QPSK500': case 'PSK125R': case 'PSK250R': case 'PSK500R': case 'PSK1000R': case 'PSK63F': case 'PSK125C12': case 'PSK250C6': case 'PSK500C2': case 'PSK500C4': case 'PSK800C2': case 'PSK1000C2': case '8PSK125': case '8PSK250': case '8PSK500': case '8PSK1000': case '8PSK125F': case '8PSK125FL': case '8PSK250F': case '8PSK250FL': case '8PSK500F': case '8PSK1000F': case '8PSK1200F': case 'PSK63RC4': case 'PSK63RC5': case 'PSK63RC10': case 'PSK63RC20': case 'PSK63RC32': case 'PSK125RC4': case 'PSK125RC5': case 'PSK125RC10': case 'PSK125RC12': case 'PSK125RC16': case 'PSK250RC2': case 'PSK250RC3': case 'PSK250RC5': case 'PSK250RC6': case 'PSK250RC7': case 'PSK500RC2': case 'PSK500RC3': case 'PSK500RC4': case 'PSK800RC2': case 'PSK1000RC2': case 'OFDM': case 'OFDM500F': case 'OFDM750F': case 'OFDM2000F': case 'OFDM2000': case 'OFDM3500': case 'OLIVIA': case 'CONTESTIA': case 'JTTY': case 'THOR': case 'DOMINO': case 'MT63': case 'THROB': case 'THRB': case 'FSQ': case 'FSQCALL': case 'IFKP': case 'NAVTEX': case 'SITORB': case 'FAX': case 'WEFAX': case 'HELL': case 'SLOWHELL': case 'HELLX5': case 'HELLX9': case 'FSKHELL': case 'HFSK': case 'HELL80': case 'MFSK': return { hz, mode: 'DATA', data: 'keyboard', note: `${khz(hz)} ${m}` };
    case 'SSTV': return { hz, mode: 'DATA', data: 'sstv', note: `${khz(hz)} SSTV` };
    case 'FM': return { hz, mode: 'FM', note: `${khz(hz)} FM` };
    case 'AM': return { hz, mode: 'AM', note: `${khz(hz)} AM` };
    default: return { hz, note: khz(hz) };
  }
}
