/**
 * File Name smtp.ts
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
 * Purpose : Sends one email through the computer's own mail server.
 *
 * Plain SMTP to the computer's own mail relay (Postfix on 127.0.0.1:25 on the lab VM),
 * as in DXCluster-NG's alerts. No packages needed.
 */
import net from 'node:net';
import os from 'node:os';

/** The server that takes our mail. */
export interface MailServer { host: string; port: number }

/** One email to send. */
export interface OutMail {
  from: string;          // address only
  fromName?: string;
  to: string;
  subject: string;
  body: string;
  replyTo?: string;
  messageId?: string;    // <...@...>
  inReplyTo?: string;
  autoSubmitted?: 'auto-generated' | 'auto-replied';
}

const clean = (s: string) => s.replace(/[\r\n]+/g, ' ').trim();

/** RFC 2047 for headers that are not plain ASCII */
export function encodeHeader(s: string): string {
  const c = clean(s);
  return /^[\x20-\x7e]*$/.test(c) ? c : `=?UTF-8?B?${Buffer.from(c, 'utf8').toString('base64')}?=`;
}

/**
 * The email as it goes over the line. Line ends are taken out of the headers, so a subject heard on the air cannot
 * add a header of its own.
 */
export function buildMessage(m: OutMail): string {
  const name = m.fromName ? `"${clean(m.fromName).replace(/"/g, '')}" ` : '';
  const head = [
    `From: ${name}<${m.from}>`, `To: <${m.to}>`, `Subject: ${encodeHeader(m.subject)}`,
    `Date: ${new Date().toUTCString().replace('GMT', '+0000')}`,
    m.messageId ? `Message-ID: ${m.messageId}` : '',
    m.inReplyTo ? `In-Reply-To: ${m.inReplyTo}` : '', m.inReplyTo ? `References: ${m.inReplyTo}` : '',
    m.replyTo ? `Reply-To: <${m.replyTo}>` : '',
    'MIME-Version: 1.0', 'Content-Type: text/plain; charset=utf-8', 'Content-Transfer-Encoding: 8bit',
    m.autoSubmitted ? `Auto-Submitted: ${m.autoSubmitted}` : '',
  ].filter(Boolean);
  const body = m.body.replace(/\r/g, '').split('\n').map(l => (l.startsWith('.') ? '.' + l : l));
  return [...head, '', ...body].join('\r\n');
}

/** Send one plain-text email. Resolves when the server accepted it; throws with its answer otherwise. */
export function sendMail(srv: MailServer, m: OutMail, timeoutMs = 20000): Promise<void> {
  for (const a of [m.from, m.to]) if (!/^[^\s<>@]+@[^\s<>@]+$/.test(a)) return Promise.reject(new Error(`bad address ${a}`));
  return new Promise((resolve, reject) => {
    const sock = net.connect(srv.port, srv.host);
    sock.setEncoding('latin1');
    sock.setTimeout(timeoutMs);
    const data = buildMessage(m);
    const steps: [number, string | null][] = [
      [220, `EHLO ${os.hostname()}`], [250, `MAIL FROM:<${m.from}>`], [250, `RCPT TO:<${m.to}>`], [250, 'DATA'], [354, `${data}\r\n.`], [250, 'QUIT'], [221, null],
    ];
    let buf = '', i = 0, done = false;
    const fail = (e: Error) => { if (done) return; done = true; sock.destroy(); reject(e); };
    sock.on('data', (d: string) => {
      buf += d;
      const last = buf.split('\r\n').reverse().find(l => /^\d{3} /.test(l));
      if (!last) return;
      buf = '';
      const code = Number(last.slice(0, 3));
      const [want, send] = steps[i];
      if (code !== want) { fail(new Error(`mail server said: ${last}`)); return; }
      i++;
      if (send === null) { done = true; sock.end(); resolve(); return; }
      sock.write(send + '\r\n', 'utf8');
    });
    sock.on('timeout', () => fail(new Error('mail server did not answer')));
    sock.on('error', e => fail(e));
    sock.on('close', () => { if (!done) fail(new Error('mail server closed the connection')); });
  });
}
