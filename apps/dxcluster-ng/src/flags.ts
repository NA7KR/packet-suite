/**
 * File Name flags.ts
 * NA7KR Packet Suite - DXCluster-NG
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
 * Part of : Spots
 * Purpose : Which flag belongs to which country.
 *
 * Flag for each DXCC entity, keyed by cty.dat's primary prefix (it stays the
 * same when AD1C renames an entity). Values are flag-icons names (ISO 3166-1
 * alpha-2, plus gb-eng/gb-sct/gb-wls/gb-nir, sh-ac/sh-hl/sh-ta, ic, xk, un);
 * the SVGs are in web/flags/<code>.svg. Islands and other DXCC entities
 * without a flag of their own get the flag of the country they belong to.
 * Entities with no fitting flag (SMOM, Spratly, Scarborough) are left out.
 */
const FLAGS: Record<string, string> = {
  '3A': 'mc', '3B6': 'mu', '3B8': 'mu', '3B9': 'mu', '3C': 'gq', '3C0': 'gq', '3D2': 'fj', '3D2/C': 'fj', '3D2/R': 'fj',
  '3DA': 'sz', '3V': 'tn', '3W': 'vn', '3X': 'gn', '3Y/B': 'bv', '3Y/P': 'no', '4J': 'az', '4L': 'ge', '4O': 'me',
  '4S': 'lk', '4U1I': 'un', '4U1U': 'un', '4U1V': 'un', '4W': 'tl', '4X': 'il', '5A': 'ly', '5B': 'cy', '5H': 'tz',
  '5N': 'ng', '5R': 'mg', '5T': 'mr', '5U': 'ne', '5V': 'tg', '5W': 'ws', '5X': 'ug', '5Z': 'ke', '6W': 'sn', '6Y': 'jm',
  '7O': 'ye', '7P': 'ls', '7Q': 'mw', '7X': 'dz', '8P': 'bb', '8Q': 'mv', '8R': 'gy', '9A': 'hr', '9G': 'gh', '9H': 'mt',
  '9J': 'zm', '9K': 'kw', '9L': 'sl', '9M2': 'my', '9M6': 'my', '9N': 'np', '9Q': 'cd', '9U': 'bi', '9V': 'sg', '9X': 'rw',
  '9Y': 'tt', 'A2': 'bw', 'A3': 'to', 'A4': 'om', 'A5': 'bt', 'A6': 'ae', 'A7': 'qa', 'A9': 'bh', 'AP': 'pk', 'BV': 'tw',
  'BV9P': 'tw', 'BY': 'cn', 'C2': 'nr', 'C3': 'ad', 'C5': 'gm', 'C6': 'bs', 'C9': 'mz', 'CE': 'cl', 'CE0X': 'cl',
  'CE0Y': 'cl', 'CE0Z': 'cl', 'CE9': 'aq', 'CM': 'cu', 'CN': 'ma', 'CP': 'bo', 'CT': 'pt', 'CT3': 'pt', 'CU': 'pt',
  'CX': 'uy', 'CY0': 'ca', 'CY9': 'ca', 'D2': 'ao', 'D4': 'cv', 'D6': 'km', 'DL': 'de', 'DU': 'ph', 'E3': 'er', 'E4': 'ps',
  'E5/N': 'ck', 'E5/S': 'ck', 'E6': 'nu', 'E7': 'ba', 'EA': 'es', 'EA6': 'es', 'EA8': 'ic', 'EA9': 'es', 'EI': 'ie',
  'EK': 'am', 'EL': 'lr', 'EP': 'ir', 'ER': 'md', 'ES': 'ee', 'ET': 'et', 'EU': 'by', 'EX': 'kg', 'EY': 'tj', 'EZ': 'tm',
  'F': 'fr', 'FG': 'gp', 'FH': 'yt', 'FJ': 'bl', 'FK': 'nc', 'FK/C': 'nc', 'FM': 'mq', 'FO': 'pf', 'FO/A': 'pf',
  'FO/C': 'fr', 'FO/M': 'pf', 'FP': 'pm', 'FR': 're', 'FS': 'mf', 'FT/G': 'tf', 'FT/J': 'tf', 'FT/T': 'tf', 'FT/W': 'tf',
  'FT/X': 'tf', 'FT/Z': 'tf', 'FW': 'wf', 'FY': 'gf', 'G': 'gb-eng', 'GD': 'im', 'GI': 'gb-nir', 'GJ': 'je', 'GM': 'gb-sct',
  'GM/S': 'gb-sct', 'GU': 'gg', 'GW': 'gb-wls', 'H4': 'sb', 'H40': 'sb', 'HA': 'hu', 'HB': 'ch', 'HB0': 'li', 'HC': 'ec',
  'HC8': 'ec', 'HH': 'ht', 'HI': 'do', 'HK': 'co', 'HK0/A': 'co', 'HK0/M': 'co', 'HL': 'kr', 'HP': 'pa', 'HR': 'hn',
  'HS': 'th', 'HV': 'va', 'HZ': 'sa', 'I': 'it', 'IG9': 'it', 'IS': 'it', 'IT9': 'it', 'J2': 'dj', 'J3': 'gd', 'J5': 'gw',
  'J6': 'lc', 'J7': 'dm', 'J8': 'vc', 'JA': 'jp', 'JD/M': 'jp', 'JD/O': 'jp', 'JT': 'mn', 'JW': 'sj', 'JW/B': 'sj',
  'JX': 'sj', 'JY': 'jo', 'K': 'us', 'KG4': 'us', 'KH0': 'mp', 'KH1': 'um', 'KH2': 'gu', 'KH3': 'um', 'KH4': 'um',
  'KH5': 'um', 'KH6': 'us', 'KH7K': 'us', 'KH8': 'as', 'KH8/S': 'as', 'KH9': 'um', 'KL': 'us', 'KP1': 'um', 'KP2': 'vi',
  'KP4': 'pr', 'KP5': 'pr', 'LA': 'no', 'LU': 'ar', 'LX': 'lu', 'LY': 'lt', 'LZ': 'bg', 'OA': 'pe', 'OD': 'lb', 'OE': 'at',
  'OH': 'fi', 'OH0': 'ax', 'OJ0': 'ax', 'OK': 'cz', 'OM': 'sk', 'ON': 'be', 'OX': 'gl', 'OY': 'fo', 'OZ': 'dk', 'P2': 'pg',
  'P4': 'aw', 'P5': 'kp', 'PA': 'nl', 'PJ2': 'cw', 'PJ4': 'bq', 'PJ5': 'bq', 'PJ7': 'sx', 'PY': 'br', 'PY0F': 'br',
  'PY0S': 'br', 'PY0T': 'br', 'PZ': 'sr', 'R1FJ': 'ru', 'S0': 'eh', 'S2': 'bd', 'S5': 'si', 'S7': 'sc', 'S9': 'st',
  'SM': 'se', 'SP': 'pl', 'ST': 'sd', 'SU': 'eg', 'SV': 'gr', 'SV/A': 'gr', 'SV5': 'gr', 'SV9': 'gr', 'T2': 'tv',
  'T30': 'ki', 'T31': 'ki', 'T32': 'ki', 'T33': 'ki', 'T5': 'so', 'T7': 'sm', 'T8': 'pw', 'TA': 'tr', 'TA1': 'tr',
  'TF': 'is', 'TG': 'gt', 'TI': 'cr', 'TI9': 'cr', 'TJ': 'cm', 'TK': 'fr', 'TL': 'cf', 'TN': 'cg', 'TR': 'ga', 'TT': 'td',
  'TU': 'ci', 'TY': 'bj', 'TZ': 'ml', 'UA': 'ru', 'UA2': 'ru', 'UA9': 'ru', 'UK': 'uz', 'UN': 'kz', 'UR': 'ua', 'V2': 'ag',
  'V3': 'bz', 'V4': 'kn', 'V5': 'na', 'V6': 'fm', 'V7': 'mh', 'V8': 'bn', 'VE': 'ca', 'VK': 'au', 'VK0H': 'hm',
  'VK0M': 'au', 'VK9C': 'cc', 'VK9L': 'au', 'VK9M': 'au', 'VK9N': 'nf', 'VK9W': 'au', 'VK9X': 'cx', 'VP2E': 'ai',
  'VP2M': 'ms', 'VP2V': 'vg', 'VP5': 'tc', 'VP6': 'pn', 'VP6/D': 'pn', 'VP8': 'fk', 'VP8/G': 'gs', 'VP8/H': 'aq',
  'VP8/O': 'aq', 'VP8/S': 'gs', 'VP9': 'bm', 'VQ9': 'io', 'VR': 'hk', 'VU': 'in', 'VU4': 'in', 'VU7': 'in', 'XE': 'mx',
  'XF4': 'mx', 'XT': 'bf', 'XU': 'kh', 'XW': 'la', 'XX9': 'mo', 'XZ': 'mm', 'YA': 'af', 'YB': 'id', 'YI': 'iq', 'YJ': 'vu',
  'YK': 'sy', 'YL': 'lv', 'YN': 'ni', 'YO': 'ro', 'YS': 'sv', 'YU': 'rs', 'YV': 've', 'YV0': 've', 'Z2': 'zw', 'Z3': 'mk',
  'Z6': 'xk', 'Z8': 'ss', 'ZA': 'al', 'ZB': 'gi', 'ZC4': 'gb', 'ZD7': 'sh-hl', 'ZD8': 'sh-ac', 'ZD9': 'sh-ta', 'ZF': 'ky',
  'ZK3': 'tk', 'ZL': 'nz', 'ZL7': 'nz', 'ZL8': 'nz', 'ZL9': 'nz', 'ZP': 'py', 'ZS': 'za', 'ZS8': 'za',
};

/** Flag name for an entity's primary prefix, or '' when it has none. */
export function flagOf(prefix: string | undefined): string {
  return prefix ? FLAGS[prefix.toUpperCase()] ?? '' : '';
}

export const FLAG_CODES = [...new Set(Object.values(FLAGS))].sort();
