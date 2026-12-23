/**
 * File Name imap.ts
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
 * Purpose : Reads the mailbox. Only the few IMAP commands the gateway needs.
 *
 * A small IMAP4rev1 client for the email gateway: log in, find unread mail, fetch it,
 * mark it read, delete old mail. TLS by default (port 993). No packages needed.
 */
import net from 'node:net';
import tls from 'node:tls';

/** Where the mailbox is and how to sign in. */
export interface ImapOptions { host: string; port: number; tls: boolean; user: string; pass: string; timeoutMs?: number }

/** One server response line, with any {n} literals it carried. */
interface Resp { text: string; literals: Buffer[] }

/** One connection; one command at a time. */
export class ImapClient {
  private sock!: net.Socket;
  private buf: Buffer = Buffer.alloc(0);
  private seq = 0;
  private pending: { tag: string; got: Resp[]; resolve: (r: { status: string; text: string; items: Resp[] }) => void; reject: (e: Error) => void } | null = null;
  private greeting: ((r: Resp) => void) | null = null;
  private cur: Resp | null = null;
  private need = 0;
  private closedErr: Error | null = null;

  constructor(private o: ImapOptions) {}

  /** Open the connection and wait for the server's greeting. */
  connect(): Promise<void> {
    return new Promise((resolve, reject) => {
      const onErr = (e: Error) => { this.fail(e); reject(e); };
      this.sock = this.o.tls
        ? tls.connect({ host: this.o.host, port: this.o.port, servername: this.o.host })
        : net.connect(this.o.port, this.o.host);
      this.sock.setTimeout(this.o.timeoutMs ?? 30000);
      this.sock.on('timeout', () => this.sock.destroy(new Error('mail server did not answer')));
      this.sock.once('error', onErr);
      this.sock.on('close', () => this.fail(new Error('mail server closed the connection')));
      this.sock.on('data', (d: Buffer) => this.onData(d));
      this.greeting = r => {
        this.sock.off('error', onErr);
        this.sock.on('error', e => this.fail(e));
        if (/^\* (OK|PREAUTH)/i.test(r.text)) resolve(); else reject(new Error(`mail server: ${r.text}`));
      };
    });
  }

  /** The connection is lost: the command that waits gets this error, and so does every later one. */
  private fail(e: Error) {
    if (this.closedErr) return;
    this.closedErr = e;
    const p = this.pending; this.pending = null;
    p?.reject(e);
  }

  /** Cut what comes in into answers. "{n}" at the end of a line means that n raw bytes follow; those are kept apart. */
  private onData(d: Buffer) {
    this.buf = this.buf.length ? Buffer.concat([this.buf, d]) : d;
    for (;;) {
      if (this.need > 0) {
        if (this.buf.length < this.need) return;
        this.cur!.literals.push(this.buf.subarray(0, this.need));
        this.buf = this.buf.subarray(this.need);
        this.need = 0;
        continue;
      }
      const i = this.buf.indexOf('\r\n');
      if (i < 0) return;
      const line = this.buf.subarray(0, i).toString('latin1');
      this.buf = this.buf.subarray(i + 2);
      if (!this.cur) this.cur = { text: line, literals: [] }; else this.cur.text += line;
      const lit = /\{(\d+)\}$/.exec(line);
      if (lit) { this.need = Number(lit[1]); this.cur.text += `{${this.cur.literals.length}}`; if (this.need === 0) this.cur.literals.push(Buffer.alloc(0)); continue; }
      const r = this.cur; this.cur = null;
      this.onResp(r);
    }
  }

  /** One whole answer: the greeting, a data line, or the end of our command. */
  private onResp(r: Resp) {
    if (this.greeting) { const g = this.greeting; this.greeting = null; g(r); return; }
    const p = this.pending;
    if (!p) return;
    if (r.text.startsWith(p.tag + ' ')) {
      this.pending = null;
      const m = /^\S+ (OK|NO|BAD)\s*(.*)$/i.exec(r.text);
      p.resolve({ status: (m?.[1] ?? 'BAD').toUpperCase(), text: m?.[2] ?? r.text, items: p.got });
    } else p.got.push(r);
  }

  /** Send one command; resolves with the untagged responses, throws unless OK. */
  cmd(command: string): Promise<Resp[]> {
    if (this.closedErr) return Promise.reject(this.closedErr);
    const tag = `A${++this.seq}`;
    return new Promise<{ status: string; text: string; items: Resp[] }>((resolve, reject) => {
      this.pending = { tag, got: [], resolve, reject };
      this.sock.write(`${tag} ${command}\r\n`);
    }).then(r => {
      if (r.status !== 'OK') throw new Error(`mail server: ${command.split(' ')[0]} ${r.status} ${r.text}`.slice(0, 200));
      return r.items;
    });
  }

  /** A text in quotes, as IMAP wants it. */
  static quote(s: string): string { return `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`; }

  /** Sign in. A line end in the name or password would start a command of its own, so that is refused. */
  async login() {
    if (/[\r\n\0]/.test(this.o.user + this.o.pass)) throw new Error('bad characters in the mail login');
    await this.cmd(`LOGIN ${ImapClient.quote(this.o.user)} ${ImapClient.quote(this.o.pass)}`);
  }

  /** Open a mailbox. */
  async select(box = 'INBOX') { await this.cmd(`SELECT ${ImapClient.quote(box)}`); }

  /** The numbers (UIDs) of the mail that fits. */
  async search(criteria: string): Promise<number[]> {
    const items = await this.cmd(`UID SEARCH ${criteria}`);
    const out: number[] = [];
    for (const r of items) { const m = /^\* SEARCH\s*(.*)$/i.exec(r.text); if (m) out.push(...m[1].trim().split(/\s+/).filter(Boolean).map(Number)); }
    return out;
  }

  /** The whole message, without setting \Seen. */
  async fetch(uid: number): Promise<Buffer | null> {
    const items = await this.cmd(`UID FETCH ${uid} (BODY.PEEK[])`);
    for (const r of items) if (/FETCH/i.test(r.text) && r.literals.length) return r.literals[0];
    return null;
  }

  /** Mark one mail, for example as read or deleted. */
  async addFlags(uid: number, flags: string) { await this.cmd(`UID STORE ${uid} +FLAGS.SILENT (${flags})`); }
  /** Remove what is marked deleted. */
  async expunge() { await this.cmd('EXPUNGE'); }

  /** Say goodbye and close. */
  async logout() {
    try { await this.cmd('LOGOUT'); } catch { /* closing anyway */ }
    this.sock.destroy();
  }

  /** Close at once. */
  close() { this.sock?.destroy(); }
}

/** IMAP date for SEARCH BEFORE: 1-Nov-2026 */
export function imapDate(d: Date): string {
  const mon = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getUTCMonth()];
  return `${d.getUTCDate()}-${mon}-${d.getUTCFullYear()}`;
}
