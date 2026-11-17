/*
 * Everything the user interface can ask for, shared by the desktop window
 * (over IPC) and the web interface (over a WebSocket). Both see the same
 * sessions; recent output is kept per session so a client that joins later
 * (or reloads) gets the screen back.
 */
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type {
  AudioDevices, DigiMode, Ft8Decode, Ft8Event, Ft8Status,
  PickedFile, SendRequest, SessionEvent, SessionInfo, SessionSnapshot, SessionsEvent, Settings, TransferStatus,
} from '../shared/types';
import { Ft8Engine, findJt9 } from './ft8';
import { getSettings, saveSettings, profileSecret, dirs } from './settings';
import { SevenPlusStore, uniquePath } from './collector';
import { Session } from './session';
import { encode7plus, isCorrection, parseErrReport, makeCorrection, dosName, ErrReport } from './sevenplus';
import { serialModule } from './transports';

const HISTORY_EVENTS = 4000;
const HISTORY_CHARS = 400_000;

interface Entry { session: Session; info: SessionInfo; state: SessionSnapshot['state']; history: SessionEvent[]; chars: number }

/** Audio capture lives in an Electron window; the core only needs these. */
export interface AudioAdapter {
  start(label?: string): void;
  stop(): void;
  devices(): Promise<AudioDevices>;
}

/**
 * Events: 'session' (SessionEvent), 'transfer' (TransferStatus), 'sessions' (SessionsEvent),
 * 'settings' (Settings), 'ft8' (Ft8Event).
 */
export class Core extends EventEmitter {
  readonly store = new SevenPlusStore(dirs.incoming, dirs.downloads);
  private entries = new Map<string, Entry>();
  readonly ft8: Ft8Engine;
  audio: AudioAdapter | null = null;

  constructor() {
    super();
    this.setMaxListeners(100);
    this.store.on('update', (t: TransferStatus) => this.emit('transfer', t));
    const f = () => getSettings().ft8 ?? { depth: 3, dialHz: 14_074_000, mode: 'FT8' as const, saveWav: false };
    this.ft8 = new Ft8Engine({
      jt9: () => findJt9(f().jt9Path),
      workDir: dirs.ft8Work,
      depth: () => f().depth,
      saveDir: () => (f().saveWav ? dirs.ft8() : null),
    });
    this.ft8.mode = f().mode;
    this.ft8.dialHz = f().dialHz;
    const ev = (e: Ft8Event) => this.emit('ft8', e);
    this.ft8.on('decodes', (decodes: Ft8Decode[]) => { ev({ type: 'decodes', decodes }); this.logDecodes(decodes); });
    this.ft8.on('spectrum', (row: Uint8Array) => ev({ type: 'spectrum', row: Buffer.from(row).toString('base64') }));
    this.ft8.on('level', (db: number) => { if (++this.levelN % 5 === 0) ev({ type: 'level', db }); });
    this.ft8.on('status', (status: Ft8Status) => ev({ type: 'status', status }));
  }

  private levelN = 0;

  // ------------------------------------------------------------ FT8 / FT4

  ft8Status(): Ft8Status { return this.ft8.status(true); }

  ft8Start(): Ft8Status {
    if (!this.audio) throw new Error('Audio is not available');
    this.ft8.start();
    this.audio.start(getSettings().ft8?.inputLabel);
    return this.ft8.status();
  }

  ft8Stop(): Ft8Status {
    this.audio?.stop();
    this.ft8.stop();
    return this.ft8.status();
  }

  ft8Set(p: { mode?: DigiMode; dialHz?: number }): Ft8Status {
    const s = getSettings();
    const ft8 = { ...(s.ft8 ?? { depth: 3, dialHz: 14_074_000, mode: 'FT8' as const, saveWav: false }) };
    if (p.mode) { ft8.mode = p.mode; this.ft8.setMode(p.mode); }
    if (p.dialHz) { ft8.dialHz = p.dialHz; this.ft8.setDial(p.dialHz); }
    saveSettings({ ...s, ft8 });
    return this.ft8.status();
  }

  async audioDevices(): Promise<AudioDevices> {
    return this.audio ? this.audio.devices() : { inputs: [], outputs: [] };
  }

  /** ALL.TXT-style log of every decode, one file per UTC day. */
  private logDecodes(decodes: Ft8Decode[]) {
    if (!decodes.length) return;
    try {
      const dir = dirs.ft8();
      fs.mkdirSync(dir, { recursive: true });
      const day = new Date(decodes[0].slot).toISOString().slice(0, 10);
      const mhz = (this.ft8.dialHz / 1e6).toFixed(3);
      const lines = decodes.map(d =>
        `${day} ${d.utc} ${mhz.padStart(8)} Rx ${d.mode} ${String(d.snr).padStart(4)} ${d.dt.toFixed(1).padStart(4)} ${String(d.freq).padStart(4)} ${d.msg}`);
      fs.appendFileSync(path.join(dir, `ALL ${day}.TXT`), lines.join('\n') + '\n');
    } catch { /* best effort */ }
  }

  rescan() { try { this.store.rescan(); } catch { /* ignore */ } }

  // ------------------------------------------------------------ settings

  getSettings(): Settings { return getSettings(); }

  saveSettings(s: Settings): Settings {
    const before = getSettings().ft8?.inputLabel;
    const saved = saveSettings(s);
    if (this.ft8.running && saved.ft8?.inputLabel !== before) this.audio?.start(saved.ft8?.inputLabel);
    this.emit('settings', saved);
    return saved;
  }

  async listSerialPorts() {
    try {
      const ports = await serialModule().list();
      return ports.map(p => ({ path: p.path, manufacturer: p.manufacturer, friendlyName: (p as { friendlyName?: string }).friendlyName }));
    } catch {
      return [];
    }
  }

  // ------------------------------------------------------------ sessions

  private record(e: SessionEvent) {
    const entry = this.entries.get(e.id);
    if (entry) {
      if (e.type === 'state') entry.state = e.state;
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

  listSessions(): SessionSnapshot[] {
    return [...this.entries.values()].map(e => ({ info: e.info, state: e.state, history: e.history }));
  }

  openSession(profileId: string): SessionInfo {
    const profile = getSettings().profiles.find(p => p.id === profileId);
    if (!profile) throw new Error('Unknown connection');
    const id = randomUUID();
    const info: SessionInfo = { id, profileId, title: profile.name, kind: profile.kind };
    const session = new Session(id, profile, getSettings, this.store, e => this.record(e), () => profileSecret(profileId), dirs.logs);
    this.entries.set(id, { session, info, state: 'connecting', history: [], chars: 0 });
    this.emit('sessions', { type: 'opened', info } satisfies SessionsEvent);
    setImmediate(() => session.start());
    return info;
  }

  private need(id: string) {
    const e = this.entries.get(id);
    if (!e) throw new Error('No such session');
    return e.session;
  }

  closeSession(id: string) {
    const e = this.entries.get(id);
    if (!e) return;
    e.session.dispose();
    this.entries.delete(id);
    this.emit('sessions', { type: 'closed', id } satisfies SessionsEvent);
  }

  reconnect(id: string) {
    const s = this.need(id);
    if (s.connected) s.close();
    setTimeout(() => s.start(), 300);
  }

  disconnect(id: string) { this.need(id).close(); }
  stopSending(id: string) { this.need(id).stopSending(); }
  send(id: string, text: string) { this.need(id).send(text); }

  async send7plus(id: string, req: SendRequest) {
    const s = this.need(id);
    if (!s.connected) { s.notice('Not connected — connect first, then send.', 'warn'); return; }
    try {
      if (req.raw) await s.sendTextFile(req.path, req.head, req.foot);
      else await s.send7plus(req.path, { head: req.head, foot: req.foot, linesPerPart: req.linesPerPart });
    } catch (e) {
      s.notice(`Send failed: ${(e as Error).message}`, 'error');
    }
  }

  // ------------------------------------------------------------ files and 7PLUS

  fileInfo(p: string): PickedFile | null {
    try { return { path: p, name: path.basename(p), size: fs.statSync(p).size }; } catch { return null; }
  }

  transfers() { return this.store.list(); }
  clearTransfers() { this.store.clearFinished(); }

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

  disposeAll() {
    for (const e of this.entries.values()) e.session.dispose();
    this.entries.clear();
    this.ft8Stop();
  }
}
