/**
 * File Name minibbs.ts
 * DigiStation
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
 * Part of : Main process – Mail
 * Purpose : Sends, lists, downloads and deletes mail on a connected BBS.
 *
 * Mini BBS: on a connected BBS session, send what waits in the Outbox, kill what the user deleted here (K), list the
 * messages, and download personal mail, messages matching the user's TO / subject rules, and picked messages.
 * FBB-NG (SID [FBBNG-…]) sends them compressed with RC (one FBB B1 LZHUF block each);
 * other BBSs are read with R. Downloaded text goes through the 7PLUS collector, so 7PLUS parts in
 * mail become files by themselves.
 *
 * Sending never guesses: a message goes to Sent only when the BBS has said it has it. If the link is lost after the text went
 * out, nobody knows, so it stays in the Outbox and only the user can send it again: no message goes out twice by itself.
 */
import { EventEmitter } from 'node:events';
import type { MailEvent, MailState } from '../shared/types';
import type { Session } from './session';
import { asksTitle, isBbsGreeting, killAnswer, notABbs, parseListing, sendAnswer, toDownload } from './maillist';
import type { MailStore, NewMail } from './mailfile';
import { listDate, wireLine, wireLines } from '../shared/mailtext';
import { SevenPlusStream, SevenPlusStore, PartEvent } from './collector';
import { lzhufDecode } from './lzhuf';

const SOH = 1, STX = 2, EOT = 4;
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

/** Thrown inside a run when the user pressed Stop. */
class Stopped extends Error {}

/** A message FBB-NG sent compressed. */
export interface RcMessage { num: number; ts: string; from: string; to: string; at: string; bid: string; created: number; size: number; title: string; text: string }

/** Parse RC output: "#RC# …" lines and B1 blocks. Throws on a damaged block. */
export function parseRc(b: Buffer): { messages: RcMessage[]; none: number[]; end: boolean } {
  const messages: RcMessage[] = [], none: number[] = [];
  let i = b.indexOf('#RC# ');
  while (i >= 0 && i < b.length) {
    const eol = b.indexOf(13, i);
    if (eol < 0) break;
    const parts = b.subarray(i, eol).toString('latin1').trim().split(/\s+/);
    i = eol + 1;
    if (b[i] === 10) i++;
    if (parts[1] === 'END') return { messages, none, end: true };
    if (parts[2] === 'NONE') { none.push(Number(parts[1])); i = b.indexOf('#RC# ', i); continue; }
    if (b[i] !== SOH) throw new Error(`message ${parts[1]}: no compressed block`);
    const hl = b[i + 1];
    const hdr = b.subarray(i + 2, i + 2 + hl);
    i += 2 + hl;
    const z = hdr.indexOf(0);
    const title = hdr.subarray(0, z < 0 ? hdr.length : z).toString('latin1');
    const chunks: Buffer[] = [];
    let sum = 0;
    for (;;) {
      if (i >= b.length) throw new Error(`message ${parts[1]}: cut short`);
      const t = b[i];
      if (t === STX) {
        const n = b[i + 1] || 256;
        const d = b.subarray(i + 2, i + 2 + n);
        for (const x of d) sum = (sum + x) & 0xff;
        chunks.push(d);
        i += 2 + n;
      } else if (t === EOT) {
        if (((sum + b[i + 1]) & 0xff) !== 0) throw new Error(`message ${parts[1]}: checksum error`);
        i += 2;
        break;
      } else throw new Error(`message ${parts[1]}: bad block`);
    }
    const text = lzhufDecode(Buffer.concat(chunks), 1).toString('latin1').replace(/\r\n?/g, '\n').replace(/\x1a[\s\S]*$/, '');
    messages.push({
      num: Number(parts[1]), ts: parts[2], from: parts[3], to: parts[4], at: parts[5] === '-' ? '' : parts[5],
      bid: parts[6], created: Number(parts[7]), size: Number(parts[8]), title, text,
    });
    i = b.indexOf('#RC# ', i);
  }
  return { messages, none, end: false };
}

/** "(123) NA7KR-1 BBS >", "de NA7KR>", "=>" … after the link went quiet */
const atPrompt = (t: string) => {
  const last = t.replace(/\s+$/, '').split(/\r\n|\r|\n/).pop() ?? '';
  return /[>]\s*$/.test(last) && last.length < 80;
};
const atMore = (t: string) => /(more|continue|next page|<cr>|\(y\/n\)|\bY\/N\b)[^\n]{0,30}$/i.test(t.replace(/\s+$/, '').slice(-60));

/** Works the BBS for the user. One run at a time for each session. */
export class MiniBbs extends EventEmitter {
  private busy = new Set<string>();
  private stopFlag = new Set<string>();
  /** connections the user asked mail from while they were not up: everything is done once the BBS answers */
  private asked = new Set<string>();

  constructor(private store: MailStore, private sevenPlus: SevenPlusStore, private mycall: () => string) { super(); }

  /** Whether a run is going on in this session. */
  isBusy(sessionId: string) { return this.busy.has(sessionId); }
  /** Stops the run after the command it is waiting for. */
  stop(sessionId: string) { if (this.busy.has(sessionId)) this.stopFlag.add(sessionId); }

  /** Tells the mail window, and the terminal too when the session is given. */
  private status(st: MailState, status: string, busy: boolean, s?: Session) {
    this.emit('mail', { profileId: st.profileId, status, busy } satisfies MailEvent);
    if (s && status) s.notice(`Mail: ${status}`);
  }

  /** Send one line and collect everything until the BBS prompt comes back (quiet link + "…>"). */
  private command(s: Session, line: string, opts: { quietMs?: number; maxIdleMs?: number; done?: (b: Buffer) => boolean; until?: (tail: string) => boolean } = {}): Promise<Buffer> {
    const quiet = opts.quietMs ?? 900, maxIdle = opts.maxIdleMs ?? 120_000;
    return new Promise((resolve, reject) => {
      const chunks: Buffer[] = [];
      let last = Date.now(), total = 0;
      const timer = setInterval(() => {
        if (!s.connected) { finish(); reject(new Error('link closed')); return; }
        const idle = Date.now() - last;
        const buf = Buffer.concat(chunks);
        const tail = buf.subarray(Math.max(0, buf.length - 200)).toString('latin1');
        if (idle >= quiet && total > 0 && (opts.done ? opts.done(buf) : true) && atPrompt(tail)) { finish(); resolve(buf); return; }
        if (idle >= quiet && total > 0 && opts.until?.(tail)) { finish(); resolve(buf); return; }
        if (idle >= quiet && total > 0 && !opts.done && !opts.until && atMore(tail)) { s.writeCmd(''); last = Date.now(); return; }
        if (idle > maxIdle) { finish(); reject(new Error(`no answer to "${line}"`)); }
      }, 150);
      const finish = () => { clearInterval(timer); s.tap = null; };
      s.tap = d => { chunks.push(d); total += d.length; last = Date.now(); };
      s.writeCmd(line);
    });
  }

  /**
   * Sends one message: "SP call", the title, the text, "/EX". Gives false when this is not the BBS (a node on the way), so that
   * the rest waits too.
   */
  private async sendOne(s: Session, st: MailState, m: { id: number; to: string; at: string; subject: string; text: string }): Promise<boolean> {
    const utf8 = s.profile.charset === 'utf8';
    const say = (b: Buffer) => b.toString('latin1').split(/[\r\n]+/).map(l => l.trim()).filter(l => l && !/>$/.test(l)).slice(-3).join(' ').slice(0, 200);
    if (!this.store.startSending(m.id)) return true;   // taken back meanwhile
    let textOut = false;
    try {
      const ask = await this.command(s, `SP ${m.to}${m.at ? '@' + m.at : ''}`, { until: t => !atPrompt(t) && asksTitle(t) });
      const asked = ask.toString('latin1');
      if (atPrompt(asked) || !asksTitle(asked)) {
        if (notABbs(asked)) {
          this.store.notSent(m.id, 'queued', '');
          s.notice('Mail: this is not the BBS yet. What is in the Outbox waits: press Send / Receive in Mail once you are on the BBS.', 'warn');
          return false;
        }
        this.store.notSent(m.id, 'failed', `The BBS did not take it: ${say(ask) || 'no reason given'}`);
        return true;
      }
      // the BBS now asks for the text, in its own words and language: anything that is not its command prompt
      const title = await this.command(s, wireLine(m.subject, utf8), { quietMs: 1200, until: t => !atPrompt(t) });
      const next = title.subarray(-200).toString('latin1');
      if (atPrompt(next) && !/\/ex\b|ctrl|\^z/i.test(next)) { this.store.notSent(m.id, 'failed', `The BBS did not take the subject: ${say(title)}`); return true; }
      textOut = true;
      s.tap = () => undefined;   // a BBS that echoes would fill the terminal with it
      if (!(await s.writeLines(wireLines(m.text, utf8)))) throw new Error('link closed');
      const a = sendAnswer((await this.command(s, '/EX', { quietMs: 1200 })).toString('latin1'));
      if (a.ok === 'sent') this.store.sent(m.id, a.num, a.bid);
      else if (a.ok === 'refused') this.store.notSent(m.id, 'failed', `The BBS did not take it: ${a.said}`);
      else this.store.notSent(m.id, 'unsure', `The BBS did not say clearly that it has it${a.said ? `: ${a.said}` : '.'}`);
      return true;
    } catch (e) {
      // before the text it was certainly not sent, and goes out the next time
      this.store.notSent(m.id, textOut ? 'unsure' : 'queued', textOut ? `The connection ended before the BBS confirmed it (${(e as Error).message}).` : '');
      throw e;
    }
  }

  /** Sends what waits in the Outbox for this BBS; gives how many the BBS has taken. */
  private async sendOutbox(s: Session, st: MailState, check: () => void): Promise<{ sent: number; left: number }> {
    const list = this.store.waiting(st.profileId), ids = new Set(list.map(m => m.id));
    for (const [i, m] of list.entries()) {
      check();
      this.status(st, `sending ${i + 1} of ${list.length}: ${m.to}, ${m.subject}`, true, s);
      if (!(await this.sendOne(s, st, m))) break;
    }
    const left = this.store.list('outbox').filter(m => ids.has(m.id)).length;
    return { sent: list.filter(m => this.store.peek(m.id)?.head.folder === 'sent').length, left };
  }

  /** Kill what the user deleted here. A message leaves the queue only when the BBS has answered for it. */
  private async sendKills(s: Session, st: MailState, check: () => void): Promise<number> {
    const nums = this.store.kills(st.profileId);
    if (!nums.length) return 0;
    this.status(st, `deleting ${nums.length} on the BBS…`, true, s);
    let killed = 0;
    for (const n of nums) {
      check();
      if (!this.store.kills(st.profileId).includes(n)) continue;   // the user changed their mind meanwhile
      const a = killAnswer((await this.command(s, `K ${n}`)).toString('latin1'));
      if (!a) { s.notice(`Mail: no clear answer to "K ${n}"; will try again next time`, 'warn'); break; }
      this.store.killDone(st.profileId, n);
      if (a === 'refused') s.notice(`Mail: the BBS would not delete message ${n}`, 'warn');
      else { const row = st.rows.find(x => x.num === n); if (row) row.ts = row.ts[0] + 'K'; }
      if (a === 'killed') killed++;
      this.store.save(st);
    }
    return killed;
  }

  /** Send, kill, list, then download (waitingOnly: just the first two). Safe to call again while running (ignored). */
  async run(s: Session, why: 'connect' | 'user' = 'user', waitingOnly = false): Promise<void> {
    if (this.busy.has(s.id) || !s.connected) return;
    this.busy.add(s.id);
    this.stopFlag.delete(s.id);
    const st = this.store.get(s.profile.id, s.profile.name);
    const check = () => { if (this.stopFlag.has(s.id)) throw new Stopped(); if (!s.connected) throw new Error('link closed'); };
    try {
      const out = await this.sendOutbox(s, st, check);
      const killed = await this.sendKills(s, st, check);
      const gone = [out.sent ? `${out.sent} sent` : '', out.left ? `${out.left} not sent (see Outbox)` : '', killed ? `${killed} deleted on the BBS` : ''].filter(Boolean).join(', ');
      if (waitingOnly) {
        this.status(st, gone ? `${out.left ? '' : '✔ '}${gone}` : 'nothing sent or deleted', false, s);
        if (why === 'connect') s.writeCmd('');
        return;
      }
      check();
      const greet = s.greetingText();
      const fbbng = /\[FBBNG-/i.test(greet);
      const row = (n: number) => st.rows.find(x => x.num === n);
      const fbbFamily = fbbng || /\[FBB-/i.test(greet);
      const cmd = fbbFamily ? (st.lastNum > 0 ? `L ${st.lastNum + 1}-` : 'LL 200') : 'L';
      this.status(st, `listing (${cmd})…`, true, s);
      const listing = (await this.command(s, cmd)).toString('latin1');
      check();
      const added = this.store.merge(st, parseListing(listing));
      st.lastRefresh = Date.now();
      this.store.save(st);
      this.store.get(st.profileId);   // what was just sent has its number on the BBS now: not to be fetched
      const want = toDownload(st, this.mycall());
      this.status(st, `${added} new in the list${want.length ? `; downloading ${want.length}${fbbng ? ' (compressed)' : ''}…` : ', nothing to download'}`, true, s);
      let got = 0, wire = 0, plain = 0;
      const useRc = fbbng && !st.rcFailed;
      if (useRc) {
        for (let i = 0; i < want.length; i += 20) {
          check();
          const chunk = want.slice(i, i + 20);
          const raw = await this.command(s, `RC ${chunk.join(' ')}`, { done: b => b.includes('#RC# END') || /unknown|what\?|eh\?|huh/i.test(b.subarray(-200).toString('latin1')) });
          if (!raw.includes('#RC# ')) { st.rcFailed = true; st.compressed = false; break; }   // an older FBB-NG: read normally
          st.compressed = true;
          const r = parseRc(raw);
          wire += raw.length;
          this.keep(st, r.messages.map(m => ({ num: m.num, type: m.ts[0], from: m.from, to: m.to, at: m.at, subject: m.title, bid: m.bid, date: m.created, text: m.text.replace(/\s+$/, '') + '\n', compressed: true })));
          for (const m of r.messages) {
            plain += Buffer.byteLength(m.text, 'latin1');
            this.feed7plus(s, m.text);
            got++;
          }
          for (const n of r.none) { st.picks = st.picks.filter(x => x !== n); const gone = row(n); if (gone) gone.ts = gone.ts[0] + 'K'; }
          this.store.save(st);
          this.emit('mail', { profileId: st.profileId, status: `downloaded ${got} of ${want.length}`, busy: true } satisfies MailEvent);
        }
      }
      if (!useRc || st.rcFailed) {
        if (!fbbng) st.compressed = false;
        for (const n of want.filter(x => !st.got[x])) {
          check();
          const raw = (await this.command(s, `R ${n}`)).toString('latin1');
          const text = raw.replace(/\r\n?/g, '\n').replace(/\n[^\n]*>\s*$/, '\n');
          const r = row(n)!;
          if (/does not exist|no such|not found|invalid/i.test(text.slice(0, 200)) && text.length < 300) {
            r.ts = r.ts[0] + 'K';
            st.picks = st.picks.filter(x => x !== n);
            continue;
          }
          wire += raw.length; plain += raw.length;
          this.keep(st, [{ num: n, type: r.ts[0], from: r.from, to: r.to, at: r.at, subject: r.subject, date: listDate(r.date, r.seen), text, compressed: false }]);
          this.feed7plus(s, text);
          got++;
          this.store.save(st);
          this.emit('mail', { profileId: st.profileId, status: `downloaded ${got} of ${want.length}`, busy: true } satisfies MailEvent);
        }
      }
      this.store.save(st);
      const saved = plain > wire && wire > 0 ? ` — ${(wire / 1024).toFixed(1)} kB on the link for ${(plain / 1024).toFixed(1)} kB of text` : '';
      this.status(st, (got ? `✔ ${got} downloaded${saved}` : `✔ list up to date (${st.rows.length} messages)`) + (gone && `, ${gone}`), false, s);
      if (why === 'connect') s.writeCmd('');   // fresh prompt for the user
    } catch (e) {
      this.status(st, e instanceof Stopped ? 'stopped' : `stopped: ${(e as Error).message}`, false, s);
    } finally {
      s.tap = null;
      this.busy.delete(s.id);
      this.stopFlag.delete(s.id);
    }
  }

  /** Puts downloaded messages in their folders; they are not picked any more. */
  private keep(st: MailState, list: NewMail[]) {
    const ids = this.store.addAll(st.profileId, list);
    list.forEach((m, i) => { st.got[m.num] = { id: ids[i], read: false, compressed: m.compressed }; });
    st.picks = st.picks.filter(n => !list.some(m => m.num === n));
  }

  /** 7PLUS parts and correction files inside downloaded mail go to the collector, like on screen. */
  private feed7plus(s: Session, text: string) {
    const st = new SevenPlusStream();
    st.on('part', (p: PartEvent) => {
      const [t] = this.sevenPlus.addPartText(p.text);
      if (!t) return;
      s.notice(t.repeat ? `7PLUS ${t.name} part ${p.header.part}: already decoded earlier, ignored` : t.state === 'decoded' ? `✔ 7PLUS decoded ${t.name} → ${t.savedPath}` : `7PLUS ${t.name}: part ${p.header.part} stored, have ${t.have.length} of ${t.parts}`);
    });
    st.on('correction', (c: string) => { const t = this.sevenPlus.addCorrectionText(c); if (t) s.notice(`7PLUS correction for ${t.name}: ${t.message}`); });
    st.push(Buffer.from(text.replace(/\n/g, '\r\n'), 'latin1'));
    st.flush();
  }

  /** Send / Receive was pressed for a connection that is not up yet: do everything once it is. */
  ask(profileId: string) { this.asked.add(profileId); }
  /** The connection did not come up: what was asked is not done at some later time by surprise. The Outbox still waits. */
  unask(profileId: string): boolean { return this.asked.delete(profileId); }

  /**
   * After connecting: wait for the first BBS prompt (login done), then run. "On connect" is on unless the user has switched it
   * off, but only a BBS is asked for its list by itself: a node or a shell would take it for commands. With it off, only what
   * waits here is done: the Outbox and deletes.
   */
  async whenReady(s: Session) {
    const id = s.profile.id;
    const pending = () => !!this.store.waiting(id).length || !!this.store.kills(id).length;
    const full = () => this.asked.has(id) || (s.profile.mailAuto ?? isBbsGreeting(s.greetingText()));
    if (s.profile.mailAuto === false && !this.asked.has(id) && !pending()) return;
    const t0 = Date.now();
    while (Date.now() - t0 < 90_000) {
      await sleep(500);
      if (!s.connected) return;
      if (Date.now() - s.lastRx > 1500 && atPrompt(s.tailText())) {
        const all = full();
        this.asked.delete(id);
        if (all || pending()) await this.run(s, 'connect', !all);
        return;
      }
    }
    if (this.asked.delete(id)) this.status(this.store.get(id, s.profile.name), 'the BBS did not show its prompt; press Send / Receive once you are on it', false, s);
  }
}
