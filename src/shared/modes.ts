/*
 * The WSJT-X modes Packet Terminal decodes (with WSJT-X's own decoders) and
 * what they need: T/R period choices, decoder and flags, submodes, when to
 * decode, and the usual dial frequencies.
 */
import type { AutoSettings, DigiMode } from './types';

export const DEFAULT_AUTO: AutoSettings = { cqWord: '', callMinSnr: -20, skipWorked: true, maxCalls: 3, ignore: '', alwaysAnswer: true };

export interface ModeDef {
  id: DigiMode;
  label: string;
  /** what it's for, shown under the picker */
  blurb: string;
  /** T/R periods offered, seconds */
  periods: number[];
  defaultPeriod: number;
  decoder: 'jt9' | 'wsprd';
  /** jt9 mode flag */
  flag?: string;
  submodes?: string[];
  defaultSubmode?: string;
  /** decode this many ms before the end of the period (the signal must be complete) */
  decodeEarlyMs: number;
  /** can Packet Terminal transmit it yet */
  tx: boolean;
  /** usual dial frequencies, USB, Hz */
  bands: [string, number][];
}

const FT8_BANDS: [string, number][] = [['160m', 1_840_000], ['80m', 3_573_000], ['60m', 5_357_000], ['40m', 7_074_000], ['30m', 10_136_000],
  ['20m', 14_074_000], ['17m', 18_100_000], ['15m', 21_074_000], ['12m', 24_915_000], ['10m', 28_074_000], ['6m', 50_313_000], ['2m', 144_174_000]];

export const MODES: ModeDef[] = [
  {
    id: 'FT8', label: 'FT8', blurb: 'The everyday weak-signal mode, 15 s periods',
    periods: [15], defaultPeriod: 15, decoder: 'jt9', flag: '-8', decodeEarlyMs: 800, tx: true, bands: FT8_BANDS,
  },
  {
    id: 'FT4', label: 'FT4', blurb: 'Faster than FT8 for contests, 7.5 s periods',
    periods: [7.5], defaultPeriod: 7.5, decoder: 'jt9', flag: '-5', decodeEarlyMs: 700, tx: false,
    bands: [['80m', 3_575_000], ['40m', 7_047_500], ['30m', 10_140_000], ['20m', 14_080_000], ['17m', 18_104_000], ['15m', 21_140_000],
      ['12m', 24_919_000], ['10m', 28_180_000], ['6m', 50_318_000], ['2m', 144_170_000]],
  },
  {
    id: 'JT65', label: 'JT65', blurb: 'One-minute mode, HF DX and EME',
    periods: [60], defaultPeriod: 60, decoder: 'jt9', flag: '-6', submodes: ['A', 'B', 'C'], defaultSubmode: 'A', decodeEarlyMs: 8000, tx: false,
    bands: [['160m', 1_838_000], ['80m', 3_576_000], ['40m', 7_076_000], ['30m', 10_138_000], ['20m', 14_076_000], ['17m', 18_102_000],
      ['15m', 21_076_000], ['12m', 24_917_000], ['10m', 28_076_000], ['6m', 50_310_000]],
  },
  {
    id: 'JT9', label: 'JT9', blurb: 'One-minute mode for LF/MF and HF',
    periods: [60], defaultPeriod: 60, decoder: 'jt9', flag: '-9', decodeEarlyMs: 8000, tx: false,
    bands: [['2200m', 136_000], ['630m', 474_200], ['160m', 1_839_000], ['80m', 3_572_000], ['40m', 7_078_000], ['30m', 10_140_000],
      ['20m', 14_078_000], ['17m', 18_104_000], ['15m', 21_078_000], ['12m', 24_919_000], ['10m', 28_078_000], ['6m', 50_312_000]],
  },
  {
    id: 'JT4', label: 'JT4', blurb: 'Microwave EME and tropo',
    periods: [60], defaultPeriod: 60, decoder: 'jt9', flag: '-4', submodes: ['A', 'B', 'C', 'D', 'E', 'F', 'G'], defaultSubmode: 'A', decodeEarlyMs: 8000, tx: false,
    bands: FT8_BANDS,
  },
  {
    id: 'Q65', label: 'Q65', blurb: 'Ionospheric/tropo scatter, EME and weak VHF+',
    periods: [15, 30, 60, 120, 300], defaultPeriod: 60, decoder: 'jt9', flag: '-3', submodes: ['A', 'B', 'C', 'D', 'E'], defaultSubmode: 'A',
    decodeEarlyMs: 1500, tx: false,
    bands: [['6m', 50_275_000], ['2m', 144_116_000], ['70cm', 432_065_000], ...FT8_BANDS],
  },
  {
    id: 'FST4', label: 'FST4', blurb: 'Very weak signals on LF/MF/HF, 15 s to 30 min',
    periods: [15, 30, 60, 120, 300, 900, 1800], defaultPeriod: 60, decoder: 'jt9', flag: '-7', decodeEarlyMs: 1000, tx: false,
    bands: [['2200m', 136_000], ['630m', 474_200], ['160m', 1_839_000], ...FT8_BANDS.slice(1)],
  },
  {
    id: 'FST4W', label: 'FST4W', blurb: 'Beacon reports like WSPR, very weak signals on LF/MF',
    periods: [120, 300, 900, 1800], defaultPeriod: 120, decoder: 'jt9', flag: '-W', decodeEarlyMs: 1000, tx: false,
    bands: [['2200m', 136_000], ['630m', 474_200], ['160m', 1_836_600], ['80m', 3_568_600], ['40m', 7_038_600], ['30m', 10_138_700], ['20m', 14_095_600]],
  },
  {
    id: 'MSK144', label: 'MSK144', blurb: 'Meteor scatter on 6 m and 2 m',
    periods: [15], defaultPeriod: 15, decoder: 'jt9', flag: '-k', decodeEarlyMs: 300, tx: false,
    bands: [['10m', 28_145_000], ['6m', 50_260_000], ['4m', 70_230_000], ['2m', 144_150_000], ['1.25m', 222_065_000], ['70cm', 432_065_000]],
  },
  {
    id: 'WSPR', label: 'WSPR', blurb: 'Propagation beacons, 2-minute periods',
    periods: [120], defaultPeriod: 120, decoder: 'wsprd', decodeEarlyMs: 5000, tx: false,
    bands: [['2200m', 136_000], ['630m', 474_200], ['160m', 1_836_600], ['80m', 3_568_600], ['60m', 5_287_200], ['40m', 7_038_600],
      ['30m', 10_138_700], ['20m', 14_095_600], ['17m', 18_104_600], ['15m', 21_094_600], ['12m', 24_924_600], ['10m', 28_124_600],
      ['6m', 50_293_000], ['2m', 144_489_000]],
  },
];

export const modeDef = (id: DigiMode) => MODES.find(m => m.id === id) ?? MODES[0];
