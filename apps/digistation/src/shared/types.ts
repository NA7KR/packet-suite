/**
 * File Name types.ts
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
 * Part of : Shared – Used by main process and user interface
 * Purpose : The types of settings, events and the API.
 *
 * Types shared by the main process, preload and renderer.
 */
import type { OwnPalette } from './waterfall';
import type { Charset } from './codepage';

/** The kinds of connection. A new one is also needed in session.ts and in app.ts's dialog. */
export type ConnKind = 'telnet' | 'agw' | 'kiss' | 'serial' | 'monitor' | 'dxcluster' | 'aprs' | 'js8' | 'ardop' | 'vara';

/** A connection in the sidebar. */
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
  /** soundcard: DigiStation's own packet modem (no TNC), on the sound card and radio in Settings */
  kissLink?: 'tcp' | 'serial' | 'soundcard';
  /** soundcard: 1200 (VHF/UHF FM), 300 (HF) or 9600 Bd (G3RUH) */
  packetSpeed?: '1200' | '300' | '9600';
  /** soundcard: flags sent while the radio keys up, ms (300) */
  txDelayMs?: number;
  /** soundcard: send plain AX.25, FX.25 or IL2P (error correction); all three are heard */
  packetFec?: 'none' | 'fx25' | 'il2p';
  /** APRS: our position (decimal degrees), symbol (table and code, e.g. /- home), beacon comment and interval, path */
  aprsLat?: number;
  aprsLon?: number;
  aprsSymbol?: string;
  aprsComment?: string;
  /** minutes between position beacons; 0 or unset = no beacon (10 at least) */
  aprsBeaconMin?: number;
  aprsPath?: string;
  /** ARDOP: 200, 500, 1000 or 2000 Hz (the most it may use); VARA HF: 500, 2300 or 2750; empty for VARA FM and FreeDATA */
  hfBandwidth?: string;
  kissPort?: number;
  kissInit?: string;
  paclen?: number;
  maxframe?: number;
  monitorVia?: 'agw' | 'kiss';
  // common
  eol: 'CR' | 'CRLF' | 'LF';
  charset: Charset;
  lineDelayMs?: number;
  /** mail: send, list and download each time this connection is made; unset = yes if a BBS answers */
  mailAuto?: boolean;
  // dxcluster: its own window. 'console' = a DXCluster-NG's web console; 'native' = DigiStation's
  // own window on any cluster's telnet port (host/port), watch list synced with webUrl if given.
  clusterView?: 'console' | 'native';
  /** a DXCluster-NG's web address, e.g. https://dxcluster.na7kr.radio/ */
  webUrl?: string;
}

// ------------------------------------------------------------------ mini BBS (mail list)

/** A line of the BBS's message list. */
export interface MailRow { num: number; ts: string; size: number; to: string; at: string; from: string; date: string; subject: string; seen: number }
/** What is downloaded by itself. */
export interface MailRules { to: string[]; subjects: string[] }
/** A message that was downloaded; id is its number in the mail file, null when it was deleted here for good. */
export interface MailGot { id: number | null; read: boolean; compressed: boolean }
/** What is kept of a BBS's message list. */
export interface MailState {
  profileId: string;
  title: string;
  /** highest message number seen in a listing */
  lastNum: number;
  rows: MailRow[];
  rules: MailRules;
  /** single messages the user ticked (removed once downloaded) */
  picks: number[];
  got: Record<number, MailGot>;
  /** mail to the user deleted here: killed on the BBS at the next connect */
  kills: number[];
  lastRefresh: number;
  /** the BBS answered RC (FBB-NG): downloads are compressed */
  compressed: boolean;
  /** RC was tried and the BBS didn't know it: read with R */
  rcFailed?: boolean;
}
/** Why a message is downloaded: to the user, from the user, a rule, or ticked. */
export type MailWant = 'mine' | 'sent' | 'to' | 'subject' | 'pick';
/** what the window gets: the state plus why each row is wanted */
export interface MailView extends MailState { want: Record<number, MailWant>; busy: boolean }
/** The folders of the mail file. */
export type MailFolder = 'inbox' | 'drafts' | 'outbox' | 'sent' | 'deleted' | 'bulletins';
/** A message in a folder, without its text. */
export interface MailHead {
  id: number; folder: MailFolder; profileId: string; bbs: string; type: string; from: string; to: string; at: string; subject: string;
  date: number; size: number; read: boolean;
  /** in the Outbox: waiting, being sent, refused by the BBS, or perhaps sent (the link was lost) */
  state: '' | 'queued' | 'sending' | 'failed' | 'unsure' | 'sent';
  error: string;
  /** deleted here, and waiting to be killed on the BBS */
  killing: boolean;
}
/** How much is in each folder, who the user writes with, and where the mail file is. */
export interface MailBoxes { counts: Record<MailFolder, { total: number; unread: number }>; killing: number; calls: string[]; file: string; size: number; notice: string }
/** A message being written. `to` may have several addresses. */
export interface MailDraft { id?: number; profileId: string; to: string; subject: string; text: string }
/** How sending and downloading is doing. An empty profileId: something in the folders changed. */
export interface MailEvent { profileId: string; status: string; busy: boolean }

/** DigiStation's settings, as the screens see them: secrets are left out. Defaults are in main/settings.ts. */
export interface Settings {
  mycall: string;
  dataDir: string;
  theme: 'dark' | 'light' | 'system';
  fontSize: number;
  auto7plus: boolean;
  /** modes hidden from the sidebar and the keyboard screen's mode list (MODE_FAMILIES ids); none by default */
  hiddenModes?: string[];
  /** modes kept at the top of the sidebar and the mode list (MODE_FAMILIES ids), A to Z, before the rest */
  topModes?: string[];
  /** the country whose bands apply (shared/bandplan.ts COUNTRIES code: US, CA, MX, GB, DE, FR); none: not checked */
  country?: string;
  /** take files the other side sends with YAPP (FBB: YD) into Downloads; default on */
  yappAuto?: boolean;
  linesPerPart: number;
  sevenPlusHead: string;
  sevenPlusFoot: string;
  logSessions: boolean;
  profiles: Profile[];
  /** last destinations used in the send form, newest first */
  recentSends?: SendDestination[];
  web?: WebSettings;
  /** use from away without a VPN (main/remote.ts) */
  remote?: RemoteSettings;
  ft8?: Ft8Settings;
  rig?: RigSettings;
  /** the SWR meter (Settings → Radio) */
  swr?: SwrSettings;
  /** alarm while the SWR is over the limit: a sound and/or a Blynclight */
  swrAlarm?: SwrAlarmSettings;
  /** DigiStation opens the radio's CAT port and lets HRD use it too (off by default) */
  catShare?: CatShareSettings;
  logging?: LogSettings;
  /** asking an AI what an unknown signal is (the mode scanner's clips); off by default */
  scanAi?: AiSettings;
  /** PSK Reporter and the WSJT-X UDP server (Settings → Reporting) */
  reporting?: ReportSettings;
  /** Settings → Clock: NTP check and the system time service */
  clock?: ClockSettings;
  rtty?: RttySettings;
  /** FreeDV digital voice (its own screen) */
  freedv?: FreeDvSettings;
  /** look for a new version on the DigiStation page (default on) */
  updateCheck?: boolean;
  /** where each extra window was last (DX cluster windows), by window key */
  windowBounds?: Record<string, WindowBounds>;
  /** waterfall palettes the user imported (changed with setPalettes only) */
  palettes?: OwnPalette[];
}

/** Where a window was. */
export interface WindowBounds { x: number; y: number; width: number; height: number; maximized?: boolean; fullScreen?: boolean }

/** This version and the newest one. */
export interface UpdateInfo {
  current: string;
  /** newest version on the download page, once it has been read */
  latest?: string;
  date?: string;
  page: string;
  available: boolean;
}

/**
 * The AI the mode scanner's clips can be sent to, only when the user asks: Claude (Anthropic's API) or any
 * service with an OpenAI-style chat API (ChatGPT, Gemini's OpenAI endpoint, a local model).
 */
export interface AiSettings {
  provider: 'off' | 'claude' | 'openai';
  /** the model; empty = the provider's default here */
  model?: string;
  /** OpenAI-style: the API's base URL, e.g. https://api.openai.com/v1 or http://localhost:11434/v1 */
  endpoint?: string;
  /** write-only from the renderer: the API key; stored encrypted */
  key?: string;
  hasKey?: boolean;
}

/** a clip of one signal the mode scanner heard (the data folder's "Scan clips" folder) */
/** an SSTV picture saved in the SSTV folder (the gallery) */
export interface SstvPic {
  /** the file name */
  name: string;
  at: number;
  /** the mode's id, from the file name ('' for a file not named by DigiStation) */
  mode: string;
  /** the radio's dial frequency when it was heard, if DigiStation knew it */
  dialHz?: number;
}

/** A recording of a signal the scanner found. */
export interface ScanClip {
  /** the file name without .wav / .png / .json */
  id: string;
  at: number;
  hz: number;
  width: number;
  /** what the scanner said it is */
  label: string;
  measured?: string;
  snrDb?: number;
  seconds: number;
  /** the band kept in the WAV, Hz */
  bandHz: [number, number];
  /** the PNG: frequency left to right, time top to bottom */
  picture: { loHz: number; hiHz: number; rowMs: number };
  /** what an AI said it is, when the user asked */
  answer?: { by: string; at: number; text: string };
}

/** Where logged contacts go. */
export interface LogSettings {
  /** send each logged QSO to HRD Logbook's QSO Forwarding (UDP Receive) */
  hrd: boolean;
  hrdHost: string;
  hrdPort: number;
  /** send each logged QSO to World Radio League (api.worldradioleague.com) */
  wrl?: boolean;
  /** write-only from the renderer: the WRL Developer API key; stored encrypted */
  wrlKey?: string;
  hasWrlKey?: boolean;
  /** a WRL logbook id; empty = the account's default logbook */
  wrlLogbookId?: string;
  /** read HRD Logbook's MySQL database, live, for worked before and confirmed in the decode list */
  hrdLog?: boolean;
  /** sqlite (HRD's default now): its logbook file; mysql: a MySQL / MariaDB server */
  hrdLogKind?: 'sqlite' | 'mysql';
  hrdLogFile?: string;
  hrdLogHost?: string;
  hrdLogPort?: number;
  hrdLogDb?: string;
  hrdLogUser?: string;
  /** write-only from the renderer; stored encrypted */
  hrdLogPassword?: string;
  hasHrdLogPassword?: boolean;
  /** the contacts table; empty = found by itself (TABLE_HRD_CONTACTS_V01) */
  hrdLogTable?: string;
  /** download my log from LoTW, for worked before and confirmed in the decode list */
  lotwLog?: boolean;
  /** check LoTW for new QSOs and confirmations this often, in minutes (default 30, at least 15) */
  lotwEveryMin?: number;
  lotwUser?: string;
  /** write-only from the renderer: the LoTW website password; stored encrypted */
  lotwPassword?: string;
  hasLotwPassword?: boolean;
  /** operator's call when it isn't the station call (ADIF OPERATOR); empty = none */
  operator?: string;
  /** log FT8, FT4 and the other WSJT-X modes as RTTY (some contests want that) */
  modeAsRtty?: boolean;
  /** put the dB reports in the comment ("Sent: -10 Rcvd: -12") */
  dbToComments?: boolean;
  /** clear the DX call and grid after a QSO is logged */
  clearAfterLog?: boolean;
}

/** Spotting and the WSJT-X UDP protocol (as WSJT-X's Settings → Reporting). */
export interface ReportSettings {
  /** send the stations decoded to PSK Reporter (pskreporter.info) */
  pskReporter?: boolean;
  /** spot every station decoded (WSJT-Z's "band activity feedback"); off: only CQs and messages with a grid, as WSJT-X. Default on */
  pskAllStations?: boolean;
  /** use a TCP connection to PSK Reporter instead of UDP */
  pskReporterTcp?: boolean;
  /** send decodes, status and logged QSOs as WSJT-X does (JTAlert, GridTracker, HRD, N1MM …) */
  udpServer?: boolean;
  /** where: 224.0.0.1 (multicast, several programs can listen) or 127.0.0.1 (one program) */
  udpHost?: string;
  udpPort?: number;
  /** multicast: network interfaces to send on, by name; empty = loopback only */
  udpInterfaces?: string[];
  /** multicast: time to live (1 = this network only) */
  udpTtl?: number;
  /** act on requests from those programs (reply to a station, halt TX, free text) */
  udpAccept?: boolean;
  /** show a note when a request is acted on */
  udpNotify?: boolean;
  /** bring the window forward when a request is acted on */
  udpRestore?: boolean;
  /** how the decode list marks CQs and calls to me (WSJT-Z's "Decoded text highlight style"); default 'color' */
  highlightStyle?: HighlightStyle;
}

/** How a decode is marked. */
export type HighlightStyle = 'color' | 'background' | 'underline' | 'bold';

// ------------------------------------------------------------------ RTTY

/** A macro button. */
export interface RttyMacro { label: string; text: string }

/** the keyboard screen's modes: one screen, the modem changes */
export type KeyboardMode = 'RTTY' | 'PSK31' | 'PSK63' | 'PSK125' | 'PSK250' | 'PSK500' | 'PSK1000' | 'QPSK31' | 'QPSK63' | 'QPSK125' | 'QPSK250' | 'QPSK500' | 'PSK125R' | 'PSK250R' | 'PSK500R' | 'PSK1000R' | 'PSK63F' | 'PSK125C12' | 'PSK250C6' | 'PSK500C2' | 'PSK500C4' | 'PSK800C2' | 'PSK1000C2' | '8PSK125' | '8PSK250' | '8PSK500' | '8PSK1000' | '8PSK125F' | '8PSK125FL' | '8PSK250F' | '8PSK250FL' | '8PSK500F' | '8PSK1000F' | '8PSK1200F' | 'PSK63RC4' | 'PSK63RC5' | 'PSK63RC10' | 'PSK63RC20' | 'PSK63RC32' | 'PSK125RC4' | 'PSK125RC5' | 'PSK125RC10' | 'PSK125RC12' | 'PSK125RC16' | 'PSK250RC2' | 'PSK250RC3' | 'PSK250RC5' | 'PSK250RC6' | 'PSK250RC7' | 'PSK500RC2' | 'PSK500RC3' | 'PSK500RC4' | 'PSK800RC2' | 'PSK1000RC2' | 'OFDM500F' | 'OFDM750F' | 'OFDM2000F' | 'OFDM2000' | 'OFDM3500' | 'OLIVIA' | 'CONTESTIA' | 'JTTY' | 'CW' | 'THOR' | 'HELL' | 'MFSK' | 'DOMINO' | 'MT63' | 'THROB' | 'FSQ' | 'IFKP' | 'NAVTEX' | 'WEFAX' | 'SSTV';
/** the keyboard screen's PSK speeds (BPSK, QPSK, fldigi's robust PSK-R and its 8PSK) */
export const PSK_KEYBOARD_MODES = ['PSK31', 'PSK63', 'PSK125', 'PSK250', 'PSK500', 'PSK1000', 'QPSK31', 'QPSK63', 'QPSK125', 'QPSK250', 'QPSK500', 'PSK125R', 'PSK250R', 'PSK500R', 'PSK1000R', 'PSK63F', 'PSK125C12', 'PSK250C6', 'PSK500C2', 'PSK500C4', 'PSK800C2', 'PSK1000C2', '8PSK125', '8PSK250', '8PSK500', '8PSK1000', '8PSK125F', '8PSK125FL', '8PSK250F', '8PSK250FL', '8PSK500F', '8PSK1000F', '8PSK1200F', 'PSK63RC4', 'PSK63RC5', 'PSK63RC10', 'PSK63RC20', 'PSK63RC32', 'PSK125RC4', 'PSK125RC5', 'PSK125RC10', 'PSK125RC12', 'PSK125RC16', 'PSK250RC2', 'PSK250RC3', 'PSK250RC5', 'PSK250RC6', 'PSK250RC7', 'PSK500RC2', 'PSK500RC3', 'PSK500RC4', 'PSK800RC2', 'PSK1000RC2', 'OFDM500F', 'OFDM750F', 'OFDM2000F', 'OFDM2000', 'OFDM3500'] as const;

/**
 * The modes as the sidebar lists them, A to Z by name: each its sidebar entry (id open-<id>) and the keyboard
 * modes it covers (none for the WSJT-X screen). Settings → Modes hides any of them (Settings.hiddenModes).
 */
export interface ModeFamily { id: string; name: string; modes: readonly KeyboardMode[] }
export const MODE_FAMILIES: readonly ModeFamily[] = ([
  { id: 'ft8', name: 'FT8 · WSJT-X modes', modes: [] },
  { id: 'rtty', name: 'RTTY', modes: ['RTTY'] },
  { id: 'psk', name: 'PSK · QPSK · 8PSK', modes: PSK_KEYBOARD_MODES },
  { id: 'olivia', name: 'Olivia', modes: ['OLIVIA'] },
  { id: 'contestia', name: 'Contestia', modes: ['CONTESTIA'] },
  { id: 'jtty', name: 'JTTY', modes: ['JTTY'] },
  { id: 'cw', name: 'CW', modes: ['CW'] },
  { id: 'thor', name: 'THOR', modes: ['THOR'] },
  { id: 'domino', name: 'DominoEX', modes: ['DOMINO'] },
  { id: 'mt63', name: 'MT63', modes: ['MT63'] },
  { id: 'throb', name: 'Throb', modes: ['THROB'] },
  { id: 'fsq', name: 'FSQ', modes: ['FSQ'] },
  { id: 'ifkp', name: 'IFKP', modes: ['IFKP'] },
  { id: 'navtex', name: 'NAVTEX', modes: ['NAVTEX'] },
  { id: 'wefax', name: 'WEFAX', modes: ['WEFAX'] },
  { id: 'sstv', name: 'SSTV', modes: ['SSTV'] },
  { id: 'mfsk', name: 'MFSK', modes: ['MFSK'] },
  { id: 'hell', name: 'Hell', modes: ['HELL'] },
  { id: 'freedv', name: 'FreeDV · M17', modes: [] },
] as ModeFamily[]).sort((a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }));
/** the modes in the order the sidebar and the mode list show them: those kept at the top A to Z, then the rest A to Z */
export const orderedModes = (top?: readonly string[]): ModeFamily[] => {
  const t = new Set(top ?? []);
  return [...MODE_FAMILIES.filter(f => t.has(f.id)), ...MODE_FAMILIES.filter(f => !t.has(f.id))];
};
/** the setting that holds a keyboard mode's audio frequency (the middle of the signal), as RSID gives it */
export function modeHzKey(m: KeyboardMode): keyof RttySettings | null {
  if (m === 'RTTY') return 'centerHz';
  if ((PSK_KEYBOARD_MODES as readonly string[]).includes(m)) return 'pskHz';
  const k: Partial<Record<KeyboardMode, keyof RttySettings>> = {
    OLIVIA: 'oliviaHz', CONTESTIA: 'contestiaHz', JTTY: 'jttyHz', CW: 'cwHz', THOR: 'thorHz', DOMINO: 'dominoHz', MT63: 'mt63Hz', THROB: 'throbHz',
    FSQ: 'fsqHz', IFKP: 'ifkpHz', NAVTEX: 'navtexHz', WEFAX: 'wefaxHz', HELL: 'hellHz', MFSK: 'mfskHz',
  };
  return k[m] ?? null;
}
/** the family (sidebar entry) a keyboard mode belongs to */
export const modeFamily = (m: string) => MODE_FAMILIES.find(f => (f.modes as readonly string[]).includes(m))?.id;
/** THOR speeds and the width of each signal (18 tones), Hz */
export const THOR_KEYBOARD_SPEEDS = ['THOR-M', 'THOR4', 'THOR5', 'THOR8', 'THOR11', 'THOR16', 'THOR22', 'THOR25X4', 'THOR50X1', 'THOR50X2', 'THOR100'] as const;
export const THOR_BW_HZ: Record<string, number> = { 'THOR-M': 36, THOR4: 140.6, THOR5: 193.8, THOR8: 281.3, THOR11: 193.8, THOR16: 281.3, THOR22: 387.6, THOR25X4: 1800, THOR50X1: 900, THOR50X2: 1800, THOR100: 1800 };
/** DominoEX speeds (Micro first, as fldigi lists them) and the width of each signal (18 tones), Hz */
export const DOMINO_KEYBOARD_SPEEDS = ['DOM-M', 'DOM4', 'DOM5', 'DOM8', 'DOM11', 'DOM16', 'DOM22', 'DOM44', 'DOM88'] as const;
export const DOMINO_BW_HZ: Record<string, number> = { 'DOM-M': 36, DOM4: 140.6, DOM5: 193.8, DOM8: 281.3, DOM11: 193.8, DOM16: 281.3, DOM22: 387.6, DOM44: 1550.4, DOM88: 1550.4 };
/** MT63 speeds (bandwidth 500 / 1000 / 2000 Hz, short or long interleave), as fldigi names them */
export const MT63_KEYBOARD_SPEEDS = ['MT63-500S', 'MT63-500L', 'MT63-1KS', 'MT63-1KL', 'MT63-2KS', 'MT63-2KL'] as const;
/** Throb and ThrobX speeds, and the width of each signal (the tones and half a spacing either side), Hz */
export const THROB_KEYBOARD_SPEEDS = ['THROB1', 'THROB2', 'THROB4', 'THROBX1', 'THROBX2', 'THROBX4'] as const;
export const THROB_BW_HZ: Record<string, number> = { THROB1: 72, THROB2: 72, THROB4: 144, THROBX1: 85.9, THROBX2: 85.9, THROBX4: 171.9 };
/** FSQ speeds (fldigi's); 33 tones 8.79 Hz apart, 290 Hz wide */
export const FSQ_KEYBOARD_SPEEDS = ['FSQ-1.5', 'FSQ-2', 'FSQ-3', 'FSQ-4.5', 'FSQ-6'] as const;
export const FSQ_BW_HZ = 290;
/** IFKP speeds (fldigi's); 33 tones 11.7 Hz apart, 387 Hz wide */
export const IFKP_KEYBOARD_SPEEDS = ['IFKP-0.5', 'IFKP-1.0', 'IFKP-2.0'] as const;
export const IFKP_BW_HZ = 387;
/** NAVTEX (with its message framing) or plain SITOR-B: 100 baud, 170 Hz shift, receive only */
export const NAVTEX_KEYBOARD_MODES = ['NAVTEX', 'SITORB'] as const;
/** WEFAX (receive only): IOC 576 (1809 pixels a line) or 288 (904), lines a minute */
export const WEFAX_KEYBOARD_MODES = ['WEFAX576', 'WEFAX288'] as const;
export const WEFAX_KEYBOARD_LPMS = [60, 90, 100, 120, 180, 240] as const;
/** SSTV (receive): the modes, their names and picture size (main/sstv.ts has their timings) */
/** SSTV modes [id, name, width, height], in the order the SSTV screen lists them (the same as src/main/sstv.ts) */
export const SSTV_KEYBOARD_MODES: readonly (readonly [id: string, name: string, width: number, height: number])[] = [
  ['M1', 'Martin 1', 320, 256], ['M2', 'Martin 2', 320, 256], ['S1', 'Scottie 1', 320, 256], ['S2', 'Scottie 2', 320, 256], ['SDX', 'Scottie DX', 320, 256],
  ['M3', 'Martin 3', 320, 128], ['M4', 'Martin 4', 320, 128], ['S3', 'Scottie 3', 320, 128], ['S4', 'Scottie 4', 320, 128],
  ['R24', 'Robot 24', 160, 120], ['R36', 'Robot 36', 320, 240], ['R72', 'Robot 72', 320, 240], ['BW8', 'Robot B&W 8', 160, 120], ['BW12', 'Robot B&W 12', 160, 120],
  ['PD50', 'PD 50', 320, 256], ['PD90', 'PD 90', 320, 256], ['PD120', 'PD 120', 640, 496],
  ['PD160', 'PD 160', 512, 400], ['PD180', 'PD 180', 640, 496], ['PD240', 'PD 240', 640, 496], ['PD290', 'PD 290', 800, 616],
  ['SC260', 'Wraase SC2-60', 320, 256], ['SC2120', 'Wraase SC2-120', 320, 256], ['SC2180', 'Wraase SC2-180', 320, 256],
  ['P3', 'Pasokon P3', 640, 496], ['P5', 'Pasokon P5', 640, 496], ['P7', 'Pasokon P7', 640, 496],
  ['MR73', 'MMSSTV MR73', 320, 256], ['MR90', 'MMSSTV MR90', 320, 256], ['MR115', 'MMSSTV MR115', 320, 256], ['MR140', 'MMSSTV MR140', 320, 256], ['MR175', 'MMSSTV MR175', 320, 256],
  ['MP73', 'MMSSTV MP73', 320, 256], ['MP115', 'MMSSTV MP115', 320, 256], ['MP140', 'MMSSTV MP140', 320, 256], ['MP175', 'MMSSTV MP175', 320, 256],
  ['ML180', 'MMSSTV ML180', 640, 496], ['ML240', 'MMSSTV ML240', 640, 496], ['ML280', 'MMSSTV ML280', 640, 496], ['ML320', 'MMSSTV ML320', 640, 496],
  ['MN73', 'MMSSTV MN73', 320, 256], ['MN110', 'MMSSTV MN110', 320, 256], ['MN140', 'MMSSTV MN140', 320, 256],
  ['MC110', 'MMSSTV MC110', 320, 256], ['MC140', 'MMSSTV MC140', 320, 256], ['MC180', 'MMSSTV MC180', 320, 256],
  ['AVT90', 'AVT 90', 320, 240],
  ['FAX480', 'FAX480', 512, 500],
];
/** RTTY: fldigi's speeds (baud) and shifts (Hz); any other shift from 20 to 1000 Hz is a custom one */
export const RTTY_BAUDS = [45, 45.45, 50, 56, 75, 100, 110, 150, 200, 300] as const;
export const RTTY_SHIFTS = [23, 85, 160, 170, 182, 200, 240, 350, 425, 850] as const;
/** Feld Hell and its variants, as fldigi names them, and how wide each is on the waterfall, Hz */
export const HELL_KEYBOARD_MODES = ['FELDHELL', 'SLOWHELL', 'HELLX5', 'HELLX9', 'FSKH245', 'FSKH105', 'HELL80'] as const;
export const HELL_WIDTH_HZ: Record<string, number> = { FELDHELL: 295, SLOWHELL: 35, HELLX5: 1470, HELLX9: 2645, FSKH245: 367.5, FSKH105: 300, HELL80: 790 };
/** what a Hell QSO is logged as: HELL for Feld Hell, else the ADIF 3.1 submode of HELL */
export const HELL_LOG_MODE: Record<string, string> = { FELDHELL: 'HELL', SLOWHELL: 'SLOWHELL', HELLX5: 'HELLX5', HELLX9: 'HELLX9', FSKH245: 'FSKHELL', FSKH105: 'HFSK', HELL80: 'HELL80' };
export const MFSK_KEYBOARD_SPEEDS = ['MFSK4', 'MFSK8', 'MFSK11', 'MFSK16', 'MFSK22', 'MFSK31', 'MFSK32', 'MFSK64', 'MFSK128', 'MFSK64L', 'MFSK128L'] as const;
/** the tones, half a tone outside the lowest and the highest */
export const MFSK_BW_HZ: Record<string, number> = { MFSK4: 125, MFSK8: 250, MFSK11: 172.265625, MFSK16: 250, MFSK22: 344.53125, MFSK31: 250, MFSK32: 500, MFSK64: 1000, MFSK128: 2000, MFSK64L: 1000, MFSK128L: 2000 };

/** The keyboard screen's settings. Defaults are in RTTY_DEFAULTS. */
export interface RttySettings {
  /** which keyboard mode the screen runs (default RTTY) */
  mode?: KeyboardMode;
  /** PSK: audio frequency of the carrier, Hz */
  pskHz?: number;
  /** PSK, Olivia, JTTY and CW: radio mode to set when they start (all are sent on USB) */
  pskSideband?: 'USB' | 'DATA' | 'leave';
  /** 8PSK: send fldigi's pilot tone (one baud below the carrier, 30 dB down) and tune on it (default off, as fldigi) */
  pskPilot?: boolean;
  /** RSID (fldigi's mode ID) heard on receive: 'off', 'show' what it is and where (default), or 'switch' to
   *  that mode and frequency (if we have it, even if the mode is hidden in Settings → Modes) */
  rsidRx?: 'off' | 'show' | 'switch';
  /** send RSID at the start of each transmission (default off, as fldigi), so fldigi users see the mode */
  rsidTx?: boolean;
  /** the mode scanner: name every signal heard (its mode, from its shape) on the waterfall and in a list (default off) */
  scanRx?: boolean;
  /** what the mode scanner does with each kind of signal (shared/scanactions.ts SCAN_KINDS ids): 'decode' goes to it when the receiver is free, 'ignore' hides it; 'show' (the default) is left out */
  scanActions?: Record<string, 'decode' | 'show' | 'ignore'>;
  /** Olivia: tones / bandwidth, "8/250" · "8/500" · "16/500" · "16/1000" · "32/1000" (default 16/500) */
  oliviaPreset?: string;
  /** Olivia: audio frequency of the middle of the band, Hz */
  oliviaHz?: number;
  /** Contestia: tones / bandwidth, "4/125" … "32/1000" (default 8/250) */
  contestiaPreset?: string;
  /** Contestia: audio frequency of the middle of the band, Hz */
  contestiaHz?: number;
  /** THOR: speed, "THOR4" · "THOR5" · "THOR8" · "THOR11" · "THOR16" · "THOR22" (default THOR16) */
  thorSpeed?: string;
  /** THOR: audio frequency of the middle of the signal, Hz */
  thorHz?: number;
  /** DominoEX: speed, "DOM-M" (Micro) · "DOM4" · "DOM5" · "DOM8" · "DOM11" · "DOM16" · "DOM22" · "DOM44" · "DOM88" (default DOM11) */
  dominoSpeed?: string;
  /** DominoEX: audio frequency of the middle of the signal, Hz */
  dominoHz?: number;
  /** MT63: speed, "MT63-500S" · "MT63-500L" · "MT63-1KS" · "MT63-1KL" · "MT63-2KS" · "MT63-2KL" (default MT63-1KL) */
  mt63Speed?: string;
  /** MT63: audio frequency of the middle of the signal, Hz (fldigi's default: the lowest carrier at 500 Hz) */
  mt63Hz?: number;
  /** Throb: speed, "THROB1" … "THROB4", "THROBX1" … "THROBX4" (default THROB2) */
  throbSpeed?: string;
  /** Throb: audio frequency of the middle of the signal, Hz */
  throbHz?: number;
  /** FSQ: speed, "FSQ-1.5", "FSQ-2", "FSQ-3", "FSQ-4.5" (default) or "FSQ-6" */
  fsqSpeed?: string;
  /** FSQ: audio frequency of the middle of the signal, Hz (fldigi: 1500) */
  fsqHz?: number;
  /** IFKP: speed, "IFKP-0.5", "IFKP-1.0" (default) or "IFKP-2.0" */
  ifkpSpeed?: string;
  /** IFKP: audio frequency of the middle of the signal, Hz (fldigi: 1500) */
  ifkpHz?: number;
  /** NAVTEX screen: "NAVTEX" (default) or "SITORB" */
  navtexMode?: string;
  /** NAVTEX: audio frequency of the middle of the signal, Hz (fldigi: 1000; 518 kHz is then dial 517 kHz USB) */
  navtexHz?: number;
  /** WEFAX: "WEFAX576" (default) or "WEFAX288" */
  wefaxMode?: string;
  /** WEFAX: lines a minute, 120 (default), or 60, 90, 100, 180, 240 */
  wefaxLpm?: number;
  /** WEFAX: the audio carrier, Hz (fldigi: 1900; black 400 Hz below, white 400 Hz above) */
  wefaxHz?: number;
  /** SSTV: the mode a picture started by hand is read in (a VIS code picks its own), "M1" (Martin 1, default) … */
  sstvMode?: string;
  /** SSTV: the text written on a picture sent (top left); empty for none */
  sstvText?: string;
  /** MFSK: speed, "MFSK16" · "MFSK32" (default MFSK16) */
  mfskSpeed?: string;
  /** MFSK: audio frequency of the middle of the signal, Hz */
  mfskHz?: number;
  /** Hell: "FELDHELL" (default), "SLOWHELL", "HELLX5", "HELLX9", "FSKH245", "FSKH105" or "HELL80" */
  hellMode?: string;
  /** Hell: audio frequency of the carrier (FSK: the middle between the two tones), Hz */
  hellHz?: number;
  /** JTTY: audio frequency of the middle of the signal (its four tones span 125 Hz), Hz */
  jttyHz?: number;
  /** JTTY: how contest exchanges are packed: as plain text, or ARRL Field Day / RTTY Roundup (default unknown) */
  jttyProfile?: 'unknown' | 'field-day' | 'rtty-roundup';
  /** CW: audio frequency of the tone, Hz (default 700) */
  cwHz?: number;
  /** CW: sending speed, words per minute (default 20); the receiver follows the other station's speed */
  cwWpm?: number;
  /** audio frequency halfway between mark and space, Hz */
  centerHz: number;
  shift: number;
  baud: number;
  /** swap mark and space (USB, or an inverted station) */
  reverse: boolean;
  /** 0..1, characters less clear than this are not printed */
  squelch: number;
  /** unshift on space */
  usos: boolean;
  /** RTTY data bits: 5 (Baudot, the default), 7 or 8 (ASCII), as fldigi */
  rttyBits?: 5 | 7 | 8;
  /** RTTY parity bit, 7 and 8 bits only (fldigi's names): none (default), even, odd, zero or one */
  rttyParity?: 'none' | 'even' | 'odd' | 'zero' | 'one';
  /** RTTY stop bits: 1, 1.5 (default) or 2 */
  rttyStop?: 1 | 1.5 | 2;
  /** radio mode to set when the RTTY screen starts */
  sideband: 'LSB' | 'USB' | 'DATA' | 'leave';
  macros: RttyMacro[];
  myName?: string;
  myQth?: string;
  /** contest exchange (<EXCH>) */
  exch?: string;
}

/** The keyboard screen's state. */
export interface RttyStatus {
  /** where the signal is in the audio, as set now: its middle and width, Hz */
  signal?: { mid: number; width: number };
  running: boolean;
  transmitting: boolean;
  /** 0..1, how clear the bits of the last characters were */
  quality: number;
  /** characters still to send */
  queued: number;
  error?: string;
  settings: RttySettings;
  /** PSK: how far the AFC has pulled the carrier from pskHz, Hz */
  afcHz?: number;
  /** JTTY: signal-to-noise of the last frame decoded (2500 Hz), dB */
  jttySnr?: number;
  /** JTTY: audio frequency of the last frame decoded, Hz */
  jttyHz?: number;
  /** CW: the other station's speed as the receiver measures it, WPM */
  cwWpm?: number;
  /** MT63: the FEC's signal-to-noise, dB (as fldigi shows it), once something was heard */
  mt63Snr?: number;
  /** FSQ: signal to noise as fldigi shows it (s2n), dB, while running */
  fsqSnr?: number;
  /** FSQ: the last station heard with a right CRC */
  fsqHeard?: string;
  /** IFKP: signal to noise as fldigi shows it (s2n), dB, while running */
  ifkpSnr?: number;
  /** IFKP: the last station heard after "de " */
  ifkpHeard?: string;
  /** NAVTEX: signal to noise in 3 kHz, dB, while running */
  navtexSnr?: number;
  /** NAVTEX: locked on to a signal (reading characters) */
  navtexLocked?: boolean;
  /** NAVTEX: the header of the message being received or of the last one, "EA01 Navigational warning", and whether
   *  its end has come */
  navtexHeader?: string;
  navtexInMessage?: boolean;
  /** WEFAX: waiting for APT start ("APT"), phasing, or receiving a picture ("IMAGE"), and its lines so far */
  wefaxState?: string;
  wefaxLines?: number;
  /** WEFAX: pictures received since Start, and the file the last one was saved to */
  wefaxPictures?: number;
  wefaxSaved?: string;
  /** SSTV: the picture coming in (its mode's name and lines so far), pictures saved since Start and the last one's file */
  sstvReceiving?: string;
  sstvLines?: number;
  sstvPictures?: number;
  sstvSaved?: string;
  /** SSTV: the mode of the picture being sent, and how much of it has gone, % */
  sstvSending?: string;
  sstvSent?: number;
  /** Throb: signal to noise as fldigi shows it, dB, once something was heard */
  throbSnr?: number;
  /** Throb: how far the AFC has moved from where we listen, Hz */
  throbOffsetHz?: number;
  /** MT63: how far the signal is from where we listen, Hz */
  mt63OffsetHz?: number;
  /** radio dial, Hz, when the radio says */
  dialHz?: number;
}

/** FreeDV voice modes: RADE (FreeDV 2.0) through rade_c's tools, the rest through codec2's */
export type FreeDvMode = 'RADE' | 'RADE2' | '700D' | '700E' | '1600' | '700C' | '2400A' | '2400B' | '800XA' | 'M17';
export const FREEDV_MODES: readonly { id: FreeDvMode; label: string; note: string }[] = [
  { id: 'RADE', label: 'RADE V1', note: 'FreeDV 2.0 (RADE): what most FreeDV stations use now; HF' },
  { id: 'RADE2', label: 'RADE V2', note: 'RADE V2: newer, not in every FreeDV program yet' },
  { id: '700D', label: '700D', note: 'codec2 700D: OFDM, works at low SNR; HF' },
  { id: '700E', label: '700E', note: 'codec2 700E: OFDM, for fast fading; HF' },
  { id: '1600', label: '1600', note: 'codec2 1600: the first FreeDV mode; HF' },
  { id: '700C', label: '700C', note: 'codec2 700C: HF' },
  { id: '2400A', label: '2400A', note: 'codec2 2400A: FSK, VHF/UHF FM radios' },
  { id: '2400B', label: '2400B', note: 'codec2 2400B: FSK, VHF/UHF FM radios' },
  { id: '800XA', label: '800XA', note: 'codec2 800XA: VHF/UHF' },
  { id: 'M17', label: 'M17', note: 'M17: digital voice on VHF/UHF FM. Needs the radio\'s 9600 Bd data port (flat audio, no pre-emphasis), as 9600 Bd packet does' },
];
/** Digital voice settings. */
export interface FreeDvSettings {
  mode?: FreeDvMode;
  /** folder with codec2's freedv_rx and freedv_tx (its build folder will do) */
  codec2Dir?: string;
  /** folder with rade_c's rade_rx_iq, rade_tx_iq and lpcnet_demo (its build folder will do) */
  radeDir?: string;
  /** folder with m17-tools' m17-mod and m17-demod (its build folder will do) */
  m17Dir?: string;
  /** M17 channel access number, 0–15 (default 10) */
  m17Can?: number;
  /** M17: the radio inverts the signal (send and receive inverted) */
  m17Invert?: boolean;
  /** where received voice is heard (an output's label); empty = the computer's default */
  speakerLabel?: string;
  /** the microphone for Talk (an input's label); empty = the computer's default */
  micLabel?: string;
}
/** where to put the radio: its dial, and its mode (none: left as it is) */
export interface RigTune { dialHz: number; mode?: 'USB' | 'LSB' | 'DATA' | 'FM' }
/** Digital voice state. */
export interface FreeDvStatus {
  running: boolean;
  talking: boolean;
  mode: FreeDvMode;
  /** the decoder is locked on a FreeDV signal */
  sync: boolean;
  snr?: number;
  /** M17: the callsign of the station heard last */
  caller?: string;
  error?: string;
  /** tools the mode needs that aren't in the folders set */
  missing?: string[];
  /** the tools came with DigiStation: no folders to set */
  included?: boolean;
  /** the radio's dial, Hz (when it is connected) */
  dialHz?: number;
}
/** What the digital voice screen is told. */
export type FreeDvEvent = { type: 'status'; status: FreeDvStatus };

/** What the keyboard screen is told. */
export type RttyEvent =
  | { type: 'status'; status: RttyStatus }
  | { type: 'rx'; text: string }
  | { type: 'sent'; text: string }
  | { type: 'tx-end' }
  | { type: 'spectrum'; row: string }
  /** Feld Hell: received columns of 14 dots (0 … 255, the bottom dot first), base64 */
  | { type: 'hell'; cols: string }
  /** WEFAX: picture lines (`width` grey bytes each, base64), the first being line `first` of the picture */
  | { type: 'wefax'; width: number; first: number; rows: string }
  /** SSTV: picture lines (`width` × 3 RGB bytes each, base64), the first being line `first` of a `width` × `height`
   *  picture in `mode`; `final`: the whole picture drawn again when it ends */
  | { type: 'sstv'; mode: string; width: number; height: number; first: number; rows: string; final?: boolean }
  | { type: 'notice'; text: string; level?: 'info' | 'error' }
  /** a detector (RSID, …) heard something */
  | { type: 'detect'; detection: Detection }
  /** the mode scanner: every signal it hears now (every 2 s; none when it is turned off) */
  | { type: 'scan'; signals: Detection[] };

/**
 * What a detector heard: RSID now; SSTV's VIS code, packet and others later. `mode` and `settings` are set
 * when we have that mode, so the screen can switch to it; otherwise it can only say what it is.
 */
export interface Detection {
  /** which detector: 'rsid' (fldigi's mode ID), 'vis' (SSTV's VIS code) or 'scan' (the mode scanner) */
  source: string;
  /** what it is, for people: "Olivia 8/250", "Packet 300 Bd" */
  label: string;
  /** audio frequency of the middle of the signal, Hz */
  hz: number;
  at: number;
  mode?: KeyboardMode;
  /** the settings that go with it (speed, preset, …) */
  settings?: Partial<RttySettings>;
  /** heard upside down (LSB) */
  reverse?: boolean;
  /** RSID's end of transmission */
  eot?: boolean;
  /** the mode scanner's: the signal's width (Hz), one mode or a best guess, what it measured, every mode it may be */
  width?: number;
  sure?: boolean;
  measured?: string;
  guesses?: string[];
  /** how far above the noise, dB */
  snrDb?: number;
}

/** A contact to log from the keyboard screen. */
export interface RttyQso {
  call: string;
  rstSent?: string;
  rstRcvd?: string;
  name?: string;
  qth?: string;
  grid?: string;
  /** received exchange / remarks */
  notes?: string;
  timeOn: number;
}

/** The WSJT-X modes; each has its ModeDef in modes.ts. */
export type DigiMode = 'FT8' | 'FT4' | 'JT65' | 'JT9' | 'JT4' | 'Q65' | 'FST4' | 'FST4W' | 'MSK144' | 'WSPR';

/** A frequency of my own. */
export interface MyFreq { hz: number; name?: string }

/** The FT8 screen's settings. */
export interface Ft8Settings {
  /** audio input, remembered by its label (e.g. "USB Audio CODEC") */
  inputLabel?: string;
  jt9Path?: string;
  /** decoder depth 1–3 */
  depth: number;
  dialHz: number;
  mode: DigiMode;
  /** T/R period, seconds, per mode (modes with a choice: Q65, FST4, FST4W) */
  periods?: Partial<Record<DigiMode, number>>;
  /** submode letter, per mode (JT65, JT4, Q65) */
  submodes?: Partial<Record<DigiMode, string>>;
  /** my own dial frequencies, per mode, next to the usual ones (a DXpedition's, say) */
  myFreqs?: Partial<Record<DigiMode, MyFreq[]>>;
  /** keep each slot's WAV file in DigiStation/FT8 */
  saveWav: boolean;
  /** 4- or 6-character Maidenhead locator, sent in CQ and Tx1 */
  myGrid?: string;
  /** decode list distances in km instead of miles */
  distKm?: boolean;
  /** download the country file, LoTW user list and US county list, and again every month (default on); off hides columns C and Cty and the LoTW tag */
  dataAuto?: boolean;
  /** mark LoTW users in the decode list (default on) */
  lotw?: boolean;
  /** … who uploaded to LoTW within this many days (default 365) */
  lotwDays?: number;
  /** flash orange for a DXCC country not worked on this band and mode (default on) */
  wantDxcc?: boolean;
  /** … for a US state not worked on this band and mode */
  wantState?: boolean;
  /** … for a US county not worked on this band and mode (needs the US county list) */
  wantCounty?: boolean;
  /** … for a WPX prefix not worked on this band and mode */
  wantPfx?: boolean;
  /** colour for stations already worked on this band (default amber); '' = dim them instead */
  b4Color?: string;
  /** audio output to the radio, by label */
  outputLabel?: string;
  /** transmit audio level 0–1 */
  txLevel?: number;
  /** Auto ALC: set txLevel from the radio's ALC while transmitting (default off) */
  autoAlc?: boolean;
  /** transmit audio offset, Hz */
  txFreq?: number;
  /** by hand: stop after this many calls without an answer (10); 0 = no limit */
  stopCalls?: number;
  /** Auto CQ, Auto Call and the WSPR beacon: stop after this many minutes without an answer (60); 0 = no limit */
  autoStopMin?: number;
  /** log QSOs without asking */
  autoLog?: boolean;
  /** Auto CQ / Auto Call options (like WSJT-Z) */
  auto?: AutoSettings;
  /** FT8 Fox and Hound: my settings as the Fox */
  fox?: FoxSettings;
  /** WSPR beacon: power reported in the message, dBm */
  wsprDbm?: number;
  /** WSPR beacon: share of 2-minute periods to transmit in, % */
  wsprPct?: number;
}

/** Auto CQ / Auto Call options, after WSJT-Z's. */
export interface AutoSettings {
  /** word after CQ: '' for plain CQ, or DX, POTA, NA, EU, 0–9, TEST … */
  cqWord: string;
  /** Auto Call: only call stations at least this strong, dB */
  callMinSnr: number;
  /** Auto Call: skip stations already in the log on this band (WSJT-Z "Call B4 on band") */
  skipWorked: boolean;
  /** skip calls worked on any band ("Call B4") */
  skipCallAny?: boolean;
  /** skip grids worked on this band / on any band ("Grid B4 on band", "Grid B4") */
  skipGridBand?: boolean;
  skipGridAny?: boolean;
  /** Auto Call: give up on a station after this many unanswered calls */
  maxCalls: number;
  /** Auto Call: never call these (space/comma separated) */
  ignore: string;
  /** answer stations calling me even when transmit isn't armed */
  alwaysAnswer: boolean;
  /** which qualifying station to call: last decoded, strongest, or farthest */
  priority?: 'last' | 'snr' | 'distance';
  /** also call stations finishing a QSO (73 / RR73), as WSJT-Z "Treat 73's as CQ" */
  treat73AsCq?: boolean;
  /** Pounce: call the station in the DX box as soon as it's heard calling CQ or 73 */
  pounce?: boolean;
  /** add a station to the ignore list when a limit stops us calling it */
  autoIgnore?: boolean;
  /** forget auto-ignored stations after this many minutes (0 = until restart) */
  ignoreResetMin?: number;
  /** CQ targets (DX, EU, POTA …): include only these (plus plain CQ), exclude them, or call them first */
  cqTargetMode?: 'off' | 'include' | 'exclude' | 'prefer';
  cqTargets?: string;
  /** callsign prefixes: only call these, or never call these */
  prefixMode?: 'off' | 'include' | 'exclude';
  prefixes?: string;
  /** turn Auto CQ / Auto Call off after this many QSOs (0 = no limit) */
  stopAfter?: number;
  /** look for a clear transmit frequency before calling CQ, by hand too (default off) */
  clearSpot?: boolean;
  /** several stations calling me: whose turn it is (default distance) */
  callerOrder?: CallerOrder;
}

/** farthest, strongest, or longest waiting first */
export type CallerOrder = 'distance' | 'snr' | 'first';

/** FT8 Fox: how many Hounds at once (1-5), whose turn it is, and a CQ now and then while there are callers */
export interface FoxSettings { slots: number; order: CallerOrder; moreCq: boolean }
/** Radio control. */
export interface RigSettings {
  /** share: DigiStation talks to the radio itself through radio sharing's CAT port (Yaesu), and HRD connects to DigiStation */
  kind: 'vox' | 'hrd' | 'hamlib' | 'share';
  host?: string;
  port?: number;
  /** Hamlib: start rigctld for this radio (else connect to a running one) */
  hamlibStart?: boolean;
  rigctldPath?: string;
  model?: number;
  device?: string;
  baud?: number;
  pttType?: 'CAT' | 'RTS' | 'DTR';
  pttDevice?: string;
  /** change the radio's frequency when the band is changed here */
  qsy?: boolean;
  /** radio mode set for FT8/FT4 on transmit: 'USB' (phone passband) or 'DATA' (data-U); default DATA */
  mode?: 'USB' | 'DATA';
  /** split for FT8/FT4, like WSJT-X, to keep the audio tone in the flat part of the passband: 'none' (default),
   *  'fake' (shift the one VFO on transmit, then put it back), or 'rig' (the radio's own VFO-B split; Hamlib, else fake) */
  split?: 'none' | 'fake' | 'rig';
  /** Hamlib: also serve HRD (and other Yaesu-CAT programs) on a TCP port, bridged to the radio through rigctld */
  hrdBridge?: boolean;
  /** the HRD-facing port for the bridge (default 2001) */
  hrdBridgePort?: number;
}

/** Where the SWR is read, and the limits. */
export interface SwrSettings {
  /**
   * off; rig: the Hamlib rigctld of the radio control above; net: a rigctld-style program of its own, so it works with
   * HRD too; share: DigiStation's radio sharing
   */
  source: 'off' | 'rig' | 'net' | 'share';
  /** net: default 127.0.0.1:4533 */
  host?: string;
  port?: number;
  /** warn above this SWR (default 2.5; 0: never) */
  limit?: number;
  /** stop transmitting when the SWR stays above this for a second (default 3; 0: never) */
  stopAbove?: number;
}

/** The alarm's sounds. */
export type AlarmTone = 'beep' | 'siren' | 'warble';
/** How fast the alarm light flashes. */
export type LightFlash = 'steady' | 'slow' | 'medium' | 'fast';

/** what happens while the SWR is over the warning limit (from the warning until the SWR drops, receive, or Silence) */
export interface SwrAlarmSettings {
  /** a sound on a sound card */
  sound?: boolean;
  /** output device label; '' or none: the computer's default */
  device?: string;
  tone?: AlarmTone;
  /** 1-100, default 60 */
  volume?: number;
  /** an Embrava Blynclight on USB */
  light?: boolean;
  /** #rrggbb, default red */
  color?: string;
  flash?: LightFlash;
  /** the light's own tune: 0 none, 1-10 */
  tune?: number;
  /** the light's volume 1-15, default 8 */
  lightVolume?: number;
}

/** sent to the audio window: alarm on with these settings, or off */
export interface AlarmCmd { on: boolean; sound: boolean; device: string; tone: AlarmTone; volume: number;
  light: boolean; color: string; flash: LightFlash; tune: number; lightVolume: number }

/** what the alarm found: the light's name, or why not */
export interface AlarmResult { sound?: string; light?: string; error?: string }

/** Radio sharing. */
export interface CatShareSettings {
  enabled: boolean;
  /** the radio's Enhanced CAT port */
  device?: string;
  /** default 38400 */
  baud?: number;
  /** HRD connects to tcp://127.0.0.1:<port> (default 2001) */
  port?: number;
  /** let other computers connect; default this one only */
  lan?: boolean;
  /** HRD is optional: don't warn on the transmit screen when HRD hasn't connected */
  hrdOptional?: boolean;
}

/** Radio sharing's state. */
export interface CatShareStatus {
  on: boolean;
  /** the radio's port is open */
  radio: boolean;
  /** HRD is connected */
  hrd: boolean;
  port: number;
  error?: string;
}

/** swr null: transmitting, but no reading (yet) */
/** alarm: the SWR alarm is sounding */
export interface SwrState { tx: boolean; swr: number | null; high: boolean; alarm?: boolean; alc?: number | null }

/** News about the radio, for every screen. */
export type RadioEvent =
  | { type: 'swr'; swr: SwrState }
  | { type: 'share'; status: CatShareStatus }
  /** the radio's ALC while transmitting, 0-100 % of its meter (radio sharing only); null when not known */
  | { type: 'alc'; tx: boolean; alc: number | null }
  /** Auto ALC: switched on or not, the transmit level (0 to 1) it is at, and what it is doing */
  | { type: 'autoalc'; on: boolean; level: number; state: string; text: string }
  /** a deliberate carrier Tune started or stopped */
  | { type: 'tune'; on: boolean }
  | { type: 'notice'; text: string; level: 'info' | 'error' };

/** A contact, as it is logged, whatever the mode. */
export interface Ft8Qso {
  call: string;
  grid?: string;
  rstSent?: string;
  rstRcvd?: string;
  /** dial + audio, Hz */
  freqHz: number;
  mode: DigiMode | KeyboardMode | `OLIVIA ${string}` | `CONTESTIA ${string}` | `THOR${string}` | `MFSK${string}` | `DOM${string}` | `MT63-${string}` | `THROB${string}` | 'FSQ' | 'IFKP' | 'NAVTEX' | 'SITORB' | 'FAX' | 'SLOWHELL' | 'HELLX5' | 'HELLX9' | 'FSKHELL' | 'HFSK' | 'HELL80';
  name?: string;
  qth?: string;
  notes?: string;
  timeOn: number;
  timeOff: number;
  myCall: string;
  myGrid?: string;
  /** operator, when not the station call (ADIF OPERATOR) */
  operator?: string;
}

/** The transmit side of the FT8 screen. */
export interface Ft8TxState {
  /** armed: transmit in our slots */
  enabled: boolean;
  /** transmitting right now */
  transmitting: boolean;
  tuning: boolean;
  /** 0 = even (first) slots, 1 = odd (second) */
  parity: 0 | 1;
  txFreq: number;
  /** the clear spot found last: its TX frequency, the edges of our signal there (Hz), and when */
  clearSpot?: { freq: number; from: number; to: number; at: number };
  dxCall: string;
  dxGrid: string;
  /** report we send (their SNR at our end) */
  report: number;
  /** Tx1..Tx6 texts */
  msgs: string[];
  /** which one goes next, 0-based */
  next: number;
  /** free-text override (sent instead of msgs[next] when set) */
  freeText: string;
  /** what was last sent */
  lastSent?: string;
  /** keep calling CQ, and go back to CQ after each QSO */
  autoCq: boolean;
  /** pick and call stations calling CQ when not in a QSO */
  autoCall: boolean;
  /** QSOs left before the automation stops (when a limit is set) */
  autoLeft?: number;
  /** stations auto-ignored after a limit stopped us calling them */
  autoIgnored?: string[];
  rig: string;
  /** the radio-control kind in force (vox | share | hrd | hamlib): the transmit panel warns only when 'hrd' and HRD is absent */
  rigKind?: string;
  rigError?: string;
  dialFromRig?: number;
  /** waiting for the user to log this QSO */
  pendingLog?: Ft8Qso;
  /** FT8 DXpedition mode: the Fox, a Hound calling one, or neither */
  role: Ft8Role;
  /** stations calling me that wait their turn, the next one first */
  callers?: { call: string; grid: string; snr: number; km: number }[];
  /** Fox: the Hounds in a QSO now */
  working?: { call: string; sent: string; rcvd?: string; done: boolean; tries: number }[];
}

/** Normal, or either side of a DXpedition. */
export type Ft8Role = 'normal' | 'fox' | 'hound';

/** A decoded message, and what is known about its sender. */
export interface Ft8Decode {
  /** slot start, ms since epoch (UTC) */
  slot: number;
  utc: string;
  snr: number;
  dt: number;
  freq: number;
  msg: string;
  mode: DigiMode;
  /** decoder marked it doubtful ('?' or a priori flags) */
  doubtful: boolean;
  /** WSPR/FST4W: frequency drift, Hz */
  drift?: number;
  /** the sending station's DXCC country (cty.dat), when the call is in the message */
  country?: string;
  /** its flag (flags/<code>.svg), when there is one */
  flag?: string;
  /** from the log, on this band and mode: something wanted is new (flashes), something is new, or nothing is */
  dx?: DxStatus;
  /** each column, on this band and mode: 0 new, 1 worked, 2 confirmed; missing = not known (no state outside the US) */
  b4?: Ft8B4;
  /** what makes it wanted ("New country (DXCC)") */
  dxWhy?: string;
  /** distance from my grid, when the message gives the station's grid ("1724 mi") */
  dist?: string;
  /** uploads to LoTW (within Settings → Decode list → LoTW days) */
  lotw?: boolean;
  /** US state from the station's grid square, as WSJT-X ("IL"); on a state line the licence's if known, else the main one */
  state?: string;
  /** US county of the licence address ("Hartford, CT"), with the county list downloaded and the grid not against it */
  county?: string;
}

/** The logbook to try from Settings. */
export interface HrdLogTest { kind?: 'sqlite' | 'mysql'; file?: string; host?: string; port?: number; database?: string; user?: string; password?: string; table?: string }

/** The state of the LoTW log. */
export interface LotwLogStatus { qsos: number; confirmed: number; downloaded?: number; result?: string; busy?: boolean }

/** Whether a country or the like is wanted, new or done. */
export type DxStatus = 'wanted' | 'new' | 'done';

/** B this call, S its US state, C its county, Cty its DXCC country, P its WPX prefix */
export interface Ft8B4 { b: 0 | 1 | 2; s?: 0 | 1 | 2; c?: 0 | 1 | 2; cty?: 0 | 1 | 2; p?: 0 | 1 | 2; pfx?: string }

/** The files that are updated over the internet. */
export type DataFileKind = 'cty' | 'lotw' | 'county';

/** Settings → Clock */
export interface ClockSettings {
  /** check the clock against the NTP server on a schedule (default on) */
  enabled?: boolean;
  /** NTP server (default pool.ntp.org) */
  server?: string;
  /** how often to check, and how often the system time service syncs once set up, minutes (default 60) */
  everyMin?: number;
}

/** How right the computer's clock is. */
export interface ClockStatus {
  /** how far this computer's clock is from the server, ms (positive: the clock is behind) */
  offsetMs?: number;
  delayMs?: number;
  server?: string;
  checked?: number;
  error?: string;
  /** the system's time service */
  service: 'w32time' | 'timesyncd' | 'chrony' | 'container' | 'none';
  /** what it is doing, in words */
  system: string;
  /** set up by DigiStation this session: "pool.ntp.org, every 1 h" */
  applied?: string;
  /** DigiStation can set it up from here (Windows, or Linux with pkexec) */
  canApply: boolean;
}

/** The country file, LoTW user list and US county list: what is loaded and when it was last downloaded. */
export interface DataFilesStatus {
  auto: boolean;
  cty: { version: string; entities: number; downloaded?: number; result: string; busy: boolean };
  lotw: { users: number; downloaded?: number; result: string; busy: boolean };
  /** date: the FCC list's own; pct: how far a running download is */
  county: { calls: number; date?: string; downloaded?: number; result: string; busy: boolean; pct: number };
}

/** The FT8 screen's state. */
export interface Ft8Status {
  running: boolean;
  mode: DigiMode;
  /** T/R period, seconds */
  period: number;
  submode?: string;
  dialHz: number;
  jt9: string | null;
  device?: string;
  error?: string;
  recent?: Ft8Decode[];
}

/** What the FT8 screen is told. */
export type Ft8Event =
  | { type: 'decodes'; decodes: Ft8Decode[] }
  | { type: 'spectrum'; row: string }
  | { type: 'level'; db: number }
  | { type: 'status'; status: Ft8Status }
  | { type: 'tx'; tx: Ft8TxState }
  | { type: 'logged'; qso: Ft8Qso; where: string }
  | { type: 'notice'; text: string; level: 'info' | 'error' };

/** What the FT8 screen can ask of the transmitter (main/ft8tx.ts). */
export type Ft8TxCommand =
  | { a: 'enable'; on: boolean }
  | { a: 'halt' }
  | { a: 'tune'; on: boolean }
  /** the level of what is on the air now, 0 to 1 (kept through the settings) */
  | { a: 'level'; level: number }
  | { a: 'cq' }
  | { a: 'call'; decode: Ft8Decode }
  | { a: 'set'; p: Partial<Pick<Ft8TxState, 'parity' | 'txFreq' | 'dxCall' | 'dxGrid' | 'report' | 'next' | 'freeText'>> }
  /** move the transmit frequency to a clear spot */
  | { a: 'clearSpot' }
  | { a: 'log' }
  | { a: 'dismissLog' }
  | { a: 'reconnectRig' }
  | { a: 'auto'; cq?: boolean; call?: boolean }
  | { a: 'unignore'; call?: string }
  | { a: 'role'; role: Ft8Role }
  /** a waiting caller: work it next, or drop it */
  | { a: 'caller'; call: string; drop?: boolean };

/** The sound devices. */
export interface AudioDevices { inputs: { id: string; label: string }[]; outputs: { id: string; label: string }[] }

/** The web interface's settings. */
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

/** A session with its text so far, for a window that opens later. */
export interface SessionSnapshot {
  info: SessionInfo;
  state: 'connecting' | 'connected' | 'closed';
  history: SessionEvent[];
}

/** A session was opened or closed. */
export type SessionsEvent = { type: 'opened'; info: SessionInfo } | { type: 'closed'; id: string };

/** Where a file goes on the BBS. */
export interface SendDestination {
  /** SB = bulletin, SP = personal, custom = the Settings template */
  type: 'SB' | 'SP' | 'custom';
  to: string;
  at: string;
  title: string;
  linesPerPart: number;
  /** wait for the user after this many parts; 0 or missing = send them all */
  pauseEvery?: number;
}

/** A file that was chosen. */
export interface PickedFile { path: string; name: string; size: number }

/** A file to send, with the lines around each part. */
export interface SendRequest {
  path: string; head: string; foot: string; linesPerPart: number; raw?: boolean;
  /** files that follow it, sent the same way: the other pieces of a split zip. All parts of each go */
  more?: string[];
  /** which parts, like "1-2, 5" (shared/partlist.ts); empty = all */
  parts?: string;
  /** wait for Continue after this many parts; 0 = send them all */
  pauseEvery?: number;
}

/** A session. */
export interface SessionInfo {
  id: string;
  profileId: string;
  title: string;
  kind: ConnKind;
}

/** What a terminal tab is told. */
export type SessionEvent =
  | { id: string; type: 'data'; text: string }
  | { id: string; type: 'echo'; text: string }
  | { id: string; type: 'system'; text: string; level?: 'info' | 'warn' | 'error' }
  | { id: string; type: 'state'; state: 'connecting' | 'connected' | 'closed' }
  | { id: string; type: 'sevenplus'; text: string; state: 'receiving' | 'waiting' | 'decoded' | 'error' }
  | { id: string; type: 'sending'; done: number; total: number; label: string }
  /** a 7PLUS file waits for Continue (on), or no longer does */
  | { id: string; type: 'paused'; on: boolean; label: string }
  | { id: string; type: 'yapp'; dir: 'rx' | 'tx'; name: string; done: number; total: number; state: 'active' | 'done' | 'error' };

/** A 7PLUS file, and which parts are here. */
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
  /** set on the last update for a transfer taken off the list */
  removed?: boolean;
}

/** Settings → Remote access */
export interface RemoteSettings {
  enabled?: boolean;
  /** the name this station is found under (default: my call) */
  name?: string;
  /** may a device that was let in change the frequency and the mode (default: looking only) */
  control?: boolean;
  /** may the one in control also transmit (default: no) */
  transmit?: boolean;
  /** the introduction server (default https://remote.na7kr.radio:8443) */
  server?: string;
  /** a new password for signing in on another computer (never given back) */
  newPassword?: string;
  hasPassword?: boolean;
}
/** a phone or computer that was let in */
export interface RemoteDevice { id: string; name: string; added: number; last: number; online?: boolean; control?: boolean }
/** What Settings shows about remote access. */
export interface RemoteStatus {
  /** off · connecting · waiting (for the server's owner to approve this station) · online · taken (the name is another station's) · error */
  state: 'off' | 'connecting' | 'waiting' | 'online' | 'taken' | 'error';
  error?: string;
  name: string;
  /** the page to open, without a code */
  page: string;
  /** the backup introduction server, when there is one */
  also?: { page: string; online: boolean };
  /** the code for a new device and when it ends, while one is asked for */
  code?: string; codeEnds?: number;
  devices: RemoteDevice[];
  /** signed in with the password and waiting to be let in */
  asks: { id: number; name: string }[];
  backupLeft: number;
}
/** The buttons for remote access. */
export type RemoteCommand =
  | { a: 'status' }
  /** show a code for a new device, or stop showing it */
  | { a: 'code'; on: boolean }
  | { a: 'remove'; id: string }
  /** make new backup codes: they are in the answer, this once */
  | { a: 'backup' }
  | { a: 'answer'; id: number; ok: 'no' | 'once' | 'always' };

/** Version and folders. */
export interface AppInfo {
  version: string;
  platform: string;
  dataDir: string;
  /** addresses the web interface answers on, when it is running */
  webUrls: string[];
  webError?: string;
  /** passwords and keys are saved as plain text here: the system has no keyring to encrypt them with */
  secretsPlain?: boolean;
  /** Electron, Chromium and Node versions (desktop app only) */
  versions?: { electron: string; chrome: string; node: string };
  /** CPU architecture, e.g. x64 (desktop app only) */
  arch?: string;
}

/** A serial port. */
export interface SerialPortInfo { path: string; manufacturer?: string; friendlyName?: string }

/**
 * Everything a screen can ask of the main process. A new method is needed in core.ts, main.ts, preload.ts and
 * web-api.ts, and in web.ts's and remote.ts's lists of what may be called.
 */
export interface PacketApi {
  getSettings(): Promise<Settings>;
  saveSettings(s: Settings): Promise<Settings>;
  /** the waterfall palettes the user imported: saves the whole list and gives what was kept */
  setPalettes(p: OwnPalette[]): Promise<OwnPalette[]>;
  listSerialPorts(): Promise<SerialPortInfo[]>;
  openSession(profileId: string): Promise<SessionInfo>;
  closeSession(id: string): Promise<void>;
  reconnect(id: string): Promise<void>;
  disconnect(id: string): Promise<void>;
  stopSending(id: string): Promise<void>;
  /** goes on with a 7PLUS file that waits after some parts */
  continueSending(id: string): Promise<void>;
  send(id: string, text: string): Promise<void>;
  pickFile(title: string): Promise<PickedFile | null>;
  send7plus(id: string, req: SendRequest): Promise<void>;
  /** zips a file that is too big for 7PLUS, split in files that fit with this many lines per part */
  pack7plus(path: string, linesPerPart: number): Promise<PickedFile[]>;
  /** send a file with YAPP over a session (start the upload on the BBS first) */
  sendYapp(id: string, path: string): Promise<void>;
  encode7plusToFiles(): Promise<string | null>;
  /** decodes parts, applies .cor files; returns any .cor files made from .err reports */
  decode7plusFiles(): Promise<PickedFile[]>;
  fileInfo(path: string): Promise<PickedFile | null>;
  transfers(): Promise<TransferStatus[]>;
  clearTransfers(): Promise<void>;
  /** take one transfer off the list (unfinished parts move to 7plus/incoming/removed) */
  removeTransfer(key: string): Promise<void>;
  updateInfo(): Promise<UpdateInfo>;
  clockStatus(): Promise<ClockStatus>;
  /** ask the NTP server now (server: try another before saving) */
  clockCheck(server?: string): Promise<ClockStatus>;
  /** set up the system time service with the saved server and interval, and set the clock (asks for the administrator) */
  clockApply(): Promise<ClockStatus>;
  /** the country file and LoTW user list */
  dataFiles(): Promise<DataFilesStatus>;
  /** download one of them now; resolves with the new status when done */
  updateDataFile(which: DataFileKind): Promise<DataFilesStatus>;
  /** my log from LoTW: how many QSOs, how many confirmed, when downloaded */
  lotwLogStatus(): Promise<LotwLogStatus>;
  updateLotwLog(): Promise<LotwLogStatus>;
  /** read HRD Logbook's database now, with the settings given (a password left empty: the saved one) */
  hrdLogTest(p: HrdLogTest): Promise<string>;
  /** HRD logbook files found on this computer */
  hrdLogFind(): Promise<string[]>;
  /** open a DX cluster connection's window (desktop app only) */
  openCluster(profileId: string): Promise<void>;
  openFolder(which: 'downloads' | 'incoming' | 'logs' | 'outgoing' | 'data' | 'clips' | 'sstv'): Promise<void>;
  showFile(p: string): Promise<void>;
  chooseDataDir(): Promise<string | null>;
  appInfo(): Promise<AppInfo>;
  listSessions(): Promise<SessionSnapshot[]>;
  onSessionEvent(cb: (e: SessionEvent) => void): void;
  onTransfer(cb: (t: TransferStatus) => void): void;
  onSessions(cb: (e: SessionsEvent) => void): void;
  ft8Start(): Promise<Ft8Status>;
  ft8Stop(): Promise<Ft8Status>;
  /** current status with recent decodes */
  ft8Status(): Promise<Ft8Status>;
  ft8Set(p: { mode?: DigiMode; dialHz?: number; period?: number; submode?: string }): Promise<Ft8Status>;
  audioDevices(): Promise<AudioDevices>;
  onFt8(cb: (e: Ft8Event) => void): void;
  ft8Tx(c: Ft8TxCommand): Promise<Ft8TxState>;
  ft8TxState(): Promise<Ft8TxState>;
  // RTTY (one screen, shares the radio and sound card with the FT8 screen: one runs at a time)
  rttyStart(): Promise<RttyStatus>;
  rttyStop(): Promise<RttyStatus>;
  rttyStatus(): Promise<RttyStatus>;
  rttySet(p: Partial<RttySettings>): Promise<RttyStatus>;
  /** add text to send (starts transmitting); <RX> in it ends the transmission after it */
  rttySend(text: string): Promise<void>;
  /** end the transmission once the text typed so far has gone */
  rttyRx(): Promise<void>;
  /** stop transmitting now */
  rttyAbort(): Promise<void>;
  /** SSTV: start a picture now in the chosen mode (no VIS heard), or end the one coming in (it is saved) */
  rttyPicture(what: 'start' | 'end'): Promise<RttyStatus>;
  /** SSTV: send a picture (RGB, the mode's width × height × 3, base64) in mode `id`; keys down when it has gone */
  rttySendPicture(rgb: string, id: string): Promise<RttyStatus>;
  rttyLog(q: RttyQso): Promise<string>;
  onRtty(cb: (e: RttyEvent) => void): void;
  // FreeDV voice (its own screen; the radio and sound card shared with the other digital screens)
  freedvStatus(): Promise<FreeDvStatus>;
  /** receive: the radio's audio through the decoder to the speaker */
  freedvStart(): Promise<FreeDvStatus>;
  freedvStop(): Promise<FreeDvStatus>;
  /** change the mode, the tools' folders, the speaker or microphone (saved) */
  freedvSet(p: Partial<FreeDvSettings>): Promise<FreeDvStatus>;
  /** talk (key the radio, microphone through the encoder) or back to receiving */
  freedvTalk(on: boolean): Promise<FreeDvStatus>;
  onFreedv(cb: (e: FreeDvEvent) => void): void;
  /** put the radio on a frequency (the mode screens' usual ones); not while transmitting */
  rigTune(p: RigTune): Promise<{ ok: boolean; error?: string }>;
  /** key a steady carrier to set drive / an ATU (true), or stop it (false); from any mode */
  tune(on: boolean): Promise<void>;
  /** set the transmit audio level (0 to 1) live, heard at once during a transmission or Tune; from any mode */
  setTxGain(level: number): Promise<void>;
  /** radio sharing with HRD: is the radio's port open, is HRD connected */
  catShareStatus(): Promise<CatShareStatus>;
  /** sound the SWR alarm for 4 s with these settings (Settings' Test button) */
  alarmTest(a: SwrAlarmSettings): Promise<AlarmResult>;
  /** stop the SWR alarm until the next transmission */
  alarmSilence(): Promise<void>;
  /** SWR while transmitting, and radio sharing's state */
  onRadio(cb: (e: RadioEvent) => void): void;
  /** Settings → Remote access (desktop app only) */
  remote(c: RemoteCommand): Promise<RemoteStatus & { backup?: string[] }>;
  onRemote(cb: (s: RemoteStatus) => void): void;
  /** check a World Radio League API key: the account's callsign, or why not */
  wrlTest(key?: string): Promise<string>;
  /** mode scanner: save a clip (WAV, picture, what it measured) of one signal from its last 6 s */
  scanClip(d: Detection): Promise<ScanClip>;
  /** mode scanner: the saved clips, newest first */
  scanClips(): Promise<ScanClip[]>;
  /** mode scanner: send one clip's picture and measurements to the AI set in Settings and keep its answer */
  scanAsk(id: string): Promise<ScanClip>;
  /** SSTV: the saved pictures, newest first */
  sstvPictures(): Promise<SstvPic[]>;
  /** SSTV: one saved picture as a data: URL */
  sstvPicture(name: string): Promise<string>;
  /** SSTV: delete one saved picture */
  sstvDelete(name: string): Promise<void>;
  /** IPv4 network interfaces (for the WSJT-X UDP server's multicast) */
  netInterfaces(): Promise<{ name: string; address: string; loopback: boolean }[]>;
  /** radio models Hamlib's rigctld knows */
  hamlibModels(): Promise<{ id: number; name: string }[]>;
  // mini BBS (per connection profile)
  mailView(profileId: string): Promise<MailView>;
  /** stops sending and downloading after what it is doing now */
  mailStop(profileId: string): Promise<void>;
  mailSetRules(profileId: string, rules: MailRules): Promise<MailView>;
  mailPick(profileId: string, nums: number[], on: boolean): Promise<MailView>;
  // mail folders (one file for all connections)
  mailBoxes(): Promise<MailBoxes>;
  mailList(folder: MailFolder, search: string): Promise<MailHead[]>;
  /** one message and its text, now marked read; null if it is not here */
  mailOpen(id: number): Promise<{ head: MailHead; text: string } | null>;
  mailMark(ids: number[], read: boolean): Promise<void>;
  /** to Deleted, and mail to the user is killed on the BBS at the next connect; from Deleted: gone for good */
  mailDelete(ids: number[]): Promise<void>;
  mailRestore(ids: number[]): Promise<void>;
  mailDraft(d: MailDraft): Promise<number>;
  /** into the Outbox; `now` also connects if needed and sends */
  mailSend(d: MailDraft, now: boolean): Promise<void>;
  /** a message in the Outbox: send it again, or it did arrive */
  mailOutbox(ids: number[], what: 'again' | 'arrived'): Promise<void>;
  /** send, list and download now; connects first if needed */
  mailSync(profileId: string): Promise<void>;
  mailSetAuto(profileId: string, on: boolean): Promise<void>;
  onMail(cb: (e: MailEvent) => void): void;
  /** true in a browser using the web interface */
  isWeb?: boolean;
}
