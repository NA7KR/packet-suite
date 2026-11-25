/*
 * Reverse Beacon Network: CW/RTTY (port 7000) and FT8/FT4 (7001) skimmer
 * spots. They go only to local users who SET/SKIMMER, never to other nodes.
 * Skimmers report the same station over and over, so each call is passed on
 * once per band per 10 minutes.
 */
import net from 'node:net';
import type { Cluster } from './node';
import { bus } from './bus';
import { bandOf } from './bands';

export class RbnFeed {
  private socks: net.Socket[] = [];
  private stopped = false;
  private recent = new Map<string, number>();
  count = 0;

  constructor(private node: Cluster) {}

  start() {
    const r = this.node.cfg.rbn;
    if (!r.enabled) return;
    this.open(r.host, r.port);
    if (r.ft8Port) this.open(r.host, r.ft8Port);
  }

  stop() { this.stopped = true; for (const s of this.socks) s.destroy(); this.socks = []; }

  private open(host: string, port: number) {
    if (this.stopped) return;
    const call = (this.node.cfg.rbn.call || this.node.call).replace(/-\d+$/, '');
    const sock = net.connect({ host, port });
    this.socks.push(sock);
    let buf = '', loggedIn = false;
    sock.setEncoding('latin1');
    sock.on('connect', () => bus.info('rbn', `connected to ${host}:${port}`));
    sock.on('data', (d: string) => {
      buf += d;
      if (!loggedIn && /call:\s*$/i.test(buf)) { sock.write(call + '\r\n'); loggedIn = true; buf = ''; return; }
      let i;
      while ((i = buf.search(/\r?\n/)) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(buf[i] === '\r' ? i + 2 : i + 1);
        this.line(line);
      }
    });
    sock.on('error', e => bus.warn('rbn', `${host}:${port}: ${e.message}`));
    sock.on('close', () => {
      this.socks = this.socks.filter(s => s !== sock);
      if (!this.stopped) setTimeout(() => this.open(host, port), 60_000);
    });
  }

  private line(l: string) {
    const m = /^DX de (\S+?):?\s+([\d.]+)\s+(\S+)\s+(.*?)\s+(\d{2})(\d{2})Z/.exec(l);
    if (!m) return;
    const freq = Number(m[2]);
    const band = bandOf(freq);
    const key = `${m[3]}|${band}`;
    const now = Date.now();
    const last = this.recent.get(key);
    if (last && now - last < 600_000) return;
    this.recent.set(key, now);
    if (this.recent.size > 20000) for (const [k, v] of this.recent) if (now - v > 600_000) this.recent.delete(k);
    this.count++;
    const d = new Date();
    const time = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), Number(m[5]), Number(m[6]));
    this.node.skimmerSpot({ freq, call: m[3], comment: m[4].replace(/\s+/g, ' ').trim(), spotter: m[1], origin: 'RBN', time });
  }
}
