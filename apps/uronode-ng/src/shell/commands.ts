/**
 * File Name commands.ts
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
 * Part of : User commands
 * Purpose : The commands a user can type at the node.
 *
 * The node commands, as in URONode: the upper-case letters of each name
 * are what must be typed (STatus = ST, Connect = C).
 */
import os from 'node:os';
import net from 'node:net';
import dns from 'node:dns/promises';
import { spawn } from 'node:child_process';
import { expand } from '../config';
import { parseCall, normCall } from '../ax25/frame';
import { helpFor } from './help';
import { ax25Out, netromOut, roseOut, telnetOut, bridge, isLocalAddress, resolveHost, escapeChar, loginFor } from './gateway';
import { SOFTWARE, VERSION } from '../node';
import { showAddress } from '../rose/packet';
import { bus } from '../bus';
import type { Session } from './session';
import type { Channel } from '../channel';

/** 'bye' ends the session; 'unknown' is counted, and three in a row disconnect. */
type Result = 'ok' | 'bye' | 'unknown';
/** A command: the session, the words after it, and the line as typed. */
type Fn = (s: Session, args: string[], raw: string) => Promise<Result | void> | Result | void;

/** An entry in the table. A hidden one works but is not in the list Help shows. */
interface Cmd { name: string; fn: Fn; hidden?: boolean }

const pad = (s: string | number, n: number) => String(s).padEnd(n);
const lpad = (s: string | number, n: number) => String(s).padStart(n);

/** A time as hours and minutes, UTC. */
function hhmm(t: number) {
  const d = new Date(t);
  return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
}
/** How long ago, in two units. */
function since(t: number) {
  const s = Math.floor((Date.now() - t) / 1000);
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
  return d ? `${d}d ${h}h` : h ? `${h}h ${String(m).padStart(2, '0')}m` : `${m}m ${String(s % 60).padStart(2, '0')}s`;
}
/** Date and time, UTC. */
function dateTime(t: number) {
  const d = new Date(t);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')} ${hhmm(t)}`;
}

/** How many letters must be typed: the capitals at the start of the name. */
function minLen(name: string) { const m = /^[A-Z?]+/.exec(name); return m ? m[0].length : name.length; }
/** Is this word a short form of the command, with enough letters? */
function matches(word: string, name: string, min = minLen(name)) {
  const w = word.toUpperCase();
  return w.length >= min && name.toUpperCase().startsWith(w);
}

// ---------------------------------------------------------------- connect

/** parse a trailing "s" / "d" */
function stayFlag(s: Session, args: string[]): boolean {
  const last = args[args.length - 1]?.toLowerCase();
  if (args.length > 1 && (last === 's' || last === 'd')) { args.pop(); return last === 's'; }
  return s.via !== 'netrom';
}

/**
 * Join the user to the other end until one leaves. `stay` = back to the node's prompt afterwards; `quiet` = no
 * "Connected" line; `raw` = pass bytes unchanged.
 */
async function runBridge(s: Session, remote: Channel, what: string, stay: boolean, autoCall?: string, quiet = false, raw = s.program): Promise<Result> {
  const { node } = s;
  s.remote = what;
  s.setState(`connected to ${what}`);
  if (!quiet) s.say(`${s.prefix}*** Connected to ${what}`);
  const why = await bridge(s.ch, remote, { escape: escapeChar(node.cfg.escapeChar), idleMin: node.cfg.limits.connTimeoutMin, autoCall, raw });
  s.remote = '';
  if (why === 'user') return 'bye';
  if (why === 'idle') s.say(`\n${s.prefix}*** ${what}: no traffic for ${node.cfg.limits.connTimeoutMin} minutes, disconnected`);
  if (!stay && why === 'remote') return 'bye';
  s.say(`\n${s.prefix}*** Reconnected to ${node.nodeId}`);
  return 'ok';
}

/**
 * Connect. Tried in this order: a port with a call, a ROSE address, an application of our own, a NET/ROM node, a
 * fixed link, a station heard.
 */
async function doConnect(s: Session, args: string[]): Promise<Result> {
  const { node } = s;
  if (!args.length) { s.say(helpFor('connect')!); return 'ok'; }
  const stay = stayFlag(s, args);
  const perms = s.perms();
  const first = args[0].toLowerCase();

  // Connect <port> <call> [via digi ...]
  const port = node.stack.ports.get(first) ?? node.vara.get(first);
  if (port && args.length >= 2) {
    if (!perms.rf) { s.say(`${s.prefix}Sorry, you may not make AX.25 connects from this node.`); return 'ok'; }
    const target = normCall(args[1]);
    if (!target) { s.say(`${s.prefix}${args[1]} is not a callsign`); return 'ok'; }
    let digis = args.slice(2);
    if (digis[0] && /^v(ia?)?$/i.test(digis[0])) digis = digis.slice(1);
    digis = digis.flatMap(d => d.split(',')).filter(Boolean);
    if (digis.some(d => !normCall(d))) { s.say(`${s.prefix}Bad digipeater call`); return 'ok'; }
    return gatewayAx25(s, port.name, target, digis.map(normCall), stay);
  }

  // Connect <call> <ROSE address>: 10 digits, or the last 6 for an address in our own country
  const digits = args.slice(1).join('').replace(/[,.-]/g, '');
  if (node.rose.running && args.length >= 2 && args.length <= 3 && /^(\d{6}|\d{10})$/.test(digits)) {
    if (!perms.netrom) { s.say(`${s.prefix}Sorry, you may not make network connects from this node.`); return 'ok'; }
    const target = normCall(args[0]);
    if (!target) { s.say(`${s.prefix}${args[0]} is not a callsign`); return 'ok'; }
    const address = digits.length === 6 ? node.rose.address.slice(0, 4) + digits : digits;
    const label = `${target} at ${showAddress(address)}`;
    s.say(`${s.prefix}Trying ${label}... Type ${node.cfg.escapeChar} alone on a line to abort`);
    s.setState(`connecting to ${label}`);
    try {
      return runBridge(s, await roseOut(node, s.call, target, address), label, stay);
    } catch (e) {
      s.say(`${s.prefix}*** Failure with ${label}: ${(e as Error).message}`);
      return 'ok';
    }
  }

  const name = args[0].toUpperCase();
  // one of this node's own application calls (C NA7KR-1 / C SALBBS from a partner BBS that came in to the node):
  // straight to the program, logged in for them, bytes passed through unchanged (B1F). The "*** Connected to" line
  // is still sent first: a BPQ forward script waits for "Connected" after each C line before it sends its SID.
  const app = node.appAt(name);
  if (app) {
    const m = /^\s*telnet\s+(\S+)\s+(\d+)\s*$/i.exec(app.command);
    if (!m) { s.say(`${s.prefix}${name} is not available`); return 'ok'; }
    s.setState(`connecting to ${app.alias}`);
    try {
      const ch = await telnetOut(m[1], Number(m[2]), s.call);
      if (app.sendCall) {
        const r = await loginFor(ch, s.call);
        if (!r.ok && r.text.length) s.ch.writeBin(r.text);
      }
      return runBridge(s, ch, `${app.alias}:${app.call}`, stay, undefined, false, true);
    } catch (e) {
      s.say(`${s.prefix}*** ${app.alias} is not available: ${(e as Error).message}`);
      return 'ok';
    }
  }
  // a NET/ROM node
  const dest = node.netrom.findDest(name);
  if (dest) {
    if (!perms.netrom) { s.say(`${s.prefix}Sorry, you may not make NET/ROM connects from this node.`); return 'ok'; }
    const label = dest.alias ? `${dest.alias}:${dest.call}` : dest.call;
    s.say(`${s.prefix}Trying ${label}... Type ${node.cfg.escapeChar} alone on a line to abort`);
    s.setState(`connecting to ${label}`);
    try {
      const ch = await netromOut(node, s.call, dest.call);
      return runBridge(s, ch, label, stay);
    } catch (e) {
      s.say(`${s.prefix}*** Failure with ${label}: ${(e as Error).message}`);
      return 'ok';
    }
  }
  // a fixed link
  const link = node.cfg.links.find(l => l.name.toUpperCase() === name || l.call === name);
  if (link) {
    if (!perms.rf) { s.say(`${s.prefix}Sorry, you may not make AX.25 connects from this node.`); return 'ok'; }
    return gatewayAx25(s, link.port, link.call, link.digis, stay);
  }
  // a station heard
  const call = normCall(name);
  if (call) {
    const h = node.store.heardList().find(x => x.call === call && node.stack.ports.has(x.port));
    if (h) {
      if (!perms.rf) { s.say(`${s.prefix}Sorry, you may not make AX.25 connects from this node.`); return 'ok'; }
      // only the digipeaters that repeated the frame (marked *) are needed to get back, the last one first
      const via = h.via ? h.via.split(',').filter(x => x.endsWith('*')).map(x => x.slice(0, -1)).reverse() : [];
      return gatewayAx25(s, h.port, call, via, stay);
    }
  }
  s.say(`${s.prefix}${name} not found: not a node, a link or a station heard. Use: C <port> <call>`);
  return 'ok';
}

/** Call a station on a port for the user. On a shared radio the frequency is set first. */
async function gatewayAx25(s: Session, port: string, call: string, digis: string[], stay: boolean): Promise<Result> {
  const what = `${call}${digis.length ? ' via ' + digis.join(',') : ''} on ${port}`;
  s.say(`${s.prefix}Trying ${what}... Type ${s.node.cfg.escapeChar} alone on a line to abort`);
  s.setState(`connecting to ${call}`);
  // the user can abort while we wait: a line with the escape char
  try {
    await s.node.prepareCall(port);
    const vara = s.node.vara.get(port);
    // VARA calls from the node's own call (the one VARA is set to); one session at a time on the port
    const ch = vara ? await vara.connect(s.node.call, call, digis) : await ax25Out(s.node, s.call, port, call, digis);
    return runBridge(s, ch, call, stay);
  } catch (e) {
    s.say(`${s.prefix}*** Failure with ${call}: ${(e as Error).message}`);
    return 'ok';
  }
}

/**
 * Telnet. The permission goes by the address the name stands for, and it is that address we connect to. `autoCall` =
 * an alias to a local program: log them in behind the scenes.
 */
async function doTelnet(s: Session, args: string[], autoCall = false): Promise<Result> {
  if (!args.length) { s.say(helpFor('telnet')!); return 'ok'; }
  const stay = stayFlag(s, args);
  const host = args[0];
  const port = args[1] ? Number(args[1]) : 23;
  if (!/^[A-Za-z0-9.\-:]+$/.test(host) || !Number.isInteger(port) || port < 1 || port > 65535) { s.say(`${s.prefix}Usage: Telnet <host> [<port>]`); return 'ok'; }
  let ip: string;
  try { ip = await resolveHost(host); } catch { s.say(`${s.prefix}*** Unknown host ${host}`); return 'ok'; }
  const perms = s.perms();
  const local = isLocalAddress(ip);
  if (local ? !perms.telnetLocal : !perms.telnetInternet) {
    s.say(`${s.prefix}Sorry, you may not telnet to ${local ? 'local' : 'internet'} hosts from this node.`);
    return 'ok';
  }
  // a sysop alias to a local program (BBS, DX, CHAT): no telnet chatter, and the program's login is answered for them
  if (!autoCall) s.say(`${s.prefix}Trying ${host}:${port}...`);
  s.setState(`connecting to ${host}:${port}`);
  try {
    const ch = await telnetOut(ip, port, s.call);
    if (autoCall) {
      const r = await loginFor(ch, s.call);
      if (!r.ok && r.text.length) s.ch.writeBin(r.text);
      // RF / NET/ROM callers (a partner BBS typing BBS at the node) get the program byte for byte (B1F); telnet and web users keep line mode
      return runBridge(s, ch, `${host}:${port}`, stay, undefined, true, s.program || (s.via !== 'telnet' && s.via !== 'web'));
    }
    return runBridge(s, ch, `${host}:${port}`, stay);
  } catch (e) {
    s.say(`${s.prefix}*** Failure with ${host}: ${(e as Error).message}`);
    return 'ok';
  }
}

// ---------------------------------------------------------------- lists

/** The NET/ROM nodes: names only, all with "*", or the routes to one. */
function doNodes(s: Session, args: string[]) {
  const nr = s.node.netrom;
  const list = nr.nodesList();
  if (args[0] && args[0] !== '*') {
    const d = nr.findDest(args[0]);
    if (!d) { s.say(`${s.prefix}No such node`); return; }
    s.say(`${s.prefix}Routes to: ${d.alias ? d.alias + ':' : ''}${d.call}`);
    s.say('Which Qual Obs Port  Neighbour   INP3');
    d.routes.forEach((r, i) => {
      const nb = nr.neighbours.get(r.nb);
      s.say(`${i === 0 ? '  >' : '   '}  ${lpad(r.quality, 4)} ${lpad(r.locked ? '!' : r.obs, 3)} ${pad(nb?.port ?? '', 5)} ${pad(nb?.call ?? '', 11)} ${r.tt !== undefined ? `${r.tt * 10} ms, ${r.hops} hop(s)` : ''}`.trimEnd());
    });
    return;
  }
  s.say(`${s.prefix}${s.node.nodeId} Nodes (${list.length}):`);
  if (!list.length) { s.say('  none yet'); return; }
  if (args[0] === '*') {
    s.say('Node                 Qual Obs  Port  Via');
    for (const n of list) s.say(`${pad((n.alias ? n.alias + ':' : '') + n.call, 20)} ${lpad(n.quality, 4)} ${lpad(n.obs, 3)}  ${pad(n.port, 5)} ${n.via}`);
    return;
  }
  const cells = list.map(n => pad((n.alias ? n.alias + ':' : '') + n.call, 19));
  for (let i = 0; i < cells.length; i += 4) s.say(cells.slice(i, i + 4).join('').trimEnd());
}

/** The NET/ROM neighbours. */
function doRoutes(s: Session) {
  const r = s.node.netrom.routesList();
  s.say(`${s.prefix}${s.node.nodeId} Routes:`);
  if (!r.length) { s.say('  no NET/ROM neighbours yet'); return; }
  s.say('Port  Neighbour   Qual Nodes Link        INP3');
  for (const x of r) s.say(`${pad(x.port, 5)} ${pad(x.call, 11)} ${lpad(x.quality, 4)}${x.locked ? '!' : ' '}${lpad(x.dests, 5)} ${pad(x.link || '-', 11)} ${x.inp3 ? (x.rtt !== null ? `${x.rtt} ms` : 'yes') : '-'}`.trimEnd());
}

/** Our ROSE address, neighbours and routes. */
function doRose(s: Session) {
  const r = s.node.rose;
  if (!r.running) { s.say(`${s.prefix}ROSE is not on at this node.`); return; }
  s.say(`${s.prefix}${s.node.nodeId} ROSE: ${r.call} at ${showAddress(r.address)}`);
  s.say('Neighbour   Port  Link        Calls');
  for (const n of r.status().neighbours) s.say(`${pad(n.call, 11)} ${pad(n.port, 5)} ${pad(n.restarted ? 'ready' : n.link || '-', 11)} ${lpad(n.calls, 5)}`);
  if (!r.neighbours.size) s.say('  none');
  s.say('Address     Neighbours');
  for (const x of s.node.cfg.rose.routes) s.say(`${pad(x.prefix ? showAddress(x.prefix) : '(the rest)', 11)} ${x.neighbours.join(' ')}`);
  if (!s.node.cfg.rose.routes.length) s.say('  no routes');
}

/** The fixed links and the AX.25 links that are up. */
function doLinks(s: Session) {
  const { node } = s;
  s.say(`${s.prefix}${node.nodeId} Links:`);
  if (node.cfg.links.length) {
    s.say('Name       Port  Call       Via');
    for (const l of node.cfg.links) s.say(`${pad(l.name, 10)} ${pad(l.port, 5)} ${pad(l.call, 10)} ${l.digis.join(',')}`);
  } else s.say('  no fixed links');
  const up = [...node.stack.links.values()];
  if (up.length) {
    s.say('AX.25 links now:');
    s.say('Port  Local      Remote     State       Use');
    for (const l of up) s.say(`${pad(l.port.name, 5)} ${pad(l.localCall, 10)} ${pad(l.remoteCall, 10)} ${pad(l.state, 11)} ${l.owner}`);
  }
}

/** The ports. */
function doPorts(s: Session) {
  s.say(`${s.prefix}${s.node.nodeId} Interfaces:`);
  s.say('Port  Kind      Up  Description');
  for (const p of [...s.node.stack.ports.values(), ...s.node.vara.values()]) s.say(`${pad(p.name, 5)} ${pad(p.cfg.kind, 9)} ${p.up ? 'yes' : 'no '} ${p.cfg.description}`);
  s.say('      telnet    ' + (s.node.cfg.telnet.enabled ? `yes port ${s.node.cfg.telnet.port}` : 'no'));
}

/** AX.25 links, NET/ROM circuits and ROSE calls with their state. */
function doSessions(s: Session) {
  const { node } = s;
  s.say(`${s.prefix}${node.nodeId} Sessions:`);
  const links = [...node.stack.links.values()];
  const circ = [...node.netrom.circuits.values()];
  const rose = node.rose.calls();
  if (!links.length && !circ.length && !rose.length) { s.say('  none'); return; }
  if (links.length) {
    s.say('AX.25  Port  Local      Remote     State       Vs Vr Va Up');
    for (const l of links) s.say(`       ${pad(l.port.name, 5)} ${pad(l.localCall, 10)} ${pad(l.remoteCall, 10)} ${pad(l.state, 11)} ${l.vs}  ${l.vr}  ${l.va}  ${since(l.started)}`);
  }
  if (circ.length) {
    s.say('NET/ROM  Idx User       Node       State       Up');
    for (const c of circ) s.say(`         ${lpad(c.myIdx, 3)} ${pad(c.user, 10)} ${pad(c.remoteNode, 10)} ${pad(c.state, 11)} ${since(c.started)}`);
  }
  if (rose.length) {
    s.say('ROSE     User       With       Address     State       Up');
    for (const c of rose) s.say(`         ${pad(c.localCall, 10)} ${pad(c.remoteCall, 10)} ${pad(showAddress(c.remoteAddress), 11)} ${pad(c.state, 11)} ${since(c.started)}`);
  }
}

/** Who is on and what they are doing. */
function doUsers(s: Session) {
  const list = [...s.node.sessions];
  s.say(`${s.prefix}${s.node.nodeId} Users (${list.length}):`);
  for (const u of list) {
    const what = u.remote ? `-> ${u.remote}` : u.state;
    s.say(`${pad(u.call, 10)} ${pad(u.via, 7)} ${pad(u.from.slice(0, 24), 24)} ${pad(since(u.started), 8)} ${what}`);
  }
}

/** Stations heard, short in columns or `long` with destination and path. */
function doHeard(s: Session, args: string[], long: boolean) {
  const port = args[0]?.toLowerCase();
  if (port && !s.node.stack.ports.has(port)) { s.say(`${s.prefix}No port ${port}`); return; }
  const list = s.node.store.heardList(port).slice(0, long ? 30 : 40);
  s.say(`${s.prefix}Heard${port ? ` on ${port}` : ''}:`);
  if (!list.length) { s.say('  nothing yet'); return; }
  if (long) {
    s.say('Call       Port  Last heard        Frames  Dest      Via');
    for (const h of list) s.say(`${pad(h.call, 10)} ${pad(h.port, 5)} ${pad(dateTime(h.last), 17)} ${lpad(h.frames, 6)}  ${pad(h.dest, 9)} ${h.via}`);
    return;
  }
  const cells = list.map(h => pad(`${pad(h.call, 10)}${hhmm(h.last)}${h.kind === 'node' ? '*' : ' '}`, 19));
  for (let i = 0; i < cells.length; i += 4) s.say(cells.slice(i, i + 4).join('').trimEnd());
  s.say('(* = NET/ROM node, times UTC)');
}

/** The last 20 logins. */
function doWho(s: Session) {
  s.say(`${s.prefix}Last logins on ${s.node.nodeId}:`);
  for (const e of s.node.store.lastlog.slice(0, 20)) {
    s.say(`${pad(e.call, 10)} ${pad(e.via, 7)} ${pad(dateTime(e.in), 17)} ${e.out ? `${Math.max(1, Math.round((e.out - e.in) / 60000))} min` : 'on'}  ${e.from.slice(0, 28)}`);
  }
}

/** Version, uptime, memory and counts. */
function doStatus(s: Session) {
  const { node } = s;
  const mem = process.memoryUsage();
  s.say(`${s.prefix}${node.nodeId} status`);
  s.say(`Software    ${SOFTWARE} v${VERSION} on Node.js ${process.version} (${os.type()} ${os.arch()})`);
  s.say(`Host        ${node.cfg.node.hostName}, up ${since(node.startedAt)} (system up ${since(Date.now() - os.uptime() * 1000)})`);
  s.say(`Memory      ${Math.round(mem.rss / 1048576)} MB used, ${Math.round(os.freemem() / 1048576)} MB free of ${Math.round(os.totalmem() / 1048576)} MB`);
  s.say(`Users       ${node.sessions.size} on now, ${node.store.lastlog.length} logins remembered`);
  s.say(`AX.25       ${node.stack.links.size} link(s), ${node.stack.ports.size} port(s)`);
  s.say(`NET/ROM     ${node.netrom.dests.size} node(s), ${node.netrom.neighbours.size} neighbour(s), ${node.netrom.circuits.size} circuit(s)`);
  s.say(`            packets in ${node.netrom.l3In}, out ${node.netrom.l3Out}, forwarded ${node.netrom.l3Fwd}`);
}

/** A line to another user on the node. `raw` keeps the spaces of the text. */
function doMsg(s: Session, args: string[], raw: string) {
  if (args.length < 2) { s.say(helpFor('msg')!); return; }
  const to = s.node.findSessions(args[0]);
  if (!to.length) { s.say(`${s.prefix}${args[0].toUpperCase()} is not on the node`); return; }
  const text = raw.replace(/^\S+\s+\S+\s+/, '');
  for (const t of to) t.ch.writeLine(`\n*** Message from ${s.call}: ${text}\x07`);
  s.say(`${s.prefix}Message sent to ${to.map(t => t.call).join(', ')}`);
}

/** The computer's own ping, four times. It is started without a shell, so the name cannot become a command. */
async function doPing(s: Session, args: string[]) {
  const host = args[0];
  // not starting with '-': ping would take it as an option
  if (!host || !/^[A-Za-z0-9:][A-Za-z0-9.\-:]*$/.test(host)) { s.say(helpFor('ping')!); return; }
  const win = process.platform === 'win32';
  s.setState(`ping ${host}`);
  await new Promise<void>(resolve => {
    const p = spawn('ping', win ? ['-n', '4', '-w', '2000', host] : ['-c', '4', '-W', '2', host], { windowsHide: true });
    const out = (d: Buffer) => { for (const l of d.toString('latin1').split(/\r?\n/)) if (l.trim()) s.say(l.trimEnd()); };
    p.stdout.on('data', out);
    p.stderr.on('data', out);
    p.on('error', e => { s.say(`ping: ${e.message}`); resolve(); });
    p.on('close', () => resolve());
    setTimeout(() => { p.kill(); resolve(); }, 20_000).unref();
  });
}

/** A name or address in DNS. */
async function doHost(s: Session, args: string[]) {
  const q = args[0];
  if (!q) { s.say(helpFor('host')!); return; }
  try {
    if (net.isIP(q)) s.say(`${q} is ${(await dns.reverse(q)).join(', ') || 'not in DNS'}`);
    else {
      const a = await dns.lookup(q, { all: true });
      s.say(`${q} has address${a.length > 1 ? 'es' : ''} ${a.map(x => x.address).join(', ')}`);
    }
  } catch (e) { s.say(`${s.prefix}${q}: ${(e as NodeJS.ErrnoException).code ?? (e as Error).message}`); }
}

/** Ask another host's finger service, with the same permissions as telnet; without a host it is our own user list. */
async function doFinger(s: Session, args: string[]) {
  if (!args[0]) { doUsers(s); return; }
  const [user, host] = args[0].includes('@') ? args[0].split('@', 2) : ['', args[0]];
  if (!/^[A-Za-z0-9.\-]+$/.test(host)) { s.say(helpFor('finger')!); return; }
  let ip: string;
  try { ip = await resolveHost(host); } catch { s.say(`Unknown host ${host}`); return; }
  const perms = s.perms();
  if (isLocalAddress(ip) ? !perms.telnetLocal : !perms.telnetInternet) { s.say('Sorry, you may not reach that host from this node.'); return; }
  await new Promise<void>(resolve => {
    const c = net.connect({ host: ip, port: 79 });
    let n = 0;
    c.setTimeout(15_000, () => c.destroy());
    c.on('connect', () => c.write(`${user.replace(/[^\w.\-]/g, '')}\r\n`));
    c.on('data', d => { n += d.length; if (n < 8192) s.ch.write(d.toString('latin1').replace(/\r\n?/g, '\n')); });
    c.on('error', e => s.say(`finger: ${e.message}`));
    c.on('close', () => resolve());
  });
}

// ---------------------------------------------------------------- table

const COMMANDS: Cmd[] = [
  { name: '?', fn: s => help(s, []) },
  { name: 'Announce', fn: s => { s.say(expand(s.node.cfg.node.announce, s.node.cfg, s.call)); } },
  { name: 'Bye', fn: () => 'bye' },
  { name: 'Connect', fn: (s, a) => doConnect(s, a) },
  { name: 'Desti', fn: s => { s.say(`${s.prefix}No FlexNet on this node; see Nodes.`); }, hidden: true },
  { name: 'Escape', fn: s => { s.say(`${s.prefix}The escape character is ${s.node.cfg.escapeChar}: send it alone on a line to drop an outgoing connection.`); } },
  { name: 'EXit', fn: () => 'bye' },
  { name: 'Finger', fn: (s, a) => doFinger(s, a) },
  { name: 'Help', fn: (s, a) => help(s, a) },
  { name: 'HOst', fn: (s, a) => doHost(s, a) },
  { name: 'Info', fn: s => { s.say(expand(s.node.cfg.node.info, s.node.cfg, s.call)); } },
  { name: 'INTerfaces', fn: s => doPorts(s) },
  { name: 'Jheard', fn: (s, a) => doHeard(s, a, false) },
  { name: 'JLong', fn: (s, a) => doHeard(s, a, true) },
  { name: 'Links', fn: s => doLinks(s) },
  { name: 'MHeard', fn: (s, a) => doHeard(s, a, false), hidden: true },
  { name: 'MSg', fn: (s, a, raw) => doMsg(s, a, raw) },
  { name: 'Nodes', fn: (s, a) => doNodes(s, a) },
  { name: 'Ping', fn: (s, a) => doPing(s, a) },
  { name: 'Ports', fn: s => doPorts(s), hidden: true },
  { name: 'Quit', fn: () => 'bye' },
  { name: 'ROSE', fn: s => doRose(s) },
  { name: 'Routes', fn: s => doRoutes(s) },
  { name: 'Sessions', fn: s => doSessions(s) },
  { name: 'STatus', fn: s => doStatus(s) },
  { name: 'Telnet', fn: (s, a) => doTelnet(s, a) },
  { name: 'Users', fn: s => doUsers(s) },
  { name: 'Version', fn: s => { s.say(`${s.prefix}${SOFTWARE} v${VERSION} - a URONode-style packet node for Windows and Linux (Node.js ${process.version})`); } },
  { name: 'Who', fn: s => doWho(s) },
];

/** The list of commands, or help for one. The sysop's aliases come first. */
function help(s: Session, args: string[]) {
  if (args[0]) {
    const a = s.node.cfg.aliases.find(x => matches(args[0], x.name, x.minLen));
    if (a) { s.say(`${a.name}: ${a.description || a.command}`); return; }
    const t = helpFor(args[0]);
    s.say(t ?? `${s.prefix}No help for ${args[0]}`);
    return;
  }
  const names = COMMANDS.filter(c => !c.hidden && c.name !== '?').map(c => c.name);
  const aliases = s.node.cfg.aliases.map(a => a.name.slice(0, a.minLen).toUpperCase() + a.name.slice(a.minLen));
  s.say(`${s.prefix}${s.node.nodeId} commands:`);
  s.say(names.join(' '));
  if (aliases.length) s.say(aliases.join(' '));
  s.say('Type the capital letters at least. H <command> for help on one.');
}

/** Run one line. An alias is put in place first and its command then looked up in the table, never as another alias. */
export async function runCommand(s: Session, line: string): Promise<Result> {
  const raw = line.trim();
  const args = raw.split(/\s+/);
  const word = args.shift()!;
  s.setState(`${word.toUpperCase()}`);

  // aliases first: the sysop's names win
  const alias = s.node.cfg.aliases.find(a => matches(word, a.name, Math.max(1, a.minLen)));
  if (alias) {
    let cmd = alias.command.replace(/%u/g, s.call).replace(/%U/g, s.call.replace(/-\d+$/, ''));
    // without %1.. in the alias, what the user typed after it goes on the end ("BBS s" stays on the node)
    if (/%\d/.test(cmd)) cmd = cmd.replace(/%(\d)/g, (_, n) => args[Number(n) - 1] ?? '');
    else if (args.length) cmd += ' ' + args.join(' ');
    const parts = cmd.trim().split(/\s+/);
    const w = parts.shift() ?? '';
    if (matches(w, 'Telnet')) return (await doTelnet(s, parts, alias.sendCall)) ?? 'ok';
    if (matches(w, 'Connect')) return (await doConnect(s, parts)) ?? 'ok';
    const c = COMMANDS.find(x => matches(w, x.name));
    if (!c) { bus.warn('alias', `alias ${alias.name}: unknown command ${w}`); return 'unknown'; }
    return (await c.fn(s, parts, cmd)) ?? 'ok';
  }

  // exact names first (EXit before Escape), then the shortest that matches
  const c = COMMANDS.find(x => x.name.toUpperCase() === word.toUpperCase()) ?? COMMANDS.find(x => matches(word, x.name));
  if (!c) return 'unknown';
  const r = await c.fn(s, args, raw);
  return r ?? 'ok';
}

/** All command names, also hidden ones; for the tests. */
export const commandNames = () => COMMANDS.map(c => c.name);
export { parseCall };
