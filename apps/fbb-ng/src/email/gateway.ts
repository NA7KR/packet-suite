/**
 * File Name gateway.ts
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
 * Part of : Email gateway
 * Purpose : Personal mail to a user's email, and their answers back.
 *
 * Email gateway: personal (P) mail for approved users is also sent to their email, and they can
 * answer it, or write new personal mail, by email to the BBS's own mailbox.
 *
 *  - A user asks for it (web page → My account), confirms the address by a link, the sysop approves.
 *  - Outgoing subject: [NA7KR-1 #1234:7K3Q9P][K7EK][Packet]  (key with a code made for this one email,
 *    sender with @BBS when remote, subject). The key is the password:
 *  - A reply is accepted only from the user's approved address and only with that email's code;
 *    it goes to the original sender, as personal mail.
 *  - A new message: subject [NA7KR-1:KEY][K7EK][Subject] or [NA7KR-1:KEY][K7EK@W7JD.#WOR.WA.USA.NOAM][Subject],
 *    where KEY is the user's personal key (My account), from the user's approved address.
 *  - Wrong codes/keys are counted: after 10 in a day that user can't post by email until the next day.
 *  - Never bulletins: the recipient must be a callsign. Out-of-office and other automatic mail is ignored.
 */
import crypto from 'node:crypto';
import { bus } from '../bus';
import { Bbs, badAt, baseCall, isCallsign, originBbs } from '../core';
import type { Message } from '../db';
import { sendMail, type OutMail, type MailServer } from './smtp';
import { ImapClient, imapDate } from './imap';
import { parseMail, header, addressOf, replyText, toPacketText, type ParsedMail } from './mime';

/** Settings → Email. */
export interface EmailConfig {
  /** the gateway is on (needs address, smtp and imap) */
  enabled: boolean;
  /** the BBS's own mailbox: From and Reply-To of everything it sends, and where answers arrive */
  address: string;
  /** shown as the sender name; $C = the BBS call */
  fromName: string;
  smtp: MailServer;
  imap: { host: string; port: number; tls: boolean; user: string; pass: string };
  /** check the mailbox every … seconds */
  pollSec: number;
  /** allow new messages by email (not only replies), with the user's personal key */
  allowNew: boolean;
  /** at most this many replies to one email (stops mail loops) */
  repliesPerEmail: number;
  /** at most this many messages by email per user per day */
  perUserPerDay: number;
  /** delete handled mail from the mailbox after … days */
  keepDays: number;
  /** web page address for links in emails, e.g. https://bbs.na7kr.radio */
  webUrl: string;
  /** how users reach the BBS by telnet, shown in emails, e.g. dxc.na7kr.radio 6300 */
  telnetHint: string;
}

/** How far a user's request is. Only "approved" gets or sends mail. */
export type EmailStatus = 'unconfirmed' | 'requested' | 'approved' | 'refused';
/** A user's request, their address, and their key for new messages. */
export interface EmailUser { call: string; address: string; status: EmailStatus; token: string; requested: number; confirmed: number; decided: number; decided_by: string; mailkey: string }

/** letters and digits that can't be mixed up (no 0/O, 1/I/L, 5/S, 8/B) */
const KEY_CHARS = '234679ACDEFGHJKMNPQRTUVWXYZ';
/** A new random key. */
export function makeKey(n = 6): string {
  let s = '';
  for (const b of crypto.randomBytes(n)) s += KEY_CHARS[b % KEY_CHARS.length];
  return s;
}
/** Compare two keys without giving away by the time it takes how much was right. */
function sameKey(a: string, b: string): boolean {
  const x = Buffer.from(a.toUpperCase()), y = Buffer.from(b.toUpperCase());
  return x.length === y.length && x.length > 0 && crypto.timingSafeEqual(x, y);
}
/** One line of the log of email that came in. */
export interface EmailLog { id: number; ts: number; from_addr: string; call: string; subject: string; result: string; num: number }

const ADDR = /^[^\s<>@,;"]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;
const DAY = 86400_000;

/** The gateway. Every rule about who may post by email is in handleIncoming(). */
export class EmailGateway {
  private timer: NodeJS.Timeout | null = null;
  private busy = false;
  private lastError = '';
  lastPoll = 0;
  lastPollOk = false;

  /** Make its tables. `send` is replaced in the tests. */
  constructor(private bbs: Bbs, private send: (srv: MailServer, m: OutMail) => Promise<void> = sendMail) {
    bbs.store.db.exec(`
      CREATE TABLE IF NOT EXISTS email_users (
        call TEXT PRIMARY KEY, address TEXT NOT NULL, status TEXT NOT NULL, token TEXT NOT NULL DEFAULT '',
        requested INTEGER NOT NULL DEFAULT 0, confirmed INTEGER NOT NULL DEFAULT 0, decided INTEGER NOT NULL DEFAULT 0, decided_by TEXT NOT NULL DEFAULT ''
      );
      CREATE TABLE IF NOT EXISTS email_out (
        msgid TEXT PRIMARY KEY, num INTEGER NOT NULL, call TEXT NOT NULL, address TEXT NOT NULL, sent INTEGER NOT NULL, replies INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS email_out_num ON email_out(num);
      CREATE TABLE IF NOT EXISTS email_in (
        id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER NOT NULL, from_addr TEXT NOT NULL, call TEXT NOT NULL DEFAULT '',
        subject TEXT NOT NULL DEFAULT '', result TEXT NOT NULL, num INTEGER NOT NULL DEFAULT 0, notices INTEGER NOT NULL DEFAULT 0
      );
    `);
    // columns added after the first version
    const has = (t: string, c: string) => (bbs.store.db.prepare(`PRAGMA table_info(${t})`).all() as { name: string }[]).some(r => r.name === c);
    if (!has('email_users', 'mailkey')) bbs.store.db.exec(`ALTER TABLE email_users ADD COLUMN mailkey TEXT NOT NULL DEFAULT ''`);
    if (!has('email_out', 'code')) bbs.store.db.exec(`ALTER TABLE email_out ADD COLUMN code TEXT NOT NULL DEFAULT ''`);
    if (!has('email_in', 'badkey')) bbs.store.db.exec(`ALTER TABLE email_in ADD COLUMN badkey INTEGER NOT NULL DEFAULT 0`);
  }

  /** The settings of now. */
  get cfg(): EmailConfig { return this.bbs.cfg.email; }
  /** sending works: on, with our address */
  get on() { return !!(this.cfg.enabled && ADDR.test(this.cfg.address)); }
  /** The BBS database. */
  private get db() { return this.bbs.store.db; }
  /** The sender name with our call in it. */
  private get fromName() { return this.cfg.fromName.replace(/\$C/g, this.bbs.call); }

  /** Begin looking in the mailbox. Called again after the settings change. */
  start() {
    this.stop();
    const sec = Math.max(30, this.cfg.pollSec || 60);
    this.timer = setInterval(() => void this.poll(), sec * 1000);
    this.timer.unref();
    setTimeout(() => void this.poll(), 10_000).unref();
  }

  /** Stop looking. */
  stop() { if (this.timer) clearInterval(this.timer); this.timer = null; }

  // ------------------------------------------------------------ users

  /** The request of a user, if any. */
  get(call: string): EmailUser | undefined {
    return this.db.prepare('SELECT * FROM email_users WHERE call = ?').get(baseCall(call)) as EmailUser | undefined;
  }

  /** Every request. */
  list(): EmailUser[] { return this.db.prepare('SELECT * FROM email_users ORDER BY status, call').all() as unknown as EmailUser[]; }

  /** Send one email from our own address. */
  private mail(m: Omit<OutMail, 'from' | 'fromName'>) {
    return this.send(this.cfg.smtp, { from: this.cfg.address, fromName: this.fromName, ...m });
  }

  /** A user asks for email: we send a confirmation link to the address. */
  async request(call: string, address: string): Promise<EmailUser> {
    if (!this.on) throw new Error('Email is not available on this BBS.');
    const c = baseCall(call), addr = address.trim().toLowerCase();
    if (!ADDR.test(addr)) throw new Error('That does not look like an email address.');
    const u = this.bbs.store.getUser(c);
    if (!u || !u.password || u.is_bbs || u.excluded) throw new Error('Only registered users can ask for email.');
    const other = this.db.prepare(`SELECT call FROM email_users WHERE address = ? AND call <> ? AND status <> 'refused'`).get(addr, c) as { call: string } | undefined;
    if (other) throw new Error('That address is already used for another callsign.');
    if (!this.cfg.webUrl) throw new Error('The sysop has not set the web page address yet.');
    const token = crypto.randomBytes(24).toString('base64url');
    this.db.prepare(`INSERT OR REPLACE INTO email_users (call, address, status, token, requested) VALUES (?,?,?,?,?)`).run(c, addr, 'unconfirmed', token, Date.now());
    const link = `${this.cfg.webUrl.replace(/\/+$/, '')}/api/email/confirm?t=${token}`;
    await this.mail({
      to: addr, subject: `[${this.bbs.call}] Confirm your email for ${c}`, autoSubmitted: 'auto-generated',
      body: `${c} asked the ${this.bbs.call} packet BBS to send their personal mail to this address.\n\nTo confirm it, open this link:\n${link}\n\nAfter that the sysop approves it. If you did not ask for this, ignore this email.\n`,
    });
    bus.info('email', `${c} asked for email to ${addr}; confirmation sent`);
    return this.get(c)!;
  }

  /** The link in the confirmation email. */
  confirm(token: string): EmailUser | null {
    if (!/^[A-Za-z0-9_-]{20,}$/.test(token)) return null;
    const u = this.db.prepare(`SELECT * FROM email_users WHERE token = ? AND status = 'unconfirmed'`).get(token) as EmailUser | undefined;
    if (!u || Date.now() - u.requested > 7 * DAY) return null;
    this.db.prepare(`UPDATE email_users SET status = 'requested', token = '', confirmed = ? WHERE call = ?`).run(Date.now(), u.call);
    bus.info('email', `${u.call} confirmed ${u.address}; waiting for the sysop`);
    // tell the sysop, as BBS mail (it reaches their email too if they have it)
    this.bbs.post({
      type: 'P', from: this.bbs.mailCall, to: baseCall(this.bbs.cfg.bbs.sysopCall), subject: `Email request from ${u.call}`,
      body: `${u.call} asks for their personal mail by email, to ${u.address} (address confirmed).\nApprove or refuse it on the web page: Users, Email forwarding.`,
    });
    return this.get(u.call)!;
  }

  /** The sysop approves or refuses a request. */
  async decide(call: string, approve: boolean, by: string) {
    const u = this.get(call);
    if (!u) throw new Error('No email request for that call.');
    if (approve && u.status === 'unconfirmed') throw new Error('The user has not confirmed the address yet.');
    const status: EmailStatus = approve ? 'approved' : 'refused';
    this.db.prepare(`UPDATE email_users SET status = ?, decided = ?, decided_by = ?, mailkey = ? WHERE call = ?`).run(status, Date.now(), by, approve ? (u.mailkey || makeKey()) : '', u.call);
    bus.info('email', `${by} ${approve ? 'approved' : 'refused'} email for ${u.call} (${u.address})`);
    if (this.on) {
      await this.mail({
        to: u.address, autoSubmitted: 'auto-generated',
        subject: `[${this.bbs.call}] Email for ${u.call} ${approve ? 'is on' : 'was not approved'}`,
        body: approve ? this.welcomeText(u.call) : `The sysop of ${this.bbs.call} did not turn on email for ${u.call}. Ask them if you think this is a mistake.\n`,
      }).catch(e => bus.warn('email', `could not tell ${u.call}: ${(e as Error).message}`));
    }
  }

  /** Turn email off for a user and forget the address. */
  remove(call: string) {
    this.db.prepare('DELETE FROM email_users WHERE call = ?').run(baseCall(call));
    bus.info('email', `email for ${baseCall(call)} turned off`);
  }

  /** A new personal key (the old one stops working). */
  async newKey(call: string): Promise<string> {
    const u = this.get(call);
    if (!u || u.status !== 'approved') throw new Error('Email is not on for you.');
    const key = makeKey();
    this.db.prepare('UPDATE email_users SET mailkey = ? WHERE call = ?').run(key, u.call);
    bus.info('email', `${u.call} made a new email key`);
    return key;
  }

  /** The email that says it is on, with the user's key. */
  private welcomeText(call: string) {
    const key = this.get(call)?.mailkey ?? '';
    return `Email is on for ${call} on the ${this.bbs.call} packet BBS.\n\n` +
      `Personal mail for ${call} will now also come to this address. Reply to it to answer by packet:\n` +
      `keep the subject as it is (its [${this.bbs.call} #number:code] part is the password for that reply)\n` +
      `and write above the quoted text; only your new text is sent, as personal mail to the sender.\n` +
      (this.cfg.allowNew ? `\nTo write new personal mail, send an email to ${this.cfg.address} with the subject\n  [${this.bbs.call}:${key}][CALL][Your subject]\nor [${this.bbs.call}:${key}][CALL@BBS.#AREA.ST.USA.NOAM][Your subject] for someone at another BBS.\n${key} is your personal key: keep it to yourself. You can make a new one on the web page (My account).\nBulletins cannot be sent by email.\n` : '') +
      this.footerLinks();
  }

  /** How to reach the BBS, for under an email. */
  private footerLinks() {
    const a = [this.cfg.telnetHint ? `telnet ${this.cfg.telnetHint}` : '', this.cfg.webUrl].filter(Boolean);
    return a.length ? `\nOn the BBS: ${a.join(' or ')}\n` : '';
  }

  // ------------------------------------------------------------ outgoing: personal mail to approved users

  /** called for every new message (Bbs.onPost) */
  onMessage(m: Message) {
    if (!this.on || m.type !== 'P' || m.status !== 'N' || !this.bbs.isLocal(m.at_bbs)) return;
    const u = this.get(m.to_call);
    if (!u || u.status !== 'approved') return;
    void this.mailMessage(m, u).catch(e => bus.warn('email', `#${m.num} to ${u.call}: ${(e as Error).message}`));
  }

  /** "K7EK" for local senders, "K7EK@W7JD.#WOR.WA.USA.NOAM" for mail from other BBSs */
  senderAddress(m: Message): string {
    const origin = originBbs(m.headers);
    return origin && !this.bbs.isLocal(origin) ? `${m.from_call}@${origin}` : m.from_call;
  }

  /** Send one message to one user, with a new code, and remember that code for the answer. */
  async mailMessage(m: Message, u: EmailUser) {
    const domain = this.cfg.address.split('@')[1];
    const msgid = `<${this.bbs.call}.${m.num}.${crypto.randomBytes(12).toString('hex')}@${domain}>`;
    const code = makeKey();
    const sender = this.senderAddress(m);
    const when = new Date(m.created).toISOString().replace('T', ' ').slice(0, 16) + 'Z';
    const body = [
      `From: ${sender}`, `To: ${m.to_call}`, `Date: ${when}`, `Message: #${m.num} on ${this.bbs.call}`, '',
      m.body.replace(/\s+$/, ''), '',
      '-- ',
      `Reply to this email to answer ${m.from_call} by packet mail: keep the subject, write above the quoted text.`,
      this.footerLinks().trim(),
    ].join('\n');
    await this.mail({ to: u.address, subject: `[${this.bbs.call} #${m.num}:${code}][${sender}][${m.subject}]`, body, messageId: msgid, replyTo: this.cfg.address });
    this.db.prepare(`INSERT INTO email_out (msgid, num, call, address, sent, code) VALUES (?,?,?,?,?,?)`).run(msgid, m.num, u.call, u.address, Date.now(), code);
    bus.info('email', `#${m.num} for ${u.call} sent to their email`);
  }

  // ------------------------------------------------------------ incoming: the BBS mailbox

  /** Look in the mailbox once. Each email is marked read whatever came of it, so a bad one is not tried for ever. */
  async poll(): Promise<string> {
    if (!this.on || !this.cfg.imap.host || this.busy) return 'off';
    this.busy = true;
    const c = new ImapClient({ ...this.cfg.imap, user: this.cfg.imap.user || this.cfg.address });
    let n = 0;
    try {
      await c.connect();
      await c.login();
      await c.select('INBOX');
      for (const uid of await c.search('UNSEEN')) {
        const raw = await c.fetch(uid);
        if (raw) {
          const r = await this.handleIncoming(raw).catch(e => `error: ${(e as Error).message}`);
          bus.info('email', `mailbox: ${r}`);
          n++;
        }
        await c.addFlags(uid, '\\Seen');
      }
      // housekeeping once a day: handled mail older than keepDays leaves the mailbox
      const last = Number(this.bbs.store.kvGet('email.cleanup') ?? 0);
      if (this.cfg.keepDays > 0 && Date.now() - last > DAY) {
        const old = await c.search(`SEEN BEFORE ${imapDate(new Date(Date.now() - this.cfg.keepDays * DAY))}`);
        for (const uid of old) await c.addFlags(uid, '\\Deleted');
        if (old.length) await c.expunge();
        this.db.prepare('DELETE FROM email_in WHERE ts < ?').run(Date.now() - 180 * DAY);
        this.bbs.store.kvSet('email.cleanup', String(Date.now()));
      }
      await c.logout();
      if (this.lastError) bus.info('email', 'mailbox reachable again');
      this.lastError = '';
      this.lastPollOk = true;
      return `${n} new`;
    } catch (e) {
      const msg = (e as Error).message;
      if (msg !== this.lastError) bus.warn('email', `mailbox ${this.cfg.imap.host}: ${msg}`);
      this.lastError = msg;
      this.lastPollOk = false;
      c.close();
      return `error: ${msg}`;
    } finally {
      this.busy = false;
      this.lastPoll = Date.now();
    }
  }

  /** Write down what was done with an email; gives that text back. */
  private log(from: string, call: string, subject: string, result: string, num = 0) {
    this.db.prepare('INSERT INTO email_in (ts, from_addr, call, subject, result, num) VALUES (?,?,?,?,?,?)').run(Date.now(), from, call, subject.slice(0, 200), result, num);
    return result;
  }

  /** The newest lines of that log. */
  recentLog(limit = 100): EmailLog[] {
    return this.db.prepare('SELECT * FROM email_in ORDER BY id DESC LIMIT ?').all(limit) as unknown as EmailLog[];
  }

  /** Mail that a program sent by itself (out of office, bounces, lists): never answered, never posted. */
  static isAutomatic(p: ParsedMail): boolean {
    const as = header(p, 'auto-submitted').toLowerCase();
    if (as && as !== 'no') return true;
    if (header(p, 'x-autoreply') || header(p, 'x-autorespond') || header(p, 'list-id')) return true;
    if (/^(bulk|junk|list|auto_reply)$/i.test(header(p, 'precedence'))) return true;
    if (header(p, 'return-path').trim() === '<>') return true;
    const from = addressOf(header(p, 'from'));
    if (/^(mailer-daemon|postmaster|noreply|no-reply)@/i.test(from)) return true;
    return /^(auto(matic)?[ -]?reply|out of (the )?office|autoreply|undeliver|delivery status|returned mail|abwesen|afwezig)/i.test(header(p, 'subject'));
  }

  /** [NA7KR-1 #1234:CODE][K7EK][Packet] or [NA7KR-1:KEY][K7EK@BBS][Subject], with Re:/AW:/Fwd: in front allowed */
  parseSubject(subject: string): { num: number; code: string; to: string; subject: string } | null {
    const re = /\[\s*([A-Z0-9]+(?:-\d{1,2})?)\s*(?:#\s*(\d+))?\s*(?::\s*([A-Z0-9]+))?\s*\]/gi;
    for (const m of subject.matchAll(re)) {
      const key = m[1].toUpperCase();
      if (key !== this.bbs.call && key !== this.bbs.mailCall) continue;
      const rest = subject.slice((m.index ?? 0) + m[0].length);
      const r = /^\s*\[\s*([^\]]+?)\s*\]\s*(.*)$/.exec(rest);
      if (!r) return null;
      const subj = r[2].trim().replace(/^\[\s*([\s\S]*?)\s*\]$/, '$1').trim();
      return { num: Number(m[2] ?? 0), code: (m[3] ?? '').toUpperCase(), to: r[1].toUpperCase().replace(/\s+/g, ''), subject: subj };
    }
    return null;
  }

  /** Wrong keys of this user in the last 24 hours. */
  private badKeysToday(call: string): number {
    return (this.db.prepare(`SELECT COUNT(*) AS n FROM email_in WHERE call = ? AND badkey = 1 AND ts > ?`).get(call, Date.now() - DAY) as { n: number }).n;
  }

  /** Messages by email of this user in the last 24 hours. */
  private postedToday(call: string): number {
    return (this.db.prepare(`SELECT COUNT(*) AS n FROM email_in WHERE call = ? AND num > 0 AND ts > ?`).get(call, Date.now() - DAY) as { n: number }).n;
  }

  /** Tell an approved user what happened to their email (never to unknown addresses: no backscatter). */
  private async notice(u: EmailUser, subject: string, text: string, inReplyTo: string) {
    const sent = (this.db.prepare(`SELECT COUNT(*) AS n FROM email_in WHERE call = ? AND notices > 0 AND ts > ?`).get(u.call, Date.now() - DAY) as { n: number }).n;
    if (sent >= 20) return;
    await this.mail({ to: u.address, subject: `Re: ${subject}`.slice(0, 200), body: text, inReplyTo: inReplyTo || undefined, autoSubmitted: 'auto-replied' })
      .catch(e => bus.warn('email', `notice to ${u.call}: ${(e as Error).message}`));
    this.db.prepare('UPDATE email_in SET notices = 1 WHERE id = (SELECT MAX(id) FROM email_in WHERE call = ?)').run(u.call);
  }

  /** One email from the mailbox. Returns what was done (also logged). */
  async handleIncoming(raw: Buffer): Promise<string> {
    const p = parseMail(raw);
    const from = addressOf(header(p, 'from'));
    const subject = header(p, 'subject');
    if (!from) return this.log('', '', subject, 'ignored: no sender');
    if (from === this.cfg.address.toLowerCase()) return this.log(from, '', subject, 'ignored: from ourselves');
    if (EmailGateway.isAutomatic(p)) return this.log(from, '', subject, 'ignored: automatic mail');
    const u = this.db.prepare(`SELECT * FROM email_users WHERE address = ? AND status = 'approved'`).get(from) as EmailUser | undefined;
    if (!u) return this.log(from, '', subject, 'ignored: not an approved address');
    const bbsUser = this.bbs.store.getUser(u.call);
    if (!bbsUser || bbsUser.excluded) return this.log(from, u.call, subject, 'ignored: user excluded');
    const msgId = header(p, 'message-id');
    const refuse = async (why: string, badKey = false) => {
      this.log(from, u.call, subject, `refused: ${why}`);
      if (badKey) this.db.prepare('UPDATE email_in SET badkey = 1 WHERE id = (SELECT MAX(id) FROM email_in WHERE call = ?)').run(u.call);
      await this.notice(u, subject, `Your email to ${this.bbs.call} was not posted: ${why}\n\nNothing was sent by packet.${badKey ? ' If you did not send it, someone may be trying to post in your name: tell the sysop, and make a new key on the web page (My account).' : ''}\n${this.footerLinks()}`, msgId);
      return `refused: ${why}`;
    };

    const key = this.parseSubject(subject);
    if (!key) return refuse(`the subject has no [${this.bbs.call} #number:code] (reply) or [${this.bbs.call}:KEY][CALL][Subject] (new message).`);
    if (this.badKeysToday(u.call) >= 10) return refuse('too many wrong keys today; email posting is paused until tomorrow.');
    if (this.postedToday(u.call) >= this.cfg.perUserPerDay) return refuse(`more than ${this.cfg.perUserPerDay} messages by email today.`);

    const text = toPacketText(replyText(p.text)).trim();
    if (!text) return refuse('there was no text above the quoted part.');
    const max = this.bbs.cfg.limits.maxMessageSize;
    if (Buffer.byteLength(text, 'latin1') > max) return refuse(`the text is longer than ${max} bytes.`);

    let to: string, at: string, subj: string;
    if (key.num) {
      // a reply: the code in the key must be the one made for the email we sent this user about that message
      const outs = this.db.prepare(`SELECT * FROM email_out WHERE call = ? AND num = ?`).all(u.call, key.num) as unknown as { msgid: string; replies: number; code: string }[];
      if (!outs.length) return refuse(`#${key.num} was never emailed to you.`);
      const out = outs.find(o => sameKey(o.code, key.code));
      if (!out) return refuse(`the code in [${this.bbs.call} #${key.num}:…] is missing or wrong (reply to that email, keeping its subject).`, true);
      if (out.replies >= this.cfg.repliesPerEmail) return refuse(`#${key.num} was already answered ${out.replies} times by email.`);
      const orig = this.bbs.store.getMessage(key.num);
      if (!orig || orig.type !== 'P' || baseCall(orig.to_call) !== u.call) return refuse(`#${key.num} is not personal mail for ${u.call}.`);
      const origin = originBbs(orig.headers);
      to = orig.from_call; at = origin && !this.bbs.isLocal(origin) ? origin : '';
      subj = /^re:/i.test(orig.subject) ? orig.subject : `Re: ${orig.subject}`;
      this.db.prepare('UPDATE email_out SET replies = replies + 1 WHERE msgid = ?').run(out.msgid);
    } else {
      if (!this.cfg.allowNew) return refuse('new messages by email are not allowed here; reply to a message instead.');
      if (!sameKey(u.mailkey, key.code)) return refuse(`the key in [${this.bbs.call}:KEY] is missing or wrong. Your key is on the web page (My account).`, true);
      const [call, ...rest] = key.to.split('@');
      to = baseCall(call); at = rest.join('@');
      if (!isCallsign(to)) return refuse(`"${call}" is not a callsign. Only personal mail can be sent by email, no bulletins.`);
      if (at && badAt(at)) return refuse(`"${at}" is not a BBS address: ${badAt(at)}.`);
      subj = toPacketText(key.subject).trim();
      if (!subj) return refuse('the subject is empty: use [CALL][Your subject].');
    }

    const msg = this.bbs.post({ type: 'P', from: u.call, to, at, subject: subj, body: text, source: '' });
    this.log(from, u.call, subject, `posted #${msg.num} to ${to}${msg.at_bbs ? '@' + msg.at_bbs : ''}`, msg.num);
    bus.info('email', `${u.call} by email: #${msg.num} to ${to}${msg.at_bbs ? ' @ ' + msg.at_bbs : ''}`);
    await this.notice(u, subject, `Posted as personal mail #${msg.num} to ${to}${msg.at_bbs ? ' @ ' + msg.at_bbs : ''}, subject "${msg.subject}".\n`, msgId);
    return `posted #${msg.num}`;
  }

  /** Sysop's test: send one email and log in to the mailbox. */
  async test(to: string): Promise<{ sent: string; mailbox: string }> {
    let sent = 'not tried', mailbox = 'not set';
    if (to) {
      sent = await this.mail({ to, subject: `[${this.bbs.call}] Email test`, body: `This is a test from the ${this.bbs.call} BBS email gateway.\n`, autoSubmitted: 'auto-generated' })
        .then(() => 'sent', e => `failed: ${(e as Error).message}`);
    }
    if (this.cfg.imap.host) {
      const c = new ImapClient({ ...this.cfg.imap, user: this.cfg.imap.user || this.cfg.address });
      mailbox = await (async () => { await c.connect(); await c.login(); await c.select('INBOX'); const n = (await c.search('UNSEEN')).length; await c.logout(); return `ok, ${n} unread`; })()
        .catch(e => { c.close(); return `failed: ${(e as Error).message}`; });
    }
    return { sent, mailbox };
  }
}
