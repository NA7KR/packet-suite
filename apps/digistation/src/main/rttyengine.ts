/**
 * File Name rttyengine.ts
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
 * Part of : Main process – Keyboard modes
 * Purpose : Runs every keyboard mode: receive, transmit, waterfall and keying.
 *
 * The keyboard screen's engine (RTTY, PSK31 … PSK1000, QPSK31 … QPSK500, PSK-R (one carrier or several), 8PSK, Olivia, Contestia, JTTY, CW, THOR, DominoEX, MT63, Throb, ThrobX, FSQ, IFKP, NAVTEX, WEFAX and SSTV (receive), MFSK4 … MFSK128, Feld Hell and its variants): receive (demodulator, waterfall, level) and
 * keyboard transmit. The mode picks the modem; everything else (typing ahead, macros, PTT) is shared.
 *
 * PSK idles with phase reversals while waiting for more text and ends with a steady carrier, as
 * fldigi does.
 *
 * Olivia sends whole blocks (64 symbols, one character per bit of a symbol: 4 for 16/500, about 2 s):
 * two blocks of NULs first so the other receiver finds the block edges, then whatever is typed (a block
 * with fewer characters is filled up with NULs), NUL blocks while waiting, and one NUL block and the
 * faded tail at the end. Contestia the same, with its 32-symbol blocks.
 *
 * JTTY sends whole lines: a line goes out once it is ended (Enter, the end of a macro line, or RX),
 * packed into the fewest frames (1.9 s each, at most 16 = 80 characters); a longer line is split at
 * spaces. Nothing is sent while a line is being typed, and the transmission ends when no ended line is
 * waiting.
 *
 * THOR, as fldigi sends it: a preamble (16 symbols, then CR STX CR), the text, NULs while waiting
 * for more, and CR EOT CR with NULs that push the last text through the other side's decoder.
 *
 * DominoEX, as fldigi sends it: idles and CR STX CR, the text, idles (fldigi's secondary NUL) while
 * waiting, CR EOT CR and idles that push the last character out of the other side's decoder.
 *
 * FSQ, as fldigi sends it in directed mode: our call, ':' and its CRC, the text (idles while waiting), then the
 * end ("  \b  ").
 * NAVTEX and SITOR-B: receive only.
 * WEFAX: receive only; each picture line is handed on ('wefax-row'), and the picture when it ends ('wefax-image').
 * SSTV: started by its VIS code (heard in every mode, as RSID is) or by hand (picture('start')); the lines as they
 * come ('sstv-rows'), and the whole picture drawn again when it ends ('sstv-image'). sendPicture sends one (its VIS
 * code, then the lines; no TxID, the VIS code says the mode), a piece at a time, and keys down when it ends.
 * IFKP, as fldigi sends it: two idle symbols, the text (idles while waiting), one idle symbol.
 * Throb and ThrobX, as fldigi sends them: 4 idles, the text (idles while waiting), one idle and one more
 * so the last character is clear of the key-up. No error correction.
 *
 * MT63, as fldigi sends it: NULs that fill the other side's deinterleaver, the text, NULs while waiting,
 * NULs that push the last text through the deinterleaver and a jam symbol that drops the other side's lock.
 *
 * MFSK4 … MFSK128, as fldigi sends them: zero bits and CR STX CR, the text, fldigi's idle while
 * waiting, CR EOT CR and zero bits that push the last text through the other side's decoder.
 *
 * Feld Hell and its variants paint the text (three dots first and last, as fldigi); while waiting, empty columns
 * (the carrier off; FSK Hell and Hell 80: the upper tone).
 *
 * CW keys a tone on and off (Morse at the set speed) and stays quiet, key up, while waiting for more
 * text; the transmitter stays on until RX.
 *
 * Transmitting keeps about 0.8 s of audio queued ahead in the sound card: the typed text while there
 * is some, LTRS "diddles" while waiting for more, so the other station stays in step. "<RX>" in the
 * text, or the RX button, ends the transmission once everything typed so far has gone out. Each
 * character is echoed to the screen when it is actually sent.
 */
import { EventEmitter } from 'node:events';
import { RttyDemodulator, RttyModulator, encodeRtty, framing, rttyIdle } from './rtty';
import { PskDemodulator, PskModulator, isPskMode } from './psk';
import { CONTESTIA_DEFAULT, OLIVIA_DEFAULT, OliviaDemodulator, OliviaModulator, oliviaChars } from './olivia';
import { JttyDemodulator, frameText, jttyF0, jttyWave, normalizeJtty, packText, type ExchangeProfile } from './jtty';
import { CW_DEFAULT_HZ, CW_DEFAULT_WPM, CwDemodulator, CwModulator, dotMs } from './cw';
import { THOR_DEFAULT, ThorDemodulator, ThorModulator } from './thor';
import { DOMINO_DEFAULT, DominoDemodulator, DominoModulator } from './dominoex';
import { THROB_DEFAULT, ThrobDemodulator, ThrobModulator } from './throb';
import { FSQ_DEFAULT, FsqDemodulator, FsqModulator } from './fsq';
import { IFKP_DEFAULT, IfkpDemodulator, IfkpModulator } from './ifkp';
import { NAVTEX_DEFAULT, NavtexDemodulator, navtexSubject } from './navtex';
import { SSTV_DEFAULT, SstvReceiver, SstvSender, sstvMode, sstvTones, type SstvMode, type SstvPicture } from './sstv';
import { WEFAX_CARRIER, WEFAX_DEFAULT, WEFAX_DEFAULT_LPM, WefaxDemodulator } from './wefax';
import { MT63_DEFAULT, Mt63Demodulator, Mt63Modulator, mt63DefaultHz } from './mt63';
import { HELL_DEFAULT, HellDemodulator, HellModulator } from './hell';
import { MFSK_DEFAULT, MfskDemodulator, MfskModulator } from './mfsk';
import { spectrumRow } from './ft8';
import { RsidDetector, rsidFor, rsidWave, type Detector } from './rsid';
import { ScanRunner, scanHere, type Found } from './scanner';
import { modeHzKey } from '../shared/types';
import type { KeyboardMode, RttySettings, RttyStatus } from '../shared/types';

/** the RTTY settings' framing, as the modem takes it */
const frame = (s: Partial<RttySettings>) => ({ bits: s.rttyBits, parity: s.rttyParity, stop: s.rttyStop });

export const RTTY_DEFAULTS: RttySettings = {
  mode: 'RTTY', pskHz: 1500, pskSideband: 'USB', oliviaPreset: OLIVIA_DEFAULT, oliviaHz: 1500, contestiaPreset: CONTESTIA_DEFAULT, contestiaHz: 1500, jttyHz: 1500, jttyProfile: 'unknown',
  cwHz: CW_DEFAULT_HZ, cwWpm: CW_DEFAULT_WPM, thorSpeed: THOR_DEFAULT, thorHz: 1500, dominoSpeed: DOMINO_DEFAULT, dominoHz: 1500, mt63Speed: MT63_DEFAULT, mt63Hz: mt63DefaultHz(MT63_DEFAULT), throbSpeed: THROB_DEFAULT, throbHz: 1500, fsqSpeed: FSQ_DEFAULT, fsqHz: 1500, ifkpSpeed: IFKP_DEFAULT, ifkpHz: 1500, navtexMode: NAVTEX_DEFAULT, navtexHz: 1000, wefaxMode: WEFAX_DEFAULT, wefaxLpm: WEFAX_DEFAULT_LPM, wefaxHz: WEFAX_CARRIER, hellHz: 1000, mfskSpeed: MFSK_DEFAULT, mfskHz: 1500,
  centerHz: 2210, shift: 170, baud: 45.45, reverse: false, squelch: 0.5, usos: true, sideband: 'LSB',
  macros: [
    { label: 'CQ', text: '<TX>CQ CQ CQ DE <MYCALL> <MYCALL> <MYCALL> PSE K\n<RX>' },
    { label: 'Answer', text: '<TX><CALL> <CALL> DE <MYCALL> <MYCALL> <MYCALL> K\n<RX>' },
    { label: 'QSO', text: '<TX><CALL> DE <MYCALL> GM TNX FER CALL\nUR RST <RST> <RST>\nNAME <MYNAME> <MYNAME>\nQTH <MYQTH> <MYQTH>\nHW? <CALL> DE <MYCALL> K\n<RX>' },
    { label: '73', text: '<TX><CALL> DE <MYCALL> TNX FER QSO 73 GL\n<CALL> DE <MYCALL> SK\n<RX>' },
    { label: 'Contest', text: '<TX><CALL> 599 <EXCH> <EXCH> <CALL>\n<RX>' },
    { label: 'TU', text: '<TX>TU <MYCALL>\n<RX>' },
    { label: 'AGN?', text: '<TX>AGN AGN\n<RX>' },
    { label: 'My call', text: '<TX><MYCALL> <MYCALL>\n<RX>' },
  ],
};

/** What the engine needs from core.ts (settings, sound, radio); tests pass stand-ins. */
export interface RttyDeps {
  settings(): RttySettings;
  audioStart(): void;
  audioStop(): void;
  /** queue audio straight after what is already queued; resolves when the sound card has it */
  stream(samples: Float32Array, rate: number): void;
  streamStop(): void;
  txLevel(): number;
  ptt(on: boolean): Promise<void>;
  /** set the radio's mode (as the screen's settings say for the current mode), when the screen starts */
  setSideband(): Promise<void>;
  /** our call (FSQ sends it at the start of every transmission) */
  mycall?(): string;
  now?(): number;
}

const RATE_OUT = 48000;
const AHEAD_MS = 800;

/**
 * One engine for all keyboard modes. A new mode needs its demodulator here, its modulator in keyUp, and its part in
 * fill and finish.
 */
export class RttyEngine extends EventEmitter {
  running = false;
  transmitting = false;
  private demod: RttyDemodulator;
  private psk: PskDemodulator;
  private pskMod: PskModulator | null = null;
  private olivia: OliviaDemodulator;
  private contestia: OliviaDemodulator;
  private oliviaMod: OliviaModulator | null = null;
  private jtty: JttyDemodulator;
  private jttyTx = false;
  private cw: CwDemodulator;
  private cwMod: CwModulator | null = null;
  private cwEcho = '';
  private thor: ThorDemodulator;
  /** THOR or DominoEX: the same way of sending (preamble, text, idle, postamble) */
  private thorMod: ThorModulator | DominoModulator | Mt63Modulator | ThrobModulator | FsqModulator | IfkpModulator | null = null;
  private throb: ThrobDemodulator;
  private fsq: FsqDemodulator;
  private ifkp: IfkpDemodulator;
  private navtex: NavtexDemodulator;
  private wefax: WefaxDemodulator;
  private wefaxPictures = 0;
  private wefaxSaved = '';
  private sstv = new SstvReceiver(12000, {
    rows: (first: number, rows: Uint8Array[], m: SstvMode) => { this.emit('sstv-rows', first, rows, m); if (first % 16 === 0) this.changed(); },
    image: (p: SstvPicture) => { this.sstvPictures++; this.emit('sstv-image', p); this.changed(); },
    begin: () => this.changed(),
  });
  private sstvPictures = 0;
  private sstvSaved = '';
  /** SSTV: the picture being sent, and its mode's name */
  private sstvTx: { sender: SstvSender; name: string } | null = null;
  private domino: DominoDemodulator;
  private mt63: Mt63Demodulator;
  private hell: HellDemodulator;
  private mfsk: MfskDemodulator;
  private mfskMod: MfskModulator | null = null;
  private hellMod: HellModulator | null = null;
  private sinceRow = 0;
  private ring = new Int16Array(4096);
  private total = 0;
  private mod: RttyModulator | null = null;
  private queue = '';
  private endAfterQueue = false;
  private figs = { figs: false };
  private aheadUntil = 0;
  private pump: NodeJS.Timeout | null = null;
  private echo: NodeJS.Timeout[] = [];
  private finishing = false;
  error?: string;
  /** RSID and SSTV's VIS code; more detectors (packet, …) go in this list: each hears all the receive audio,
   *  whatever the mode, and what it finds goes to the screen as a 'detect' event */
  private rsid = new RsidDetector(12000);
  private detectors: Detector[] = [this.rsid, this.sstv];
  /** the mode scanner (Settings: scanRx); `scanWith` runs a scan, in a process of its own in the app */
  scanWith: (x: Float32Array, endMs: number) => Promise<Found[]> = scanHere;
  private scanner = new ScanRunner(() => this.scanWith, signals => { if (this.running && this.d.settings().scanRx) this.emit('scan', signals); });
  private scanOn = false;
  /** the scanner's last 6 s of receive audio (12 kHz), for a clip; null when it isn't scanning or has less */
  scanAudio(): Float32Array | null { return this.scanOn && this.running ? this.scanner.latest() : null; }

  /** Makes every receiver; only the chosen mode's gets audio. */
  constructor(private d: RttyDeps) {
    super();
    const s = { ...RTTY_DEFAULTS, ...d.settings() };
    this.demod = new RttyDemodulator({ ...s, ...frame(s) }, (ch, q) => this.emit('rx', ch, q));
    this.psk = new PskDemodulator({ mode: 'PSK31', centerHz: s.pskHz ?? 1500, squelch: s.squelch }, (ch, q) => this.emit('rx', ch, q));
    this.contestia = new OliviaDemodulator({ preset: s.contestiaPreset ?? CONTESTIA_DEFAULT, centerHz: s.contestiaHz ?? 1500, squelch: s.squelch, contestia: true }, (ch, q) => this.emit('rx', ch, q));
    this.olivia = new OliviaDemodulator({ preset: s.oliviaPreset ?? OLIVIA_DEFAULT, centerHz: s.oliviaHz ?? 1500, squelch: s.squelch }, (ch, q) => this.emit('rx', ch, q));
    this.cw = new CwDemodulator({ centerHz: s.cwHz ?? CW_DEFAULT_HZ, wpm: s.cwWpm ?? CW_DEFAULT_WPM, squelch: s.squelch }, (ch, q) => this.emit('rx', ch, q));
    this.thor = new ThorDemodulator({ speed: s.thorSpeed ?? THOR_DEFAULT, centerHz: s.thorHz ?? 1500, squelch: s.squelch }, (ch, q) => this.emit('rx', ch, q));
    this.domino = new DominoDemodulator({ speed: s.dominoSpeed ?? DOMINO_DEFAULT, centerHz: s.dominoHz ?? 1500, squelch: s.squelch }, (ch, q) => this.emit('rx', ch, q));
    this.mt63 = new Mt63Demodulator({ speed: s.mt63Speed ?? MT63_DEFAULT, centerHz: s.mt63Hz ?? mt63DefaultHz(MT63_DEFAULT), squelch: s.squelch }, (ch, q) => this.emit('rx', ch, q));
    this.wefax = new WefaxDemodulator({ mode: s.wefaxMode ?? WEFAX_DEFAULT, lpm: s.wefaxLpm ?? WEFAX_DEFAULT_LPM, centerHz: s.wefaxHz ?? WEFAX_CARRIER },
      (row, i) => this.emit('wefax-row', row, i, this.wefax.width),
      (rows, width, why) => { this.wefaxPictures++; this.emit('wefax-image', rows, width, why); this.changed(); });
    this.navtex = new NavtexDemodulator({ mode: s.navtexMode ?? NAVTEX_DEFAULT, centerHz: s.navtexHz ?? 1000 }, (ch, q) => this.emit('rx', ch, q));
    this.ifkp = new IfkpDemodulator({ speed: s.ifkpSpeed ?? IFKP_DEFAULT, centerHz: s.ifkpHz ?? 1500, squelch: s.squelch }, (ch, q) => this.emit('rx', ch, q));
    this.fsq = new FsqDemodulator({ speed: s.fsqSpeed ?? FSQ_DEFAULT, centerHz: s.fsqHz ?? 1500, squelch: s.squelch, mycall: this.d.mycall?.() ?? '' }, (ch, q) => this.emit('rx', ch, q));
    this.throb = new ThrobDemodulator({ speed: s.throbSpeed ?? THROB_DEFAULT, centerHz: s.throbHz ?? 1500, squelch: s.squelch }, (ch, q) => this.emit('rx', ch, q));
    this.mfsk = new MfskDemodulator({ speed: s.mfskSpeed ?? MFSK_DEFAULT, centerHz: s.mfskHz ?? 1500, squelch: s.squelch }, (ch, q) => this.emit('rx', ch, q));
    this.hell = new HellDemodulator({ centerHz: s.hellHz ?? 1000, mode: s.hellMode ?? HELL_DEFAULT, squelch: s.squelch }, (col, q) => this.emit('hell', col, q));
    this.jtty = new JttyDemodulator({ centerHz: s.jttyHz ?? 1500 }, f => {
      const q = this.jtty.quality;
      for (const ch of f.text) this.emit('rx', ch, q);
      if (f.eom) this.emit('rx', '\n', q);
      this.changed();
    });
  }

  /** The mode chosen. */
  private mode(): KeyboardMode { return ({ ...RTTY_DEFAULTS, ...this.d.settings() }).mode ?? 'RTTY'; }
  /** Any of the PSK modes. */
  private isPsk() { return isPskMode(this.mode()); }
  /** The PSK mode, PSK31 when another mode is chosen. */
  private pskMode() { const m = this.mode(); return isPskMode(m) ? m : 'PSK31'; }
  /** Olivia is chosen. */
  private isOlivia() { return this.mode() === 'OLIVIA'; }
  /** Contestia is chosen. */
  private isContestia() { return this.mode() === 'CONTESTIA'; }
  /** JTTY is chosen. */
  private isJtty() { return this.mode() === 'JTTY'; }
  /** CW is chosen. */
  private isCw() { return this.mode() === 'CW'; }
  /** THOR is chosen. */
  private isThor() { return this.mode() === 'THOR'; }
  /** DominoEX is chosen. */
  private isDomino() { return this.mode() === 'DOMINO'; }
  /** MT63 is chosen. */
  private isMt63() { return this.mode() === 'MT63'; }
  /** Throb or ThrobX is chosen. */
  private isThrob() { return this.mode() === 'THROB'; }
  /** FSQ is chosen. */
  private isFsq() { return this.mode() === 'FSQ'; }
  /** IFKP is chosen. */
  private isIfkp() { return this.mode() === 'IFKP'; }
  /** NAVTEX or SITOR-B is chosen (receive only). */
  private isNavtex() { return this.mode() === 'NAVTEX'; }
  /** WEFAX is chosen (receive only). */
  private isWefax() { return this.mode() === 'WEFAX'; }
  /** SSTV is chosen. */
  private isSstv() { return this.mode() === 'SSTV'; }
  /** SSTV: the file the last picture was saved to (shown on the screen) */
  sstvSavedTo(file: string) { this.sstvSaved = file; this.changed(); }
  /** SSTV: start a picture now in the chosen mode (no VIS heard), or end the one coming in (it is saved) */
  picture(what: 'start' | 'end') {
    if (!this.running || !this.isSstv()) throw new Error('Start SSTV first');
    if (what === 'start') this.sstv.startNow(this.d.settings().sstvMode ?? SSTV_DEFAULT);
    else this.sstv.end('ended');
    this.changed();
  }
  /** SSTV: send a picture (RGB, the mode's width × height × 3) in mode `id`; keys down when it has gone */
  async sendPicture(rgb: Uint8Array, id: string) {
    if (!this.running || !this.isSstv()) throw new Error('Start SSTV first');
    if (this.transmitting) throw new Error('Already transmitting');
    const m = sstvMode(id);
    if (!m) throw new Error(`No SSTV mode ${id}`);
    if (rgb.length !== m.width * m.height * 3) throw new Error(`${m.name} pictures are ${m.width} × ${m.height}`);
    this.sstv.end('a new picture');   // one coming in is saved (if it has a few lines)
    this.sstvTx = { sender: new SstvSender(sstvTones(m, rgb), RATE_OUT, this.d.txLevel()), name: m.name };
    this.transmitting = true;
    this.finishing = false;
    this.changed();
    if (!await this.key()) return;
    this.aheadUntil = this.now() + 150;
    this.pump = setInterval(() => this.sstvFill(), 100);
    this.sstvFill();
  }
  private sstvLastPct = -1;
  /** Keeps the sound card supplied while a picture is sent. */
  private sstvFill() {
    const tx = this.sstvTx;
    if (!this.transmitting || !tx) return;
    while (this.aheadUntil - this.now() < AHEAD_MS) {
      const w = tx.sender.next(300);
      if (!w) { void this.sstvFinish(); return; }
      this.queueAudio(w, '');
    }
    const pct = Math.floor(tx.sender.done * 100);
    if (pct !== this.sstvLastPct) { this.sstvLastPct = pct; this.changed(); }
  }
  /** The picture is out: waits until it has been played, then unkeys. */
  private async sstvFinish() {
    if (this.finishing) return;
    this.finishing = true;
    if (this.pump) clearInterval(this.pump);
    this.pump = null;
    const run = this.txRun;
    await new Promise(r => setTimeout(r, Math.max(0, this.aheadUntil - this.now()) + 150));
    if (!this.finishing || run !== this.txRun) return;   // aborted meanwhile
    this.finishing = false;
    this.transmitting = false;
    this.sstvTx = null;
    this.sstv.reset();             // it heard nothing while we sent
    await this.d.ptt(false).catch(() => undefined);
    this.emit('tx-end');
    this.changed();
  }
  /** WEFAX: the file the last picture was saved to (shown on the screen) */
  wefaxSavedTo(file: string) { this.wefaxSaved = file; this.changed(); }
  /** One of the Hell modes is chosen. */
  private isHell() { return this.mode() === 'HELL'; }
  /** MFSK is chosen. */
  private isMfsk() { return this.mode() === 'MFSK'; }
  /** The chosen receiver's signal quality, 0 to 1. */
  private get quality() {
    return this.isMfsk() ? this.mfsk.quality : this.isHell() ? this.hell.quality : this.isThor() ? this.thor.quality : this.isDomino() ? this.domino.quality : this.isMt63() ? this.mt63.quality : this.isThrob() ? this.throb.quality : this.isFsq() ? this.fsq.quality : this.isIfkp() ? this.ifkp.quality : this.isNavtex() ? this.navtex.quality : this.isWefax() ? this.wefax.quality : this.isCw() ? this.cw.quality : this.isJtty() ? this.jtty.quality : this.isContestia() ? this.contestia.quality : this.isOlivia() ? this.olivia.quality : this.isPsk() ? this.psk.quality : this.demod.quality;
  }

  /** The time; tests set their own. */
  private now() { return this.d.now ? this.d.now() : Date.now(); }

  /** The screen's state. */
  status(): RttyStatus {
    const s = { ...RTTY_DEFAULTS, ...this.d.settings() };
    return {
      running: this.running, transmitting: this.transmitting, quality: this.quality, queued: this.queue.length, error: this.error, settings: s,
      afcHz: this.isPsk() ? Math.round(this.psk.offsetHz * 10) / 10 : undefined,
      jttySnr: this.isJtty() && this.jtty.lastSnr > -99 ? this.jtty.lastSnr : undefined,
      jttyHz: this.isJtty() && this.jtty.lastHz ? Math.round(this.jtty.lastHz) : undefined,
      cwWpm: this.isCw() && this.running && this.cw.heard ? this.cw.wpm : undefined,
      mt63Snr: this.isMt63() && this.running && this.mt63.heard ? Math.round(this.mt63.snrDb) : undefined,
      fsqSnr: this.isFsq() && this.running ? Math.round(this.fsq.s2n) : undefined,
      fsqHeard: this.isFsq() && this.fsq.heard ? this.fsq.heard : undefined,
      ifkpSnr: this.isIfkp() && this.running ? Math.round(this.ifkp.s2n) : undefined,
      ifkpHeard: this.isIfkp() && this.ifkp.heard ? this.ifkp.heard : undefined,
      navtexSnr: this.isNavtex() && this.running ? Math.round(this.navtex.snr) : undefined,
      navtexLocked: this.isNavtex() && this.running ? this.navtex.locked : undefined,
      navtexHeader: this.isNavtex() && this.navtex.header ? `${this.navtex.header.origin}${this.navtex.header.subject}${String(this.navtex.header.number).padStart(2, '0')} ${navtexSubject(this.navtex.header.subject)}` : undefined,
      navtexInMessage: this.isNavtex() ? this.navtex.inMessage : undefined,
      wefaxState: this.isWefax() && this.running ? this.wefax.state : undefined,
      wefaxLines: this.isWefax() && this.running ? this.wefax.lines : undefined,
      wefaxPictures: this.isWefax() ? this.wefaxPictures : undefined,
      wefaxSaved: this.isWefax() && this.wefaxSaved ? this.wefaxSaved : undefined,
      sstvReceiving: this.isSstv() && this.running && this.sstv.receiving ? this.sstv.modeName : undefined,
      sstvLines: this.isSstv() && this.running && this.sstv.receiving ? this.sstv.lines : undefined,
      sstvPictures: this.isSstv() ? this.sstvPictures : undefined,
      sstvSaved: this.isSstv() && this.sstvSaved ? this.sstvSaved : undefined,
      sstvSending: this.sstvTx ? this.sstvTx.name : undefined,
      sstvSent: this.sstvTx ? Math.floor(this.sstvTx.sender.done * 100) : undefined,
      throbSnr: this.isThrob() && this.running && this.throb.heard ? Math.round(this.throb.snrDb) : undefined,
      throbOffsetHz: this.isThrob() && this.running && this.throb.heard ? Math.round(this.throb.offsetHz * 10) / 10 : undefined,
      mt63OffsetHz: this.isMt63() && this.running && this.mt63.heard ? Math.round(this.mt63.offsetHz * 10) / 10 : undefined,
    };
  }

  /** Tells the screens. */
  private changed() { this.emit('status', this.status()); }

  /** Starts receiving and puts the radio on the right sideband. A radio that does not answer is shown, not thrown. */
  async start() {
    if (this.running) return;
    this.running = true;
    this.error = undefined;
    this.d.audioStart();
    this.applySettings();
    await this.d.setSideband().catch(e => { this.error = `Radio: ${(e as Error).message}`; });
    this.changed();
  }

  /** the mode changed while running: set the radio's mode for the new one */
  async restartRadio() {
    this.error = undefined;
    await this.d.setSideband().catch(e => { this.error = `Radio: ${(e as Error).message}`; });
    this.changed();
  }

  /** Stops transmitting, then receiving. */
  stop() {
    this.abort();
    if (!this.running) return;
    if (this.isSstv()) this.sstv.end('stopped');   // saved, if it has a few lines
    this.running = false;
    this.scanner.reset();
    if (this.scanOn) { this.scanOn = false; this.emit('scan', []); }
    this.d.audioStop();
    this.changed();
  }

  /** Settings changed (tones, speed, squelch …). */
  applySettings() {
    const s = { ...RTTY_DEFAULTS, ...this.d.settings() };
    // on LSB (RTTY's usual sideband) RSID comes upside down, as in fldigi
    this.rsid.reverse = (s.mode ?? 'RTTY') === 'RTTY' && s.sideband === 'LSB';
    // SSTV pictures are drawn on the SSTV screen; in other modes one heard is kept a while, in case of a switch
    this.sstv.active = (s.mode ?? 'RTTY') === 'SSTV';
    this.demod.set({ centerHz: s.centerHz, shift: s.shift, baud: s.baud, reverse: s.reverse, squelch: s.squelch, usos: s.usos, ...frame(s) });
    this.mod?.set({ centerHz: s.centerHz, shift: s.shift, baud: s.baud, reverse: s.reverse, ...frame(s), level: this.d.txLevel() });
    const pm = this.pskMode();
    this.psk.set({ mode: pm, centerHz: s.pskHz ?? 1500, squelch: s.squelch, pilot: !!s.pskPilot });
    // transmit on the receiver's carrier (where the AFC has pulled it), as fldigi does
    this.pskMod?.set({ mode: pm, centerHz: (s.pskHz ?? 1500) + this.psk.offsetHz, level: this.d.txLevel(), pilot: !!s.pskPilot });
    this.olivia.set({ preset: s.oliviaPreset ?? OLIVIA_DEFAULT, centerHz: s.oliviaHz ?? 1500, squelch: s.squelch });
    this.contestia.set({ preset: s.contestiaPreset ?? CONTESTIA_DEFAULT, centerHz: s.contestiaHz ?? 1500, squelch: s.squelch });
    if (this.isContestia()) this.oliviaMod?.set({ preset: s.contestiaPreset ?? CONTESTIA_DEFAULT, centerHz: s.contestiaHz ?? 1500, level: this.d.txLevel(), contestia: true });
    else this.oliviaMod?.set({ preset: s.oliviaPreset ?? OLIVIA_DEFAULT, centerHz: s.oliviaHz ?? 1500, level: this.d.txLevel(), contestia: false });
    this.jtty.set({ centerHz: s.jttyHz ?? 1500 });
    this.cw.set({ centerHz: s.cwHz ?? CW_DEFAULT_HZ, wpm: s.cwWpm ?? CW_DEFAULT_WPM, squelch: s.squelch });
    this.cwMod?.set({ centerHz: s.cwHz ?? CW_DEFAULT_HZ, wpm: s.cwWpm ?? CW_DEFAULT_WPM, level: this.d.txLevel() });
    this.thor.set({ speed: s.thorSpeed ?? THOR_DEFAULT, centerHz: s.thorHz ?? 1500, squelch: s.squelch });
    this.domino.set({ speed: s.dominoSpeed ?? DOMINO_DEFAULT, centerHz: s.dominoHz ?? 1500, squelch: s.squelch });
    this.mt63.set({ speed: s.mt63Speed ?? MT63_DEFAULT, centerHz: s.mt63Hz ?? mt63DefaultHz(MT63_DEFAULT), squelch: s.squelch });
    // MT63's place is fixed for a transmission (its filters are made for it): only the level follows
    if (this.thorMod instanceof Mt63Modulator) this.thorMod.set({ level: this.d.txLevel() });
    else this.thorMod?.set({ centerHz: (this.isDomino() ? s.dominoHz : this.isThrob() ? s.throbHz : this.isFsq() ? s.fsqHz : this.isIfkp() ? s.ifkpHz : s.thorHz) ?? 1500, level: this.d.txLevel() });
    this.throb.set({ speed: s.throbSpeed ?? THROB_DEFAULT, centerHz: s.throbHz ?? 1500, squelch: s.squelch });
    this.wefax.set({ mode: s.wefaxMode ?? WEFAX_DEFAULT, lpm: s.wefaxLpm ?? WEFAX_DEFAULT_LPM, centerHz: s.wefaxHz ?? WEFAX_CARRIER });
    this.navtex.set({ mode: s.navtexMode ?? NAVTEX_DEFAULT, centerHz: s.navtexHz ?? 1000 });
    this.ifkp.set({ speed: s.ifkpSpeed ?? IFKP_DEFAULT, centerHz: s.ifkpHz ?? 1500, squelch: s.squelch });
    this.fsq.set({ speed: s.fsqSpeed ?? FSQ_DEFAULT, centerHz: s.fsqHz ?? 1500, squelch: s.squelch, mycall: this.d.mycall?.() ?? '' });
    this.hell.set({ centerHz: s.hellHz ?? 1000, mode: s.hellMode ?? HELL_DEFAULT, squelch: s.squelch });
    this.hellMod?.set({ centerHz: s.hellHz ?? 1000, level: this.d.txLevel() });
    this.mfsk.set({ speed: s.mfskSpeed ?? MFSK_DEFAULT, centerHz: s.mfskHz ?? 1500, squelch: s.squelch });
    this.mfskMod?.set({ centerHz: s.mfskHz ?? 1500, level: this.d.txLevel() });
    this.sstvTx?.sender.setLevel(this.d.txLevel());
    this.changed();
  }

  /** Audio from the radio (12 kHz). */
  push(samples: Int16Array) {
    if (!this.running) return;
    // while we transmit, the receiver hears ourselves (or nothing): don't print it
    // (SSTV hears every picture's VIS code itself, whatever RxID says, and needs no notice of it)
    if (!this.transmitting) {
      const scan = !!this.d.settings().scanRx;
      if (scan) this.scanner.push(samples);
      else if (this.scanOn) { this.scanner.reset(); this.emit('scan', []); }
      this.scanOn = scan;
      const listen = (this.d.settings().rsidRx ?? 'show') !== 'off', sstv = this.isSstv();
      for (const det of this.detectors) {
        if (!listen && !(sstv && det === this.sstv)) continue;
        for (const found of det.push(samples)) if (!(sstv && found.source === 'vis')) this.emit('detect', found);
      }
    }
    if (!this.transmitting && !this.isSstv()) (this.isMfsk() ? this.mfsk : this.isHell() ? this.hell : this.isThor() ? this.thor : this.isDomino() ? this.domino : this.isMt63() ? this.mt63 : this.isThrob() ? this.throb : this.isFsq() ? this.fsq : this.isIfkp() ? this.ifkp : this.isNavtex() ? this.navtex : this.isWefax() ? this.wefax : this.isCw() ? this.cw : this.isJtty() ? this.jtty : this.isContestia() ? this.contestia : this.isOlivia() ? this.olivia : this.isPsk() ? this.psk : this.demod).push(samples);
    for (let i = 0; i < samples.length; i++) this.ring[(this.total + i) % this.ring.length] = samples[i];
    this.total += samples.length;
    this.sinceRow += samples.length;
    if (this.sinceRow >= 1024 && this.total >= this.ring.length) {
      this.sinceRow = 0;
      const block = new Int16Array(this.ring.length);
      for (let i = 0; i < block.length; i++) block[i] = this.ring[(this.total - this.ring.length + i) % this.ring.length];
      this.emit('spectrum', spectrumRow(block), this.quality);
    }
  }

  // ------------------------------------------------------------ transmit

  /** Add text to send; starts transmitting if not yet. "<RX>" ends after the text before it. */
  async send(text: string) {
    if (!this.running) throw new Error(`Start ${this.mode()} first`);
    if (this.isNavtex()) throw new Error('NAVTEX is receive only');
    if (this.isWefax()) throw new Error('WEFAX is receive only');
    if (this.isSstv()) throw new Error('SSTV sends pictures: use Send picture');
    const parts = text.split(/<RX>/i);
    this.queue += parts[0].replace(/<TX>/gi, '');
    if (parts.length > 1) this.endAfterQueue = true;
    this.changed();
    if (!this.transmitting && (!this.isJtty() || this.jttyLineReady())) await this.keyUp();
  }

  /** End the transmission once the text typed so far has gone out. */
  rx() {
    if (this.transmitting) { this.endAfterQueue = true; this.changed(); return; }
    // JTTY: RX sends the line typed so far
    if (this.running && this.isJtty() && normalizeJtty(this.queue)) { this.endAfterQueue = true; this.changed(); void this.keyUp().catch(() => undefined); }
  }

  /** JTTY: an ended line is waiting (or RX asked for the rest) */
  private jttyLineReady() { return this.queue.includes('\n') || (this.endAfterQueue && !!normalizeJtty(this.queue)); }

  /** JTTY: the next line to send, cut to at most 80 characters at a space; null when none is ready */
  private takeJttyLine(): string | null {
    if (!this.jttyLineReady()) return null;
    const nl = this.queue.indexOf('\n');
    let line = nl >= 0 ? this.queue.slice(0, nl) : this.queue;
    let rest = nl >= 0 ? this.queue.slice(nl + 1) : '';
    // a normalised line longer than 80 characters goes out in pieces, split at spaces
    let norm = normalizeJtty(line);
    if (norm.length > 80) {
      const words = line.trim().split(/\s+/);
      let take = '';
      while (words.length && normalizeJtty(take ? take + ' ' + words[0] : words[0]).length <= 80) take = take ? take + ' ' + words.shift() : words.shift()!;
      if (!take) { take = words[0].slice(0, 80); words[0] = words[0].slice(80); }
      rest = words.join(' ') + (nl >= 0 ? '\n' : '') + rest;
      line = take;
      norm = normalizeJtty(line);
    }
    this.queue = rest;
    return norm;
  }

  /** counts the transmissions and the stops: a stop that comes while the radio is still being keyed counts too */
  private txRun = 0;
  /** key the radio; false when it was stopped meanwhile */
  private async key(): Promise<boolean> {
    const mine = ++this.txRun;
    try {
      await this.d.ptt(true);
    } catch (e) {
      if (mine !== this.txRun) return false;
      this.transmitting = false; this.sstvTx = null;
      this.error = `PTT: ${(e as Error).message}`;
      this.changed();
      throw e;
    }
    if (mine === this.txRun) return true;
    if (!this.transmitting) await this.d.ptt(false).catch(() => undefined);
    return false;
  }

  /** Stop at once: the rest of the text is dropped. */
  abort() {
    if (this.pump) clearInterval(this.pump);
    this.pump = null;
    for (const t of this.echo) clearTimeout(t);
    this.echo = [];
    const was = this.transmitting;
    this.txRun++;
    this.queue = '';
    this.endAfterQueue = false;
    this.finishing = false;
    this.transmitting = false;
    // DominoEX has no error correction: after sending, its receiver starts afresh rather than print while it settles
    if (was && this.isDomino()) this.domino.reset();
    // MT63: its pipes hold what came before we transmitted
    if (was && this.isMt63()) this.mt63.reset();
    // Throb has no error correction either
    if (was && this.isThrob()) this.throb.reset();
    // FSQ: the receiver starts afresh after our own signal
    if (was && this.isFsq()) this.fsq.reset();
    if (was && this.isIfkp()) this.ifkp.reset();
    if (this.sstvTx) { this.sstvTx = null; this.sstv.reset(); }
    if (was) { this.d.streamStop(); void this.d.ptt(false).catch(() => undefined); this.emit('tx-end'); this.changed(); }
    this.pskMod = null;
    this.oliviaMod = null;
    this.cwMod = null;
    this.thorMod = null;
    this.hellMod = null;
    this.mfskMod = null;
    this.cwEcho = '';
    this.jttyTx = false;
  }

  /** Starts a transmission: makes the mode's modulator, keys the radio and sends the preamble. */
  private async keyUp() {
    const s = { ...RTTY_DEFAULTS, ...this.d.settings() };
    const psk = this.isPsk();
    this.mod = new RttyModulator({ centerHz: s.centerHz, shift: s.shift, baud: s.baud, reverse: s.reverse, ...frame(s) }, RATE_OUT, this.d.txLevel());
    this.pskMod = psk
      ? new PskModulator({ mode: this.pskMode(), centerHz: (s.pskHz ?? 1500) + this.psk.offsetHz, pilot: !!s.pskPilot }, RATE_OUT, this.d.txLevel())
      : null;
    this.oliviaMod = this.isOlivia()
      ? new OliviaModulator({ preset: s.oliviaPreset ?? OLIVIA_DEFAULT, centerHz: s.oliviaHz ?? 1500 }, RATE_OUT, this.d.txLevel())
      : this.isContestia()
        ? new OliviaModulator({ preset: s.contestiaPreset ?? CONTESTIA_DEFAULT, centerHz: s.contestiaHz ?? 1500, contestia: true }, RATE_OUT, this.d.txLevel())
        : null;
    this.cwMod = this.isCw()
      ? new CwModulator({ centerHz: s.cwHz ?? CW_DEFAULT_HZ, wpm: s.cwWpm ?? CW_DEFAULT_WPM }, RATE_OUT, this.d.txLevel())
      : null;
    this.thorMod = this.isThor()
      ? new ThorModulator({ speed: s.thorSpeed ?? THOR_DEFAULT, centerHz: s.thorHz ?? 1500 }, RATE_OUT, this.d.txLevel())
      : this.isDomino()
        ? new DominoModulator({ speed: s.dominoSpeed ?? DOMINO_DEFAULT, centerHz: s.dominoHz ?? 1500 }, RATE_OUT, this.d.txLevel())
        : this.isMt63()
          ? new Mt63Modulator({ speed: s.mt63Speed ?? MT63_DEFAULT, centerHz: s.mt63Hz ?? mt63DefaultHz(MT63_DEFAULT) }, RATE_OUT, this.d.txLevel())
          : this.isThrob()
            ? new ThrobModulator({ speed: s.throbSpeed ?? THROB_DEFAULT, centerHz: s.throbHz ?? 1500 }, RATE_OUT, this.d.txLevel())
            : this.isFsq()
              ? new FsqModulator({ speed: s.fsqSpeed ?? FSQ_DEFAULT, centerHz: s.fsqHz ?? 1500, mycall: this.d.mycall?.() ?? '' }, RATE_OUT, this.d.txLevel())
              : this.isIfkp()
                ? new IfkpModulator({ speed: s.ifkpSpeed ?? IFKP_DEFAULT, centerHz: s.ifkpHz ?? 1500 }, RATE_OUT, this.d.txLevel())
                : null;
    this.mfskMod = this.isMfsk()
      ? new MfskModulator({ speed: s.mfskSpeed ?? MFSK_DEFAULT, centerHz: s.mfskHz ?? 1500 }, RATE_OUT, this.d.txLevel())
      : null;
    this.hellMod = this.isHell() ? new HellModulator({ centerHz: s.hellHz ?? 1000, mode: s.hellMode ?? HELL_DEFAULT }, RATE_OUT, this.d.txLevel()) : null;
    this.jttyTx = this.isJtty();
    this.figs = { figs: false };
    // MT63: the receiver runs some seconds behind the audio; let what it still holds print before it stops hearing
    if (this.isMt63() && this.running) this.mt63.flush();
    this.transmitting = true;
    this.finishing = false;
    this.changed();
    if (!await this.key()) return;
    this.aheadUntil = this.now() + 150;
    // RSID first (fldigi's TxID), on the signal's own frequency, so fldigi users see the mode
    const id = s.rsidTx ? rsidFor(s) : null;
    const hzKey = modeHzKey(s.mode ?? 'RTTY');
    if (id && hzKey) {
      const hz = Number(s[hzKey]) + (psk ? this.psk.offsetHz : 0);
      this.queueAudio(rsidWave(id, hz, RATE_OUT, this.d.txLevel(), (s.mode ?? 'RTTY') === 'RTTY' && s.sideband === 'LSB'), '');
    }
    if (this.jttyTx) {
      // JTTY needs no preamble: every frame starts with its own sync
    } else if (this.mfskMod) {
      // zero bits the other side's receiver syncs on, then CR STX CR
      this.queueAudio(this.mfskMod.preamble(), '');
    } else if (this.hellMod) {
      // three dots, as fldigi starts
      this.queueAudio(this.hellMod.preamble(), '');
    } else if (this.thorMod) {
      // THOR: the preamble the other side's receiver syncs on; DominoEX: idles; then CR STX CR
      this.queueAudio(this.thorMod.preamble(), '');
    } else if (this.cwMod) {
      // a moment key up while the radio switches to transmit
      this.queueAudio(this.cwMod.silence(100), '');
    } else if (this.pskMod) {
      // about a second of reversals, so the other side's receiver finds the timing before the text
      this.queueAudio(this.pskMod.preamble(), '');
    } else if (this.oliviaMod) {
      // two blocks of NULs, so the other side's receiver finds the block edges before the text
      this.queueAudio(this.oliviaMod.block([]), '');
      this.queueAudio(this.oliviaMod.block([]), '');
    } else {
      // a little steady mark and two LTRS (NUL with 7 or 8 bits), so the other side's receiver locks before the text
      this.queueAudio(this.mod.wave([], 150), '');
      this.queueAudio(this.mod.wave([rttyIdle(s.rttyBits), rttyIdle(s.rttyBits)]), '');
    }
    this.pump = setInterval(() => this.fill(), 100);
    this.fill();
  }

  /** Queues audio; `text` is shown as sent when it is played, not when it is queued. */
  private queueAudio(w: Float32Array, text: string) {
    const startAt = Math.max(this.aheadUntil, this.now() + 120);
    const ms = (w.length / RATE_OUT) * 1000;
    this.d.stream(w, RATE_OUT);
    if (text) {
      const t = setTimeout(() => { this.emit('sent', text); this.echo = this.echo.filter(x => x !== t); }, Math.max(0, startAt - this.now()));
      this.echo.push(t);
    }
    this.aheadUntil = startAt + ms;
  }

  /**
   * Runs while transmitting: turns typed text (or idle) into audio, AHEAD_MS ahead. This little, so that typing and
   * Stop act soon.
   */
  private fill() {
    if (!this.transmitting || !this.mod) return;
    const s = { ...RTTY_DEFAULTS, ...this.d.settings() };
    const pm = this.pskMod;
    const om = this.oliviaMod;
    // RTTY: 7.5 bits a character; PSK: about 9 bits for an average character and its gap
    const charMs = pm ? ((pm.pskr ? 20 : pm.xpsk ? 12 : pm.psk8fec ? 8 : pm.psk8 ? 4 : 9) / pm.carriers / pm.baud) * 1000 : (framing(frame(s)).length / s.baud) * 1000;
    while (this.aheadUntil - this.now() < AHEAD_MS) {
      if (this.jttyTx) {
        const line = this.takeJttyLine();
        if (line === null) { void this.finish(); return; }
        if (!line) continue;
        const p = packText(line, (s.jttyProfile ?? 'unknown') as ExchangeProfile);
        this.changed();
        if (!p) continue;
        const f0 = jttyF0(s.jttyHz ?? 1500);
        // one frame at a time, so each is echoed when it goes out
        p.frames.forEach((f, i) => {
          const last = i === p.frames.length - 1;
          this.queueAudio(jttyWave([f], f0, RATE_OUT, this.d.txLevel()), frameText(p.atoms[i], last) + (last ? '\n' : ''));
        });
        continue;
      }
      if (this.mfskMod) {
        const mm = this.mfskMod;
        if (this.queue) {
          // about 5 symbols per average character: a few at a time, so typing ahead joins in
          const n = Math.max(1, Math.floor(300 / ((5 / mm.baud) * 1000)));
          const take = this.queue.slice(0, n);
          this.queue = this.queue.slice(n);
          this.queueAudio(mm.text(take), take);
          this.changed();
          continue;
        }
        if (this.endAfterQueue) { void this.finish(); return; }
        this.queueAudio(mm.idle(), '');                     // nothing typed: fldigi's idle
        continue;
      }
      if (this.hellMod) {
        const hm = this.hellMod;
        if (this.queue) {
          // 2 to 3 characters a second: one or two at a time, so typing ahead joins in
          const take = this.queue.slice(0, 1);
          this.queue = this.queue.slice(1);
          this.queueAudio(hm.text(take), take);
          this.changed();
          continue;
        }
        if (this.endAfterQueue) { void this.finish(); return; }
        this.queueAudio(hm.idle(), '');                     // nothing typed: carrier off
        continue;
      }
      if (this.thorMod) {
        const tm = this.thorMod;
        if (this.queue) {
          // THOR: about 8 symbols per average character, DominoEX about 2, Throb 1: a few at a time, so typing ahead joins in
          const n = tm instanceof Mt63Modulator
            ? Math.max(1, Math.floor(300 / tm.symbolMs))   // MT63: one symbol a character
            : Math.max(1, Math.floor(300 / (((this.isThrob() ? 1 : this.isDomino() || this.isFsq() || this.isIfkp() ? 2 : 8) / tm.baud) * 1000)));
          const take = this.queue.slice(0, n);
          this.queue = this.queue.slice(n);
          this.queueAudio(tm.text(take), take);
          this.changed();
          continue;
        }
        if (this.endAfterQueue) { void this.finish(); return; }
        this.queueAudio(tm.idle(), '');                     // nothing typed: a NUL (DominoEX: an idle)
        continue;
      }
      if (this.cwMod) {
        const cm = this.cwMod;
        if (this.queue) {
          // an average character with its gap is about 12 dots: a few at a time, so typing ahead joins in
          const n = Math.max(1, Math.floor(300 / (12 * dotMs(cm.wpm))));
          const take = this.queue.slice(0, n);
          this.queue = this.queue.slice(n);
          const w = cm.text(take);
          // a character that keys nothing (a second space, one Morse has no code for) is echoed with the next one
          if (w.length) { this.queueAudio(w, this.cwEcho + take); this.cwEcho = ''; } else this.cwEcho += take;
          this.changed();
          continue;
        }
        if (this.endAfterQueue) { void this.finish(); return; }
        this.queueAudio(cm.silence(250), '');                 // nothing typed: key up
        continue;
      }
      if (om) {
        if (this.queue) {
          // one block: as many characters as the mode has bits per symbol, the rest of the block is NULs
          const codes: number[] = [];
          let used = 0;
          while (used < this.queue.length && codes.length < om.bps) codes.push(...oliviaChars(this.queue[used++], this.isContestia()));
          const take = this.queue.slice(0, used);
          this.queue = this.queue.slice(used);
          this.queueAudio(om.block(codes), take);
          this.changed();
          continue;
        }
        if (this.endAfterQueue) { void this.finish(); return; }
        this.queueAudio(om.block([]), '');                    // nothing typed: an idle block
        continue;
      }
      if (pm) {
        if (this.queue) {
          const n = Math.max(1, Math.floor(300 / charMs));
          const take = this.queue.slice(0, n);
          this.queue = this.queue.slice(n);
          this.queueAudio(pm.text(take), take);
          this.changed();
          continue;
        }
        if (this.endAfterQueue) { void this.finish(); return; }
        // nothing typed yet: idle with reversals (a quarter second at a time)
        this.queueAudio(pm.idle(Math.round(pm.baud / 4)), '');
        continue;
      }
      if (this.queue) {
        // a few characters at a time, so typing ahead joins in quickly
        const n = Math.max(1, Math.floor(300 / charMs));
        const take = this.queue.slice(0, n);
        this.queue = this.queue.slice(n);
        const codes = encodeRtty(take, this.figs, { usos: s.usos, bits: s.rttyBits });
        if (codes.length) this.queueAudio(this.mod.wave(codes), take);
        this.changed();
        continue;
      }
      if (this.endAfterQueue) { void this.finish(); return; }
      // nothing typed yet: idle with LTRS (NUL with 7 or 8 bits)
      this.queueAudio(this.mod.wave([rttyIdle(s.rttyBits)]), '');
      this.figs.figs = false;
    }
  }

  /** Ends a transmission: the mode's ending, waits until it is played, then unkeys. */
  private async finish() {
    if (this.finishing || !this.mod) return;
    this.finishing = true;
    if (this.pump) clearInterval(this.pump);
    this.pump = null;
    if (this.jttyTx) {
      // nothing to add: the last frame ends with its own ramp
    } else if (this.mfskMod) {
      // CR EOT CR, and zero bits that push the last text through the other side's decoder
      this.queueAudio(this.mfskMod.postamble(), '');
    } else if (this.hellMod) {
      // three dots and a space, as fldigi ends
      this.queueAudio(this.hellMod.postamble(), '');
    } else if (this.thorMod) {
      // CR EOT CR, and NULs (DominoEX: idles) that push the last text through the other side's decoder
      this.queueAudio(this.thorMod.postamble(), '');
    } else if (this.cwMod) {
      // the last character already ends with its gap, key up; trailing spaces are echoed with it
      if (this.cwEcho) { this.queueAudio(this.cwMod.silence(1), this.cwEcho); this.cwEcho = ''; }
    } else if (this.oliviaMod) {
      // a NUL block, so the last text block is confirmed, and the faded end of the last symbol
      this.queueAudio(this.oliviaMod.block([]), '');
      this.queueAudio(this.oliviaMod.flush(), '');
    } else if (this.pskMod) {
      // BPSK: a few reversals to end the last character, then steady carrier fading out;
      // QPSK: zeros that push the last character through the other side's decoder
      this.queueAudio(this.pskMod.postamble(), '');
    } else {
      const tail = this.mod.wave([rttyIdle({ ...RTTY_DEFAULTS, ...this.d.settings() }.rttyBits)]);
      const mark = RttyModulator.fadeOut(this.mod.wave([], 120), RATE_OUT);
      this.queueAudio(tail, '');
      this.queueAudio(mark, '');
    }
    const wait = Math.max(0, this.aheadUntil - this.now()) + 150, run = this.txRun;
    await new Promise(r => setTimeout(r, wait));
    if (!this.finishing || run !== this.txRun) return;   // aborted meanwhile
    this.finishing = false;
    this.endAfterQueue = false;
    this.transmitting = false;
    if (this.isDomino()) this.domino.reset();
    if (this.isMt63()) this.mt63.reset();
    if (this.isThrob()) this.throb.reset();
    if (this.isFsq()) this.fsq.reset();
    if (this.isIfkp()) this.ifkp.reset();
    if (this.isNavtex()) this.navtex.reset();
    if (this.isWefax()) { this.wefax.reset(); this.wefaxPictures = 0; }
    await this.d.ptt(false).catch(() => undefined);
    this.emit('tx-end');
    this.changed();
    this.jttyTx = false;
    // JTTY: a line ended while the last one was going out
    if (this.running && this.isJtty() && this.jttyLineReady()) void this.keyUp().catch(() => undefined);
  }
}

/** Fill a macro's fields: <MYCALL> <CALL> <RST> <NAME> <MYNAME> <MYQTH> <MYGRID> <EXCH> <QSONR> <DATE> <TIME>. */
export function expandMacro(text: string, f: Record<string, string>): string {
  return text.replace(/<([A-Z]+)>/gi, (all, k: string) => {
    const key = k.toUpperCase();
    if (key === 'TX' || key === 'RX') return `<${key}>`;
    if (key === 'DATE') return new Date().toISOString().slice(0, 10);
    if (key === 'TIME') return new Date().toISOString().slice(11, 16).replace(':', '') + 'Z';
    return f[key] ?? all;
  });
}
