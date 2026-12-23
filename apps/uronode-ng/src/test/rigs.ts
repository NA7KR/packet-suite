/**
 * File Name rigs.ts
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
 * Part of : Tests
 * Purpose : Stand-ins for a rig control program and for VARA, and the settings of a node that uses them.
 */
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { defaultConfig } from '../config';
import { hrdFrame, hrdUnframe } from '../transports/ptt';

/** Wait. */
export const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
/** Wait until something is true; fail with `what` when it takes too long. */
export const until = async (cond: () => boolean, what: string, ms = 6000) => {
  const end = Date.now() + ms;
  while (!cond()) { if (Date.now() > end) throw new Error(`timeout: ${what}`); await sleep(20); }
};

/**
 * A rig control program with a radio behind it. `got` has the commands of each connection, `tx` is what the radio does.
 * A command in `mute` works but is not answered; one in `refuse` is answered with an error and does nothing.
 */
export class FakeRig {
  got: string[][] = [];
  tx = false;
  mute: string[] = [];
  refuse: string[] = [];
  port = 0;
  private srv: net.Server | null = null;
  private socks = new Set<net.Socket>();

  constructor(private hrd = false) {}

  /** Listen; the second time on the same port again. */
  async up() {
    this.srv = net.createServer(s => this.accept(s));
    await new Promise<void>(r => this.srv!.listen(this.port, '127.0.0.1', () => r()));
    this.port = (this.srv.address() as net.AddressInfo).port;
  }
  /** Every connection breaks. */
  drop() { for (const s of this.socks) s.destroy(); }
  /** The program is gone. */
  async down() { const c = new Promise(r => this.srv?.close(r)); this.drop(); await c; }

  /** One client. */
  private accept(s: net.Socket) {
    this.socks.add(s);
    s.on('close', () => this.socks.delete(s));
    s.on('error', () => undefined);
    const mine: string[] = [];
    this.got.push(mine);
    let buf: Buffer = Buffer.alloc(0);
    s.on('data', d => {
      buf = Buffer.concat([buf, d]);
      if (this.hrd) {
        for (let m = hrdUnframe(buf); m; m = hrdUnframe(buf)) { buf = m.rest; this.answer(s, mine, m.text.replace(/^\[\d+\] /, '')); }
      } else {
        for (let i = buf.indexOf(10); i >= 0; i = buf.indexOf(10)) { const l = buf.subarray(0, i).toString(); buf = buf.subarray(i + 1); this.answer(s, mine, l); }
      }
    });
  }
  /** Do one command and answer it. */
  private answer(s: net.Socket, mine: string[], t: string) {
    mine.push(t);
    const bad = this.refuse.includes(t);
    const key = /^(?:T|set button-select TX) ([01])$/.exec(t);
    if (key && !bad) this.tx = key[1] === '1';
    if (this.mute.includes(t)) return;
    if (!this.hrd) { s.write(bad ? 'RPRT -5\n' : t === 't' ? '0\n' : 'RPRT 0\n'); return; }
    s.write(hrdFrame(bad ? 'ERROR' : ({ 'get context': '1', 'get radio': 'FTDX10', 'get buttons': 'MOX,TX,TUNE' } as Record<string, string>)[t] ?? 'OK'));
  }
}

/** VARA: a command port and the data port after it. It says OK to everything. */
export class FakeVara {
  port = 41500 + Math.floor(Math.random() * 500) * 2;
  private cmd: net.Socket | null = null;
  private socks: net.Socket[] = [];
  private srv: net.Server[] = [];

  /** Listen on both ports. */
  async up() {
    const c = net.createServer(s => { this.keep(s); this.cmd = s; s.on('data', () => s.write('OK\r')); });
    const d = net.createServer(s => this.keep(s));
    this.srv = [c, d];
    await Promise.all(this.srv.map((s, i) => new Promise<void>((r, no) => { s.on('error', no); s.listen(this.port + i, '127.0.0.1', () => r()); })));
  }
  /** Remember a connection, to end it later. */
  private keep(s: net.Socket) { this.socks.push(s); s.on('error', () => undefined); }
  /** A line on the command port, for example "PTT ON". */
  say(line: string) { this.cmd?.write(line + '\r'); }
  /** The program is gone. */
  down() { for (const s of this.socks) s.destroy(); for (const s of this.srv) s.close(); }
}

/** A new data folder of a node with one VARA port, whose radio is keyed through rigctld. */
export function varaNode(varaPort: number, rigPort: number): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'uro-ptt-'));
  const cfg = defaultConfig();
  cfg.node.call = 'N0CALL-3'; cfg.node.alias = 'TSTND'; cfg.node.sysopCall = 'N0CALL';
  cfg.telnet.enabled = false; cfg.web.enabled = false; cfg.applications = [];
  cfg.ports = [{ name: 'hf', enabled: true, kind: 'vara', description: 'HF', host: '127.0.0.1', tcpPort: varaPort, varaMode: 'hf',
    pttKind: 'rigctld', pttHost: '127.0.0.1', pttPort: rigPort,
    paclen: 236, maxframe: 4, frack: 7, retries: 10, quality: 0, nodesBroadcast: false, users: true, digipeat: false, beacon: '', beaconMin: 0 }];
  fs.writeFileSync(path.join(dir, 'uronode.json'), JSON.stringify(cfg));
  return dir;
}
