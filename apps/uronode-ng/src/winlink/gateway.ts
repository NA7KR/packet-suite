/**
 * File Name gateway.ts
 * NA7KR Packet Suite - URONode-NG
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
 * Part of : Winlink
 * Purpose : The RMS gateway: passes a station on to Winlink.
 *
 * Winlink RMS gateway: a station that connects to the gateway call (over packet, VARA,
 * ARDOP or Pactor) is passed to a Winlink CMS, which then runs B2F with it end to end.
 * Optionally the gateway reports its channel and software version to the Winlink web
 * services, as Winlink asks of gateway sysops (needs a web-service key issued by Winlink).
 */
import type { Channel } from '../channel';
import type { Config } from '../config';
import { normCall } from '../ax25/frame';
import { bus } from '../bus';
import { cmsConnect } from './cms';
import { bridge } from '../shell/gateway';

/** What the Winlink page shows. */
export interface WinlinkStatus {
  enabled: boolean;
  call: string;
  cms: string;
  active: { call: string; via: string; since: number }[];
  sessions: number;
  failures: number;
  lastError: string;
  lastReport: { ts: number; ok: boolean; text: string } | null;
}

const API = 'https://api.winlink.org';
const NS = 'http://schemas.datacontract.org/2004/07/winlink.cms.webservices';
const esc = (s: unknown) => String(s ?? '').replace(/[<>&'"]/g, c => `&#${c.charCodeAt(0)};`);

/** The gateway of this node. The settings are read each time, so a change works at once. */
export class WinlinkGateway {
  private active = new Map<number, { call: string; via: string; since: number }>();
  private sessions = 0;
  private failures = 0;
  private lastError = '';
  private lastReport: WinlinkStatus['lastReport'] = null;
  private timers: NodeJS.Timeout[] = [];

  /** `software` and `version` go to Winlink with the report. */
  constructor(private getCfg: () => Config, private software: string, private version: string) {}

  /** The gateway's settings of now. */
  private get cfg() { return this.getCfg().winlink; }
  /** the gateway call, or '' when the gateway is off */
  get call(): string { const w = this.cfg; return w?.enabled ? normCall(w.call ?? '') : ''; }
  /** The locator that is reported: its own, else the node's. */
  private get grid() { return (this.cfg.gridSquare || this.getCfg().node.locator || '').trim(); }

  /** is this a call for the gateway, on a port it answers on? */
  answers(to: string, port: string): boolean {
    const c = this.call;
    if (!c || normCall(to) !== c) return false;
    const ports = this.cfg.ports ?? [];
    return !ports.length || ports.includes(port);
  }

  /** One user: greeting, CMS login, then bytes both ways until either end goes. */
  async serve(ch: Channel, via: string): Promise<void> {
    const w = this.cfg;
    const user = normCall(ch.call) || ch.call.toUpperCase();
    if (this.active.size >= Math.max(1, w.maxUsers || 1)) {
      ch.writeLine(`*** ${this.call}: the gateway is busy, try again later.`);
      setTimeout(() => ch.disconnect(), 1500);
      return;
    }
    this.active.set(ch.id, { call: user, via, since: Date.now() });
    ch.setState('Winlink');
    try {
      ch.write(`\r${this.call} - ${this.software} ${this.version} (${this.grid || 'no locator'})\r\r`);
      if (w.banner?.trim()) ch.write(w.banner.trim().replace(/\r\n?|\n/g, '\r') + '\r');
      if (!w.password) throw new Error('the gateway has no Winlink password set');
      let cms;
      try {
        cms = await cmsConnect({ host: w.cmsHost || 'cms.winlink.org', port: w.cmsPort || 8772, userCall: user, gatewayCall: this.call, password: w.password, frequency: w.frequency || 0, mode: w.mode ?? 0 });
      } catch (e) { throw new Error((e as Error).message); }
      this.sessions++;
      bus.info('winlink', `${user} on ${via} connected to the CMS ${w.cmsHost}:${w.cmsPort}`);
      const t0 = Date.now(), in0 = ch.bytesIn, out0 = ch.bytesOut;
      const why = await bridge(ch, cms, { escape: '\0', idleMin: 10, raw: true });
      bus.info('winlink', `${user} left the CMS (${why}) after ${Math.round((Date.now() - t0) / 1000)} s, ${ch.bytesIn - in0} bytes in, ${ch.bytesOut - out0} out`);
      if (why !== 'user') ch.disconnect();
      if (why !== 'remote') cms.disconnect();
    } catch (e) {
      this.failures++;
      this.lastError = `${new Date().toISOString().slice(0, 16)}Z ${user}: ${(e as Error).message}`;
      bus.warn('winlink', `${user} on ${via}: ${(e as Error).message}`);
      ch.writeLine(`*** No connection to Winlink: ${(e as Error).message}. 73`);
      setTimeout(() => ch.disconnect(), 2000);
    } finally {
      this.active.delete(ch.id);
    }
  }

  // ------------------------------------------------------------ reports to the Winlink web services

  /** Start the hourly report. Without a web-service key there is none. */
  start() {
    this.stop();
    const w = this.cfg;
    if (!this.call || !w.apiKey?.trim()) return;
    const run = () => { void this.report(); };
    this.timers.push(setTimeout(run, 60_000), setInterval(run, 60 * 60_000));
  }

  /** Stop reporting. Sessions going on are left alone. */
  stop() { for (const t of this.timers) { clearTimeout(t); clearInterval(t); } this.timers = []; }

  /** POST one web-service call (XML, as the Winlink services take it) */
  private async post(op: string, query: Record<string, string>, body: string): Promise<string> {
    const url = `${API}${op}?${new URLSearchParams({ ...query, format: 'json' })}`;
    const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/xml' }, body, signal: AbortSignal.timeout(30_000) });
    const text = await r.text();
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    try {
      const j = JSON.parse(text);
      if (j?.ResponseStatus?.ErrorCode) throw new Error(`${j.ResponseStatus.ErrorCode}: ${j.ResponseStatus.Message ?? ''}`);
    } catch (e) { if (!(e instanceof SyntaxError)) throw e; }
    return text;
  }

  /** the channel and the software version, as the gateway sysop guidelines ask */
  async report(): Promise<boolean> {
    const w = this.cfg, call = this.call, key = w.apiKey?.trim();
    if (!call || !key) return false;
    const base = call.replace(/-\d+$/, '');
    try {
      await this.post('/channel/add', { Callsign: call, Key: key }, `<ChannelAdd xmlns="${NS}">`
        + `<BaseCallsign>${esc(base)}</BaseCallsign><Baud>${esc(w.baud)}</Baud><Callsign>${esc(call)}</Callsign>`
        + `<Frequency>${esc(w.frequency)}</Frequency><GridSquare>${esc(this.grid)}</GridSquare><Mode>${esc(w.mode)}</Mode>`
        + `<Power>${esc(w.power)}</Power><Height>${esc(w.height)}</Height><Gain>${esc(w.gain)}</Gain><Direction>${esc(w.direction)}</Direction>`
        + `<Hours>${esc(w.hours || '24/7')}</Hours><ServiceCode>${esc(w.serviceCode || 'PUBLIC')}</ServiceCode><Key>${esc(key)}</Key></ChannelAdd>`);
      await this.post('/version/add', { Callsign: call, Program: this.software, Version: this.version, Key: key },
        `<VersionAdd xmlns:i="http://www.w3.org/2001/XMLSchema-instance" xmlns="${NS}"><Key>${esc(key)}</Key><Callsign>${esc(call)}</Callsign>`
        + `<Comments>${esc(this.software)}</Comments><Program>${esc(this.software)}</Program><Version>${esc(this.version)}</Version></VersionAdd>`);
      this.lastReport = { ts: Date.now(), ok: true, text: 'channel and version reported' };
      return true;
    } catch (e) {
      this.lastReport = { ts: Date.now(), ok: false, text: (e as Error).message };
      bus.warn('winlink', `channel report to Winlink failed: ${(e as Error).message}`);
      return false;
    }
  }

  /** Everything for the Winlink page. */
  status(): WinlinkStatus {
    const w = this.cfg;
    return {
      enabled: !!w?.enabled, call: this.call, cms: `${w?.cmsHost || 'cms.winlink.org'}:${w?.cmsPort || 8772}`,
      active: [...this.active.values()], sessions: this.sessions, failures: this.failures, lastError: this.lastError, lastReport: this.lastReport,
    };
  }
}
