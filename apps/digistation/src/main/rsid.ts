/**
 * File Name rsid.ts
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
 * Purpose : RSID: names the mode at the start of a transmission.
 *
 * RSID, fldigi's mode ID (Reed-Solomon ID): 15 tones, 10.8 Hz apart and 93 ms each, sent at the start of a
 * transmission on the signal's own frequency, that name the mode. A receiver that hears one knows the mode
 * and the frequency, so it can switch to it. Written out from fldigi's src/rsid/rsid.cxx and rsid_defs.cxx:
 * the same codes (fldigi's table), the same coding (a Reed-Solomon code over 4-bit symbols), and the same
 * search (an FFT every half symbol, the strongest of 16 tones per bin, matched against every code allowing
 * one wrong symbol). Codes above the first table are sent as ESCAPE, a gap, then the code from the second.
 *
 * It is the first of the detectors (see Detector): each one hears all the audio, whatever mode the screen is
 * in, and says what it found and where. RSID finds every fldigi mode that sends one, including ones we do
 * not have (packet, SSTV, …): those are named but cannot be switched to.
 */
import type { Detection, KeyboardMode, RttySettings } from '../shared/types';

export const RSID_RATE = 11025;
const FFT_SIZE = 1024;            // tones and bins up to here
const ARRAY_SIZE = FFT_SIZE * 2;  // FFT length (2 symbols): bins 5.38 Hz, tones 2 bins apart
const HOP = 512;                  // half a symbol
const NSYMBOLS = 15;
const NTIMES = NSYMBOLS * 2;
const SYMLEN_S = 1024 / RSID_RATE;
const TONE_HZ = RSID_RATE / 1024;
/** wrong symbols allowed in a match (fldigi's RSID_ERRORS "medium", its default) */
const MAX_ERRORS = 1;
/** resampling filter: taps either side */
const TAPS = 16;

/** A detector hears the receive audio and says what it found. RSID is the first; others (SSTV's VIS code,
 *  packet, a signal's shape) can be added the same way. */
export interface Detector {
  push(samples: Int16Array | Float32Array): Detection[];
  reset(): void;
}

/** One fldigi RSID: its code and fldigi's name, what we call it, and (if we have it) the mode and settings it
 *  switches to; `ext` marks codes from fldigi's second table (sent after ESCAPE). */
export interface RsidEntry { code: number; tag: string; label: string; ext?: boolean; mode?: KeyboardMode; set?: Partial<RttySettings> }

const E = (code: number, tag: string, label: string, mode?: KeyboardMode, set?: Partial<RttySettings>): RsidEntry => ({ code, tag, label, mode, set });
const X = (code: number, tag: string, label: string, mode?: KeyboardMode, set?: Partial<RttySettings>): RsidEntry => ({ code, tag, label, ext: true, mode, set });
const olivia = (t: number, b: number, code: number, have: boolean) => E(code, `OLIVIA_${t}_${b}`, `Olivia ${t}/${b}`, have ? 'OLIVIA' : undefined, have ? { oliviaPreset: `${t}/${b}` } : undefined);
const contestia = (t: number, b: number, code: number, have: boolean) => E(code, `CONTESTIA_${t}_${b}`, `Contestia ${t}/${b}`, have ? 'CONTESTIA' : undefined, have ? { contestiaPreset: `${t}/${b}` } : undefined);

export const RSID_ESCAPE = 6;
export const RSID_EOT = 263;

/** fldigi's first table (rsid_defs.cxx RSID_LIST), in its order */
export const RSID_TABLE_1: RsidEntry[] = [
  E(263, 'EOT', 'end of transmission'),
  E(1, 'BPSK31', 'PSK31', 'PSK31'), E(110, 'QPSK31', 'QPSK31', 'QPSK31'), E(2, 'BPSK63', 'PSK63', 'PSK63'), E(3, 'QPSK63', 'QPSK63', 'QPSK63'),
  E(4, 'BPSK125', 'PSK125', 'PSK125'), E(5, 'QPSK125', 'QPSK125', 'QPSK125'), E(126, 'BPSK250', 'PSK250', 'PSK250'), E(127, 'QPSK250', 'QPSK250', 'QPSK250'),
  E(173, 'BPSK500', 'PSK500', 'PSK500'),
  E(183, 'PSK125R', 'PSK125R', 'PSK125R'), E(186, 'PSK250R', 'PSK250R', 'PSK250R'), E(187, 'PSK500R', 'PSK500R', 'PSK500R'),
  E(7, 'PSKFEC31', 'PSK-FEC31'), E(8, 'PSK10', 'PSK10'),
  E(9, 'MT63_500_LG', 'MT63-500 long', 'MT63', { mt63Speed: 'MT63-500L' }), E(10, 'MT63_500_ST', 'MT63-500 short', 'MT63', { mt63Speed: 'MT63-500S' }), E(11, 'MT63_500_VST', 'MT63-500 very short'),
  E(12, 'MT63_1000_LG', 'MT63-1000 long', 'MT63', { mt63Speed: 'MT63-1KL' }), E(13, 'MT63_1000_ST', 'MT63-1000 short', 'MT63', { mt63Speed: 'MT63-1KS' }), E(14, 'MT63_1000_VST', 'MT63-1000 very short'),
  E(15, 'MT63_2000_LG', 'MT63-2000 long', 'MT63', { mt63Speed: 'MT63-2KL' }), E(17, 'MT63_2000_ST', 'MT63-2000 short', 'MT63', { mt63Speed: 'MT63-2KS' }), E(18, 'MT63_2000_VST', 'MT63-2000 very short'),
  E(19, 'PSKAM10', 'PSKAM10'), E(20, 'PSKAM31', 'PSKAM31'), E(21, 'PSKAM50', 'PSKAM50'),
  E(22, 'PSK63F', 'PSK63F', 'PSK63F'), E(23, 'PSK220F', 'PSK220F'),
  E(24, 'CHIP64', 'Chip64'), E(25, 'CHIP128', 'Chip128'),
  E(26, 'CW', 'CW', 'CW'),
  E(27, 'CCW_OOK_12', 'CCW OOK 12'), E(28, 'CCW_OOK_24', 'CCW OOK 24'), E(29, 'CCW_OOK_48', 'CCW OOK 48'),
  E(30, 'CCW_FSK_12', 'CCW FSK 12'), E(31, 'CCW_FSK_24', 'CCW FSK 24'), E(33, 'CCW_FSK_48', 'CCW FSK 48'),
  E(34, 'PACTOR1_FEC', 'Pactor I FEC'),
  E(113, 'PACKET_110', 'Packet 110 Bd'), E(35, 'PACKET_300', 'Packet 300 Bd'), E(36, 'PACKET_1200', 'Packet 1200 Bd'),
  E(37, 'RTTY_ASCII_7', 'RTTY ASCII 7 bits, 100 Bd 850 Hz', 'RTTY', { baud: 100, shift: 850, rttyBits: 7 }),
  E(38, 'RTTY_ASCII_8', 'RTTY ASCII 8 bits, 100 Bd 850 Hz', 'RTTY', { baud: 100, shift: 850, rttyBits: 8 }),
  E(39, 'RTTY_45', 'RTTY 45.45 Bd 170 Hz', 'RTTY', { baud: 45.45, shift: 170, rttyBits: 5 }),
  E(40, 'RTTY_50', 'RTTY 50 Bd 170 Hz', 'RTTY', { baud: 50, shift: 170, rttyBits: 5 }),
  E(41, 'RTTY_75', 'RTTY 75 Bd 850 Hz', 'RTTY', { baud: 75, shift: 850, rttyBits: 5 }),
  E(42, 'AMTOR_FEC', 'AMTOR FEC'),
  E(43, 'THROB_1', 'Throb 1', 'THROB', { throbSpeed: 'THROB1' }), E(44, 'THROB_2', 'Throb 2', 'THROB', { throbSpeed: 'THROB2' }), E(45, 'THROB_4', 'Throb 4', 'THROB', { throbSpeed: 'THROB4' }),
  E(46, 'THROBX_1', 'ThrobX 1', 'THROB', { throbSpeed: 'THROBX1' }), E(47, 'THROBX_2', 'ThrobX 2', 'THROB', { throbSpeed: 'THROBX2' }), E(146, 'THROBX_4', 'ThrobX 4', 'THROB', { throbSpeed: 'THROBX4' }),
  contestia(4, 125, 204, true), contestia(4, 250, 55, true), contestia(4, 500, 54, false), contestia(4, 1000, 255, false), contestia(4, 2000, 254, false),
  contestia(8, 125, 169, false), contestia(8, 250, 49, true), contestia(8, 500, 52, true), contestia(8, 1000, 117, false), contestia(8, 2000, 247, false),
  contestia(16, 250, 275, false), contestia(16, 500, 50, true), contestia(16, 1000, 53, true), contestia(16, 2000, 259, false),
  contestia(32, 1000, 51, true), contestia(32, 2000, 201, false),
  contestia(64, 500, 194, false), contestia(64, 1000, 193, false), contestia(64, 2000, 191, false),
  E(56, 'VOICE', 'voice'),
  E(60, 'MFSK8', 'MFSK8', 'MFSK', { mfskSpeed: 'MFSK8' }), E(57, 'MFSK16', 'MFSK16', 'MFSK', { mfskSpeed: 'MFSK16' }), E(147, 'MFSK32', 'MFSK32', 'MFSK', { mfskSpeed: 'MFSK32' }),
  E(148, 'MFSK11', 'MFSK11', 'MFSK', { mfskSpeed: 'MFSK11' }), E(152, 'MFSK22', 'MFSK22', 'MFSK', { mfskSpeed: 'MFSK22' }),
  E(61, 'RTTYM_8_250', 'RTTYM 8/250'), E(62, 'RTTYM_16_500', 'RTTYM 16/500'), E(63, 'RTTYM_32_1000', 'RTTYM 32/1000'), E(65, 'RTTYM_8_500', 'RTTYM 8/500'),
  E(66, 'RTTYM_16_1000', 'RTTYM 16/1000'), E(67, 'RTTYM_4_500', 'RTTYM 4/500'), E(68, 'RTTYM_4_250', 'RTTYM 4/250'), E(119, 'RTTYM_8_1000', 'RTTYM 8/1000'), E(170, 'RTTYM_8_125', 'RTTYM 8/125'),
  olivia(4, 125, 203, false), olivia(4, 250, 75, false), olivia(4, 500, 74, false), olivia(4, 1000, 229, false), olivia(4, 2000, 238, false),
  olivia(8, 125, 163, false), olivia(8, 250, 69, true), olivia(8, 500, 72, true), olivia(8, 1000, 116, false), olivia(8, 2000, 214, false),
  olivia(16, 500, 70, true), olivia(16, 1000, 73, true), olivia(16, 2000, 234, false),
  olivia(32, 1000, 71, true), olivia(32, 2000, 221, false),
  olivia(64, 2000, 211, false),
  E(76, 'PAX', 'PAX'), E(77, 'PAX2', 'PAX2'), E(78, 'DOMINOF', 'DominoF'), E(79, 'FAX', 'fax'), E(81, 'SSTV', 'SSTV', 'SSTV'),
  E(84, 'DOMINOEX_4', 'DominoEX 4', 'DOMINO', { dominoSpeed: 'DOM4' }), E(85, 'DOMINOEX_5', 'DominoEX 5', 'DOMINO', { dominoSpeed: 'DOM5' }),
  E(86, 'DOMINOEX_8', 'DominoEX 8', 'DOMINO', { dominoSpeed: 'DOM8' }), E(87, 'DOMINOEX_11', 'DominoEX 11', 'DOMINO', { dominoSpeed: 'DOM11' }),
  E(88, 'DOMINOEX_16', 'DominoEX 16', 'DOMINO', { dominoSpeed: 'DOM16' }), E(90, 'DOMINOEX_22', 'DominoEX 22', 'DOMINO', { dominoSpeed: 'DOM22' }),
  E(92, 'DOMINOEX_4_FEC', 'DominoEX 4 FEC'), E(93, 'DOMINOEX_5_FEC', 'DominoEX 5 FEC'), E(97, 'DOMINOEX_8_FEC', 'DominoEX 8 FEC'),
  E(98, 'DOMINOEX_11_FEC', 'DominoEX 11 FEC'), E(99, 'DOMINOEX_16_FEC', 'DominoEX 16 FEC'), E(101, 'DOMINOEX_22_FEC', 'DominoEX 22 FEC'),
  E(104, 'FELD_HELL', 'Feld Hell', 'HELL', { hellMode: 'FELDHELL' }), E(105, 'PSK_HELL', 'PSK Hell'), E(106, 'HELL_80', 'Hell 80', 'HELL', { hellMode: 'HELL80' }),
  E(107, 'FM_HELL_105', 'FSK Hell 105', 'HELL', { hellMode: 'FSKH105' }), E(108, 'FM_HELL_245', 'FSK Hell 245', 'HELL', { hellMode: 'FSKH245' }),
  E(114, 'MODE_141A', 'MIL-STD-188-141A (ALE)'), E(123, 'DTMF', 'DTMF'), E(125, 'ALE400', 'ALE400'), E(131, 'FDMDV', 'FDMDV (FreeDV)'),
  E(132, 'JT65_A', 'JT65A'), E(134, 'JT65_B', 'JT65B'), E(135, 'JT65_C', 'JT65C'),
  E(136, 'THOR_4', 'THOR4', 'THOR', { thorSpeed: 'THOR4' }), E(137, 'THOR_8', 'THOR8', 'THOR', { thorSpeed: 'THOR8' }), E(138, 'THOR_16', 'THOR16', 'THOR', { thorSpeed: 'THOR16' }),
  E(139, 'THOR_5', 'THOR5', 'THOR', { thorSpeed: 'THOR5' }), E(143, 'THOR_11', 'THOR11', 'THOR', { thorSpeed: 'THOR11' }), E(145, 'THOR_22', 'THOR22', 'THOR', { thorSpeed: 'THOR22' }),
  E(153, 'CALL_ID', 'call ID'),
  E(155, 'PACKET_PSK1200', 'Packet PSK1200'), E(156, 'PACKET_PSK250', 'Packet PSK250'), E(159, 'PACKET_PSK63', 'Packet PSK63'),
  E(172, 'MODE_188_110A_8N1', 'MIL-STD-188-110A'),
];

/** fldigi's second table (RSID_LIST2), sent after ESCAPE */
export const RSID_TABLE_2: RsidEntry[] = [
  X(450, 'PSK63RX4', 'PSK63RC4', 'PSK63RC4'), X(457, 'PSK63RX5', 'PSK63RC5', 'PSK63RC5'), X(458, 'PSK63RX10', 'PSK63RC10', 'PSK63RC10'),
  X(460, 'PSK63RX20', 'PSK63RC20', 'PSK63RC20'), X(462, 'PSK63RX32', 'PSK63RC32', 'PSK63RC32'),
  X(467, 'PSK125RX4', 'PSK125RC4', 'PSK125RC4'), X(497, 'PSK125RX5', 'PSK125RC5', 'PSK125RC5'), X(513, 'PSK125RX10', 'PSK125RC10', 'PSK125RC10'),
  X(519, 'PSK125X12', 'PSK125C12', 'PSK125C12'), X(522, 'PSK125RX12', 'PSK125RC12', 'PSK125RC12'), X(527, 'PSK125RX16', 'PSK125RC16', 'PSK125RC16'),
  X(529, 'PSK250RX2', 'PSK250RC2', 'PSK250RC2'), X(533, 'PSK250RX3', 'PSK250RC3', 'PSK250RC3'), X(539, 'PSK250RX5', 'PSK250RC5', 'PSK250RC5'),
  X(541, 'PSK250X6', 'PSK250C6', 'PSK250C6'), X(545, 'PSK250RX6', 'PSK250RC6', 'PSK250RC6'), X(551, 'PSK250RX7', 'PSK250RC7', 'PSK250RC7'),
  X(553, 'PSK500RX2', 'PSK500RC2', 'PSK500RC2'), X(558, 'PSK500RX3', 'PSK500RC3', 'PSK500RC3'), X(564, 'PSK500RX4', 'PSK500RC4', 'PSK500RC4'),
  X(566, 'PSK500X2', 'PSK500C2', 'PSK500C2'), X(569, 'PSK500X4', 'PSK500C4', 'PSK500C4'),
  X(570, 'PSK1000', 'PSK1000', 'PSK1000'), X(580, 'PSK1000R', 'PSK1000R', 'PSK1000R'), X(587, 'PSK1000X2', 'PSK1000C2', 'PSK1000C2'),
  X(595, 'PSK1000RX2', 'PSK1000RC2', 'PSK1000RC2'), X(604, 'PSK800RX2', 'PSK800RC2', 'PSK800RC2'), X(610, 'PSK800X2', 'PSK800C2', 'PSK800C2'),
  X(620, 'MFSK64', 'MFSK64', 'MFSK', { mfskSpeed: 'MFSK64' }), X(625, 'MFSK128', 'MFSK128', 'MFSK', { mfskSpeed: 'MFSK128' }),
  X(639, 'THOR25x4', 'THOR 25x4', 'THOR', { thorSpeed: 'THOR25X4' }), X(649, 'THOR50x1', 'THOR 50x1', 'THOR', { thorSpeed: 'THOR50X1' }),
  X(653, 'THOR50x2', 'THOR 50x2', 'THOR', { thorSpeed: 'THOR50X2' }), X(658, 'THOR100', 'THOR100', 'THOR', { thorSpeed: 'THOR100' }),
  X(662, 'DOMINOEX_44', 'DominoEX 44', 'DOMINO', { dominoSpeed: 'DOM44' }), X(681, 'DOMINOEX_88', 'DominoEX 88', 'DOMINO', { dominoSpeed: 'DOM88' }),
  X(687, 'MFSK31', 'MFSK31', 'MFSK', { mfskSpeed: 'MFSK31' }),
  X(691, 'DOMINOEX_MICRO', 'DominoEX Micro', 'DOMINO', { dominoSpeed: 'DOM-M' }), X(693, 'THOR_MICRO', 'THOR Micro', 'THOR', { thorSpeed: 'THOR-M' }),
  X(1026, 'MFSK64L', 'MFSK64L', 'MFSK', { mfskSpeed: 'MFSK64L' }), X(1029, 'MFSK128L', 'MFSK128L', 'MFSK', { mfskSpeed: 'MFSK128L' }),
  X(1066, 'PSK8P125', '8PSK125', '8PSK125'), X(1071, 'PSK8P250', '8PSK250', '8PSK250'), X(1076, 'PSK8P500', '8PSK500', '8PSK500'), X(1047, 'PSK8P1000', '8PSK1000', '8PSK1000'),
  X(1037, 'PSK8P125F', '8PSK125F', '8PSK125F'), X(1038, 'PSK8P250F', '8PSK250F', '8PSK250F'), X(1043, 'PSK8P500F', '8PSK500F', '8PSK500F'),
  X(1078, 'PSK8P1000F', '8PSK1000F', '8PSK1000F'), X(1058, 'PSK8P1200F', '8PSK1200F', '8PSK1200F'),
  X(1239, 'PSK8P125FL', '8PSK125FL', '8PSK125FL'), X(2052, 'PSK8P250FL', '8PSK250FL', '8PSK250FL'),
  X(2053, 'OFDM500F', 'OFDM-500F', 'OFDM500F'), X(2094, 'OFDM7F0F', 'OFDM-750F', 'OFDM750F'), X(2118, 'OFDM2000', 'OFDM-2000', 'OFDM2000'), X(2110, 'OFDM2000F', 'OFDM-2000F', 'OFDM2000F'),
  X(1171, 'IFKP', 'IFKP', 'IFKP'),
];

// ---------------------------------------------------------------- the code

/** GF(16) multiplication table, fldigi's Squares (row a, column b: a·b) */
const SQUARES = [
  0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
  0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15,
  0, 2, 4, 6, 8, 10, 12, 14, 9, 11, 13, 15, 1, 3, 5, 7,
  0, 3, 6, 5, 12, 15, 10, 9, 1, 2, 7, 4, 13, 14, 11, 8,
  0, 4, 8, 12, 9, 13, 1, 5, 11, 15, 3, 7, 2, 6, 10, 14,
  0, 5, 10, 15, 13, 8, 7, 2, 3, 6, 9, 12, 14, 11, 4, 1,
  0, 6, 12, 10, 1, 7, 13, 11, 2, 4, 14, 8, 3, 5, 15, 9,
  0, 7, 14, 9, 5, 2, 11, 12, 10, 13, 4, 3, 15, 8, 1, 6,
  0, 8, 9, 1, 11, 3, 2, 10, 15, 7, 6, 14, 4, 12, 13, 5,
  0, 9, 11, 2, 15, 6, 4, 13, 7, 14, 12, 5, 8, 1, 3, 10,
  0, 10, 13, 7, 3, 9, 14, 4, 6, 12, 11, 1, 5, 15, 8, 2,
  0, 11, 15, 4, 7, 12, 8, 3, 14, 5, 1, 10, 9, 2, 6, 13,
  0, 12, 1, 13, 2, 14, 3, 15, 4, 8, 5, 9, 6, 10, 7, 11,
  0, 13, 3, 14, 6, 11, 5, 8, 12, 1, 15, 2, 10, 7, 9, 4,
  0, 14, 5, 11, 10, 4, 15, 1, 13, 3, 8, 6, 7, 9, 2, 12,
  0, 15, 7, 8, 14, 1, 9, 6, 5, 10, 2, 13, 11, 4, 12, 3,
];
const INDICES = [2, 4, 8, 9, 11, 15, 7, 14, 5, 10, 13, 3];

/** the 15 tones (0 … 15) for a code, fldigi's cRsId::Encode */
export function rsidEncode(code: number): number[] {
  const r = new Array<number>(NSYMBOLS).fill(0);
  r[0] = code >> 8; r[1] = (code >> 4) & 0x0f; r[2] = code & 0x0f;
  for (let i = 0; i < 12; i++) {
    for (let j = NSYMBOLS - 1; j > 0; j--) r[j] = r[j - 1] ^ SQUARES[(r[j] << 4) + INDICES[i]];
    r[0] = SQUARES[(r[0] << 4) + INDICES[i]];
  }
  return r;
}

// ---------------------------------------------------------------- send

/** The RSID that names the screen's mode and settings now, as fldigi picks it (null: none for it). */
export function rsidFor(s: Partial<RttySettings>): RsidEntry | null {
  const m = s.mode ?? 'RTTY';
  const all = [...RSID_TABLE_1, ...RSID_TABLE_2];
  if (m === 'RTTY') {
    const bits = s.rttyBits ?? 5;
    return all.find(e => e.mode === 'RTTY' && e.set!.baud === s.baud && e.set!.shift === s.shift && e.set!.rttyBits === bits) ?? null;
  }
  const defaults: Partial<RttySettings> = { oliviaPreset: '16/500', contestiaPreset: '8/250', mt63Speed: 'MT63-1KL', throbSpeed: 'THROB2', mfskSpeed: 'MFSK16', dominoSpeed: 'DOM11', hellMode: 'FELDHELL', thorSpeed: 'THOR16' };
  return all.find(e => e.mode === m && Object.entries(e.set ?? {}).every(([k, v]) => ((s as Record<string, unknown>)[k] ?? (defaults as Record<string, unknown>)[k]) === v)) ?? null;
}

/** fldigi's RSID audio for a code: 5 symbols of silence, the 15 tones (the 7th on centerHz), 5 of silence;
 *  a code from the second table goes as ESCAPE, 10 symbols of silence, then the code. `reverse`: the tones
 *  go downwards (sent on LSB, so on the air they go up as fldigi's on USB). */
export function rsidWave(entry: RsidEntry, centerHz: number, rate: number, level = 0.5, reverse = false): Float32Array {
  const symlen = Math.floor(SYMLEN_S * rate);
  const parts: number[][] = [];
  const quiet = (n: number) => parts.push(new Array(n * symlen).fill(0));
  /** One code as audio. */
  const tones = (code: number) => {
    const t = rsidEncode(code), out: number[] = [];
    const f0 = centerHz - TONE_HZ * 7;
    let ph = 0;
    for (const k of t) {
      const f = f0 + (reverse ? 15 - k : k) * TONE_HZ, inc = (2 * Math.PI * f) / rate;
      for (let j = 0; j < symlen; j++) { ph += inc; if (ph > 2 * Math.PI) ph -= 2 * Math.PI; out.push(Math.sin(ph) * level); }
    }
    parts.push(out);
  };
  quiet(5);
  if (entry.ext) { tones(RSID_ESCAPE); quiet(10); }
  tones(entry.code);
  quiet(5);
  return Float32Array.from(parts.flat());
}

// ---------------------------------------------------------------- receive

/** in-place radix-2 FFT of re/im (length a power of 2) */
function fft(re: Float64Array, im: Float64Array) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len, wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k, b = a + len / 2;
        const tr = re[b] * cr - im[b] * ci, ti = re[b] * ci + im[b] * cr;
        re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti;
        const nr = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = nr;
      }
    }
  }
}

/** The codes with their tones, the right way round and inverted (a station on the other sideband). */
interface CodeSet { entries: RsidEntry[]; tones: Uint8Array[]; rev: Uint8Array[] }
/** Works the tones out once for every code. */
const codeSet = (entries: RsidEntry[]): CodeSet => {
  const tones = entries.map(e => Uint8Array.from(rsidEncode(e.code)));
  return { entries, tones, rev: tones.map(t => t.map(k => 15 - k)) };
};
const SET1 = codeSet([...RSID_TABLE_1, { code: RSID_ESCAPE, tag: 'ESCAPE', label: 'escape' }]);
const SET2 = codeSet(RSID_TABLE_2);

/** The RSID receiver: fldigi's search over the whole passband. Audio at `inRate`, resampled to 11025 Hz.
 *  On LSB (`reverse`) the codes are heard upside down, as fldigi's receiver takes them on LSB: only one way
 *  is searched, since five pairs of fldigi's codes are each other upside down (PSK31 and OFDM-750F, …). */
export class RsidDetector implements Detector {
  private buf = new Float64Array(ARRAY_SIZE * 2);
  private inptr = FFT_SIZE;
  private re = new Float64Array(ARRAY_SIZE);
  private im = new Float64Array(ARRAY_SIZE);
  private amp = new Float64Array(FFT_SIZE);
  private window = new Float64Array(ARRAY_SIZE);
  /** the strongest of 16 tones from each bin, for the last 30 half symbols */
  private buckets: Uint8Array[] = Array.from({ length: NTIMES }, () => new Uint8Array(FFT_SIZE));
  /** resampling: the input not yet used up (with TAPS samples of history), and where the next output falls in it */
  private hist = new Float64Array(0);
  private pos = TAPS;
  private fc: number;
  /** after ESCAPE: half symbols left to find the code from the second table */
  private ext = 0;
  /** the radio is on LSB: codes come upside down */
  reverse = false;
  private hops = 0;

  /** Searches between these two bins. */
  constructor(private inRate = 12000, private binLow = 3, private binHigh = FFT_SIZE - 32) {
    // low-pass at 90 % of the lower Nyquist, so no image of a tone lands where we search
    this.fc = (0.9 * Math.min(inRate, RSID_RATE)) / inRate;
    this.hist = new Float64Array(TAPS);
    for (let i = 0; i < ARRAY_SIZE; i++) this.window[i] = 0.54 - 0.46 * Math.cos((2 * Math.PI * i) / ARRAY_SIZE);
  }

  /** Forgets the audio so far. */
  reset() {
    this.buf.fill(0); this.inptr = FFT_SIZE; this.ext = 0;
    for (const b of this.buckets) b.fill(0);
  }

  /** Takes audio; gives what was found in it. */
  push(samples: Int16Array | Float32Array): Detection[] {
    const out: Detection[] = [];
    const scale = samples instanceof Int16Array ? 1 / 32768 : 1;
    const step = this.inRate / RSID_RATE;
    // windowed-sinc resampling from inRate to 11025 Hz (fldigi uses libsamplerate; linear interpolation
    // leaves an image of each tone 975 Hz down, which a clean signal's search would find too)
    const x = new Float64Array(this.hist.length + samples.length);
    x.set(this.hist);
    for (let i = 0; i < samples.length; i++) x[this.hist.length + i] = samples[i] * scale;
    let t = this.pos;
    while (t + TAPS < x.length) {
      const n = Math.floor(t);
      let v = 0;
      for (let k = -TAPS + 1; k <= TAPS; k++) {
        const d = t - (n + k);
        const w = 0.5 + 0.5 * Math.cos((Math.PI * d) / (TAPS + 1));
        const a = Math.PI * this.fc * d;
        v += x[n + k] * this.fc * (Math.abs(a) < 1e-9 ? 1 : Math.sin(a) / a) * w;
      }
      this.buf[this.inptr++] = v;
      t += step;
      if (this.inptr >= ARRAY_SIZE) {
        const det = this.search();
        if (det) out.push(det);
        this.buf.copyWithin(0, HOP, ARRAY_SIZE * 2);
        this.inptr -= HOP;
      }
    }
    // keep what the next block still needs
    const keep = Math.max(0, Math.floor(t) - TAPS);
    this.hist = x.slice(keep);
    this.pos = t - keep;
    return out;
  }

  /** One step of half a symbol: a new spectrum, matched with every code at every frequency. */
  private search(): Detection | null {
    this.hops++;
    const { re, im, amp } = this;
    for (let i = 0; i < ARRAY_SIZE; i++) { re[i] = this.buf[i] * this.window[i]; im[i] = 0; }
    fft(re, im);
    for (let i = 0; i < FFT_SIZE; i++) amp[i] = re[i] * re[i] + im[i] * im[i];
    // move the bucket history on by one half symbol, and fill the newest
    const oldest = this.buckets.shift()!;
    oldest.fill(0);
    this.buckets.push(oldest);
    const hi = this.binHigh - NTIMES;
    for (let i = this.binLow; i < hi; i++) {
      let best = 0, max = amp[i];
      for (let k = 1; k < 16; k++) { const v = amp[i + 2 * k]; if (v > max) { max = v; best = k; } }
      oldest[i] = best;
    }
    if (this.ext > 0) {
      this.ext--;
      const m = this.match(SET2);
      if (m) { this.reset(); return this.found(m.entry, m.bin, m.reverse); }
      if (this.ext === 0) this.reset();
      return null;
    }
    const m = this.match(SET1);
    if (!m) return null;
    if (m.entry.code === RSID_ESCAPE) { this.ext = Math.round((27 * SYMLEN_S * RSID_RATE) / HOP); return null; }
    this.reset();
    return this.found(m.entry, m.bin, m.reverse);
  }

  /** the code nearest to what the buckets hold (one wrong symbol allowed), going up (or down, on LSB) */
  private match(set: CodeSet): { entry: RsidEntry; bin: number; reverse: boolean } | null {
    let bestD = MAX_ERRORS + 1, best: { entry: RsidEntry; bin: number; reverse: boolean } | null = null;
    const hi = this.binHigh - NTIMES;
    for (const reverse of [this.reverse]) {
      const codes = reverse ? set.rev : set.tones;
      for (let c = 0; c < codes.length; c++) {
        const p = codes[c];
        for (let bin = this.binLow; bin < hi; bin++) {
          let d = 0;
          for (let i = 0, j = 1; i < NSYMBOLS; i++, j += 2) {
            if (this.buckets[j][bin] !== p[i] && ++d >= bestD) break;
          }
          if (d < bestD) { bestD = d; best = { entry: set.entries[c], bin, reverse }; if (d === 0) break; }
        }
      }
    }
    return best;
  }

  /** A match as a detection, with the mode's settings if DigiStation has the mode. */
  private found(entry: RsidEntry, bin: number, reverse: boolean): Detection {
    // fldigi's frequency of the signal: (bin + 15 - 0.5) × 11025 / 2048
    const hz = Math.round(((bin + NSYMBOLS - 0.5) * RSID_RATE) / 2048 * 10) / 10;
    return {
      source: 'rsid', label: entry.label, hz, at: Date.now(), reverse,
      ...(entry.mode ? { mode: entry.mode, settings: entry.set ?? {} } : {}),
      eot: entry.code === RSID_EOT || undefined,
    };
  }
}
