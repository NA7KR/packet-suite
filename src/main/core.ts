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
import type { PickedFile, SendRequest, SessionEvent, SessionInfo, SessionSnapshot, SessionsEvent, Settings, TransferStatus } from '../shared/types';
import { getSettings, saveSettings, profileSecret, dirs } from './settings';
import { SevenPlusStore, uniquePath } from './collector';
import { Session } from './session';
import { encode7plus, isCorrection, parseErrReport, makeCorrection, dosName, ErrReport } from './sevenplus';
import { serialModule } from './transports';

const HISTORY_EVENTS = 4000;
const HISTORY_CHARS = 400_000;

interface Entry { session: Session; info: SessionInfo; state: SessionSnapshot['state']; history: SessionEvent[]; chars: number }

/** Events: 'session' (SessionEvent), 'transfer' (TransferStatus), 'sessions' (SessionsEvent), 'settings' (Settings). */
export class Core extends EventEmitter {
  readonly store = new SevenPlusStore(dirs.incoming, dirs.downloads);
  private entries = new Map<string, Entry>();

  constructor() {
    super();
    this.setMaxListeners(100);
    this.store.on('update', (t: TransferStatus) => this.emit('transfer', t));
  }

  rescan() { try { this.store.rescan(); } catch { /* ignore */ } }

  // ------------------------------------------------------------ settings

  getSettings(): Settings { return getSettings(); }

  saveSettings(s: Settings): Settings {
    const saved = saveSettings(s);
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
  }
}
