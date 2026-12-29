/**
 * File Name session.ts
 * NA7KR Packet Suite - FBB-NG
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
 * Part of : BBS session
 * Purpose : One connection from the greeting to the hang-up, with every command.
 *
 * One user (or MBL-style BBS) connected to the BBS: login, then the FBB
 * command set. FBB-protocol BBSs are handed to the forwarder after their SID.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { Bbs, badAt, baseCall, isCallsign, originBbs, SOFTWARE, VERSION, wireText } from '../core';
import type { Channel } from '../channel';
import { Store, User, Message, MsgType } from '../db';
import { bus } from '../bus';
import { checkPassword, hashPassword, LoginLimit, LOCKED_OUT, hostOf } from '@na7kr/packet-common/dist/access';
import { LIST_HEADER, listLine, readHeader, fmtAge, fullDate } from './format';
import { yappReceive, yappSend } from './yapp';
import { HELP, helpFor } from './help';
import { answerForward, buildCompressed, mblSend } from '../forward/fbb';
import { verdict, makeChallenge, checkAnswer, runProgram } from './access';
import { locatorToLatLon, passes, track, type SatRow } from '../satellites';

const CTRL_Z = '\x1a';

/** Wrong passwords on telnet, by address. */
const wrong = new LoginLimit();

/** Every connection starts here, whichever way it came in. The channel is always closed at the end. */
export async function runInbound(bbs: Bbs, ch: Channel) {
  if (bbs.closing) {
    ch.writeLine(`*** ${bbs.call} BBS is shutting down. Please try again in a few minutes. 73!`);
    setTimeout(() => ch.disconnect(), 500);
    return;
  }
  bbs.addChannel(ch);
  const s = new Session(bbs, ch);
  try {
    await s.run();
  } catch (e) {
    bus.error('session', `${ch.call || '?'}: ${(e as Error).stack || e}`);
  } finally {
    if (!ch.closed) ch.disconnect();
  }
}

/** One connected user or BBS. */
class Session {
  user!: User;
  sysop = false;
  isBbs = false;
  cwd = '';
  private connId = 0;
  /** connection filter results */
  private readOnly = false;
  private holdMine = false;
  /** logged in with their own password (telnet), so a filter password is not asked again */
  private ownPassword = false;

  constructor(private bbs: Bbs, private ch: Channel) {}

  /** The database. */
  private get store() { return this.bbs.store; }
  /** The settings of now; they can change while someone is connected. */
  private get cfg() { return this.bbs.cfg; }
  /** One line to the user. */
  private w(s = '') { this.ch.writeLine(s); }
  /** How long to wait for a line before hanging up, in ms. */
  private idle() { return this.cfg.limits.idleTimeoutMin * 60_000; }

  /** The whole visit: who is it, may they come in, the greeting, then one command at a time. */
  async run() {
    const ch = this.ch;
    if (this.bbs.channels.size > this.cfg.limits.maxChannels) {
      this.w('Sorry, all channels are busy. Please try later.');
      return;
    }

    // ---------------- identify
    if (ch.kind === 'telnet') {
      if (!(await this.telnetLogin())) return;
    } else {
      const call = baseCall(ch.call);
      if (!isCallsign(call)) { this.w('Invalid callsign.'); return; }
      this.user = this.store.ensureUser(call).user;
      // the web Terminal page: the user already signed in to the web page with their password
      if (ch.kind === 'local') this.sysop = !!this.user.is_sysop;
    }
    const isNew = this.user.logins === 0;
    if (!(await this.connectFilter(isNew))) return;
    if (this.user.excluded) {
      this.w(`Sorry ${this.user.call}, access to this BBS is not allowed.`);
      bus.warn('session', `${this.user.call} excluded, disconnected`);
      return;
    }
    // the full call first (K7EK-6 JNOS and K7EK BPQ are different partners), then the base call
    const partner = this.bbs.partner(ch.call || this.user.call);
    // The sysop is a person, even when their BBS (say BPQ32 as K7EK) is a partner with the same callsign or a BBS
    // flag was ticked on their call: they get the normal greeting and prompt. A partner that is not the sysop's
    // call is a BBS from the start; the sysop's own call becomes one when its SID arrives (below).
    this.isBbs = this.user.is_sysop ? false : (!!this.user.is_bbs || !!partner);
    this.connId = this.store.logConnect(this.user.call, ch.port, this.isBbs ? 'bbs' : 'user');
    ch.once('closed', () => this.store.endConnect(this.connId));
    // users, not partner BBSs (forwarding sessions); the web terminal is counted when the browser signs in
    if (!this.isBbs && ch.kind !== 'local') {
      const sid = this.bbs.stats?.login(this.user.call, ch.kind, ch.port) ?? 0;
      if (sid) ch.once('closed', () => this.bbs.stats?.logout(sid));
    }
    this.store.updateUser(this.user.call, { last_login: Date.now(), logins: this.user.logins + 1 });
    bus.info('session', `${ch.call} connected on ${ch.port}${this.sysop ? ' (sysop)' : ''}`);

    // ---------------- greeting: SID first, as FBB does, so BBSs know who we are
    this.w(this.bbs.sid());
    if (!this.isBbs) {
      this.w(this.bbs.expand(this.cfg.bbs.welcome, this.user.call, this.user.name));
      if (isNew) this.w(this.bbs.expand(this.cfg.bbs.newUserText, this.user.call, this.user.name));
      this.mailNotice();
    }
    ch.setState('BBS');

    // ---------------- command loop
    for (;;) {
      this.prompt();
      const line = await ch.readLine(this.idle());
      if (line === null) {
        if (!ch.closed) { this.w('*** Timeout, disconnecting.'); }
        return;
      }
      const cmd = line.trim();
      if (!cmd) continue;

      // a BBS announcing itself
      if (/^\[[^\]]+-[^\]]*\$\]$/.test(cmd) || /^\[[A-Z0-9]+-[^\]]+\]$/i.test(cmd)) {
        const flags = cmd.slice(1, -1).split('-').pop()!.toUpperCase();
        // a BBS that wants FBB forwarding but isn't a partner here: say so plainly (both logs) and hang up,
        // instead of a bare ">" that both sides then wait on
        if (flags.includes('F') && !partner) {
          // plain ASCII on the link (no arrows), and no ">" a BBS could take for a prompt
          this.w(`*** ${ch.call || this.user.call} is not a forwarding partner of ${this.bbs.call}. The sysop adds it under Forwarding, Add partner.`);
          bus.warn('forward', `${ch.call || this.user.call} sent a BBS SID ${cmd} but is not a forwarding partner here: add it under Forwarding → Add partner (disconnected)`);
          return;
        }
        // the sysop's own callsign used by their BBS (it greeted as a person until now)
        if (!this.isBbs && partner) this.isBbs = true;
        if (!this.isBbs) { this.w('Your SID is ignored: you are not registered as a BBS here.'); bus.warn('forward', `${this.user.call} sent a BBS SID ${cmd} but is not a partner or a BBS user`); continue; }
        bus.info('forward', `${this.user.call} identified as BBS ${cmd}`);
        if (flags.includes('F') && partner && partner.protocol !== 'mbl') {
          ch.setState(`forward ${this.user.call}`);
          await answerForward(this.bbs, ch, partner, flags);
          return;
        }
        // MBL/RLI style: they will send S commands; terse mode from here on
        continue;
      }

      // an MBL/RLI BBS (JNOS) has sent us its mail and asks for ours: reverse forwarding
      if (this.isBbs && partner && /^F>\s*$/i.test(cmd)) {
        ch.setState(`forward ${this.user.call} reverse`);
        await mblSend(this.bbs, ch, partner, true);
        return;
      }

      try {
        const go = await this.dispatch(cmd);
        if (go === false) return;
      } catch (e) {
        this.w(`*** Error: ${(e as Error).message}`);
        bus.error('session', `${this.user.call} "${cmd}": ${(e as Error).stack}`);
      }
      if (ch.closed) return;
      this.user = this.store.getUser(this.user.call) ?? this.user;
    }
  }

  /** The prompt. A BBS gets a bare ">", which is what forwarding programs wait for. */
  private prompt() {
    if (this.isBbs) { this.w('>'); return; }
    const p = this.ch.state.startsWith('files') ? `${this.bbs.call} files /${this.cwd}>` : `(${this.store.nextNumber() - 1}) ${this.bbs.call} BBS >`;
    this.w(this.user.expert ? '>' : p);
  }

  // ------------------------------------------------------------------ login

  /** Ask something and wait for the answer; null = they are gone or said nothing. */
  private async ask(q: string, timeout = 120_000) {
    this.ch.write(q);
    // packet terminals send whole lines, so the question gets its own line there; telnet and the web Terminal page
    // show the answer right after the question ("Subject : my title")
    if (this.ch.kind === 'ax25') this.ch.write('\n');
    return this.ch.readLine(timeout);
  }

  /** Sign in on telnet: three tries. Trusted nodes need only a callsign, but never get sysop rights that way. */
  private async telnetLogin(): Promise<boolean> {
    const ch = this.ch;
    this.w(`${SOFTWARE} ${VERSION} - ${this.bbs.call} BBS, ${this.cfg.bbs.qth}`);
    for (let tries = 0; tries < 3; tries++) {
      const c = (await this.ask('Callsign : ', 60_000))?.trim().toUpperCase();
      if (c === null || c === undefined) return false;
      if (!isCallsign(c)) { this.w('That is not a valid callsign.'); continue; }
      const call = baseCall(c);
      const existing = this.store.getUser(call);
      const partner = this.bbs.partner(c);
      // a packet node we trust (its users came in on RF / NET/ROM): callsign only, like an RF login, never sysop.
      // Partner BBSs too (a BBS forwarding to us through the node), unless their partner entry has a password.
      const from = hostOf((ch as any).remote ?? '');
      if (!partner?.password && (this.cfg.telnet.trustedHosts ?? []).includes(from)) {
        ch.call = c;
        // they are on AX.25 / NET/ROM behind the node, which passes bytes straight through: CR ends lines
        ch.eol = '\r';
        this.user = this.store.ensureUser(call).user;
        this.sysop = false;
        bus.info('telnet', `${call} logged in through the node at ${from} (no password, no sysop rights)`);
        return true;
      }
      const stored = existing?.password || '';
      const acct = this.store.shared?.get(call);
      if (acct && !stored && !partner && (acct.password || !acct.apps.includes('bbs'))) {
        this.w(acct.apps.includes('bbs') ? 'Your account has no password yet. Please ask the sysop.' : 'Your account does not include this BBS. Please ask the sysop.');
        bus.warn('telnet', `${call}: shared account without the BBS, telnet login refused`);
        return false;
      }
      if (stored || partner?.password) {
        const lock = LoginLimit.key((ch as any).remote ?? '', call);
        if (wrong.blocked(lock)) { this.w(LOCKED_OUT); return false; }
        ch.echo(false);
        const pw = await this.ask('Password : ', 60_000);
        ch.echo(true);
        this.w('');
        if (pw === null) return false;
        // asked again: others may have tried from there in the meantime. Counted before the check, for those that come during it
        const may = !wrong.blocked(lock);
        if (may) wrong.fail(lock);
        const ok = may && ((stored && await this.store.signIn(call, stored, pw.trim())) || (partner?.password && pw.trim() === partner.password));
        if (!ok) {
          bus.warn('telnet', `bad password for ${call} from ${(ch as any).remote ?? ''}`);
          await new Promise(r => setTimeout(r, 2000));
          this.w('Invalid password.');
          continue;
        }
        wrong.ok(lock);
        ch.call = c;
        this.user = this.store.ensureUser(call).user;
        this.sysop = !!this.user.is_sysop;
        this.ownPassword = true;
        if (this.user.must_change && !partner) {
          // a temporary password from the sysop: choose your own now
          this.w('You signed in with a temporary password. Please choose your own now.');
          for (;;) {
            ch.echo(false);
            const p1 = await this.ask('New password : ', 120_000);
            const p2 = p1 !== null ? await this.ask('\nRepeat password : ', 120_000) : null;
            ch.echo(true);
            this.w('');
            if (p1 === null || p2 === null) return false;
            if (p1.trim().length >= 6 && p1.trim() === p2.trim() && !await checkPassword(stored, p1.trim())) {
              this.store.updateUser(call, { password: await hashPassword(p1.trim()), must_change: 0 });
              this.w('Password changed.');
              break;
            }
            this.w('Passwords must match, be at least 6 characters, and differ from the temporary one.');
          }
        }
        return true;
      }
      if (!this.cfg.telnet.allowNewUsers) {
        this.w('Telnet access needs a password set by the sysop. Please connect on RF or ask the sysop.');
        return false;
      }
      // known from the radio, or with mail waiting: whoever types this callsign here first must not get that mail
      if (existing || partner || this.store.listMessages({ mineFor: call, limit: 1 }).length) {
        this.w(`${call} is known here but has no password yet. Please ask the sysop for one, or connect on the radio.`);
        bus.warn('telnet', `${call} has no password yet; telnet login from ${from} refused (Users: set one)`);
        return false;
      }
      this.w(`Welcome ${call}. Telnet logins need a password; please choose one now.`);
      ch.echo(false);
      const p1 = await this.ask('New password : ', 120_000);
      const p2 = p1 !== null ? await this.ask('\nRepeat password : ', 120_000) : null;
      ch.echo(true);
      this.w('');
      if (p1 === null || p2 === null) return false;
      if (p1.trim().length < 6 || p1.trim() !== p2.trim()) { this.w('Passwords must match and be at least 6 characters.'); continue; }
      ch.call = c;
      this.user = this.store.ensureUser(call).user;
      this.store.updateUser(call, { password: await hashPassword(p1.trim()) });
      this.ownPassword = true;
      return true;
    }
    return false;
  }

  /** Tell about new mail and new bulletins after the greeting. */
  private mailNotice() {
    const mine = this.store.listMessages({ mineFor: this.user.call, status: ['N'], type: 'P' });
    if (mine.length) this.w(`You have ${mine.length} new message${mine.length > 1 ? 's' : ''}: ${mine.map(m => m.num).reverse().join(' ')}`);
    const fresh = this.store.listMessages({ since: this.user.last_listed, type: 'B', excludeStatus: ['K', 'H', 'A'], limit: 1000 });
    if (fresh.length && this.user.last_listed) this.w(`${fresh.length} new bulletin${fresh.length > 1 ? 's' : ''} since your last L.`);
  }

  // ------------------------------------------------------------------ paging

  /** Many lines with a pause per page. False = the user stopped it. */
  private async out(lines: string[]): Promise<boolean> {
    const n = this.isBbs ? 0 : this.user.page_lines;
    let count = 0;
    for (let i = 0; i < lines.length; i++) {
      this.w(lines[i]);
      if (n > 0 && ++count >= n && i < lines.length - 1) {
        count = 0;
        this.ch.write('<CR>=Continue, A=Abort > \n');
        const r = await this.ch.readLine(this.idle());
        if (r === null || /^a/i.test(r.trim())) return false;
      }
      if (i % 20 === 19) await this.ch.drain(4096);
    }
    return true;
  }

  // ------------------------------------------------------------------ dispatch

  /**
   * One command line. The order matters: the satellite letters and the file server come first, and the read-only
   * check comes before anything that changes something. False = the visit is over.
   */
  private async dispatch(line: string): Promise<boolean | void> {
    const [word0, ...rest] = line.split(/\s+/);
    const word = word0.toUpperCase();
    const args = rest;
    const arg = rest.join(' ');

    // FBB's satellite menu lives in the server (files) menu: T track, P parameters, C characteristics
    if (this.ch.state.startsWith('files') && (word === 'T' || word === 'P' || word === 'C')) return this.satCmd(word, args);
    if (word === 'SAT') return this.satCmd(/^[TPC]$/i.test(args[0] ?? '') ? args[0].toUpperCase() : 'T', /^[TPC]$/i.test(args[0] ?? '') ? args.slice(1) : args);

    // a read-only connection (connection filter) may not send, kill or upload
    if (this.readOnly && (/^S[PBTRC]?$/.test(word) || word === 'K' || word === 'KM' || word === 'KILL' || word === 'U' || word === 'YU')) {
      this.w('Sorry, you have read-only access to this BBS.');
      return;
    }

    // file server mode reuses the main loop
    if (this.ch.state.startsWith('files')) {
      const handled = await this.fileCommand(word, args);
      if (handled) return;
    }

    if (word === 'B' || word === 'BYE' || word === 'Q' || word === 'QUIT' || word === 'EXIT') {
      this.w(`73 de ${this.bbs.call}. Bye ${this.user.name || this.user.call}.`);
      this.ch.disconnect();
      return false;
    }
    if (word === 'H' || word === '?' || word === 'HELP') return this.help(arg);
    if (word === 'SYS') return this.sysChallenge();
    if (word === 'X') {
      const e = this.user.expert ? 0 : 1;
      this.store.updateUser(this.user.call, { expert: e });
      this.w(`Expert mode ${e ? 'on' : 'off'}.`);
      return;
    }
    if (word === 'V' && !args.length) return this.version();
    if (word === 'I') return this.info(args);
    if (word === 'IH' || word === 'IZ' || word === 'IN') return this.wpSearch(word, args);
    if (word === 'J' || word === 'JK' || word === 'JH' || word === 'JA' || word === 'JB') return this.heard(word);
    if (word === 'O' || word.startsWith('O') && word.length === 2) return this.options(word, args);
    if (word === 'NP') return this.changePassword();
    if (word === 'N' || word === 'NH' || word === 'NQ' || word === 'NZ' || word === 'NL' || word === 'NE') return this.setInfo(word, arg);
    if (word === 'T' || word === 'PAGE') return this.talk(arg);
    if (word === 'C' || word === 'CONF') return this.conference();
    if (word === 'F') { this.ch.setState('files'); this.w('File server. W or DIR to list, CD dir, D file, YD file, U file, YU file, T satellites, B or F to leave.'); return; }
    if (word === 'W' || word === 'DIR') return this.fileCommand(word, args);
    if (word === 'D' || word === 'U' || word === 'YD' || word === 'YU' || word === 'CD') return this.fileCommand(word, args);
    if (word === 'STAT' || word === 'STATS') return this.stats();
    if (word === 'WHO' || word === 'P') return this.who();

    if (word.startsWith('L')) return this.list(word, args);
    if (word === 'RC') return this.readCompressed(args);
    if (word === 'R' || word === 'RM' || word === 'RN' || word === 'V' || word === 'READ') return this.read(word, args);
    if (word === 'K' || word === 'KM' || word === 'KILL') return this.kill(word, args);
    if (word.startsWith('S') && /^S[PBTRC]?$/.test(word)) return this.send(word, line);

    // sysop commands
    if (this.sysop) {
      if (word === 'HOLD') return this.sysStatus(args, 'H');
      if (word === 'REL' || word === 'RELEASE') return this.sysStatus(args, 'release');
      if (word === 'UNKILL' || word === 'UK') return this.sysStatus(args, 'unkill');
      if (word === 'FWD') { this.bbs.forwardNow(args[0]?.toUpperCase()); this.w(`Forwarding started${args[0] ? ' to ' + args[0].toUpperCase() : ''}.`); return; }
      if (word === 'EU') return this.editUser(args);
      if (word === 'EPUR' || word === 'PURGE') { bus.emit('housekeeping:run'); this.w('Housekeeping started.'); return; }
      if (word === 'DISC') { const c = [...this.bbs.channels].find(x => String(x.id) === args[0]); if (c) { c.disconnect(); this.w('Disconnected.'); } else this.w('No such channel.'); return; }
    }

    this.w(`Unknown command "${word}". Type H for help.`);
  }

  // ------------------------------------------------------------------ help / info

  /** H, or H with a topic. */
  private async help(arg: string) {
    if (arg) { await this.out(helpFor(arg.toUpperCase(), this.sysop)); return; }
    await this.out(HELP(this.sysop));
  }

  /** V without a number. */
  private version() {
    this.w(`${SOFTWARE} ${VERSION} (rebuild of F6FBB's FBB BBS) running on Node ${process.version}, ${process.platform}.`);
    this.w(`Forward protocols: FBB B1F compressed, FBB B0, FBB ascii, MBL/RLI. SID ${this.bbs.sid()}`);
  }

  /** I: about this BBS, or I <call>: about a station. */
  private async info(args: string[]) {
    if (args[0]) {
      const call = args[0].toUpperCase();
      const wp = this.store.wpGet(call);
      const u = this.store.getUser(call);
      if (!wp && !u) { this.w(`${call} is not known here.`); return; }
      this.w(`${call}: ${wp?.name || u?.name || '?'}  Home BBS: ${wp?.home_bbs || u?.home_bbs || '?'}`);
      this.w(`  QTH: ${wp?.qth || u?.qth || '?'}  Zip: ${wp?.zip || u?.zip || '?'}${wp ? '  (WP ' + fullDate(wp.updated) + ')' : ''}`);
      if (u?.last_login) this.w(`  Last connected here: ${fullDate(u.last_login)}`);
      return;
    }
    const b = this.cfg.bbs;
    await this.out([
      `${this.bbs.call} BBS - ${b.qth} (${b.locator})`,
      `Hierarchical address: ${this.bbs.hierarchy}`,
      `Sysop: ${b.sysopName} ${b.sysopCall}`,
      `Software: ${SOFTWARE} ${VERSION}`,
      `Up ${fmtAge(Date.now() - this.bbs.startedAt)}, ${this.bbs.channels.size} connected, last message #${this.store.nextNumber() - 1}`,
      `Forwarding with: ${this.cfg.forwarding.partners.filter(p => p.enabled).map(p => p.call).join(' ') || 'none'}`,
    ]);
  }

  /** IH / IZ / IN: search the white pages by home BBS, zip or name. */
  private async wpSearch(word: string, args: string[]) {
    if (!args[0]) { this.w(`Usage: ${word} <pattern>`); return; }
    const all = this.store.wpSearch(args[0]);
    const key = word === 'IH' ? 'home_bbs' : word === 'IZ' ? 'zip' : 'name';
    const re = new RegExp('^' + args[0].toUpperCase().replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*') + '$');
    const rows = (word === 'IZ'
      ? (this.store.db.prepare(`SELECT * FROM wp WHERE zip LIKE ? ORDER BY call LIMIT 200`).all(args[0].replace(/\*/g, '%')) as any[])
      : all.filter(e => re.test(String((e as any)[key]).toUpperCase().split('.')[0]) || re.test(String((e as any)[key]).toUpperCase())));
    if (!rows.length) { this.w('Nothing found.'); return; }
    await this.out(rows.map(e => `${e.call.padEnd(9)} ${String(e.name).padEnd(12)} ${String(e.zip).padEnd(8)} ${e.home_bbs}`));
  }

  /** The J commands: stations heard, and the last connections. */
  private async heard(word: string) {
    if (word === 'JH') {
      const h = this.store.heardList(30);
      if (!h.length) { this.w('No stations heard.'); return; }
      await this.out(['Call      Port        Last heard      Frames', ...h.map(x => `${x.call.padEnd(9)} ${x.port.padEnd(11)} ${fullDate(x.last)}  ${x.count}`)]);
      return;
    }
    const kind = word === 'JB' ? 'bbs' : word === 'JA' ? undefined : 'user';
    const rows = this.store.lastConnects(25, kind);
    await this.out(['Call      Port        Connected       Duration', ...rows.map(r =>
      `${r.call.padEnd(9)} ${r.port.padEnd(11)} ${fullDate(r.start)}  ${r.end ? fmtAge(r.end - r.start) : 'now'}`)]);
  }

  /** Who is connected now. */
  private who() {
    this.w('Ch  Call       Port         Since   Doing');
    for (const c of this.bbs.channels) {
      this.w(`${String(c.id).padEnd(3)} ${c.call.padEnd(10)} ${c.port.padEnd(12)} ${fmtAge(Date.now() - c.started).padEnd(7)} ${c.state}`);
    }
  }

  /** STAT: how many messages and users. */
  private stats() {
    const c = this.store.countMessages();
    const sum = (pre: string) => Object.entries(c).filter(([k]) => k.startsWith(pre)).reduce((a, [, v]) => a + v, 0);
    this.w(`Messages: ${sum('P')} private, ${sum('B')} bulletins, ${sum('T')} NTS. Killed: ${(c.PK ?? 0) + (c.BK ?? 0) + (c.TK ?? 0)}`);
    this.w(`Users: ${this.store.listUsers().length}. Connected now: ${this.bbs.channels.size}.`);
  }

  /** The O commands: a user's own settings. */
  private options(word: string, args: string[]) {
    const u = this.user;
    if (word === 'O') {
      this.w(`Options: OP ${u.page_lines} (lines per page, 0=off)  OH ${u.show_headers ? 'on' : 'off'} (show R: lines)  X ${u.expert ? 'on' : 'off'} (expert)  OL ${u.lang}`);
      return;
    }
    if (word === 'OP') {
      const n = Math.max(0, Math.min(200, parseInt(args[0] ?? '0', 10) || 0));
      this.store.updateUser(u.call, { page_lines: n });
      this.w(n ? `Paging every ${n} lines.` : 'Paging off.');
      return;
    }
    if (word === 'OH') {
      const v = u.show_headers ? 0 : 1;
      this.store.updateUser(u.call, { show_headers: v });
      this.w(`R: header lines ${v ? 'shown' : 'hidden'} when reading.`);
      return;
    }
    if (word === 'OL') { this.w('Only English (EN) is available.'); return; }
    this.w('Unknown option. O lists them.');
  }

  /** NP: change your own password (as on LinFBB). Clears a temporary password from the sysop. */
  private async changePassword() {
    const u = this.store.getUser(this.user.call)!;
    this.ch.echo(false);
    try {
      if (u.password) {
        const old = await this.ask('Current password : ', 120_000);
        this.w('');
        if (old === null) return;
        if (!await checkPassword(u.password, old.trim())) { this.w('That is not your password.'); return; }
      }
      const p1 = await this.ask('New password : ', 120_000);
      const p2 = p1 !== null ? await this.ask('\nRepeat password : ', 120_000) : null;
      this.w('');
      if (p1 === null || p2 === null) return;
      if (p1.trim().length < 6 || p1.trim() !== p2.trim()) { this.w('Passwords must match and be at least 6 characters. Not changed.'); return; }
      this.store.updateUser(u.call, { password: await hashPassword(p1.trim()), must_change: 0 });
      this.w('Password changed.');
    } finally { this.ch.echo(true); }
  }

  /**
   * The N commands: name, home BBS, QTH, zip, locator. What is entered here also goes into the white pages and out in
   * the WP updates.
   */
  private setInfo(word: string, arg: string) {
    const u = this.user;
    if (!arg) {
      this.w(`Name: ${u.name || '?'}  Home BBS (NH): ${u.home_bbs || '?'}  QTH (NQ): ${u.qth || '?'}  Zip (NZ): ${u.zip || '?'}  Locator (NL): ${u.locator || '?'}`);
      return;
    }
    const v = arg.trim().slice(0, 40);
    const f: Partial<User> = {};
    if (word === 'N') f.name = v.split(/\s+/)[0].slice(0, 12);
    if (word === 'NH') {
      const h = v.toUpperCase().split(/\s+/)[0];
      if (!/^[A-Z0-9]+[0-9][A-Z0-9]*(\.[#A-Z0-9]+)*$/.test(h)) { this.w('Give the home BBS as a callsign or full hierarchical address, e.g. NA7KR.#WOR.OR.USA.NOAM'); return; }
      f.home_bbs = h;
    }
    if (word === 'NQ') f.qth = v;
    if (word === 'NZ') f.zip = v.toUpperCase().split(/\s+/)[0].slice(0, 10);
    if (word === 'NL') f.locator = v.split(/\s+/)[0].slice(0, 6);
    this.store.updateUser(u.call, f);
    const nu = { ...u, ...f };
    if (this.cfg.wp.enabled) {
      this.store.wpUpdate({ call: u.call, name: nu.name, home_bbs: nu.home_bbs || this.bbs.hierarchy, qth: nu.qth, zip: nu.zip }, 'U');
    }
    this.w('Updated.');
  }

  // ------------------------------------------------------------------ connection filter (FBB C_FILTER)

  /** The connection filter: first the external program if there is one, then the list. False = hang up. */
  private async connectFilter(isNew: boolean): Promise<boolean> {
    const cf = this.cfg.connectFilter;
    // the web Terminal page (signed in already) and forwarding partners are never filtered
    if (!cf || this.ch.kind === 'local' || this.bbs.partner(this.user.call)) return true;
    const call = this.user.call;

    if (cf.program) {
      let level = 0, input = '';
      for (;;) {
        const r = runProgram(cf.program, this.bbs.conf.dataDir, [this.ch.call || call, String(level), '0', isNew ? '1' : '0', '0', this.ch.port], input);
        if (r.out) this.ch.write(r.out.replace(/\r\n?/g, '\n'));
        if (r.code === -1) { bus.warn('filter', `C_FILTER program ${cf.program} could not be run; skipped`); break; }
        if (r.code === 0) break;
        if (r.code === 1 && level < 5) {
          const l = await this.ch.readLine(120_000);
          if (l === null) return false;
          input = l + '\n'; level++;
          continue;
        }
        if (r.code === 3) { this.readOnly = true; break; }
        if (r.code === 4) { this.holdMine = true; break; }
        bus.warn('filter', `${call} refused by the C_FILTER program (code ${r.code})`);
        return false;
      }
    }

    const { v, entry } = verdict(cf, call, this.ownPassword);
    if (v === 'deny') {
      this.w(`Sorry ${call}, this BBS is not open to you. Please contact the sysop.`);
      bus.warn('filter', `${call} refused by the connection filter (${cf.mode})`);
      return false;
    }
    if (v === 'readonly') {
      this.readOnly = true;
      this.w('You have read-only access: you can list and read, but not send messages.');
      bus.info('filter', `${call} connected read-only`);
    }
    if (v === 'challenge') {
      const pw = entry?.password ?? '';
      if (!pw) { this.w('Sorry, no password is set for you here. Please contact the sysop.'); bus.warn('filter', `${call}: listed with a password but none set`); return false; }
      for (let tries = 0; tries < 2; tries++) {
        const c = makeChallenge(this.bbs.call, pw);
        this.w(c.line);
        const a = await this.ch.readLine(120_000);
        if (a === null) return false;
        if (checkAnswer(a, pw, c)) { bus.info('filter', `${call} answered the connection password`); return true; }
        await new Promise(r => setTimeout(r, 1500));
        this.w('Wrong answer.');
      }
      bus.warn('filter', `${call} failed the connection password`);
      return false;
    }
    return true;
  }

  // ------------------------------------------------------------------ satellites (FBB F → T menu)

  /** The satellite pages: list, passes (T), elements (P), notes (C). */
  private async satCmd(what: string, args: string[]) {
    const sats = this.bbs.satellites;
    if (!sats || !this.cfg.satellites.enabled) { this.w('The satellite server is not available.'); return; }
    const list = sats.list();
    const q = args.filter(a => !/^FULL$/i.test(a)).join(' ');
    const full = args.some(a => /^FULL$/i.test(a));
    // in the file server menu the letters are FBB's (T, P, C); at the main prompt it is SAT, SAT P, SAT C
    const cmd = this.ch.state.startsWith('files') ? { t: 'T', p: 'P', c: 'C' } : { t: 'SAT', p: 'SAT P', c: 'SAT C' };
    if (!q) {
      if (!list.length) { this.w('No satellite elements yet. They come from AMSAT/KEPS bulletins and (if set) from the internet daily.'); return; }
      const day = 86400_000;
      await this.out([
        `Satellites (${list.length}). ${cmd.t} <n|name> next passes, ${cmd.t} <n> FULL minute by minute, ${cmd.p} <n> elements, ${cmd.c} <n> notes:`,
        ...list.map((r, i) => `${String(i + 1).padStart(3)} ${r.name.slice(0, 24).padEnd(24)} ${String(r.catnr).padStart(5)}  elements ${Math.max(0, Math.round((Date.now() - r.epoch) / day))}d old${r.notes ? '  *' : ''}`),
      ]);
      return;
    }
    const r = sats.find(q);
    if (!r) { this.w(`No satellite "${q}". ${cmd.t} alone lists them.`); return; }
    if (what === 'P') {
      this.w(`${r.name}  (catalogue ${r.catnr}, elements of ${new Date(r.epoch).toISOString().slice(0, 16).replace('T', ' ')}Z, from ${r.source})`);
      this.w(r.line1); this.w(r.line2);
      return;
    }
    if (what === 'C') {
      const mm = Number(r.line2.slice(52, 63)), inc = Number(r.line2.slice(8, 16)), ecc = Number('0.' + r.line2.slice(26, 33).trim());
      this.w(`${r.name}  catalogue ${r.catnr}  inclination ${inc.toFixed(1)}°  period ${(1440 / mm).toFixed(1)} min  eccentricity ${ecc.toFixed(4)}`);
      for (const l of (r.notes || 'No notes for this satellite.').split('\n')) this.w(l);
      return;
    }
    // T: passes over the user's locator (NL), else the BBS's
    const loc = this.user.locator || this.cfg.bbs.locator;
    const ll = locatorToLatLon(loc);
    if (!ll) { this.w(`Set your locator first (NL CN84LV), then try again.`); return; }
    const now = Date.now();
    const ps = passes(r as SatRow, ll.lat, ll.lon, now, full ? 36 : 24, this.cfg.satellites.minElevation, full ? 1 : 10);
    const hm = (t: number) => new Date(t).toISOString().slice(11, 19);
    const dm = (t: number) => new Date(t).toISOString().slice(5, 10).split('-').reverse().join('/');
    const az = (a: number) => String(Math.round((a + 360) % 360)).padStart(3);
    if (!ps.length) { this.w(`${r.name}: no pass above ${this.cfg.satellites.minElevation}° over ${loc.toUpperCase()} in the next ${full ? 36 : 24} hours.`); return; }
    if (full) {
      const p = ps[0];
      const rows = track(r as SatRow, ll.lat, ll.lon, Math.floor(p.aos / 60_000) * 60_000, p.los + 60_000, 60);
      await this.out([
        `${r.name} over ${loc.toUpperCase()}, pass of ${dm(p.aos)} (UTC):`,
        ' Time      Az  El  Range km   Lat   Lon  Alt km',
        ...rows.filter(x => x.el >= -1).map(x => ` ${hm(x.t).slice(0, 5)}    ${az(x.az)} ${String(Math.round(x.el)).padStart(3)}  ${String(Math.round(x.range)).padStart(8)}  ${x.lat.toFixed(0).padStart(4)}  ${x.lon.toFixed(0).padStart(4)}  ${String(Math.round(x.alt)).padStart(6)}`),
      ]);
      return;
    }
    await this.out([
      `${r.name} over ${loc.toUpperCase()}, next passes above ${this.cfg.satellites.minElevation}° (UTC):`,
      ' Date    AOS       Az   Max el at  Az   LOS       Az   Min',
      ...ps.map(p => ` ${dm(p.aos)}  ${hm(p.aos)}  ${az(p.aosAz)}   ${String(Math.round(p.maxEl)).padStart(3)}° ${hm(p.maxAt).slice(0, 5)}  ${az(p.maxAz)}   ${hm(p.los)}  ${az(p.losAz)}  ${String(Math.round((p.los - p.aos) / 60_000)).padStart(3)}`),
      `Elements ${Math.round((now - r.epoch) / 86400_000)} days old. ${cmd.t} ${list.indexOf(list.find(x => x.catnr === r.catnr)!) + 1} FULL for minute by minute.`,
    ]);
  }

  /** FBB-style SYS: answer five characters picked from the sysop password string. */
  private async sysChallenge() {
    if (!this.user.is_sysop) { this.w('Sorry.'); return; }
    if (this.sysop) { this.w('You already have sysop rights.'); return; }
    const pw = this.cfg.bbs.sysPassword;
    if (pw.length < 10) { this.w('SYS is not configured.'); return; }
    const pos = Array.from({ length: 5 }, () => crypto.randomInt(pw.length));
    this.w(pos.map(p => p + 1).join(' '));
    const ans = (await this.ch.readLine(120_000))?.trim() ?? '';
    const want = pos.map(p => pw[p]).join('');
    if (ans.includes(want)) { this.sysop = true; this.w('Ok, sysop rights granted.'); bus.info('session', `${this.user.call} got sysop rights (SYS)`); }
    else { this.w('Sorry.'); bus.warn('session', `${this.user.call} failed SYS challenge`); }
  }

  /** T: call the sysop. The web console shows it and can answer. */
  private async talk(text: string) {
    this.w(`Paging ${this.cfg.bbs.sysopName}, please wait. The sysop will answer here if available.`);
    bus.emit('page', { id: this.ch.id, call: this.user.call, text, ts: Date.now() });
    bus.info('session', `${this.user.call} pages the sysop${text ? ': ' + text : ''}`);
  }

  /** C: everyone who is in the conference sees every line. It ends with /EX. */
  private async conference() {
    const conf = this.bbs.conference;
    this.ch.setState('conference');
    conf.add(this.ch);
    const others = [...conf].filter(c => c !== this.ch);
    this.w(`Conference. ${others.length ? 'Present: ' + others.map(c => c.call).join(' ') : 'Nobody else is here yet.'} /W who, /EX to leave.`);
    for (const c of others) c.writeLine(`*** ${this.user.call} joined the conference`);
    try {
      for (;;) {
        const l = await this.ch.readLine(this.idle());
        if (l === null) return;
        const t = l.trim();
        if (/^\/(EX|Q|QUIT|B)$/i.test(t)) break;
        if (/^\/W/i.test(t)) { this.w('Present: ' + [...conf].map(c => c.call).join(' ')); continue; }
        if (!t) continue;
        for (const c of conf) if (c !== this.ch) c.writeLine(`<${this.user.call}>: ${t}`);
        bus.emit('conference', { call: this.user.call, text: t });
      }
    } finally {
      conf.delete(this.ch);
      for (const c of conf) c.writeLine(`*** ${this.user.call} left the conference`);
      this.ch.setState('BBS');
    }
  }

  // ------------------------------------------------------------------ list

  /** May this user see this message? Every command that shows or changes a message asks this first. */
  private canSee(m: Message) {
    if (this.sysop) return true;
    if (m.status === 'K' || m.status === 'H' || m.status === 'A') return false;
    if (m.type === 'P') return m.to_call === this.user.call || m.from_call === this.user.call;
    return true;
  }

  /** The L commands. Only a bare L moves the "last listed" mark. */
  private async list(word: string, args: string[]): Promise<void> {
    const store = this.store;
    const vis = this.sysop ? undefined : this.user.call;
    const hide = this.sysop ? ['A'] : ['K', 'H', 'A'];
    let rows: Message[] = [];
    let updatePointer = false;
    const a0 = args[0]?.toUpperCase();

    switch (word) {
      case 'L': {
        if (a0 && /^\d+-\d*$/.test(a0)) {
          const [x, y] = a0.split('-').map(Number);
          rows = store.listMessages({ range: [x, y || 1e12], visibleTo: vis, excludeStatus: hide });
        } else if (a0 && /^\d+$/.test(a0)) {
          rows = store.listMessages({ since: Number(a0) - 1, visibleTo: vis, excludeStatus: hide });
        } else {
          rows = store.listMessages({ since: this.user.last_listed, visibleTo: vis, excludeStatus: hide });
          updatePointer = true;
        }
        break;
      }
      case 'LL': rows = store.listMessages({ visibleTo: vis, excludeStatus: hide, limit: Math.max(1, parseInt(a0 ?? '10', 10) || 10) }); break;
      case 'LM': rows = store.listMessages({ mineFor: this.user.call, excludeStatus: ['K', 'A'] }); break;
      case 'LN': rows = store.listMessages({ mineFor: this.user.call, status: ['N'] }); break;
      case 'LB': rows = store.listMessages({ type: 'B', excludeStatus: hide, to: args[0] }); break;
      case 'LP': rows = store.listMessages({ type: 'P', visibleTo: vis, excludeStatus: hide }); break;
      case 'LT': rows = store.listMessages({ type: 'T', excludeStatus: hide }); break;
      case 'LS': if (!args.length) { this.w('Usage: LS <text>'); return; } rows = store.listMessages({ text: args.join(' '), visibleTo: vis, excludeStatus: hide }); break;
      case 'L<': case 'LF<': rows = store.listMessages({ from: a0, visibleTo: vis, excludeStatus: hide }); break;
      case 'L>': rows = store.listMessages({ to: a0, visibleTo: vis, excludeStatus: hide }); break;
      case 'L@': rows = store.listMessages({ at: a0, visibleTo: vis, excludeStatus: hide }); break;
      case 'LY': rows = store.listMessages({ status: ['Y'], visibleTo: vis }); break;
      case 'LF': rows = store.listMessages({ status: ['F'], visibleTo: vis }); break;
      case 'LK': if (!this.sysop) { this.w('Sysop only.'); return; } rows = store.listMessages({ status: ['K'] }); break;
      case 'LH': if (!this.sysop) { this.w('Sysop only.'); return; } rows = store.listMessages({ status: ['H'] }); break;
      case 'LC': {
        const cats = store.db.prepare(`SELECT to_call, COUNT(*) AS n FROM messages WHERE type='B' AND status NOT IN ('K','H','A') GROUP BY to_call ORDER BY to_call`).all() as any[];
        if (!a0) { await this.out(this.columns(cats.map(c => `${c.to_call}(${c.n})`))); return; }
        rows = store.listMessages({ type: 'B', to: a0, excludeStatus: hide });
        break;
      }
      default: {
        // "L<call" and "L>call" written without a space
        const m = /^L([<>@])(.+)$/.exec(word);
        if (m) return this.list(`L${m[1]}`, [m[2]]);
        this.w('Unknown list command. H L for help.');
        return;
      }
    }
    if (!rows.length) { this.w('No messages.'); }
    else {
      const ok = await this.out([LIST_HEADER, ...rows.map(listLine)]);
      if (!ok) this.w('Aborted.');
    }
    if (updatePointer) {
      const max = store.nextNumber() - 1;
      if (max > this.user.last_listed) store.updateUser(this.user.call, { last_listed: max });
    }
  }

  /** Short items, five to a line. */
  private columns(items: string[]) {
    const out: string[] = [];
    for (let i = 0; i < items.length; i += 5) out.push(items.slice(i, i + 5).map(s => s.padEnd(15)).join(''));
    return out;
  }

  // ------------------------------------------------------------------ read

  /** R, RM, RN and V. Reading marks the message as read; a private message to this user also changes from N to Y. */
  private async read(word: string, args: string[]) {
    let nums: number[] = [];
    const verbose = word === 'V' || !!this.user.show_headers;
    if (word === 'RM' || word === 'RN') {
      nums = this.store.listMessages({ mineFor: this.user.call, status: word === 'RN' ? ['N'] : ['N', 'Y', 'F'], order: 'asc' }).map(m => m.num);
      if (!nums.length) { this.w('No messages for you.'); return; }
    } else {
      nums = args.flatMap(a => {
        const r = /^(\d+)-(\d+)$/.exec(a);
        if (r) { const out = []; for (let i = +r[1]; i <= +r[2] && out.length < 50; i++) out.push(i); return out; }
        return /^\d+$/.test(a) ? [Number(a)] : [];
      });
      if (!nums.length) { this.w(`Usage: ${word} <msg#> [msg# ...]`); return; }
    }
    for (const n of nums) {
      const m = this.store.getMessage(n);
      if (!m || !this.canSee(m)) { this.w(`Msg #${n} does not exist.`); continue; }
      this.ch.setState(`reading ${n}`);
      const text = verbose ? wireText(m) : m.body.replace(/\s+$/, '') + '\n';
      const ok = await this.out([...readHeader(m), ...text.replace(/\n$/, '').split('\n'), `[End of message #${n} from ${m.from_call}]`]);
      this.ch.setState('BBS');
      if (!this.store.hasRead(n, this.user.call)) this.store.markRead(n, this.user.call);
      if (m.type !== 'B' && m.to_call === this.user.call && m.status === 'N') this.store.setStatus(n, 'Y');
      if (!ok) { this.w('Aborted.'); break; }
    }
  }

  /**
   * RC n [n …] — read compressed, for terminal programs (DigiStation's mail list).
   * Per message: a line  #RC# num TS from to at|- bid created size , then the message
   * (R: lines + text) as one FBB B1 block (SOH title, STX blocks of LZHUF data, EOT checksum).
   * Unknown or hidden: #RC# num NONE.  After the last: #RC# END.  Marks read like R.
   */
  private async readCompressed(args: string[]) {
    const nums = args.flatMap(a => {
      const r = /^(\d+)-(\d+)$/.exec(a);
      if (r) { const out = []; for (let i = +r[1]; i <= +r[2] && out.length < 100; i++) out.push(i); return out; }
      return /^\d+$/.test(a) ? [Number(a)] : [];
    }).slice(0, 100);
    if (!nums.length) { this.w('Usage: RC <msg#> [msg# ...]  (compressed, for terminal programs)'); return; }
    for (const n of nums) {
      const m = this.store.getMessage(n);
      if (!m || !this.canSee(m)) { this.ch.writeLine(`#RC# ${n} NONE`); continue; }
      this.ch.setState(`reading ${n} (compressed)`);
      this.ch.writeLine(`#RC# ${n} ${m.type}${m.status} ${m.from_call} ${m.to_call} ${m.at_bbs || '-'} ${m.bid} ${m.created} ${m.size}`);
      this.ch.writeBin(buildCompressed(m, 'b1'));
      await this.ch.drain(8192);
      if (!this.store.hasRead(n, this.user.call)) this.store.markRead(n, this.user.call);
      if (m.type !== 'B' && m.to_call === this.user.call && m.status === 'N') this.store.setStatus(n, 'Y');
      if (this.ch.closed) return;
    }
    this.ch.setState('BBS');
    this.ch.writeLine('#RC# END');
  }

  // ------------------------------------------------------------------ kill

  /** K and KM. Killed messages stay until housekeeping removes them. */
  private kill(word: string, args: string[]) {
    if (word === 'KM') {
      const mine = this.store.listMessages({ mineFor: this.user.call, status: ['Y'], type: 'P' });
      for (const m of mine) this.store.setStatus(m.num, 'K');
      this.w(mine.length ? `Killed ${mine.map(m => m.num).join(' ')}` : 'No read messages to kill.');
      return;
    }
    if (!args.length) { this.w('Usage: K <msg#> [msg# ...]'); return; }
    for (const a of args) {
      const m = this.store.getMessage(Number(a));
      if (!m || !this.canSee(m)) { this.w(`Msg #${a} does not exist.`); continue; }
      const own = m.from_call === this.user.call || (m.type !== 'B' && m.to_call === this.user.call);
      if (!own && !this.sysop) { this.w(`Msg #${a}: you can only kill your own messages.`); continue; }
      this.store.setStatus(m.num, 'K');
      this.w(`Msg #${m.num} killed.`);
      bus.info('msg', `#${m.num} killed by ${this.user.call}`);
    }
  }

  /** HOLD, REL and UNKILL. Letting a message go also queues it for forwarding. */
  private sysStatus(args: string[], what: 'H' | 'release' | 'unkill') {
    for (const a of args) {
      const m = this.store.getMessage(Number(a));
      if (!m) { this.w(`Msg #${a} does not exist.`); continue; }
      const st = what === 'H' ? 'H' : m.type === 'B' ? '$' : 'N';
      this.store.setStatus(m.num, st);
      if (what !== 'H') this.bbs.queueForward({ ...m, status: st });
      this.w(`Msg #${m.num} now ${m.type}${st}.`);
    }
  }

  /** EU: change a user from the terminal. */
  private async editUser(args: string[]) {
    const call = args[0]?.toUpperCase();
    if (!call) { this.w('Usage: EU <call> [+sysop|-sysop|+bbs|-bbs|+excl|-excl|pw <password>]'); return; }
    const { user } = this.store.ensureUser(call);
    const f: Partial<User> = {};
    for (let i = 1; i < args.length; i++) {
      const a = args[i].toLowerCase();
      if (a === '+sysop') f.is_sysop = 1; else if (a === '-sysop') f.is_sysop = 0;
      else if (a === '+bbs') f.is_bbs = 1; else if (a === '-bbs') f.is_bbs = 0;
      else if (a === '+excl') f.excluded = 1; else if (a === '-excl') f.excluded = 0;
      else if (a === 'pw' && args[i + 1]) { f.password = await hashPassword(args[++i]); f.must_change = 1; } // temporary: they choose their own at next login
    }
    this.store.updateUser(call, f);
    const u = { ...user, ...f };
    this.w(`${call}: sysop=${u.is_sysop} bbs=${u.is_bbs} excluded=${u.excluded} password=${u.password ? 'set' : 'none'} logins=${u.logins}`);
  }

  // ------------------------------------------------------------------ send

  /**
   * S[P|B|T] TO [@ BBS] [< FROM] [$BID]   (MBL/RLI and FBB syntax)
   * SR [msg#]   reply       SC msg# CALL[@BBS]   copy
   */
  private async send(word: string, line: string) {
    const tokens = line.trim().split(/\s+/).slice(1);
    let type: MsgType = word === 'SB' ? 'B' : word === 'ST' ? 'T' : 'P';
    let to = '', at = '', from = this.user.call, bid = '', subject = '';
    let quoted: Message | undefined;

    if (word === 'SR') {
      const n = tokens[0] ? Number(tokens[0]) : 0;
      const m = n ? this.store.getMessage(n) : undefined;
      if (!m || !this.canSee(m)) { this.w('Usage: SR <msg#> (a message you can read)'); return; }
      quoted = m;
      type = 'P';
      to = m.from_call;
      at = originBbs(m.headers) || this.store.wpGet(m.from_call)?.home_bbs || '';
      if (badAt(at)) at = ''; // junk in an R: line or the white pages: post() looks the address up
      subject = m.subject.toUpperCase().startsWith('RE:') ? m.subject : `Re: ${m.subject}`;
    } else if (word === 'SC') {
      const m = this.store.getMessage(Number(tokens[0]));
      if (!m || !this.canSee(m) || !tokens[1]) { this.w('Usage: SC <msg#> <call>[@bbs]'); return; }
      const [c, a] = tokens[1].toUpperCase().split('@');
      const cat = (a ?? (tokens[2] === '@' ? tokens[3] ?? '' : '')).toUpperCase();
      if (!/^[A-Z0-9#]{1,6}$/.test(c)) { this.w('The addressee must be 1 to 6 letters or digits.'); return; }
      if (cat && badAt(cat)) { this.w(`"${cat}" is not a BBS address: ${badAt(cat)}.`); return; }
      const msg = this.bbs.post({
        type: 'P', from: this.user.call, to: c, at: cat,
        subject: m.subject, body: `Copy of msg #${m.num} from ${m.from_call} to ${m.to_call}:\n\n${m.body}`, hold: this.holdMine,
      });
      this.w(`Msg #${msg.num} (copy) for ${c}.`);
      return;
    } else {
      for (let i = 0; i < tokens.length; i++) {
        const t = tokens[i];
        if (t === '@') at = (tokens[++i] ?? '').toUpperCase();
        else if (t.startsWith('@')) at = t.slice(1).toUpperCase();
        else if (t === '<') from = (tokens[++i] ?? '').toUpperCase();
        else if (t.startsWith('<')) from = t.slice(1).toUpperCase();
        else if (t.startsWith('$')) bid = t.slice(1).toUpperCase();
        else if (!to) {
          const [c, a] = t.toUpperCase().split('@');
          to = c;
          if (a) at = a;
        }
      }
    }

    // only BBSs and the sysop may set another sender
    if (from !== this.user.call && !this.isBbs && !this.sysop) from = this.user.call;

    if (!to) {
      if (this.isBbs) { this.w('NO - missing addressee'); return; }
      to = ((await this.ask('To : ')) ?? '').trim().toUpperCase();
      if (!to) { this.w('Cancelled.'); return; }
      if (to.includes('@')) [to, at] = to.split('@').map(x => x.trim());
    }
    if (!/^[A-Z0-9#]{1,6}$/.test(to)) { this.w(this.isBbs ? 'NO - bad addressee' : 'The addressee must be 1 to 6 letters or digits.'); return; }
    if (bid && (this.store.bidExists(bid) || this.bbs.receiving.has(bid))) { this.w('NO - BID already received'); return; }
    if (type === 'B' && !this.isBbs && !at) {
      const dist = ((await this.ask('@ distribution (e.g. WW, USA, ALLUS, #WOR), <CR> for this BBS only : ')) ?? '').trim().toUpperCase();
      at = dist;
    }
    // a BBS passes on other stations' mail: its @ field is one word already and not ours to judge
    while (at && !this.isBbs && badAt(at)) {
      this.w(`"${at}" is not a valid @ address: ${badAt(at)}.`);
      at = ((await this.ask(`@ ${type === 'B' ? 'distribution (e.g. WW, USA, ALLUS, #WOR)' : 'BBS (e.g. N0CALL.#WOR.OR.USA.NOAM)'}, <CR> to cancel : `)) ?? '').trim().toUpperCase();
      if (!at) { this.w('Message cancelled.'); return; }
    }
    if (type === 'P' && this.store.getUser(to) && !at) { /* local */ }

    if (this.isBbs) {
      this.w('OK');
      subject = ((await this.ch.readLine(this.idle())) ?? '').trim();
    } else {
      if (!subject) subject = ((await this.ask('Subject : ')) ?? '').trim();
      if (!subject) { this.w('Message cancelled.'); return; }
      this.w(`Enter message to ${to}${at ? ' @ ' + at : ''}, end with /EX or Ctrl-Z on a line, /ABORT to cancel:`);
      if (quoted) this.w('(type /Q to quote the original)');
    }
    if (bid) this.bbs.receiving.add(bid);
    try {
      const lines: string[] = [];
      let size = 0;
      // too long: read on to its end all the same, or the rest would be taken for commands
      let tooLong = false;
      for (;;) {
        const l = await this.ch.readLine(this.idle());
        if (l === null) return;
        const z = l.indexOf(CTRL_Z);
        if (z >= 0) { if (z > 0) lines.push(l.slice(0, z)); break; }
        if (/^\/EX$/i.test(l.trim()) || /^\*\*\*END$/i.test(l.trim())) break;
        if (!this.isBbs && /^\/AB(ORT)?$/i.test(l.trim())) { this.w('Message cancelled.'); return; }
        if (!this.isBbs && quoted && /^\/Q$/i.test(l.trim())) {
          for (const q of quoted.body.split('\n')) lines.push('> ' + q);
          this.w(`(${quoted.body.split('\n').length} lines quoted)`);
          continue;
        }
        if (tooLong) continue;
        lines.push(l);
        size += l.length + 1;
        if (size > this.cfg.limits.maxMessageSize) {
          tooLong = true;
          lines.length = 0;
          if (!this.isBbs) this.w('*** Message too long. End it with /EX; it will not be saved.');
        }
      }
      if (tooLong) { this.w('*** Message too long, cancelled.'); return; }
      const text = lines.join('\n');
      const { headers, body } = this.isBbs ? splitIncoming(text) : { headers: '', body: text };
      // a BBS forwarding in plain MBL without "$BID" (FBB/BPQ without an SID exchange): the BID is still in
      // the R: lines, so duplicates are caught and the original BID travels on
      let useBid = bid;
      if (!useBid && this.isBbs) {
        useBid = bidFromRLines(headers);
        if (useBid && (this.store.bidExists(useBid) || this.bbs.receiving.has(useBid))) {
          bus.info('forward', `${this.user.call}: ${type} ${to} "${subject.slice(0, 40)}" is a duplicate (BID ${useBid} from its R: lines), dropped`);
          return;
        }
      }
      const msg = this.bbs.post({
        type, from, to, at, subject: subject || '(no subject)', body, bid: useBid || undefined, headers,
        source: this.isBbs ? this.user.call : '', hold: this.holdMine,
      });
      if (!this.isBbs) this.w(`Msg #${msg.num} saved, ${msg.size} bytes, for ${to}${msg.at_bbs ? ' @ ' + msg.at_bbs : ''}.`);
    } finally {
      if (bid) this.bbs.receiving.delete(bid);
    }
  }

  // ------------------------------------------------------------------ file server

  /**
   * The full path of what the user typed, or null when it would leave the file server's folder. Every file command
   * must use this.
   */
  private resolvePath(p: string): string | null {
    const root = path.resolve(this.bbs.conf.filesRoot);
    const rel = p.startsWith('/') ? p.slice(1) : path.posix.join(this.cwd, p);
    const full = path.resolve(root, rel.replace(/\\/g, '/'));
    if (full !== root && !full.startsWith(root + path.sep)) return null;
    return full;
  }

  /** The file server. False = not one of its commands, so the main list may have it. */
  private async fileCommand(word: string, args: string[]): Promise<boolean> {
    if (!this.cfg.files.enabled) { this.w('The file server is not available.'); return true; }
    const root = path.resolve(this.bbs.conf.filesRoot);
    fs.mkdirSync(root, { recursive: true });
    switch (word) {
      case 'W': case 'DIR': case 'LS': {
        const dir = this.resolvePath(args[0] ?? '.');
        if (!dir || !fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) { this.w('No such directory.'); return true; }
        const entries = fs.readdirSync(dir, { withFileTypes: true }).filter(e => !e.name.startsWith('.'));
        const lines = [`Directory /${path.relative(root, dir).replace(/\\/g, '/')}`];
        for (const e of entries.sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name))) {
          const st = fs.statSync(path.join(dir, e.name));
          lines.push(e.isDirectory() ? `${(e.name + '/').padEnd(30)}  <DIR>` : `${e.name.padEnd(30)} ${String(st.size).padStart(8)}  ${fullDate(st.mtimeMs)}`);
        }
        if (entries.length === 0) lines.push('(empty)');
        await this.out(lines);
        return true;
      }
      case 'CD': {
        if (!args[0] || args[0] === '/') { this.cwd = ''; this.w('/'); return true; }
        const dir = this.resolvePath(args[0]);
        if (!dir || !fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) { this.w('No such directory.'); return true; }
        this.cwd = path.relative(root, dir).replace(/\\/g, '/');
        this.w(`/${this.cwd}`);
        return true;
      }
      case 'D': case 'YD': {
        const f = args[0] && this.resolvePath(args[0]);
        if (!f || !fs.existsSync(f) || !fs.statSync(f).isFile()) { this.w('No such file.'); return true; }
        const data = fs.readFileSync(f);
        if (word === 'D') {
          if (data.subarray(0, 4096).some(b => b < 9 || (b > 13 && b < 32 && b !== 26))) { this.w('Binary file: use YD to download with YAPP.'); return true; }
          const ok = await this.out(data.toString('latin1').replace(/\r\n?/g, '\n').replace(/\n$/, '').split('\n'));
          this.w(ok ? `[End of ${path.basename(f)}]` : 'Aborted.');
        } else {
          this.w(`YAPP download of ${path.basename(f)} (${data.length} bytes). Start your YAPP receive now.`);
          this.ch.setState(`YAPP send ${path.basename(f)}`);
          const err = await yappSend(this.ch, path.basename(f), data, fs.statSync(f).mtime);
          this.ch.setState("files");
          this.w(err ? `YAPP aborted: ${err}` : 'YAPP transfer complete.');
          bus.info('files', `${this.user.call} YAPP download ${f}: ${err || 'ok'}`);
        }
        return true;
      }
      case 'U': case 'YU': {
        if (!this.cfg.files.uploads) { this.w('Uploads are disabled.'); return true; }
        const name = (args[0] ?? '').replace(/[^A-Za-z0-9._-]/g, '');
        if (word === 'U' && !name) { this.w('Usage: U <filename>'); return true; }
        const updir = this.resolvePath('.')!;
        if (word === 'U') {
          const f = path.join(updir, name);
          if (fs.existsSync(f)) { this.w('That file already exists.'); return true; }
          this.w(`Send the text of ${name}, end with /EX or Ctrl-Z:`);
          const lines: string[] = [];
          let size = 0;
          for (;;) {
            const l = await this.ch.readLine(this.idle());
            if (l === null) return true;
            const z = l.indexOf(CTRL_Z);
            if (z >= 0) { if (z > 0) lines.push(l.slice(0, z)); break; }
            if (/^\/EX$/i.test(l.trim())) break;
            lines.push(l);
            size += l.length + 2;
            if (size > this.cfg.files.maxUpload) { this.w('*** File too large, cancelled.'); return true; }
          }
          fs.writeFileSync(f, lines.join('\r\n') + '\r\n', 'latin1');
          this.w(`${name} saved, ${size} bytes.`);
          bus.info('files', `${this.user.call} uploaded ${f}`);
        } else {
          this.w('Start your YAPP send now.');
          this.ch.setState('YAPP receive');
          this.ch.flushInput();
          const r = await yappReceive(this.ch, this.cfg.files.maxUpload);
          this.ch.setState('files');
          if ('error' in r) { this.w(`YAPP aborted: ${r.error}`); return true; }
          let fname = (name || r.name).replace(/[^A-Za-z0-9._-]/g, '_');
          if (fs.existsSync(path.join(updir, fname))) fname = `${Date.now()}_${fname}`;
          fs.writeFileSync(path.join(updir, fname), r.data);
          this.w(`${fname} received, ${r.data.length} bytes.`);
          bus.info('files', `${this.user.call} YAPP upload ${fname} (${r.data.length} bytes)`);
        }
        return true;
      }
      case 'B': case 'F': case 'Q':
        if (this.ch.state.startsWith('files')) { this.ch.setState('BBS'); this.w('Back to the BBS.'); return true; }
        return false;
      case 'H': case '?':
        if (this.ch.state.startsWith('files')) {
          await this.out(['File server commands:', '  W [dir] / DIR   list files', '  CD dir           change directory (CD / for top)',
            '  D file           download a text file', '  YD file          download with YAPP (binary)', '  U file           upload a text file',
            '  YU [file]        upload with YAPP', '  T [sat]          satellites: list, next passes (T sat FULL: minute by minute)',
            '  P sat            Keplerian elements      C sat   notes', '  B                back to the BBS']);
          return true;
        }
        return false;
    }
    return false;
  }
}

/**
 * The BID of a forwarded message from its R: lines (newest first): FBB writes "$:BID" on the
 * originating BBS's line; BPQ writes "nnnn@CALL…", whose BID is nnnn_CALL. '' if neither.
 */
export function bidFromRLines(headers: string): string {
  const rs = headers.split('\n').filter(l => /^R:\d{6}\/\d{4}/i.test(l));
  for (const l of rs) { const m = /\$:([!-~]+)/.exec(l); if (m) return m[1].toUpperCase().slice(0, 12); }
  const oldest = rs[rs.length - 1];
  const m = oldest ? /^R:\S+\s+(\d+)@:?([A-Z0-9]+)/i.exec(oldest) : null;
  return m ? `${m[1]}_${m[2]}`.toUpperCase().slice(0, 12) : '';
}

/** Text from an MBL forward: R: lines on top, body after. */
function splitIncoming(text: string) {
  const lines = text.split('\n');
  let i = 0;
  while (i < lines.length && /^R:\d{6}\/\d{4}/i.test(lines[i])) i++;
  let j = i;
  while (j < lines.length && lines[j].trim() === '') j++;
  return { headers: lines.slice(0, i).join('\n'), body: lines.slice(j).join('\n') };
}
