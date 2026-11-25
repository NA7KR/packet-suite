/*
 * The mode of a spot: what the comment says (FT8, CW, SSB, …), otherwise the
 * part of the band plan the frequency is in (see bands.ts).
 */
import { BANDS, bandOf, freqIn } from './bands';

export const MODES = ['CW', 'SSB', 'FT8', 'FT4', 'RTTY', 'DIGI', 'FM', 'AM'] as const;
export type Mode = typeof MODES[number] | '';

const WORDS: [RegExp, Mode][] = [
  [/\bFT8\b/i, 'FT8'],
  [/\bFT4\b/i, 'FT4'],
  [/\bCW\b/i, 'CW'],
  [/\b(SSB|USB|LSB)\b/i, 'SSB'],
  [/\b(RTTY|RY)\b/i, 'RTTY'],
  [/\b(PSK\d*|JT65|JT9|JS8|Q65|MSK144|FST4W?|OLIVIA|MFSK\d*|VARA|DIGI|DATA|SSTV|PACTOR|WSPR|FT2)\b/i, 'DIGI'],
  [/\bFM\b/i, 'FM'],
  [/\bAM\b/i, 'AM'],
];

export function spotMode(freq: number, comment = ''): Mode {
  for (const [re, m] of WORDS) if (re.test(comment)) return m;
  const band = bandOf(freq);
  const b = band ? BANDS[band] : undefined;
  if (!b) return '';
  // the narrow digital windows first, then CW, data and SSB
  for (const [k, m] of [['ft8', 'FT8'], ['ft4', 'FT4'], ['cw', 'CW'], ['rtty', 'RTTY'], ['data', 'DIGI'], ['ssb', 'SSB']] as [string, Mode][]) {
    if (b[k] && freqIn(freq, b[k])) return m;
  }
  return '';
}
