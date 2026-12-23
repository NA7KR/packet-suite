/**
 * File Name js8api.ts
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
 * Part of : Main process – Packet and terminal
 * Purpose : JS8 messages through JS8Call.
 *
 * JS8 through JS8Call's API (Settings → Reporting → "Enable TCP Server API" and "Accept TCP Requests", port 2442):
 * a connection tab that shows directed messages (and, if asked, band activity), and sends what is typed as a JS8
 * message. JS8Call does the modem, the timing and the radio; DigiStation talks to it as one more connection.
 *
 * The API is one JSON object a line: {"type": "...", "value": "...", "params": {...}}.
 */
import { EventEmitter } from 'node:events';
import net from 'node:net';
import type { Transport } from './transports';

export const JS8_SPEEDS: Record<string, number> = { normal: 0, fast: 1, turbo: 2, slow: 4, ultra: 8 };
const SPEED_NAME: Record<number, string> = { 0: 'Normal', 1: 'Fast', 2: 'Turbo', 4: 'Slow', 8: 'Ultra' };

/** One line of the API. */
export interface Js8Message { type: string; value?: string; params?: Record<string, unknown> }

const mhz = (hz: number) => (hz / 1e6).toFixed(6).replace(/0{1,3}$/, '');

/** one line for the screen from what JS8Call sends, or null for what is not shown */
export function js8Line(m: Js8Message, showActivity: boolean): { text: string; kind: 'data' | 'system' } | null {
  const p = m.params ?? {}, n = (k: string) => (typeof p[k] === 'number' ? (p[k] as number) : undefined);
  /** SNR and audio frequency of a message, in words. */
  const where = () => {
    const snr = n('SNR'), off = n('OFFSET');
    return [snr !== undefined ? `${snr > 0 ? '+' : ''}${snr} dB` : '', off !== undefined ? `${off} Hz` : ''].filter(Boolean).join(', ');
  };
  switch (m.type) {
    case 'RX.DIRECTED': return { text: `${m.value ?? ''}${where() ? `   (${where()})` : ''}`, kind: 'data' };
    case 'RX.ACTIVITY': return showActivity && m.value?.trim() ? { text: `· ${m.value.trim()}   (${where()})`, kind: 'data' } : null;
    case 'STATION.CALLSIGN': return { text: `JS8Call's callsign: ${m.value}`, kind: 'system' };
    case 'STATION.GRID': return { text: `Grid: ${m.value}`, kind: 'system' };
    case 'RIG.FREQ': {
      const dial = n('DIAL'), off = n('OFFSET');
      return dial ? { text: `Dial ${mhz(dial)} MHz${off !== undefined ? `, offset ${off} Hz` : ''}`, kind: 'system' } : null;
    }
    case 'MODE.SPEED': return { text: `Speed: ${SPEED_NAME[n('SPEED') ?? -1] ?? n('SPEED')}`, kind: 'system' };
    case 'RIG.PTT': return { text: m.value === 'on' ? 'Transmitting…' : 'Receiving.', kind: 'system' };
    case 'RX.TEXT': return { text: `Receive window:\n${m.value ?? ''}`, kind: 'data' };
    case 'TX.TEXT': return m.value ? { text: `To send: ${m.value}`, kind: 'system' } : null;
    case 'CLOSE': return { text: 'JS8Call is closing.', kind: 'system' };
    default: return null;
  }
}

/** what is typed: the message(s) to send to JS8Call */
export function js8Command(line: string, state: { activity: boolean }): { send?: Js8Message[]; say?: string } {
  const t = line.trim();
  if (!t) return {};
  if (!t.startsWith('/')) return { send: [{ type: 'TX.SEND_MESSAGE', value: t.toUpperCase() }], say: `Queued: ${t.toUpperCase()}` };
  const [cmd, ...rest] = t.split(/\s+/), arg = rest.join(' ');
  switch (cmd.toLowerCase()) {
    case '/freq': {
      const [d, o] = rest.map(Number);
      if (!d) return { send: [{ type: 'RIG.GET_FREQ' }] };
      const dial = d < 100 ? Math.round(d * 1e6) : d < 100_000 ? Math.round(d * 1e3) : Math.round(d);
      return { send: [{ type: 'RIG.SET_FREQ', params: o ? { DIAL: dial, OFFSET: o } : { DIAL: dial } }, { type: 'RIG.GET_FREQ' }] };
    }
    case '/speed': {
      const s = JS8_SPEEDS[arg.toLowerCase()];
      if (s === undefined) return arg ? { say: 'Speeds: normal, fast, turbo, slow, ultra.' } : { send: [{ type: 'MODE.GET_SPEED' }] };
      return { send: [{ type: 'MODE.SET_SPEED', params: { SPEED: s } }] };
    }
    case '/grid': return arg ? { send: [{ type: 'STATION.SET_GRID', value: arg.toUpperCase() }] } : { send: [{ type: 'STATION.GET_GRID' }] };
    case '/text': return { send: [{ type: 'RX.GET_TEXT' }] };
    case '/activity':
      state.activity = arg ? /^(on|yes|1)$/i.test(arg) : !state.activity;
      return { say: `Band activity ${state.activity ? 'shown' : 'hidden'}.` };
    default:
      return { say: 'JS8: type a message to send it (e.g. "@ALLCALL CQ" or "N1CALL: HELLO"). /freq [MHz] [offset], /speed normal|fast|turbo|slow, /grid [XX00], /activity on|off, /text.' };
  }
}

/** a Transport (for Session) to JS8Call's TCP API */
export class Js8Transport extends EventEmitter implements Transport {
  private sock: net.Socket | null = null;
  private buf = '';
  private state = { activity: false };
  private id = Date.now();
  constructor(private host: string, private port: number, activity = false) { super(); this.state.activity = activity; }

  /** Connects, and asks for the call, the frequency and the speed. */
  open() {
    const s = net.connect({ host: this.host, port: this.port });
    this.sock = s;
    s.setEncoding('utf8');
    s.on('connect', () => {
      this.emit('system', `Connected to JS8Call at ${this.host}:${this.port}.`);
      this.emit('open');
      for (const type of ['STATION.GET_CALLSIGN', 'RIG.GET_FREQ', 'MODE.GET_SPEED']) this.post({ type });
    });
    s.on('data', (d: string) => {
      this.buf += d;
      let i: number;
      while ((i = this.buf.indexOf('\n')) >= 0) {
        const line = this.buf.slice(0, i).trim();
        this.buf = this.buf.slice(i + 1);
        if (!line) continue;
        let m: Js8Message;
        try { m = JSON.parse(line); } catch { continue; }
        const out = js8Line(m, this.state.activity);
        if (out?.kind === 'data') this.emit('data', Buffer.from(out.text + '\r', 'utf8'));
        else if (out) this.emit('system', out.text);
      }
    });
    s.on('error', e => this.emit('system', `JS8Call: ${(e as NodeJS.ErrnoException).code === 'ECONNREFUSED' ? `nothing at ${this.host}:${this.port} (is JS8Call running, with its TCP API on?)` : e.message}`));
    s.on('close', () => { this.sock = null; this.emit('close'); });
  }

  /** Sends one API message; _ID numbers it. */
  private post(m: Js8Message) {
    this.sock?.write(JSON.stringify({ type: m.type, value: m.value ?? '', params: { ...(m.params ?? {}), _ID: ++this.id } }) + '\n');
  }

  /** Typed lines: each becomes a JS8 message or a command. */
  write(buf: Buffer) {
    for (const line of buf.toString('utf8').split(/\r\n|\r|\n/)) {
      const r = js8Command(line, this.state);
      for (const m of r.send ?? []) this.post(m);
      if (r.say) this.emit('system', r.say);
    }
  }
  /** Always 0: JS8Call does the sending. */
  queued() { return 0; }
  /** Closes the connection; JS8Call goes on. */
  close() { if (this.sock) this.sock.end(); else this.emit('close'); }
}
