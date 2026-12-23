/**
 * File Name axudp.ts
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
 * Part of : Ports
 * Purpose : AX.25 over the internet: AXUDP to other nodes.
 *
 * AXUDP: each UDP datagram is one AX.25 frame followed by its 2-byte FCS
 * (the same as BPQ32/LinBPQ, JNOS, Xrouter and ax25ipd in UDP mode).
 * Frames go to the peer whose callsign is the frame's next hop; broadcasts
 * (NODES, beacons) go to every peer marked "broadcast".
 *
 * AXIP (raw IP protocol 93) needs raw sockets, which Node.js does not have;
 * every current node that speaks AXIP also speaks AXUDP.
 */
import dgram from 'node:dgram';
import dns from 'node:dns/promises';
import net from 'node:net';
import { Port } from './port';
import { withFcs, checkFcs, decodeAddr, callStr } from '../ax25/frame';
import { bus } from '../bus';
import type { PortConfig, AxudpPeer } from '../config';

/** Where a peer is now. `learned`: taken from its own packets, not from settings. */
interface PeerState { ip: string; port: number; resolved: number; learned: boolean; lastRx: number }

/**
 * One UDP socket for all peers. Only peers in the settings are listened to: by their address, or for one without a
 * host name by its call.
 */
export class AxudpPort extends Port {
  private sock: dgram.Socket | null = null;
  private peerState = new Map<string, PeerState>();
  private resolveTimer: NodeJS.Timeout | null = null;
  private retryTimer: NodeJS.Timeout | null = null;
  /** how long to wait before the UDP port is tried again */
  retryMs = 10_000;
  private stopped = true;

  constructor(cfg: PortConfig) { super(cfg); }

  /** The partners from the settings that are switched on. */
  private peers(): AxudpPeer[] { return (this.cfg.peers ?? []).filter(p => p.enabled); }

  /** Listen, and look the peers' host names up now and every 10 minutes. */
  start() {
    this.stopped = false;
    this.open();
    void this.resolveAll();
    this.resolveTimer = setInterval(() => void this.resolveAll(), 10 * 60_000);
  }

  /** Open the socket. When that fails, or it breaks later, it is tried again after a pause. */
  private open() {
    const s = dgram.createSocket({ type: 'udp4', reuseAddr: false });
    this.sock = s;
    s.on('message', (msg, rinfo) => this.onMessage(msg, rinfo));
    s.on('error', e => {
      if (this.sock !== s) return;
      bus.error('axudp', `${this.name}: ${e.message}; trying again in ${Math.round(this.retryMs / 1000)} s`);
      this.sock = null;
      this.up = false;
      try { s.close(); } catch { /* closed */ }
      bus.emit('ports:changed');
      this.retryTimer = setTimeout(() => this.open(), this.retryMs);
    });
    s.bind(this.cfg.udpPort ?? 10093, this.cfg.udpBind || '0.0.0.0', () => {
      this.up = true;
      bus.info('axudp', `${this.name}: listening on udp ${this.cfg.udpBind || '0.0.0.0'}:${this.cfg.udpPort ?? 10093}, ${this.peers().length} peer(s)`);
      bus.emit('ports:changed');
      this.emit('up');
    });
  }

  /** Close the socket and stop looking names up. */
  stop() {
    this.stopped = true;
    if (this.resolveTimer) clearInterval(this.resolveTimer);
    if (this.retryTimer) clearTimeout(this.retryTimer);
    try { this.sock?.close(); } catch { /* closed */ }
    this.sock = null;
    this.up = false;
  }

  /** Look up peers' host names (dynamic DNS addresses change). */
  private async resolveAll() {
    for (const p of this.peers()) {
      if (!p.host) continue;
      try {
        const ip = net.isIP(p.host) ? p.host : (await dns.lookup(p.host, { family: 4 })).address;
        const old = this.peerState.get(p.call);
        this.peerState.set(p.call, { ip, port: p.port, resolved: Date.now(), learned: false, lastRx: old?.lastRx ?? 0 });
        if (old && old.ip !== ip) bus.info('axudp', `${this.name}: ${p.call} ${p.host} is now ${ip}`);
      } catch (e) {
        if (!this.stopped) bus.warn('axudp', `${this.name}: cannot resolve ${p.host} for ${p.call}: ${(e as Error).message}`);
      }
    }
  }

  /** The peer for a call: the exact SSID first, else any SSID of that call. */
  private peerFor(call: string): AxudpPeer | undefined {
    const ps = this.peers();
    const base = call.replace(/-\d+$/, '');
    return ps.find(p => p.call === call) ?? ps.find(p => p.call.replace(/-\d+$/, '') === base);
  }

  /**
   * One packet. A wrong FCS or an unknown sender is counted and dropped. Where each call came from is kept (1000 at
   * most) so that answers find their way back.
   */
  private onMessage(msg: Buffer, rinfo: dgram.RemoteInfo) {
    const body = checkFcs(msg);
    if (!body || body.length < 15) { this.rxErrors++; return; }
    const src = callStr(decodeAddr(body, 7).a);
    // who sent it: a peer at that address, or the source call of a dynamic peer
    let known = false;
    for (const [call, st] of this.peerState) if (st.ip === rinfo.address) { known = true; st.lastRx = Date.now(); if (st.learned && st.port !== rinfo.port) st.port = rinfo.port; void call; }
    if (!known) {
      const p = this.peerFor(src);
      if (p && !p.host) {
        this.peerState.set(p.call, { ip: rinfo.address, port: rinfo.port, resolved: Date.now(), learned: true, lastRx: Date.now() });
        bus.info('axudp', `${this.name}: dynamic peer ${p.call} is at ${rinfo.address}:${rinfo.port}`);
        known = true;
      }
    }
    if (!known) {
      this.rxErrors++;
      bus.warn('axudp', `${this.name}: frame from unknown ${rinfo.address}:${rinfo.port} (${src}) ignored; add it under Ports`);
      return;
    }
    // remember where each call came from, so replies to stations behind a peer (users, other nodes' SSIDs) get back
    this.learned.set(src, { ip: rinfo.address, port: rinfo.port, resolved: Date.now(), learned: true, lastRx: Date.now() });
    if (this.learned.size > 1000) this.learned.delete(this.learned.keys().next().value!);
    this.received(body, { ip: rinfo.address, port: rinfo.port });
  }

  private learned = new Map<string, PeerState>();

  /** Send to the peer that is the next hop, or on a broadcast to every peer marked for it. */
  send(frame: Buffer, nextHop: string, broadcast: boolean) {
    if (!this.sock || !this.up) return;
    const pkt = withFcs(frame);
    const targets: PeerState[] = [];
    if (broadcast) {
      for (const p of this.peers()) if (p.broadcast) { const st = this.peerState.get(p.call); if (st) targets.push(st); }
    } else {
      const p = this.peerFor(nextHop);
      const st = (p && this.peerState.get(p.call)) || this.learned.get(nextHop);
      if (st) targets.push(st);
    }
    for (const t of targets) {
      this.sock.send(pkt, t.port, t.ip, e => { if (e) bus.warn('axudp', `${this.name}: send to ${t.ip}: ${e.message}`); });
      this.txFrames++;
    }
  }

  /** The UDP port and how many peers were heard in the last hour. */
  detail() {
    const ps = this.peers();
    const up = ps.filter(p => { const s = this.peerState.get(p.call); return s && s.lastRx > Date.now() - 3600_000; }).length;
    return `udp ${this.cfg.udpPort ?? 10093}, ${ps.length} peer(s), ${up} heard in the last hour`;
  }

  /** Every peer with its address and when it was last heard, for the Ports page. */
  peerInfo() {
    return (this.cfg.peers ?? []).map(p => {
      const s = this.peerState.get(p.call);
      return { call: p.call, host: p.host, port: p.port, enabled: p.enabled, ip: s?.ip ?? '', lastRx: s?.lastRx ?? 0, learned: !!s?.learned };
    });
  }
}
