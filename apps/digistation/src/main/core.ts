/**
 * File Name core.ts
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
 * Part of : Main process – Start and settings
 * Purpose : The heart of the main process: owns every engine and is the one API behind window, web and phone.
 *
 * Everything the user interface can ask for, shared by the desktop window
 * (over IPC) and the web interface (over a WebSocket). Both see the same
 * sessions; recent output is kept per session so a client that joins later
 * (or reloads) gets the screen back.
 */
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { ADIF_NAME } from './migrate';
import { randomUUID } from 'node:crypto';
import type {
  AudioDevices, DigiMode, Ft8Decode, Ft8Event, Ft8Status, Ft8Qso, Ft8TxCommand, Ft8TxState,
  PickedFile, SendRequest, SessionEvent, SessionInfo, SessionSnapshot, SessionsEvent, Settings, TransferStatus,
  Detection, ScanClip, SstvPic, RttyEvent, RttyQso, RttySettings, RttyStatus, FreeDvSettings, FreeDvStatus, FreeDvMode, RigTune, RigSettings, CatShareSettings, CatShareStatus, RadioEvent, SwrSettings, SwrState, AlarmCmd, AlarmResult, SwrAlarmSettings, KeyboardMode,
} from '../shared/types';
import { FREEDV_MODES } from '../shared/types';
import { FreeDvStation } from './freedv';
import { Ft8Engine, findJt9 } from './ft8';
import { modeDef, DEFAULT_AUTO, DEFAULT_FOX } from '../shared/modes';
import { DIAL_SETTLE_MS, Ft8Tx, findFt8code, toneWave } from './ft8tx';
import { HeardPeriods } from './clearspot';
import { makeRig, modeKeepDial, rigLabel, tuneRig, Rig, findRigctld, hamlibModels, ShareRig } from './rig';
import { CatShare, makeCatShare } from './catshare';
import { HamlibBridge } from './hamlibbridge';
import { SwrMeter } from './swr';
import { SwrAlarm } from './alarm';
import { AutoAlc } from './autoalc';
import { adifRecord, bandOf, sendAdifUdp, logForm } from './adif';
import { getSettings, saveSettings, sealSecrets, setPalettes, profileSecret, dirs, wrlSecret, aiSecret, lotwSecret, hrdLogSecret } from './settings';
import { downloadLotwLog, qsoMode, readAdifQsos } from './lotwlog';
import { B4Index } from './b4index';
import { HrdLog, findHrdSqlite, type HrdLogConfig } from './hrdlog';
import { askText, listClips, readClip, saveClip, writeClip } from './scanclip';
import { askAi } from './scanai';
import { askClaude } from './scanclaude';
import { SevenPlusStore, uniquePath } from './collector';
import { Session } from './session';
import { pack7plus } from './pack7plus';
import { encode7plus, isCorrection, parseErrReport, makeCorrection, dosName, ErrReport } from './sevenplus';
import { serialModule } from './transports';
import { wantReason } from './maillist';
import { MailStore } from './mailfile';
import { MiniBbs } from './minibbs';
import { UpdateChecker } from './update';
import { tunePlan } from './tune';
import { RttyEngine, RTTY_DEFAULTS } from './rttyengine';
import { keyboardSignal } from './signal';
import { keyboardNow, sidebandAt } from '../shared/bandplan';
import { CONTESTIA_DEFAULT, CONTESTIA_PRESETS, OLIVIA_DEFAULT, OLIVIA_PRESETS, oliviaShape, type ContestiaPreset, type OliviaPreset } from './olivia';
import { THOR_DEFAULT, isThorSpeed, thorShape } from './thor';
import { DOMINO_DEFAULT, dominoShape, isDominoSpeed } from './dominoex';
import { THROB_DEFAULT, isThrobSpeed, throbShape } from './throb';
import { FSQ_BW, FSQ_DEFAULT, isFsqSpeed } from './fsq';
import { IFKP_BW, IFKP_DEFAULT, isIfkpSpeed } from './ifkp';
import { NAVTEX_BW, NAVTEX_DEFAULT, isNavtexMode } from './navtex';
import { deleteSstv, listSstv, readSstv, sstvFileName } from './sstvfiles';
import { SSTV_DEFAULT, sstvMode, sstvPng, type SstvMode, type SstvPicture } from './sstv';
import { WEFAX_BW, WEFAX_CARRIER, WEFAX_DEFAULT, WEFAX_DEFAULT_LPM, isWefaxLpm, isWefaxMode, wefaxPng } from './wefax';
import { deflateSync } from 'node:zlib';
import { MT63_DEFAULT, isMt63Speed, mt63DefaultHz, mt63Shape } from './mt63';
import { HELL_DEFAULT, hellShape, isHellMode } from './hell';
import { MFSK_DEFAULT, isMfskSpeed, mfskShape } from './mfsk';
import { RTTY_PARITIES, framing, type RttyParity } from './rtty';
import { isPskMode, pskHalfWidth, OFDM } from './psk';
import { CW_DEFAULT_HZ, CW_DEFAULT_WPM } from './cw';
import { wrlLog, wrlWhoAmI } from './wrl';
import type { DataFileKind, HrdLogTest, LotwLogStatus, ConnKind, MailDraft, MailEvent, MailFolder, MailRules, MailView } from '../shared/types';
import { HELL_LOG_MODE, PSK_KEYBOARD_MODES } from '../shared/types';
import { WsjtxUdp, listInterfaces, slotFromTime, type UdpRequest, type UdpStatus } from './wsjtxudp';
import { PskReporter } from './pskreporter';
import { appVersion } from './update';
import { addCountries, countryOf, usPlace } from './country';
import { DataFiles } from './datafiles';
import { Clock } from './clock';
import { cleanScanActions } from '../shared/scanactions';
import { Decimator, SoundModem, SPEED, type PacketSpeed } from './soundmodem';
import { setSoundModemProvider, type KissLinkSpec, type SoundLink } from './kiss';

const HISTORY_EVENTS = 4000;
const HISTORY_CHARS = 400_000;

/** One open connection with its recent output, so a window or browser that joins later can be brought up to date. */
interface Entry { session: Session; info: SessionInfo; state: SessionSnapshot['state']; history: SessionEvent[]; chars: number }

/** Audio capture lives in an Electron window; the core only needs these. */
export interface AudioAdapter {
  /** the input, at 12 kHz unless asked (48 kHz for 9600 Bd packet) */
  start(label?: string, rate?: number): void;
  stop(): void;
  devices(): Promise<AudioDevices>;
  /** play to the output device `label`, starting at wall time startMs, at level `gain` (0 to 1); resolves when done */
  play(samples: Float32Array, rate: number, startMs: number, label?: string, gain?: number): Promise<void>;
  /** the level of what is playing now */
  setGain?(gain: number): void;
  stopPlay(): void;
  /** queue audio straight after what is already queued (RTTY's continuous transmit) */
  stream(samples: Float32Array, rate: number, label?: string): void;
  streamStop(): void;
  /** a second input (FreeDV's microphone), apart from the radio's */
  micStart?(label: string | undefined, rate: number): void;
  micStop?(): void;
  /** a second output stream (FreeDV's speaker), apart from the radio's */
  speak?(samples: Float32Array, rate: number, label?: string): void;
  speakStop?(): void;
  /** the SWR alarm on (sound and/or light) or off; resolves with what was found */
  alarm?(c: AlarmCmd): Promise<AlarmResult>;
}

/** connections that are not a BBS session: no mail goes over them */
const NOT_BBS: ConnKind[] = ['monitor', 'dxcluster', 'aprs', 'js8'];

/**
 * Events: 'session' (SessionEvent), 'transfer' (TransferStatus), 'sessions' (SessionsEvent),
 * 'settings' (Settings), 'ft8' (Ft8Event).
 */
export class Core extends EventEmitter {
  readonly store = new SevenPlusStore(dirs.incoming, dirs.downloads);
  readonly mail = new MailStore(dirs.mail, () => getSettings().mycall);
  readonly update = new UpdateChecker(() => getSettings().updateCheck !== false);
  /** country file and LoTW user list, downloaded monthly (Settings → Decode list) */
  readonly files = new DataFiles(() => path.join(dirs.data(), 'Data'), () => getSettings().ft8?.dataAuto !== false,
    k => { if (k !== 'lotw') { this.worked = { mtime: -1, set: new Set() }; this.index.forgetCountries(); this.logStamps = { own: '', lotw: '' }; this.hrdLog.close(); this.hrdLog = new HrdLog(); } }, `DigiStation/${appVersion()}`);
  /** Settings → Clock: NTP check; warns on the FT8 screen when the clock is over a second off */
  readonly clock = new Clock(() => getSettings().clock ?? {}, ms => {
    if (Math.abs(ms) >= 1000) this.emit('ft8', { type: 'notice', text: `The clock is ${(Math.abs(ms) / 1000).toFixed(1)} s ${ms > 0 ? 'slow' : 'fast'}: FT8 needs it within a second. Settings → Clock`, level: 'error' });
  });
  readonly mini = new MiniBbs(this.mail, this.store, () => getSettings().mycall);
  private entries = new Map<string, Entry>();
  /** grids heard in the digital modes, by call, so a station's report and 73 lines show its state too */
  private readonly grids = new Map<string, string>();
  readonly ft8: Ft8Engine;
  audio: AudioAdapter | null = null;
  readonly rtty: RttyEngine;
  readonly freedv: FreeDvStation;

  /**
   * Wires every engine's events to the ones the user interfaces listen to. Nothing touches the radio or the sound
   * card yet.
   */
  constructor() {
    super();
    setSoundModemProvider(spec => this.openPacket(spec));
    this.setMaxListeners(100);
    this.store.on('update', (t: TransferStatus) => this.emit('transfer', t));
    setTimeout(() => this.lotwAuto(), 20_000);
    setInterval(() => { void this.readHrdLog(); void this.refreshLogs(); }, 10_000).unref?.();
    setTimeout(() => { void this.refreshLogs(); void this.readHrdLog(); }, 2000);
    setInterval(() => this.lotwAuto(), 60_000).unref?.();
    this.mini.on('mail', (e: MailEvent) => this.emit('mail', e));
    const f = () => getSettings().ft8 ?? { depth: 3, dialHz: 14_074_000, mode: 'FT8' as const, saveWav: false };
    this.ft8 = new Ft8Engine({
      jt9: () => findJt9(f().jt9Path),
      workDir: dirs.ft8Work,
      depth: () => f().depth,
      saveDir: () => (f().saveWav ? dirs.ft8() : null),
      sentDuring: (from, to) => this.tx?.sentDuring(from, to) ?? false,
    });
    this.ft8.configure(f().mode, f().periods?.[f().mode], f().submodes?.[f().mode]);
    this.ft8.dialHz = f().dialHz;
    const ev = (e: Ft8Event) => this.emit('ft8', e);
    this.ft8.on('decodes', (decodes: Ft8Decode[], dialHz: number) => {
      addCountries(decodes, {
        b4: (kind, key, mode) => this.b4(kind, key, mode),
        wanted: { dxcc: f().wantDxcc !== false, state: !!f().wantState, county: !!f().wantCounty && f().dataAuto !== false, prefix: !!f().wantPfx },
        myGrid: f().myGrid, miles: f().distKm !== true,
        lotw: f().lotw !== false && f().dataAuto !== false ? call => this.files.isLotw(call, f().lotwDays ?? 365) : undefined,
        grids: this.grids,
        countyOf: call => this.files.countyOf(call),
      });
      ev({ type: 'decodes', decodes });
      this.logDecodes(decodes, dialHz);
    });
    this.ft8.on('spectrum', (row: Uint8Array) => ev({ type: 'spectrum', row: Buffer.from(row).toString('base64') }));
    this.ft8.on('level', (db: number) => { if (++this.levelN % 5 === 0) ev({ type: 'level', db }); });
    this.ft8.on('status', (status: Ft8Status) => ev({ type: 'status', status }));

    this.tx = new Ft8Tx({
      me: () => getSettings().mycall,
      myGrid: () => f().myGrid,
      ft8code: () => findFt8code(findJt9(f().jt9Path)),
      rig: () => this.rig,
      split: () => getSettings().rig?.split ?? 'none',
      rigMode: () => getSettings().rig?.mode ?? 'DATA',
      rigLabel: () => rigLabel(getSettings().rig ?? { kind: 'vox' }),
      play: (s, r, at) => this.audio ? this.playTx(s, r, at) : Promise.reject(new Error('Audio is not available')),
      stopPlay: () => { this.audio?.stopPlay(); this.autoAlc.silence(); },
      carrier: () => this.tuning,
      level: () => 1, // the audio window sets the level, so that it can be moved on the air
      stopCalls: () => f().stopCalls ?? 10,
      autoStopMin: () => f().autoStopMin ?? 60,
      autoLog: () => !!f().autoLog,
      clearAfterLog: () => !!getSettings().logging?.clearAfterLog,
      dialHz: () => this.ft8.dialHz,
      log: q => this.logQso(q),
      auto: () => ({ ...DEFAULT_AUTO, ...f().auto }),
      worked: (call, any) => this.workedBefore('call', call, any),
      gridOf: call => this.grids.get(call),
      fox: () => ({ ...DEFAULT_FOX, ...f().fox }),
      workedGrid: (grid, any) => this.workedBefore('grid', grid, any),
      mode: () => this.ft8.mode,
      period: () => this.ft8.period,
      submode: () => this.ft8.submode,
      jt9: () => findJt9(f().jt9Path),
      wspr: () => ({ dbm: f().wsprDbm ?? 37, pct: f().wsprPct ?? 20 }),
      heard: () => this.heard.list(this.heardWhere()),
    });
    this.tx.on('state', (tx: Ft8TxState) => ev({ type: 'tx', tx: { ...tx, rigKind: getSettings().rig?.kind, rigError: this.rigError, dialFromRig: this.rigDial } }));
    this.tx.on('error', (text: string) => ev({ type: 'notice', text, level: 'error' }));
    this.tx.on('info', (text: string) => ev({ type: 'notice', text, level: 'info' }));
    this.tx.on('logged', ({ qso, where }: { qso: Ft8Qso; where: string }) => ev({ type: 'logged', qso, where }));
    // before onDecodes: an Auto CQ that starts from these decodes may look for a clear spot
    this.ft8.on('heard', (slot: number, audio: Int16Array) => this.heard.sound(this.heardWhere(), slot, audio));
    this.ft8.on('decodes', (decodes: Ft8Decode[]) => this.heard.decoded(decodes));
    this.ft8.on('decodes', (decodes: Ft8Decode[]) => this.tx.onDecodes(decodes));

    // RTTY: the same sound card and radio, one screen at a time
    const rs = () => ({ ...RTTY_DEFAULTS, ...getSettings().rtty });
    this.rtty = new RttyEngine({
      settings: rs,
      audioStart: () => this.audioUse('rtty', true),
      audioStop: () => this.audioUse('rtty', false),
      stream: (w, rate) => this.streamTx(w, rate),
      streamStop: () => this.streamTxStop(),
      txLevel: () => f().txLevel ?? 0.3,
      ptt: async on => { const r = this.rig; if (r) await r.ptt(on); },
      mycall: () => getSettings().mycall ?? '',
      setSideband: async () => {
        await this.openRig(false);
        const want = this.keyboardRadioMode(rs().mode ?? 'RTTY', this.rigDial);
        if (this.rig && want) await modeKeepDial(this.rig, want);
      },
    });
    // FreeDV voice: the same sound card and radio, its own speaker and microphone
    const fd = () => getSettings().freedv ?? {};
    this.freedv = new FreeDvStation({
      settings: fd,
      level: () => f().txLevel ?? 0.3,
      radioIn: (on, rate) => this.audioUse('freedv', on, false, rate),
      mycall: () => getSettings().mycall ?? '',
      speak: (s, rate) => { this.audio?.speak?.(s, rate, fd().speakerLabel || undefined); this.emit('speech', s, rate); },
      speakStop: () => this.audio?.speakStop?.(),
      mic: (on, rate) => { if (on && this.phoneTalks) return; if (on) this.audio?.micStart?.(fd().micLabel || undefined, rate); else this.audio?.micStop?.(); },
      radioOut: (s, rate) => this.streamTx(s, rate),
      radioOutStop: () => this.streamTxStop(),
      ptt: async on => { const r = this.rig; if (r) await r.ptt(on); },
      openRig: async () => { if (!this.rig) await this.openRig(false); },
    });
    this.freedv.on('status', (status: FreeDvStatus) => this.emit('freedv', { type: 'status', status: { ...status, dialHz: this.rigDial } }));

    const rev = (e: RttyEvent) => this.emit('rtty', e);
    this.rtty.on('scan', (signals: Detection[]) => rev({ type: 'scan', signals }));
    let rx = '', rxTimer: NodeJS.Timeout | null = null;
    this.rtty.on('rx', (ch: string) => {
      // characters in small bunches, not one message each
      rx += ch;
      rxTimer ??= setTimeout(() => { rxTimer = null; const t = rx; rx = ''; rev({ type: 'rx', text: t }); }, 60);
    });
    // Feld Hell: columns of dots, a few at a time
    let cols: Uint8Array[] = [];
    let colTimer: NodeJS.Timeout | null = null;
    this.rtty.on('hell', (col: Uint8Array) => {
      cols.push(col);
      colTimer ??= setTimeout(() => { colTimer = null; const c = cols; cols = []; rev({ type: 'hell', cols: Buffer.concat(c).toString('base64') }); }, 80);
    });
    // WEFAX: picture lines a few at a time; a whole picture is saved as a PNG in the data folder's WEFAX folder
    let wrows: Uint8Array[] = [], wfirst = 0, wwidth = 0;
    let wTimer: NodeJS.Timeout | null = null;
    this.rtty.on('wefax-row', (row: Uint8Array, index: number, width: number) => {
      if (!wrows.length) { wfirst = index; wwidth = width; }
      wrows.push(row);
      wTimer ??= setTimeout(() => { wTimer = null; const r = wrows; wrows = []; rev({ type: 'wefax', width: wwidth, first: wfirst, rows: Buffer.concat(r).toString('base64') }); }, 100);
    });
    this.rtty.on('wefax-image', (rows: Uint8Array[], width: number) => {
      try {
        const folder = dirs.wefax();
        fs.mkdirSync(folder, { recursive: true });
        const t = new Date(), p2 = (n: number) => String(n).padStart(2, '0');
        const name = `wefax_${t.getFullYear()}${p2(t.getMonth() + 1)}${p2(t.getDate())}_${p2(t.getHours())}${p2(t.getMinutes())}${p2(t.getSeconds())}.png`;
        fs.writeFileSync(path.join(folder, name), wefaxPng(rows, width, b => deflateSync(b)));
        this.rtty.wefaxSavedTo(path.join(folder, name));
      } catch (e) { console.error('WEFAX: the picture was not saved', e); }
    });
    // SSTV: picture lines a few at a time; the whole picture, drawn again when it ends, saved as a PNG in the
    // data folder's SSTV folder and sent once more
    let srows: Uint8Array[] = [], sfirst = 0, smode: SstvMode | null = null;
    let sTimer: NodeJS.Timeout | null = null;
    const sflush = () => {
      if (sTimer) { clearTimeout(sTimer); sTimer = null; }
      if (!srows.length || !smode) return;
      const r = srows; srows = [];
      rev({ type: 'sstv', mode: smode.name, width: smode.width, height: smode.height, first: sfirst, rows: Buffer.concat(r).toString('base64') });
    };
    this.rtty.on('sstv-rows', (first: number, rows: Uint8Array[], m: SstvMode) => {
      if (srows.length && (m !== smode || first !== sfirst + srows.length)) sflush();
      if (!srows.length) { sfirst = first; smode = m; }
      srows.push(...rows);
      sTimer ??= setTimeout(sflush, 100);
    });
    this.rtty.on('sstv-image', (p: SstvPicture) => {
      sflush();
      const m = p.mode;
      rev({ type: 'sstv', mode: m.name, width: m.width, height: m.height, first: 0, rows: Buffer.concat(p.rows).toString('base64'), final: true });
      try {
        const folder = dirs.sstv();
        fs.mkdirSync(folder, { recursive: true });
        const name = sstvFileName(new Date(), m.id, this.rigDial);
        fs.writeFileSync(path.join(folder, name), sstvPng(p.rows, m.width, b => deflateSync(b)));
        this.rtty.sstvSavedTo(path.join(folder, name));
      } catch (e) { console.error('SSTV: the picture was not saved', e); }
    });
    this.rtty.on('sent', (text: string) => rev({ type: 'sent', text }));
    this.rtty.on('tx-end', () => rev({ type: 'tx-end' }));
    this.rtty.on('detect', (detection: Detection) => rev({ type: 'detect', detection }));
    let rows = 0;
    this.rtty.on('spectrum', (row: Uint8Array) => { if (++rows % 2 === 0) rev({ type: 'spectrum', row: Buffer.from(row).toString('base64') }); });
    this.rtty.on('status', (status: RttyStatus) => rev({ type: 'status', status: { ...status, dialHz: this.rigDial, signal: keyboardSignal(status.settings) } }));

    // Reporting: PSK Reporter spots and the WSJT-X UDP server
    this.udp = new WsjtxUdp(`DigiStation ${appVersion()}`);
    this.udp.on('request', (r: UdpRequest) => this.onUdpRequest(r));
    this.udp.on('error', (e: Error) => this.emit('ft8', { type: 'notice', text: `UDP server: ${e.message}`, level: 'error' }));
    this.psk = new PskReporter(() => ({ call: getSettings().mycall || '', grid: f().myGrid || '', software: `DigiStation ${appVersion()}` }));
    this.ft8.on('decodes', (decodes: Ft8Decode[], dialHz: number) => {
      if (!decodes.length) return;
      // the band was changed while these were heard: which band they are from is not known, so they are not reported
      const moved = () => this.ft8.dialMovedSince(decodes[0].slot);
      if (moved()) return;
      this.udp.decodes(decodes);
      // the radio is asked every 3 s, so a change made on the radio itself shows up to that much later
      setTimeout(() => {
        if (!moved() && !this.rigSilent) this.psk.add(decodes, dialHz, getSettings().reporting?.pskAllStations ?? true);
      }, 4000).unref();
    });
    this.ft8.on('status', () => this.udpStatus());
    // as WSJT-X: a status when the decoder starts and one when it is done, which programs like HRD Alert go by
    this.ft8.on('busy', () => this.udpStatus());
    this.tx.on('state', () => this.udpStatus());
    this.applyReporting();

    const radio = (e: RadioEvent) => this.emit('radio', e);
    this.swr.on('swr', (swr: SwrState) => {
      this.alarm.update(swr);
      radio({ type: 'swr', swr: { ...swr, alarm: this.alarm.on } });
      // in Hamlib/net mode the ALC meter comes from rigctld here (radio sharing has its own 'alc' from the 'meter' event)
      const src = this.swrSettings().source;
      if (src === 'rig' || src === 'net') radio({ type: 'alc', tx: swr.tx, alc: swr.alc ?? null });
    });
    // with radio sharing its own reading counts (setShare)
    this.swr.on('alc', (alc: number) => this.autoAlc.reading(alc));
    this.applyAutoAlc();
    this.swr.on('notice', (text: string, level: 'info' | 'error') => radio({ type: 'notice', text, level }));
    // SWR over the stop limit: halt FT8 and the rest, and unkey the radio, whoever keyed it
    this.swr.on('stop', () => {
      this.tx.halt(); this.rtty.abort(); this.freedv.cut();
      void this.rig?.ptt(false).catch(() => undefined);
      this.share?.unkey();
    });
  }

  // ------------------------------------------------------------ transmit level and Auto ALC

  /** Auto ALC: sets the transmit level from the radio's ALC, in every mode but packet (its bursts are too short). */
  readonly autoAlc = new AutoAlc({
    on: () => !!getSettings().ft8?.autoAlc,
    sending: () => this.tuning || this.tx.state().transmitting || this.tx.state().tuning || this.rtty.transmitting || this.freedv.status().talking,
    level: () => getSettings().ft8?.txLevel ?? 0.3,
    set: level => {
      const s = getSettings();
      this.userLevel = null;
      // a settings file that cannot be written must not end the SWR meter's round, which brings the readings
      try { saveSettings({ ...s, ft8: { ...(s.ft8 ?? { depth: 3, dialHz: 14_074_000, mode: 'FT8', saveWav: false }), txLevel: level } }); } catch (e) { console.error('Auto ALC: the level was not saved', e); return; }
      this.levelChanged();
    },
    band: () => bandOf(this.rigDial ?? this.ft8.dialHz),
    swrHigh: () => this.swr.state.high || (this.swr.state.swr ?? 1) > 2,
    show: (state, text) => this.emit('radio', { type: 'autoalc', on: !!getSettings().ft8?.autoAlc, level: getSettings().ft8?.txLevel ?? 0.3, state, text } satisfies RadioEvent),
    notice: (text, level) => this.emit('radio', { type: 'notice', text, level } satisfies RadioEvent),
  });
  private alcTimer: NodeJS.Timeout | null = null;
  /** Follows Auto ALC's switch; its clock runs only while it is on. */
  private applyAutoAlc() {
    const on = !!getSettings().ft8?.autoAlc;
    if (!on && this.alcTimer) { clearInterval(this.alcTimer); this.alcTimer = null; }
    if (on && !this.alcTimer) { this.alcTimer = setInterval(() => this.autoAlc.tick(), 250); this.alcTimer.unref(); }
    this.autoAlc.tick();
  }
  /**
   * The saved level, for what is on the air now. Sound that is played whole gets it in the audio window; the keyboard
   * modes and voice put it in the samples they make next. Never both.
   */
  private levelChanged() {
    this.audio?.setGain?.(getSettings().ft8?.txLevel ?? 0.3);
    if (this.rtty.running) this.rtty.applySettings();
    this.freedv.levelChanged();
  }
  /** Plays a whole transmission at the transmit level. */
  private playTx(s: Float32Array, rate: number, at: number): Promise<void> {
    const f = getSettings().ft8, from = Math.max(at, Date.now());
    this.autoAlc.sound(from, from + (s.length / rate) * 1000, true);
    return this.audio!.play(s, rate, at, f?.outputLabel, f?.txLevel ?? 0.3);
  }
  private streamEnd = 0;
  /** Queues sound of a keyboard mode or voice, which has the level in it. */
  private streamTx(s: Float32Array, rate: number) {
    const from = Math.max(this.streamEnd, Date.now() + 100), quiet = (getSettings().ft8?.txLevel ?? 0.3) * 0.05;
    this.streamEnd = from + (s.length / rate) * 1000;
    this.autoAlc.sound(from, this.streamEnd, false, s.some(v => Math.abs(v) > quiet));
    this.audio?.stream(s, rate, getSettings().ft8?.outputLabel);
  }
  /** Drops what is queued. */
  private streamTxStop() {
    this.streamEnd = 0;
    this.autoAlc.silence();
    this.audio?.streamStop();
  }

  /** SWR while transmitting */
  readonly swr = new SwrMeter({ settings: () => this.swrSettings(), rig: () => getSettings().rig });
  /** the SWR alarm: sound and/or light while the SWR is over the limit */
  readonly alarm = new SwrAlarm({
    settings: () => getSettings().swrAlarm,
    send: c => this.audio?.alarm ? this.audio.alarm(c).then(r => {
      if (c.on && r.error) this.emit('radio', { type: 'notice', text: `SWR alarm: ${r.error}`, level: 'error' } satisfies RadioEvent);
      return r;
    }) : Promise.resolve({ error: 'no sound or light here' }),
    changed: () => this.emit('radio', { type: 'swr', swr: { ...this.swr.state, alarm: this.alarm.on } } satisfies RadioEvent),
  });
  /** The Test button for the SWR alarm, with the settings as they are on the screen (not saved yet). */
  async alarmTest(a: SwrAlarmSettings): Promise<AlarmResult> {
    if (!a.sound && !a.light) return { error: 'Tick the sound or the light first' };
    return await (this.alarm.test(a) as Promise<AlarmResult>);
  }
  /** Silences the SWR alarm for the rest of this transmission. */
  alarmSilence() { this.alarm.silence(); }

  /** The SWR meter's settings; until the user chose one, radio sharing is the source when it is on. */
  private swrSettings(): SwrSettings {
    const s = getSettings();
    return s.swr ?? { source: s.catShare?.enabled ? 'share' : 'off' };
  }

  // ------------------------------------------------------------ radio sharing (HRD and DigiStation on one CAT port)

  private share: CatShare | null = null;
  private hamlibBridge: HamlibBridge | null = null;
  private shareSet: CatShareSettings | undefined;
  private shareBusy: Promise<void> = Promise.resolve();
  /** start, stop or change it, one at a time */
  private setShare(want: CatShareSettings | undefined): Promise<void> {
    this.shareSet = want;
    this.shareBusy = this.shareBusy.then(async () => {
      const old = this.share;
      this.share = null;
      await old?.stop();
      if (!want?.enabled || !want.device) { if (old) this.emit('radio', { type: 'share', status: this.catShareStatus() } satisfies RadioEvent); return; }
      const s = this.share = makeCatShare(want);
      s.on('meter', (m: { tx: boolean; swr: number | null; alc: number | null }) => {
        this.swr.shared(m);
        this.emit('radio', { type: 'alc', tx: m.tx, alc: m.alc } satisfies RadioEvent);
      });
      s.on('alc', (alc: number) => {
        const src = this.swrSettings().source;
        if (src !== 'rig' && src !== 'net') this.autoAlc.reading(alc);
      });
      s.on('notice', (text: string, level: 'info' | 'error') => this.emit('radio', { type: 'notice', text, level } satisfies RadioEvent));
      let hrdWas = false;
      s.on('status', (status: CatShareStatus) => {
        if (this.share !== s) return;
        this.emit('radio', { type: 'share', status } satisfies RadioEvent);
        if (status.hrd && !hrdWas) this.hrdReconnected();
        hrdWas = status.hrd;
      });
      await s.start().catch(e => this.emit('radio', { type: 'notice', text: (e as Error).message, level: 'error' } satisfies RadioEvent));
    });
    return this.shareBusy;
  }
  /** Starts, stops or restarts radio sharing, only when its settings changed. */
  applyCatShare(): Promise<void> {
    const want = getSettings().catShare;
    return JSON.stringify(want) === JSON.stringify(this.shareSet) ? this.shareBusy : this.setShare(want);
  }
  /** DigiStation is closing: the radio back to receive if HRD left it keyed, and the port closed */
  stopCatShare(): Promise<void> { return this.setShare(undefined); }
  /** Radio sharing as Settings shows it. */
  catShareStatus(): CatShareStatus {
    return this.share?.status() ?? { on: false, radio: false, hrd: false, port: getSettings().catShare?.port || 2001 };
  }

  readonly udp: WsjtxUdp;
  readonly psk: PskReporter;

  /** Puts the UDP (WSJT-X protocol) and PSK Reporter settings into effect. */
  private applyReporting() {
    const r = getSettings().reporting;
    this.udp.apply(r);
    this.psk.apply(!!r?.pskReporter, !!r?.pskReporterTcp);
    this.udpStatus(true);
  }

  /** network interfaces for the UDP server's multicast choice */
  netInterfaces() { return listInterfaces(); }

  /** Tells UDP programs what this "WSJT-X" is doing; sent when it changed, or always with `force`. */
  private udpStatus(force = false) {
    if (!this.udp.running) return;
    const tx = this.tx.state(), st = this.ft8.status();
    const s: UdpStatus = {
      dialHz: this.ft8.dialHz, mode: st.mode, dxCall: tx.dxCall, report: String(Math.round(tx.report || 0)), txMode: st.mode,
      txEnabled: tx.enabled, transmitting: tx.transmitting || tx.tuning, decoding: this.ft8.decoding, rxDf: tx.txFreq, txDf: tx.txFreq,
      deCall: getSettings().mycall || '', deGrid: getSettings().ft8?.myGrid || '', dxGrid: tx.dxGrid, watchdog: false,
      submode: st.submode ?? '', periodS: modeDef(st.mode).periods.length > 1 ? st.period : undefined, txMessage: tx.lastSent ?? '',
    };
    this.udp.status(s, force);
  }

  /** a request from JTAlert, GridTracker …, when "accept UDP requests" is on */
  private onUdpRequest(r: UdpRequest) {
    const rep = getSettings().reporting;
    if (!rep?.udpAccept) return;
    const who = r.from.replace(/:\d+$/, '');
    const note = (text: string) => {
      if (rep.udpNotify) this.emit('ft8', { type: 'notice', text: `UDP request from ${who}: ${text}`, level: 'info' });
      if (rep.udpRestore) this.emit('restore-window');
    };
    switch (r.kind) {
      case 'reply': {
        const recent = this.ft8.status(true).recent ?? [];
        const slot = slotFromTime(r.time);
        const dec = recent.find(d => d.msg === r.message && Math.abs(d.slot - slot) < 1000)
          ?? recent.find(d => d.msg === r.message)
          ?? { slot, utc: '', snr: r.snr, dt: r.dt, freq: r.df, msg: r.message, mode: this.ft8.mode, doubtful: r.lowConfidence };
        this.ft8Tx({ a: 'call', decode: dec });
        note(`calling ${this.tx.state().dxCall || r.message}`);
        break;
      }
      case 'halt':
        if (r.autoOnly) this.ft8Tx({ a: 'enable', on: false }); else this.ft8Tx({ a: 'halt' });
        note(r.autoOnly ? 'Enable TX off' : 'transmitting halted');
        break;
      case 'freeText':
        this.ft8Tx({ a: 'set', p: { freeText: r.text.slice(0, 37) } });
        if (r.send && r.text) this.ft8Tx({ a: 'enable', on: true });
        note(r.text ? `free text "${r.text}"${r.send ? ', sending' : ''}` : 'free text cleared');
        break;
      case 'replay':
        this.udp.decodes(this.ft8.status(true).recent ?? [], false);
        break;
      case 'clear':
      case 'location':
        break; // nothing to clear here; DigiStation's grid comes from Settings
    }
    // the client sees the result even when transmitting was refused (no callsign, no WSJT-X encoder)
    this.udpStatus();
  }

  private levelN = 0;
  readonly tx: Ft8Tx;
  private rig: Rig | null = null;
  private rigError?: string;
  private rigDial?: number;
  /** linked, but it has stopped giving its frequency: the band is not known */
  private rigSilent = false;
  /** counts the changes of frequency sent to the radio, so that an answer from before one is not taken as news */
  private dialSets = 0;
  private rigPoll: NodeJS.Timeout | null = null;
  private rigOpening: Promise<void> | null = null;

  /** the radio was lost or let go while keyed: it is put back to receive as soon as it is connected again */
  private unkeyDue = false;
  private reopenTimer: NodeJS.Timeout | null = null;
  /** the pause before a lost radio is tried again */
  private reopenMs = 3000;
  /** DigiStation is closing: nothing opens the radio again */
  private ending = false;

  /** A lost radio is needed again without anyone asking: it was keyed, or HRD uses it through the bridge. */
  private reopenWanted() {
    if (this.ending) return false;
    const rs = getSettings().rig;
    return this.unkeyDue || (rs?.kind === 'hamlib' && !!rs.hrdBridge && (this.ft8.running || this.rtty.running || this.freedv.isRunning || !!this.packet));
  }

  /** Opens a lost radio again, as often as it takes. That also unkeys it. Safety: do not weaken. */
  private reopenLater() {
    if (this.reopenTimer || !this.reopenWanted()) return;
    this.reopenTimer = setTimeout(() => {
      this.reopenTimer = null;
      // opened meanwhile by something else, or no longer needed
      if ((this.rig && !this.unkeyDue) || !this.reopenWanted()) return;
      void this.openRig(this.ft8.running).catch(() => undefined).then(() => { if (!this.rig) this.reopenLater(); });
    }, this.reopenMs);
  }

  private hrdRelink: NodeJS.Timeout | null = null;
  /**
   * HRD has just connected to radio sharing: whichever of the two started first, HRD's radio is new now,
   * and a link to HRD made before it answers from the old one (OK to everything, the radio never moves).
   * Link again once HRD has settled, unless something is on the air.
   */
  private hrdReconnected() {
    if (getSettings().rig?.kind !== 'hrd') return;
    if (this.hrdRelink) clearTimeout(this.hrdRelink);
    this.hrdRelink = setTimeout(() => {
      this.hrdRelink = null;
      if (!this.rig && !this.rigError) return; // never linked: the first use links it
      if (this.tx.state().transmitting || this.tx.state().tuning || this.tuning || this.rtty.transmitting || this.freedv.status().talking) { this.hrdReconnected(); return; }
      void this.openRig(this.ft8.running);
    }, 4000);
  }

  /**
   * Open the radio, never two at once. openRig() awaits rig.open() (seconds for rigctld), and several callers can
   * fire during that window (settings saved, a periodic check, reconnect). Run them one after another, so each
   * starts with a clean closeRig(); otherwise a second open would leave the first rig and its poll timer behind.
   */
  private openRig(dataMode = true): Promise<void> {
    const run = (this.rigOpening ?? Promise.resolve()).catch(() => undefined).then(() => this.openRigInner(dataMode));
    this.rigOpening = run.finally(() => { if (this.rigOpening === run) this.rigOpening = null; });
    return this.rigOpening;
  }

  /**
   * Opens radio control as set, and wraps PTT so that the SWR meter follows every keying. Call openRig, which runs
   * one at a time.
   */
  private async openRigInner(dataMode = true) {
    this.closeRig();
    const rs = getSettings().rig ?? { kind: 'vox' as const };
    const rig = rs.kind === 'share' ? new ShareRig(() => this.share) : makeRig(rs);
    // the SWR meter follows every keying, whichever screen does it; keying doesn't wait for it
    const key = rig.ptt.bind(rig);
    let keying = 0, keyed = false;
    rig.ptt = async on => {
      const n = ++keying;
      if (!on) this.swr.keyed(false);
      if (on) keyed = true; // from here, not from the answer: that may be lost
      await key(on);
      if (!on && n === keying) keyed = false;
      if (on && n === keying && this.rig === rig) this.swr.keyed(true);
    };
    try {
      await rig.open();
      this.rig = rig;
      this.rigError = undefined;
      rig.on('close', (why?: string) => {
        if (this.rig !== rig) return;
        this.rig = null;
        this.swr.keyed(false);
        this.rigError = `Radio connection lost${why ? ': ' + why : ''}`;
        this.stopTuneFn?.();
        this.tx.halt();
        if (this.rigPoll) clearInterval(this.rigPoll);
        this.rigPoll = null;
        rig.close(); // a rigctld of ours must not keep the port from the next one
        if (keyed) this.unkeyDue = true;
        if (keyed) this.emit('radio', { type: 'notice', text: 'The radio connection was lost while transmitting. The radio is put back to receive as soon as it is connected again: check it now.', level: 'error' } satisfies RadioEvent);
        this.reopenLater();
      });
      if (this.unkeyDue) {
        await rig.ptt(false);
        this.unkeyDue = false;
        if (rs.kind !== 'vox') this.emit('radio', { type: 'notice', text: 'The radio is connected again and back to receive.', level: 'info' } satisfies RadioEvent);
      }
      await this.tx.splitBack(rig); // lost in a transmission with split: the dial is still where that put it
      if (rs.kind === 'hamlib' && rs.hrdBridge) this.startHamlibBridge(rs);
      if (rs.kind !== 'vox') {
        if (dataMode) await modeKeepDial(rig, rs.mode ?? 'DATA').catch(() => undefined);
        let missed = 0, asking = false;
        const poll = async () => {
          if (asking) return;
          const shifted = () => this.tx.state().transmitting || this.tx.state().tuning || this.tx.splitBusy; // split may have moved the dial
          if (shifted()) return;
          asking = true;
          const sets = this.dialSets;
          const hz = await rig.getFreq().catch(() => null);
          asking = false;
          if (this.rig !== rig || shifted()) return;
          if (!hz) {
            if (++missed < 4 || this.rigSilent) return;
            this.rigSilent = true;
            this.rigDial = undefined;
            this.rigError = `${rigLabel(rs)}: the radio does not give its frequency. Check the band: ${(this.ft8.dialHz / 1e6).toFixed(3)} MHz is used for the log`;
            this.tx.emit('state', this.tx.state());
            return;
          }
          missed = 0;
          if (sets !== this.dialSets) return; // moved meanwhile: the next answer counts
          // just moved: many radios give the old frequency for a moment, which would put the screen back on the old band
          if (hz !== this.sentTo.hz && Date.now() - this.sentTo.at < DIAL_SETTLE_MS) return;
          const back = this.rigSilent;
          if (back) { this.rigSilent = false; this.rigError = undefined; }
          // the radio is right, also when it did not go where DigiStation sent it
          const astray = !!getSettings().rig?.qsy && this.ft8.dialHz !== hz;
          if (hz !== this.rigDial || astray) { this.rigDial = hz; this.ft8.setDial(hz); }
          else if (!back) return;
          this.tx.emit('state', this.tx.state());
        };
        await poll();
        this.rigPoll = setInterval(poll, 3000);
      }
    } catch (e) {
      if (this.rig === rig) this.rig = null; // it did not go back to receive
      rig.close();
      this.rigError = `${rigLabel(rs)}: ${(e as Error).message}`;
      if (this.unkeyDue) this.reopenLater();
    }
    this.tx.emit('state', this.tx.state());
  }

  /** where DigiStation last put the dial, and when */
  private sentTo = { hz: 0, at: 0 };
  /** The radio has been put on this frequency: answers from before no longer count. */
  private movedTo(hz: number) {
    this.dialSets++;
    this.sentTo = { hz, at: Date.now() };
    this.rigDial = hz;
  }

  /** Lets the radio go. PTT is switched off first, always: closing must never leave a carrier on. */
  private closeRig() {
    this.stopTuneFn?.(); // the tone too: a radio on VOX would go on transmitting
    if (this.hamlibBridge?.transmitting) this.unkeyDue = true; // the bridge unkeys it, and the next opening makes sure
    this.hamlibBridge?.stop();
    this.hamlibBridge = null;
    if (this.rigPoll) clearInterval(this.rigPoll);
    this.rigPoll = null;
    if (this.rig) { const r = this.rig; this.rig = null; r.ptt(false).catch(() => undefined).finally(() => r.close()); }
    this.rigDial = undefined;
    this.rigSilent = false;
  }

  /** Serve HRD on a TCP port, bridged to the radio through the running rigctld (Hamlib mode only). */
  private startHamlibBridge(rs: RigSettings) {
    this.hamlibBridge?.stop();
    const b = this.hamlibBridge = new HamlibBridge({
      host: rs.host || '127.0.0.1',
      port: rs.port || 4532,
      listenPort: rs.hrdBridgePort || 2001,
      notice: (text, level) => this.emit('radio', { type: 'notice', text, level } satisfies RadioEvent),
    });
    b.start().catch(e => {
      if (this.hamlibBridge === b) this.hamlibBridge = null;
      this.emit('radio', { type: 'notice', text: `HRD bridge: ${(e as Error).message}`, level: 'error' } satisfies RadioEvent);
    });
  }

  /** the radio, opened if need be, to put on another frequency; throws when there is none or it is transmitting */
  private async rigToTune(): Promise<Rig> {
    const rs = getSettings().rig;
    if (!rs || rs.kind === 'vox') throw new Error('No radio control is set up: Settings → Radio (HRD or Hamlib).');
    await this.endTune(); // never another band with the carrier on
    const sending = () => this.tx.state().transmitting || this.rtty.transmitting || this.freedv.status().talking;
    if (sending()) throw new Error('Transmitting: try again when the transmission ends.');
    // data mode only for the WSJT-X screen: the others set their own
    if (!this.rig) await this.openRig(this.ft8.running);
    const rig = this.rig as Rig | null;
    if (!rig) throw new Error(this.rigError ?? 'The radio did not answer.');
    if (sending()) throw new Error('Transmitting: try again when the transmission ends.');
    return rig;
  }

  /** Put the radio on one of the mode screens' usual frequencies. */
  private tuning = false;
  private stopTuneFn: (() => void) | null = null;
  /**
   * A steady carrier for setting drive or tuning an ATU, from any mode (not just FT8). Keyed until stop or 30 s.
   * While it runs the SWR meter warns but does not cut, so an ATU can be adjusted; normal transmit keeps the hard stop.
   */
  setTxGain(level: number): void {
    const g = Math.min(1, Math.max(0, Number(level) || 0));
    this.userLevel = g;
    this.audio?.setGain?.(g);
    this.autoAlc.manual(g); // the user takes over at once
  }
  /** where the user last put the slider, until it is saved or Auto ALC moves on */
  private userLevel: number | null = null;
  /** settles when Tune's carrier is over and the radio unkeyed */
  private tuneOver: Promise<void> = Promise.resolve();
  /** Ends Tune's carrier and waits until the radio is unkeyed, so that what starts next is not unkeyed with it. */
  private async endTune(): Promise<void> {
    if (!this.tuning) return;
    this.stopTuneFn?.();
    await Promise.race([this.tuneOver, new Promise<void>(r => setTimeout(r, 2000))]);
    if (this.tuning) throw new Error('Tune has not ended yet: try again.');
  }
  /** Tune's steady carrier. It ends by itself after its time limit, or with tuneCarrier(false), Halt TX, Stop TX or any transmission. */
  async tuneCarrier(on: boolean): Promise<void> {
    if (!on) { this.stopTuneFn?.(); return; }
    if (this.tuning) return;
    if (!this.rig) { this.emit('radio', { type: 'notice', text: 'Tune needs radio control (Settings → Radio).', level: 'error' } satisfies RadioEvent); return; }
    if (!this.audio) { this.emit('radio', { type: 'notice', text: 'Tune needs a transmit audio device (Settings → Radio).', level: 'error' } satisfies RadioEvent); return; }
    if (this.tx.state().transmitting || this.tx.state().tuning || this.rtty.transmitting || this.freedv.status().talking) { this.emit('radio', { type: 'notice', text: 'Already transmitting — wait until it ends.', level: 'error' } satisfies RadioEvent); return; }
    const rig = this.rig; // the one that is keyed is the one to unkey: this.rig is null once it is lost
    const freq = 1500; // a mid-passband audio tone; the RF carrier sits this far from the dial
    this.tuning = true;
    let over: () => void = () => undefined;
    this.tuneOver = new Promise<void>(r => { over = r; });
    this.swr.setTuning(true);
    this.emit('radio', { type: 'tune', on: true } satisfies RadioEvent);
    let stopped = false;
    // a stop unkeys at once: it never waits for the sound card, which may not answer
    const stop = new Promise<void>(done => { this.stopTuneFn = () => { stopped = true; this.audio?.stopPlay(); done(); this.autoAlc.silence(); }; });
    try {
      await rig.ptt(true);
      if (!stopped) await Promise.race([stop, this.playTx(toneWave(freq, 30, 48000, 1), 48000, Date.now() + 150)]);
    } catch (e) {
      this.emit('radio', { type: 'notice', text: `Tune: ${(e as Error).message}`, level: 'error' } satisfies RadioEvent);
    } finally {
      // fails when the radio is lost: then reopenLater() does it. What follows must never be skipped
      await rig.ptt(false).catch(() => undefined);
      this.stopTuneFn = null;
      this.tuning = false;
      this.swr.setTuning(false);
      over();
      this.emit('radio', { type: 'tune', on: false } satisfies RadioEvent);
    }
  }

  /** Puts the radio on a frequency and mode (a clicked spot, the frequency bar) after checking both. */
  async rigTune(p: RigTune): Promise<{ ok: boolean; error?: string }> {
    try {
      const hz = Math.round(Number(p.dialHz));
      if (!(hz >= 100_000 && hz <= 1_300_000_000)) throw new Error('That is not a frequency a radio can tune.');
      const rig = await this.rigToTune();
      this.sentTo = { hz, at: Date.now() };
      let mode = p.mode && ['USB', 'LSB', 'DATA', 'FM'].includes(p.mode) ? p.mode : undefined;
      // for FT8 what is set now counts: a phone or browser may still have the Transmit mode of before
      if (this.ft8.running && (mode === 'USB' || mode === 'DATA')) mode = getSettings().rig?.mode ?? 'DATA';
      await tuneRig(rig, hz, mode);
      this.movedTo(hz);
      if (this.ft8.running) this.ft8.setDial(hz);
      this.tx.emit('state', this.tx.state());
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e as Error).message };
    }
  }

  /** The radio mode chosen on the keyboard screen for this mode, or none to leave the radio as it is. */
  private keyboardRadioMode(mode: KeyboardMode, dialHz?: number): 'LSB' | 'USB' | 'DATA' | undefined {
    const r = { ...RTTY_DEFAULTS, ...getSettings().rtty };
    const want = mode === 'RTTY' ? r.sideband : (r.pskSideband ?? 'USB');
    if (want === 'leave') return undefined;
    // SSTV is sent on LSB below 10 MHz (not on 60 m), as voice is
    return mode === 'SSTV' && dialHz && sidebandAt(keyboardNow('SSTV', r, keyboardSignal(r)), dialHz) === 'LSB' ? 'LSB' : want;
  }

  /**
   * Tune the radio to a DX spot (the DX cluster windows). Opens the radio when the digital window
   * hasn't. A spot for FT8/FT4 on its usual dial also switches a running digital window to it.
   */
  async tune(req: { freqKHz: number; mode?: string; call?: string }): Promise<{ ok: boolean; error?: string; note?: string }> {
    try {
      const plan = tunePlan(Number(req.freqKHz), String(req.mode ?? ''));
      const rig = await this.rigToTune();
      if (plan.rtty) {
        // AFSK: put the dial so the spot (the mark) lands on the RTTY screen's mark tone
        const rs = { ...RTTY_DEFAULTS, ...getSettings().rtty };
        const usb = rs.sideband === 'USB' || rs.sideband === 'DATA';
        const markAudio = usb ? rs.centerHz + rs.shift / 2 : rs.centerHz - rs.shift / 2;
        plan.hz = usb ? Math.round(plan.hz - markAudio) : Math.round(plan.hz + markAudio);
        plan.mode = usb ? (rs.sideband === 'DATA' ? 'DATA' : 'USB') : 'LSB';
        if (rs.reverse !== usb) this.rttySet({ reverse: usb });
        plan.note += ` (${plan.mode}, dial ${(plan.hz / 1000).toFixed(1)} kHz, mark at ${Math.round(markAudio)} Hz)`;
      }
      if (plan.data) {
        // the mode the user chose: Transmit mode for FT8 and FT4, the keyboard screen's own for the others
        plan.mode = plan.data === 'wsjt' ? getSettings().rig?.mode ?? 'DATA' : this.keyboardRadioMode(plan.data === 'sstv' ? 'SSTV' : 'PSK31', plan.hz);
        plan.note += ` (${plan.mode === 'DATA' ? 'data' : plan.mode ?? 'radio mode left as it is'})`;
      }
      if (plan.digi && this.ft8.running) this.ft8Set({ mode: plan.digi, dialHz: plan.hz });
      this.sentTo = { hz: plan.hz, at: Date.now() };
      await tuneRig(rig, plan.hz, plan.mode);
      this.movedTo(plan.hz);
      if (this.ft8.running) this.ft8.setDial(plan.hz);
      return { ok: true, note: `${plan.note}${req.call ? ' · ' + String(req.call).slice(0, 20) : ''}` };
    } catch (e) {
      return { ok: false, error: (e as Error).message };
    }
  }

  /** The radios the installed Hamlib knows, or none without Hamlib. */
  async hamlibModels() {
    const r = findRigctld(getSettings().rig?.rigctldPath);
    return r ? hamlibModels(r) : [];
  }

  /** the periods heard lately on the FT8 screen, to find a clear spot in */
  private heard = new HeardPeriods();
  /** What those periods belong to: another dial, mode or period length makes them worthless. */
  private heardWhere() { return [this.ft8.dialHz, this.ft8.mode, this.ft8.period, this.ft8.submode].join('|'); }

  /** The transmitter's state together with what only the radio control knows. */
  ft8TxState(): Ft8TxState { return { ...this.tx.state(), rigKind: getSettings().rig?.kind, rigError: this.rigError, dialFromRig: this.rigDial }; }

  /** Halt TX in every mode, or only on the FT8 screen or in the others, and nothing starts again by itself until someone starts it. */
  holdTx(ft8 = true, others = true): Ft8TxState {
    if (ft8) this.tx.hold();
    if (others) { this.stopTuneFn?.(); this.rtty.abort(); this.freedv.cut(); }
    return this.ft8TxState();
  }

  /** Every button of the FT8 transmit panel comes in here. Refuses what the mode cannot transmit. */
  ft8Tx(c: Ft8TxCommand): Ft8TxState {
    const starts = c.a === 'cq' || c.a === 'call' || (c.a === 'enable' && c.on) || (c.a === 'tune' && c.on);
    if (starts && !modeDef(this.ft8.mode).tx && c.a !== 'tune') {
      this.emit('ft8', { type: 'notice', text: `Transmitting in ${this.ft8.mode} isn't available yet — receive only`, level: 'error' });
      return this.ft8TxState();
    }
    if (this.ft8.mode === 'WSPR' && (c.a === 'cq' || c.a === 'call' || (c.a === 'auto' && (c.cq || c.call)))) {
      this.emit('ft8', { type: 'notice', text: 'WSPR is a beacon mode: use Enable TX to start beaconing', level: 'info' });
      return this.ft8TxState();
    }
    if (this.ft8.mode === 'WSPR' && c.a === 'enable' && c.on && !getSettings().ft8?.myGrid) {
      this.emit('ft8', { type: 'notice', text: 'Set your grid in Settings before beaconing on WSPR', level: 'error' });
      return this.ft8TxState();
    }
    const was = this.tx.st.enabled;
    // Halt TX ends Tune's carrier too, and so does starting to transmit: the first call waits until it is over (Ft8Tx's carrier())
    if (c.a === 'halt' || (starts && c.a !== 'tune') || (c.a === 'auto' && (c.cq || c.call))) this.stopTuneFn?.();
    switch (c.a) {
      case 'enable': this.tx.enable(c.on); break;
      case 'halt': this.tx.halt(); break;
      case 'tune': if (!c.on || !this.tuning) void this.tx.tune(c.on); break;
      case 'level': this.setTxGain(c.level); break;
      case 'cq': this.tx.callCq(); break;
      case 'call': this.tx.callStation(c.decode); break;
      case 'set': this.tx.set(c.p); break;
      case 'clearSpot': this.tx.clearSpot(); break;
      case 'log': void this.tx.logQso().catch(e => this.emit('ft8', { type: 'notice', text: `Log: ${(e as Error).message}`, level: 'error' })); break;
      case 'dismissLog': this.tx.dismissLog(); break;
      case 'reconnectRig': void this.openRig(!this.rtty.running && !this.freedv.isRunning && !this.packet); break; // those have a radio mode of their own
      case 'auto':
        if ((c.cq || c.call) && !modeDef(this.ft8.mode).tx) {
          this.emit('ft8', { type: 'notice', text: `Transmitting in ${this.ft8.mode} isn't available yet — receive only`, level: 'error' });
          break;
        }
        this.tx.setAuto({ cq: c.cq, call: c.call });
        break;
      case 'unignore': this.tx.unignore(c.call); break;
      case 'role': this.tx.setRole(c.role); break;
      case 'caller': this.tx.caller(c.call, c.drop); break;
    }
    // for remote.ts: started by whoever gave this command (a caller only moved to the front starts nothing)
    const st = this.tx.st;
    if ((st.enabled || st.autoCq || st.autoCall) && (c.a === 'cq' || c.a === 'call' || (c.a === 'enable' && c.on) || (c.a === 'auto' && (c.cq || c.call)) || (c.a === 'caller' && !was))) this.emit('ft8-by-hand');
    return this.ft8TxState();
  }

  // ---- worked before and confirmed, on a band in a mode: DigiStation's log, my LoTW log and HRD Logbook

  /** looked up for every decode: one Map.get per log; built aside, in slices, only when a log changed */
  private index = new B4Index(c => countryOf(c), (c, g) => usPlace(c, g, x => this.files.countyOf(x)));
  private logStamps = { own: '', lotw: '' };
  private lotwCount = { qsos: 0, confirmed: 0 };
  private logsBusy = false;
  private hrdLog = new HrdLog();
  private hrdOn = false;
  private hrdError = '';
  private hrdReading = false;

  /** 0 not worked, 1 worked, 2 confirmed: this call, DXCC country, US state or county, on the current band in this mode */
  b4(kind: 'call' | 'ctry' | 'state' | 'cnty' | 'pfx', key: string, mode: string): 0 | 1 | 2 {
    return this.index.level(kind, key, bandOf(this.ft8.dialHz), mode);
  }

  /** DigiStation's log and my LoTW copy: indexed again when either file changed (checked every few seconds) */
  private async refreshLogs() {
    if (this.logsBusy) return;
    this.logsBusy = true;
    try {
      const st = async (f: string) => { try { const x = await fs.promises.stat(f); return `${x.mtimeMs}:${x.size}`; } catch { return ''; } };
      const own = path.join(dirs.logs(), ADIF_NAME);
      const useLotw = !!getSettings().logging?.lotwLog;
      const stamps = { own: await st(own), lotw: useLotw ? await st(this.lotwFile()) : 'off' };
      const read = async (file: string, lotwReport: boolean) => {
        try { return await readAdifQsos(await fs.promises.readFile(file, 'utf8'), lotwReport); } catch { return []; }
      };
      if (stamps.own !== this.logStamps.own) {
        this.logStamps.own = stamps.own;
        await this.index.replace('own', await read(own, false));
      }
      if (stamps.lotw !== this.logStamps.lotw) {
        this.logStamps.lotw = stamps.lotw;
        const q = useLotw ? await read(this.lotwFile(), true) : [];
        this.lotwCount = { qsos: q.length, confirmed: q.filter(x => x.confirmed).length };
        await this.index.replace('lotw', q);
      }
    } finally { this.logsBusy = false; }
  }

  /** Where HRD's logbook is: saved settings, overridden by what a test passes in. */
  private hrdLogConfig(p: HrdLogTest = {}): HrdLogConfig {
    const lg = getSettings().logging;
    const kind = p.kind ?? lg?.hrdLogKind ?? 'sqlite';
    if (kind === 'sqlite') {
      const file = p.file ?? lg?.hrdLogFile ?? findHrdSqlite()[0];
      if (!file) throw new Error('no HRD logbook file found: pick it in Settings → Logging');
      return { kind, file, table: p.table ?? lg?.hrdLogTable };
    }
    return { kind, host: p.host || lg?.hrdLogHost || '127.0.0.1', port: p.port || lg?.hrdLogPort || 3306, database: p.database || lg?.hrdLogDb || '',
      user: p.user || lg?.hrdLogUser || '', password: p.password || hrdLogSecret() || '', table: p.table ?? lg?.hrdLogTable };
  }

  /** HRD logbook files found in the usual places. */
  async hrdLogFind() { return findHrdSqlite(); }

  /** HRD Logbook, every 10 seconds: nothing read when nothing changed, only the new QSOs when some were added */
  private async readHrdLog() {
    if (this.hrdReading) return;
    if (!getSettings().logging?.hrdLog) {
      if (this.hrdOn) { this.hrdOn = false; this.index.clear('hrd'); this.hrdLog.close(); this.hrdLog = new HrdLog(); }
      return;
    }
    this.hrdOn = true;
    this.hrdReading = true;
    try {
      const r = await this.hrdLog.poll(this.hrdLogConfig());
      if (r?.full) await this.index.replace('hrd', r.qsos);
      else if (r) this.index.add('hrd', r.qsos);
      if (this.hrdError) { this.hrdError = ''; this.emit('ft8', { type: 'notice', text: 'HRD Logbook: reading it again', level: 'info' }); }
    } catch (e) {
      const msg = `HRD Logbook: ${(e as Error).message}`;
      if (msg !== this.hrdError) { this.hrdError = msg; this.emit('ft8', { type: 'notice', text: msg, level: 'error' }); }
    } finally { this.hrdReading = false; }
  }

  /** The Test button: reads the logbook once and says what is in it. */
  async hrdLogTest(p: HrdLogTest): Promise<string> {
    const probe = new HrdLog();
    try {
      const r = (await probe.poll(this.hrdLogConfig(p)))!;
      return `${r.qsos.length.toLocaleString()} QSOs (by call, band and mode), ${r.qsos.filter(q => q.confirmed).length.toLocaleString()} confirmed in LoTW, from table ${r.table}`;
    } finally { probe.close(); }
  }

  private lotwBusy: Promise<unknown> | null = null;
  private lotwResult = '';
  /** The downloaded copy of the user's own LoTW log. */
  private lotwFile() { return path.join(dirs.data(), 'Data', 'lotw-my-log.adi'); }

  /** The LoTW log as Settings shows it. */
  lotwLogStatus(): LotwLogStatus {
    let downloaded: number | undefined;
    try { downloaded = fs.statSync(this.lotwFile()).mtimeMs; } catch { /* not yet */ }
    return { ...this.lotwCount, downloaded, result: this.lotwResult, busy: !!this.lotwBusy };
  }

  /** Download my log from LoTW now. */
  async updateLotwLog(): Promise<LotwLogStatus> {
    if (!this.lotwBusy) {
      this.lotwBusy = (async () => {
        const lg = getSettings().logging;
        const pass = lotwSecret();
        if (!lg?.lotwUser || !pass) throw new Error('Put your LoTW user name and password in Settings → Logging first');
        fs.mkdirSync(path.dirname(this.lotwFile()), { recursive: true });
        const n = await downloadLotwLog(lg.lotwUser, pass, this.lotwFile(), `DigiStation/${appVersion()}`);
        await this.refreshLogs();
        this.lotwResult = `${n.toLocaleString()} QSOs`;
      })().catch(e => { this.lotwResult = (e as Error).message; throw e; }).finally(() => { this.lotwBusy = null; });
    }
    await this.lotwBusy.catch(() => undefined);
    const st = this.lotwLogStatus();
    if (st.result && !/QSOs$/.test(st.result)) throw new Error(st.result);
    return st;
  }

  /** my LoTW log, when it is turned on: new QSOs and confirmations every lotwEveryMin minutes (the first time, all of it) */
  private lotwAuto() {
    const lg = getSettings().logging;
    if (!lg?.lotwLog || !lg.lotwUser) return;
    let age = Infinity;
    try { age = Date.now() - fs.statSync(this.lotwFile()).mtimeMs; } catch { /* never downloaded */ }
    if (age > Math.max(15, lg.lotwEveryMin ?? 30) * 60_000) void this.updateLotwLog().catch(() => undefined);
  }

  /** call|band, grid|band and country|band from the ADIF log ('*' = any band), re-read when the file changes */
  private worked = { mtime: -1, set: new Set<string>() };

  /**
   * Whether DigiStation's own ADIF log has this call, grid or country, on this band and mode unless `anyBand`. The
   * file is read again only when it changed.
   */
  workedBefore(kind: 'call' | 'grid' | 'ctry', what: string, anyBand = false): boolean {
    const file = path.join(dirs.logs(), ADIF_NAME);
    try {
      const m = fs.statSync(file).mtimeMs;
      if (m !== this.worked.mtime) {
        const set = new Set<string>();
        for (const rec of fs.readFileSync(file, 'utf8').split(/<eor>/i)) {
          const c = /<call:\d+>([^ <]+)/i.exec(rec)?.[1]?.toUpperCase();
          const g = /<gridsquare:\d+>([^ <]+)/i.exec(rec)?.[1]?.toUpperCase().slice(0, 4);
          const b = /<band:\d+>([^ <]+)/i.exec(rec)?.[1]?.toLowerCase();
          const ct = c ? countryOf(c)?.toUpperCase() : undefined;
          for (const band of [b, '*']) {
            if (!band) continue;
            if (c) set.add(`call|${c}|${band}`);
            if (g) set.add(`grid|${g}|${band}`);
            if (ct) set.add(`ctry|${ct}|${band}`);
          }
        }
        this.worked = { mtime: m, set };
      }
    } catch { return false; }
    const key = kind === 'grid' ? what.toUpperCase().slice(0, 4) : what.toUpperCase();
    return this.worked.set.has(`${kind}|${key}|${anyBand ? '*' : bandOf(this.ft8.dialHz)}`);
  }

  /** Append the QSO to the ADIF log (DigiStation/Logs/digistation.adi). */
  async logQso(q0: Ft8Qso): Promise<string> {
    const lg = getSettings().logging;
    const q = logForm(q0, lg);
    const file = path.join(dirs.logs(), ADIF_NAME);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    if (!fs.existsSync(file)) fs.writeFileSync(file, 'DigiStation log\n<adif_ver:5>3.1.4 <programid:11>DigiStation <eoh>\n');
    fs.appendFileSync(file, adifRecord(q) + '\n');
    // counts in the decode list at once, before the log file is read again
    const band = bandOf(q0.freqHz);
    if (band) this.index.add('own', [{ call: q0.call.toUpperCase(), band, mode: qsoMode(q0.mode), confirmed: false, grid: q0.grid?.toUpperCase().slice(0, 4) }]);
    const where = ['ADIF file'];
    this.udp?.logged(q);
    if (lg?.hrd) {
      const host = lg.hrdHost || '127.0.0.1', port = lg.hrdPort || 2333;
      try {
        await sendAdifUdp(q, host, port);
        where.push(`HRD Logbook (${host}:${port})`);
      } catch (e) {
        // The QSO is safe in the ADIF file either way; say what didn't arrive.
        this.emit('ft8', { type: 'notice', text: `HRD Logbook: could not send ${q.call} (${(e as Error).message}); it is in the ADIF file`, level: 'error' });
      }
    }
    const key = lg?.wrl ? wrlSecret() : undefined;
    const kbd = q.mode === 'RTTY' || /^[Q8]?PSK\d+(R|F|FL|RC\d+)?$/.test(q.mode) || q.mode.startsWith('OLIVIA') || q.mode.startsWith('CONTESTIA') || q.mode === 'JTTY' || q.mode === 'CW' || /^THOR(\d+|-M|\d+X\d)$/.test(q.mode) || /^DOM(\d+|-M)$/.test(q.mode) || q.mode.startsWith('MT63') || /^THROBX?\d$/.test(q.mode) || q.mode === 'FSQ' || q.mode === 'IFKP' || q.mode === 'NAVTEX' || q.mode === 'SITORB' || q.mode === 'FAX' || /^(HELL|SLOWHELL|HELLX5|HELLX9|FSKHELL|HFSK|HELL80)$/.test(q.mode) || /^MFSK\d+L?$/.test(q.mode);
    if (lg?.wrl && !key) this.emit(kbd ? 'rtty' : 'ft8', { type: 'notice', text: 'World Radio League: no API key (Settings → Logging)', level: 'error' });
    if (key) {
      try {
        const r = await wrlLog(key, q, lg?.wrlLogbookId);
        where.push(r === 'logged' ? 'World Radio League' : 'World Radio League (it was there already)');
      } catch (e) {
        this.emit(kbd ? 'rtty' : 'ft8', { type: 'notice', text: `World Radio League: could not log ${q.call} (${(e as Error).message}); it is in the ADIF file`, level: 'error' });
      }
    }
    return where.join(', ').replace(/, ([^,]*)$/, ' and $1');
  }

  // ------------------------------------------------------------ the sound card, shared

  /** who is listening (FT8, the keyboard screen, the packet modem) and at what rate */
  private audioUsers = new Map<string, number>();
  private audioNow = '';
  /** the input runs while anyone listens, at the highest rate asked; `force` starts it again (a new device) */
  audioUse(who: string, on: boolean, force = false, rate = 12000) {
    if (who) { if (on) this.audioUsers.set(who, rate); else this.audioUsers.delete(who); }
    if (!this.audio) return;
    if (!this.audioUsers.size) { if (this.audioNow) this.audio.stop(); this.audioNow = ''; return; }
    const r = Math.max(...this.audioUsers.values()), label = getSettings().ft8?.inputLabel;
    const key = `${label ?? ''}@${r}`;
    if (key === this.audioNow && !force) return;
    this.audioNow = key;
    this.audio.start(label, r);
  }
  private decim: { rate: number; d: Decimator } | null = null;

  /** DigiStation's own packet modem, while a connection or monitor uses it (one at a time: one sound card) */
  packet: SoundModem | null = null;
  /** Starts the built-in packet modem for a connection. One sound card, so one speed at a time. */
  private openPacket(spec: KissLinkSpec): SoundLink {
    const speed: PacketSpeed = spec.speed ?? '1200';
    if (this.packet) throw new Error(`it is already in use at ${this.packet.spec.baud} Bd`);
    if (!this.audio) throw new Error('audio is not available');
    const f = () => getSettings().ft8;
    const m = new SoundModem({ speed, fec: spec.fec ?? 'none', txDelayMs: spec.txDelayMs ?? 300, level: 1 }, async (wave, rate) => {
      if (!this.rig) await this.openRig(false);
      const r = this.rig;
      if (r) await r.ptt(true);
      try { await this.audio!.play(wave, rate, Date.now() + 30, f()?.outputLabel, f()?.txLevel ?? 0.3); } finally { if (r) await r.ptt(false).catch(() => undefined); }
    });
    this.packet = m;
    this.audioUse('packet', true, false, m.rate);
    void this.openRig(false).catch(() => undefined);
    const link = Object.assign(new EventEmitter(), {
      describe: `DigiStation's sound card, ${SPEED[speed].label}${spec.fec === 'fx25' ? ', sending FX.25' : spec.fec === 'il2p' ? ', sending IL2P' : ''}`,
      send: (fr: Buffer) => m.send(fr),
      close: () => { m.close(); if (this.packet === m) this.packet = null; this.audioUse('packet', false); },
    }) as SoundLink;
    m.on('frame', (fr: Buffer) => link.emit('frame', fr));
    m.on('error', (e: Error) => link.emit('system', `Sound card modem: ${e.message}`));
    return link;
  }
  /** receive audio from the sound card: to FT8 and the keyboard screen at 12 kHz, to the packet modem at its rate */
  audioIn(s: Int16Array, endMs: number, rate: number) {
    if (this.packet && this.packet.rate === rate) this.packet.push(s);
    let x = s;
    if (rate !== 12000) {
      if (!this.decim || this.decim.rate !== rate) this.decim = { rate, d: new Decimator(rate / 12000) };
      x = this.decim.d.push(s);
    }
    this.ft8.push(x, endMs);
    this.rtty.push(x);
    this.freedv.radioAudio(s, rate);
  }
  /** FreeDV's microphone */
  micIn(s: Int16Array, rate: number) { this.freedv.micAudio(s, rate); }

  // ------------------------------------------------------------ FT8 / FT4

  /** asked for when an FT8 screen opens */
  ft8Status(): Ft8Status { this.files.need(); return this.ft8.status(true); }

  /** Starts the WSJT-X modes. RTTY's screen and FreeDV stop first: they share the sound card and the radio. */
  ft8Start(): Ft8Status {
    if (!this.audio) throw new Error('Audio is not available');
    if (this.rtty.running) this.rttyStop();
    if (this.freedv.isRunning) void this.freedv.stop();
    this.ft8.start();
    this.audioUse('ft8', true);
    this.tx.start();
    void this.openRig();
    return this.ft8.status();
  }

  /** Stops transmitting first, then lets the radio go, then the audio. Keep that order. */
  ft8Stop(): Ft8Status {
    this.tx.stop();
    this.closeRig();
    this.audioUse('ft8', false);
    this.ft8.stop();
    return this.ft8.status();
  }

  // ------------------------------------------------------------ RTTY

  /** The keyboard screen's state, with the dial and where the signal is on the band. */
  rttyStatus(): RttyStatus { const s = this.rtty.status(); return { ...s, dialHz: this.rigDial, signal: keyboardSignal(s.settings) }; }

  /** Starts the keyboard modes, stopping the other users of the sound card first. */
  async rttyStart(): Promise<RttyStatus> {
    if (!this.audio) throw new Error('Audio is not available');
    if (this.ft8.running) this.ft8Stop();
    if (this.freedv.isRunning) await this.freedv.stop();
    await this.rtty.start();
    return this.rttyStatus();
  }

  /** Stops the keyboard modes, and radio control unless FT8 still uses it. */
  rttyStop(): RttyStatus {
    this.rtty.stop();
    if (!this.ft8.running) this.closeRig();
    return this.rttyStatus();
  }

  // ------------------------------------------------------------ FreeDV voice

  /** Digital voice's state, with the dial. */
  freedvStatus(): FreeDvStatus { return { ...this.freedv.status(), dialHz: this.rigDial }; }
  /** Starts receiving digital voice, stopping the other users of the sound card first. */
  freedvStart(): FreeDvStatus {
    if (!this.audio) throw new Error('Audio is not available');
    if (this.ft8.running) this.ft8Stop();
    if (this.rtty.running) this.rttyStop();
    return this.freedv.start();
  }
  /** Stops digital voice. */
  freedvStop(): Promise<FreeDvStatus> { return this.freedv.stop(); }
  /** a phone talks (remote.ts): its microphone is sent, not this computer's */
  private phoneTalks = false;
  /** Push to talk. `phone` says the voice comes from a connected phone instead of this computer's microphone. */
  async freedvTalk(on: boolean, phone = false): Promise<FreeDvStatus> {
    if (on && this.tuning) await this.endTune();
    if (on && !this.freedv.status().talking) this.phoneTalks = phone;
    if (on && !this.freedv.isRunning) this.freedvStart();
    return this.freedv.talk(on);
  }
  /** Changes digital voice settings, checked field by field, and saves them. */
  async freedvSet(p: Partial<FreeDvSettings>): Promise<FreeDvStatus> {
    const s = getSettings();
    const cur: FreeDvSettings = s.freedv ?? {};
    const next: FreeDvSettings = { ...cur };
    if (p.mode !== undefined && FREEDV_MODES.some(m => m.id === p.mode)) next.mode = p.mode as FreeDvMode;
    for (const k of ['codec2Dir', 'radeDir', 'm17Dir', 'speakerLabel', 'micLabel'] as const) if (p[k] !== undefined) next[k] = String(p[k]).trim().slice(0, 500);
    if (p.m17Can !== undefined) next.m17Can = Math.max(0, Math.min(15, Math.round(Number(p.m17Can)) || 0));
    if (p.m17Invert !== undefined) next.m17Invert = !!p.m17Invert;
    saveSettings({ ...s, freedv: next });
    const restart = next.mode !== cur.mode || next.codec2Dir !== cur.codec2Dir || next.radeDir !== cur.radeDir || next.m17Dir !== cur.m17Dir || next.m17Invert !== cur.m17Invert;
    return restart ? this.freedv.reconfigure() : this.freedv.status();
  }

  /** Changes keyboard-mode settings: each value is limited to what the modem can do, then saved and put into effect. */
  rttySet(p: Partial<RttySettings>): RttyStatus {
    const s = getSettings();
    const cur = { ...RTTY_DEFAULTS, ...s.rtty };
    const next: RttySettings = { ...cur, ...p };
    next.centerHz = Math.min(3000, Math.max(300, Math.round(Number(next.centerHz) || cur.centerHz)));
    // 23 Hz is fldigi's narrowest shift; a custom one can be anything up to 1000 Hz
    next.shift = Math.min(1000, Math.max(20, Math.round(Number(next.shift) || cur.shift)));
    next.baud = Math.min(300, Math.max(20, Number(next.baud) || cur.baud));
    next.squelch = Math.min(1, Math.max(0, Number(next.squelch)));
    const f = framing({ bits: Number(next.rttyBits), parity: next.rttyParity, stop: Number(next.rttyStop) });
    next.rttyBits = f.bits as 5 | 7 | 8; next.rttyStop = f.stop as 1 | 1.5 | 2;
    // the parity setting is kept while on 5 bits (which has none), so going back to 7 or 8 finds it again
    if (!RTTY_PARITIES.includes(next.rttyParity as RttyParity)) next.rttyParity = 'none';
    if (!['RTTY', ...PSK_KEYBOARD_MODES, 'OLIVIA', 'CONTESTIA', 'JTTY', 'CW', 'THOR', 'DOMINO', 'MT63', 'THROB', 'FSQ', 'IFKP', 'NAVTEX', 'WEFAX', 'SSTV', 'HELL', 'MFSK'].includes(next.mode ?? 'RTTY')) next.mode = cur.mode;
    if (!sstvMode(next.sstvMode)) next.sstvMode = sstvMode(cur.sstvMode) ? cur.sstvMode : SSTV_DEFAULT;
    if (next.sstvText !== undefined) next.sstvText = String(next.sstvText).slice(0, 40);
    next.cwHz = Math.min(2500, Math.max(300, Math.round(Number(next.cwHz) || cur.cwHz || CW_DEFAULT_HZ)));
    next.cwWpm = Math.min(60, Math.max(5, Math.round(Number(next.cwWpm) || cur.cwWpm || CW_DEFAULT_WPM)));
    // JTTY: the four tones (125 Hz) have to fit between 200 and 3200 Hz
    next.jttyHz = Math.min(3137, Math.max(263, Math.round(Number(next.jttyHz) || cur.jttyHz || 1500)));
    if (!['unknown', 'field-day', 'rtty-roundup'].includes(next.jttyProfile ?? '')) next.jttyProfile = cur.jttyProfile ?? 'unknown';
    // PSK500 and PSK1000 are about 1 and 2 kHz wide: keep their main lobe (± a baud) in the passband; the
    // multi-carrier PSK-R modes up to 2.8 kHz: their outer carriers and half a baud
    const pskHalf = isPskMode(next.mode) ? pskHalfWidth(next.mode) : 0;
    next.pskPilot = !!next.pskPilot;
    if (!['off', 'show', 'switch'].includes(next.rsidRx ?? '')) next.rsidRx = cur.rsidRx ?? 'show';
    next.rsidTx = !!next.rsidTx;
    next.scanRx = !!next.scanRx;
    next.scanActions = cleanScanActions(next.scanActions ?? cur.scanActions);
    next.pskHz = Math.min(Math.min(3000, 3100 - pskHalf), Math.max(Math.max(200, 100 + pskHalf), Math.round(Number(next.pskHz) || cur.pskHz || 1500)));
    // fldigi's OFDM-2000 and 2000F stay on 1325 Hz and OFDM-3500 (3250 Hz wide) on 2250 Hz, as fldigi
    const ofdmHz = isPskMode(next.mode) ? OFDM[next.mode]?.hz : undefined;
    if (ofdmHz) next.pskHz = ofdmHz;
    if (!OLIVIA_PRESETS.includes(next.oliviaPreset as OliviaPreset)) next.oliviaPreset = cur.oliviaPreset ?? OLIVIA_DEFAULT;
    // the whole band has to fit between 200 and 3200 Hz
    const half = oliviaShape(next.oliviaPreset ?? OLIVIA_DEFAULT).bw / 2;
    next.oliviaHz = Math.min(3200 - half, Math.max(200 + half, Math.round(Number(next.oliviaHz) || cur.oliviaHz || 1500)));
    if (!CONTESTIA_PRESETS.includes(next.contestiaPreset as ContestiaPreset)) next.contestiaPreset = cur.contestiaPreset ?? CONTESTIA_DEFAULT;
    const cHalf = oliviaShape(next.contestiaPreset ?? CONTESTIA_DEFAULT, true).bw / 2;
    next.contestiaHz = Math.min(3200 - cHalf, Math.max(200 + cHalf, Math.round(Number(next.contestiaHz) || cur.contestiaHz || 1500)));
    if (!isThorSpeed(next.thorSpeed)) next.thorSpeed = isThorSpeed(cur.thorSpeed) ? cur.thorSpeed : THOR_DEFAULT;
    const thorHalf = thorShape(next.thorSpeed ?? THOR_DEFAULT).bw / 2;
    next.thorHz = Math.min(3200 - thorHalf, Math.max(200 + thorHalf, Math.round(Number(next.thorHz) || cur.thorHz || 1500)));
    if (!isDominoSpeed(next.dominoSpeed)) next.dominoSpeed = isDominoSpeed(cur.dominoSpeed) ? cur.dominoSpeed : DOMINO_DEFAULT;
    const domHalf = dominoShape(next.dominoSpeed ?? DOMINO_DEFAULT).bw / 2;
    next.dominoHz = Math.min(3200 - domHalf, Math.max(200 + domHalf, Math.round(Number(next.dominoHz) || cur.dominoHz || 1500)));
    if (!isMt63Speed(next.mt63Speed)) next.mt63Speed = isMt63Speed(cur.mt63Speed) ? cur.mt63Speed : MT63_DEFAULT;
    // another MT63 bandwidth: back to fldigi's place for it (the lowest carrier at 500 Hz) unless a place was given
    const mt63Moved = next.mt63Speed !== (cur.mt63Speed ?? MT63_DEFAULT) && mt63Shape(next.mt63Speed).bw !== mt63Shape(cur.mt63Speed ?? MT63_DEFAULT).bw && next.mt63Hz === cur.mt63Hz;
    const mt63Half = mt63Shape(next.mt63Speed).bw / 2;
    next.mt63Hz = Math.min(3200 - mt63Half, Math.max(200 + mt63Half, Math.round((mt63Moved ? mt63DefaultHz(next.mt63Speed) : Number(next.mt63Hz) || cur.mt63Hz) || mt63DefaultHz(next.mt63Speed))));
    if (!isWefaxMode(next.wefaxMode)) next.wefaxMode = isWefaxMode(cur.wefaxMode) ? cur.wefaxMode : WEFAX_DEFAULT;
    next.wefaxLpm = Number(next.wefaxLpm);
    if (!isWefaxLpm(next.wefaxLpm)) next.wefaxLpm = isWefaxLpm(cur.wefaxLpm) ? cur.wefaxLpm : WEFAX_DEFAULT_LPM;
    next.wefaxHz = Math.min(3200 - WEFAX_BW / 2, Math.max(200 + WEFAX_BW / 2, Math.round(Number(next.wefaxHz) || cur.wefaxHz || WEFAX_CARRIER)));
    if (!isNavtexMode(next.navtexMode)) next.navtexMode = isNavtexMode(cur.navtexMode) ? cur.navtexMode : NAVTEX_DEFAULT;
    next.navtexHz = Math.min(3200 - NAVTEX_BW / 2, Math.max(200 + NAVTEX_BW / 2, Math.round(Number(next.navtexHz) || cur.navtexHz || 1000)));
    if (!isIfkpSpeed(next.ifkpSpeed)) next.ifkpSpeed = isIfkpSpeed(cur.ifkpSpeed) ? cur.ifkpSpeed : IFKP_DEFAULT;
    next.ifkpHz = Math.min(3200 - IFKP_BW / 2, Math.max(200 + IFKP_BW / 2, Math.round(Number(next.ifkpHz) || cur.ifkpHz || 1500)));
    if (!isFsqSpeed(next.fsqSpeed)) next.fsqSpeed = isFsqSpeed(cur.fsqSpeed) ? cur.fsqSpeed : FSQ_DEFAULT;
    next.fsqHz = Math.min(3200 - FSQ_BW / 2, Math.max(200 + FSQ_BW / 2, Math.round(Number(next.fsqHz) || cur.fsqHz || 1500)));
    if (!isThrobSpeed(next.throbSpeed)) next.throbSpeed = isThrobSpeed(cur.throbSpeed) ? cur.throbSpeed : THROB_DEFAULT;
    const throbHalf = throbShape(next.throbSpeed ?? THROB_DEFAULT).bw / 2;
    next.throbHz = Math.min(3200 - throbHalf, Math.max(200 + throbHalf, Math.round(Number(next.throbHz) || cur.throbHz || 1500)));
    if (!isMfskSpeed(next.mfskSpeed)) next.mfskSpeed = isMfskSpeed(cur.mfskSpeed) ? cur.mfskSpeed : MFSK_DEFAULT;
    const mfskHalf = (mfskShape(next.mfskSpeed ?? MFSK_DEFAULT).bw + mfskShape(next.mfskSpeed ?? MFSK_DEFAULT).spacing) / 2;
    next.mfskHz = Math.min(3200 - mfskHalf, Math.max(200 + mfskHalf, Math.round(Number(next.mfskHz) || cur.mfskHz || 1500)));
    if (!isHellMode(next.hellMode)) next.hellMode = isHellMode(cur.hellMode) ? cur.hellMode : HELL_DEFAULT;
    // Feld Hell X9 is 2.6 kHz wide: it only fits around 1700 Hz
    const hellHalf = hellShape(next.hellMode ?? HELL_DEFAULT).width / 2;
    next.hellHz = Math.min(3200 - hellHalf, Math.max(200 + hellHalf, Math.round(Number(next.hellHz) || cur.hellHz || 1000)));
    // another mode, or another Olivia or THOR speed, while sending: stop sending first, it would change the signal mid-way
    const modeChanged = (next.mode ?? 'RTTY') !== (cur.mode ?? 'RTTY') || (next.mode === 'OLIVIA' && next.oliviaPreset !== cur.oliviaPreset) || (next.mode === 'CONTESTIA' && next.contestiaPreset !== cur.contestiaPreset) || (next.mode === 'THOR' && next.thorSpeed !== cur.thorSpeed) || (next.mode === 'DOMINO' && next.dominoSpeed !== cur.dominoSpeed) || (next.mode === 'MT63' && (next.mt63Speed !== cur.mt63Speed || next.mt63Hz !== cur.mt63Hz)) || (next.mode === 'THROB' && next.throbSpeed !== cur.throbSpeed) || (next.mode === 'FSQ' && next.fsqSpeed !== cur.fsqSpeed) || (next.mode === 'IFKP' && next.ifkpSpeed !== cur.ifkpSpeed) || (next.mode === 'NAVTEX' && next.navtexMode !== cur.navtexMode) || (next.mode === 'WEFAX' && (next.wefaxMode !== cur.wefaxMode || next.wefaxLpm !== cur.wefaxLpm)) || (next.mode === 'HELL' && next.hellMode !== cur.hellMode) || (next.mode === 'MFSK' && next.mfskSpeed !== cur.mfskSpeed);
    // the radio mode chosen on the screen (USB, Data …) counts at once, not only at the next Start
    const radioChanged = (next.mode ?? 'RTTY') === 'RTTY' ? next.sideband !== cur.sideband : next.pskSideband !== cur.pskSideband;
    // another mode while sending: stop sending first, it would change the signal mid-way
    if (modeChanged || radioChanged) this.rtty.abort();
    saveSettings({ ...s, rtty: next });
    this.rtty.applySettings();
    // RTTY and PSK want the radio on different sidebands
    if ((modeChanged || radioChanged) && this.rtty.running) void this.rtty.restartRadio();
    return this.rttyStatus();
  }

  /** Types text into the transmitter (at most 4000 characters at once). */
  async rttySend(text: string) { if (this.tuning) await this.endTune(); await this.rtty.send(String(text).slice(0, 4000)); }
  /** Back to receive after what is typed has been sent. */
  rttyRx() { this.rtty.rx(); }
  /** Back to receive at once. */
  rttyAbort() { this.stopTuneFn?.(); this.rtty.abort(); }
  /** SSTV: start a picture now (no VIS heard), or end the one coming in */
  rttyPicture(what: 'start' | 'end') { this.rtty.picture(what === 'end' ? 'end' : 'start'); return this.rtty.status(); }
  /** SSTV: send a picture (RGB, base64, the mode's size) in mode `id` */
  async rttySendPicture(rgbB64: string, id: string) {
    const rgb = new Uint8Array(Buffer.from(String(rgbB64), 'base64'));
    if (this.tuning) await this.endTune();
    await this.rtty.sendPicture(rgb, String(id));
    return this.rtty.status();
  }

  /** Log a QSO from the keyboard screen: the dial plus the audio frequency (as fldigi logs it). */
  async rttyLog(q: RttyQso): Promise<string> {
    const call = String(q.call ?? '').trim().toUpperCase();
    if (!/^[A-Z0-9/]{3,}$/.test(call)) throw new Error('Type the other station\'s call');
    const rs = { ...RTTY_DEFAULTS, ...getSettings().rtty };
    const dial = this.rigDial ?? getSettings().ft8?.dialHz ?? 14_080_000;
    // LSB: the signal is below the dial; USB / data: above it. PSK is on USB.
    const kmode = rs.mode ?? 'RTTY';
    // ADIF: mode OLIVIA, submode "OLIVIA 16/500"; mode THOR, submode THOR16; DominoEX is logged as DOM16 (mode DOMINO, submode DOM16)
    const mode = kmode === 'OLIVIA' ? `OLIVIA ${rs.oliviaPreset ?? OLIVIA_DEFAULT}` as const : kmode === 'CONTESTIA' ? `CONTESTIA ${rs.contestiaPreset ?? CONTESTIA_DEFAULT}` as const : kmode === 'THOR' ? `${rs.thorSpeed ?? THOR_DEFAULT}` as `THOR${string}` : kmode === 'DOMINO' ? `${rs.dominoSpeed ?? DOMINO_DEFAULT}` as `DOM${string}` : kmode === 'MT63' ? `${rs.mt63Speed ?? MT63_DEFAULT}` as `MT63-${string}` : kmode === 'THROB' ? `${rs.throbSpeed ?? THROB_DEFAULT}` as `THROB${string}` : kmode === 'HELL' ? (HELL_LOG_MODE[rs.hellMode ?? HELL_DEFAULT] ?? 'HELL') as Ft8Qso['mode'] : kmode === 'FSQ' ? 'FSQ' : kmode === 'IFKP' ? 'IFKP' : kmode === 'NAVTEX' ? ((rs.navtexMode ?? NAVTEX_DEFAULT) === 'SITORB' ? 'SITORB' : 'NAVTEX') : kmode === 'WEFAX' ? 'FAX' : kmode === 'MFSK' ? `${rs.mfskSpeed ?? MFSK_DEFAULT}` as `MFSK${string}` : kmode;
    const psk = kmode !== 'RTTY';
    const audio = kmode === 'SSTV' ? 0 : kmode === 'CW' ? (rs.cwHz ?? CW_DEFAULT_HZ) : kmode === 'OLIVIA' ? (rs.oliviaHz ?? 1500) : kmode === 'CONTESTIA' ? (rs.contestiaHz ?? 1500) : kmode === 'THOR' ? (rs.thorHz ?? 1500) : kmode === 'DOMINO' ? (rs.dominoHz ?? 1500) : kmode === 'MT63' ? (rs.mt63Hz ?? mt63DefaultHz(rs.mt63Speed ?? MT63_DEFAULT)) : kmode === 'THROB' ? (rs.throbHz ?? 1500) : kmode === 'FSQ' ? (rs.fsqHz ?? 1500) : kmode === 'IFKP' ? (rs.ifkpHz ?? 1500) : kmode === 'NAVTEX' ? (rs.navtexHz ?? 1000) : kmode === 'WEFAX' ? (rs.wefaxHz ?? WEFAX_CARRIER) : kmode === 'HELL' ? (rs.hellHz ?? 1000) : kmode === 'MFSK' ? (rs.mfskHz ?? 1500) : kmode === 'JTTY' ? (this.rtty.status().jttyHz ?? rs.jttyHz ?? 1500) : psk ? (rs.pskHz ?? 1500) + (this.rtty.status().afcHz ?? 0) : rs.centerHz;
    const freqHz = Math.round(!psk && rs.sideband === 'LSB' ? dial - audio : dial + audio);
    const qso: Ft8Qso = {
      call, mode, freqHz, rstSent: q.rstSent || '599', rstRcvd: q.rstRcvd || '599',
      name: q.name?.trim() || undefined, qth: q.qth?.trim() || undefined, grid: q.grid?.trim().toUpperCase() || undefined,
      notes: q.notes?.trim() || undefined, timeOn: q.timeOn || Date.now(), timeOff: Date.now(),
      myCall: getSettings().mycall, myGrid: getSettings().ft8?.myGrid,
    };
    const where = await this.logQso(qso);
    this.worked.set.add(`call|${call}|${bandOf(freqHz)}`); this.worked.set.add(`call|${call}|*`);
    return where;
  }

  /** mode scanner: a clip of one signal it heard, from its last 6 s */
  scanClip(d: Detection): ScanClip {
    const x = this.rtty.scanAudio();
    if (!x) throw new Error('Turn Scan on and listen for 6 s first');
    const hz = Number(d?.hz), width = Number(d?.width) || 0;
    if (!(hz > 0 && hz < 6000)) throw new Error('No signal there');
    return saveClip(dirs.clips(), x, { source: 'scan', at: Date.now(), label: String(d.label ?? 'Unknown').slice(0, 200), hz, width,
      ...(d.measured ? { measured: String(d.measured).slice(0, 500) } : {}), ...(Number.isFinite(d.snrDb) ? { snrDb: Number(d.snrDb) } : {}) });
  }
  /** The mode scanner's saved clips. */
  scanClips(): ScanClip[] { return listClips(dirs.clips()); }

  /** The saved SSTV pictures. */
  sstvPictures(): SstvPic[] { return listSstv(dirs.sstv()); }
  /** One saved picture, as the gallery shows it. readSstv checks the name. */
  sstvPicture(name: string): string { return readSstv(dirs.sstv(), String(name)); }
  /** Deletes one saved picture. deleteSstv checks the name. */
  sstvDelete(name: string): void { deleteSstv(dirs.sstv(), String(name)); }
  /** mode scanner: ask the AI set in Settings what a clip is (only ever when the user asks) */
  async scanAsk(id: string): Promise<ScanClip> {
    const folder = dirs.clips(), c = readClip(folder, String(id));
    if (!c) throw new Error('That clip is gone');
    const png = fs.readFileSync(path.join(folder, `${c.id}.png`));
    const a = await askAi(getSettings().scanAi, aiSecret(), png, askText(c), askClaude);
    const done: ScanClip = { ...c, answer: { by: a.by, at: Date.now(), text: a.text } };
    writeClip(folder, done);
    return done;
  }

  /** Checks a World Radio League key: the one typed in, or the saved one. */
  async wrlTest(key?: string): Promise<string> {
    const k = (key || '').trim() || wrlSecret();
    if (!k) throw new Error('Paste your WRL API key first');
    return wrlWhoAmI(k, getSettings().logging?.wrlLogbookId);
  }

  /**
   * Changes mode, dial, period or submode of the FT8 screen, and saves them. Halts first if the new mode cannot
   * transmit.
   */
  ft8Set(p: { mode?: DigiMode; dialHz?: number; period?: number; submode?: string }): Ft8Status {
    const s = getSettings();
    const ft8 = { ...(s.ft8 ?? { depth: 3, dialHz: 14_074_000, mode: 'FT8' as const, saveWav: false }) };
    // never to another band or mode in the middle of a transmission
    if (this.tx.state().transmitting && ((p.dialHz && p.dialHz !== this.ft8.dialHz) || (p.mode && p.mode !== this.ft8.mode))) this.tx.halt();
    if (p.mode || p.period || p.submode) {
      const mode = p.mode ?? ft8.mode;
      if (mode !== this.ft8.mode && !modeDef(mode).tx) this.tx.halt(); // can't transmit in that mode yet
      ft8.mode = mode;
      ft8.periods = { ...ft8.periods, ...(p.period ? { [mode]: p.period } : {}) };
      ft8.submodes = { ...ft8.submodes, ...(p.submode ? { [mode]: p.submode } : {}) };
      this.ft8.configure(mode, ft8.periods[mode], ft8.submodes[mode]);
      this.tx.set({}); // Tx messages differ by mode (RRR in the JT modes)
    }
    if (p.dialHz) {
      ft8.dialHz = p.dialHz;
      this.ft8.setDial(p.dialHz);
      // Move the radio too, if that's wanted and we're connected.
      if (this.rig && s.rig?.qsy && s.rig.kind !== 'vox') {
        const n = ++this.dialSets, hz = p.dialHz, rig = this.rig;
        this.sentTo = { hz, at: Date.now() };
        this.endTune().then(() => rig.setFreq(hz)).then(() => {
          if (n !== this.dialSets) return;
          this.movedTo(hz);
          this.tx.emit('state', this.tx.state()); // the screens show the radio's dial
        })
          .catch(e => {
            // still where it was: that is the band to report
            if (n === this.dialSets && this.rigDial) this.ft8.setDial(this.rigDial);
            this.emit('ft8', { type: 'notice', text: `Radio: ${(e as Error).message}`, level: 'error' });
          })
          .finally(() => { this.dialSets++; });
      }
    }
    saveSettings({ ...s, ft8 });
    return this.ft8.status();
  }

  /** Sound cards as the audio window sees them; none in tests without one. */
  async audioDevices(): Promise<AudioDevices> {
    return this.audio ? this.audio.devices() : { inputs: [], outputs: [] };
  }

  /** ALL.TXT-style log of every decode, one file per UTC day. */
  private logDecodes(decodes: Ft8Decode[], dialHz: number) {
    if (!decodes.length) return;
    try {
      const dir = dirs.ft8();
      fs.mkdirSync(dir, { recursive: true });
      const day = new Date(decodes[0].slot).toISOString().slice(0, 10);
      const mhz = (dialHz / 1e6).toFixed(3);
      const lines = decodes.map(d =>
        `${day} ${d.utc} ${mhz.padStart(8)} Rx ${d.mode} ${String(d.snr).padStart(4)} ${d.dt.toFixed(1).padStart(4)} ${String(d.freq).padStart(4)} ${d.msg}`);
      fs.appendFileSync(path.join(dir, `ALL ${day}.TXT`), lines.join('\n') + '\n');
    } catch { /* best effort */ }
  }

  rescan() { try { this.store.rescan(); } catch { /* ignore */ } }

  // ------------------------------------------------------------ settings

  /** The settings, for the user interface. */
  getSettings(): Settings { return getSettings(); }

  /** Saves the settings from a window or a browser: new passwords in them are encrypted first. */
  async saveSettings(s: Settings): Promise<Settings> {
    await sealSecrets(s);
    return this.saveNow(s);
  }

  /** Saves the settings and restarts only what they changed. Without new passwords: those go through saveSettings. */
  private saveNow(s: Settings): Settings {
    const prev = getSettings();
    // Auto ALC moves the level while a window may hold an older copy of the settings: only the slider may change it then
    if (s.ft8 && s.ft8.autoAlc && prev.ft8?.autoAlc && s.ft8.txLevel !== prev.ft8.txLevel && s.ft8.txLevel !== this.userLevel) s = { ...s, ft8: { ...s.ft8, txLevel: prev.ft8.txLevel } };
    const saved = saveSettings(s);
    if (saved.ft8?.inputLabel !== prev.ft8?.inputLabel) this.audioUse('', false, true);
    if (this.ft8.running && JSON.stringify(saved.rig) !== JSON.stringify(prev.rig)) void this.openRig();
    if (saved.ft8?.txLevel !== prev.ft8?.txLevel) {
      this.userLevel = null;
      this.levelChanged();
    }
    this.applyAutoAlc();
    if (saved.ft8?.txLevel !== prev.ft8?.txLevel) this.autoAlc.refresh(); // both sliders follow
    this.tx.set({}); // my call / grid may have changed: rebuild the messages
    if (saved.updateCheck !== false && prev.updateCheck === false) void this.update.check();
    if (JSON.stringify(saved.clock ?? {}) !== JSON.stringify(prev.clock ?? {})) { this.clock.schedule(); void this.clock.check(); }
    if (saved.ft8?.dataAuto !== false && prev.ft8?.dataAuto === false) this.files.need();
    this.applyReporting();
    if (JSON.stringify([saved.swr, saved.catShare]) !== JSON.stringify([prev.swr, prev.catShare])) this.swr.reset();
    if (JSON.stringify(saved.swrAlarm) !== JSON.stringify(prev.swrAlarm)) this.alarm.refresh();
    void this.applyCatShare();
    this.emit('settings', saved);
    return saved;
  }

  /** Saves the waterfall palettes the user imported and gives what was kept. */
  setPalettes(p: unknown) { return setPalettes(p); }

  // ------------------------------------------------------------ mail (folders in one file, and the BBSs' lists)

  /** One BBS's message list, with why each message will be downloaded. */
  mailView(profileId: string): MailView {
    const p = getSettings().profiles.find(x => x.id === profileId);
    const st = this.mail.get(profileId, p?.name ?? '');
    const mycall = getSettings().mycall;
    const want: MailView['want'] = {};
    for (const r of st.rows) { const w = wantReason(st, r, mycall); if (w) want[r.num] = w; }
    const busy = [...this.entries.values()].some(e => e.session.profile.id === profileId && this.mini.isBusy(e.session.id));
    return { ...st, want, busy };
  }

  /** Stops sending and downloading, after the message it is working on. */
  mailStop(profileId: string) { for (const e of this.entries.values()) if (e.session.profile.id === profileId) this.mini.stop(e.session.id); }
  /** Saves the download rules (TO and subject words). */
  mailSetRules(profileId: string, rules: MailRules) { this.mail.setRules(profileId, rules); return this.mailView(profileId); }
  /** Ticks messages to download, or takes the tick off. A tick also calls off a delete that is waiting for the BBS. */
  mailPick(profileId: string, nums: number[], on: boolean) { this.mail.setPicks(profileId, nums, on); return this.mailView(profileId); }
  /** Tells every screen that something in the folders changed. */
  private mailChanged() { this.emit('mail', { profileId: '', status: '', busy: false } satisfies MailEvent); }
  /** How much is in each folder. */
  mailBoxes() { return this.mail.boxes(); }
  /** A folder's messages. */
  mailList(folder: MailFolder, search: string) { return this.mail.list(folder, search); }
  /** A message and its text, now marked read. */
  mailOpen(id: number) {
    const unread = this.mail.peek(id)?.head.read === false, m = this.mail.open(id);
    if (unread) this.mailChanged();
    return m;
  }
  /** Marks messages read or unread. */
  mailMark(ids: number[], read: boolean) { this.mail.mark(ids, read); this.mailChanged(); }
  /** To Deleted (mail to the user is also killed on the BBS at the next connect), or from Deleted for good. */
  mailDelete(ids: number[]) { this.mail.remove(ids); this.mailChanged(); }
  /** Back from Deleted. */
  mailRestore(ids: number[]) { this.mail.restore(ids); this.mailChanged(); }
  /** Keeps a message that is being written. */
  mailDraft(d: MailDraft) { const id = this.mail.saveDraft(d); this.mailChanged(); return id; }
  /** Puts a message in the Outbox: sent now, or when this connection is made the next time. */
  async mailSend(d: MailDraft, now: boolean) {
    this.mailBbs(d.profileId);
    this.mail.queue(d);
    this.mailChanged();
    if (now) await this.mailSync(d.profileId, true);
  }
  /** A message in the Outbox that failed or may have arrived: again, or it is there. */
  mailOutbox(ids: number[], what: 'again' | 'arrived') {
    if (what === 'again') this.mail.requeue(ids); else for (const id of ids) this.mail.sent(id);
    this.mailChanged();
  }

  /** The connection mail goes over, or an error in the user's words. */
  private mailBbs(profileId: string) {
    const p = getSettings().profiles.find(x => x.id === profileId);
    if (!p || NOT_BBS.includes(p.kind)) throw new Error('Choose the BBS this message goes to.');
    return p;
  }

  /** Send / Receive: on the open connection, or connects first. `waitingOnly`: just the Outbox and deletes, if it is connected. */
  async mailSync(profileId: string, waitingOnly = false) {
    const p = this.mailBbs(profileId);
    const mine = [...this.entries.values()].filter(e => e.session.profile.id === profileId);
    const up = mine.find(e => e.session.connected);
    if (up) {
      if (this.mini.isBusy(up.session.id)) throw new Error('Mail is already working on this connection. What is in the Outbox goes out the next time.');
      void this.mini.run(up.session, 'user', waitingOnly);
      return;
    }
    if (!waitingOnly) this.mini.ask(profileId);
    this.emit('mail', { profileId, status: `connecting to ${p.name}…`, busy: true } satisfies MailEvent);
    if (mine.some(e => e.state === 'connecting')) return;   // it goes out as soon as the BBS answers
    if (mine[0]) this.reconnect(mine[0].info.id); else this.openSession(profileId);
  }

  /** "On connect" for one connection, also for the sessions open now. */
  mailSetAuto(profileId: string, on: boolean) {
    const s = getSettings();
    const p = s.profiles.find(x => x.id === profileId);
    if (!p) throw new Error('Unknown connection');
    p.mailAuto = on;
    this.saveNow(s);
    for (const e of this.entries.values()) if (e.session.profile.id === profileId) e.session.profile.mailAuto = on;
  }

  /** The computer's serial ports; none when the serial module cannot load. */
  async listSerialPorts() {
    try {
      const ports = await serialModule().list();
      return ports.map(p => ({ path: p.path, manufacturer: p.manufacturer, friendlyName: (p as { friendlyName?: string }).friendlyName }));
    } catch {
      return [];
    }
  }

  // ------------------------------------------------------------ sessions

  /** Every event of every connection passes here: kept for clients that join later, then sent to all of them. */
  private record(e: SessionEvent) {
    const entry = this.entries.get(e.id);
    if (entry) {
      const before = entry.state;
      if (e.type === 'state') entry.state = e.state;
      // mail: once the BBS prompt is there, send what waits, and list and download unless that is switched off
      const bbs = !NOT_BBS.includes(entry.info.kind);   // a monitor shows other stations' BBSs: nothing is sent there
      if (bbs && e.type === 'state' && e.state === 'connected') {
        const profileId = entry.info.profileId;
        void this.mini.whenReady(entry.session).catch(err => entry.session.notice(`Mail: ${(err as Error).message}`, 'error'))
          .finally(() => { if (!this.mini.isBusy(e.id)) this.emit('mail', { profileId, status: '', busy: false } satisfies MailEvent); });
      }
      if (bbs && e.type === 'state' && e.state === 'closed') {
        this.mini.unask(entry.info.profileId);
        if (before !== 'connected') this.emit('mail', { profileId: entry.info.profileId, status: 'Not connected. What is in the Outbox waits for the next time.', busy: false } satisfies MailEvent);
      }
      if (e.type !== 'sending') {
        entry.history.push(e);
        entry.chars += 'text' in e ? e.text.length : 0;
        while (entry.history.length > HISTORY_EVENTS || entry.chars > HISTORY_CHARS) {
          const old = entry.history.shift()!;
          entry.chars -= 'text' in old ? old.text.length : 0;
        }
      }
    }
    this.emit('session', e);
  }

  /** Open connections with their recent output. */
  listSessions(): SessionSnapshot[] {
    return [...this.entries.values()].map(e => ({ info: e.info, state: e.state, history: e.history }));
  }

  /** Opens a connection from its saved profile. */
  openSession(profileId: string): SessionInfo {
    const profile = getSettings().profiles.find(p => p.id === profileId);
    if (!profile) throw new Error('Unknown connection');
    if (profile.kind === 'dxcluster') throw new Error('A DX cluster opens in its own window, in the DigiStation app.');
    const id = randomUUID();
    const info: SessionInfo = { id, profileId, title: profile.name, kind: profile.kind };
    const session = new Session(id, profile, getSettings, this.store, e => this.record(e), () => profileSecret(profileId), dirs.logs);
    this.entries.set(id, { session, info, state: 'connecting', history: [], chars: 0 });
    this.emit('sessions', { type: 'opened', info } satisfies SessionsEvent);
    setImmediate(() => session.start());
    return info;
  }

  /** The session with this id, or an error for the caller. */
  private need(id: string) {
    const e = this.entries.get(id);
    if (!e) throw new Error('No such session');
    return e.session;
  }

  /** Closes a connection and its tab. */
  closeSession(id: string) {
    const e = this.entries.get(id);
    if (!e) return;
    e.session.dispose();
    this.entries.delete(id);
    this.emit('sessions', { type: 'closed', id } satisfies SessionsEvent);
  }

  /** Closes the link and connects again, in the same tab. */
  reconnect(id: string) {
    const s = this.need(id);
    if (s.connected) s.close();
    setTimeout(() => s.start(), 300);
  }

  /** Closes the link; the tab stays. */
  disconnect(id: string) { this.need(id).close(); }
  /** Stops a file being sent. */
  stopSending(id: string) { this.need(id).stopSending(); }
  /** Goes on with a 7PLUS file that waits after some parts. */
  continueSending(id: string) { this.need(id).continueSending(); }
  /** Sends a line the user typed. */
  send(id: string, text: string) { this.need(id).send(text); }

  /** Sends a file as 7PLUS, or as plain text with `raw`. Errors go to the terminal, not to the caller. */
  async send7plus(id: string, req: SendRequest) {
    const s = this.need(id);
    if (!s.connected) { s.notice('Not connected — connect first, then send.', 'warn'); return; }
    try {
      if (req.raw) await s.sendTextFile(req.path, req.head, req.foot);
      else await s.send7plus(req.path, { head: req.head, foot: req.foot, linesPerPart: req.linesPerPart, parts: req.parts, pauseEvery: req.pauseEvery, more: req.more });
    } catch (e) {
      s.notice(`Send failed: ${(e as Error).message}`, 'error');
    }
  }

  /** Zips a file that is too big for 7PLUS, split when it has to be; the files go in 7plus/outgoing. */
  pack7plus(file: string, linesPerPart: number) { return pack7plus(file, linesPerPart, dirs.outgoing()); }

  /** Sends a file with YAPP. Errors go to the terminal, not to the caller. */
  async sendYapp(id: string, filePath: string) {
    const s = this.need(id);
    if (!s.connected) { s.notice('Not connected — connect first, then send.', 'warn'); return; }
    try { await s.sendYapp(filePath); } catch (e) { s.notice(`YAPP send failed: ${(e as Error).message}`, 'error'); }
  }

  // ------------------------------------------------------------ files and 7PLUS

  /** Name and size of a file, or null when it is gone. */
  fileInfo(p: string): PickedFile | null {
    try { return { path: p, name: path.basename(p), size: fs.statSync(p).size }; } catch { return null; }
  }

  /** The 7PLUS transfers list. */
  transfers() { return this.store.list(); }
  /** Takes finished transfers off the list. */
  clearTransfers() { this.store.clearFinished(); }
  /** Takes one transfer off the list. */
  removeTransfer(key: string) { this.store.remove(key); }
  /** What is known about a newer version. */
  updateInfo() { return this.update.info(); }
  /** The state of the downloaded files (countries, LoTW users, US counties). */
  dataFiles() { return this.files.status(); }
  /** The clock check's last result and the system's time service. */
  clockStatus() { return this.clock.status(); }
  /** Asks a time server now. */
  clockCheck(server?: string) { return this.clock.check(server || undefined); }
  /** Sets up the system's time service (asks for the administrator). */
  clockApply() { return this.clock.apply(); }
  /** "Download now" for one of the data files. */
  async updateDataFile(which: DataFileKind) {
    if (which !== 'cty' && which !== 'lotw' && which !== 'county') throw new Error('Unknown file');
    await this.files.update(which);
    return this.files.status();
  }

  /** Encode a file to 7PLUS part files in 7plus/outgoing. */
  encodeToOutgoing(file: string, name = path.basename(file)): string {
    const s = getSettings();
    const enc = encode7plus(name, fs.readFileSync(file), s.linesPerPart, fs.statSync(file).mtime);
    const out = dirs.outgoing();
    fs.mkdirSync(out, { recursive: true });
    for (const p of enc.parts) fs.writeFileSync(path.join(out, p.fileName), Buffer.from(p.lines.join('\n') + '\n', 'latin1'));
    return `${enc.parts.length} file${enc.parts.length > 1 ? 's' : ''} written to ${out}`;
  }

  /**
   * Take files the user opened: 7PLUS parts are stored and decoded, .cor files
   * applied, and an .err report answered with a .cor made from the original
   * (which `original` supplies). Returns the .cor files made.
   */
  async processFiles(files: string[], original: (r: ErrReport, errFile: string) => Promise<string | null>): Promise<PickedFile[]> {
    const made: PickedFile[] = [];
    for (const f of files) {
      const text = fs.readFileSync(f).toString('latin1');
      if (isCorrection(text)) { this.store.addCorrectionText(text); continue; }
      const report = parseErrReport(text);
      if (report) {
        const orig = await original(report, f);
        if (!orig) continue;
        const cor = makeCorrection(report, fs.readFileSync(orig));
        const out = dirs.outgoing();
        fs.mkdirSync(out, { recursive: true });
        const corPath = uniquePath(out, `${dosName(report.hdrName).base}.cor`);
        fs.writeFileSync(corPath, cor, 'latin1');
        made.push(this.fileInfo(corPath)!);
        continue;
      }
      this.store.addPartText(text, f);
    }
    return made;
  }

  /** DigiStation is closing: every connection and engine stops, and the radio is let go. */
  disposeAll() {
    this.ending = true;
    if (this.reopenTimer) clearTimeout(this.reopenTimer);
    this.reopenTimer = null;
    for (const e of this.entries.values()) e.session.dispose();
    this.entries.clear();
    if (this.rtty.running) this.rttyStop();
    if (this.freedv.isRunning) void this.freedv.stop();
    this.ft8Stop();
    this.alarm.stop();
  }
}

