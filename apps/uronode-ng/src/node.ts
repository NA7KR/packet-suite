/**
 * File Name node.ts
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
 * Part of : Node
 * Purpose : The node itself: starts everything and decides what a new connection is for.
 *
 * The node: ports, the AX.25 stack, NET/ROM, and the user sessions on top.
 */
import { EventEmitter } from 'node:events';
import path from 'node:path';
import { ConfigStore, Config, expand } from './config';
import { Store } from './store';
import { Ax25Stack, IncomingCall } from './ax25/stack';
import { NetRom, NrCircuit } from './netrom/netrom';
import { Port } from './transports/port';
import { AxudpPort } from './transports/axudp';
import { KissTcpPort } from './transports/kiss';
import { SixpackPort } from './transports/sixpack';
import { VaraPort, VaraIncoming } from './transports/vara';
import { ArdopPort } from './transports/ardop';
import { Pk232Port } from './transports/pk232';
import { Ax25Channel, NetromChannel, RoseChannel } from './channels';
import { Rose, RoseCall } from './rose/rose';
import { PID_NETROM, PID_NONE, normCall } from './ax25/frame';
import { bus } from './bus';
import type { Session } from './shell/session';
import type { Ax25Link } from './ax25/link';
import type { AppCall } from './config';
import { telnetOut, bridge, loginFor } from './shell/gateway';
import { Aprs } from './aprs/aprs';
import { WinlinkGateway } from './winlink/gateway';
import { RadioGroup, type RadioMember } from './radio';

export const SOFTWARE = 'URONode-NG';
export const VERSION = '0.1.0';

/**
 * Holds the parts together: AX.25 stack, NET/ROM, ROSE, APRS, Winlink, ports, radios and user sessions. Emits
 * 'shutdown' (restart?) when the web console asks for it.
 */
export class Node extends EventEmitter {
  readonly startedAt = Date.now();
  readonly stack: Ax25Stack;
  readonly netrom: NetRom;
  readonly aprs: Aprs;
  readonly winlink: WinlinkGateway;
  readonly rose: Rose;
  /** the Winlink gateway call the stack answers to now */
  private wlListening = '';
  sessions = new Set<Session>();
  /** VARA ports: session ports, not AX.25 frame ports, so they live beside the stack */
  vara = new Map<string, VaraPort>();
  /** shared HF radios (Ports → Radio), by name */
  radios = new Map<string, RadioGroup>();
  shuttingDown = false;
  /** the Stats page's log (set by main) */
  stats: import('./stats').NodeStats | null = null;
  private beaconTimers: NodeJS.Timeout[] = [];
  /** set by main: starts a user session on a channel */
  runSession: (ch: import('./channel').Channel, via: 'ax25' | 'netrom' | 'rose' | 'telnet' | 'web', from: string, call?: string, sysop?: boolean) => Promise<void> = async () => {};

  /** Makes the parts; nothing runs before start(). */
  constructor(readonly conf: ConfigStore, readonly store: Store) {
    super();
    this.setMaxListeners(100);
    this.stack = new Ax25Stack(store);
    this.netrom = new NetRom(conf.cfg, this.stack);
    this.netrom.stateFile = path.join(conf.dataDir, 'netrom-routes.json');
    this.aprs = new Aprs(() => this.conf.cfg, this.stack, conf.dataDir, c => this.stack.isMine(c));
    this.winlink = new WinlinkGateway(() => this.conf.cfg, SOFTWARE, VERSION);
    this.rose = new Rose(() => this.conf.cfg, this.stack, c => c === this.call || c === this.alias || c === this.winlink.call || !!this.appAt(c));
    this.rose.answers = c => !this.shuttingDown && (!!this.appAt(c) || (this.cfg.rose.users && (c === this.call || c === this.alias || c === this.rose.call)));
    // a packet session starting or ending on a shared radio hands it on at once
    bus.on('links:changed', () => { for (const r of this.radios.values()) r.tick(); });
  }

  /** The settings of now. Settings that are saved replace the whole object, so do not keep a copy. */
  get cfg(): Config { return this.conf.cfg; }
  /** The node's callsign. */
  get call() { return this.cfg.node.call; }
  /** The node's NET/ROM alias. */
  get alias() { return this.cfg.node.alias; }
  /** The sysop's callsign. */
  get sysop() { return this.cfg.node.sysopCall; }
  /** ALIAS:CALL, as other nodes show themselves. */
  get nodeId() { return `${this.alias}:${this.call}`; }

  /** Listen to our calls, start the ports, then what uses the ports. acceptCall decides who is answered at all. */
  start() {
    this.stack.listen(this.call);
    if (this.alias) this.stack.listen(this.alias);
    this.listenApps();
    this.stack.acceptCall = (port, _from, to) => {
      if (this.shuttingDown) return false;
      // another modem has the shared radio, or it is on a channel that isn't this port's
      if (port.heldBy) return false;
      if (this.rose.call && to === this.rose.call) return this.rose.isNeighbour(port.name, _from);
      if (this.winlink.call && to === this.winlink.call) return this.winlink.answers(to, port.name) && (this.cfg.winlink.ports.length > 0 || port.cfg.users);
      if (this.appAt(to)) return port.cfg.users;
      // gateway calls are only for links we opened
      if (to !== this.call && to !== this.alias) return false;
      return port.cfg.users || port.cfg.quality > 0;
    };
    this.stack.on('incoming', (c: IncomingCall) => this.onIncoming(c));
    this.netrom.on('incoming', (c: NrCircuit) => this.onCircuit(c));
    this.rose.on('incoming', (c: RoseCall) => this.onRoseCall(c));
    this.startPorts();
    this.netrom.start();
    this.aprs.start();
    this.winlink.start();
    this.rose.start();
  }

  /** application calls and aliases answer AX.25 connects too (C NA7KR-1 / C SALBBS on a port) */
  listenApps() {
    for (const a of this.cfg.applications ?? []) {
      if (a.call) this.stack.listen(a.call);
      if (a.alias) this.stack.listen(a.alias);
    }
    if (this.wlListening) this.stack.unlisten(this.wlListening);
    this.wlListening = this.winlink.call;
    if (this.wlListening) this.stack.listen(this.wlListening);
  }

  /** Open every port that is switched on, with its beacon. */
  startPorts() {
    for (const pc of this.cfg.ports) {
      if (!pc.enabled) continue;
      if (pc.kind === 'vara' || pc.kind === 'ardop' || pc.kind === 'pk232') { this.startVara(pc); continue; }
      const p: Port = pc.kind === 'axudp' ? new AxudpPort(pc) : pc.kind === 'sixpack' ? new SixpackPort(pc) : new KissTcpPort(pc);
      this.stack.addPort(p);
      // a port that comes up (or back) after the start-up broadcast tells its neighbours about us at once
      p.on('up', () => this.netrom.broadcastPort(p));
      p.start();
      if (pc.beacon && pc.beaconMin > 0) {
        const send = () => { if (p.up) this.stack.sendUI(p, this.call, 'ID', PID_NONE, Buffer.from(expand(pc.beacon, this.cfg), 'latin1')); };
        this.beaconTimers.push(setTimeout(send, 20_000), setInterval(send, pc.beaconMin * 60_000));
      }
    }
    this.startRadios();
    bus.emit('ports:changed');
  }

  /** HF ports with the same Ports → Radio name take turns on it; the Radios page tunes it on a schedule. */
  private startRadios() {
    const groups = new Map<string, RadioMember[]>();
    const add = (radio: string | undefined, m: RadioMember) => { if (radio) groups.set(radio, [...(groups.get(radio) ?? []), m]); };
    for (const v of this.vara.values()) add(v.cfg.radio, v);
    for (const p of this.stack.ports.values()) {
      if (p.cfg.kind !== 'kiss-tcp' && p.cfg.kind !== 'sixpack') continue;
      const stack = this.stack;
      add(p.cfg.radio, {
        name: p.name,
        // any AX.25 link on the port (a user, a NET/ROM neighbour, a call out) has the radio
        get active() { for (const l of stack.links.values()) if (l.port === p) return true; return false; },
        hold: (by, key) => p.hold(by, key),
        release: (by, key) => p.release(by, key),
      });
    }
    for (const [name, members] of groups) {
      const r = new RadioGroup(name, (this.cfg.radios ?? []).find(x => x.name === name), members);
      this.radios.set(name, r);
      r.start();
    }
  }

  /** Before a user calls out on a port: put its radio on that port's channel. */
  async prepareCall(port: string) {
    const radio = (this.stack.ports.get(port) ?? this.vara.get(port))?.cfg.radio;
    if (radio) await this.radios.get(radio)?.prepareCall(port);
  }

  /** Close all ports. Every link and session on them ends. */
  stopPorts() {
    for (const r of this.radios.values()) r.stop();
    this.radios.clear();
    for (const t of this.beaconTimers) { clearTimeout(t); clearInterval(t); }
    this.beaconTimers = [];
    for (const name of [...this.stack.ports.keys()]) this.stack.removePort(name);
    for (const v of this.vara.values()) v.stop();
    this.vara.clear();
  }

  /** calls a VARA port answers to: the node call and the application calls (VARA takes up to 5, no aliases) */
  private varaCalls() {
    const calls = [this.call, this.winlink.call, ...(this.cfg.applications ?? []).map(a => a.call).filter(Boolean)].filter(Boolean);
    return [...new Set(calls.map(c => c.toUpperCase()))].slice(0, 5);
  }

  /**
   * A port with whole sessions (VARA, ARDOP, FreeDATA, Pactor) instead of frames. The call that was called decides:
   * Winlink gateway, application, or the node.
   */
  private startVara(pc: import('./config').PortConfig) {
    // HRD / rigctld for PTT normally runs on the VARA computer
    const cfg = { ...pc, pttHost: pc.pttHost || pc.host };
    const v = pc.kind === 'ardop' ? new ArdopPort(cfg) : pc.kind === 'pk232' ? new Pk232Port({ ...cfg, pttKind: 'none' }) : new VaraPort(cfg);
    v.myCalls = this.varaCalls();
    v.on('incoming', ({ ch, to, via }: VaraIncoming) => {
      if (this.winlink.call && (to.toUpperCase() === this.winlink.call || (pc.kind === 'pk232' && (pc.pactorCall || '').toUpperCase() === this.winlink.call))) {
        if (this.shuttingDown || !this.winlink.answers(this.winlink.call, pc.name)) { ch.writeLine('*** The Winlink gateway does not answer on this port.'); ch.disconnect(); return; }
        void this.winlink.serve(ch, `${pc.name}${via.length ? ' via ' + via.join(',') : ''}`);
        return;
      }
      const app = this.appAt(to);
      if (app) { void this.runApp(ch, app); return; }
      if (this.shuttingDown || !pc.users) { ch.writeLine(`${this.nodeId}} This port is for node links only.`); ch.disconnect(); return; }
      if (this.sessions.size >= this.cfg.limits.maxUsers) { ch.writeLine(`${this.nodeId}} Sorry, the node is full. Try later.`); ch.disconnect(); return; }
      void this.runSession(ch, 'ax25', `${pc.name} (${pc.kind === 'ardop' ? 'ARDOP' : pc.kind === 'pk232' ? 'Pactor' : pc.varaMode === 'freedata' ? 'FreeDATA' : 'VARA'})${via.length ? ' via ' + via.join(',') : ''}`, ch.call);
    });
    // ports on the same radio take turns: while one has a session, the others stop listening and calling (radio.ts)
    v.on('active', () => { if (pc.radio) this.radios.get(pc.radio)?.tick(); });
    this.vara.set(pc.name, v);
    v.start();
  }

  /** after Ports / Settings change in the web console */
  restartPorts() {
    this.rose.stop();
    this.stopPorts();
    this.netrom.cfg = this.cfg;
    this.netrom.loadLocked();
    this.listenApps();
    this.startPorts();
    this.aprs.restart();
    this.winlink.start();
    this.rose.start();
  }

  /** the application with this call or alias, if any */
  appAt(call: string): AppCall | undefined {
    const c = call.toUpperCase();
    if (c === this.call.toUpperCase() || c === this.alias.toUpperCase()) return undefined;
    return (this.cfg.applications ?? []).find(a => a.call?.toUpperCase() === c || a.alias?.toUpperCase() === c);
  }

  /**
   * A station connected over AX.25. Node or person? A known neighbour is a node until it sends text; for others we
   * wait a moment for the first frame.
   */
  private onIncoming({ link, to }: IncomingCall) {
    if (this.rose.call && to === this.rose.call) { this.rose.adoptLink(link); return; }
    if (this.winlink.call && to === this.winlink.call) {
      link.owner = 'user';
      void this.winlink.serve(new Ax25Channel(link), `${link.port.name}${link.digis.length ? ' via ' + link.digis.map(x => normCall(`${x.call}-${x.ssid}`)).join(',') : ''}`);
      return;
    }
    const app = this.appAt(to);
    if (app) { link.owner = 'user'; void this.runApp(new Ax25Channel(link), app); return; }
    if (this.sessions.size >= this.cfg.limits.maxUsers) {
      link.send(Buffer.from(`${this.nodeId}} Sorry, the node is full. Try later.\r`, 'latin1'));
      link.disconnect();
      return;
    }
    const nr = this.cfg.netrom.enabled;
    // A known neighbour (BPQ, Xrouter, ...) opens the link and may stay quiet until it has
    // NET/ROM traffic, so don't wait for its first frame: it is a node link. If text comes
    // first instead, a person is at that call and gets a session.
    if (nr && this.netrom.isNeighbour(link.port.name, link.remoteCall)) {
      this.netrom.adoptLink(link);
      const onFirst = (pid: number, d: Buffer) => {
        link.off('data', onFirst);
        if (pid !== PID_NONE) return;
        this.netrom.releaseLink(link);
        this.userSession(link, d);
      };
      link.on('data', onFirst);
      return;
    }
    // Otherwise: a NET/ROM neighbour sends PID 0xCF frames; a user types text, usually after a pause.
    let decided = false;
    const done = (pid: number | null, d?: Buffer) => {
      if (decided) return;
      decided = true;
      clearTimeout(t);
      link.off('data', onData);
      if (pid === PID_NETROM && nr) { this.netrom.adoptLink(link, d!); return; }
      if (pid === PID_NETROM) { link.disconnect(); return; }
      this.userSession(link, pid === PID_NONE ? d : undefined);
    };
    const onData = (pid: number, d: Buffer) => done(pid, d);
    link.on('data', onData);
    const t = setTimeout(() => done(null), link.port.cfg.quality > 0 ? 1500 : 0);
    link.once('closed', () => { decided = true; clearTimeout(t); });
  }

  /** A person at the other end: give them the node's prompt. `first` is what they typed before we knew that. */
  private userSession(link: Ax25Link, first?: Buffer) {
    if (!link.port.cfg.users) { link.send(Buffer.from(`${this.nodeId}} This port is for node links only.\r`, 'latin1')); link.disconnect(); return; }
    link.owner = 'user';
    const ch = new Ax25Channel(link);
    // A quiet neighbour we didn't know yet may still turn out to be a node: if NET/ROM
    // arrives before anything was typed, the link goes to NET/ROM and the session ends.
    const onLate = (pid: number, d: Buffer) => {
      if (pid !== PID_NETROM) { if (pid === PID_NONE) link.off('data', onLate); return; }
      link.off('data', onLate);
      if (!this.cfg.netrom.enabled || ch.bytesIn > 0 || ch.closed) return;
      bus.info('netrom', `${link.remoteCall} on ${link.port.name} sent NET/ROM: node link, not a user`);
      ch.detach('NET/ROM neighbour');
      this.netrom.adoptLink(link, d);
    };
    link.on('data', onLate);
    link.once('closed', () => link.off('data', onLate));
    void this.runSession(ch, 'ax25', `${link.port.name}${link.digis.length ? ' via ' + link.digis.map(x => normCall(`${x.call}-${x.ssid}`)).join(',') : ''}`, link.remoteCall);
    if (first) ch.prime(first);
  }

  /** Somebody came in over NET/ROM, for an application or for the node. */
  private onCircuit(c: NrCircuit) {
    const ch = new NetromChannel(c, c.user);
    const app = c.localCall !== this.call ? this.netrom.appFor(c.localCall) : undefined;
    if (app) { void this.runApp(ch, app); return; }
    void this.runSession(ch, 'netrom', `${c.userNode} via ${c.remoteNode}`, c.user);
  }

  /** a call over ROSE to the node or one of its applications (known by callsign only, so never as sysop) */
  private onRoseCall(c: RoseCall) {
    const ch = new RoseChannel(c);
    const app = this.appAt(c.localCall);
    if (app) { void this.runApp(ch, app); return; }
    if (this.sessions.size >= this.cfg.limits.maxUsers) { ch.writeLine(`${this.nodeId}} Sorry, the node is full. Try later.`); ch.disconnect(); return; }
    void this.runSession(ch, 'rose', `${c.remoteAddress} via ${c.nb?.call ?? '?'}`, c.remoteCall);
  }

  /** A NET/ROM, ROSE or AX.25 connect to one of our application calls: straight to the program, no node prompt. */
  private async runApp(ch: NetromChannel | RoseChannel | Ax25Channel | import('./transports/vara').VaraChannel, app: AppCall) {
    const m = /^\s*telnet\s+(\S+)\s+(\d+)\s*$/i.exec(app.command);
    if (!m) { bus.warn('app', `${app.alias}:${app.call}: only "telnet <host> <port>" commands work for application calls`); ch.disconnect(); return; }
    bus.info('app', `${ch.call} connected to ${app.alias}:${app.call}`);
    let remote;
    try { remote = await telnetOut(m[1], Number(m[2]), ch.call); }
    catch (e) { ch.writeLine(`*** ${app.alias} is not available: ${(e as Error).message}`); setTimeout(() => ch.disconnect(), 2000); return; }
    // straight through, byte for byte: partner BBSs forward B1F compressed to the program
    // answer the program's login for them: a calling BBS must see the program's SID first, not "Callsign :"
    if (app.sendCall) {
      const r = await loginFor(remote, ch.call);
      if (!r.ok && r.text.length) ch.writeBin(r.text);
    }
    const why = await bridge(ch, remote, { escape: String.fromCharCode(0), idleMin: 0, raw: true });
    bus.info('app', `${ch.call} left ${app.alias}:${app.call} (${why})`);
    if (why !== 'user') ch.disconnect();
    if (why !== 'remote') remote.disconnect();
  }

  /** sessions of a callsign (any SSID if no SSID given) */
  findSessions(call: string): Session[] {
    const c = call.toUpperCase();
    return [...this.sessions].filter(s => s.call === c || (!c.includes('-') && s.call.replace(/-\d+$/, '') === c));
  }

  /** Say goodbye, then close; ports and ROSE a second later, so that the goodbye still goes out. */
  stop() {
    this.shuttingDown = true;
    for (const s of this.sessions) { s.ch.writeLine(`\n*** ${this.nodeId} is shutting down. 73!`); s.ch.disconnect(); }
    this.netrom.stop();
    this.aprs.stop();
    this.winlink.stop();
    setTimeout(() => { this.rose.stop(); this.stopPorts(); }, 1000).unref();
  }
}
