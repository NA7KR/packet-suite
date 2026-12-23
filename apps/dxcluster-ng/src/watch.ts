/**
 * File Name watch.ts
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
 * Part of : Alerts
 * Purpose : The watch lists: which spots a user wants to be told about.
 *
 * Watch list: each user can watch countries (DXCC entities) or calls (wildcards), optionally only on
 * some bands and modes, and get an email and/or a phone push (ntfy) when one is spotted. The same
 * station on the same band and mode alerts a given watch at most once every alerts.repeatMinutes.
 */
import type { Cluster } from './node';
import type { Spot, Watch } from './db';
import { bus } from './bus';
import { cty } from './prefix';
import { bandOf } from './bands';
import { spotMode } from './mode';
import { sendMail, sendPush, PushPrefs } from './notify';
import { ztime } from './util';

const list = (s: string) => s.split(',').map(x => x.trim()).filter(Boolean);

/** "VP8*,3B8XX" style: * is a wildcard; a plain call matches itself, also with /P etc. */
export function callMatches(patterns: string, call: string): boolean {
  const c = call.toUpperCase();
  const base = c.split('/').sort((a, b) => b.length - a.length)[0];
  return list(patterns.toUpperCase()).some(p => {
    const re = new RegExp('^' + p.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*') + '$');
    return re.test(c) || re.test(base);
  });
}

/** A spot that is on someone's list. */
export interface Hit { watch: Watch; spot: Spot; band: string; mode: string; country: string }

/** Looks at every new spot and sends the alerts. */
export class WatchService {
  private recent = new Map<string, number>();

  constructor(private node: Cluster) {
    node.on('spot', (s: Spot) => { this.onSpot(s).catch(e => bus.error('watch', String((e as Error).stack || e))); });
  }

  /** The settings as they are now. */
  private get cfg() { return this.node.cfg.alerts; }

  /** Does this watch match this spot? */
  static matches(w: Watch, s: { call: string; freq: number; comment: string }): Hit | null {
    const band = bandOf(s.freq) ?? '';
    const mode = spotMode(s.freq, s.comment);
    const e = cty.lookup(s.call);
    if (w.kind === 'country') { if (!e || e.prefix.toUpperCase() !== w.value.toUpperCase()) return null; }
    else if (!callMatches(w.value, s.call)) return null;
    const bands = list(w.bands.toLowerCase()), modes = list(w.modes.toUpperCase());
    if (bands.length && !bands.includes(band)) return null;
    if (modes.length && !modes.includes(mode)) return null;
    return { watch: w, spot: s as Spot, band, mode, country: e?.name ?? '' };
  }

  /** A new spot: alert everyone who watches it and was not told a short while ago. */
  private async onSpot(s: Spot) {
    if (!this.cfg.enabled) return;
    const now = Date.now();
    const repeat = Math.max(1, this.cfg.repeatMinutes) * 60_000;
    for (const w of this.node.store.watches()) {
      const hit = WatchService.matches(w, s);
      if (!hit) continue;
      const key = `${w.id}|${s.call}|${hit.band}|${hit.mode}`;
      const last = this.recent.get(key);
      if (last && now - last < repeat) continue;
      this.recent.set(key, now);
      this.node.store.updateWatch(w.id, { hits: w.hits + 1, last_hit: now });
      this.node.emit('watchhit', { owner: w.owner, id: w.id, spot: s, band: hit.band, mode: hit.mode, country: hit.country });
      await this.deliver(hit);
    }
    if (this.recent.size > 5000) for (const [k, t] of this.recent) if (now - t > repeat) this.recent.delete(k);
  }

  /** The words of an alert. */
  private text(h: Hit) {
    const s = h.spot;
    const title = `${s.call} ${s.freq.toFixed(1)} ${h.mode || h.band}`.trim();
    const body = [
      `${s.call}${h.country ? ` (${h.country})` : ''} on ${s.freq.toFixed(1)} kHz ${h.band}${h.mode ? ' ' + h.mode : ''}`,
      `${s.comment ? `"${s.comment}" ` : ''}spotted by ${s.spotter} at ${ztime(s.time)} via ${s.origin}`,
      `Watch: ${h.watch.kind === 'country' ? 'country ' + (cty.byPrefix(h.watch.value)?.name ?? h.watch.value) : 'call ' + h.watch.value} — ${this.node.call}`,
    ].join('\n');
    return { title, body };
  }

  /** The user's chosen phone/app method, or null when they have none (or may not use it). */
  private pushFor(call: string): PushPrefs | null {
    const u = this.node.store.getUser(call);
    const p = this.node.store.prefs(call).push;
    if (!u || !p || p.type === 'none') return null;
    if (p.type === 'webhook' && u.priv < 5 && !this.cfg.userWebhooks) return null;
    return p;
  }

  /** Send it by email and to the phone, as the user chose. A failure is logged and does not stop the other one. */
  private async deliver(h: Hit) {
    const u = this.node.store.getUser(h.watch.owner);
    if (!u) return;
    const { title, body } = this.text(h);
    if (h.watch.email && u.email) {
      try { await sendMail({ host: this.cfg.smtpHost, port: this.cfg.smtpPort, from: this.cfg.from }, u.email, `DX alert: ${title}`, body); }
      catch (e) { bus.warn('watch', `email to ${u.call} failed: ${(e as Error).message}`); }
    }
    const push = h.watch.push ? this.pushFor(u.call) : null;
    if (push) {
      const s = h.spot;
      try { await sendPush(push, this.cfg.ntfyServer, title, body, { call: s.call, freq: s.freq, band: h.band, mode: h.mode, country: h.country, comment: s.comment, spotter: s.spotter, time: new Date(s.time).toISOString(), node: this.node.call }); }
      catch (e) { bus.warn('watch', `${push.type} alert to ${u.call} failed: ${(e as Error).message}`); }
    }
  }

  /** "Send test" on the web page: tries the user's email and chosen app, and reports each. */
  async test(call: string): Promise<{ email: string; push: string }> {
    const u = this.node.store.getUser(call);
    const body = `Test alert from the ${this.node.call} DX cluster. If you can read this, ${call}'s watch-list alerts will reach you here.`;
    const title = `DX alert test from ${this.node.call}`;
    const res = { email: 'no email address in My account', push: 'no phone/app method chosen' };
    if (u?.email) {
      try { await sendMail({ host: this.cfg.smtpHost, port: this.cfg.smtpPort, from: this.cfg.from }, u.email, title, body); res.email = `sent to ${u.email}`; }
      catch (e) { res.email = `failed: ${(e as Error).message}`; }
    }
    const p = this.node.store.prefs(call).push;
    if (p && p.type !== 'none') {
      const ok = this.pushFor(call);
      if (!ok) res.push = 'webhooks are for the sysop only on this node';
      else {
        try { await sendPush(ok, this.cfg.ntfyServer, title, body, { test: true, node: this.node.call }); res.push = `sent by ${ok.type}`; }
        catch (e) { res.push = `failed: ${(e as Error).message}`; }
      }
    }
    return res;
  }
}
