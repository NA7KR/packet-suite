/**
 * File Name foxhound.ts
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
 * Part of : Main process – FT8 and WSJT-X modes
 * Purpose : FT8 DXpedition mode (Fox and Hound).
 *
 * FT8 DXpedition mode (Fox and Hound), the classic one, after WSJT-X's foxTxSequencer:
 * the Fox works several Hounds at once, each in its own 60 Hz slot, and can finish one QSO and start
 * the next in one message ("K1ABC RR73; W9XYZ <KH7Z> -08"). Here: who calls, whose turn it is, and what
 * the Fox sends. ft8tx.ts does the timing and the sound. SuperFox is another waveform and not included.
 */
import type { CallerOrder, Ft8Decode, Ft8TxState, FoxSettings } from '../shared/types';

/** the Fox's signals are this far apart, Hz */
export const FOX_STEP = 60;
/** a Fox transmits here at most, Hz; Hounds call above HOUND_MIN */
export const FOX_MAX = 900;
export const HOUND_MIN = 1000;
/** a report is sent this often before the Hound is given up */
const STRIKES = 3;
/** after the last one, wait this many Fox transmissions for an answer */
const WAIT = 3;
/** "More CQs": a CQ of its own after this many transmissions without one (5 minutes) */
const CQ_EVERY = 10;
/** a caller not heard for this long is gone, ms */
const CALLER_MS = 120_000;
/** a Hound whose RR73s may all have been lost can still ask again for this long, ms */
const DONE_MS = 600_000;

/** the usual FT8 dial frequencies: WSJT-X doesn't let a Fox within 3 kHz of them */
const FT8_DIALS = [1840, 3573, 7074, 10136, 14074, 18100, 21074, 24915, 28074, 50313, 70154];
export const foxTooClose = (dialHz: number) => FT8_DIALS.some(k => Math.abs(dialHz / 1000 - k) < 3);

/** PJ4/K1ABC, K1ABC/P -> K1ABC: the Fox's two-in-one message has room for plain calls only */
export const baseCall = (call: string) => {
  const p = call.toUpperCase().replace(/[<>]/g, '').split('/').filter(Boolean);
  const calls = p.filter(x => /\d/.test(x) && /[A-Z]/.test(x) && x.length >= 3);
  return (calls.length ? calls : p).reduce((a, b) => (b.length > a.length ? b : a), '');
};

/** the Fox's two-in-one message: RR73 to one Hound and a report to another; from is '...' when only its hash is known */
export function foxMessage(msg: string): { done: string; next: string; fox: string; report: string } | null {
  const m = /^(\S+) RR73; (\S+) <(\S+)> ([+-]\d\d)$/.exec(msg.trim().toUpperCase());
  return m ? { done: m[1], next: m[2], fox: m[3], report: m[4] } : null;
}

/** what a message says to `me`, from whom (Fox messages included); '' = nothing after the calls */
export function toMe(me: string, msg: string): { from: string; extra: string } | null {
  const mine = baseCall(me);
  const f = foxMessage(msg);
  if (f) return baseCall(f.done) === mine ? { from: f.fox, extra: 'RR73' } : baseCall(f.next) === mine ? { from: f.fox, extra: f.report } : null;
  const w = msg.trim().toUpperCase().split(/\s+/);
  if (w[0] === 'CQ' || w.length < 2 || baseCall(w[0]) !== mine) return null;
  return { from: w[1].replace(/[<>]/g, ''), extra: w.slice(2).join(' ') };
}

// ---------------------------------------------------------------- callers

/** A station calling me, waiting for its turn. */
export interface Caller {
  call: string;
  grid: string;
  snr: number;
  /** from my grid; -1 = not known */
  km: number;
  /** first and last heard (slot start, ms) */
  since: number;
  slot: number;
  /** put first by hand */
  first?: boolean;
  /** went quiet on us before: after the others */
  later?: boolean;
}

/** Whose turn it is: put first by hand, then farthest, strongest or longest waiting; a tie goes to the strongest. */
export function sortCallers<T extends Caller>(list: T[], order: CallerOrder): T[] {
  const key = (c: Caller) => (order === 'distance' ? c.km : order === 'snr' ? c.snr : -c.since);
  return [...list].sort((a, b) => Number(!!b.first) - Number(!!a.first) || Number(!!a.later) - Number(!!b.later) || key(b) - key(a) || b.snr - a.snr);
}

// ---------------------------------------------------------------- the Fox

/** A Hound the Fox is working. */
interface FoxQso {
  call: string; grid: string;
  /** report sent, and received with R */
  sent: string; rcvd?: string;
  /** how often the report and RR73 went out */
  calls: number; rr73s: number;
  /** Fox transmission number when R+report was last heard, and RR73 last sent; -1 = not yet */
  heard: number; rr73At: number;
  logged?: boolean; start: number; end?: number;
}

/** What the Fox sends in its next transmission. */
export interface FoxPlan { messages: string[]; rr73: string[]; reports: { call: string; from?: Caller }[]; cq: boolean }

/** A finished QSO, for the log. */
export interface FoxDone { call: string; grid: string; sent: string; rcvd?: string; start: number }

/** the two-in-one message carries even reports only, -30 to +32 */
export const foxReport = (snr: number) => {
  const n = Math.max(-30, Math.min(32, 2 * Math.round(snr / 2)));
  return `${n < 0 ? '-' : '+'}${String(Math.abs(n)).padStart(2, '0')}`;
};

/** The Fox's queue and QSOs. ft8tx.ts asks it what to send for each slot. */
export class Fox {
  private queue = new Map<string, Caller>();
  private qsos = new Map<string, FoxQso>();
  private done = new Map<string, FoxQso>();
  /** transmissions so far, and the last one with a CQ */
  private n = 0;
  private lastCq = 0;
  private cqAlone = 0;

  /** Forgets every caller and QSO. */
  reset() { this.queue.clear(); this.qsos.clear(); this.done.clear(); this.n = this.lastCq = this.cqAlone = 0; }

  /** Decodes of a Hound period. True when someone called or answered. */
  hear(me: string, decodes: Ft8Decode[], now: number, km: (call: string, grid: string) => number, skip: (call: string) => boolean): boolean {
    let any = false;
    for (const d of decodes) {
      const m = toMe(me, d.msg);
      if (!m || d.doubtful || !/\d/.test(m.from)) continue;
      const id = baseCall(m.from);
      if (/^R[+-]\d\d$/.test(m.extra)) {
        // missed all our RR73s: take the QSO up again
        const old = this.done.get(id);
        if (!this.qsos.has(id) && old && now - (old.end ?? 0) < DONE_MS) this.qsos.set(id, { ...old, rr73s: 0, rr73At: -1 });
        const q = this.qsos.get(id);
        if (!q) continue;
        q.rcvd = m.extra.slice(1);
        q.heard = this.n;
        any = true;
      } else if (/^([A-R]{2}\d\d)?$/.test(m.extra) && d.freq >= HOUND_MIN) {
        if (this.qsos.has(id) || skip(m.from)) continue;
        const was = this.queue.get(id);
        const grid = m.extra || was?.grid || '';
        this.queue.set(id, { call: m.from, grid, snr: d.snr, km: km(m.from, grid), since: was?.since ?? d.slot, slot: d.slot, first: was?.first });
        any = true;
      }
    }
    for (const [id, c] of this.queue) if (now - c.slot > CALLER_MS) this.queue.delete(id);
    for (const [id, q] of this.done) if (now - (q.end ?? 0) > DONE_MS) this.done.delete(id);
    return any;
  }

  /** What goes out next; nothing changes until sent(). */
  plan(me: string, cq: string, o: FoxSettings): FoxPlan {
    const n = this.n + 1;
    const slots = Math.max(1, Math.min(5, Math.round(o.slots)));
    if (o.moreCq && n - this.cqAlone > CQ_EVERY) return { messages: [cq], rr73: [], reports: [], cq: true };
    const all = [...this.qsos].filter(([, q]) => q.heard >= 0);
    const rr73 = [...new Set([
      ...all.filter(([, q]) => q.heard - q.rr73At > 3),    // a long time since we sent RR73
      ...all.filter(([, q]) => q.rr73At < 0),              // not sent yet
      ...all.filter(([, q]) => q.rr73At <= q.heard),       // asked again since
    ].map(([id]) => id))].slice(0, slots);
    const reports: FoxPlan['reports'] = [...this.qsos].filter(([, q]) => q.heard < 0 && q.calls < STRIKES).map(([call]) => ({ call }));
    for (const c of sortCallers([...this.queue.values()], o.order)) reports.push({ call: baseCall(c.call), from: c });
    reports.splice(slots);
    const rst = (r: FoxPlan['reports'][number]) => (r.from ? foxReport(r.from.snr) : this.qsos.get(r.call)!.sent);
    const mine = baseCall(me);
    const messages: string[] = [];
    for (let i = 0; i < Math.max(rr73.length, reports.length); i++) {
      const a = rr73[i], b = reports[i];
      messages.push(a && b ? `${a} RR73; ${b.call} <${me.toUpperCase()}> ${rst(b)}` : a ? `${a} ${mine} RR73` : `${b.call} ${mine} ${rst(b)}`);
    }
    // nothing else to send, or now and then in a free slot: CQ
    const free = messages.length < slots && (!messages.length || (o.moreCq && n - this.lastCq >= 4));
    if (free) messages.push(cq);
    return { messages, rr73, reports, cq: free };
  }

  /** The plan went out. Returns the QSOs complete with it, to be logged (each once). */
  sent(p: FoxPlan, now: number): FoxDone[] {
    const n = ++this.n;
    if (p.cq) { this.lastCq = n; if (p.messages.length === 1) this.cqAlone = n; }
    const out: FoxDone[] = [];
    for (const id of p.rr73) {
      const q = this.qsos.get(id);
      if (!q) continue;
      q.rr73At = n;
      q.rr73s++;
      q.end = now;
      if (!q.logged) { q.logged = true; out.push({ call: q.call, grid: q.grid, sent: q.sent, rcvd: q.rcvd, start: q.start }); }
      this.done.set(id, q);
    }
    for (const r of p.reports) {
      if (r.from) {
        this.queue.delete(r.call);
        this.qsos.set(r.call, { call: r.from.call, grid: r.from.grid, sent: foxReport(r.from.snr), calls: 0, rr73s: 0, heard: -1, rr73At: -1, start: now });
      }
      const q = this.qsos.get(r.call);
      if (q) q.calls++;
    }
    for (const [id, q] of this.qsos) {
      if (q.calls >= STRIKES) q.calls++;
      const gone = (q.heard > 0 && n - q.heard > 2 * WAIT) || (q.rr73At > 0 && n - q.rr73At > WAIT)
        || (q.heard < 0 && q.calls > STRIKES + WAIT) || q.rr73s >= STRIKES;
      if (gone) this.qsos.delete(id);
    }
    return out;
  }

  /** Work this caller next. */
  first(call: string): boolean {
    const c = this.queue.get(baseCall(call));
    if (c) c.first = true;
    return !!c;
  }
  /** Takes one station out of the queue and the QSOs. */
  drop(call: string) { this.queue.delete(baseCall(call)); this.qsos.delete(baseCall(call)); }

  /** Stations waiting, in the order the user chose. */
  callers(order: CallerOrder): Caller[] { return sortCallers([...this.queue.values()], order); }
  /** The QSOs under way, for the screen. */
  working(): NonNullable<Ft8TxState['working']> {
    return [...this.qsos.values()].map(q => ({ call: q.call, sent: q.sent, rcvd: q.rcvd, done: !!q.logged, tries: Math.min(q.calls, STRIKES) }));
  }
}
