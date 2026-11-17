// Types shared by the main process, preload and renderer.

export type ConnKind = 'telnet' | 'agw' | 'kiss' | 'serial' | 'monitor';

export interface Profile {
  id: string;
  name: string;
  kind: ConnKind;
  // telnet / agw / monitor
  host?: string;
  port?: number;
  // telnet auto-login
  loginUser?: string;
  /** write-only from the renderer; stored encrypted */
  loginPassword?: string;
  hasPassword?: boolean;
  // agw
  radioPort?: number;
  target?: string;
  via?: string;
  // serial (terminal-mode TNC, or a KISS TNC on a serial port)
  serialPath?: string;
  baud?: number;
  rtscts?: boolean;
  // kiss (and monitor when monitorVia is 'kiss')
  kissLink?: 'tcp' | 'serial';
  kissPort?: number;
  kissInit?: string;
  paclen?: number;
  maxframe?: number;
  monitorVia?: 'agw' | 'kiss';
  // common
  eol: 'CR' | 'CRLF' | 'LF';
  charset: 'latin1' | 'utf8';
  lineDelayMs?: number;
}

export interface Settings {
  mycall: string;
  dataDir: string;
  theme: 'dark' | 'light' | 'system';
  fontSize: number;
  auto7plus: boolean;
  linesPerPart: number;
  sevenPlusHead: string;
  sevenPlusFoot: string;
  logSessions: boolean;
  profiles: Profile[];
  /** last destinations used in the send form, newest first */
  recentSends?: SendDestination[];
  web?: WebSettings;
}

export interface WebSettings {
  enabled: boolean;
  port: number;
  /** false = this computer only (127.0.0.1); true = all network interfaces */
  bindAll: boolean;
  username: string;
  /** write-only from the client: a new password to set */
  newPassword?: string;
  hasPassword?: boolean;
  /** optional TLS: PEM file paths */
  certPath?: string;
  keyPath?: string;
}

export interface SessionSnapshot {
  info: SessionInfo;
  state: 'connecting' | 'connected' | 'closed';
  history: SessionEvent[];
}

export type SessionsEvent = { type: 'opened'; info: SessionInfo } | { type: 'closed'; id: string };

export interface SendDestination {
  /** SB = bulletin, SP = personal, custom = the Settings template */
  type: 'SB' | 'SP' | 'custom';
  to: string;
  at: string;
  title: string;
  linesPerPart: number;
}

export interface PickedFile { path: string; name: string; size: number }

export interface SendRequest { path: string; head: string; foot: string; linesPerPart: number; raw?: boolean }

export interface SessionInfo {
  id: string;
  profileId: string;
  title: string;
  kind: ConnKind;
}

export type SessionEvent =
  | { id: string; type: 'data'; text: string }
  | { id: string; type: 'echo'; text: string }
  | { id: string; type: 'system'; text: string; level?: 'info' | 'warn' | 'error' }
  | { id: string; type: 'state'; state: 'connecting' | 'connected' | 'closed' }
  | { id: string; type: 'sevenplus'; text: string; state: 'receiving' | 'waiting' | 'decoded' | 'error' }
  | { id: string; type: 'sending'; done: number; total: number; label: string };

export interface TransferStatus {
  key: string;
  name: string;
  size: number;
  parts: number;
  have: number[];
  state: 'receiving' | 'waiting' | 'decoded' | 'error';
  message?: string;
  savedPath?: string;
  errPath?: string;
  current?: { part: number; lines: number; expected: number };
}

export interface AppInfo {
  version: string;
  platform: string;
  dataDir: string;
  /** addresses the web interface answers on, when it is running */
  webUrls: string[];
  webError?: string;
}

export interface SerialPortInfo { path: string; manufacturer?: string; friendlyName?: string }

export interface PacketApi {
  getSettings(): Promise<Settings>;
  saveSettings(s: Settings): Promise<Settings>;
  listSerialPorts(): Promise<SerialPortInfo[]>;
  openSession(profileId: string): Promise<SessionInfo>;
  closeSession(id: string): Promise<void>;
  reconnect(id: string): Promise<void>;
  disconnect(id: string): Promise<void>;
  stopSending(id: string): Promise<void>;
  send(id: string, text: string): Promise<void>;
  pickFile(title: string): Promise<PickedFile | null>;
  send7plus(id: string, req: SendRequest): Promise<void>;
  encode7plusToFiles(): Promise<string | null>;
  /** decodes parts, applies .cor files; returns any .cor files made from .err reports */
  decode7plusFiles(): Promise<PickedFile[]>;
  fileInfo(path: string): Promise<PickedFile | null>;
  transfers(): Promise<TransferStatus[]>;
  clearTransfers(): Promise<void>;
  openFolder(which: 'downloads' | 'incoming' | 'logs' | 'outgoing' | 'data'): Promise<void>;
  showFile(p: string): Promise<void>;
  chooseDataDir(): Promise<string | null>;
  appInfo(): Promise<AppInfo>;
  listSessions(): Promise<SessionSnapshot[]>;
  onSessionEvent(cb: (e: SessionEvent) => void): void;
  onTransfer(cb: (t: TransferStatus) => void): void;
  onSessions(cb: (e: SessionsEvent) => void): void;
  /** true in a browser using the web interface */
  isWeb?: boolean;
}
