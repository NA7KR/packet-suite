/**
 * File Name notify.ts
 * NA7KR Packet Suite - DXCluster-NG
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
 * Part of : Alerts
 * Purpose : Sends an alert by email or to a phone or another program.
 *
 * Alert delivery: email over plain SMTP (on the lab VM: the local Postfix, which relays
 * like every other host) and ntfy push notifications (free phone app, ntfy.sh or self-hosted).
 * No packages needed.
 */
import net from 'node:net';
import os from 'node:os';

/** Where to hand in email, and who it is from. */
export interface MailServer { host: string; port: number; from: string }

/** Send one plain-text email. Resolves when the server accepted it; throws with its answer otherwise. */
export function sendMail(srv: MailServer, to: string, subject: string, body: string, timeoutMs = 20000): Promise<void> {
  return new Promise((resolve, reject) => {
    const sock = net.connect(srv.port, srv.host);
    sock.setEncoding('latin1');
    sock.setTimeout(timeoutMs);
    const from = srv.from || `dxcluster@${os.hostname()}`;
    const clean = (s: string) => s.replace(/[\r\n]+/g, ' ').trim();
    const data = [
      `From: DX Cluster <${from}>`, `To: <${to}>`, `Subject: ${clean(subject)}`,
      `Date: ${new Date().toUTCString().replace('GMT', '+0000')}`, 'MIME-Version: 1.0', 'Content-Type: text/plain; charset=utf-8',
      'Content-Transfer-Encoding: 8bit', 'Auto-Submitted: auto-generated', '',
      ...body.replace(/\r/g, '').split('\n').map(l => (l.startsWith('.') ? '.' + l : l)),
    ].join('\r\n');
    const steps: [number, string | null][] = [
      [220, `EHLO ${os.hostname()}`], [250, `MAIL FROM:<${from}>`], [250, `RCPT TO:<${to}>`], [250, 'DATA'], [354, `${data}\r\n.`], [250, 'QUIT'], [221, null],
    ];
    let buf = '', i = 0, done = false;
    const fail = (e: Error) => { if (done) return; done = true; sock.destroy(); reject(e); };
    sock.on('data', (d: string) => {
      buf += d;
      // a reply is complete when a line has "NNN " (not "NNN-")
      const lines = buf.split('\r\n');
      const last = lines.reverse().find(l => /^\d{3} /.test(l));
      if (!last) return;
      buf = '';
      const code = Number(last.slice(0, 3));
      const [want, send] = steps[i];
      if (code !== want) { fail(new Error(`mail server said: ${last}`)); return; }
      i++;
      if (send === null) { done = true; sock.end(); resolve(); return; }
      sock.write(send + '\r\n');
      if (i === 5) { /* after DATA's 354 we sent the message; next reply is 250 */ }
    });
    sock.on('timeout', () => fail(new Error('mail server did not answer')));
    sock.on('error', e => fail(e));
    sock.on('close', () => { if (!done) fail(new Error('mail server closed the connection')); });
  });
}

/** How a user wants phone/app alerts. Each user picks one. */
export interface PushPrefs {
  type: 'none' | 'ntfy' | 'pushover' | 'telegram' | 'discord' | 'webhook';
  ntfyTopic?: string;
  pushoverUser?: string;
  pushoverToken?: string;
  telegramToken?: string;
  telegramChat?: string;
  discordUrl?: string;
  /** Home Assistant / Node-RED / anything that takes a JSON POST */
  webhookUrl?: string;
}

/** Fields that are secrets: never sent back to the browser in full. */
export const PUSH_SECRETS = ['pushoverUser', 'pushoverToken', 'telegramToken', 'discordUrl', 'webhookUrl'] as const;

/** One request to a service; fails with what the service said. */
async function post(url: string, body: string | URLSearchParams, headers: Record<string, string>, what: string) {
  const r = await fetch(url, { method: 'POST', body, headers, signal: AbortSignal.timeout(15000) });
  if (!r.ok) throw new Error(`${what} answered ${r.status} ${(await r.text()).slice(0, 160)}`);
}

/** Send one alert the way the user chose. extra: the spot details for webhooks. */
export async function sendPush(p: PushPrefs, ntfyServer: string, title: string, body: string, extra: Record<string, unknown> = {}): Promise<void> {
  switch (p.type) {
    case 'ntfy':
      if (!p.ntfyTopic) throw new Error('no ntfy topic set');
      return sendNtfy(ntfyServer, p.ntfyTopic, title, body);
    case 'pushover':
      if (!p.pushoverUser || !p.pushoverToken) throw new Error('Pushover needs your user key and an app token');
      return post('https://api.pushover.net/1/messages.json', new URLSearchParams({ token: p.pushoverToken, user: p.pushoverUser, title, message: body, priority: '0' }), {}, 'Pushover');
    case 'telegram':
      if (!p.telegramToken || !p.telegramChat) throw new Error('Telegram needs the bot token and your chat ID');
      if (!/^\d+:[A-Za-z0-9_-]{20,}$/.test(p.telegramToken)) throw new Error('that does not look like a Telegram bot token');
      return post(`https://api.telegram.org/bot${p.telegramToken}/sendMessage`, JSON.stringify({ chat_id: p.telegramChat, text: `${title}\n${body}` }), { 'content-type': 'application/json' }, 'Telegram');
    case 'discord':
      if (!p.discordUrl || !/^https:\/\/(discord\.com|discordapp\.com)\/api\/webhooks\//.test(p.discordUrl)) throw new Error('Discord needs a channel webhook URL (https://discord.com/api/webhooks/…)');
      return post(p.discordUrl, JSON.stringify({ content: `**${title}**\n${body}` }), { 'content-type': 'application/json' }, 'Discord');
    case 'webhook':
      if (!p.webhookUrl || !/^https?:\/\//.test(p.webhookUrl)) throw new Error('no webhook URL set');
      return post(p.webhookUrl, JSON.stringify({ title, message: body, ...extra }), { 'content-type': 'application/json' }, 'The webhook');
    default:
      throw new Error('no phone/app alerts chosen');
  }
}

/** One ntfy notification. server like https://ntfy.sh, topic is the private topic name. */
export async function sendNtfy(server: string, topic: string, title: string, body: string, tags = 'radio'): Promise<void> {
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(topic)) throw new Error('ntfy topic may only have letters, digits, - and _');
  const url = `${server.replace(/\/+$/, '')}/${topic}`;
  const r = await fetch(url, {
    method: 'POST', body,
    headers: { Title: title.replace(/[^\x20-\x7e]/g, ''), Tags: tags, Priority: 'high' },
    signal: AbortSignal.timeout(15000),
  });
  if (!r.ok) throw new Error(`ntfy answered ${r.status} ${(await r.text()).slice(0, 120)}`);
}
