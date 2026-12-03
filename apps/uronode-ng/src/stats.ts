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
 *
 */
/*
 * Stats page: what the node records (data/stats.db, optionally copied to MySQL) and what the page
 * shows. The log, the archive and the queries are shared with FBB-NG and Chat-NG (packages/common).
 *
 *   login    call, a = how (telnet, web, NET/ROM, or the port kind: RF, AXUDP, VARA …), b = port; secs
 *   circuit  call = the user, a = the other node, b = in / out; secs
 *   frames   a = port, b = port kind, n = frames in, m = frames out (every 15 minutes)
 *   heard    call, a = port, n = frames heard (every 15 minutes)
 */
import path from 'node:path';
import { StatLog, StatsArchive, StatsEngine, Range } from '@na7kr/packet-common/dist/stats';
import type { Node } from './node';
import type { NrCircuit } from './netrom/netrom';
import { bus } from './bus';

export { RANGES, StatsArchive, maskMysql, unmaskMysql } from '@na7kr/packet-common/dist/stats';
export type { Range } from '@na7kr/packet-common/dist/stats';

const KIND: Record<string, string> = { axudp: 'AXUDP', 'kiss-tcp': 'RF', vara: 'VARA', ardop: 'ARDOP', pk232: 'Pactor' };
const base = (c: string) => c.toUpperCase().replace(/-\d+$/, '');

export interface NodeStatsResult {
  buckets: { logins: number; users: number; circuits: number; rx: number; tx: number }[];
  totals: { logins: number; users: number; circuits: number; nodes: number; rx: number; tx: number; heard: number };
  loginsByKind: { k: string; n: number }[];
  loginsByPort: { k: string; n: number }[];
  circuitNodes: { k: string; n: number; secs: number }[];
  ports: { k: string; kind: string; n: number; rx: number; tx: number }[];
  heard: { k: string; n: number }[];
}

export class NodeStats {
  readonly log: StatLog;
  readonly archive: StatsArchive;
  readonly engine: StatsEngine<NodeStatsResult>;
  private seen = new Map<string, { rx: number; tx: number }>();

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
      const nodeCount = await q.distinct('circuit', 'a');
      return {
        buckets: q.keys.map((_, i) => ({ logins: lb[i].rows, users: lb[i].calls, circuits: cb[i].rows, rx: fb[i].n, tx: fb[i].m })),
        totals: { logins: lt.rows, users: lt.calls, circuits: ct.rows, nodes: nodeCount, rx: ft.n, tx: ft.m, heard: heardN },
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
  }

  start() { this.archive.start(); }
  stop() { this.archive.stop(); this.log.close(); }

  get(range: Range, sysop: boolean) { return this.engine.get(range, sysop); }

  /** How a login came in, from runSession's via and from ("vhf via N7XYZ-1", "hf (VARA)"). */
  login(call: string, via: string, from: string): number {
    if (via === 'telnet' || via === 'web') return this.log.add('login', base(call), via);
    if (via === 'netrom') return this.log.add('login', base(call), 'NET/ROM', from.split(' ')[0] ?? '');
    const port = from.split(' ')[0] ?? '';
    const kind = this.node.cfg.ports.find(p => p.name === port)?.kind ?? '';
    return this.log.add('login', base(call), KIND[kind] ?? (kind || 'RF'), port);
  }

  logout(id: number) { this.log.end(id); }

  private circuit(c: NrCircuit) {
    let id = 0;
    const open = () => { if (!id) id = this.log.add('circuit', base(c.user), c.remoteNode, c.outgoing ? 'out' : 'in'); };
    if (c.outgoing) c.once('connected', open); else open();
    c.once('closed', () => { if (id) this.log.end(id); });
  }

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
