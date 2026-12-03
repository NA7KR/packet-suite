/**
 * File Name stats.ts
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
 *
 */
/*
 * Stats page: what the BBS records (a stat_events table in fbb.db, optionally copied to MySQL) and
 * what the page shows. The log, the archive and the queries are shared with URONode-NG and Chat-NG
 * (packages/common). Messages are counted when they arrive, so housekeeping does not change the past.
 *
 *   login    call, a = telnet / RF / web, b = radio port; secs
 *   msg_in   call = from, a = P / B / T, b = the partner BBS it came from ('' = written here)
 *   msg_out  call = to, a = P / B / T, b = the partner it was forwarded to
 *   fwd      call = partner, a = in / out (who called), b = ok / failed, n = messages received, m = sent
 *
 * The first start with this version copies what fbb.db already has (logins, messages still on
 * the BBS, messages forwarded) so the page does not start empty.
 */
import { StatLog, StatsArchive, StatsEngine, Range } from '@na7kr/packet-common/dist/stats';
import type { Bbs } from './core';
import type { Message } from './db';
import { bus } from './bus';

export { RANGES, StatsArchive, maskMysql, unmaskMysql } from '@na7kr/packet-common/dist/stats';
export type { Range } from '@na7kr/packet-common/dist/stats';

const base = (c: string) => c.toUpperCase().replace(/-\d+$/, '');

export interface BbsStatsResult {
  buckets: { personal: number; bulletins: number; traffic: number; out: number; sessions: number; logins: number; users: number }[];
  totals: {
    received: number; local: number; forwardedIn: number; sent: number; personal: number; bulletins: number; traffic: number;
    sessions: number; failed: number; partners: number; logins: number; users: number;
  };
  loginsByKind: { k: string; n: number }[];
  partners: { k: string; n: number; failed: number; received: number; sent: number }[];
  senders: { k: string; n: number }[];
  /** where received messages came from: partner BBSs, '(here)' for this BBS's users */
  sources: { k: string; n: number }[];
}

export class BbsStats {
  readonly log: StatLog;
  readonly archive: StatsArchive;
  readonly engine: StatsEngine<BbsStatsResult>;
  private onFwd = (s: { partner: string; direction: string; sent?: number; received?: number; error?: string }) =>
    this.log.add('fwd', base(s.partner), s.direction, s.error ? 'failed' : 'ok', s.received ?? 0, s.sent ?? 0);

  constructor(private bbs: Bbs) {
    this.log = new StatLog(bbs.store.db);
    this.archive = new StatsArchive(this.log, () => bbs.cfg.mysql, () => bbs.call, bus);
    this.backfill();
    this.engine = new StatsEngine<BbsStatsResult>(this.log, this.archive, async q => {
      const [inB, outB, fwdB, logB, inT, outT, fwdT, failT, logT, pT, bT, tT, localT, kinds, partners, partnersFailed, senders, sources, partnerN, users] = await Promise.all([
        Promise.all(['P', 'B', 'T'].map(a => q.series('msg_in', { a }))), q.series('msg_out'), q.series('fwd'), q.series('login'),
        q.totals('msg_in'), q.totals('msg_out'), q.totals('fwd'), q.totals('fwd', { b: 'failed' }), q.totals('login'),
        q.totals('msg_in', { a: 'P' }), q.totals('msg_in', { a: 'B' }), q.totals('msg_in', { a: 'T' }), q.totals('msg_in', { b: '' }),
        q.top('login', 'a', 10), q.top('fwd', 'call', 20), q.top('fwd', 'call', 100, { b: 'failed' }),
        q.top('msg_in', 'call', 20, { b: '' }), q.top('msg_in', 'b', 20), q.distinct('fwd', 'call'), q.top('login', 'call', 25),
      ]);
      const failed = new Map(partnersFailed.map(x => [x.k, x.rows]));
      return {
        buckets: q.keys.map((_, i) => ({
          personal: inB[0][i].rows, bulletins: inB[1][i].rows, traffic: inB[2][i].rows, out: outB[i].rows,
          sessions: fwdB[i].rows, logins: logB[i].rows, users: logB[i].calls,
        })),
        totals: {
          received: inT.rows, local: localT.rows, forwardedIn: inT.rows - localT.rows, sent: outT.rows,
          personal: pT.rows, bulletins: bT.rows, traffic: tT.rows,
          sessions: fwdT.rows, failed: failT.rows, partners: partnerN, logins: logT.rows, users: logT.calls,
        },
        loginsByKind: kinds.map(x => ({ k: x.k, n: x.rows })),
        partners: partners.map(x => ({ k: x.k, n: x.rows, failed: failed.get(x.k) ?? 0, received: x.n, sent: x.m })),
        senders: senders.map(x => ({ k: x.k, n: x.rows })),
        sources: [{ k: '(here)', n: localT.rows }, ...sources.map(x => ({ k: x.k, n: x.rows }))].filter(x => x.n).sort((a, b) => b.n - a.n),
        users: users.map(x => ({ k: x.k, n: x.rows, secs: x.secs })),
      };
    });
    bus.on('forward:session', this.onFwd);
    bbs.store.onFwdSent = (num, partner) => {
      const m = bbs.store.getMessage(num);
      this.log.add('msg_out', m?.to_call ?? '', m?.type ?? '', base(partner));
    };
  }

  start() { this.archive.start(); }
  stop() { bus.off('forward:session', this.onFwd); this.bbs.store.onFwdSent = null; this.archive.stop(); this.log.close(); }

  get(range: Range, sysop: boolean) { return this.engine.get(range, sysop); }

  message(m: Message) { this.log.add('msg_in', m.from_call, m.type, m.source ? base(m.source) : ''); }

  /** A user (not a partner BBS: those are forwarding sessions) on a channel; port is the channel's port ("radio:0"). */
  login(call: string, kind: 'telnet' | 'ax25' | 'web', port = ''): number {
    return this.log.add('login', base(call), kind === 'ax25' ? 'RF' : kind, kind === 'ax25' ? port : '');
  }

  logout(id: number) { this.log.end(id); }

  /** Once: what fbb.db already knows, so the page has a past. */
  private backfill() {
    if (this.log.kvGet('backfill')) return;
    const db = this.log.db, now = Date.now();
    db.exec('BEGIN');
    try {
      db.prepare(`INSERT INTO stat_events (t, type, call, a, b, n, m, secs, changed)
        SELECT start, 'login', call,
          CASE WHEN port LIKE 'telnet%' THEN 'telnet' WHEN port = 'web' THEN 'web' ELSE 'RF' END,
          CASE WHEN port LIKE 'telnet%' OR port = 'web' THEN '' ELSE port END,
          1, 0, CASE WHEN end IS NULL THEN NULL ELSE MAX(0, (end - start) / 1000) END, ?
        FROM connects WHERE kind = 'user' ORDER BY id`).run(now);
      db.prepare(`INSERT INTO stat_events (t, type, call, a, b, n, m, changed)
        SELECT received, 'msg_in', from_call, type, CASE WHEN source = '' THEN '' ELSE source END, 1, 0, ? FROM messages ORDER BY num`).run(now);
      db.prepare(`INSERT INTO stat_events (t, type, call, a, b, n, m, changed)
        SELECT f.updated, 'msg_out', m.to_call, m.type, f.partner, 1, 0, ? FROM fwd f JOIN messages m ON m.num = f.num WHERE f.state = 'sent' ORDER BY f.updated`).run(now);
      this.log.kvSet('backfill', String(now));
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      bus.warn('stats', `could not copy the old logins and messages: ${(e as Error).message}`);
      this.log.kvSet('backfill', 'failed');
    }
  }
}
