/**
 * File Name swr.ts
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
 * Part of : Main process – Radio
 * Purpose : Reads the SWR and stops transmitting when it is too high.
 *
 * The SWR meter: SWR while transmitting, from a rigctld ("l SWR" answers a ratio such as 1.35, "RPRT n" when there is no
 * reading) or from DigiStation's own radio sharing.
 *
 * It asks on a connection of its own and only while the radio is keyed, so keying never waits behind a question here.
 */
import { EventEmitter } from 'node:events';
import net from 'node:net';
import type { RigSettings, SwrSettings, SwrState } from '../shared/types';

export const SWR_LIMIT = 2.5;

/** Where a rigctld answers. */
export interface SwrEndpoint { host: string; port: number }

/** The rigctld the radio control uses, when it is Hamlib. */
export function rigctldOf(r: RigSettings | undefined): SwrEndpoint | null {
  if (r?.kind !== 'hamlib') return null;
  const own = r.hamlibStart && r.model && r.device;
  return { host: own ? '127.0.0.1' : r.host || '127.0.0.1', port: r.port || 4532 };
}

/** a rigctld's answer to "l SWR": the ratio, or null for no reading */
export function parseSwr(line: string): number | null {
  const t = line.trim();
  const n = /^\d+(\.\d+)?$/.test(t) ? Number(t) : NaN;
  return n >= 1 && n < 1000 ? n : null;
}

/** rigctld `l ALC`, as a percent 0–100. Backends give a fraction (0–1) or already a percent; take either. RPRT (no ALC) → null. */
export function parseAlc(line: string): number | null {
  const t = line.trim();
  if (!/^-?\d+(\.\d+)?$/.test(t)) return null; // RPRT -11 and the like: this radio gives no ALC
  const n = Number(t);
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.round(Math.min(100, n <= 1 ? n * 100 : n));
}

const wait = (ms: number) => new Promise<void>(r => setTimeout(r, ms));

/** One question at a time to a rigctld, on a connection kept between transmissions. */
class RigctldAsk {
  private sock: net.Socket | null = null;
  private rx = '';
  private got: ((line: string | null) => void) | null = null;
  private busy: Promise<unknown> = Promise.resolve();

  constructor(readonly at: SwrEndpoint, private timeoutMs: number) {}

  /** Asks one question at a time. */
  ask(q: string): Promise<string> {
    const p = this.busy.then(() => this.one(q));
    this.busy = p.catch(() => undefined);
    return p;
  }

  /** One question and its answer; no answer in time closes the connection and is an error. */
  private one(q: string): Promise<string> {
    return new Promise((resolve, reject) => {
      const where = `${this.at.host}:${this.at.port}`;
      const t = setTimeout(() => { this.close(); }, this.timeoutMs);
      // null: the connection failed, was lost, or said nothing in time
      this.got = line => { this.got = null; clearTimeout(t); if (line === null) reject(new Error(`no answer from ${where}`)); else resolve(line); };
      const s = this.sock ?? this.connect();
      s.write(q + '\n');
    });
  }

  /** Opens the connection. */
  private connect() {
    const s = net.connect({ host: this.at.host, port: this.at.port });
    this.sock = s;
    this.rx = '';
    s.setNoDelay(true);
    s.on('error', () => undefined);
    s.on('data', d => {
      if (this.sock !== s) return;
      this.rx += d.toString('latin1');
      const i = this.rx.indexOf('\n');
      if (i < 0) return;
      const line = this.rx.slice(0, i);
      this.rx = '';
      this.got?.(line);
    });
    s.on('close', () => { if (this.sock === s) this.close(); });
    return s;
  }

  /** Closes it; a question still open fails. */
  close() {
    const s = this.sock;
    this.sock = null;
    s?.destroy();
    this.got?.(null);
  }
}

/** SWR that stops transmitting, held this long (ms), unless the settings say otherwise */
export const SWR_STOP = 3;

/** Events: 'swr' (SwrState) when something changed, 'alc' (percent) at every reading, 'notice' (text, 'info' | 'error'), 'stop' (swr) when it stays over the stop limit. */
export class SwrMeter extends EventEmitter {
  state: SwrState = { tx: false, swr: null, high: false };
  private n = 0;
  private asker: RigctldAsk | null = null;
  private overTimer: NodeJS.Timeout | null = null;
  private stopTimer: NodeJS.Timeout | null = null;
  private stopped = false;
  private warned = false;
  private said = '';
  private tuning = false;

  /** While a deliberate Tune is running, warn on high SWR but do not cut transmit, so an ATU can be adjusted. */
  setTuning(on: boolean) { this.tuning = on; if (!on) this.stopped = false; }

  /** What it needs from core.ts. */
  constructor(private d: {
    settings(): SwrSettings;
    rig(): RigSettings | undefined;
    /** for tests: the first question after keying, then the pause between them, the time to answer, over the limit this long */
    ms?: { first?: number; every?: number; answer?: number; over?: number; stop?: number };
  }) { super(); }

  /** DigiStation keyed the radio, or went back to receive. Returns at once. */
  keyed(on: boolean) {
    const src = this.d.settings().source;
    if (src !== 'rig' && src !== 'net') return; // with radio sharing the radio itself says when it transmits
    if (on === this.state.tx) return;
    this.n++;
    this.show(on, null);
    if (on) void this.poll(this.n, src);
  }

  /** what radio sharing reads from the radio, whoever keyed it */
  shared(m: { tx: boolean; swr: number | null }) {
    if (this.d.settings().source === 'share') this.show(m.tx, m.swr);
  }

  /** settings changed, or the radio is gone */
  reset() {
    this.n++;
    this.asker?.close();
    this.asker = null;
    this.said = '';
    this.show(false, null);
  }

  /** Asks for the readings while we transmit; `n` tells an old round that a new one has begun. */
  private async poll(n: number, src: 'rig' | 'net') {
    const s = this.d.settings(), ms = this.d.ms;
    const at = src === 'rig' ? rigctldOf(this.d.rig()) : { host: s.host || '127.0.0.1', port: s.port || 4533 };
    if (!at) { this.say('SWR: the radio is not controlled through Hamlib. Choose another source in Settings → Radio.'); return; }
    if (!this.asker || this.asker.at.host !== at.host || this.asker.at.port !== at.port) {
      this.asker?.close();
      this.asker = new RigctldAsk(at, ms?.answer ?? 1000);
    }
    const a = this.asker;
    await wait(ms?.first ?? 250);
    while (this.n === n) {
      try {
        const line = await a.ask('l SWR');
        if (this.n !== n) return;
        if (/^RPRT -(4|11)$/.test(line.trim())) { this.say('SWR: this radio gives no SWR through Hamlib.'); return; }
        this.said = '';
        let alc: number | null = null;
        try { alc = parseAlc(await a.ask('l ALC')); if (this.n !== n) return; } catch { alc = null; }
        this.show(true, parseSwr(line), alc);
        if (alc !== null) this.emit('alc', alc); // also when it is the same as before: Auto ALC must know that it is fresh
        await wait(ms?.every ?? 300);
      } catch (e) {
        if (this.n !== n) return;
        this.show(true, null);
        this.say(`SWR: ${(e as Error).message}`);
        // a rigctld that is slow to answer must not be in the way when this transmission ends
        if (src === 'rig') return;
        await wait(2000);
      }
    }
  }

  /** Says a problem once, not at every reading. */
  private say(text: string) {
    if (this.said === text) return;
    this.said = text;
    this.emit('notice', text, 'error');
  }

  /** Passes a reading on, and warns or stops transmitting when the SWR is too high. */
  private show(tx: boolean, swr: number | null, alc: number | null = null) {
    const was = this.state;
    if (!tx || !was.tx) this.warned = this.stopped = false;
    // over the stop limit for a second: stop transmitting (once a transmission)
    const stopAt = this.d.settings().stopAbove ?? SWR_STOP;
    const stop = tx && swr !== null && stopAt > 0 && swr > stopAt && !this.tuning;
    if (!stop && this.stopTimer) { clearTimeout(this.stopTimer); this.stopTimer = null; }
    if (stop && !this.stopTimer && !this.stopped) {
      this.stopTimer = setTimeout(() => {
        this.stopTimer = null;
        this.stopped = true;
        const v = this.state.swr ?? swr;
        this.emit('stop', v);
        this.emit('notice', `Transmitting stopped: SWR ${v.toFixed(2)} stayed over ${stopAt}. Check the antenna before transmitting again.`, 'error');
      }, this.d.ms?.stop ?? 1000);
    }
    const limit = this.d.settings().limit ?? SWR_LIMIT;
    const over = tx && swr !== null && limit > 0 && swr > limit;
    if (!over && this.overTimer) { clearTimeout(this.overTimer); this.overTimer = null; }
    const next: SwrState = { tx, swr, high: over && was.high };
    if (tx && alc !== null) next.alc = alc; // only when the radio actually gives ALC (Hamlib/net), so sharing/idle keep the old shape
    // the first moment of a transmission can read high: warn when it stays there
    if (over && !was.high && !this.overTimer) {
      this.overTimer = setTimeout(() => {
        this.overTimer = null;
        this.state = { ...this.state, high: true };
        this.emit('swr', this.state);
        if (!this.warned) this.emit('notice', `High SWR: ${this.state.swr!.toFixed(2)} (limit ${limit}). Check the antenna; DigiStation goes on transmitting.`, 'error');
        this.warned = true;
      }, this.d.ms?.over ?? 700);
    }
    if (next.tx === was.tx && next.swr === was.swr && next.high === was.high && next.alc === was.alc) return;
    this.state = next;
    this.emit('swr', next);
  }
}
