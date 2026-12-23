/**
 * File Name scanactions.ts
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
 * Purpose : What to do with a signal the scanner names.
 *
 * What the mode scanner does with each kind of signal it names: decode it
 * (go to it when the receiver is free), show it (the default) or ignore it.
 * A kind is a sidebar mode family ('psk', 'olivia', …) or one of the kinds
 * DigiStation's keyboard screen has no receiver for (packet, a picture not yet
 * told apart, an unknown signal).
 */
import { MODE_FAMILIES, modeFamily, modeHzKey, type Detection, type KeyboardMode, type RttySettings } from './types.js';

/** What to do with a kind of signal the scanner finds. */
export type ScanAction = 'decode' | 'show' | 'ignore';
/** A kind of signal. */
export interface ScanKind { id: string; name: string; /** the keyboard screen can decode it */ decode: boolean }

/** every kind, as the scan settings list them: the mode families A to Z, then the others */
export const SCAN_KINDS: readonly ScanKind[] = [
  ...MODE_FAMILIES.map(f => ({ id: f.id, name: f.name, decode: f.modes.length > 0 })),
  { id: 'packet', name: 'Packet (AX.25)', decode: false },
  { id: 'picture', name: 'SSTV or WEFAX picture, not yet told apart', decode: false },
  { id: 'unknown', name: 'Unknown signals', decode: false },
];

/** the kind of signal a scanner detection is */
export function scanKind(d: Pick<Detection, 'mode' | 'label'>): string {
  if (d.mode) return modeFamily(d.mode) ?? 'unknown';
  if (/^Packet/.test(d.label)) return 'packet';
  if (/^FT[48]/.test(d.label)) return 'ft8';
  if (/SSTV|WEFAX/.test(d.label)) return 'picture';
  return 'unknown';
}

/** the scan settings as they are kept: known kinds only, decode only where the keyboard screen can */
export function cleanScanActions(v: unknown): Record<string, ScanAction> {
  const out: Record<string, ScanAction> = {};
  if (!v || typeof v !== 'object') return out;
  for (const k of SCAN_KINDS) {
    const a = (v as Record<string, unknown>)[k.id];
    if (a === 'ignore' || (a === 'decode' && k.decode)) out[k.id] = a;
  }
  return out;
}

export const scanAction = (actions: Record<string, ScanAction> | undefined, d: Pick<Detection, 'mode' | 'label'>): ScanAction =>
  actions?.[scanKind(d)] ?? 'show';

/** what the receiver is on now: its mode and (where the mode has one) its audio frequency */
export interface Tuned { mode: KeyboardMode; hz?: number }
/** The mode and frequency the keyboard screen is on. */
export const tunedOf = (s: RttySettings): Tuned => {
  const mode = s.mode ?? 'RTTY', key = modeHzKey(mode);
  const hz = key ? Number(s[key]) : NaN;
  return { mode, ...(Number.isFinite(hz) ? { hz } : {}) };
};

/** a heard signal is the one the receiver is on: the same family, and within half its width (at least 40 Hz) */
export function isTuned(d: Detection, t: Tuned): boolean {
  const k = scanKind(d), f = modeFamily(t.mode);
  // a picture not yet told apart may be the SSTV or WEFAX one being received
  if (k !== f && !(k === 'picture' && (f === 'sstv' || f === 'wefax'))) return false;
  if (t.hz === undefined || f === 'sstv') return true;
  return Math.abs(d.hz - t.hz) <= Math.max(40, (d.width ?? 0) / 2);
}

/** how long after the user's own change the scanner leaves the receiver alone, ms */
export const SCAN_HOLD_MS = 20000;

/**
 * From one scan: the signals to show (all but the ignored ones) and the one to go to, if any.
 * It goes only to a signal it is sure of, of a kind set to decode, and only when the receiver is
 * free: not on a signal that is still heard, not sending, and not just changed by the user.
 * The strongest such signal wins.
 */
export function scanPlan(signals: Detection[], actions: Record<string, ScanAction> | undefined, tuned: Tuned,
  o: { now: number; userAt: number; transmitting?: boolean }): { shown: Detection[]; go?: Detection } {
  const shown = signals.filter(d => scanAction(actions, d) !== 'ignore');
  if (o.transmitting || o.now - o.userAt < SCAN_HOLD_MS) return { shown };
  if (signals.some(d => isTuned(d, tuned))) return { shown };
  const go = shown.filter(d => d.sure && d.mode && scanAction(actions, d) === 'decode')
    .sort((a, b) => (b.snrDb ?? 0) - (a.snrDb ?? 0))[0];
  return go ? { shown, go } : { shown };
}
