/**
 * File Name link.ts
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
 * Part of : Links
 * Purpose : Calls other chat servers, and answers when they call.
 *
 * Links to other chat servers over telnet: straight to another Chat-NG, to a
 * BPQ telnet port (log in, then node commands, then the chat application), or
 * through a packet node such as URONode-NG (C <node>, then its chat alias).
 */
import { Channel } from './channel';
import { telnetConnect } from './transports/telnet';
import { bus } from './bus';
import { ChatServer, FMT, LINK_VERSION, VERSION, toWire } from './chat';
import type { ChatLink } from './config';

/** What we say when a station connects; BPQ chat servers wait for "[BPQChatServer-" before sending *RTL. */
export const SID = `[BPQChatServer-${VERSION}-ChatNG]`;

/** Lines from the node path that mean the connect failed (BPQ's list). */
const FAIL = ['BUSY', 'FAILURE', 'SORRY', 'INVALID', 'RETRIED', 'NO CONNECTION TO', 'ERROR - ', 'UNABLE TO CONNECT', 'DISCONNECTED', 'FAILED TO CONNECT', 'REJECTED'];
/** Lines that mean a step of the connect script worked. */
const STEP_OK = [' CONNECTED', 'PACLEN', 'IDLETIME', 'OK', '###LINK MADE', 'VIRTUAL CIRCUIT ESTABLISHED'];

/** One link to another chat server, from the call until it closes. */
export class LinkCircuit {
  state: 'setup' | 'wait' | 'up' | 'closed' = 'setup';
  /** chat nodes reached through this link (calls) */
  readonly nodes = new Set<string>();
  since = Date.now();
  lastRx = Date.now();
  pollSent = 0;
  supportsPolls = 0;
  rtt = 0;
  framesIn = 0;
  framesOut = 0;

  constructor(readonly server: ChatServer, public link: ChatLink, readonly ch: Channel, readonly outgoing: boolean) {}

  /** One frame (or line) to the other end, ended with CR as BPQ does. */
  send(line: string) {
    if (this.ch.closed) return;
    this.framesOut++;
    this.ch.writeBin(Buffer.from(toWire(line) + '\r', 'latin1'));
  }

  /** End the link. Our users are signed off at the other side first. */
  close(reason: string) {
    if (this.state === 'closed') return;
    // our users leave the other side tidily before the disconnect
    if (this.state === 'up') for (const u of this.server.users.values()) if (u.via !== this) this.send(`${FMT}L${u.node} ${u.call} ${u.name.replace(/\s+/g, '_') || '?_name'} ${u.qth || '?'}`);
    this.server.linkDown(this, reason);
    setTimeout(() => this.ch.disconnect(), 300);
  }

  /** Frames until the link closes. */
  async run() {
    while (!this.ch.closed && this.state === 'up') {
      const line = await this.ch.readLine();
      if (line === null) break;
      if (!line) continue;
      this.framesIn++;
      try { this.server.linkRx(this, line); } catch (e) { bus.error('link', `${this.link.call}: ${(e as Error).stack}`); }
    }
    if (this.state !== 'closed') this.server.linkDown(this, this.ch.closed ? 'disconnected' : 'closed');
    if (!this.ch.closed) this.ch.disconnect();
  }

  /** The link as the web page shows it. */
  info() {
    return {
      call: this.link.call, alias: this.link.alias, state: this.state, outgoing: this.outgoing, since: this.since,
      nodes: [...this.nodes], rtt: this.supportsPolls ? this.rtt : null, framesIn: this.framesIn, framesOut: this.framesOut,
      users: [...this.server.users.values()].filter(u => u.via === this).length,
    };
  }
}

const sub = (s: string, server: ChatServer) => s.replace(/\$C/g, server.call).replace(/\$A/g, server.alias);

/** Call another chat server; resolves when the link is up or has failed. */
export async function dialLink(server: ChatServer, link: ChatLink): Promise<void> {
  const label = `${link.alias || link.call}:${link.call}`;
  let ch: Channel | null = null;
  /** It did not work: note why and hang up. */
  const fail = (why: string) => {
    bus.warn('link', `chat link to ${label} failed: ${why}`);
    server.setLinkState(link, 'failed', why);
    if (ch && !ch.closed) ch.disconnect();
  };
  try {
    bus.info('link', `connecting to chat node ${label} via ${link.connect.host}:${link.connect.port}`);
    ch = await telnetConnect(link.connect.host, link.connect.port, server.call, 30_000);
  } catch (e) { fail((e as Error).message); return; }
  const deadline = Date.now() + 90_000;
  const left = () => Math.max(1000, deadline - Date.now());

  // 1. telnet login
  for (const step of link.connect.login) {
    if (step.expect && !(await ch.expect(step.expect, Math.min(30_000, left())))) { fail(`no "${step.expect}" from ${link.connect.host}`); return; }
    if (step.send) ch.writeBin(Buffer.from(sub(step.send, server) + '\r', 'latin1'));
  }

  // 2. node commands, one each time the last one connected; then the chat server's [BPQChatServer-…] line, *RTL and OK
  const script = link.connect.script.map(s => sub(s, server));
  let next = 0, rtlSent = false, version = '';
  if (script.length) ch.writeBin(Buffer.from(script[next++] + '\r', 'latin1'));
  for (;;) {
    const line = await ch.readLine(left());
    if (line === null) { fail(ch.closed ? 'disconnected during the link set-up' : 'timed out during the link set-up'); return; }
    const U = line.toUpperCase();
    if (rtlSent) {
      if (U.startsWith('OK')) break;
      if (U.startsWith(FMT)) continue; // its keepalive can come first
      fail(`unexpected answer to *RTL: ${line.slice(0, 80)}`); return;
    }
    if (U.startsWith('[BPQCHATSERVER-')) {
      version = line.slice(15).replace(/\].*$/, '');
      ch.writeBin(Buffer.from('*RTL\r', 'latin1'));
      ch.writeBin(Buffer.from(`${FMT}K${server.call} ${link.call} ${LINK_VERSION}\r`, 'latin1'));
      rtlSent = true;
      continue;
    }
    if (FAIL.some(w => U.includes(w)) && !(U.includes('DOWNLINK') && U.includes('ATTEMPTING'))) { fail(line.slice(0, 100)); return; }
    if (STEP_OK.some(w => U.includes(w)) && next < script.length) ch.writeBin(Buffer.from(script[next++] + '\r', 'latin1'));
  }

  const c = new LinkCircuit(server, link, ch, true);
  c.pollSent = Date.now(); // our keepalive was a poll
  if (!server.linkUp(c, version)) { fail('its node is already reached through another link'); return; }
  void c.run();
}

/**
 * Someone connected and gave a link's callsign: send our [BPQChatServer-…]
 * line and wait for *RTL. Returns when the link ends.
 */
export async function acceptLink(server: ChatServer, link: ChatLink, ch: Channel): Promise<void> {
  const c = new LinkCircuit(server, link, ch, false);
  c.state = 'wait';
  // CR first: through a node the caller also saw our "Callsign : " prompt, which has no end of line
  ch.writeBin(Buffer.from('\r' + SID + '\r', 'latin1'));
  for (;;) {
    const line = await ch.readLine(60_000);
    if (line === null) { ch.disconnect(); return; }
    if (line.startsWith('*RTL')) break;
    if (/^\[.*\]$/.test(line.trim())) continue; // its own SID
    if (!line.trim()) continue;
    ch.writeBin(Buffer.from('Unexpected Message on Chat Node-Node Link - Disconnecting\r', 'latin1'));
    setTimeout(() => ch.disconnect(), 500);
    return;
  }
  if (server.nodes.has(link.call.toUpperCase())) {
    bus.warn('link', `refusing link from ${link.call}: already reached through another link (it would make a loop)`);
    ch.writeBin(Buffer.from(`Refusing link from ${link.call} to ${server.call} to prevent a loop.\r`, 'latin1'));
    setTimeout(() => ch.disconnect(), 500);
    return;
  }
  // OK first, then what we know (the caller reads nothing else until OK)
  c.send('OK');
  if (!server.linkUp(c, '')) { setTimeout(() => ch.disconnect(), 500); return; }
  c.pollSent = Date.now();
  c.send(`${FMT}K${server.call} ${link.call} ${LINK_VERSION}`);
  await c.run();
}
