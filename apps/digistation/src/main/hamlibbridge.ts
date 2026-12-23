/**
 * File Name hamlibbridge.ts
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
 * Part of : Main process – Radio
 * Purpose : Lets Ham Radio Deluxe reach a radio that Hamlib controls.
 */
import * as net from 'node:net';
import { connect, YAESU_MODES, HAMLIB_MODES, type RadioMode } from './rig';

/**
 * Serves HRD (and other Yaesu-CAT programs) on a TCP port while DigiStation controls the radio through Hamlib.
 *
 * In Hamlib mode rigctld owns the serial CAT port exclusively, so HRD cannot open it. The bridge gives HRD a
 * Yaesu-CAT socket of its own and reaches the radio through rigctld instead:
 *   - reads (FA;, MD0;, IF;, ID; …) are passed straight to the radio with rigctld's raw `w` command. A Yaesu
 *     command ends in ';', which rigctld takes as the read terminator, so it returns the radio's own reply.
 *   - writes (FA<freq>;, MD0<x>;, TX1;/TX0;) are translated to rigctld's high-level F/M/T. A Yaesu set gets no
 *     reply from the radio, so sending it through `w` would block on a read timeout; the high-level form does not.
 *
 * Experimental: rigctld's multi-client sharing is documented as immature, and the exact framing of `w` is parsed
 * defensively here. One HRD client at a time.
 */

/** What Settings shows about the bridge. */
export interface HrdBridgeStatus { on: boolean; hrd: boolean; port: number; error?: string }

/** Where rigctld is and where HRD connects. */
export interface HamlibBridgeOptions {
  /** rigctld host and port (the same one DigiStation's Hamlib control uses) */
  host: string;
  port: number;
  /** the HRD-facing port to listen on (2001 by convention) */
  listenPort: number;
  /** listen on every interface, not just localhost */
  lan?: boolean;
  notice?: (text: string, level: 'info' | 'error') => void;
  /** for tests: the pause before rigctld is tried again (3 s), and how long HRD may be silent with the radio keyed (15 s) */
  retryMs?: number;
  silentMs?: number;
}

/** Yaesu MD0 digit → RadioMode (reverse of YAESU_MODES) */
const YAESU_TO_RADIO: Record<string, RadioMode> = Object.fromEntries(
  Object.entries(YAESU_MODES).map(([mode, digit]) => [digit, mode as RadioMode]),
);

/** 'query' waits for the radio's own answer, 'set' for rigctld's RPRT line. */
type RcKind = 'query' | 'set';
/** A command for rigctld, waiting its turn. */
interface RcJob { text: string; kind: RcKind; resolve: (reply: string) => void }

/** The bridge. rigctld is asked one thing at a time, so an answer always belongs to the last question. */
export class HamlibBridge {
  private server: net.Server | null = null;
  private error?: string;

  private rc: net.Socket | null = null;         // the bridge's own connection to rigctld
  private rcRx = '';
  private rcQ: RcJob[] = [];
  private rcPending: { kind: RcKind; resolve: (r: string) => void; timer: NodeJS.Timeout; debounce?: NodeJS.Timeout } | null = null;

  private client: net.Socket | null = null;     // the HRD program
  private clientRx = '';
  private hrdCmds: string[] = [];
  private hrdBusy = false;

  /** HRD put the radio on transmit, and it has not been put back yet */
  private keyed = false;
  /** counts HRD's keyings, so that an unkeying from before one does not count for it */
  private keyings = 0;
  /** the keying that is being ended now, or as soon as rigctld is back; 0 = none */
  private unkeying = 0;
  private heard = 0;
  private watch: NodeJS.Timeout | null = null;
  private retry: NodeJS.Timeout | null = null;
  /** a new connection is being made because an answer was missing: commands wait for it */
  private renewing = false;

  private stopping = false;

  constructor(private o: HamlibBridgeOptions) {}

  /** Whether it listens and whether HRD is connected. */
  status(): HrdBridgeStatus {
    const bound = (this.server?.address() as net.AddressInfo | null)?.port;
    return { on: !!this.server, hrd: !!this.client, port: bound ?? this.o.listenPort, error: this.error };
  }

  /** HRD has the radio on transmit, as far as is known. */
  get transmitting(): boolean { return this.keyed; }

  /** Connects to rigctld, then listens for HRD. Stopped meanwhile, it keeps nothing open. */
  async start(): Promise<void> {
    await this.connectRigctld();
    if (this.stopping) return;
    const s = net.createServer(c => this.accept(c));
    await new Promise<void>((resolve, reject) => {
      s.once('error', reject);
      s.listen({ port: this.o.listenPort, host: this.o.lan ? '0.0.0.0' : '127.0.0.1', exclusive: true }, () => { s.off('error', reject); resolve(); });
    }).catch(e => {
      this.error = `HRD bridge can't listen on port ${this.o.listenPort}: ${(e as NodeJS.ErrnoException).code === 'EADDRINUSE' ? 'another program already uses it' : (e as Error).message}`;
      this.rc?.destroy(); this.rc = null;
      throw new Error(this.error);
    });
    s.on('error', () => undefined);
    if (this.stopping) { s.close(); return; }
    this.server = s;
    const silent = this.o.silentMs ?? 15_000;
    this.watch = setInterval(() => {
      if (this.keyed && this.client && Date.now() - this.heard > silent) this.toReceive(`HRD keyed it and has been silent for ${Math.round(silent / 1000)} seconds`);
    }, Math.min(1000, silent / 4));
  }

  /**
   * Closes everything, with the radio back to receive first if HRD left it keyed. Waiting commands get an empty
   * answer, so nothing hangs.
   */
  stop(): void {
    this.stopping = true;
    if (this.watch) clearInterval(this.watch);
    if (this.retry) clearTimeout(this.retry);
    this.watch = this.retry = null;
    if (this.rcPending) { clearTimeout(this.rcPending.timer); if (this.rcPending.debounce) clearTimeout(this.rcPending.debounce); this.rcPending = null; }
    for (const j of this.rcQ.splice(0)) j.resolve('');
    this.client?.destroy(); this.client = null;
    const s = this.server; this.server = null; s?.close();
    const rc = this.rc; this.rc = null;
    if (rc && this.keyed) {
      // end() still sends what was written; destroy() could throw it away
      rc.end('T 0\n', 'latin1');
      setTimeout(() => rc.destroy(), 2000).unref();
    } else rc?.destroy();
  }

  // ---- rigctld side

  /** A connection to rigctld of the bridge's own, apart from the one rig.ts uses. */
  private async connectRigctld(): Promise<void> {
    const sock = await connect(this.o.host, this.o.port, 4000);
    sock.on('error', () => undefined);
    if (this.stopping) { sock.destroy(); return; }
    this.rc = sock;
    sock.on('data', d => { if (this.rc === sock) this.onRcData(d.toString('latin1')); });
    sock.on('close', () => this.rcLost(sock, 'the connection to rigctld was lost'));
  }

  /** The connection to rigctld closed: says so and tries again until it is back. */
  private rcLost(sock: net.Socket, why: string): void {
    if (this.rc !== sock) return;
    this.rc = null;
    this.lost(why);
    this.reconnect(this.o.retryMs ?? 3000);
    if (this.rcPending) this.rcDone('');
  }

  /**
   * An answer is missing. Coming late, it would be taken for the next command's, so go on with a new connection (as
   * rig.ts does). It is made at once and the commands wait for it; HRD may go on transmitting.
   */
  private rcRenew(sock: net.Socket): void {
    if (this.rc !== sock) return;
    this.rc = null;
    sock.destroy();
    this.renewing = true;
    this.reconnect(0);
    this.rcDone('');
  }

  /** There is no way to the radio now. What it does is not known, so if HRD had it keyed: to receive once it is back. */
  private lost(why: string): void {
    if (!this.error) this.o.notice?.(`HRD bridge: ${why}. Trying again.`, 'error');
    this.error = `HRD bridge: ${why}`;
    if (this.keyed) this.unkeying = this.keyings;
  }

  /** Connects to rigctld again after a pause, as often as it takes. */
  private reconnect(ms: number): void {
    if (this.stopping || this.retry) return;
    this.retry = setTimeout(() => {
      this.connectRigctld().then(() => {
        this.retry = null;
        this.renewing = false;
        if (this.stopping) return;
        if (this.error) this.o.notice?.('HRD bridge: connected to rigctld again', 'info');
        this.error = undefined;
        if (this.unkeying) this.sendReceive(); // before anything that waits
        this.rcPump();
      }, () => {
        this.retry = null;
        this.renewing = false;
        if (this.stopping) return;
        this.lost('rigctld cannot be reached');
        this.rcPump();
        this.reconnect(this.o.retryMs ?? 3000);
      });
    }, ms);
  }

  /** Puts a radio that HRD left keyed back to receive, now or as soon as rigctld is there again. Safety: do not weaken. */
  private toReceive(why: string): void {
    if (!this.keyed || this.unkeying === this.keyings) return;
    this.unkeying = this.keyings;
    this.o.notice?.(`HRD bridge: radio put back to receive: ${why}`, 'error');
    for (const j of this.rcQ.splice(0)) j.resolve(''); // a T 1 still waiting must not come after it
    if (this.rc) this.sendReceive();
  }

  /** Sends T 0 for the keying being ended. No answer drops the connection, and it is sent again on the next one. */
  private sendReceive(): void {
    const n = this.unkeying;
    void this.rcSend('T 0', 'set', true).then(r => this.unkeyed(n, r));
  }

  /** T 0 was answered: it counts only if rigctld took it and HRD has not keyed the radio again since. */
  private unkeyed(n: number, reply: string): void {
    if (n !== this.keyings) return;
    if (/^RPRT 0\b/.test(reply)) { this.keyed = false; this.unkeying = 0; return; }
    // refused: try again. Without a connection the next one does it
    if (this.unkeying && this.rc) setTimeout(() => { if (this.unkeying === n && this.rc && !this.stopping) this.sendReceive(); }, 500);
  }

  /** Queues a command and gives its answer ("RPRT n" for a set); '' when there was none. `first` goes before the others. */
  private rcSend(text: string, kind: RcKind, first = false): Promise<string> {
    return new Promise(resolve => { this.rcQ[first ? 'unshift' : 'push']({ text, kind, resolve }); this.rcPump(); });
  }

  /** Sends the next command, once the one before is answered or 1.5 s have passed. */
  private rcPump(): void {
    if (this.rcPending || !this.rcQ.length || this.renewing) return;
    const job = this.rcQ.shift()!;
    const sock = this.rc;
    if (!sock) { job.resolve(''); this.rcPump(); return; }
    this.rcRx = '';
    const timer = setTimeout(() => {
      // a NUL ends the radio's answer, so then only rigctld's own line is missing
      if (job.kind === 'query' && this.rcRx.includes('\0')) { this.rcDone(this.extractReply(this.rcRx)); return; }
      this.rcRenew(sock);
    }, 1500);
    this.rcPending = { kind: job.kind, resolve: job.resolve, timer };
    try { sock.write(job.text + '\n', 'latin1'); } catch { this.rcDone(''); }
  }

  /** The command is over: hands its answer on and sends the next. */
  private rcDone(reply: string): void {
    const p = this.rcPending;
    if (!p) return;
    this.rcPending = null;
    clearTimeout(p.timer);
    if (p.debounce) clearTimeout(p.debounce);
    p.resolve(reply);
    this.rcPump();
  }

  /** Collects rigctld's answer until it is complete for the kind of command. */
  private onRcData(d: string): void {
    this.rcRx += d;
    const p = this.rcPending;
    if (!p) { if (this.rcRx.length > 8192) this.rcRx = ''; return; }
    if (p.kind === 'set') {
      if (this.rcRx.includes('\n')) this.rcDone(this.rcRx.trim()); // high-level reply is "RPRT n\n"
      return;
    }
    // query: rigctld writes "<reply>\0" and usually a trailing "RPRT n\n"
    if (this.rcRx.includes('\n')) { this.rcDone(this.extractReply(this.rcRx)); return; }
    if (this.rcRx.includes(';') && !p.debounce) {         // reply seen but no RPRT line arrived: settle briefly
      p.debounce = setTimeout(() => this.rcDone(this.extractReply(this.rcRx)), 80);
    }
  }

  /** Pull the Yaesu reply out of rigctld's `w` framing (reply, a NUL, maybe an "RPRT n" line, stray leading junk). */
  private extractReply(chunk: string): string {
    let r = (chunk.split('\0')[0] ?? '');
    r = r.replace(/RPRT\s+-?\d+/g, '').replace(/[\r\n]+/g, '').trim();
    if (r && !r.endsWith(';')) r += ';';
    return r;
  }

  // ---- HRD side

  /** HRD connects. A new connection replaces the old one (radio sharing, catshare.ts, refuses it instead). */
  private accept(c: net.Socket): void {
    if (this.stopping) { c.destroy(); return; }
    const old = this.client;
    this.client = c;                   // one HRD at a time; the newest wins
    if (old) { old.destroy(); this.toReceive('HRD keyed it and another program took its place'); }
    this.heard = Date.now();
    this.clientRx = '';
    this.hrdCmds = [];
    c.setNoDelay(true);
    c.on('data', d => { if (this.client === c) this.fromHrd(d.toString('latin1')); });
    c.on('close', () => {
      if (this.client !== c) return;
      this.client = null;
      this.hrdCmds = [];
      this.toReceive('HRD keyed it and then disconnected');
    });
    c.on('error', () => undefined);
    this.o.notice?.(`HRD bridge: a program connected on port ${this.o.listenPort}`, 'info');
  }

  /** Bytes from HRD, cut into commands at each ';'. */
  private fromHrd(d: string): void {
    this.heard = Date.now();
    this.clientRx += d;
    for (let i = this.clientRx.indexOf(';'); i >= 0; i = this.clientRx.indexOf(';')) {
      const cmd = this.clientRx.slice(0, i + 1);
      this.clientRx = this.clientRx.slice(i + 1);
      if (cmd.trim()) this.hrdCmds.push(cmd.trim());
    }
    if (this.clientRx.length > 4096) this.clientRx = '';
    void this.drainHrd();
  }

  /** answer HRD's commands in the order they arrived, so replies line up with its questions */
  private async drainHrd(): Promise<void> {
    if (this.hrdBusy) return;
    this.hrdBusy = true;
    try {
      while (this.hrdCmds.length && this.client && !this.stopping) {
        const cmd = this.hrdCmds.shift()!, asker = this.client;
        const reply = await this.handle(cmd);
        // another program may have connected meanwhile: it did not ask
        if (reply && this.client === asker) asker.write(reply, 'latin1');
      }
    } finally {
      this.hrdBusy = false;
    }
  }

  /** translate a write to rigctld's high-level command, or pass a read straight through with `w` */
  private async handle(cmd: string): Promise<string> {
    let m: RegExpExecArray | null;
    if ((m = /^FA(\d{6,11});$/.exec(cmd))) { await this.rcSend(`F ${Number(m[1])}`, 'set'); return ''; }
    if ((m = /^FB(\d{6,11});$/.exec(cmd))) { await this.rcSend(`I ${Number(m[1])}`, 'set'); return ''; }
    if ((m = /^MD0([0-9A-C]);$/.exec(cmd))) {
      const rm = YAESU_TO_RADIO[m[1]];
      if (rm) await this.rcSend(`M ${HAMLIB_MODES[rm][0]} 0`, 'set');
      return '';
    }
    if (cmd === 'TX1;') {
      if (!this.rc) return '';         // no radio: never key it later, when HRD no longer expects it
      // counted as keyed from here, not from the answer: it may be lost
      this.keyed = true; this.keyings++; this.unkeying = 0;
      await this.rcSend('T 1', 'set');
      return '';
    }
    if (cmd === 'TX0;') {
      const n = this.keyings;
      if (this.keyed) this.unkeying = n; // sent again if it is not answered
      this.unkeyed(n, await this.rcSend('T 0', 'set'));
      return '';
    }
    return this.rcSend(`w ${cmd}`, 'query');
  }
}
