/**
 * File Name session.ts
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
 * Part of : User sessions
 * Purpose : Login, greeting and prompt of one user.
 *
 * A user on the node: login (callsign, and a password over telnet), the
 * greeting, then the command prompt until they leave.
 */
import { Channel } from '../channel';
import { Store, User, Perms, LastLog } from '../store';
import { expand } from '../config';
import { parseCall, normCall } from '../ax25/frame';
import { bus } from '../bus';
import { LoginLimit, LOCKED_OUT, hostOf } from '@na7kr/packet-common/dist/access';
import { runCommand } from './commands';
import { SOFTWARE, VERSION } from '../node';
import type { Node } from '../node';

/** The way a user came in. It decides whether a password is asked and which end of the text conventions is used. */
export type Via = 'ax25' | 'netrom' | 'rose' | 'telnet' | 'web';

/** One user on the node. `sysop` is only ever true after a password. */
export class Session {
  call = '';
  state = 'login';
  readonly started = Date.now();
  lastCmd = Date.now();
  invalid = 0;
  log: LastLog | null = null;
  /** what they are connected out to, if anything */
  remote = '';
  /** a program on a trusted host (the BBS forwarding through the node): its connects pass bytes unchanged */
  program = false;

  /** `from` is shown to others: the port and path, the node, or the address. */
  constructor(readonly node: Node, readonly ch: Channel, readonly via: Via, readonly from: string, public sysop = false) {}

  /** The account, made now if there is none. */
  user(): User { return this.node.store.ensureUser(this.call); }

  /** Where they may connect to: all for a sysop, else the user's own settings over the node's. */
  perms(): Perms {
    const d = this.node.cfg.perms;
    if (this.sysop) return { rf: true, netrom: true, telnetLocal: true, telnetInternet: true };
    const u = this.node.store.getUser(this.call)?.perms ?? {};
    return { rf: u.rf ?? d.rf, netrom: u.netrom ?? d.netrom, telnetLocal: u.telnetLocal ?? d.telnetLocal, telnetInternet: u.telnetInternet ?? d.telnetInternet };
  }

  /** NET/ROM users get node replies prefixed with ALIAS:CALL} and no prompt, as on other nodes */
  get prefix() { return this.via === 'netrom' ? `${this.node.nodeId}} ` : ''; }

  /** One or more lines to the user. */
  say(text: string) { this.ch.writeLine(text); }

  /** What they are doing, for the user list and the console. */
  setState(s: string) { this.state = s; this.ch.setState(s); bus.emit('sessions:changed'); }

  /** The session for the web console. */
  info() {
    return { call: this.call, via: this.via, from: this.from, state: this.state, started: this.started, idle: Date.now() - this.lastCmd, remote: this.remote, sysop: this.sysop, channel: this.ch.id };
  }
}

/** Wrong passwords on telnet, by address. */
const wrong = new LoginLimit();

/**
 * Who is it, and may they come in? `presetCall` = the call is known from the radio, the circuit or the web sign-in.
 * False = hang up.
 */
async function login(s: Session, presetCall?: string): Promise<boolean> {
  const { node, ch } = s;
  const cfg = node.cfg;
  if (presetCall) {
    s.call = normCall(presetCall) || presetCall.toUpperCase();
  } else {
    ch.write(`(${cfg.node.hostName}:uronode-ng) login: `);
    const line = await ch.readLine(180_000);
    if (line === null) return false;
    s.call = normCall(line.trim());
    if (!s.call) { s.say(`${cfg.node.call} - Invalid callsign`); bus.warn('login', `invalid callsign "${line.trim().slice(0, 20)}" from ${s.from}`); return false; }
  }
  if (!parseCall(s.call)) { s.say('Invalid callsign'); return false; }
  const u = node.store.getUser(s.call);
  let authed = false;
  if (u?.lockout) { s.say(`${s.prefix}Sorry, ${s.call} is not allowed on this node.`); bus.warn('login', `${s.call} is locked out (${s.via} ${s.from})`); return false; }
  // a program on a trusted host (the BBS on this machine calling a partner through the node): callsign only, never sysop
  const ip = s.via === 'telnet' ? hostOf(s.from) : '';
  if (s.via === 'telnet' && (cfg.telnet.trustedHosts ?? []).includes(ip)) {
    bus.info('login', `${s.call} logged in from trusted host ${ip} (no password, no sysop rights)`);
    s.program = true;
    return true;
  }
  if (s.via === 'telnet') {
    const need = cfg.telnet.requirePassword || !!u?.password;
    if (need) {
      if (!u?.password) {
        s.say(`*** Password required! If you don't have a password please ask the sysop${cfg.node.email ? ` (${cfg.node.email})` : ''} for one.`);
        bus.warn('login', `${s.call} has no password (telnet ${s.from})`);
        return false;
      }
      const lock = LoginLimit.key(s.from, Store.base(s.call));
      if (wrong.blocked(lock)) { s.say(LOCKED_OUT); return false; }
      ch.write('Password: ');
      ch.echo(false);
      const pw = await ch.readLine(120_000);
      ch.echo(true);
      ch.write('\n');
      if (pw === null) return false;
      // counted before the check, for those that come during it
      const may = !wrong.blocked(lock);
      if (may) wrong.fail(lock);
      if (!may || !await node.store.signIn(s.call, u.password, pw)) {
        await new Promise(r => setTimeout(r, 1500));
        s.say('Invalid or incorrect password...');
        bus.warn('login', `wrong password for ${s.call} from ${s.from}`);
        return false;
      }
      wrong.ok(lock);
      authed = true;
      if (u.mustChange) s.say('*** The sysop set a temporary password: choose your own in the web console (My account).');
    } else if (!cfg.telnet.allowNewUsers && !u) {
      s.say('Sorry, this node only takes known users over telnet.');
      return false;
    }
  }
  // sysop rights only after a password (telnet) or a web sign-in, never on RF / NET/ROM
  if (!s.sysop && s.via === 'telnet' && authed) s.sysop = !!u?.sysop || Store.base(s.call) === Store.base(cfg.node.sysopCall);
  return true;
}

/** One user from login to goodbye. Whatever goes wrong, the session is taken off the list and the channel closed. */
export async function runSession(node: Node, ch: Channel, via: Via, from: string, call?: string, sysop = false): Promise<void> {
  const s = new Session(node, ch, via, from, sysop);
  ch.setState('login');
  if (!(await login(s, call))) { ch.disconnect(); return; }
  ch.call = s.call;
  node.sessions.add(s);
  s.log = node.store.logIn(s.call, via, from);
  // web terminals are counted when the browser signs in
  const statId = via === 'web' ? 0 : node.stats?.login(s.call, via, from) ?? 0;
  bus.info('login', `${s.call} logged in (${via} ${from})${s.sysop ? ' as sysop' : ''}`);
  bus.emit('sessions:changed');
  const cfg = node.cfg;

  try {
    if (via === 'netrom') s.say(`${node.nodeId}} Welcome ${s.call}.`);
    else if (via === 'telnet' || via === 'web') s.say(`\n[${SOFTWARE} v${VERSION}]\nWelcome ${s.call} to the ${cfg.node.hostName} packet shell.`);
    else s.say(`[${SOFTWARE} v${VERSION}] - Welcome to ${node.nodeId}`);
    if (via !== 'netrom') {
      const motd = expand(cfg.node.motd, cfg, s.call).trim();
      if (motd) s.say(motd);
      const last = node.store.lastlog.find(e => e !== s.log && e.call === s.call);
      if (last) s.say(`Last login: ${new Date(last.in).toUTCString().replace(' GMT', 'Z')} via ${last.via}`);
    }

    for (;;) {
      if (ch.closed || node.shuttingDown) break;
      s.setState('idle');
      if (via !== 'netrom') ch.write(expand(cfg.node.prompt, cfg, s.call));
      const idleMs = cfg.limits.idleTimeoutMin > 0 && !s.sysop ? cfg.limits.idleTimeoutMin * 60_000 : 0;
      const line = await ch.readLine(idleMs);
      if (line === null) {
        if (!ch.closed && idleMs) { s.say(`\n${s.prefix}Idle timeout, disconnecting. 73!`); }
        break;
      }
      s.lastCmd = Date.now();
      const text = line.trim();
      if (!text) continue;
      const r = await runCommand(s, text);
      if (r === 'bye') break;
      if (r === 'unknown') {
        if (++s.invalid >= 3) { s.say(`${s.prefix}Too many invalid commands, disconnecting you...`); break; }
        s.say(via === 'netrom' ? `${s.prefix}What?\x07` : via === 'telnet' || via === 'web' ? 'Huh?\x07' : 'Eh?\x07');
      } else s.invalid = 0;
    }
  } catch (e) {
    bus.error('session', `${s.call}: ${(e as Error).stack || e}`);
  } finally {
    node.sessions.delete(s);
    if (s.log) node.store.logOut(s.log);
    if (statId) node.stats?.logout(statId);
    bus.info('login', `${s.call} logged out`);
    bus.emit('sessions:changed');
    if (!ch.closed) {
      await ch.drain(0).catch(() => {});
      ch.disconnect();
    }
  }
}
