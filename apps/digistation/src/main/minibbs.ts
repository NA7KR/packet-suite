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
 * Purpose : Lists and downloads mail on a connected BBS.
 *
 * Mini BBS: on a connected BBS session, list the messages, keep the list, and download
 * personal mail, messages matching the user's TO / subject rules, and picked messages.
 * FBB-NG (SID [FBBNG-…]) sends them compressed with RC (one FBB B1 LZHUF block each);
 * other BBSs are read with R. Before that, personal mail the user read and deleted here is
 * killed on the BBS (K). Downloaded text goes through the 7PLUS collector, so 7PLUS parts in
 * mail become files by themselves.
 */
import { EventEmitter } from 'node:events';
import type { MailEvent, MailState } from '../shared/types';
import type { Session } from './session';
import { MailStore, killAnswer, parseListing, toDownload } from './maillist';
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
  private command(s: Session, line: string, opts: { quietMs?: number; maxIdleMs?: number; done?: (b: Buffer) => boolean } = {}): Promise<Buffer> {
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
        if (idle >= quiet && total > 0 && !opts.done && atMore(tail)) { s.writeCmd(''); last = Date.now(); return; }
        if (idle > maxIdle) { finish(); reject(new Error(`no answer to "${line}"`)); }
      }, 150);
      const finish = () => { clearInterval(timer); s.tap = null; };
      s.tap = d => { chunks.push(d); total += d.length; last = Date.now(); };
      s.writeCmd(line);
    });
  }

  /** Kill what the user read and deleted here. A message leaves the queue only when the BBS has answered for it. */
  private async sendKills(s: Session, st: MailState, check: () => void): Promise<number> {
    const nums = [...(st.kills ?? [])];
    if (!nums.length) return 0;
    this.status(st, `deleting ${nums.length} on the BBS…`, true, s);
    let killed = 0;
    for (const n of nums) {
      check();
      if (!st.kills?.includes(n)) continue;   // the user changed their mind meanwhile
      const a = killAnswer((await this.command(s, `K ${n}`)).toString('latin1'));
      if (!a) { s.notice(`Mail: no clear answer to "K ${n}"; will try again next time`, 'warn'); break; }
      st.kills = (st.kills ?? []).filter(x => x !== n);
      if (a === 'refused') s.notice(`Mail: the BBS would not delete message ${n}`, 'warn');
      else { const row = st.rows.find(x => x.num === n); if (row) row.ts = row.ts[0] + 'K'; }
      if (a === 'killed') killed++;
      this.store.save(st);
    }
    return killed;
  }

  /** Kill, list, then download (killsOnly: just the first). Safe to call again while running (ignored). */
  async run(s: Session, why: 'connect' | 'user' = 'user', killsOnly = false): Promise<void> {
    if (this.busy.has(s.id) || !s.connected) return;
    this.busy.add(s.id);
    this.stopFlag.delete(s.id);
    const st = this.store.get(s.profile.id, s.profile.name);
    const check = () => { if (this.stopFlag.has(s.id)) throw new Stopped(); if (!s.connected) throw new Error('link closed'); };
    try {
      const killed = await this.sendKills(s, st, check);
      const gone = killed ? `${killed} deleted on the BBS` : '';
      if (killsOnly) {
        this.status(st, gone ? `✔ ${gone}` : 'nothing deleted on the BBS', false, s);
        if (why === 'connect') s.writeCmd('');
        return;
      }
      check();
      const greet = s.greetingText();
      const fbbng = /\[FBBNG-/i.test(greet);
      const fbbFamily = fbbng || /\[FBB-/i.test(greet);
      const cmd = fbbFamily ? (st.lastNum > 0 ? `L ${st.lastNum + 1}-` : 'LL 200') : 'L';
      this.status(st, `listing (${cmd})…`, true, s);
      const listing = (await this.command(s, cmd)).toString('latin1');
      check();
      const added = this.store.merge(st, parseListing(listing));
      st.lastRefresh = Date.now();
      this.store.save(st);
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
          for (const m of r.messages) {
            const head = [
              `From: ${m.from}`, `To  : ${m.to}${m.at ? ' @ ' + m.at : ''}`, `Type/Status: ${m.ts}`,
              `Date/Time  : ${new Date(m.created).toISOString().replace('T', ' ').slice(0, 16)}Z`, `Bid        : ${m.bid}`,
              `Message #  : ${m.num}`, `Title      : ${m.title}`, '',
            ].join('\n');
            const text = `${head}\n${m.text.replace(/\s+$/, '')}\n`;
            plain += Buffer.byteLength(m.text, 'latin1');
            this.store.saveText(st, m.num, text, true);
            this.feed7plus(s, text);
            got++;
          }
          for (const n of r.none) { st.picks = st.picks.filter(x => x !== n); const row = st.rows.find(x => x.num === n); if (row) row.ts = row.ts[0] + 'K'; }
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
          if (/does not exist|no such|not found|invalid/i.test(text.slice(0, 200)) && text.length < 300) {
            const row = st.rows.find(x => x.num === n); if (row) row.ts = row.ts[0] + 'K';
            st.picks = st.picks.filter(x => x !== n);
            continue;
          }
          wire += raw.length; plain += raw.length;
          this.store.saveText(st, n, text, false);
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

  /** After connecting: wait for the first BBS prompt (login done), then run. Without "On connect" only waiting deletes are sent. */
  async whenReady(s: Session) {
    const pending = () => !!this.store.get(s.profile.id, s.profile.name).kills?.length;
    if (!s.profile.mailAuto && !pending()) return;
    const t0 = Date.now();
    while (Date.now() - t0 < 90_000) {
      await sleep(500);
      if (!s.connected) return;
      if (Date.now() - s.lastRx > 1500 && atPrompt(s.tailText())) {
        if (s.profile.mailAuto || pending()) await this.run(s, 'connect', !s.profile.mailAuto);
        return;
      }
    }
  }
}
