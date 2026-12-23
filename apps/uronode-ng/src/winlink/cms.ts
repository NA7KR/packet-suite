/**
 * File Name cms.ts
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
 * Part of : Winlink
 * Purpose : Connects to a Winlink server and logs the gateway in.
 *
 * The link from an RMS gateway to a Winlink CMS: a plain TCP connection (no telnet option
 * handling: B2F compressed data passes through byte for byte) and the secure gateway login.
 *
 *   CMS: "Callsign :"            gateway: "<user call> <gateway call>"
 *   CMS: ";SQ: <8 digits>"       gateway: ";SR: <response> <frequency Hz> <mode code>"
 *
 * After that the CMS talks B2F straight to the user (its own ;PQ / ;PR secure login with
 * the user's password); the gateway only passes bytes. The response is the low 8 decimal
 * digits of the first four bytes of MD5(challenge + password + a fixed 64-byte salt), read
 * little-endian with the top two bits cleared — the same scheme Winlink uses for user logins.
 */
import net from 'node:net';
import crypto from 'node:crypto';
import { Channel } from '../channel';

const SALT = Buffer.from([
  77, 197, 101, 206, 190, 249, 93, 200, 51, 243, 93, 237, 71, 94, 239, 138,
  68, 108, 70, 185, 225, 137, 217, 16, 51, 122, 193, 48, 194, 195, 198, 175,
  172, 169, 70, 84, 61, 62, 104, 186, 114, 52, 61, 168, 66, 129, 192, 208,
  187, 249, 232, 193, 41, 113, 41, 45, 240, 16, 29, 228, 208, 228, 61, 20,
]);

/** Winlink secure login response to a challenge */
export function secureResponse(challenge: string, password: string): string {
  const d = crypto.createHash('md5').update(Buffer.concat([Buffer.from(challenge + password, 'latin1'), SALT])).digest();
  const v = ((d[3] & 0x3f) << 24) | (d[2] << 16) | (d[1] << 8) | d[0];
  return String(v).padStart(8, '0').slice(-8);
}

/** A plain TCP connection as a node channel: bytes in and out unchanged. */
export class TcpChannel extends Channel {
  /** `first` = bytes that came in with the end of the login; they are handed on first. */
  constructor(private sock: net.Socket, call: string, first?: Buffer) {
    super(call, 'cms', 'telnet', '\r', true);
    sock.on('data', (d: Buffer) => this.feed(d));
    sock.on('close', () => this.ended('closed'));
    sock.on('error', () => this.ended('error'));
    if (first?.length) setImmediate(() => this.feed(first));
  }
  /** Straight to the socket. */
  protected sendRaw(b: Buffer) { if (!this.sock.destroyed) this.sock.write(b); }
  /** Bytes the socket still has. */
  queued() { return this.sock.writableLength; }
  /** Close; cut it off if that takes more than 2 s. */
  disconnect() { this.sock.end(); setTimeout(() => this.sock.destroy(), 2000).unref(); }
}

/** What the login needs. `frequency` (Hz) and `mode` tell Winlink about the channel. */
export interface CmsLogin {
  host: string;
  port: number;
  userCall: string;
  gatewayCall: string;
  password: string;
  frequency: number;
  mode: number;
  timeoutMs?: number;
}

/**
 * Connect and log in for one user. Resolves with the channel to bridge to the user once the
 * CMS has taken the response; rejects with a reason a user can read.
 */
export function cmsConnect(o: CmsLogin): Promise<TcpChannel> {
  return new Promise((resolve, reject) => {
    const sock = net.connect({ host: o.host, port: o.port });
    let buf = Buffer.alloc(0);
    let state: 'callsign' | 'challenge' | 'answered' = 'callsign';
    let nudges = 0;
    let done = false;
    const fail = (why: string) => { if (done) return; done = true; clearTimeout(t); clearInterval(nudge); sock.destroy(); reject(new Error(why)); };
    const t = setTimeout(() => fail(state === 'callsign' ? 'the CMS did not ask for a callsign' : 'the CMS did not send a login challenge'), o.timeoutMs ?? 30_000);
    // no prompt yet: a CR now and then asks for it again
    const nudge = setInterval(() => { if (state === 'callsign' && nudges++ < 3) sock.write('\r'); }, 5000);
    sock.setNoDelay(true);
    sock.on('error', e => fail(`cannot reach the CMS ${o.host}:${o.port} (${e.message})`));
    sock.on('close', () => fail('the CMS closed the connection during login'));
    sock.on('data', (d: Buffer) => {
      if (done) return;
      buf = Buffer.concat([buf, d]);
      for (;;) {
        const text = buf.toString('latin1');
        if (state === 'callsign') {
          const i = text.toLowerCase().indexOf('callsign :');
          if (i < 0) { if (buf.length > 4096) buf = buf.subarray(-64); return; }
          buf = buf.subarray(i + 10);
          sock.write(`${o.userCall} ${o.gatewayCall}\r`);
          state = 'challenge';
          continue;
        }
        if (state === 'challenge') {
          const m = /;SQ:\s*(\S+)\s*\r/.exec(text);
          if (!m) {
            if (/rejected|invalid|not authori[sz]ed|error/i.test(text) && /\r/.test(text)) fail(`the CMS refused the gateway: ${text.trim().slice(0, 120)}`);
            if (buf.length > 4096) buf = buf.subarray(-256);
            return;
          }
          buf = buf.subarray(m.index + m[0].length);
          sock.write(`;SR: ${secureResponse(m[1], o.password)} ${o.frequency} ${o.mode}\r`);
          state = 'answered';
          done = true;
          clearTimeout(t); clearInterval(nudge);
          sock.removeAllListeners('data'); sock.removeAllListeners('close'); sock.removeAllListeners('error');
          // anything the CMS already sent after the challenge goes to the user
          resolve(new TcpChannel(sock, o.userCall, Buffer.from(buf)));
          return;
        }
        return;
      }
    });
  });
}
