/**
 * File Name stats.ts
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
 * Part of : Statistics
 * Purpose : Records what the node does and answers the Stats page.
 *
 * Stats page: what the node records (data/stats.db, optionally copied to MySQL) and what the page
 * shows. The log, the archive and the queries are shared with FBB-NG and Chat-NG (packages/common).
 *
 *   login    call, a = how (telnet, web, NET/ROM, or the port kind: RF, AXUDP, VARA …), b = port; secs
 *   circuit  call = the user, a = the other node, b = in / out; secs
 *   frames   a = port, b = port kind, n = frames in, m = frames out (every 15 minutes)
 *   heard    call, a = port, n = frames heard (every 15 minutes)
 *   nodes    call = NET/ROM partner, a = its port(s), n = nodes it gives a route to, m = nodes it is the best
 *            route to (a sample every 15 minutes); call = '' is the whole table: n = nodes known
 */
import path from 'node:path';
import { StatLog, StatsArchive, StatsEngine, Range } from '@na7kr/packet-common/dist/stats';
import type { Node } from './node';
import type { NrCircuit } from './netrom/netrom';
import { bus } from './bus';

export { RANGES, StatsArchive, maskMysql, unmaskMysql } from '@na7kr/packet-common/dist/stats';
export type { Range } from '@na7kr/packet-common/dist/stats';

const KIND: Record<string, string> = { axudp: 'AXUDP', 'kiss-tcp': 'RF', sixpack: 'RF', vara: 'VARA', ardop: 'ARDOP', pk232: 'Pactor' };
const base = (c: string) => c.toUpperCase().replace(/-\d+$/, '');

/** What the page gets. */
export interface NodeStatsResult {
  buckets: { logins: number; users: number; circuits: number; rx: number; tx: number; known: number }[];
  totals: { logins: number; users: number; circuits: number; nodes: number; rx: number; tx: number; heard: number; known: number; knownAvg: number };
  /** NET/ROM partners: nodes they give a route to now and on average in the period, and how many they are the best route to */
  partners: { k: string; port: string; now: number; best: number; avg: number; avgBest: number }[];
  loginsByKind: { k: string; n: number }[];
  loginsByPort: { k: string; n: number }[];
  circuitNodes: { k: string; n: number; secs: number }[];
  ports: { k: string; kind: string; n: number; rx: number; tx: number }[];
  heard: { k: string; n: number }[];
}

/** Joins the node to the shared statistics (packages/common). */
export class NodeStats {
  readonly log: StatLog;
  readonly archive: StatsArchive;
  readonly engine: StatsEngine<NodeStatsResult>;
  private seen = new Map<string, { rx: number; tx: number }>();

  /** Opens the log, tells the engine which numbers this page needs, and hooks into the node. */
  constructor(private node: Node, dataDir: string) {
    this.log = new StatLog(path.join(dataDir, 'stats.db'));
    this.archive = new StatsArchive(this.log, () => node.cfg.mysql, () => node.call, bus);
    this.engine = new StatsEngine<NodeStatsResult>(this.log, this.archive, async q => {
      const viaRf = { a: ['!telnet', '!web', '!NET/ROM'] };
      const [lb, cb, fb, lt, ct, ft, heardN, kinds, ports, nodes, frames, heard, users] = await Promise.all([
        q.series('login'), q.series('circuit'), q.series('frames'),
        q.totals('login'), q.totals('circuit'), q.totals('frames'), q.distinct('heard', 'call'),
        q.top('login', 'a', 12), q.top('login', 'b', 20, viaRf), q.top('circuit', 'a', 20),
        q.top('frames', 'a', 20, undefined, 'n'), q.top('heard', 'call', 25, undefined, 'n'), q.top('login', 'call', 25),
      ]);
      const [nodeCount, kb, kt, nb] = await Promise.all([
        q.distinct('circuit', 'a'), q.series('nodes', { call: '' }), q.totals('nodes', { call: '' }), q.top('nodes', 'call', 100, undefined, 'n'),
      ]);
      const live = this.partnerNodes();
      const hist = new Map(nb.map(x => [x.k, x]));
      const avg = (v: number, rows: number) => rows ? Math.round(10 * v / rows) / 10 : 0;
      const partners = [...new Set([...live.keys(), ...hist.keys()])].map(k => {
        const l = live.get(k), h = hist.get(k);
        return { k, port: l?.ports.join(', ') ?? '', now: l?.n ?? 0, best: l?.best ?? 0, avg: avg(h?.n ?? 0, h?.rows ?? 0), avgBest: avg(h?.m ?? 0, h?.rows ?? 0) };
      }).sort((a, b) => b.now - a.now || b.avg - a.avg);
      return {
        buckets: q.keys.map((_, i) => ({ logins: lb[i].rows, users: lb[i].calls, circuits: cb[i].rows, rx: fb[i].n, tx: fb[i].m, known: avg(kb[i].n, kb[i].rows) })),
        totals: { logins: lt.rows, users: lt.calls, circuits: ct.rows, nodes: nodeCount, rx: ft.n, tx: ft.m, heard: heardN,
          known: node.netrom.dests.size, knownAvg: avg(kt.n, kt.rows) },
        partners,
        loginsByKind: kinds.map(x => ({ k: x.k, n: x.rows })),
        loginsByPort: ports.map(x => ({ k: x.k, n: x.rows })),
        circuitNodes: nodes.map(x => ({ k: x.k, n: x.rows, secs: x.secs })),
        ports: frames.map(x => ({ k: x.k, kind: KIND[node.cfg.ports.find(p => p.name === x.k)?.kind ?? ''] ?? '', n: x.n + x.m, rx: x.n, tx: x.m })),
        heard: heard.map(x => ({ k: x.k, n: x.n })),
        users: users.map(x => ({ k: x.k, n: x.rows, secs: x.secs })),
      };
    });
    // frames: the ports count them; every 15 minutes the difference goes in the log
    this.log.beforeFlush = () => this.sampleFrames();
    node.store.onHear = (port, call) => this.log.tally('heard', base(call), port);
    node.netrom.on('circuit', (c: NrCircuit) => this.circuit(c));
    // nodes per partner: a sample every 15 minutes (the first once saved routes are back)
    this.timers.push(setTimeout(() => this.sampleNodes(), 120_000), setInterval(() => this.sampleNodes(), 15 * 60_000));
    for (const t of this.timers) t.unref();
  }
  private timers: NodeJS.Timeout[] = [];

  /** Start copying to MySQL, when that is set. */
  start() { this.archive.start(); }
  /** Write what is left and close. */
  stop() { for (const t of this.timers) clearTimeout(t); this.archive.stop(); this.log.close(); }

  /** The page for a period. Only a sysop's page shows who was on. */
  get(range: Range, sysop: boolean) { return this.engine.get(range, sysop); }

  /** How a login came in, from runSession's via and from ("vhf via N7XYZ-1", "hf (VARA)"). */
  login(call: string, via: string, from: string): number {
    if (via === 'telnet' || via === 'web') return this.log.add('login', base(call), via);
    if (via === 'netrom') return this.log.add('login', base(call), 'NET/ROM', from.split(' ')[0] ?? '');
    if (via === 'rose') return this.log.add('login', base(call), 'ROSE', from.split(' ')[0] ?? '');
    const port = from.split(' ')[0] ?? '';
    const kind = this.node.cfg.ports.find(p => p.name === port)?.kind ?? '';
    return this.log.add('login', base(call), KIND[kind] ?? (kind || 'RF'), port);
  }

  /** Add how long the login lasted. */
  logout(id: number) { this.log.end(id); }

  /** Log a NET/ROM circuit; an outgoing one only once it is up. */
  private circuit(c: NrCircuit) {
    let id = 0;
    const open = () => { if (!id) id = this.log.add('circuit', base(c.user), c.remoteNode, c.outgoing ? 'out' : 'in'); };
    if (c.outgoing) c.once('connected', open); else open();
    c.once('closed', () => { if (id) this.log.end(id); });
  }

  /** For each partner (by call, over all its ports): nodes it gives a route to, and those it is the best route to. */
  partnerNodes() {
    const nr = this.node.netrom, out = new Map<string, { ports: string[]; n: number; best: number }>();
    const of = (key: string) => {
      const nb = nr.neighbours.get(key);
      if (!nb) return null;
      let x = out.get(nb.call);
      if (!x) out.set(nb.call, x = { ports: [], n: 0, best: 0 });
      if (!x.ports.includes(nb.port)) x.ports.push(nb.port);
      return x;
    };
    for (const key of nr.neighbours.keys()) of(key);
    for (const d of nr.dests.values()) {
      const seen = new Set<string>();
      d.routes.forEach((r, i) => {
        const x = of(r.nb);
        if (!x) return;
        const call = nr.neighbours.get(r.nb)!.call;
        if (!seen.has(call)) { x.n++; seen.add(call); }
        if (i === 0) x.best++;
      });
    }
    return out;
  }

  /** Log how many nodes each partner gives us now. */
  sampleNodes(t = Date.now()) {
    for (const [call, x] of this.partnerNodes()) this.log.add('nodes', call, x.ports.join(',').slice(0, 40), '', x.n, x.best, t);
    this.log.add('nodes', '', '', '', this.node.netrom.dests.size, 0, t);
  }

  /** Log the frames since the last time. */
  private sampleFrames() {
    const ports: { name: string; kind: string; rx: number; tx: number }[] = [];
    for (const p of this.node.stack.ports.values()) ports.push({ name: p.name, kind: p.cfg.kind, rx: p.rxFrames, tx: p.txFrames });
    for (const v of this.node.vara.values()) ports.push({ name: v.name, kind: v.cfg.kind, rx: v.rxFrames, tx: v.txFrames });
    for (const p of ports) {
      const was = this.seen.get(p.name) ?? { rx: 0, tx: 0 };
      // a port that was restarted counts from 0 again
      const rx = p.rx >= was.rx ? p.rx - was.rx : p.rx, tx = p.tx >= was.tx ? p.tx - was.tx : p.tx;
      this.seen.set(p.name, { rx: p.rx, tx: p.tx });
      if (rx || tx) this.log.tally('frames', '', p.name, KIND[p.kind] ?? p.kind, rx, tx);
    }
  }
}
