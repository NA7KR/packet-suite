/**
 * File Name psk.ts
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
 * Purpose : PSK modem, all its variants.
 *
 * PSK31, PSK63, PSK125 and PSK250 (BPSK, G3PLX): Varicode characters, each followed by "00".
 *   bit 0       the carrier's phase reverses (180°) during the symbol
 *   bit 1       the phase stays as it is
 *   shaping     a reversal is a cosine-shaped dip of the amplitude through zero over one symbol,
 *               so the signal is about 2 × baud wide (≈ 60 Hz for PSK31)
 *   idle        reversals (zeros), so the other station's receiver keeps its timing
 *   preamble    reversals; postamble: steady carrier (ones), then a fade, as fldigi sends it
 * Receiving: mix the carrier down, filter, find the symbol timing from where the amplitude peaks,
 * read each symbol's phase against the one before (differential, so the absolute phase doesn't matter)
 * and keep the carrier in tune with an AFC from the squared phase change.
 *
 * QPSK31 and QPSK63 (G3PLX) send the same Varicode bits through a rate-1/2 convolutional code
 * (K = 5, polynomials 0x17 and 0x19), one data bit per symbol: the code's two bits pick a phase
 * change of 0°, 90°, 180° or 270°. Idle zeros still come out as reversals. The receiver weighs
 * each phase change against the four and a Viterbi decoder finds the most likely bits, about 40
 * bits behind the signal. The mapping is fldigi's for USB (psk.cxx tx_carriers, rx_qpsk), so
 * the two can work each other.
 */

import { ConvEncoder, Interleaver, SoftViterbi, VariDecoder, variBits } from './mfskcore';

// ---------------------------------------------------------------- Varicode

/** Varicode for ASCII 0..127 (as in G3PLX's PSK31 and fldigi). */
export const VARICODE = (
  '1010101011 1011011011 1011101101 1101110111 1011101011 1101011111 1011101111 1011111101 1011111111 11101111 ' +
  '11101 1101101111 1011011101 11111 1101110101 1110101011 1011110111 1011110101 1110101101 1110101111 ' +
  '1101011011 1101101011 1101101101 1101010111 1101111011 1101111101 1110110111 1101010101 1101011101 1110111011 ' +
  '1011111011 1101111111 1 111111111 101011111 111110101 111011011 1011010101 1010111011 101111111 ' +
  '11111011 11110111 101101111 111011111 1110101 110101 1010111 110101111 10110111 10111101 ' +
  '11101101 11111111 101110111 101011011 101101011 110101101 110101011 110110111 11110101 110111101 ' +
  '111101101 1010101 111010111 1010101111 1010111101 1111101 11101011 10101101 10110101 1110111 ' +
  '11011011 11111101 101010101 1111111 111111101 101111101 11010111 10111011 11011101 10101011 ' +
  '11010101 111011101 10101111 1101111 1101101 101010111 110110101 101011101 101110101 101111011 ' +
  '1010101101 111110111 111101111 111111011 1010111111 101101101 1011011111 1011 1011111 101111 ' +
  '101101 11 111101 1011011 101011 1101 111101011 10111111 11011 111011 ' +
  '1111 111 111111 110111111 10101 10111 101 110111 1111011 1101011 ' +
  '11011111 1011101 111010101 1010110111 110111011 1010110101 1011010111 1110110101'
).split(' ');

const DECODE = new Map<string, string>(VARICODE.map((c, i) => [c, String.fromCharCode(i)]));

/** Text to bits: each character's Varicode followed by "00". A new line goes as CR LF (as fldigi
 * sends it); characters past 127 go as "?". */
export function encodeVaricode(text: string): number[] {
  const out: number[] = [];
  for (const ch of text.replace(/\r\n?|\n/g, '\r\n')) {
    let c = ch.charCodeAt(0);
    if (c > 127) c = 63;
    for (const b of VARICODE[c]) out.push(b === '1' ? 1 : 0);
    out.push(0, 0);
  }
  return out;
}

/** Bits in, characters out: a character ends where two zeros meet. */
export class VaricodeDecoder {
  private bits = '';
  private zeros = 0;
  /** false until a "00" gap has been seen: bits before it are the tail of something we missed */
  private synced = false;
  /** one received bit: the character it completes, or '' */
  push(bit: number): string {
    if (!this.synced) {
      this.zeros = bit ? 0 : this.zeros + 1;
      if (this.zeros >= 2) { this.synced = true; this.bits = ''; }
      return '';
    }
    if (bit) {
      this.bits += '1';
      this.zeros = 0;
      if (this.bits.length > 12) { this.bits = ''; this.zeros = 0; this.synced = false; }   // garbage: wait for the next gap
      return '';
    }
    this.zeros++;
    if (this.zeros === 1) { this.bits += '0'; return ''; }
    if (this.zeros > 2) return '';
    // "00": the code ends before these two zeros
    const code = this.bits.slice(0, -1);
    this.bits = '';
    if (!code) return '';
    const ch = DECODE.get(code);
    if (ch === undefined) return '';
    if (ch === '\n' || ch === '\t') return ch;
    if (ch === '\r') return '';
    return ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127 ? '' : ch;
  }
  /** Waits for the next "00" before it prints again. */
  reset() { this.bits = ''; this.zeros = 0; this.synced = false; }
}

// ---------------------------------------------------------------- transmit

export const PSK_MODES = ['PSK31', 'PSK63', 'PSK125', 'PSK250', 'PSK500', 'PSK1000', 'QPSK31', 'QPSK63', 'QPSK125', 'QPSK250', 'QPSK500', 'PSK125R', 'PSK250R', 'PSK500R', 'PSK1000R', 'PSK63F', 'PSK125C12', 'PSK250C6', 'PSK500C2', 'PSK500C4', 'PSK800C2', 'PSK1000C2', '8PSK125', '8PSK250', '8PSK500', '8PSK1000', '8PSK125F', '8PSK125FL', '8PSK250F', '8PSK250FL', '8PSK500F', '8PSK1000F', '8PSK1200F', 'PSK63RC4', 'PSK63RC5', 'PSK63RC10', 'PSK63RC20', 'PSK63RC32', 'PSK125RC4', 'PSK125RC5', 'PSK125RC10', 'PSK125RC12', 'PSK125RC16', 'PSK250RC2', 'PSK250RC3', 'PSK250RC5', 'PSK250RC6', 'PSK250RC7', 'PSK500RC2', 'PSK500RC3', 'PSK500RC4', 'PSK800RC2', 'PSK1000RC2', 'OFDM500F', 'OFDM750F', 'OFDM2000F', 'OFDM2000', 'OFDM3500'] as const;
/** A mode by name. */
export type PskMode = typeof PSK_MODES[number];
export const PSK_BAUD: Record<PskMode, number> = { PSK31: 31.25, PSK63: 62.5, PSK125: 125, PSK250: 250, PSK500: 500, PSK1000: 1000, QPSK31: 31.25, QPSK63: 62.5, QPSK125: 125, QPSK250: 250, QPSK500: 500, PSK125R: 125, PSK250R: 250, PSK500R: 500, PSK1000R: 1000, PSK63F: 62.5, PSK125C12: 125, PSK250C6: 250, PSK500C2: 500, PSK500C4: 500, PSK800C2: 800, PSK1000C2: 1000, '8PSK125': 125, '8PSK250': 250, '8PSK500': 500, '8PSK1000': 1000, '8PSK125F': 125, '8PSK125FL': 125, '8PSK250F': 250, '8PSK250FL': 250, '8PSK500F': 500, '8PSK1000F': 1000, '8PSK1200F': 16000 / 13, PSK63RC4: 62.5, PSK63RC5: 62.5, PSK63RC10: 62.5, PSK63RC20: 62.5, PSK63RC32: 62.5, PSK125RC4: 125, PSK125RC5: 125, PSK125RC10: 125, PSK125RC12: 125, PSK125RC16: 125, PSK250RC2: 250, PSK250RC3: 250, PSK250RC5: 250, PSK250RC6: 250, PSK250RC7: 250, PSK500RC2: 500, PSK500RC3: 500, PSK500RC4: 500, PSK800RC2: 800, PSK1000RC2: 1000, OFDM500F: 62.5, OFDM750F: 125, OFDM2000F: 125, OFDM2000: 250, OFDM3500: 250 };
export const isPskMode = (m: string | undefined): m is PskMode => (PSK_MODES as readonly string[]).includes(m ?? '');
export const isQpsk = (m: PskMode) => m.startsWith('Q');

/**
 * PSK-R ("robust", fldigi's PSK125R … PSK1000R, used by PSKmail): BPSK at the same speeds, with MFSK's
 * Varicode, the K=7 rate-1/2 code (NASA 0x6d, 0x4f) and a 2 × 2 × depth bit interleaver, so half the
 * text speed for copy through noise and fades. From fldigi's psk.cxx: tx_bit() sends each coded and
 * interleaved pair as two BPSK symbols (the low bit first); the preamble is 1 0 pairs through the code,
 * the idle a NUL, a 1 and 32 zeros, the end 1 1 pairs.
 */
export const isPskr = (m: PskMode) => m.endsWith('R') || m === 'PSK63F';
/**
 * PSK63F (fldigi's BPSK63F, as MultiPSK's PSK63 with FEC): PSK-R at 62.5 baud, but with no interleaver (fldigi's
 * tx_bit and rx_pskr skip it for this mode); fldigi does not clear the code at its preamble either.
 */

/**
 * 8PSK without error correction (fldigi's 8PSK125 … 8PSK1000, psk.cxx with _disablefec): three bits a symbol,
 * MFSK's Varicode packed lowest bit first (tx_bit()), symbol s a phase change of 180° + 45° × s (fldigi's
 * 16-PSK table at 2s); the receiver takes 180° off and reads the nearest eighth (rx_symbol()). The preamble
 * is a run of symbol 0 (reversals) and a NUL, the idle a NUL, a 1 and 32 zeros, the end three NULs and a
 * steady carrier (symbol 4). fldigi's optional pilot tone is not sent.
 */
export const is8psk = (m: PskMode) => m.startsWith('8PSK') || (m.startsWith('OFDM') && m !== 'OFDM500F');
/** fldigi's DCD length: the preamble's symbols */
export const PSK8_DCD: Record<string, number> = { '8PSK125': 128, '8PSK250': 256, '8PSK500': 512, '8PSK1000': 1024, OFDM2000: 1536, OFDM3500: 1536 };
/**
 * fldigi's OFDM modes (psk.cxx, by KL4YFD): its 8PSK (and for 500F "xPSK", Gray-mapped 4PSK at 45°, 135°, 225°,
 * 315°) on several carriers two baud apart, centred on the frequency, the symbols to the carriers in turn as the
 * multi-carrier PSK-R modes'. 500F, 750F and 2000F have error correction (K=15, K=13 and punctured K=11 codes, long
 * interleavers), start with five NULs and a new line through the code (no reversals), and end with fldigi's flush
 * of NULs; 2000 and 3500 have none and start and end as 8PSK125 … 8PSK1000. fldigi puts 2000 and 2000F on 1325 Hz
 * and 3500 on 2250 Hz. Its optional pilot is not sent.
 */
export const OFDM: Record<string, { n: number; hz?: number }> = {
  OFDM500F: { n: 4 }, OFDM750F: { n: 3 }, OFDM2000F: { n: 8, hz: 1325 }, OFDM2000: { n: 4, hz: 1325 }, OFDM3500: { n: 7, hz: 2250 },
};
export const isOfdm = (m: PskMode) => m in OFDM;
/** OFDM 500F: 4PSK with FEC (fldigi's _xpsk), two coded bits a symbol */
export const isXpsk = (m: PskMode) => m === 'OFDM500F';
/** fldigi's xPSK map (graymapped_xpsk_pos): a symbol's two coded bits to its phase change, degrees */
const XGRAY = [45, 135, 315, 225].map(d => [Math.cos((d * Math.PI) / 180), Math.sin((d * Math.PI) / 180)] as const);
/** fldigi's xPSK soft bits for the quarter the phase change is in (graymapped_xpsk_softbits), high bit first */
const XGRAY_SOFT = [[0, 0], [0, 255], [255, 255], [255, 0]];
/** carriers apart, in baud: OFDM 2, the others 1.4 */
export const pskSep = (m: PskMode) => (isOfdm(m) ? 2 : 1.4);
/** which way the AFC moves for a preamble read as 1s (measured: a signal above the receiver reads as 7s) */
const ALIAS8_SIGN = -1;
/**
 * 8PSK with error correction (fldigi's 8PSK125F … 8PSK1200F, psk.cxx): data bits through a rate-1/2 code
 * (F: K=16; FL and 500F: K=13; 1000F and 1200F: PSK-R's K=7) and a 2 × 2 × depth interleaver, the coded
 * bits packed three a symbol lowest first (tx_xpsk; the punctured modes, 2/3 rate, send three of every four),
 * Gray-mapped (graymapped_8psk_pos). The preamble is half its length in reversals, then zero bits through
 * the code (a steady carrier) and a NUL; the end is flush NULs. The receiver gives each symbol fldigi's
 * three soft bits (graymapped_8psk_softbits, less sure the further the phase is from a point) and decodes
 * as PSK-R: two pairings, the one whose decoder fits better prints (punctured: the pairing is known).
 */
export const PSK8F_SHAPE: Record<string, { k: number; p1: number; p2: number; depth: number; flush: number; dcd: number; punct: boolean }> = {
  '8PSK125F': { k: 16, p1: 0o152711, p2: 0o126723, depth: 384, flush: 55, dcd: 128, punct: false },
  '8PSK125FL': { k: 13, p1: 0o16461, p2: 0o12767, depth: 384, flush: 55, dcd: 128, punct: false },
  '8PSK250F': { k: 16, p1: 0o152711, p2: 0o126723, depth: 512, flush: 65, dcd: 256, punct: false },
  '8PSK250FL': { k: 13, p1: 0o16461, p2: 0o12767, depth: 512, flush: 65, dcd: 256, punct: false },
  '8PSK500F': { k: 13, p1: 0o16461, p2: 0o12767, depth: 640, flush: 80, dcd: 512, punct: true },
  '8PSK1000F': { k: 7, p1: 0x6d, p2: 0x4f, depth: 512, flush: 120, dcd: 1024, punct: true },
  '8PSK1200F': { k: 7, p1: 0x6d, p2: 0x4f, depth: 512, flush: 175, dcd: 2048, punct: true },
  OFDM500F: { k: 15, p1: 0o44735, p2: 0o63057, depth: 2000, flush: 200, dcd: 192, punct: false },
  OFDM750F: { k: 13, p1: 0o16461, p2: 0o12767, depth: 3600, flush: 360, dcd: 384, punct: false },
  OFDM2000F: { k: 11, p1: 0o3073, p2: 0o2365, depth: 4800, flush: 480, dcd: 1536, punct: true },
};
export const is8pskFec = (m: PskMode) => m in PSK8F_SHAPE;
/** the decoder's traceback, as fldigi's (K × 16 punctured, K × 10 not) */
const fecDelay = (sh: { k: number; punct: boolean }) => sh.k * (sh.punct ? (sh.k === 11 ? 14 : 16) : 10);
/** fldigi's Gray map: symbol (3 coded bits) to phase change, in degrees */
const GRAY8 = [0, 45, 135, 90, 315, 270, 180, 225].map(d => [Math.cos((d * Math.PI) / 180), Math.sin((d * Math.PI) / 180)] as const);
/** fldigi's soft bits for each received phase (in eighths), highest bit first; over 128 is a 1 */
const GRAY8_SOFT = [[25, 0, 25], [0, 25, 230], [0, 230, 230], [25, 255, 25], [230, 255, 25], [255, 230, 230], [255, 25, 230], [230, 0, 25]];
/** 8PSK with FEC, the receiver's gate (tuned by test): the fit of noise; on above and off below this SNR; print from this fit; hold (× depth) */
const FEC8_NOISE = 0.6, FEC8_ON = 2, FEC8_OFF = 1.2, FEC8_GATE = 0.7, FEC8_HOLD = 1;
/** the pair a decided bit was sent in, counted back from the decoder's delay (found by test) */
const FEC8_ALIGN = 1;
/** OFDM: groups the quick SNR takes to see a signal come (found by test) */
const OFDM_LAG = 4;
const turn8 = (s: number): readonly [number, number] => [Math.cos(Math.PI + (s * Math.PI) / 4), Math.sin(Math.PI + (s * Math.PI) / 4)];
/**
 * fldigi's multi-carrier PSK-R (PSK63RC4 … PSK1000RC2, psk.cxx): n PSK-R carriers 1.4 baud apart, centred on the
 * frequency; the coded BPSK symbols go to the carriers in turn (carrier 0 lowest), all n sent at once
 * (tx_symbol, tx_carriers, each symbol's samples scaled to a peak of 1), and read back in that order into one
 * PSK-R decoder (rx_process, rx_symbol). The symbol timing is from all the carriers together.
 */
export const PSKR_MC: Record<string, { n: number; dcd: number; depth: number }> = {
  PSK63RC4: { n: 4, dcd: 128, depth: 80 },
  PSK63RC5: { n: 5, dcd: 512, depth: 260 },
  PSK63RC10: { n: 10, dcd: 512, depth: 160 },
  PSK63RC20: { n: 20, dcd: 512, depth: 160 },
  PSK63RC32: { n: 32, dcd: 512, depth: 160 },
  PSK125RC4: { n: 4, dcd: 512, depth: 80 },
  PSK125RC5: { n: 5, dcd: 512, depth: 160 },
  PSK125RC10: { n: 10, dcd: 512, depth: 160 },
  PSK125RC12: { n: 12, dcd: 512, depth: 160 },
  PSK125RC16: { n: 16, dcd: 512, depth: 160 },
  PSK250RC2: { n: 2, dcd: 512, depth: 160 },
  PSK250RC3: { n: 3, dcd: 512, depth: 160 },
  PSK250RC5: { n: 5, dcd: 1024, depth: 160 },
  PSK250RC6: { n: 6, dcd: 1024, depth: 160 },
  PSK250RC7: { n: 7, dcd: 1024, depth: 160 },
  PSK500RC2: { n: 2, dcd: 1024, depth: 160 },
  PSK500RC3: { n: 3, dcd: 1024, depth: 160 },
  PSK500RC4: { n: 4, dcd: 1024, depth: 160 },
  PSK800RC2: { n: 2, dcd: 1024, depth: 160 },
  PSK1000RC2: { n: 2, dcd: 1024, depth: 160 },
};
export const isPskrMc = (m: PskMode) => m in PSKR_MC;
/**
 * fldigi's plain multi-carrier PSK (PSK125C12 … PSK1000C2: 12xPSK125, 6xPSK250, 2x and 4xPSK500, 2xPSK800,
 * 2xPSK1000; psk.cxx): n BPSK carriers 1.4 baud apart as PSK-R's, with no code: PSK's own Varicode bits (and the
 * two 0s after each character) as symbols, to the carriers in turn, read back in that order. Preamble: fldigi's
 * DCD length in reversals; end: as many steady symbols.
 */
export const PSK_MC: Record<string, { n: number; dcd: number }> = {
  PSK125C12: { n: 12, dcd: 128 }, PSK250C6: { n: 6, dcd: 512 }, PSK500C2: { n: 2, dcd: 512 }, PSK500C4: { n: 4, dcd: 512 },
  PSK800C2: { n: 2, dcd: 512 }, PSK1000C2: { n: 2, dcd: 1024 },
};
export const isPskMc = (m: PskMode) => m in PSK_MC;
/** a PSK mode's carriers, and how far its signal reaches each side of the frequency (Hz): one carrier's main
 * lobe (± a baud); several, the outer carriers and half a baud (their lobes overlap, so that holds the text) */
export const pskCarriers = (m: PskMode) => PSKR_MC[m]?.n ?? PSK_MC[m]?.n ?? OFDM[m]?.n ?? 1;
export const pskHalfWidth = (m: PskMode) => pskCarriers(m) > 1 ? ((pskCarriers(m) - 1) * pskSep(m) * PSK_BAUD[m]) / 2 + PSK_BAUD[m] / 2 : PSK_BAUD[m];
/** PSK-R's depth and DCD length, one carrier or several */
const rShape = (m: string) => PSKR_SHAPE[m] ?? PSKR_MC[m];
/** fldigi's interleaver depth and DCD length (preamble bits) */
export const PSKR_SHAPE: Record<string, { depth: number; dcd: number }> = {
  PSK63F: { depth: 0, dcd: 64 },   // (depth 0: the interleaver passes everything straight through)
  PSK125R: { depth: 40, dcd: 128 }, PSK250R: { depth: 80, dcd: 256 }, PSK500R: { depth: 160, dcd: 512 }, PSK1000R: { depth: 160, dcd: 512 },
};

/** Mode and centre frequency. */
export interface PskParams {
  mode: PskMode; centerHz: number;
  /** 8PSK: fldigi's pilot tone (its "vestigial carrier", off unless set there too): a carrier one baud below,
   *  PSK8_PILOT_DB under the signal; the receiver tunes on it */
  pilot?: boolean;
}
/** fldigi's pilot level (pilot_power, its default) */
export const PSK8_PILOT_DB = -30;

// ---------------------------------------------------------------- QPSK code

/** constraint length and polynomials of the QPSK convolutional code (fldigi psk.cxx K, POLY1, POLY2) */
const QK = 5, POLY1 = 0x17, POLY2 = 0x19;
const parity = (x: number) => { let p = 0; while (x) { p ^= x & 1; x >>= 1; } return p; };
/** the code's two bits for each value of the shift register (newest bit lowest), as fldigi's encoder */
export const QPSK_OUT = Array.from({ length: 1 << QK }, (_, s) => parity(s & POLY1) | (parity(s & POLY2) << 1));
/**
 * The phase change each code value makes, as a multiplier of the carrier (cos, sin), on USB:
 * fldigi turns code value c into (4 - c) & 3 and that into 180°, 270°, 0° or 90°.
 */
export const QPSK_TURN: ReadonlyArray<readonly [number, number]> = [[-1, 0], [0, 1], [1, 0], [0, -1]];

/** Bits to code values: one per bit, from a 5-bit shift register. */
export class QpskEncoder {
  private reg = 0;
  /** One bit in, the two code bits (0 to 3) out. */
  encode(bit: number) { this.reg = ((this.reg << 1) | (bit ? 1 : 0)) & ((1 << QK) - 1); return QPSK_OUT[this.reg]; }
}

/** how many bits the Viterbi decoder holds before it decides (≥ 5 constraint lengths) */
export const QPSK_DELAY = 40;

/**
 * Soft-decision Viterbi decoder for that code (16 states, register exchange). Each push gives the
 * likelihood of the four code values for one symbol and returns the bit decided QPSK_DELAY symbols
 * ago, or -1 while it fills.
 */
export class QpskViterbi {
  private metric = new Float64Array(1 << (QK - 1));
  private next = new Float64Array(1 << (QK - 1));
  private paths: Uint8Array[] = Array.from({ length: 1 << (QK - 1) }, () => new Uint8Array(QPSK_DELAY));
  private spare: Uint8Array[] = Array.from({ length: 1 << (QK - 1) }, () => new Uint8Array(QPSK_DELAY));
  private filled = 0;

  /** Metrics of the four phases for one symbol; gives the bit decided some symbols back, or -1 at first. */
  push(m: ArrayLike<number>): number {
    const N = 1 << (QK - 1);
    for (let n = 0; n < N; n++) {
      // the register after this bit is s (5 bits): s & 15 is the new state, s >> 1 the old one
      const s0 = n, s1 = n + N;
      const m0 = this.metric[s0 >> 1] + m[QPSK_OUT[s0]];
      const m1 = this.metric[s1 >> 1] + m[QPSK_OUT[s1]];
      const from = m0 >= m1 ? s0 >> 1 : s1 >> 1;
      this.next[n] = Math.max(m0, m1);
      // the path into state n: the old state's path moved one place, then this bit (n's lowest)
      const dst = this.spare[n], src = this.paths[from];
      dst.set(src.subarray(1));
      dst[QPSK_DELAY - 1] = n & 1;
    }
    [this.paths, this.spare] = [this.spare, this.paths];
    [this.metric, this.next] = [this.next, this.metric];
    let best = 0;
    for (let n = 1; n < N; n++) if (this.metric[n] > this.metric[best]) best = n;
    const top = this.metric[best];
    for (let n = 0; n < N; n++) this.metric[n] -= top;           // keep the numbers small
    // the path holds the last QPSK_DELAY bits: its oldest is the bit decided now
    if (this.filled < QPSK_DELAY - 1) { this.filled++; return -1; }
    return this.paths[best][0];
  }

  /** Forgets every path. */
  reset() { this.metric.fill(0); for (const p of this.paths) p.fill(0); this.filled = 0; }
}

/** BPSK / QPSK with cosine-shaped phase changes, chunk by chunk with continuous carrier and timing. */
export class PskModulator {
  private phase = 0;
  /** PSK-R: the code and interleaver (fldigi clears both at each preamble) */
  private renc = new ConvEncoder();
  private rinlv: Interleaver | null = null;
  /** 8PSK: bits waiting to fill a symbol (fldigi's xpsk_sym, bitcount) */
  private acc = 0; private accN = 0;
  /** 8PSK with FEC: the code, interleaver, and a punctured mode's first coded pair waiting for its second */
  private fenc: ConvEncoder | null = null;
  private finlv: Interleaver | null = null;
  private fpair = -1;
  private re = 1; private im = 0;   // the carrier's current phase, as fldigi's prevsymbol
  private carry = 0;
  private enc = new QpskEncoder();
  constructor(private p: PskParams, private rate = 48000, private level = 0.5) {}

  /** Changes settings; a new mode empties the interleaver. */
  set(p: Partial<PskParams> & { level?: number }) {
    if (p.mode && p.mode !== this.p.mode) this.rinlv = null;
    if (p.mode) this.p.mode = p.mode;
    if (p.centerHz !== undefined) this.p.centerHz = p.centerHz;
    if (p.level !== undefined) this.level = p.level;
    if (p.pilot !== undefined) this.p.pilot = p.pilot;
  }
  private pilotPh = 0;

  /** Symbols a second. */
  get baud() { return PSK_BAUD[this.p.mode]; }
  /** Four phases. */
  get qpsk() { return isQpsk(this.p.mode); }
  /** Robust PSK, on one carrier or several. */
  get pskr() { return isPskr(this.p.mode) || isPskrMc(this.p.mode); }
  /** Number of carriers. */
  get carriers() { return pskCarriers(this.p.mode); }
  /** Eight phases. */
  get psk8() { return is8psk(this.p.mode); }
  /** 8PSK with error correction. */
  get psk8fec() { return is8pskFec(this.p.mode); }
  /** The OFDM mode, whose carriers turn by four phases (fldigi's xPSK). */
  get xpsk() { return isXpsk(this.p.mode); }
  /** one carrier or several */
  private send(t: (readonly [number, number])[]) { return this.carriers > 1 ? this.mcTurns(t) : this.turns(t); }

  // ---- 8PSK with FEC: data bits through the code and interleaver, three coded bits a symbol, Gray-mapped
  private fsym(bits: number[]): Float32Array {
    const sh = PSK8F_SHAPE[this.p.mode];
    this.fenc ??= new ConvEncoder(sh.k, sh.p1, sh.p2);
    this.finlv ??= new Interleaver(2, sh.depth, true);
    const turns: (readonly [number, number])[] = [];
    for (const b of bits) {
      const v = this.finlv.bits(this.fenc.encode(b));
      // OFDM 500F (xPSK): each coded pair is a symbol
      if (this.xpsk) { turns.push(XGRAY[v & 3]); continue; }
      if (sh.punct) {
        // 2/3 rate: the first pair and the second's low bit; its high bit is not sent
        if (this.fpair < 0) { this.fpair = v; continue; }
        turns.push(GRAY8[(this.fpair & 3) | ((v & 1) << 2)]);
        this.fpair = -1;
        continue;
      }
      for (const x of [v & 1, (v >> 1) & 1]) {
        this.acc |= x << this.accN++;
        if (this.accN === 3) { turns.push(GRAY8[this.acc]); this.acc = this.accN = 0; }
      }
    }
    return this.send(turns);
  }

  // ---- 8PSK: three data bits a symbol, the first in the lowest place
  private sym8(bits: number[]): Float32Array {
    const turns: (readonly [number, number])[] = [];
    for (const b of bits) {
      this.acc |= (b ? 1 : 0) << this.accN++;
      if (this.accN === 3) { turns.push(turn8(this.acc)); this.acc = this.accN = 0; }
    }
    return this.send(turns);
  }
  /** Text as Latin-1 codes. */
  private codes(t: string): number[] {
    // MFSK's Varicode, a new line as CR LF; past Latin-1 as ?
    const codes: number[] = [];
    for (const ch of t.replace(/\r\n?|\n/g, '\n')) {
      if (ch === '\n') { codes.push(13, 10); continue; }
      const c = ch.charCodeAt(0);
      codes.push(c > 255 ? 63 : c);
    }
    return codes;
  }
  /** Joins pieces of audio. */
  private join(parts: Float32Array[]) {
    const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
    let k = 0; for (const p of parts) { out.set(p, k); k += p.length; }
    return out;
  }

  // ---- PSK-R: data bits through the code and interleaver, two BPSK symbols each
  private inlv() { return (this.rinlv ??= new Interleaver(2, rShape(this.p.mode).depth, true)); }
  /** PSK-R: each bit through the code and the interleaver gives two. */
  private rbits(data: number[]): number[] {
    const out: number[] = [];
    for (const b of data) {
      const v = this.inlv().bits(this.renc.encode(b));
      out.push(v & 1, (v >> 1) & 1);
    }
    return out;
  }
  /** Characters in MFSK's varicode, which PSK-R uses. */
  private rchars(codes: number[]): number[] { return codes.flatMap(c => variBits(c)); }
  /** fldigi's idle when there is nothing to send: a NUL, a 1 and 32 zeros */
  private static readonly RIDLE = [...variBits(0), 1, ...new Array(32).fill(0)];
  /** Bits as phase turns: 1 keeps the phase, 0 reverses it. */
  private bpsk(bits: number[]) {
    const t = bits.map(b => (b ? QPSK_TURN[2] : QPSK_TURN[0]));
    return this.carriers > 1 ? this.mcTurns(t) : this.turns(t);
  }

  // ---- multi-carrier PSK-R: symbols to the carriers in turn, sent n at a time (fldigi's tx_symbol)
  private mcq: (readonly [number, number])[] = [];
  /** symbols since the preamble began (fldigi's acc_symbols) */
  private mcAcc = 0;
  private mcRe: number[] = []; private mcIm: number[] = []; private mcPh: number[] = [];
  /** Shares phase turns among the carriers. A group that is not full waits for the next call. */
  private mcTurns(turns: (readonly [number, number])[]): Float32Array {
    const N = this.carriers, spb = this.rate / this.baud, sep = pskSep(this.p.mode) * this.baud;
    if (this.mcRe.length !== N) { this.mcRe = new Array(N).fill(1); this.mcIm = new Array(N).fill(0); this.mcPh = new Array(N).fill(0); }
    this.mcAcc += turns.length;
    this.mcq.push(...turns);
    const groups: (readonly [number, number])[][] = [];
    while (this.mcq.length >= N) groups.push(this.mcq.splice(0, N));
    const lens = groups.map(() => { const exact = spb + this.carry; const n = Math.floor(exact); this.carry = exact - n; return n; });
    const out = new Float32Array(lens.reduce((a, b) => a + b, 0));
    let k = 0;
    groups.forEach((g, gi) => {
      const n = lens[gi], buf = new Float64Array(n);
      for (let c = 0; c < N; c++) {
        const step = (2 * Math.PI * (this.p.centerHz + (c - (N - 1) / 2) * sep)) / this.rate;
        const fr = this.mcRe[c], fi = this.mcIm[c], [tc, ts] = g[c];
        const tr = fr * tc - fi * ts, ti = fr * ts + fi * tc;
        let ph = this.mcPh[c];
        for (let j = 0; j < n; j++) {
          const w = 0.5 - 0.5 * Math.cos((Math.PI * (j + 0.5)) / n);
          const a = fr * (1 - w) + tr * w, b = fi * (1 - w) + ti * w;
          buf[j] += (a * Math.cos(ph) + b * Math.sin(ph)) / N;
          ph += step;
        }
        this.mcPh[c] = ph % (2 * Math.PI);
        this.mcRe[c] = tr; this.mcIm[c] = ti;
      }
      // as fldigi: each symbol's samples scaled so the peak is 1
      let peak = 0;
      for (let j = 0; j < n; j++) peak = Math.max(peak, Math.abs(buf[j]));
      for (let j = 0; j < n; j++) out[k++] = this.level * (peak ? buf[j] / peak : 0);
    });
    return out;
  }

  /** the start of a transmission: about a second of reversals (BPSK, QPSK); PSK-R and 8PSK: fldigi's preamble */
  preamble(): Float32Array {
    this.mcq = []; this.mcAcc = 0;
    if (this.psk8fec) {
      // fldigi's clearbits(), half the preamble in reversals (no code), then zero bits through it and a NUL
      const sh = PSK8F_SHAPE[this.p.mode];
      this.fenc = new ConvEncoder(sh.k, sh.p1, sh.p2);
      this.finlv = new Interleaver(2, sh.depth, true);
      this.acc = this.accN = 0; this.fpair = -1;
      // OFDM: five NULs and a new line through the code (fldigi: "sacrificial header", the code ramping up)
      if (isOfdm(this.p.mode)) return this.fsym(this.rchars([0, 0, 0, 0, 0, 10]));
      return this.join([this.turns(new Array(sh.dcd / 2).fill(turn8(0))), this.fsym(new Array(sh.dcd).fill(0)), this.fsym(this.rchars([0]))]);
    }
    if (this.psk8) {
      this.acc = this.accN = 0;
      return this.join([this.send(new Array(PSK8_DCD[this.p.mode]).fill(turn8(0))), this.sym8(this.rchars([0]))]);
    }
    if (isPskMc(this.p.mode)) { this.mcq = []; this.mcAcc = 0; return this.bits(new Array(PSK_MC[this.p.mode].dcd).fill(0)); }
    if (!this.pskr) return this.idle(Math.round(this.baud));
    this.renc = new ConvEncoder();
    this.inlv().flush();
    const dcd = rShape(this.p.mode).dcd, data: number[] = [];
    for (let i = 0; i < dcd / 2; i++) data.push(1, 0);
    // several carriers: zeros till a whole number of symbol groups (two symbols a bit), then the NUL
    this.mcq = []; this.mcAcc = 0;
    while ((data.length * 2) % this.carriers) data.push(0);
    return this.bpsk(this.rbits([...data, ...this.rchars([0])]));
  }

  /** Audio for these data bits (BPSK: 0 = reversal; QPSK: through the code, 0s idle as reversals). */
  bits(bits: number[]): Float32Array {
    const t = bits.map(b => this.qpsk ? QPSK_TURN[this.enc.encode(b)] : b ? QPSK_TURN[2] : QPSK_TURN[0]);
    return this.carriers > 1 ? this.mcTurns(t) : this.turns(t);
  }

  /** Audio for these phase changes, each a (cos, sin) multiplier of the carrier. */
  private turns(turns: ReadonlyArray<readonly [number, number]>): Float32Array {
    const spb = this.rate / this.baud;
    const lens = turns.map(() => { const exact = spb + this.carry; const n = Math.floor(exact); this.carry = exact - n; return n; });
    const out = new Float32Array(lens.reduce((a, b) => a + b, 0));
    const step = (2 * Math.PI * this.p.centerHz) / this.rate;
    const pilot = this.p.pilot && this.psk8 ? 10 ** (PSK8_PILOT_DB / 20) : 0;
    const pstep = (2 * Math.PI * (this.p.centerHz - this.baud)) / this.rate;
    let k = 0;
    turns.forEach(([tc, ts], i) => {
      const n = lens[i];
      const fr = this.re, fi = this.im;
      const tr = fr * tc - fi * ts, ti = fr * ts + fi * tc;
      for (let j = 0; j < n; j++) {
        // from the old phase to the new along half a cosine: through zero mid-symbol on a reversal
        const w = 0.5 - 0.5 * Math.cos((Math.PI * (j + 0.5)) / n);
        const a = fr * (1 - w) + tr * w, b = fi * (1 - w) + ti * w;
        let v = a * Math.cos(this.phase) + b * Math.sin(this.phase);   // as fldigi
        if (pilot) {
          // fldigi's tx_carriers: the pilot added, then the sum divided by 1 + its level
          v = (v + pilot * Math.cos(this.pilotPh)) / (1 + pilot);
          this.pilotPh = (this.pilotPh + pstep) % (2 * Math.PI);
        }
        out[k++] = this.level * v;
        this.phase += step;
      }
      this.phase %= 2 * Math.PI;
      this.re = tr; this.im = ti;
    });
    return out;
  }

  /** Text to audio, coded as the mode wants it. */
  text(t: string) {
    if (this.psk8fec) return this.fsym(this.rchars(this.codes(t)));
    if (this.psk8) return this.sym8(this.rchars(this.codes(t)));
    if (!this.pskr) return this.bits(encodeVaricode(t));
    return this.bpsk(this.rbits(this.rchars(this.codes(t))));
  }
  /** reversals: preamble and the idle between typed characters (PSK-R: fldigi's idle, at least this many symbols) */
  idle(symbols: number) {
    if (this.psk8 || this.psk8fec) {
      // (data bits a symbol: 8PSK 3, with FEC about 2 (xPSK 1); several carriers send that many at once)
      const data: number[] = [];
      while (data.length < symbols * this.carriers * (this.xpsk ? 1 : this.psk8fec ? 2 : 3)) data.push(...PskModulator.RIDLE);
      return this.psk8fec ? this.fsym(data) : this.sym8(data);
    }
    if (!this.pskr) return this.bits(new Array(symbols).fill(0));
    const data: number[] = [];
    while (data.length * 2 < symbols) data.push(...PskModulator.RIDLE);
    return this.bpsk(this.rbits(data));
  }
  /** steady carrier (no phase changes) */
  carrier(symbols: number) { const t = new Array(symbols).fill(QPSK_TURN[2]); return this.carriers > 1 ? this.mcTurns(t) : this.turns(t); }
  /**
   * The end of a transmission, faded out. BPSK: a few reversals to end the last character, then
   * steady carrier, as fldigi. QPSK: zeros through the code (fldigi sends 32), which push the last
   * character out of the other side's decoder.
   */
  postamble(): Float32Array {
    if (this.qpsk) return PskModulator.fadeOut(this.idle(Math.max(32, QPSK_DELAY + 8)), this.rate);
    // 8PSK: three NULs (fldigi's tx_flush), then 97 steady-carrier symbols
    // 8PSK with FEC: fldigi's flush, NULs through the code
    if (this.psk8fec) return PskModulator.fadeOut(this.fsym(this.rchars(new Array(PSK8F_SHAPE[this.p.mode].flush).fill(0))), this.rate);
    if (this.psk8) return PskModulator.fadeOut(this.join([this.sym8(this.rchars([0, 0, 0])), this.send(new Array(97).fill(turn8(4)))]), this.rate);
    // PSK-R: 1 1 pairs through the code (fldigi's tx_flush), which push the last character out of the
    // interleaver and the other side's decoder
    if (this.pskr) {
      // several carriers: fldigi first sends zero bits for what the last group lacks (ovhd_symbols), which
      // makes the last character unreadable (its code then ends in more zeros); ones do the same job
      const ovhd = (this.carriers - this.mcq.length) % this.carriers;
      const bits = new Array(Math.floor(ovhd / 2) + rShape(this.p.mode).dcd).fill(1);
      return PskModulator.fadeOut(this.bpsk(this.rbits(bits)), this.rate);
    }
    // several carriers: fldigi's DCD length in steady symbols (which also sends the last part group)
    if (isPskMc(this.p.mode)) return PskModulator.fadeOut(this.carrier(PSK_MC[this.p.mode].dcd), this.rate);
    const a = this.idle(4), b = PskModulator.fadeOut(this.carrier(Math.round(this.baud / 2)), this.rate);
    const out = new Float32Array(a.length + b.length);
    out.set(a); out.set(b, a.length);
    return out;
  }

  /** Ramp the last few ms down to silence (key-up without a click). */
  static fadeOut(w: Float32Array, rate = 48000, ms = 20) {
    const n = Math.min(w.length, Math.round((rate * ms) / 1000));
    for (let i = 0; i < n; i++) w[w.length - n + i] *= 0.5 + 0.5 * Math.cos((Math.PI * (i + 1)) / n);
    return w;
  }
}

// ---------------------------------------------------------------- receive

/** Receiver settings. */
export interface PskDemodOptions extends PskParams {
  /** 0..1: print only while the signal is at least this clear (0 = everything) */
  squelch?: number;
  /** keep the carrier in tune, ± this many Hz (0 = off) */
  afcHz?: number;
}

/** 24 filtered samples per symbol up to PSK500; PSK1000 has 12 (the sound card gives 12 kHz) */
const SPS = 24;
/** baseband samples for the coarse frequency search: 0.68 s at PSK31, 0.34 s at PSK63 */
const SEARCH_N = 512;

/** Windowed-sinc low-pass, `n` taps, cutoff as a fraction of the sample rate. */
function lowpass(n: number, cutoff: number): Float64Array {
  const h = new Float64Array(n);
  const m = (n - 1) / 2;
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const x = i - m;
    const sinc = x === 0 ? 2 * cutoff : Math.sin(2 * Math.PI * cutoff * x) / (Math.PI * x);
    const win = 0.42 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1)) + 0.08 * Math.cos((4 * Math.PI * i) / (n - 1));   // Blackman
    h[i] = sinc * win;
    sum += h[i];
  }
  for (let i = 0; i < n; i++) h[i] /= sum;
  return h;
}

/**
 * Sound card samples (12 kHz) in, characters out (callback).
 * `quality` is how clean the last symbols' phase changes were (0 noise .. 1 perfect), for the meter;
 * `offsetHz` is how far the AFC has pulled from the set frequency.
 */
export class PskDemodulator {
  private o: Required<PskDemodOptions>;
  private decim = 16;
  private ncoPh = 0;
  private afc = 0;               // Hz added to the set frequency
  private accI = 0; private accQ = 0; private accN = 0;
  private fir: Float64Array = new Float64Array(1);
  private bufI: Float64Array = new Float64Array(1); private bufQ: Float64Array = new Float64Array(1);
  private bi = 0;
  private since = 0;             // filtered samples since the last symbol was read
  private sps = SPS;             // filtered samples per symbol
  private period = SPS;          // filtered samples until the next one (sps ± 1 while the timing moves)
  private mag = new Float64Array(SPS);   // average amplitude by position after the read point
  private prevI = 0; private prevQ = 0;
  private varicode = new VaricodeDecoder();
  private viterbi = new QpskViterbi();
  /** QPSK: each symbol in the decoder, as its match (cosine) to the four code values, to check the bits decided */
  private held = new Float64Array(QPSK_DELAY * 4);
  private hi = 0;
  private reenc = new QpskEncoder();
  private match = 0.6;
  private level = 0;             // average size of the phase-change vectors (QPSK soft decisions)
  private qual = 0;
  private outside = false;       // the last search put the carrier past the AFC range: print nothing
  // coarse search: recent baseband (before the filter), to find the signal's centre while not locked
  private ringI = new Float64Array(SEARCH_N); private ringQ = new Float64Array(SEARCH_N);
  private ringPos = 0; private ringFill = 0;
  private symbols = 0;
  /** 8PSK: MFSK Varicode, and fldigi's DCD from the symbols (on: a run of 0s, the preamble; off: a run of 4s, the end) */
  private vari8 = new VariDecoder();
  private last8: number[] = [];
  private good8 = 0;
  private dcd8 = false;
  /** 8PSK: the end (a run of 4s) was seen: nothing until a new preamble or the signal goes and comes back */
  private ended8 = false;
  /** 8PSK: the locked search's misses in a row (signed) */
  private miss8 = 0;
  /** 8PSK: symbols in a row with the quality low */
  private low8 = 0;
  /** 8PSK: the symbols' second and fourth moments, and the SNR (per symbol) from them */
  private m2 = 0; private m4 = 0; private mN = 0; snr8 = 0;
  private lock8 = false;
  /** 8PSK: spaces held back (the end's steady carrier reads as spaces) until a character follows */
  private spaces8 = '';
  /** PSK-R: per pairing of the symbols (fldigi's dec and dec2), the deinterleaver, decoder and Varicode */
  private rx: { inlv: Interleaver[]; vit: SoftViterbi[]; vari: VariDecoder[]; fit: number[]; prev: number; state: number; amp: number; slow: number; on: boolean; hold: number; ones: number[] } | null = null;
  /**
   * 8PSK with FEC: per pairing of the soft bits, the deinterleaver, decoder and Varicode; on/hold/ended, the
   * gate; since/nuls, NULs close together (the end); lastq, the last phase quality; hist/t/renc/agree, the
   * received pairs, re-encoded decisions and how well they agree (the fit)
   */
  private frx: { inlv: Interleaver[]; vit: SoftViterbi[]; vari: VariDecoder[]; prev: number; state: number; ended: boolean; on: boolean; hold: number; since: number[]; nuls: number[]; lastq: number; hist: Uint8Array[]; t: number[]; renc: ConvEncoder[]; agree: number[] } | null = null;
  /** PSK-R: how well the better pairing's decoder fits the symbols (about 0.35 for noise … 1 clean) */
  private fecFit = 0;
  quality = 0;

  /**
   * the input's sample rate; this.rate is the working one. 8PSK1200F (16000 / 13 baud) is 9.75 samples a
   * symbol at 12 kHz: too few, and not a whole number, for the timing. It is taken to fldigi's 16 kHz
   * (4 / 3: zeros between, a low-pass, every third), 13 samples a symbol.
   */
  private inRate: number;
  private up = 1;
  private upFir: Float64Array = new Float64Array(0); private upBuf: Float64Array = new Float64Array(0); private upPos = 0; private upN = 0;
  /** `onChar` gets each character with its quality. */
  constructor(o: PskDemodOptions, private onChar: (ch: string, quality: number) => void, private rate = 12000) {
    this.inRate = rate;
    this.o = { squelch: 0, afcHz: 25, ...Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) } as Required<PskDemodOptions>;
    this.setup();
  }

  /** How far the AFC has moved from the frequency set. */
  get offsetHz() { return this.afc; }
  /** The settings in use (a copy). */
  get params(): Required<PskDemodOptions> { return { ...this.o }; }

  /** Changes settings; a new mode or frequency starts the receiver over. */
  set(p: Partial<PskDemodOptions>) {
    const retune = (p.mode !== undefined && p.mode !== this.o.mode) || (p.centerHz !== undefined && p.centerHz !== this.o.centerHz);
    Object.assign(this.o, Object.fromEntries(Object.entries(p).filter(([, v]) => v !== undefined)));
    if (retune) this.setup();
  }

  /** Sets up filters, decoders and buffers for the mode. */
  private setup() {
    const baud = PSK_BAUD[this.o.mode];
    this.up = this.inRate / baud < 12 ? 4 / 3 : 1;
    this.rate = this.inRate * this.up;
    // (designed at 4 × the input rate: pass to 0.23 of the input rate, about 2.8 kHz past the 1500 Hz centre)
    this.upFir = lowpass(61, 0.23 / 4); this.upBuf = new Float64Array(16); this.upPos = 0; this.upN = 0;
    this.decim = Math.max(1, Math.floor(this.rate / (baud * SPS)));   // 16 for PSK31, 8 for PSK63 … 1 for PSK500 and PSK1000
    this.sps = Math.round(this.rate / (this.decim * baud));           // 24, PSK1000: 12
    this.mag = new Float64Array(this.sps);
    // pass about ±1 baud around the carrier, over four symbols
    const fs = this.rate / this.decim;
    this.fir = lowpass(4 * this.sps + 1, (1.0 * baud) / fs);
    this.bufI = new Float64Array(this.fir.length); this.bufQ = new Float64Array(this.fir.length);
    // several carriers (1.4 baud apart, OFDM 2): each its own mixer and a narrower filter (± half that, over 8 symbols)
    const N = pskCarriers(this.o.mode), sep = pskSep(this.o.mode);
    this.mc = N > 1 ? {
      n: N, sep: sep * baud, fir: lowpass(8 * this.sps + 1, ((sep / 2) * baud) / fs),
      ph: new Float64Array(N), accI: new Float64Array(N), accQ: new Float64Array(N),
      bufI: Array.from({ length: N }, () => new Float64Array(8 * this.sps + 1)), bufQ: Array.from({ length: N }, () => new Float64Array(8 * this.sps + 1)),
      I: new Float64Array(N), Q: new Float64Array(N), prevI: new Float64Array(N), prevQ: new Float64Array(N), cs: 0, sn: 0,
    } : null;
    this.bi = 0; this.since = 0; this.period = this.sps; this.accI = this.accQ = this.accN = 0;
    this.mag.fill(0);
    this.afc = 0;
    this.ringPos = this.ringFill = this.symbols = 0;
    this.prevI = this.prevQ = 0;
    this.outside = false;
    this.qual = this.quality = 0;
    this.varicode.reset();
    this.viterbi.reset();
    this.held.fill(0); this.hi = 0; this.level = 0; this.reenc = new QpskEncoder(); this.match = 0.6;
    const r = isPskr(this.o.mode) || isPskrMc(this.o.mode) ? rShape(this.o.mode) : null;
    this.rx = r && {
      inlv: [new Interleaver(2, r.depth, false), new Interleaver(2, r.depth, false)],
      vit: [new SoftViterbi(), new SoftViterbi()], vari: [new VariDecoder(), new VariDecoder()],
      fit: [255, 255], prev: 128, state: 0, amp: 0, slow: 0, on: false, hold: 0, ones: [0, 0],
    };
    const f = is8pskFec(this.o.mode) ? PSK8F_SHAPE[this.o.mode] : null;
    this.frx = f && {
      inlv: [new Interleaver(2, f.depth, false), new Interleaver(2, f.depth, false)],
      vit: [new SoftViterbi(f.k, f.p1, f.p2, fecDelay(f)), new SoftViterbi(f.k, f.p1, f.p2, fecDelay(f))],
      vari: [new VariDecoder(), new VariDecoder()],
      prev: 128, state: 0, ended: false, on: false, hold: 0, since: [0, 0], nuls: [0, 0], lastq: 0,
      hist: [new Uint8Array(2 * (fecDelay(f) + 8)), new Uint8Array(2 * (fecDelay(f) + 8))], t: [0, 0],
      renc: [new ConvEncoder(f.k, f.p1, f.p2), new ConvEncoder(f.k, f.p1, f.p2)], agree: [0.5, 0.5],
    };
    this.fecFit = 0; this.ofdmAge = 0; this.ofq = { n: 0, m2: 0, m4: 0 };
    this.vari8.reset(); this.last8 = []; this.good8 = 0; this.low8 = 0; this.lock8 = false; this.m2 = this.m4 = this.snr8 = this.mN = 0; this.dcd8 = false; this.ended8 = false; this.spaces8 = '';
  }

  /** phases per symbol: 2 for BPSK, 4 for QPSK, 8 for 8PSK (the power that takes the data out) */
  private get order() { return isQpsk(this.o.mode) || isXpsk(this.o.mode) ? 4 : is8psk(this.o.mode) ? 8 : 2; }

  /** Takes audio, resampled first for the fastest modes, and mixes the carrier down. */
  push(samples: Int16Array | Float32Array) {
    const scale = samples instanceof Int16Array ? 1 / 32768 : 1;
    if (this.o.pilot && this.o.afcHz > 0 && this.o.mode.startsWith('8PSK')) this.pilotAfc(samples, scale);
    if (this.mc) { this.pushMc(samples, scale); return; }
    const twoPi = 2 * Math.PI;
    const xs = this.up === 1 ? null : this.resample(samples, scale);
    const len = xs ? xs.length : samples.length;
    for (let k = 0; k < len; k++) {
      const x = xs ? xs[k] : samples[k] * scale;
      this.accI += x * Math.cos(this.ncoPh);
      this.accQ -= x * Math.sin(this.ncoPh);
      this.ncoPh += (twoPi * (this.o.centerHz + this.afc)) / this.rate;
      if (this.ncoPh > twoPi) this.ncoPh -= twoPi;
      if (++this.accN < this.decim) continue;
      this.filtered(this.accI / this.decim, this.accQ / this.decim);
      this.accI = this.accQ = this.accN = 0;
    }
  }

  /**
   * 8PSK with fldigi's pilot (its vestigial_afc): 11 bins 1 Hz apart around where the pilot should be (a baud
   * below the carrier), over 1 s; the strongest, if the same twice running and well above the rest, retunes
   * by its distance from the middle. fldigi takes the strongest bin without the second check; here a signal
   * with no pilot (or noise) leaves the tuning alone.
   */
  private pil = { n: 0, re: new Float64Array(11), im: new Float64Array(11), ph: new Float64Array(11), last: -1 };
  /** 8PSK's pilot tone: measures 11 frequencies around it and tunes to the strongest. */
  private pilotAfc(samples: Int16Array | Float32Array, scale: number) {
    const P = this.pil, L = this.inRate, baud = PSK_BAUD[this.o.mode];
    for (let k = 0; k < samples.length; k++) {
      const x = samples[k] * scale;
      for (let b = 0; b < 11; b++) {
        P.re[b] += x * Math.cos(P.ph[b]); P.im[b] -= x * Math.sin(P.ph[b]);
        P.ph[b] += (2 * Math.PI * (this.o.centerHz + this.afc - baud + (b - 5))) / L;
        if (P.ph[b] > 2 * Math.PI) P.ph[b] -= 2 * Math.PI;
      }
      if (++P.n < L) continue;
      let best = 0, sum = 0;
      const m = Array.from(P.re, (r, b) => Math.hypot(r, P.im[b]));
      for (let b = 0; b < 11; b++) { sum += m[b]; if (m[b] > m[best]) best = b; }
      // well above the rest: four times the others' average
      const clear = m[best] > (4 * (sum - m[best])) / 10;
      if (clear && best === P.last && best !== 5) {
        this.afc = Math.max(-this.o.afcHz, Math.min(this.o.afcHz, this.afc + (best - 5)));
      }
      P.last = clear ? best : -1;
      P.n = 0; P.re.fill(0); P.im.fill(0); P.ph.fill(0);
    }
  }

  /** several carriers: what each needs, and the last filtered and previous symbol per carrier */
  private mc: { n: number; sep: number; fir: Float64Array; ph: Float64Array; accI: Float64Array; accQ: Float64Array; bufI: Float64Array[]; bufQ: Float64Array[]; I: Float64Array; Q: Float64Array; prevI: Float64Array; prevQ: Float64Array; cs: number; sn: number; on?: boolean; slowC?: number; slowS?: number } | null = null;

  /** several carriers: mix each down, decimate, filter; the timing from them all together (as fldigi) */
  private pushMc(samples: Int16Array | Float32Array, scale: number) {
    const mc = this.mc!, N = mc.n, twoPi = 2 * Math.PI, nf = mc.fir.length;
    for (let k = 0; k < samples.length; k++) {
      const x = samples[k] * scale;
      for (let c = 0; c < N; c++) {
        mc.accI[c] += x * Math.cos(mc.ph[c]);
        mc.accQ[c] -= x * Math.sin(mc.ph[c]);
        mc.ph[c] += (twoPi * (this.o.centerHz + this.afc + (c - (N - 1) / 2) * mc.sep)) / this.rate;
        if (mc.ph[c] > twoPi) mc.ph[c] -= twoPi;
      }
      if (++this.accN < this.decim) continue;
      this.accN = 0;
      let mag = 0;
      for (let c = 0; c < N; c++) {
        const bI = mc.bufI[c], bQ = mc.bufQ[c];
        bI[this.bi] = mc.accI[c] / this.decim; bQ[this.bi] = mc.accQ[c] / this.decim;
        mc.accI[c] = mc.accQ[c] = 0;
        let I = 0, Q = 0;
        for (let j = 0, q = (this.bi + 1) % nf; j < nf; j++, q = (q + 1) % nf) { I += mc.fir[j] * bI[q]; Q += mc.fir[j] * bQ[q]; }
        mc.I[c] = I; mc.Q[c] = Q;
        mag += Math.hypot(I, Q);
      }
      this.bi = (this.bi + 1) % nf;
      // symbol timing as one carrier's, from the carriers' summed size
      const j = this.since % this.sps;
      this.mag[j] = this.mag[j] * 0.95 + mag * 0.05;
      if (++this.since < this.period) continue;
      this.since = 0;
      this.mcSymbol();
      let best = 0;
      for (let q = 1; q < this.sps; q++) if (this.mag[q] > this.mag[best]) best = q;
      const now = (this.period - 1) % this.sps;
      const d = ((best - now + this.sps + this.sps / 2) % this.sps) - this.sps / 2;
      this.period = this.sps + Math.sign(d);
      const shift = (now + 1) % this.sps;
      if (shift) { const m = Float64Array.from(this.mag); for (let q = 0; q < this.sps; q++) this.mag[q] = m[(q + shift) % this.sps]; }
    }
  }

  /** several carriers: each carrier's phase change, lowest first, into the PSK-R decoder (fldigi's order) */
  private mcSymbol() {
    const mc = this.mc!, N = mc.n, ord = this.order, xp = isXpsk(this.o.mode);
    const re = new Float64Array(N), im = new Float64Array(N);
    let cs = 0, sn = 0, any = false;
    for (let c = 0; c < N; c++) {
      const I = mc.I[c], Q = mc.Q[c];
      re[c] = I * mc.prevI[c] + Q * mc.prevQ[c];
      im[c] = Q * mc.prevI[c] - I * mc.prevQ[c];
      mc.prevI[c] = I; mc.prevQ[c] = Q;
      const m = Math.hypot(re[c], im[c]);
      // (xPSK's points are at 45° + 90° k: to the 4th power they all read 180°)
      if (m > 0) { any = true; const ph = ord * Math.atan2(im[c], re[c]) + (xp ? Math.PI : 0); cs += Math.cos(ph); sn += Math.sin(ph); }
    }
    if (!any) return;
    // tuning: the carriers' phase changes squared (the data taken out), averaged over the carriers and about
    // 10 symbols; off tune they all turn the same way, so its size says a signal is there and its angle how far off
    mc.cs = mc.cs * 0.9 + (cs / N) * 0.1; mc.sn = mc.sn * 0.9 + (sn / N) * 0.1;
    this.qual = mc.cs;
    // plain (no code): also a slower average (about 50 symbols, however many carriers) for whether a signal is
    // there; its size does not depend on the tuning. The AFC moves only once it clearly is: in noise the quick
    // one passes 0.3 now and then, and the AFC would chase the noise until its phases looked clean
    const a = Math.min(0.5, 0.02 * N);
    mc.slowC = (mc.slowC ?? 0) * (1 - a) + (cs / N) * a; mc.slowS = (mc.slowS ?? 0) * (1 - a) + (sn / N) * a;
    const found = this.rx !== null || mc.on || Math.hypot(mc.slowC, mc.slowS) > 0.42;
    // OFDM: within half a phase step of the frequency (further, every symbol turns a whole step more and still
    // looks clean, as 8PSK's alias)
    const lim = isOfdm(this.o.mode) ? Math.min(this.o.afcHz, PSK_BAUD[this.o.mode] / (2 * ord)) : this.o.afcHz;
    if (this.o.afcHz > 0 && found && Math.hypot(mc.cs, mc.sn) > 0.3) {
      const hz = (Math.atan2(mc.sn, mc.cs) / ord) * PSK_BAUD[this.o.mode] / (2 * Math.PI);
      this.afc = Math.max(-lim, Math.min(lim, this.afc + hz * 0.1));
    }
    if (this.rx) { for (let c = 0; c < N; c++) this.pskrSymbol(re[c], im[c], mc.I[c] * mc.I[c] + mc.Q[c] * mc.Q[c]); return; }
    if (ord !== 2) { this.ofdmSymbols(re, im); return; }
    // plain (no code): each carrier's bit, lowest first, into PSK's Varicode; printed as one carrier's BPSK.
    // A group far below the signal's usual size is its fading tail (or silence): no bits, so it prints no junk
    this.quality = Math.max(0, mc.cs);
    let pw = 0;
    for (let c = 0; c < N; c++) pw += mc.I[c] * mc.I[c] + mc.Q[c] * mc.Q[c];
    this.level = this.level ? this.level + (pw - this.level) / 50 : pw;
    if (pw < this.level * 0.1) return;
    // on above 0.42, off below 0.2, from the slower average: noise seldom reaches it. While off, what the decoder
    // holds is noise or start-up: drop it, so it cannot join the first character
    mc.on = mc.on ? mc.slowC >= 0.2 : mc.slowC >= 0.42;
    if (!mc.on) { this.varicode.reset(); return; }
    for (let c = 0; c < N; c++) {
      const ch = this.varicode.push(re[c] > 0 ? 1 : 0);
      if (ch && !this.outside && mc.cs >= this.o.squelch) this.onChar(ch, mc.cs);
    }
  }

  /** OFDM: carrier-symbols since the signal came (its SNR last below the off level), to start the hold from */
  private ofdmAge = 0;
  private ofq = { n: 0, m2: 0, m4: 0 };
  /**
   * OFDM: each carrier's phase change, lowest first, as one carrier's 8PSK (or xPSK) would be read (fldigi's
   * rx_symbol per carrier, in that order). The SNR from all the carriers' sizes, as 8PSK's; with FEC the gate
   * opens on it (fldigi's OFDM has no reversals to start on), and what came in before the signal is held back
   * only until it has gone through the deinterleaver counted from when the signal came, not from the gate.
   */
  private ofdmSymbols(re: Float64Array, im: Float64Array) {
    const mc = this.mc!, N = mc.n;
    for (let c = 0; c < N; c++) {
      const pw = mc.I[c] * mc.I[c] + mc.Q[c] * mc.Q[c];
      const w = 1 / Math.min(200 * N, ++this.mN);
      this.m2 += (pw - this.m2) * w; this.m4 += (pw * pw - this.m4) * w;
    }
    const dd = 2 * this.m2 * this.m2 - this.m4;
    this.snr8 = dd > 0 && this.m2 > Math.sqrt(dd) ? Math.sqrt(dd) / (this.m2 - Math.sqrt(dd)) : dd > 0 ? 100 : 0;
    this.low8 = this.qual < 0.25 ? this.low8 + 1 : 0;
    // when the signal came: the same SNR over the last 8 groups only (the one above, over 200, is slow to rise
    // from noise or silence)
    const o = this.ofq;
    for (let c = 0; c < N; c++) {
      const pw = mc.I[c] * mc.I[c] + mc.Q[c] * mc.Q[c], w = 1 / Math.min(8 * N, ++o.n);
      o.m2 += (pw - o.m2) * w; o.m4 += (pw * pw - o.m4) * w;
    }
    const df = 2 * o.m2 * o.m2 - o.m4, fast = df > 0 && o.m2 > Math.sqrt(df) ? Math.sqrt(df) / (o.m2 - Math.sqrt(df)) : df > 0 ? 100 : 0;
    this.ofdmAge = fast < FEC8_OFF ? 0 : this.ofdmAge ? this.ofdmAge + N : N * OFDM_LAG;
    const fx = this.frx;
    if (!fx) {
      if (this.good8 >= 24) this.lock8 = true;
      if (this.low8 >= 256) this.lock8 = false;
      for (let c = 0; c < N; c++) this.psk8Symbol(re[c], im[c]);
      return;
    }
    const sh = PSK8F_SHAPE[this.o.mode];
    this.lock8 = this.lock8 ? this.snr8 >= FEC8_OFF : this.snr8 > FEC8_ON;
    if (this.snr8 < FEC8_OFF) { fx.on = false; fx.ended = false; }
    else if (this.snr8 > FEC8_ON && !fx.ended && !fx.on) {
      this.fecOn();
      // pairs a symbol: xPSK 1, 8PSK 1.5, punctured 2
      const pairs = isXpsk(this.o.mode) ? 1 : sh.punct ? 2 : 1.5;
      fx.hold = Math.max(0, fx.hold - Math.floor(this.ofdmAge * pairs));
    }
    for (let c = 0; c < N; c++) { if (isXpsk(this.o.mode)) this.xpskSymbol(re[c], im[c]); else this.fecSymbol(re[c], im[c]); }
  }
  /** OFDM 500F (fldigi's xPSK with FEC): the quarter the phase change is in, and its two soft bits from fldigi's
   *  table, less sure the nearer the phase is to a quarter's edge (the points are mid-quarter), none near it */
  private xpskSymbol(re: number, im: number) {
    const fx = this.frx!, sh = PSK8F_SHAPE[this.o.mode];
    let phase = Math.atan2(-im, re);
    if (phase < 0) phase += 2 * Math.PI;
    const pos = Math.trunc(phase / (Math.PI / 2)) & 3;
    const pq = Math.abs(Math.cos(2 * phase));
    const q = (pq + fx.lastq) / 2;
    fx.lastq = pq;
    let err = Math.trunc(128 * q), none = false;
    if (err < 128 / 3) err = 0;
    else if (err > 128 - 128 / 8) none = true;
    else err = Math.trunc(err / 2);
    for (let i = 1; i >= 0; i--) {
      const v = XGRAY_SOFT[pos][i];
      this.fecSoft(none ? 128 : v > 128 ? v - err : v + err, sh);
    }
  }

  /** 4 / 3 the rate: at 4 × the input there are three zeros between samples; low-pass; keep every third */
  private resample(samples: Int16Array | Float32Array, scale: number): Float64Array {
    const h = this.upFir, L = 4, M = 3, taps = h.length, B = this.upBuf.length;
    const out: number[] = [];
    for (let i = 0; i < samples.length; i++) {
      this.upBuf[this.upPos] = samples[i] * scale;
      this.upPos = (this.upPos + 1) % B;
      // the 4 high-rate instants since this input sample: output those that fall on every third
      for (let ph = 0; ph < L; ph++) {
        if (this.upN++ % M !== 0) continue;
        // y = L × sum over the input samples x[i - m] of h[ph + L·m]
        let y = 0;
        for (let m = 0; ph + L * m < taps && m < B; m++) y += h[ph + L * m] * this.upBuf[(this.upPos - 1 - m + 2 * B) % B];
        out.push(y * L);
      }
    }
    return Float64Array.from(out);
  }

  /** One baseband sample: filters it and finds the symbol timing from the amplitude. */
  private filtered(i0: number, q0: number) {
    this.ringI[this.ringPos] = i0; this.ringQ[this.ringPos] = q0;
    this.ringPos = (this.ringPos + 1) % SEARCH_N;
    if (this.ringFill < SEARCH_N) this.ringFill++;
    const n = this.fir.length;
    this.bufI[this.bi] = i0; this.bufQ[this.bi] = q0;
    this.bi = (this.bi + 1) % n;
    let I = 0, Q = 0;
    for (let j = 0, p = this.bi; j < n; j++, p = (p + 1) % n) { I += this.fir[j] * this.bufI[p]; Q += this.fir[j] * this.bufQ[p]; }

    // symbol timing: the amplitude is largest mid-symbol (reversals dip to zero at the edges), so
    // read where the average amplitude peaks. mag[j] is the average j samples after the read point.
    const j = this.since % this.sps;
    this.mag[j] = this.mag[j] * 0.95 + Math.hypot(I, Q) * 0.05;
    if (++this.since < this.period) return;
    this.since = 0;
    this.symbol(I, Q);   // the read point is the sample just taken: offset period-1 ≡ "now"
    // where is the peak, relative to now? (-this.sps/2 .. this.sps/2)
    let best = 0;
    for (let k = 1; k < this.sps; k++) if (this.mag[k] > this.mag[best]) best = k;
    const now = (this.period - 1) % this.sps;
    const d = ((best - now + this.sps + this.sps / 2) % this.sps) - this.sps / 2;
    // move at most one sample per symbol, so noise doesn't make the timing jump
    const step = Math.sign(d);
    this.period = this.sps + step;
    // keep mag[] relative to the new read point: offset k now means k - (now + 1) of the old one
    const shift = (now + 1) % this.sps;
    if (shift) { const m = Float64Array.from(this.mag); for (let k = 0; k < this.sps; k++) this.mag[k] = m[(k + shift) % this.sps]; }
  }

  /** One symbol: its phase turn becomes bits, and corrects the AFC and the quality. */
  private symbol(I: number, Q: number) {
    // phase change since the last symbol: near 0 = bit 1, near 180° = bit 0
    const re = I * this.prevI + Q * this.prevQ;
    const im = Q * this.prevI - I * this.prevQ;
    this.prevI = I; this.prevQ = Q;
    const m = Math.hypot(re, im);
    const qpsk = this.order === 4;
    // silence (or what the filter leaves after the signal fades: far below the signal's usual size) is no
    // symbol: QPSK keeps the decoder moving with no preference, so the end of a transmission prints no junk
    if (m === 0 || (qpsk && this.level > 0 && m < this.level * 0.05)) { if (qpsk) this.decodeQpsk([0, 0, 0, 0], [0, 0, 0, 0]); return; }
    // the phase change to the power of the order (2 or 4) takes the data out: what is left is
    // tuning error (and noise). BPSK: its cosine averages 1 for a clean signal and 0 for noise. QPSK:
    // too noisy for that on weak signals; the quality comes from the decoded bits (decodeQpsk)
    const ph = Math.atan2(im, re) * this.order;
    const cN = Math.cos(ph), sN = Math.sin(ph);
    if (!qpsk) { this.qual = this.qual * 0.9 + cN * 0.1; this.quality = Math.max(0, this.qual); }
    // (8PSK with FEC copies far below where the phase looks clean: while locked, a slower loop)
    const fecLock = this.frx !== null && this.lock8;
    if (this.o.afcHz > 0 && (this.qual > 0.3 || fecLock)) {
      const err = Math.atan2(sN, cN) / this.order;                      // radians per symbol
      const hz = err * PSK_BAUD[this.o.mode] / (2 * Math.PI);
      this.afc = Math.max(-this.o.afcHz, Math.min(this.o.afcHz, this.afc + hz * (this.qual > 0.3 ? 0.1 : 0.02)));
    }
    // look for the signal's centre near the set frequency: every 8 symbols while not locked, and every
    // 32 when locked, because half a baud off (15.6 Hz at PSK31; a quarter for QPSK) every symbol turns
    // a whole step more and the phase looks perfectly clean: only the spectrum shows the carrier is elsewhere
    if (this.o.afcHz > 0 && this.ringFill === SEARCH_N && ++this.symbols % (this.qual < 0.5 ? 8 : 32) === 0) this.search(this.order === 8 ? this.lock8 : this.qual >= 0.5);
    if (this.rx) { this.pskrSymbol(re, im, I * I + Q * Q); return; }
    if (this.order === 8) {
      // the signal's SNR from the symbols' size alone (M2M4: noise's size varies, PSK's mid-symbol does not)
      const pw = I * I + Q * Q;
      const w = 1 / Math.min(200, ++this.mN);   // (an average from the first symbol, then over the last 200 or so)
      this.m2 += (pw - this.m2) * w; this.m4 += (pw * pw - this.m4) * w;
      const dd = 2 * this.m2 * this.m2 - this.m4;
      this.snr8 = dd > 0 && this.m2 > Math.sqrt(dd) ? Math.sqrt(dd) / (this.m2 - Math.sqrt(dd)) : dd > 0 ? 100 : 0;
      // 8PSK's quality dips a lot on a weak signal: locked after a clean run, unlocked only after a long low
      this.low8 = this.qual < 0.25 ? this.low8 + 1 : 0;
      if (this.frx) this.lock8 = this.lock8 ? this.snr8 >= FEC8_OFF : this.snr8 > FEC8_ON;
      else {
        if (this.good8 >= 24) this.lock8 = true;
        if (this.low8 >= 256) this.lock8 = false;
      }
      this.psk8Symbol(re, im);
      return;
    }
    if (qpsk) {
      // how well this phase change matches each code value's (fldigi's carrier is our conjugate, so
      // their (cos, sin) turn is our (re, -im)), scaled by the signal's usual size
      this.level = this.level ? this.level * 0.98 + m * 0.02 : m;
      const match = QPSK_TURN.map(([tc, ts]) => re * tc - im * ts);
      this.decodeQpsk(match.map(x => x / this.level), match.map(x => x / m));
      return;
    }
    const ch = this.varicode.push(re > 0 ? 1 : 0);
    // below 0.25 it is noise, or the first symbols before the filter and timing have settled
    if (ch && !this.outside && this.qual >= Math.max(0.25, this.o.squelch)) this.onChar(ch, this.qual);
  }

  /** 8PSK: the nearest eighth of the phase change, 180° off (fldigi's rx_symbol with _disablefec), lowest bit first */
  private psk8Symbol(re: number, im: number) {
    // (our mix is the conjugate of fldigi's: its phase change is our -im)
    let phase = Math.atan2(-im, re) - Math.PI;
    if (phase < 0) phase += 2 * Math.PI;
    const sym = Math.round(phase / (Math.PI / 4)) & 7;
    // the last 16 symbols: the preamble is (nearly) all 0s, the end (nearly) all 4s; counted, so a few
    // symbols lost in noise do not hide them (the idle's 32 zero bits make only about 10 0s)
    this.last8.push(sym);
    if (this.last8.length > 16) this.last8.shift();
    const n0 = this.last8.filter(x => x === 0).length, n4 = this.last8.slice(-10).filter(x => x === 4).length;
    // the preamble read as a run of 1s or 7s: tuned an eighth of a baud off, where every symbol turns one
    // step more and still looks clean; step back at once
    const n1 = this.last8.filter(x => x === 1).length, n7 = this.last8.filter(x => x === 7).length;
    if ((n1 >= 14 || n7 >= 14) && this.o.afcHz > 0 && this.qual > 0.3 && !isOfdm(this.o.mode)) {
      const a = this.afc + ((n1 >= 14 ? 1 : -1) * ALIAS8_SIGN * PSK_BAUD[this.o.mode]) / 8;
      this.afc = Math.max(-this.o.afcHz, Math.min(this.o.afcHz, a));
      this.last8 = [];
      this.fecRehold();
      return;
    }
    this.good8 = this.qual > 0.4 ? this.good8 + 1 : 0;
    if (this.frx) {
      // fldigi's preamble (reversals) turns the receiver on (fldigi: dcdshreg all 0s; here most of 16)
      const fx = this.frx;
      if (n0 >= 10) { fx.ended = false; this.fecOn(); }
      // or a signal by its SNR (noise reads under 1, a signal the code copies 2.5 and up); off when it goes,
      // and after fldigi's end (a run of NULs) not again until it has gone
      if (this.snr8 < FEC8_OFF) { fx.on = false; fx.ended = false; }
      else if (this.snr8 > FEC8_ON && !fx.ended) this.fecOn();
      // the reversals are not coded: into the deinterleaver and decoder as 'don't know', not as junk
      // (and nothing prints until they have gone through: the hold starts again at each)
      if (n0 >= 10) {
        const sh = PSK8F_SHAPE[this.o.mode];
        for (let i = 0; i < (sh.punct ? 4 : 3); i++) this.fecSoft(128, sh);
        fx.hold = FEC8_HOLD * sh.depth + fecDelay(sh);
        return;
      }
      this.fecSymbol(re, im);
      return;
    }
    if (n0 >= 14 && this.qual > 0.3) { this.dcd8 = true; this.ended8 = false; }
    if (n4 >= 8 && !this.ended8) { this.dcd8 = false; this.ended8 = true; this.spaces8 = ''; }
    // otherwise a signal that stays clean for a while (noise only now and then looks clean)
    if (this.low8 >= 32) { this.dcd8 = false; this.ended8 = false; this.spaces8 = ''; }
    else if (this.good8 >= 24 && !this.ended8) this.dcd8 = true;
    for (let i = 0; i < 3; i++) {
      const c = this.vari8.bit((sym >> i) & 1);
      if (c === null || c <= 0 || c === 13 || !this.dcd8 || this.outside || this.qual < this.o.squelch) continue;
      const ch = c === 10 ? '\n' : c === 9 ? '\t' : c < 32 || c === 127 || (c >= 128 && c < 160) ? '' : String.fromCharCode(c);
      if (ch === ' ') { this.spaces8 += ch; continue; }
      if (ch) { if (this.spaces8) { this.onChar(this.spaces8, this.qual); this.spaces8 = ''; } this.onChar(ch, this.qual); }
    }
  }

  /**
   * 8PSK with FEC (fldigi's rx_symbol): the nearest eighth of the phase change; the phase quality, how
   * near it is to that eighth (averaged with the last symbol's, as each phase change shares a symbol);
   * three soft bits from fldigi's Gray-map table, made less sure as the quality drops, none (128s) when it
   * is near halfway; and a 128 for the bit a punctured mode does not send.
   */
  private fecSymbol(re: number, im: number) {
    const fx = this.frx!, sh = PSK8F_SHAPE[this.o.mode];
    let phase = Math.atan2(-im, re);
    if (phase < 0) phase += 2 * Math.PI;
    const pos = Math.trunc(phase / (Math.PI / 4) + 0.5) & 7;
    const pq = Math.abs(Math.cos(4 * phase));
    const q = (pq + fx.lastq) / 2;
    fx.lastq = pq;
    let err = Math.trunc(128 - 128 * q), none = false;
    if (err < 128 / 3) err = 0;
    else if (err > 128 - 128 / 8) none = true;
    else err = Math.trunc(err / 2);
    for (let i = 2; i >= 0; i--) {
      const v = GRAY8_SOFT[pos][i];
      this.fecSoft(none ? 128 : v > 128 ? v - err : v + err, sh);
    }
    if (sh.punct) this.fecSoft(128, sh);
  }

  /** 8PSK with FEC, after the step back on the preamble (tuned an alias off): what came in before was read
   * off tune, so if the gate is still holding it starts again, and nothing prints until that has gone through
   * (about half a phase step off, 8 Hz at 125 baud, the gate opened before the step and the hold ran out on
   * junk). Not for the search's steps: on a weak signal the text before one is often still good */
  private fecRehold() {
    const fx = this.frx;
    if (fx && fx.on && fx.hold > 0) { const sh = PSK8F_SHAPE[this.o.mode]; fx.hold = FEC8_HOLD * sh.depth + fecDelay(sh); }
  }

  /** 8PSK with FEC: a signal (its preamble, or a good fit for a while); nothing prints until what came
   * before it has gone through the deinterleaver and the decoder */
  private fecOn() {
    const fx = this.frx!, sh = PSK8F_SHAPE[this.o.mode];
    if (fx.on) return;
    fx.on = true;
    fx.hold = FEC8_HOLD * sh.depth + fecDelay(sh);
  }

  /** one soft bit into fldigi's rx_pskr: pairs, deinterleaved, decoded; punctured modes use one pairing */
  private fecSoft(soft: number, sh: { depth: number; k: number; punct: boolean }) {
    const fx = this.frx!;
    const k = fx.state;
    fx.state ^= 1;
    const tw = [soft, fx.prev];
    fx.prev = soft;
    if (sh.punct && k === 0) return;
    fx.inlv[k].symbols(tw);
    const dec = fx.vit[k];
    const bit = dec.decode(tw[1], tw[0]);
    // how well it fits: the decided bit through the code again, against the hard decisions of the pair it
    // was sent in (skipping the bits not sent): about 0.5 for noise, 1 for a clean signal
    const H = fx.hist[k], L = H.length / 2, t = fx.t[k]++;
    H[2 * (t % L)] = tw[1]; H[2 * (t % L) + 1] = tw[0];
    if (bit >= 0) {
      const e = fx.renc[k].encode(bit), at = 2 * ((t - fecDelay(sh) + FEC8_ALIGN + L) % L);
      let n = 0, ok = 0;
      for (let j = 0; j < 2; j++) {
        const v = H[at + j];
        if (v === 128) continue;
        n++;
        if ((v > 128 ? 1 : 0) === ((e >> j) & 1)) ok++;
      }
      if (n) fx.agree[k] += (ok / n - fx.agree[k]) / 40;
    }
    const best = sh.punct ? 1 : fx.agree[0] >= fx.agree[1] ? 0 : 1;
    const fit = this.fecFit = fx.agree[best];
    this.quality = Math.max(0, Math.min(1, (fit - FEC8_NOISE) / (1 - FEC8_NOISE)));
    if (fx.hold > 0 && k === 1) fx.hold--;   // (counted in pairs of one pairing, as the deinterleaver's depth)
    if (bit < 0) return;
    const c = fx.vari[k].bit(bit);
    fx.since[k]++;
    if (c === 0) {
      // fldigi ends with a run of NULs (the idle has one now and then): the end, nothing more till a new signal
      fx.nuls[k] = fx.since[k] < 24 ? fx.nuls[k] + 1 : 1;
      fx.since[k] = 0;
      if (fx.nuls[k] === 6 && k === best) { fx.on = false; fx.ended = true; }
    }
    if (k !== best || c === null || c <= 0 || c === 13) return;
    fx.nuls[k] = 0;
    const ch = c === 10 ? '\n' : c === 9 ? '\t' : c < 32 || c === 127 || (c >= 128 && c < 160) ? '' : String.fromCharCode(c);
    if (ch && fx.on && fx.hold === 0 && !this.outside && fit >= FEC8_GATE && this.quality >= this.o.squelch) this.onChar(ch, this.quality);
  }

  /**
   * PSK-R: fldigi's soft bit for this symbol (rx_symbol: from the phase change, 255 = no change = 1,
   * shrunk when the symbol's size is far from the average), then rx_pskr(): every symbol closes a pair,
   * alternately with the one before it in each of two pairings; each pairing has its own deinterleaver
   * and decoder, and the one that fits the signal better prints.
   */
  private pskrSymbol(re: number, im: number, power: number) {
    const rx = this.rx!;
    let phase = Math.atan2(im, re);
    if (phase < 0) phase += 2 * Math.PI;
    rx.amp = rx.amp ? rx.amp + (power - rx.amp) / 50 : power;
    const softamp = power > 0 && rx.amp > 0 ? Math.min(1e6, Math.sqrt(power > rx.amp ? power / rx.amp : rx.amp / power)) : 2;
    let alpha = phase / Math.PI;
    if (alpha > 1) alpha = 2 - alpha;
    const soft = Math.max(0, Math.min(255, Math.trunc((127 - 255 * alpha) / (1 + softamp / 2) + 128)));
    const k = rx.state;
    rx.state ^= 1;
    // the pair as fldigi's interleaver takes it: the newest symbol first
    const tw = [soft, rx.prev];
    rx.prev = soft;
    rx.inlv[k].symbols(tw);
    const dec = rx.vit[k];
    const bit = dec.decode(tw[1], tw[0]);
    rx.fit[k] += (dec.cost - rx.fit[k]) / 20;
    const best = rx.fit[0] <= rx.fit[1] ? 0 : 1;
    // a clean pair costs about 85 (the soft values sit near 43 and 213), noise about 255
    const fit = this.fecFit = Math.max(0, Math.min(1, (255 - rx.fit[best]) / 170));
    // the meter: 0 for noise, 1 for a clean signal
    this.quality = Math.max(0, Math.min(1, (fit - 0.35) / 0.65));
    // a signal: noise fits at about 0.35, a weak signal the decoder still copies at 0.5 and up. When one
    // appears, the deinterleaver still holds what came before it for one interleaver's length (and the
    // decoder its delay): nothing prints until that has gone through (fldigi's preamble is longer)
    rx.slow += (fit - rx.slow) / 100;
    if (!rx.on && rx.slow > 0.45) { rx.on = true; rx.hold = (this.mc ? 2 : 4) * rShape(this.o.mode).depth + 90; }   // (several carriers: fldigi's preambles are shorter for the depth)
    else if (rx.on && rx.slow < 0.4) rx.on = false;
    if (rx.hold > 0) rx.hold--;
    if (bit < 0) return;
    // fldigi ends a transmission with 1 1 pairs: a run of 1s is the end, and what follows (noise) does not
    // print until the next signal (either pairing can show it: both fit a steady run)
    rx.ones[k] = bit ? rx.ones[k] + 1 : 0;
    if (rx.ones[k] >= 24) { rx.on = false; rx.slow = 0; }   // (and shut while they last: the gate would open again on them)
    const c = rx.vari[k].bit(bit);
    if (k !== best || c === null || c <= 0 || c === 13) return;
    const ch = c === 10 ? '\n' : c === 9 ? '\t' : c < 32 || c === 127 || (c >= 128 && c < 160) ? '' : String.fromCharCode(c);
    if (ch && rx.on && rx.hold === 0 && !this.outside && fit >= 0.42 && this.quality >= this.o.squelch) this.onChar(ch, this.quality);
  }

  /**
   * QPSK: one symbol into the Viterbi decoder; the bit it decides (from QPSK_DELAY symbols ago) into
   * Varicode. The quality: that bit through the code again gives the phase change that symbol should
   * have had; how well the one received matched it, over about 20 symbols, is the quality (1 clean,
   * about 0 noise). Characters print from 0.3 up (BPSK: 0.25), as noise reaches about 0.25 now and then.
   */
  private decodeQpsk(metrics: number[], cosines: number[]) {
    this.held.set(cosines, this.hi * 4);
    this.hi = (this.hi + 1) % QPSK_DELAY;
    const bit = this.viterbi.push(metrics);
    if (bit < 0) return;
    // the oldest symbol held (the slot written next) is the one this bit was sent in
    // the decoder picks the path that fits best, so noise still matches about 0.6: count from there
    this.match = this.match * 0.95 + this.held[this.hi * 4 + this.reenc.encode(bit)] * 0.05;
    this.qual = (this.match - 0.6) / 0.4;
    this.quality = Math.max(0, this.qual);
    const ch = this.varicode.push(bit);
    if (ch && !this.outside && this.qual >= Math.max(0.3, this.o.squelch)) this.onChar(ch, this.qual);
  }

  /**
   * Coarse tuning, as fldigi's search: the PSK spectrum is symmetric about its carrier, so the
   * power-weighted centre of what is within ±(AFC range + baud) is the carrier. It moves the AFC only
   * when something clearly stands above the noise there.
   */
  private search(locked = false) {
    const baud = PSK_BAUD[this.o.mode];
    const fs = this.rate / this.decim;
    const df = fs / SEARCH_N;
    const reach = this.o.afcHz + baud;
    const kMax = Math.ceil(reach / df);
    const pow: number[] = [];
    for (let k = -kMax; k <= kMax; k++) {
      const w = (-2 * Math.PI * k) / SEARCH_N;
      let re = 0, im = 0;
      for (let n = 0; n < SEARCH_N; n++) {
        const p = (this.ringPos + n) % SEARCH_N;          // oldest first
        const c = Math.cos(w * n), s = Math.sin(w * n);
        re += this.ringI[p] * c - this.ringQ[p] * s;
        im += this.ringI[p] * s + this.ringQ[p] * c;
      }
      pow.push(re * re + im * im);
    }
    const sorted = [...pow].sort((a, b) => a - b);
    const floor = sorted[Math.floor(sorted.length / 4)];
    const peak = sorted[sorted.length - 1];
    if (peak < 8 * floor) { this.outside = false; return; }   // nothing there
    // centre of the power above the floor, then again within ±baud of that (keeps a neighbour out)
    const centre = (lo: number, hi: number) => {
      let sw = 0, sf = 0;
      for (let i = 0; i < pow.length; i++) {
        const f = (i - kMax) * df;
        if (f < lo || f > hi) continue;
        const w = Math.max(0, pow[i] - floor);
        sw += w; sf += w * f;
      }
      return sw > 0 ? sf / sw : 0;
    };
    let c = centre(-reach, reach);
    c = centre(c - baud, c + baud);
    // locked: the phase loop is the fine tuning; move only for a real miss (an alias: half a baud for
    // BPSK, a quarter for QPSK)
    // (8PSK: an eighth of a baud turns every symbol one step; its spectrum is noisier, so only a clear miss)
    const half = this.order === 8 ? (0.75 * baud) / 8 : baud / (2 * this.order);
    if (Math.abs(c) < (locked ? half : df / 2)) { this.outside = false; this.miss8 = 0; return; }
    // 8PSK, locked: three misses in a row the same way before it moves (one is often noise)
    if (locked && this.order === 8) {
      this.miss8 = Math.sign(c) === Math.sign(this.miss8) ? this.miss8 + Math.sign(c) : Math.sign(c);
      if (Math.abs(this.miss8) < 3) { this.outside = false; return; }
      this.miss8 = 0;
    }
    const want = this.afc + c;
    this.afc = Math.max(-this.o.afcHz, Math.min(this.o.afcHz, want));
    // a signal further off than the AFC reaches can still look locked (an alias): keep it off the screen
    this.outside = Math.abs(want - this.afc) > half;
    this.ringFill = 0;                                     // what is in the ring was mixed with the old tuning
  }
}
