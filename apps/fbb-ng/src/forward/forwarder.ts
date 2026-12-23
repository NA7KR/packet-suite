/**
 * File Name forwarder.ts
 * NA7KR Packet Suite - FBB-NG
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
 * Part of : Forwarding
 * Purpose : Calls the partner BBSs, by the clock or when asked.
 *
 * Outgoing forwarding: connects to partner BBSs on schedule or on demand
 * (telnet, or AX.25 through an AGW engine with digipeaters / node script).
 */
import type { Partner } from '../config';
import { Bbs, baseCall, partnerKey } from '../core';
import { bus } from '../bus';
import type { Channel } from '../channel';
import { telnetConnect } from '../transports/telnet';
import { fbbExchange, mblSend, negotiate, sidFor, FwdStats } from './fbb';

/** How it went with a partner, for the web console. */
export interface PartnerStatus {
  call: string;
  running: boolean;
  lastAttempt: number;
  lastOk: number;
  lastResult: string;
}

/** Makes the outgoing calls. Incoming ones are in bbs/session.ts. */
export class Forwarder {
  private status = new Map<string, PartnerStatus>();
  private timer: NodeJS.Timeout | null = null;

  constructor(private bbs: Bbs) {
    bbs.forwardNow = (p?: string) => this.forwardNow(p);
  }

  /** Look every 30 seconds whether someone is due. */
  start() {
    this.timer = setInterval(() => this.tick(), 30_000);
    setTimeout(() => this.tick(), 15_000);
  }

  /** No new calls. */
  stop() { if (this.timer) clearInterval(this.timer); }

  /** A partner's status, made when it is first asked for. */
  st(call: string): PartnerStatus {
    const c = partnerKey(call);
    let s = this.status.get(c);
    if (!s) { s = { call: c, running: false, lastAttempt: 0, lastOk: 0, lastResult: '' }; this.status.set(c, s); }
    return s;
  }

  /** Every partner with its status and queue, for the web console. */
  allStatus() {
    const counts = this.bbs.store.fwdCounts();
    return this.bbs.cfg.forwarding.partners.map(p => ({
      ...this.st(p.call), enabled: p.enabled, intervalMin: p.intervalMin, protocol: p.protocol,
      via: p.connect.via, pending: counts[partnerKey(p.call)]?.pending ?? 0, sent: counts[partnerKey(p.call)]?.sent ?? 0,
    }));
  }

  /** Call the partners whose time has come: those with mail waiting, and those we also call to fetch mail. */
  private tick() {
    if (!this.bbs.cfg.forwarding.enabled) return;
    const counts = this.bbs.store.fwdCounts();
    for (const p of this.bbs.cfg.forwarding.partners) {
      if (!p.enabled || !p.intervalMin) continue;
      const s = this.st(p.call);
      if (s.running) continue;
      const due = Date.now() - s.lastAttempt >= p.intervalMin * 60_000;
      const pending = counts[partnerKey(p.call)]?.pending ?? 0;
      if (due && (pending > 0 || p.poll !== false)) void this.run(p);
    }
  }

  /** Call now: this partner, or everyone with mail waiting. */
  forwardNow(call?: string) {
    const counts = this.bbs.store.fwdCounts();
    for (const p of this.bbs.cfg.forwarding.partners) {
      if (!p.enabled) continue;
      if (call && partnerKey(p.call) !== partnerKey(call) && baseCall(p.call) !== partnerKey(call)) continue;
      if (!call && !(counts[partnerKey(p.call)]?.pending)) continue;
      void this.run(p);
    }
  }

  /** Make the connection. */
  private async open(p: Partner): Promise<Channel> {
    const c = p.connect;
    if (c.via === 'telnet') {
      if (!c.host || !c.port) throw new Error('telnet partner needs host and port');
      return telnetConnect(c.host, c.port, baseCall(p.call));
    }
    const eng = this.bbs.engines.find(e => e.cfg.name === c.agw) ?? (c.agw ? undefined : this.bbs.engines[0]);
    if (!eng) throw new Error(`AGW engine "${c.agw ?? ''}" not configured`);
    return eng.connect(c.radioPort ?? 0, eng.cfg.calls[0] ?? this.bbs.call, c.target || p.call, c.digis ?? []);
  }

  /**
   * One whole call: connect, the script, the SIDs, the exchange. Never two at once with the same partner. Null = not
   * started.
   */
  async run(p: Partner): Promise<FwdStats | null> {
    const s = this.st(p.call);
    if (s.running) return null;
    // they may be connected to us right now
    if (this.bbs.channelsFor(p.call).some(ch => this.bbs.partner(ch.call) === p && !ch.outgoing && !ch.closed && ch.state.startsWith('forward'))) return null;
    s.running = true;
    s.lastAttempt = Date.now();
    bus.emit('forward:changed');
    const pc = partnerKey(p.call);
    let stats: FwdStats = { sent: 0, received: 0, rejected: 0 };
    let ch: Channel | null = null;
    try {
      bus.info('forward', `connecting to ${pc} via ${p.connect.via}${p.connect.via === 'telnet' ? ` ${p.connect.host}:${p.connect.port}` : ` ${p.connect.target || pc}`}`);
      ch = await this.open(p);
      ch.setState(`forward ${pc} connecting`);
      this.bbs.addChannel(ch);

      // connect script: log in, hop through nodes …
      let script = p.connect.script ?? [];
      if (!script.length && p.connect.via === 'telnet' && p.connect.password) {
        script = [
          { expect: 'callsign' }, { send: this.bbs.mailCall },
          { expect: 'password' }, { send: p.connect.password },
        ];
      }
      for (const step of script) {
        if (step.expect && !(await ch.expect(step.expect, (step.timeoutSec ?? 60) * 1000))) {
          throw new Error(`script: did not get "${step.expect}"`);
        }
        // {password} in a step: the partner's password field, so it isn't written in the script itself
        if (step.send !== undefined) ch.writeLine(step.send.replace(/\{password\}/g, p.connect.password ?? ''));
      }

      // their SID then the prompt
      let flags = '';
      for (;;) {
        const l = await ch.readLine(180_000);
        if (l === null) throw new Error('no prompt from partner');
        const t = l.trim();
        const f = sidFlags(t);
        if (f !== null) flags = f;
        if (t.endsWith('>')) break;
      }
      const mode = negotiate(p.protocol, flags);
      ch.writeLine(sidFor(this.bbs, mode));
      stats = mode === 'mbl' ? await mblSend(this.bbs, ch, p) : await fbbExchange(this.bbs, ch, p, mode, true);
      s.lastResult = stats.error ? `error: ${stats.error}` : `ok: ${stats.sent} sent, ${stats.received} received`;
      if (!stats.error) s.lastOk = Date.now();
    } catch (e) {
      stats.error = (e as Error).message;
      s.lastResult = `failed: ${stats.error}`;
      bus.warn('forward', `${pc}: ${stats.error}`);
      if (ch && !ch.closed) ch.disconnect();
    } finally {
      s.running = false;
      bus.emit('forward:changed');
      bus.emit('forward:session', { partner: pc, direction: 'out', ...stats, ts: Date.now() });
    }
    return stats;
  }
}

/**
 * The flags of a partner's SID ("[FBB-7.0.11-AB1FHMRX$]" → "AB1FHMRX$"), or null when the line has none.
 * The SID may follow the rest of a prompt that had no line end (" : [FBB-7.0.11-AB1FHMRX$]").
 */
export function sidFlags(line: string): string | null {
  const m = /\[([A-Za-z0-9._]+(?:-[A-Za-z0-9._]+)*-([A-Za-z0-9$]+))\]\s*$/.exec(line.trim());
  return m ? m[2].toUpperCase() : null;
}
