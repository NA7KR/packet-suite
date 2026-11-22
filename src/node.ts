/*
 * The node: ports, the AX.25 stack, NET/ROM, and the user sessions on top.
 */
import { EventEmitter } from 'node:events';
import { ConfigStore, Config, expand } from './config';
import { Store } from './store';
import { Ax25Stack, IncomingCall } from './ax25/stack';
import { NetRom, NrCircuit } from './netrom/netrom';
import { Port } from './transports/port';
import { AxudpPort } from './transports/axudp';
import { KissTcpPort } from './transports/kiss';
import { Ax25Channel, NetromChannel } from './channels';
import { PID_NETROM, PID_NONE, normCall } from './ax25/frame';
import { bus } from './bus';
import type { Session } from './shell/session';

export const SOFTWARE = 'URONode-NG';
export const VERSION = '0.1.0';

export class Node extends EventEmitter {
  readonly startedAt = Date.now();
  readonly stack: Ax25Stack;
  readonly netrom: NetRom;
  sessions = new Set<Session>();
  shuttingDown = false;
  private beaconTimers: NodeJS.Timeout[] = [];
  /** set by main: starts a user session on a channel */
  runSession: (ch: import('./channel').Channel, via: 'ax25' | 'netrom' | 'telnet' | 'web', from: string, call?: string, sysop?: boolean) => Promise<void> = async () => {};

  constructor(readonly conf: ConfigStore, readonly store: Store) {
    super();
    this.setMaxListeners(100);
    this.stack = new Ax25Stack(store);
    this.netrom = new NetRom(conf.cfg, this.stack);
  }

  get cfg(): Config { return this.conf.cfg; }
  get call() { return this.cfg.node.call; }
  get alias() { return this.cfg.node.alias; }
  get sysop() { return this.cfg.node.sysopCall; }
  get nodeId() { return `${this.alias}:${this.call}`; }

  start() {
    this.stack.listen(this.call);
    if (this.alias) this.stack.listen(this.alias);
    this.stack.acceptCall = (port, _from, to) => {
      if (this.shuttingDown) return false;
      // gateway calls are only for links we opened
      if (to !== this.call && to !== this.alias) return false;
      return port.cfg.users || port.cfg.quality > 0;
    };
    this.stack.on('incoming', (c: IncomingCall) => this.onIncoming(c));
    this.netrom.on('incoming', (c: NrCircuit) => this.onCircuit(c));
    this.startPorts();
    this.netrom.start();
  }

  startPorts() {
    for (const pc of this.cfg.ports) {
      if (!pc.enabled) continue;
      const p: Port = pc.kind === 'axudp' ? new AxudpPort(pc) : new KissTcpPort(pc);
      this.stack.addPort(p);
      p.start();
      if (pc.beacon && pc.beaconMin > 0) {
        const send = () => { if (p.up) this.stack.sendUI(p, this.call, 'ID', PID_NONE, Buffer.from(expand(pc.beacon, this.cfg), 'latin1')); };
        this.beaconTimers.push(setTimeout(send, 20_000), setInterval(send, pc.beaconMin * 60_000));
      }
    }
    bus.emit('ports:changed');
  }

  stopPorts() {
    for (const t of this.beaconTimers) { clearTimeout(t); clearInterval(t); }
    this.beaconTimers = [];
    for (const name of [...this.stack.ports.keys()]) this.stack.removePort(name);
  }

  /** after Ports / Settings change in the web console */
  restartPorts() {
    this.stopPorts();
    this.netrom.cfg = this.cfg;
    this.netrom.loadLocked();
    this.startPorts();
  }

  private onIncoming({ link }: IncomingCall) {
    if (this.sessions.size >= this.cfg.limits.maxUsers) {
      link.send(Buffer.from(`${this.nodeId}} Sorry, the node is full. Try later.\r`, 'latin1'));
      link.disconnect();
      return;
    }
    // A NET/ROM neighbour sends PID 0xCF frames; a user types text, usually after a pause.
    let decided = false;
    const done = (pid: number | null, d?: Buffer) => {
      if (decided) return;
      decided = true;
      clearTimeout(t);
      link.off('data', onData);
      if (pid === PID_NETROM && this.cfg.netrom.enabled) { this.netrom.adoptLink(link, d!); return; }
      if (pid === PID_NETROM) { link.disconnect(); return; }
      if (!link.port.cfg.users) { link.send(Buffer.from(`${this.nodeId}} This port is for node links only.\r`, 'latin1')); link.disconnect(); return; }
      link.owner = 'user';
      const ch = new Ax25Channel(link);
      void this.runSession(ch, 'ax25', `${link.port.name}${link.digis.length ? ' via ' + link.digis.map(x => normCall(`${x.call}-${x.ssid}`)).join(',') : ''}`, link.remoteCall);
      if (d && pid === PID_NONE) ch.prime(d);
    };
    const onData = (pid: number, d: Buffer) => done(pid, d);
    link.on('data', onData);
    const t = setTimeout(() => done(null), link.port.cfg.quality > 0 ? 1500 : 0);
    link.once('closed', () => { decided = true; clearTimeout(t); });
  }

  private onCircuit(c: NrCircuit) {
    const ch = new NetromChannel(c, c.user);
    void this.runSession(ch, 'netrom', `${c.userNode} via ${c.remoteNode}`, c.user);
  }

  /** sessions of a callsign (any SSID if no SSID given) */
  findSessions(call: string): Session[] {
    const c = call.toUpperCase();
    return [...this.sessions].filter(s => s.call === c || (!c.includes('-') && s.call.replace(/-\d+$/, '') === c));
  }

  stop() {
    this.shuttingDown = true;
    for (const s of this.sessions) { s.ch.writeLine(`\n*** ${this.nodeId} is shutting down. 73!`); s.ch.disconnect(); }
    this.netrom.stop();
    setTimeout(() => this.stopPorts(), 1000).unref();
  }
}
