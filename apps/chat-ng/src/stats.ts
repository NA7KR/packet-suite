/**
 * File Name stats.ts
 * NA7KR Packet Suite - Chat-NG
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
 * Purpose : What the chat server counts for its Stats page.
 *
 * Stats page: what the chat server records (data/stats.db, optionally copied to MySQL) and what
 * the page shows. The log, the archive and the queries are shared with URONode-NG and FBB-NG
 * (packages/common).
 *
 *   login  call, a = telnet / web; secs (a user joining the chat here)
 *   msg    call, a = the chat node the user is on, b = topic (lines said here and lines that came over links)
 *   link   call = the other chat node, a = in / out (who called), b = its alias; secs it was up
 */
import path from 'node:path';
import { StatLog, StatsArchive, StatsEngine, Range } from '@na7kr/packet-common/dist/stats';
import type { ChatServer, Member } from './chat';
import { bus } from './bus';

export { RANGES, StatsArchive, maskMysql, unmaskMysql } from '@na7kr/packet-common/dist/stats';
export type { Range } from '@na7kr/packet-common/dist/stats';

/** Everything the page shows. */
export interface ChatStatsResult {
  buckets: { local: number; remote: number; logins: number; users: number; links: number }[];
  totals: { messages: number; local: number; remote: number; talkers: number; logins: number; users: number; links: number; linkNodes: number; linkSecs: number };
  loginsByKind: { k: string; n: number }[];
  talkers: { k: string; n: number }[];
  topics: { k: string; n: number }[];
  /** messages by the chat node the user was on */
  nodes: { k: string; n: number }[];
  links: { k: string; n: number; secs: number }[];
}

/** Notes logins, lines and links as they happen, and counts them for the page. */
export class ChatStats {
  readonly log: StatLog;
  readonly archive: StatsArchive;
  readonly engine: StatsEngine<ChatStatsResult>;
  private logins = new WeakMap<Member, number>();
  private links = new WeakMap<object, number>();

  /** Open the log, and say what the page wants to know. */
  constructor(private chat: ChatServer, dataDir: string) {
    this.log = new StatLog(path.join(dataDir, 'stats.db'));
    this.archive = new StatsArchive(this.log, () => chat.cfg.mysql, () => chat.call, bus);
    this.engine = new StatsEngine<ChatStatsResult>(this.log, this.archive, async q => {
      const me = chat.call;
      const [lb, rb, ib, kb, lt, mt, ht, it, kt, kn, kinds, talkers, topics, nodes, links, users] = await Promise.all([
        q.series('msg', { a: me }), q.series('msg', { a: '!' + me }), q.series('login'), q.series('link'),
        q.totals('msg', { a: me }), q.totals('msg'), q.distinct('msg', 'call'), q.totals('login'), q.totals('link'), q.distinct('link', 'call'),
        q.top('login', 'a', 10), q.top('msg', 'call', 20), q.top('msg', 'b', 15), q.top('msg', 'a', 15), q.top('link', 'call', 20),
        q.top('login', 'call', 25),
      ]);
      return {
        buckets: q.keys.map((_, i) => ({ local: lb[i].rows, remote: rb[i].rows, logins: ib[i].rows, users: ib[i].calls, links: kb[i].rows })),
        totals: {
          messages: mt.rows, local: lt.rows, remote: mt.rows - lt.rows, talkers: ht, logins: it.rows, users: it.calls,
          links: kt.rows, linkNodes: kn, linkSecs: kt.secs,
        },
        loginsByKind: kinds.map(x => ({ k: x.k, n: x.rows })),
        talkers: talkers.map(x => ({ k: x.k, n: x.rows })),
        topics: topics.map(x => ({ k: x.k, n: x.rows })),
        nodes: nodes.map(x => ({ k: x.k, n: x.rows })),
        links: links.map(x => ({ k: x.k, n: x.rows, secs: x.secs })),
        users: users.map(x => ({ k: x.k, n: x.rows, secs: x.secs })),
      };
    });
  }

  /** Begin the copy to MySQL, when it is switched on. */
  start() { this.archive.start(); }
  /** Write what is still in memory and close. */
  stop() { this.archive.stop(); this.log.close(); }

  /** The counts for a range. Only a sysop gets the list of users. */
  get(range: Range, sysop: boolean) { return this.engine.get(range, sysop); }

  /** A user came on. */
  joined(m: Member, call: string) { this.logins.set(m, this.log.add('login', call, m.kind)); }
  /** A user left: note how long they were on. */
  left(m: Member) { const id = this.logins.get(m); if (id) { this.logins.delete(m); this.log.end(id); } }
  /** A line was said. */
  said(call: string, node: string, topic: string) { this.log.add('msg', call, node.toUpperCase(), topic); }
  /** A link came up. */
  linkUp(c: object, call: string, alias: string, outgoing: boolean) { this.links.set(c, this.log.add('link', call, outgoing ? 'out' : 'in', alias)); }
  /** A link closed: note how long it was up. */
  linkDown(c: object) { const id = this.links.get(c); if (id) { this.links.delete(c); this.log.end(id); } }
}
