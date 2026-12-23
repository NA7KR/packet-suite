/**
 * File Name stack.ts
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
 * Part of : AX.25
 * Purpose : Takes frames from every port and gives them to the right link, digipeater or service.
 *
 * The AX.25 stack: takes frames from every port, keeps the heard list,
 * digipeats, hands UI frames (NODES broadcasts) up, and runs the connected
 * links for our own callsigns.
 */
import { EventEmitter } from 'node:events';
import { Addr, Frame, decode, encode, callStr, parseCall, describe, decodeAddr, PID_NONE } from './frame';
import { Ax25Link, LinkSink } from './link';
import type { Port } from '../transports/port';
import type { Store } from '../store';
import { bus } from '../bus';

/** One monitored frame, for the web console. */
export interface MonitorEvent { ts: number; port: string; dir: 'rx' | 'tx'; text: string; info: string }

/** A station that has just connected. */
export interface IncomingCall {
  link: Ax25Link;
  /** which of our calls they connected to */
  to: string;
}

/** Layer 2 of the node. Emits 'ui' (port, frame) for UI frames and 'incoming' (IncomingCall) for new connections. */
export class Ax25Stack extends EventEmitter implements LinkSink {
  ports = new Map<string, Port>();
  links = new Map<string, Ax25Link>();
  /** our callsigns: frames to these are for us */
  private mine = new Set<string>();
  /** decides whether an incoming SABM is answered (UA) or refused (DM) */
  acceptCall: (port: Port, from: string, to: string) => boolean = () => true;
  /** APRS (set while it runs): sees every UI frame with no layer 3; true = it digipeated the frame */
  aprs: ((port: Port, f: Frame) => boolean) | null = null;

  constructor(private store: Store) { super(); }

  /** Answer connects to this callsign from now on. */
  listen(call: string) { const c = parseCall(call); if (c) this.mine.add(callStr(c)); }
  /** Stop answering for this callsign. */
  unlisten(call: string) { this.mine.delete(call); }
  /** Is this one of the callsigns we answer to? */
  isMine(call: string) { return this.mine.has(call); }

  /** Take a port in. Its owner starts it. */
  addPort(p: Port) {
    this.ports.set(p.name, p);
    p.on('frame', (b: Buffer) => this.receive(p, b));
  }

  /** Stop a port and drop every link on it. */
  removePort(name: string) {
    const p = this.ports.get(name);
    if (!p) return;
    for (const l of [...this.links.values()]) if (l.port === p) l.abort('port removed');
    p.removeAllListeners('frame');
    p.stop();
    this.ports.delete(name);
  }

  // ---------------------------------------------------------------- out

  /** broadcast: send to every AXUDP peer that takes broadcasts (APRS); default = UI to NODES, ID, BEACON, ... */
  sendFrame(port: Port, f: Frame, broadcast?: boolean) {
    // a shared HF radio that another modem has (or that is on another port's channel): stay off the air
    if (port.heldBy) { port.heldDrops++; return; }
    const raw = encode(f);
    const next = f.digis.find(d => !d.h);
    broadcast ??= f.type === 'UI' && !next && ['NODES', 'ID', 'BEACON', 'CQ', 'MAIL', 'QST'].includes(f.dest.call);
    port.send(raw, callStr(next ?? f.dest), broadcast);
    this.monitor(port, 'tx', f);
  }

  /** Send one unconnected frame. A bad callsign sends nothing; digipeaters that are none are left out. */
  sendUI(port: Port, from: string, to: string, pid: number, info: Buffer, digis: string[] = [], broadcast?: boolean) {
    const s = parseCall(from), d = parseCall(to);
    if (!s || !d) return;
    this.sendFrame(port, { dest: d, src: s, digis: digis.map(x => ({ ...parseCall(x)!, h: false })).filter(x => x.call), cmd: true, type: 'UI', pf: false, ns: 0, nr: 0, pid, info }, broadcast);
  }

  /** Open a link from `local` to `remote` on a port; resolves when connected. */
  connect(portName: string, local: string, remote: string, digis: string[] = []): Promise<Ax25Link> {
    const port = this.ports.get(portName);
    if (!port) return Promise.reject(new Error(`no port ${portName}`));
    if (!port.up) return Promise.reject(new Error(`port ${portName} is not up`));
    if (port.heldBy) return Promise.reject(new Error(`port ${portName}: ${port.holdText}; try again when it is free`));
    const l = parseCall(local), r = parseCall(remote);
    if (!l || !r) return Promise.reject(new Error(`bad callsign ${!l ? local : remote}`));
    const via: Addr[] = [];
    for (const d of digis) { const a = parseCall(d); if (!a) return Promise.reject(new Error(`bad digipeater ${d}`)); via.push(a); }
    if (via.length > 7) return Promise.reject(new Error('at most 7 digipeaters'));
    const k = Ax25Link.key(port.name, callStr(l), callStr(r));
    if (this.links.has(k)) return Promise.reject(new Error(`already connected to ${callStr(r)} from ${callStr(l)}`));
    const link = new Ax25Link(this, port, l, r, via, true);
    this.links.set(k, link);
    bus.emit('links:changed');
    return new Promise((resolve, reject) => {
      const onUp = () => { link.off('closed', onFail); resolve(link); };
      const onFail = (why: string) => { link.off('connected', onUp); reject(new Error(why)); };
      link.once('connected', onUp);
      link.once('closed', onFail);
      link.connect();
    });
  }

  /** LinkSink: a link has ended, forget it. */
  linkClosed(l: Ax25Link) {
    if (this.links.get(l.key) === l) this.links.delete(l.key);
    bus.emit('links:changed');
  }

  // ---------------------------------------------------------------- in

  /** Show a frame on the console's monitor, and in the log for the calls in URO_TRACE. Costs nothing when nobody watches. */
  private monitor(port: Port, dir: 'rx' | 'tx', f: Frame) {
    if (TRACE.size && traced(f)) bus.info('trace', `${port.name} ${dir} ${describe(f)}${traceInfo(f)}`);
    if (!bus.listenerCount('monitor')) return;
    let info = '';
    if (f.info && f.info.length && (f.pid === PID_NONE || f.pid === undefined)) info = f.info.toString('latin1').replace(/\r/g, '\n').replace(/[^\n\t\x20-\x7e\xa0-\xff]/g, '.');
    else if (f.info && f.info.length) info = `[${f.info.length} bytes]`;
    bus.emit('monitor', { ts: Date.now(), port: port.name, dir, text: describe(f), info } as MonitorEvent);
  }

  /**
   * Every received frame comes here. In this order: heard list, APRS, digipeating, UI frames, links that are up, and
   * last a new connection to one of our calls. A frame for somebody else is not answered.
   */
  receive(port: Port, raw: Buffer) {
    const f = decode(raw);
    if (!f) { port.rxErrors++; return; }
    this.monitor(port, 'rx', f);
    const src = callStr(f.src), dest = callStr(f.dest);
    const next = f.digis.find(d => !d.h);

    // heard: only frames heard directly (or the last digi that repeated it)
    const lastRepeated = [...f.digis].reverse().find(d => d.h);
    const via = f.digis.map(d => callStr(d) + (d.h ? '*' : '')).join(',');
    if (!lastRepeated) this.store.hear(port.name, src, dest, via, f.pid === 0xcf && dest === 'NODES' ? 'node' : undefined);
    else this.store.hear(port.name, callStr(lastRepeated), 'digi', '', undefined);

    if (f.type === 'UI' && f.pid === PID_NONE && this.aprs?.(port, f)) return;

    if (next) {
      // still being digipeated: is it us?
      if (port.cfg.digipeat && this.mine.has(callStr(next))) {
        next.h = true;
        this.sendFrame(port, f);
      }
      return;
    }

    if (f.type === 'UI') { this.emit('ui', port, f); return; }

    // a link we have up (also gateway calls like USER-8 that are not "ours" otherwise)
    const k = Ax25Link.key(port.name, dest, src);
    const link = this.links.get(k);
    if (link) { link.handle(f); return; }
    if (!this.mine.has(dest)) return;

    // no link yet
    const back = f.digis.slice().reverse().map(d => ({ call: d.call, ssid: d.ssid }));
    if (f.type === 'SABM') {
      if (!this.acceptCall(port, src, dest)) {
        this.sendFrame(port, { dest: f.src, src: f.dest, digis: back.map(d => ({ ...d, h: false })), cmd: false, type: 'DM', pf: f.pf, ns: 0, nr: 0 });
        return;
      }
      const l = new Ax25Link(this, port, f.dest, f.src, back, false);
      this.links.set(k, l);
      l.accept();
      bus.info('ax25', `${port.name}: ${src} connected to ${dest}${back.length ? ' via ' + back.map(callStr).join(',') : ''}`);
      bus.emit('links:changed');
      this.emit('incoming', { link: l, to: dest } as IncomingCall);
      return;
    }
    if (f.type === 'SABME') {
      // we only do modulo 8: refuse, the caller falls back to SABM
      this.sendFrame(port, { dest: f.src, src: f.dest, digis: back.map(d => ({ ...d, h: false })), cmd: false, type: 'DM', pf: f.pf, ns: 0, nr: 0 });
      return;
    }
    if (f.type === 'DISC' || (f.cmd && f.pf && f.type !== 'UA' && f.type !== 'DM')) {
      this.sendFrame(port, { dest: f.src, src: f.dest, digis: back.map(d => ({ ...d, h: false })), cmd: false, type: 'DM', pf: f.pf, ns: 0, nr: 0 });
    }
  }
}

// ---------------------------------------------------------------- tracing (URO_TRACE=CALL,CALL in the environment)

const TRACE = new Set((process.env.URO_TRACE ?? '').toUpperCase().split(/[,\s]+/).filter(Boolean));
const baseOf = (c: string) => c.replace(/-\d+$/, '');
/** Is this frame from or to a call named in URO_TRACE? NODES broadcasts are left out. */
function traced(f: Frame): boolean {
  if (f.type === 'UI' && f.dest.call === 'NODES') return false;
  return [callStr(f.src), callStr(f.dest)].some(c => TRACE.has(c) || TRACE.has(baseOf(c)));
}
const NR_OP = ['?', 'CONREQ', 'CONACK', 'DISREQ', 'DISACK', 'INFO', 'INFOACK'];
/** NET/ROM L3/L4 of an I frame, or the start of the text */
function traceInfo(f: Frame): string {
  const i = f.info;
  if (!i || !i.length) return '';
  if (f.pid === 0xcf && i.length >= 20) {
    const o = callStr(decodeAddr(i, 0).a), d = callStr(decodeAddr(i, 7).a);
    const [a, b, tx, rx, opf] = i.subarray(15, 20);
    const flags = [(opf & 0x80) && 'CHOKE', (opf & 0x40) && 'NAK', (opf & 0x20) && 'MORE'].filter(Boolean).join('+');
    const data = i.subarray(20).toString('latin1');
    return ` | NR ${o}>${d} ttl ${i[14]} ${NR_OP[opf & 0x0f] ?? 'op' + (opf & 0x0f)}${flags ? '+' + flags : ''} idx ${a}/${b} tx ${tx} rx ${rx} len ${data.length}${data.length ? ' ' + JSON.stringify(data.slice(0, 50)) : ''}`;
  }
  return ` len ${i.length} ${JSON.stringify(i.toString('latin1').slice(0, 50))}`;
}
