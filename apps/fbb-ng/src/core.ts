/**
 * File Name core.ts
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
 * Part of : Program core
 * Purpose : The BBS itself: who is connected, taking in a message, and deciding where it goes.
 *
 * The BBS itself: config + store + live channels, message posting and routing.
 */
import { bus } from './bus';
import type { Channel } from './channel';
import type { ConfigStore, Partner } from './config';
import { Store, Message, MsgType } from './db';
import type { AgwEngine } from './transports/agw';
import type { SevenPlus } from './sevenplus/service';
import type { Satellites } from './satellites';
import type { EmailGateway } from './email/gateway';
import { filterMessage } from './msgfilter';

export const VERSION = '0.1';
export const SOFTWARE = 'FBB-NG';

export const baseCall = (c: string) => c.toUpperCase().replace(/-\d+$/, '');
/** A forwarding partner's key: its full call (K7EK and K7EK-6 are different BBSs); -0 is the same as none. */
export const partnerKey = (c: string) => c.toUpperCase().trim().replace(/-0$/, '');
export const isCallsign = (c: string) => /^[A-Z0-9]{1,3}[0-9][A-Z0-9]{0,4}(-\d{1,2})?$/i.test(c) && /[A-Z]/i.test(c);

/**
 * What is wrong with an @ field (a distribution such as WW or #WOR, a BBS call or a full hierarchical address),
 * or '' if it is fine. It goes into space-separated forwarding lines, so it must be one word.
 */
export function badAt(at: string): string {
  if (/\s/.test(at)) return 'it must be one word, without spaces';
  if (at.length > 40) return 'it is longer than 40 characters';
  if (!/^#?[A-Z0-9][A-Z0-9-]*(\.#?[A-Z0-9][A-Z0-9-]*)*$/i.test(at)) return 'only letters, digits, - and # are allowed, with dots between the parts';
  return '';
}

/** Shell-style wildcard (* ?) on upper-case strings. */
export function wild(pattern: string, s: string): boolean {
  const re = new RegExp('^' + pattern.toUpperCase().replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$');
  return re.test(s.toUpperCase());
}

/** BBS calls named in R: lines, newest first. */
export function rPath(headers: string): string[] {
  const out: string[] = [];
  for (const line of headers.split('\n')) {
    const m = /^R:\S+\s+(?:\d+)?@:?([A-Z0-9-]+)/i.exec(line.trim()) || /^R:\S+.*?@:?([A-Z0-9]+[0-9][A-Z0-9]*)/i.exec(line.trim());
    if (m) out.push(baseCall(m[1]));
  }
  return out;
}

/** Full hierarchical address of the BBS on the oldest R: line (origin). */
export function originBbs(headers: string): string {
  const lines = headers.split('\n').filter(l => l.startsWith('R:'));
  const last = lines[lines.length - 1];
  if (!last) return '';
  const m = /@:?([A-Z0-9#.\-]+)/i.exec(last);
  return m ? m[1].toUpperCase() : '';
}

/** Split leading R: lines off a message text. */
export function splitHeaders(text: string): { headers: string; body: string } {
  const lines = text.split('\n');
  let i = 0;
  while (i < lines.length && /^R:\d{6}\/\d{4}/i.test(lines[i])) i++;
  const headers = lines.slice(0, i).join('\n');
  let rest = lines.slice(i);
  while (rest.length && rest[0].trim() === '') rest = rest.slice(1);
  return { headers, body: rest.join('\n') };
}

/** Text as it goes on the wire: R: lines, blank line, body. */
export function wireText(m: Pick<Message, 'headers' | 'body'>): string {
  const body = m.body.replace(/\s+$/, '');
  return m.headers ? `${m.headers}\n\n${body}\n` : `${body}\n`;
}

/** A new message as it comes in; post() fills in the rest. */
export interface PostInput {
  type: MsgType;
  from: string;
  to: string;
  at?: string;
  subject: string;
  body: string;
  bid?: string;
  headers?: string;
  source?: string;
  created?: number;
  hold?: boolean;
}

/** One BBS. main.ts makes it and hangs the other parts on it. */
export class Bbs {
  channels = new Set<Channel>();
  /** shutting down: new connections are turned away while the open ones finish */
  closing = false;
  engines: AgwEngine[] = [];
  /** set by Forwarder */
  forwardNow: (partner?: string) => void = () => {};
  /**
   * Messages a partner answered with an error after it had the data, by partner and number, since the program started.
   * The count is of the refusals in sessions where the partner took other mail, so where the message is to blame.
   */
  readonly refusedMail = new Map<string, Map<number, number>>();
  /** BIDs currently arriving on some channel, so a second offer gets '=' (later) */
  receiving = new Set<string>();
  conference = new Set<Channel>();
  /** called with every new message (7PLUS collector, mail servers) */
  readonly onPost: ((m: Message) => void)[] = [];
  sevenPlus?: SevenPlus;
  satellites?: Satellites;
  email?: EmailGateway;
  /** the Stats page's log (set by main) */
  stats?: import('./stats').BbsStats;
  readonly startedAt = Date.now();

  constructor(readonly conf: ConfigStore, readonly store: Store) {}

  /** The settings of now. */
  get cfg() { return this.conf.cfg; }
  /** The call on the air, with its SSID. */
  get call() { return this.cfg.bbs.call.toUpperCase(); }
  /** the call in mail addresses, BIDs and forwarding logins: no SSID, as in FBB (NA7KR-1 on the air is NA7KR in addresses) */
  get mailCall() { return this.call.replace(/-\d+$/, ''); }
  /** Our full address, such as W1AW.#CT.CT.USA.NOAM. */
  get hierarchy() { return (this.cfg.bbs.hierarchy || this.mailCall).toUpperCase(); }

  /**
   * The line that tells another BBS what we are and can do. The letters are read by other programs; see negotiate()
   * in forward/fbb.ts.
   */
  sid() { return `[${SOFTWARE.replace('-', '')}-${VERSION}-B1FHM$]`; }

  /** Keep a list of who is connected, until the channel closes. */
  addChannel(ch: Channel) {
    this.channels.add(ch);
    bus.emit('channels:changed');
    ch.once('closed', () => {
      this.channels.delete(ch);
      this.conference.delete(ch);
      bus.emit('channels:changed');
    });
  }

  /** Every connection of a station, whatever its SSID. */
  channelsFor(call: string) {
    return [...this.channels].filter(c => baseCall(c.call) === baseCall(call));
  }

  /** The partner with this call: exactly this one first, else one with the same call and another SSID. */
  partner(call: string): Partner | undefined {
    const ps = this.cfg.forwarding.partners;
    return ps.find(p => partnerKey(p.call) === partnerKey(call)) ?? ps.find(p => baseCall(p.call) === baseCall(call));
  }

  /** Is this @BBS address us (or empty)? */
  isLocal(at: string): boolean {
    if (!at) return true;
    const first = at.toUpperCase().split('.')[0];
    return first === this.mailCall || first === this.call;
  }

  /**
   * The R: line this BBS puts on top of a message: when, where, our number and the BID. Other BBSs read it, so its
   * form is fixed.
   */
  makeRLine(num: number, bid: string, when = new Date()): string {
    const p = (n: number) => String(n).padStart(2, '0');
    const d = `${p(when.getUTCFullYear() % 100)}${p(when.getUTCMonth() + 1)}${p(when.getUTCDate())}/${p(when.getUTCHours())}${p(when.getUTCMinutes())}Z`;
    const qth = this.cfg.bbs.qth ? ` [${this.cfg.bbs.qth}]` : '';
    const zip = this.cfg.bbs.zip ? ` Z:${this.cfg.bbs.zip}` : '';
    return `R:${d} @:${this.hierarchy} #:${num}${qth}${zip} ${SOFTWARE}${VERSION} $:${bid}`;
  }

  /** Partner for a private / NTS message, or null if unroutable. */
  routePrivate(at: string, exclude: string[] = []): Partner | null {
    const addr = at.toUpperCase();
    const parts = addr.split('.');
    const enabled = this.cfg.forwarding.partners.filter(p => p.enabled && !exclude.includes(baseCall(p.call)));
    const direct = enabled.find(p => partnerKey(p.call) === parts[0]) ?? enabled.find(p => baseCall(p.call) === parts[0]);
    if (direct) return direct;
    // most specific first: try the full address, then each hierarchy element left to right
    for (const target of [addr, ...parts]) {
      for (const p of enabled) {
        if (p.routes.some(r => wild(r, target))) return p;
      }
    }
    return null;
  }

  /** The partners that want bulletins for this area, without the ones that had it already. */
  routeBulletin(at: string, exclude: string[]): Partner[] {
    const parts = at.toUpperCase().split('.');
    return this.cfg.forwarding.partners.filter(p =>
      p.enabled && !exclude.includes(baseCall(p.call)) &&
      p.bulletins.some(b => parts.some(x => wild(b, x)) || wild(b, at)));
  }

  /** Store a message (typed here or received) and queue it for forwarding. */
  post(inp: PostInput): Message {
    const type = inp.type;
    const from = baseCall(inp.from);
    const to = inp.to.toUpperCase().trim();
    let at = (inp.at ?? '').toUpperCase().trim();

    if (type !== 'B' && !at) {
      // address private mail: local user, else white pages home BBS
      const u = this.store.getUser(to);
      const wp = this.store.wpGet(to);
      if (!(u && (!u.home_bbs || this.isLocal(u.home_bbs))) && wp?.home_bbs && !this.isLocal(wp.home_bbs) && !badAt(wp.home_bbs)) at = wp.home_bbs;
    }
    if (type !== 'B' && at && this.isLocal(at)) at = this.hierarchy;

    const num = this.store.nextNumber();
    const bid = (inp.bid || `${num}_${this.mailCall}`).toUpperCase().slice(0, 12);
    const rline = this.makeRLine(num, bid);
    const headers = inp.headers ? `${rline}\n${inp.headers}` : rline;

    // FBB M_FILTER: rules and/or an external program decide K / A / H
    const mf = filterMessage(this.cfg.messageFilter, { type, from, to, at, subject: inp.subject, body: inp.body, headers }, this.conf.dataDir);
    const status = mf.status || (inp.hold ? 'H' : type === 'B' ? '$' : 'N');
    if (mf.status) bus.info('filter', `new message ${type} ${from} > ${to}${at ? ' @ ' + at : ''} "${inp.subject.slice(0, 40)}": ${mf.status === 'K' ? 'killed' : mf.status === 'A' ? 'archived' : 'held'} by ${mf.why}`);
    const msg = this.store.addMessage({
      type, status,
      from_call: from, to_call: to, at_bbs: at, bid, subject: inp.subject.slice(0, 80),
      headers, body: inp.body.replace(/\r\n?/g, '\n').replace(/\s+$/, ''), created: inp.created ?? Date.now(), source: inp.source ?? '',
    });
    this.queueForward(msg);
    bus.info('msg', `#${msg.num} ${type} ${from} > ${to}${at ? ' @ ' + at : ''} "${msg.subject}"${inp.source ? ' from ' + inp.source : ''}`);
    bus.emit('message:new', { num: msg.num, type, to, from, at, subject: msg.subject });

    // white pages harvesting and WP server
    if (this.cfg.wp.enabled) {
      const origin = originBbs(headers.split('\n').slice(1).join('\n'));
      if (origin && inp.source) this.store.wpUpdate({ call: from, home_bbs: origin, updated: msg.created - 86400000 * 365 }, 'R');
      // private WP mail to us is used up here; WP bulletins (@ WW) are read too, and killed once forwarded
      if (to === 'WP' && (type === 'P' ? this.isLocal(at) : type === 'B' && msg.status === '$')) this.processWpMessage(msg);
    }
    // a local user waiting for this mail?
    if (type !== 'B' && this.isLocal(at)) {
      for (const ch of this.channelsFor(to)) if (ch.state === 'BBS') ch.writeLine(`\n*** New mail #${msg.num} from ${from}: ${msg.subject}`);
    }
    for (const h of this.onPost) {
      try { h(msg); } catch (e) { bus.warn('msg', `#${msg.num}: ${(e as Error).message}`); }
    }
    return msg;
  }

  /**
   * Put a message in the queue of the right partners. A bulletin never goes back to a BBS in its R: lines; `force`
   * (re-route by the sysop) leaves that check out.
   */
  queueForward(msg: Message, force = false) {
    if (msg.status === 'K' || msg.status === 'A' || msg.status === 'H') return [];
    const exclude = [...rPath(msg.headers).filter(c => c !== this.call), baseCall(msg.source || '')].filter(Boolean);
    const queued: string[] = [];
    if (msg.type === 'B') {
      if (!msg.at_bbs) return queued;
      for (const p of this.routeBulletin(msg.at_bbs, force ? [] : exclude)) {
        this.store.queueFwd(msg.num, partnerKey(p.call));
        queued.push(partnerKey(p.call));
      }
    } else if (msg.at_bbs && !this.isLocal(msg.at_bbs)) {
      const p = this.routePrivate(msg.at_bbs, force ? [] : [baseCall(msg.source || '')].filter(Boolean));
      if (p) { this.store.queueFwd(msg.num, partnerKey(p.call)); queued.push(partnerKey(p.call)); }
      else bus.warn('route', `#${msg.num}: no route for @ ${msg.at_bbs}`);
    }
    return queued;
  }

  /**
   * "On yymmdd CALL/U @ BBS zip ZIP name qth" lines from WP update messages. /U was entered by the user;
   * /G and /I were gathered from message headers and R: lines.
   */
  processWpMessage(msg: Message) {
    let n = 0;
    for (const line of msg.body.split('\n')) {
      const m = /^On\s+(\d{6})\s+([A-Z0-9]+)\/(\w)\s+@\s+(\S+)(?:\s+zip\s+(\S+))?(?:\s+(\S+))?\s*(.*)$/i.exec(line.trim());
      if (!m) continue;
      const [, date, call, kind, bbs, zip, name, qth] = m;
      if (badAt(bbs)) continue;
      const y = 2000 + Number(date.slice(0, 2)), mo = Number(date.slice(2, 4)) - 1, d = Number(date.slice(4, 6));
      // a date in the future would keep every later update out
      const updated = Math.min(Date.UTC(y > 2070 ? y - 100 : y, mo, d), Date.now());
      if (this.store.wpUpdate({
        call, home_bbs: bbs.toUpperCase(), zip: zip === '?' ? '' : zip ?? '',
        name: name === '?' ? '' : name ?? '', qth: qth === '?' ? '' : qth ?? '', updated,
      }, kind.toUpperCase() === 'U' ? 'WU' : 'WP')) n++;
    }
    bus.info('wp', `#${msg.num}: ${n} white pages updates from ${msg.from_call}`);
    this.wpDone(msg.num);
  }

  /**
   * Kill a WP message when nothing more is to be done with it: read here, and every partner it is queued for has
   * taken or refused it. Called after reading one and after each partner's answer. Our own daily updates count too,
   * they would otherwise pile up in the mail of the user whose call the BBS has.
   */
  wpDone(num: number) {
    if (!this.cfg.wp.enabled) return;
    const m = this.store.getMessage(num);
    if (!m || m.status === 'K' || m.status === 'H' || m.status === 'A') return;
    const ownUpdate = m.type === 'P' && m.from_call === this.mailCall && m.subject === 'WP Update'
      && m.to_call === (this.cfg.wp.updateTo || 'WP').toUpperCase();
    if ((m.to_call === 'WP' || ownUpdate) && this.store.allForwarded(num)) this.store.setStatus(num, 'K');
  }

  /** Substitute $C $N $Q $D $T $M in sysop texts. */
  expand(text: string, call: string, name: string) {
    const d = new Date();
    return text
      .replace(/\$C/g, this.call).replace(/\$N/g, name || call).replace(/\$Q/g, this.cfg.bbs.qth)
      .replace(/\$D/g, d.toISOString().slice(0, 10)).replace(/\$T/g, d.toISOString().slice(11, 16) + 'Z')
      .replace(/\$M/g, String(this.store.nextNumber() - 1)).replace(/\$S/g, this.cfg.bbs.sysopName);
  }
}
