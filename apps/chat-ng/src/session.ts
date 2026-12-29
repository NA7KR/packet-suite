/**
 * File Name session.ts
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
 * Part of : User session
 * Purpose : One telnet connection: login, then chatting.
 *
 * A telnet connection: a user (callsign, password unless it comes through a
 * trusted packet node, name the first time) or another chat server's link.
 */
import { Channel } from './channel';
import { ChatServer, ChatEvent, Member, ChatUser, fromWire, toWire } from './chat';
import { Store, User } from './store';
import { acceptLink } from './link';
import { runCommand, usersText } from './commands';
import { bus } from './bus';
import { LoginLimit, LOCKED_OUT, hostOf } from '@na7kr/packet-common/dist/access';

const CALL_RE = /^[A-Z0-9]{1,6}(-\d{1,2})?$/;
const hhmm = (t: number) => { const d = new Date(t); return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')} `; };

/** How BPQ Chat shows chat to a terminal. */
export function formatEvent(e: ChatEvent, flags: User['flags']): string | null {
  const time = flags.showtime ? hhmm(e.ts) : '';
  const c6 = (c: string) => c.slice(0, 6).padEnd(6);
  switch (e.type) {
    case 'text': return flags.shownames
      ? `${time}${c6(e.call)} ${e.name} ${e.to ? '>' : ':'} ${e.text}`
      : `${time}${c6(e.call)} ${e.to ? '>' : ':'} ${e.text}`;
    case 'join': return `${time}${c6(e.call)} : ${e.name} *** Joined Chat, Topic ${e.topic}${flags.bells ? '\x07' : ''}`;
    case 'leave': return `${time}${c6(e.call)} : *** Left`;
    case 'info': return e.text;
    default: return null;
  }
}

/** A telnet user who is in the chat. */
class TelnetMember implements Member {
  readonly kind = 'telnet' as const;
  user: ChatUser | null = null;
  lastSent = Date.now();
  constructor(readonly server: ChatServer, readonly ch: Channel, readonly call: string, readonly from: string) {}
  /** The user as they are stored now. */
  get account() { return this.server.store.ensureUser(this.call); }
  /** Show something that happened, in the form BPQ has. */
  deliver(e: ChatEvent) {
    const t = formatEvent(e, this.account.flags);
    if (t === null || this.ch.closed) return;
    this.lastSent = Date.now();
    this.ch.write(toWire(t).replace(/\r/g, '') + '\n');
  }
  /** The server ends this session; the text goes out before the line drops. */
  close(reason: string) {
    if (reason) this.deliver({ type: 'info', ts: Date.now(), text: reason });
    this.server.leave(this);
    setTimeout(() => this.ch.disconnect(), 500);
  }
}

/** Wrong passwords on telnet, by address. */
const wrong = new LoginLimit();

/**
 * Someone connected: ask the call, then it is another chat server or a user. Only a trusted host (the node) needs no
 * password.
 */
export async function runTelnet(server: ChatServer, ch: Channel, from: string): Promise<void> {
  const ip = hostOf(from);
  const trusted = (server.cfg.telnet.trustedHosts ?? []).includes(ip);
  ch.setState('login');
  ch.write('Callsign : ');
  const first = await ch.readLine(180_000);
  if (first === null) { ch.disconnect(); return; }
  const call = first.trim().toUpperCase();
  if (!CALL_RE.test(call) || !/\d/.test(call)) { ch.writeLine('Invalid callsign'); ch.disconnect(); return; }
  ch.call = call;
  const lock = LoginLimit.key(from, Store.base(call));
  if (!trusted && wrong.blocked(lock)) { ch.writeLine(LOCKED_OUT); ch.disconnect(); return; }

  // another chat server
  const link = server.linkFor(call);
  if (link) {
    if (!trusted) {
      if (!link.password) { bus.warn('link', `${call} tried to link from ${ip}, which is not a trusted host`); ch.disconnect(); return; }
      ch.write('Password : ');
      const pw = await ch.readLine(60_000);
      // not case-sensitive: BPQ Chat upper-cases its whole connect script, password included
      if (pw === null) { ch.disconnect(); return; }
      if (wrong.blocked(lock) || pw.trim().toUpperCase() !== link.password.trim().toUpperCase()) { wrong.fail(lock); bus.warn('link', `wrong link password from ${call} at ${ip}`); ch.disconnect(); return; }
    }
    bus.info('link', `incoming chat link from ${call} (${ip})`);
    ch.setState('link');
    await acceptLink(server, link, ch);
    return;
  }

  // a user
  const base = Store.base(call);
  let u = server.store.getUser(base);
  if (u?.lockout) { ch.writeLine(`Sorry, ${base} is not allowed on this chat server.`); bus.warn('login', `${base} is locked out (${ip})`); ch.disconnect(); return; }
  if (!trusted) {
    if (!u?.password) {
      ch.writeLine(`*** Password required. If you don't have one please ask the sysop (${server.sysop}), or come in through the node.`);
      bus.warn('login', `${base} has no password (telnet ${ip})`);
      ch.disconnect(); return;
    }
    ch.write('Password : ');
    ch.echo(false);
    const pw = await ch.readLine(120_000);
    ch.echo(true);
    ch.write('\n');
    if (pw === null) { ch.disconnect(); return; }
    // counted before the check, for those that come during it
    const may = !wrong.blocked(lock);
    if (may) wrong.fail(lock);
    if (!may || !await server.store.signIn(base, u.password, pw)) {
      await new Promise(r => setTimeout(r, 1500));
      ch.writeLine('Invalid password');
      bus.warn('login', `wrong password for ${base} from ${ip}`);
      ch.disconnect(); return;
    }
    wrong.ok(lock);
    if (u.mustChange) ch.writeLine('*** The sysop set a temporary password: choose your own on the web page (My account).');
  }
  await runMember(server, ch, base, `${trusted ? 'node' : 'telnet'} ${ip}`);
}

/**
 * A user's chat session once we know who they are: telnet after the login above, or the web console's Terminal
 * (signed in already). Same welcome, commands and text as telnet.
 */
export async function runMember(server: ChatServer, ch: Channel, base: string, from: string): Promise<void> {
  const call = ch.call || base;
  const u = server.store.ensureUser(base);
  if (!u.name) {
    ch.write('Please enter your Name\n>\n');
    const name = await ch.readLine(180_000);
    if (name === null) { ch.disconnect(); return; }
    server.store.updateUser(base, { name: fromWire(name).trim().split(/\s+/)[0]?.slice(0, 17) || base });
  }

  const m = new TelnetMember(server, ch, base, from);
  ch.setState('chat');
  for (const l of server.welcome(base).split('\n')) m.deliver({ type: 'info', ts: Date.now(), text: l });
  const ok = server.join(m);
  if (ok !== true) { m.deliver({ type: 'info', ts: Date.now(), text: ok }); setTimeout(() => ch.disconnect(), 1000); return; }
  for (const l of usersText(server)) m.deliver({ type: 'info', ts: Date.now(), text: l });

  try {
    for (;;) {
      const raw = await ch.readLine();
      if (raw === null) break;
      if (m.user === null) break; // closed by the server (idle, signed in elsewhere)
      const line = fromWire(raw);
      if (!line.trim()) continue;
      if (line.startsWith('*RTL') && line.length < 6) { bus.warn('chat', `${call} tried to start the node protocol but is not a link`); break; }
      if (line.startsWith('/')) {
        const r = runCommand(server, m, line);
        if (r !== 'ok') { await ch.drain(0); break; }
      } else server.say(m, line);
    }
  } catch (e) {
    bus.error('chat', `${base}: ${(e as Error).stack || e}`);
  } finally {
    server.leave(m);
    if (!ch.closed) setTimeout(() => ch.disconnect(), 300);
  }
}
