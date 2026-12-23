/**
 * File Name settingsview.ts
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
 * Part of : User interface – Main window
 * Purpose : The Settings window.
 *
 * It works on a copy of the settings; nothing changes before Save. Remote access has its own file (remoteview.ts).
 */
import type { AiSettings, PacketApi, Settings, HighlightStyle, DataFilesStatus, DataFileKind, ClockStatus, LotwLogStatus } from '../shared/types';
import { MODE_FAMILIES } from '../shared/types.js';
import { COUNTRIES } from '../shared/bandplan.js';
import { h, $, toast, field, Attrs, PLATFORM_NAMES } from './ui.js';
import { remoteSection } from './remoteview.js';

/** the Settings tab shown last, opened again next time */
let lastSettingsTab = 'general';

/** The Settings dialog, all its tabs. It works on a copy; nothing changes before Save. */
export async function editSettings(api: PacketApi, settings: Settings, saved: (s: Settings) => void) {
  const dlg = $('#settings-dialog') as HTMLDialogElement;
  const s = { ...settings };
  const info = await api.appInfo();
  const version = (await api.updateInfo().catch(() => null))?.current || info.version;
  const mycall = h('input', { value: s.mycall, placeholder: 'N0CALL', style: 'text-transform:uppercase' }) as HTMLInputElement;
  const country = h('select', {}, h('option', { value: '' }, 'Not set'), ...COUNTRIES.map(c => h('option', { value: c.code, selected: s.country === c.code }, c.name))) as HTMLSelectElement;
  const theme = h('select', {}, ...(['dark', 'light', 'system'] as const).map(t => h('option', { value: t, selected: s.theme === t }, t[0].toUpperCase() + t.slice(1)))) as HTMLSelectElement;
  const font = h('input', { type: 'number', min: 10, max: 24, value: s.fontSize }) as HTMLInputElement;
  const auto = h('input', { type: 'checkbox', checked: s.auto7plus }) as HTMLInputElement;
  const yapp = h('input', { type: 'checkbox', checked: s.yappAuto !== false }) as HTMLInputElement;
  const logs = h('input', { type: 'checkbox', checked: s.logSessions }) as HTMLInputElement;
  const updates = h('input', { type: 'checkbox', checked: s.updateCheck !== false }) as HTMLInputElement;
  const lpp = h('input', { type: 'number', min: 10, max: 512, value: s.linesPerPart }) as HTMLInputElement;
  const head = h('textarea', { placeholder: 'e.g.\nSB 7PLUS @ WW\n%O part %P of %Q' }, s.sevenPlusHead) as HTMLTextAreaElement;
  const foot = h('textarea', { placeholder: 'e.g.\n/EX' }, s.sevenPlusFoot) as HTMLTextAreaElement;
  const dataDir = h('input', { value: s.dataDir, readonly: true }) as HTMLInputElement;
  const preset = h('select', {
    onchange: () => {
      const v = (preset as HTMLSelectElement).value;
      if (v === 'raw') { head.value = ''; foot.value = ''; }
      if (v === 'bull') { head.value = 'SB 7PLUS @ WW\n%O %P/%Q\n'; foot.value = '/EX\n'; }
      if (v === 'pers') { head.value = 'SP CALL\n%O %P/%Q\n'; foot.value = '/EX\n'; }
    },
  }, h('option', { value: '' }, 'Templates…'), h('option', { value: 'raw' }, 'Raw — just the 7PLUS lines'),
    h('option', { value: 'bull' }, 'BBS bulletin (SB … /EX)'), h('option', { value: 'pers' }, 'Personal message (SP … /EX)'));

  // Digital modes
  const f8 = s.ft8 ?? { depth: 3, dialHz: 14_074_000, mode: 'FT8' as const, saveWav: false };
  const audioIn = h('select', {}, h('option', { value: f8.inputLabel ?? '' }, f8.inputLabel || 'Default input')) as HTMLSelectElement;
  api.audioDevices().then(d => {
    const labels = d.inputs.map(i => i.label).filter(l => l && l !== 'Default');
    const cur = f8.inputLabel ?? '';
    audioIn.replaceChildren(h('option', { value: '' }, 'Default input'),
      ...labels.map(l => h('option', { value: l, selected: l === cur }, l)),
      ...(cur && !labels.includes(cur) ? [h('option', { value: cur, selected: true }, `${cur} (not connected)`)] : []));
  });
  const jt9Path = h('input', { value: f8.jt9Path ?? '', placeholder: 'found automatically if WSJT-X is installed' }) as HTMLInputElement;
  const depth = h('select', {}, ...[1, 2, 3].map(n => h('option', { value: n, selected: f8.depth === n }, ['Fast', 'Normal', 'Deep'][n - 1]))) as HTMLSelectElement;
  const saveWav = h('input', { type: 'checkbox', checked: f8.saveWav }) as HTMLInputElement;
  const myGrid = h('input', { value: f8.myGrid ?? '', placeholder: 'e.g. CN84kw', maxlength: 6, style: 'text-transform:uppercase' }) as HTMLInputElement;
  const distKm = h('input', { type: 'checkbox', checked: !!f8.distKm }) as HTMLInputElement;
  const audioOut = h('select', {}, h('option', { value: f8.outputLabel ?? '' }, f8.outputLabel || 'Default output')) as HTMLSelectElement;
  api.audioDevices().then(d => {
    const labels = d.outputs.map(i => i.label).filter(l => l && l !== 'Default');
    const cur = f8.outputLabel ?? '';
    audioOut.replaceChildren(h('option', { value: '' }, 'Default output'),
      ...labels.map(l => h('option', { value: l, selected: l === cur }, l)),
      ...(cur && !labels.includes(cur) ? [h('option', { value: cur, selected: true }, `${cur} (not connected)`)] : []));
  });
  const stopCalls = h('input', { type: 'number', min: 0, max: 200, value: f8.stopCalls ?? 10 }) as HTMLInputElement;
  const autoStop = h('input', { type: 'number', min: 0, max: 720, value: f8.autoStopMin ?? 60 }) as HTMLInputElement;
  /** a limit from its box; left empty it is the usual one, not "no limit" */
  const limit = (box: HTMLInputElement, usual: number, max: number) => box.value.trim() === '' ? usual : Math.min(max, Math.max(0, Math.round(Number(box.value)) || 0));
  const autoLog = h('input', { type: 'checkbox', checked: !!f8.autoLog }) as HTMLInputElement;
  const wsprDbm = h('select', {}, ...[0, 3, 7, 10, 13, 17, 20, 23, 27, 30, 33, 37, 40, 43, 47, 50, 53, 57, 60].map(d =>
    h('option', { value: d, selected: (f8.wsprDbm ?? 37) === d }, `${d} dBm (${(10 ** (d / 10) / 1000).toFixed(d < 30 ? 3 : 0)} W)`))) as HTMLSelectElement;
  const wsprPct = h('input', { type: 'number', min: 0, max: 100, value: f8.wsprPct ?? 20 }) as HTMLInputElement;
  // Decode list: worked-before colour, LoTW users, and the files kept up to date from the internet
  const b4Color = h('input', { type: 'color', value: f8.b4Color && f8.b4Color.toLowerCase() !== '#f59e0b' ? f8.b4Color : '#eab308' }) as HTMLInputElement;
  const wantPfx = h('input', { type: 'checkbox', checked: !!f8.wantPfx }) as HTMLInputElement;
  const wantDxcc = h('input', { type: 'checkbox', checked: f8.wantDxcc !== false }) as HTMLInputElement;
  const wantState = h('input', { type: 'checkbox', checked: !!f8.wantState }) as HTMLInputElement;
  const wantCounty = h('input', { type: 'checkbox', checked: !!f8.wantCounty }) as HTMLInputElement;
  const lotwOn = h('input', { type: 'checkbox', checked: f8.lotw !== false }) as HTMLInputElement;
  const lotwDays = h('input', { type: 'number', min: 1, max: 3650, value: f8.lotwDays ?? 365 }) as HTMLInputElement;
  const dataAuto = h('input', { type: 'checkbox', checked: f8.dataAuto !== false }) as HTMLInputElement;
  dataAuto.addEventListener('change', () => {
    if (!dataAuto.checked && !confirm('Turn these downloads off?\n\nThe decode list then loses:\n'
      + '• column C (US county) and flashing for a new county\n• column Cty (worked before by country)\n• the LoTW tag on stations that use LoTW\n'
      + '• new countries and prefixes: the country file is no longer updated\n\nYou can turn them on again here at any time.')) dataAuto.checked = true;
  });
  const ctyLine = h('div', { class: 'hint' }), lotwLine = h('div', { class: 'hint' }), countyLine = h('div', { class: 'hint' });
  const dataLine = { cty: ctyLine, lotw: lotwLine, county: countyLine };
  const when = (t?: number) => t ? new Date(t).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : '';
  /** Shows how old the data files are. */
  const showFiles = (st: DataFilesStatus) => {
    ctyLine.textContent = st.cty.busy ? 'Downloading…' : [
      `${st.cty.version ? 'Version ' + st.cty.version : 'Loaded'}, ${st.cty.entities} countries`,
      st.cty.downloaded ? `downloaded ${when(st.cty.downloaded)}` : 'the copy that came with DigiStation', st.cty.result].filter(Boolean).join(' · ');
    lotwLine.textContent = st.lotw.busy ? 'Downloading…' : [
      st.lotw.downloaded ? `${st.lotw.users.toLocaleString()} users, downloaded ${when(st.lotw.downloaded)}` : 'Not downloaded yet', st.lotw.result].filter(Boolean).join(' · ');
    countyLine.textContent = st.county.busy ? `Downloading… ${st.county.pct}%` : [
      st.county.downloaded ? `${st.county.calls.toLocaleString()} calls, FCC list of ${st.county.date}` : 'Not downloaded yet: it comes by itself when you open an FT8 screen', st.county.result].filter(Boolean).join(' · ');
  };
  /** A download button for one of the data files. */
  const dlButton = (which: DataFileKind) => {
    const b = h('button', { type: 'button', class: 'ghost' }, 'Download now') as HTMLButtonElement;
    b.addEventListener('click', async () => {
      b.disabled = true; dataLine[which].textContent = 'Downloading…';
      const poll = window.setInterval(() => { api.dataFiles().then(st => { if (b.disabled) showFiles(st); }).catch(() => {}); }, 1000);
      try { showFiles(await api.updateDataFile(which)); } catch (e) { dataLine[which].textContent = (e as Error).message; }
      window.clearInterval(poll);
      b.disabled = false;
    });
    return b;
  };
  api.dataFiles().then(showFiles).catch(() => {});
  const digiSection = [
    h('div', { class: 'full section-title' }, 'FT8 / FT4'),
    field('My grid', myGrid, '', 'Sent with CQ and when calling'),
    field('Decode depth', depth),
    field('Radio audio input', audioIn, '', 'The radio\'s USB codec or your audio interface'),
    field('Radio audio output', audioOut, '', 'Transmit audio goes here'),
    h('label', { class: 'check full' }, distKm, 'Show distances in km (off: miles). The decode list shows the distance when a message gives the station\'s grid.'),
    field('Stop after calls without an answer', stopCalls, '', 'When you call CQ or a station yourself; 0 = no limit'),
    field('Auto: stop after minutes without an answer', autoStop, '', 'Auto CQ, Auto Call and the WSPR beacon; 0 = no limit'),
    field('WSJT-X decoder (jt9)', jt9Path, 'full', 'Path to jt9 from a WSJT-X install; leave empty to find it (ft8code must be beside it)'),
    field('WSPR power', wsprDbm, '', 'Reported in your WSPR beacon'),
    field('WSPR transmit %', wsprPct, '', 'Share of 2-minute periods to beacon in (20 is usual)'),
    h('label', { class: 'check full' }, saveWav, 'Keep a WAV recording of every slot (DigiStation/FT8)'),
    h('div', { class: 'full section-title' }, 'Decode list'),
    h('div', { class: 'full note' }, 'Columns B (call), S (US state), C (county), Cty (country), P (WPX prefix): ✓ worked on this band and mode (green when confirmed in LoTW), ✗ new. The row: green = worked and confirmed on this band and mode, yellow = worked but not confirmed, orange = not worked on this band and mode, flashing orange = something you hunt (below), red = calling you. From your log, HRD Logbook and LoTW (Settings → Logging). C, Cty and the LoTW tag are only there with the downloads below turned on.'),
    field('✓ worked, not confirmed', b4Color, '', 'Colour of the tick when worked but not yet confirmed'),
    h('label', { class: 'check' }, wantDxcc, 'Flash orange: a new DXCC country'),
    h('label', { class: 'check' }, wantState, 'Flash orange: a new US state (from the station\'s grid)'),
    h('label', { class: 'check' }, wantCounty, 'Flash orange: a new US county (needs the US county list below)'),
    h('label', { class: 'check' }, wantPfx, 'Flash orange: a new WPX prefix'),
    h('label', { class: 'check' }, lotwOn, 'Mark LoTW users (LoTW tag)'),
    field('LoTW: uploaded in the last (days)', lotwDays, '', 'As WSJT-X: only users who uploaded to LoTW this recently'),
    h('div', { class: 'full section-title' }, 'Country file, LoTW users and US counties'),
    h('label', { class: 'check full' }, dataAuto, 'Download these by themselves and renew them every month (country-files.com, lotw.arrl.org, fcc.gov). Off: the decode list has no C, Cty and LoTW tag.'),
    h('div', { class: 'full data-file' }, h('b', {}, 'Country file (cty.dat) '), dlButton('cty'), ctyLine),
    h('div', { class: 'full data-file' }, h('b', {}, 'LoTW users '), dlButton('lotw'), lotwLine),
    h('div', { class: 'full data-file' }, h('b', {}, 'US county list '), dlButton('county'), countyLine,
      h('div', { class: 'hint' }, 'Fills column C. Downloaded when you first open an FT8 screen: about 140 MB of the FCC\'s public licence list, of which DigiStation keeps only each call\'s county (5 MB). It is the county of the licence address, as of the list\'s date; a portable call, or a grid in another state, shows none.')),
  ];

  // Radio control, like WSJT-X: VOX, Ham Radio Deluxe, or a Hamlib radio
  const rs = { ...(s.rig ?? { kind: 'vox' as const }) };
  const rigBox = h('div', { class: 'full rig-box' });
  const rigIn: Record<string, HTMLInputElement | HTMLSelectElement> = {};
  /** An input box for one of the radio control settings. */
  const rigInput = (k: string, attrs: Attrs, val: unknown) => {
    const el = h('input', { ...attrs, value: val === undefined || val === null ? '' : String(val) }) as HTMLInputElement;
    rigIn[k] = el;
    return el;
  };
  /** Reads those boxes into the settings. */
  const readRig = () => {
    const v = (k: string) => rigIn[k]?.value.trim();
    if (rigIn.host) rs.host = v('host') || undefined;
    if (rigIn.port) rs.port = Number(v('port')) || undefined;
    if (rigIn.model) rs.model = Number((v('model') ?? '').split(' ')[0]) || undefined;
    if (rigIn.device) rs.device = v('device') || undefined;
    if (rigIn.baud) rs.baud = Number(v('baud')) || undefined;
    if (rigIn.pttType) rs.pttType = (v('pttType') as typeof rs.pttType) || 'CAT';
    if (rigIn.pttDevice) rs.pttDevice = v('pttDevice') || undefined;
    if (rigIn.rigctldPath) rs.rigctldPath = v('rigctldPath') || undefined;
    if (rigIn.qsy) rs.qsy = (rigIn.qsy as HTMLInputElement).checked;
    if (rigIn.mode) rs.mode = (rigIn.mode as HTMLSelectElement).value as 'USB' | 'DATA';
    if (rigIn.split) rs.split = (rigIn.split as HTMLSelectElement).value as 'none' | 'fake' | 'rig';
    if (rigIn.hrdBridge) rs.hrdBridge = (rigIn.hrdBridge as HTMLInputElement).checked;
    if (rigIn.hrdBridgePort) rs.hrdBridgePort = Number(v('hrdBridgePort')) || undefined;
  };
  let models: { id: number; name: string }[] = [];
  const serialPorts = api.listSerialPorts();
  /** Draws the fields for the chosen radio control. */
  const drawRig = async () => {
    for (const k of Object.keys(rigIn)) delete rigIn[k];
    const kinds = h('div', { class: 'kinds four' }, ...(['vox', 'share', 'hrd', 'hamlib'] as const).map(k => h('button', {
      type: 'button', class: rs.kind === k ? 'sel' : '',
      onclick: () => { readRig(); rs.kind = k; rs.port = undefined; drawRig(); },
    }, { vox: 'VOX (no CAT)', share: 'Radio sharing', hrd: 'Ham Radio Deluxe', hamlib: 'Hamlib' }[k])));
    const kids: (HTMLElement | null)[] = [field('Radio control', kinds, 'full')];
    if (rs.kind === 'share') {
      kids.push(h('div', { class: 'full note' }, 'DigiStation talks to the radio itself on the CAT port set under Radio sharing below (Yaesu radios), so it needs no other program. HRD connects to DigiStation\'s port: start DigiStation first.'));
    }
    if (rs.kind === 'hrd') {
      kids.push(field('HRD host', rigInput('host', { placeholder: '127.0.0.1' }, rs.host)),
        field('Port', rigInput('port', { type: 'number', placeholder: '7809' }, rs.port), '', 'HRD Rig Control → Tools → Remote'));
    }
    if (rs.kind === 'hamlib') {
      const start = h('input', { type: 'checkbox', checked: !!rs.hamlibStart }) as HTMLInputElement;
      start.onchange = () => { readRig(); rs.hamlibStart = start.checked; drawRig(); };
      kids.push(h('label', { class: 'check full' }, start, 'Start rigctld for my radio (otherwise connect to one already running)'));
      if (rs.hamlibStart) {
        if (!models.length) models = await api.hamlibModels();
        const list = h('datalist', { id: 'hamlib-models' }, ...models.map(m => h('option', { value: `${m.id} ${m.name}` })));
        const cur = models.find(m => m.id === rs.model);
        const ports = await serialPorts;
        const devList = h('datalist', { id: 'rig-ports' }, ...ports.map(p => h('option', { value: p.path }, p.friendlyName || p.manufacturer || '')));
        const ptt = h('select', {}, ...(['CAT', 'RTS', 'DTR'] as const).map(p => h('option', { value: p, selected: (rs.pttType ?? 'CAT') === p }, p))) as HTMLSelectElement;
        rigIn.pttType = ptt;
        kids.push(
          field('Radio model', rigInput('model', { list: 'hamlib-models', placeholder: models.length ? 'type to search, e.g. IC-7300' : 'rigctld not found' }, cur ? `${cur.id} ${cur.name}` : rs.model), 'full'),
          list, devList,
          field('CAT port', rigInput('device', { list: 'rig-ports', placeholder: 'COM4 or /dev/ttyUSB0' }, rs.device)),
          field('Baud', rigInput('baud', { type: 'number', placeholder: '19200' }, rs.baud)),
          field('PTT', ptt),
          field('PTT port (RTS/DTR)', rigInput('pttDevice', { list: 'rig-ports', placeholder: 'same as CAT if empty' }, rs.pttDevice)),
          field('rigctld', rigInput('rigctldPath', { placeholder: 'found automatically (WSJT-X or Hamlib)' }, rs.rigctldPath), 'full'));
      } else {
        kids.push(field('rigctld host', rigInput('host', { placeholder: '127.0.0.1' }, rs.host)),
          field('Port', rigInput('port', { type: 'number', placeholder: '4532' }, rs.port)));
      }
      const bridge = h('input', { type: 'checkbox', checked: !!rs.hrdBridge }) as HTMLInputElement;
      rigIn.hrdBridge = bridge;
      bridge.onchange = () => { readRig(); rs.hrdBridge = bridge.checked; drawRig(); };
      kids.push(h('label', { class: 'check full' }, bridge, 'Serve HRD (and other Yaesu-CAT programs) on a TCP port, through rigctld'));
      if (rs.hrdBridge) kids.push(field('HRD port', rigInput('hrdBridgePort', { type: 'number', placeholder: '2001' }, rs.hrdBridgePort), '', 'Point HRD at this TCP port on this PC (Yaesu CAT over TCP). Works while a Hamlib radio is connected.'));
    }
    if (rs.kind !== 'vox') {
      const mode = h('select', {}, ...(['DATA', 'USB'] as const).map(m => h('option', { value: m, selected: (rs.mode ?? 'DATA') === m }, m === 'DATA' ? 'Data (DATA-U)' : 'USB'))) as HTMLSelectElement;
      rigIn.mode = mode;
      kids.push(field('Transmit mode', mode, '', 'The radio is put in this mode for FT8 / FT4; most data uses DATA-U'));
      const split = h('select', {}, ...([['none', 'None'], ['fake', 'Fake It'], ['rig', 'Rig']] as const).map(([v, l]) => h('option', { value: v, selected: (rs.split ?? 'none') === v }, l))) as HTMLSelectElement;
      rigIn.split = split;
      kids.push(field('Split', split, '', 'Keeps the transmit tone in the flat part of the passband (like WSJT-X). Fake It shifts the VFO on transmit, then puts it back; Rig uses the radio\'s own VFO-B split (Hamlib).'));
      const qsy = h('input', { type: 'checkbox', checked: rs.qsy !== false }) as HTMLInputElement;
      rigIn.qsy = qsy;
      kids.push(h('label', { class: 'check full' }, qsy, 'Change the radio\'s frequency when I pick a band'));
    } else {
      kids.push(h('div', { class: 'full note' }, 'The radio transmits when it hears the audio. Frequency is not read or set.'));
    }
    rigBox.replaceChildren(...kids.filter((k): k is HTMLElement => !!k));
  };
  drawRig();

  // SWR while transmitting
  const swrSet = { ...(s.swr ?? { source: s.catShare?.enabled ? 'share' as const : 'off' as const }) };
  const swrBox = h('div', { class: 'full rig-box' });
  const swrHost = h('input', { placeholder: '127.0.0.1', value: swrSet.host ?? '' }) as HTMLInputElement;
  const swrPort = h('input', { type: 'number', min: 1, max: 65535, placeholder: '4533', value: swrSet.port ?? '' }) as HTMLInputElement;
  const swrLimit = h('input', { type: 'number', min: 0, max: 25, step: 0.1, value: swrSet.limit ?? 2.5 }) as HTMLInputElement;
  const swrStop = h('input', { type: 'number', min: 0, max: 25, step: 0.1, value: swrSet.stopAbove ?? 3 }) as HTMLInputElement;
  /** Draws the fields for the chosen SWR source. */
  const drawSwr = () => {
    const kinds = h('div', { class: 'kinds' }, ...(['off', 'rig', 'net', 'share'] as const).map(k => h('button', {
      type: 'button', class: swrSet.source === k ? 'sel' : '', onclick: () => { swrSet.source = k; drawSwr(); },
    }, { off: 'Off', rig: 'Radio control (Hamlib)', net: 'Another rigctld', share: 'Radio sharing' }[k])));
    const kids: HTMLElement[] = [field('Read SWR from', kinds, 'full')];
    if (swrSet.source === 'net') kids.push(field('rigctld host', swrHost), field('Port', swrPort, '', 'Works while HRD controls the radio'));
    if (swrSet.source === 'rig') kids.push(h('div', { class: 'full note' }, 'For Radio control set to Hamlib, with a radio Hamlib can read SWR from.'));
    if (swrSet.source === 'share') kids.push(h('div', { class: 'full note' }, 'Needs Share the radio with HRD, below.'));
    if (swrSet.source !== 'off') kids.push(field('Warn above SWR', swrLimit, '', '0: never. A warning (and the alarm below); transmitting goes on'),
      field('Stop transmitting above SWR', swrStop, '', 'Held for a second: TX is halted and the radio put back to receive. 0: never'));
    if (swrSet.source !== 'off') kids.push(alBox);
    swrBox.replaceChildren(...kids);
  };

  // SWR alarm: a sound on a sound card and/or a Blynclight, while the SWR stays over the limit
  const al = { ...(s.swrAlarm ?? {}) };
  const alSound = h('input', { type: 'checkbox', checked: !!al.sound }) as HTMLInputElement;
  const alDevice = h('select', {}, h('option', { value: al.device ?? '' }, al.device || 'Default output')) as HTMLSelectElement;
  api.audioDevices().then(d => {
    const labels = d.outputs.map(i => i.label).filter(l => l && l !== 'Default');
    const cur = al.device ?? '';
    alDevice.replaceChildren(h('option', { value: '' }, 'Default output'),
      ...labels.map(l => h('option', { value: l, selected: l === cur }, l)),
      ...(cur && !labels.includes(cur) ? [h('option', { value: cur, selected: true }, `${cur} (not connected)`)] : []));
  }).catch(() => undefined);
  const alTone = h('select', {}, ...(['beep', 'warble', 'siren'] as const).map(t => h('option', { value: t, selected: (al.tone ?? 'beep') === t },
    { beep: 'Beeps', warble: 'Two-tone', siren: 'Siren' }[t]))) as HTMLSelectElement;
  const alVol = h('input', { type: 'range', min: 1, max: 100, value: al.volume ?? 60 }) as HTMLInputElement;
  const alLight = h('input', { type: 'checkbox', checked: !!al.light }) as HTMLInputElement;
  const alColor = h('input', { type: 'color', value: al.color ?? '#ff0000' }) as HTMLInputElement;
  const alFlash = h('select', {}, ...(['fast', 'medium', 'slow', 'steady'] as const).map(f => h('option', { value: f, selected: (al.flash ?? 'fast') === f },
    { fast: 'Flash fast', medium: 'Flash medium', slow: 'Flash slow', steady: 'Steady' }[f]))) as HTMLSelectElement;
  const alTune = h('select', {}, h('option', { value: 0 }, 'None'),
    ...[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(n => h('option', { value: n, selected: (al.tune ?? 0) === n }, `Tune ${n}`))) as HTMLSelectElement;
  const alLvol = h('input', { type: 'range', min: 1, max: 15, value: al.lightVolume ?? 8 }) as HTMLInputElement;
  const readAlarm = () => ({ sound: alSound.checked, device: alDevice.value || undefined, tone: alTone.value as 'beep',
    volume: Number(alVol.value), light: alLight.checked, color: alColor.value, flash: alFlash.value as 'fast',
    tune: Number(alTune.value), lightVolume: Number(alLvol.value) });
  const alState = h('div', { class: 'full note' });
  const alTest = h('button', { type: 'button', class: 'btn', onclick: async () => {
    alState.classList.remove('err-note');
    alState.textContent = 'Testing for 4 seconds…';
    try {
      const r = await api.alarmTest(readAlarm());
      const ok = [r.sound && `sound on ${r.sound}`, r.light && `light: ${r.light}`].filter(Boolean).join(' · ');
      alState.textContent = r.error ? `⚠ ${r.error}${ok ? ` (${ok})` : ''}` : ok || 'Nothing to test';
      alState.classList.toggle('err-note', !!r.error);
    } catch (e) { alState.textContent = `⚠ ${(e as Error).message}`; alState.classList.add('err-note'); }
  } }, 'Test');
  const alSoundBox = h('div', { class: 'full rig-box' }, field('Sound card', alDevice, '', 'Not the radio\'s: a speaker you hear'),
    field('Sound', alTone), field('Volume', alVol));
  const alLightBox = h('div', { class: 'full rig-box' }, field('Colour', alColor), field('Light', alFlash),
    field('Light\'s own sound', alTune, '', 'Played by the Blynclight Plus'), field('Its volume', alLvol));
  /** Shows the sound and light settings only when they are on. */
  const drawAlarm = () => {
    alSoundBox.style.display = alSound.checked ? '' : 'none';
    alLightBox.style.display = alLight.checked ? '' : 'none';
  };
  alSound.onchange = alLight.onchange = drawAlarm;
  const alBox = h('div', { class: 'full rig-box' },
    h('div', { class: 'full section-title' }, 'SWR alarm'),
    h('label', { class: 'check full' }, alSound, 'Sound an alarm on a sound card'), alSoundBox,
    h('label', { class: 'check full' }, alLight, 'Light up an Embrava Blynclight on USB'), alLightBox,
    h('div', { class: 'full' }, alTest), alState,
    h('div', { class: 'full note' }, 'From the high-SWR warning until the SWR drops, the radio is back to receive, or you click the SWR at the top. It does not stop the transmission.'));
  drawAlarm();
  drawSwr();

  // radio sharing: DigiStation has the CAT port, HRD connects to DigiStation
  const cs = { ...(s.catShare ?? { enabled: false }) };
  const csOn = h('input', { type: 'checkbox', checked: cs.enabled }) as HTMLInputElement;
  const csDevice = h('input', { list: 'share-ports', placeholder: 'COM3: the Enhanced port', value: cs.device ?? '' }) as HTMLInputElement;
  const csBaud = h('input', { type: 'number', placeholder: '38400', value: cs.baud ?? '' }) as HTMLInputElement;
  const csPort = h('input', { type: 'number', min: 1, max: 65535, placeholder: '2001', value: cs.port ?? '' }) as HTMLInputElement;
  const csLan = h('input', { type: 'checkbox', checked: !!cs.lan }) as HTMLInputElement;
  const csNoHrd = h('input', { type: 'checkbox', checked: !!cs.hrdOptional }) as HTMLInputElement;
  const csList = h('datalist', { id: 'share-ports' });
  serialPorts.then(ports => csList.replaceChildren(...ports.map(p => h('option', { value: p.path }, p.friendlyName || p.manufacturer || ''))));
  const csState = h('div', { class: 'full note' });
  api.catShareStatus().then(st => {
    csState.textContent = st.error ? `⚠ ${st.error}` : st.on ? `Radio ${st.radio ? 'connected' : 'not connected'} · HRD ${st.hrd ? 'connected' : 'not connected'}` : '';
    csState.classList.toggle('err-note', !!st.error);
  }).catch(() => undefined);
  const csBox = h('div', { class: 'full rig-box' },
    field('CAT port', csDevice, '', 'The Enhanced port; the Standard one is refused, RTS there can key the radio'), field('Baud', csBaud, '', 'As the radio\'s CAT RATE'),
    field('Port for HRD', csPort, '', 'In HRD: connect to tcp://127.0.0.1:2001 instead of the COM port. Leave blank for 2001.'),
    h('label', { class: 'check' }, csLan, 'Let other computers connect (no password: whoever connects can key the radio)'),
    h('label', { class: 'check' }, csNoHrd, 'I don\'t always run HRD — don\'t warn on the transmit screen when it isn\'t connected'), csList, csState);
  const drawShare = () => { csBox.hidden = !csOn.checked; csBox.style.display = csOn.checked ? '' : 'none'; };
  csOn.onchange = () => { if (csOn.checked && swrSet.source === 'off') { swrSet.source = 'share'; drawSwr(); } drawShare(); };
  drawShare();

  const rigSection = [h('div', { class: 'full section-title' }, 'Radio'), rigBox,
    h('div', { class: 'full section-title' }, 'SWR meter'), swrBox,
    h('div', { class: 'full section-title' }, 'Radio sharing (Yaesu FTDX10, FTDX101)'),
    h('label', { class: 'check full' }, csOn, 'Share the radio with HRD: DigiStation opens the CAT port, HRD connects to DigiStation'), csBox];

  // Logging: ADIF file always; HRD Logbook via its QSO Forwarding (UDP Receive)
  const lg = s.logging ?? { hrd: false, hrdHost: '127.0.0.1', hrdPort: 2333 };
  const hrdOn = h('input', { type: 'checkbox', checked: lg.hrd }) as HTMLInputElement;
  const hrdHost = h('input', { value: lg.hrdHost || '127.0.0.1', placeholder: '127.0.0.1' }) as HTMLInputElement;
  const hrdPort = h('input', { type: 'number', min: 1, max: 65535, value: lg.hrdPort || 2333 }) as HTMLInputElement;
  // World Radio League: its Developer API, with the key the user makes there
  const wrlOn = h('input', { type: 'checkbox', checked: !!lg.wrl }) as HTMLInputElement;
  const wrlKey = h('input', { type: 'password', autocomplete: 'off', placeholder: lg.hasWrlKey ? '•••••• (saved)' : 'wrl_live_…', value: '' }) as HTMLInputElement;
  const wrlBook = h('input', { value: lg.wrlLogbookId ?? '', placeholder: 'default logbook', spellcheck: false }) as HTMLInputElement;
  const wrlTestBtn = h('button', { type: 'button', onclick: async () => {
    wrlTestBtn.textContent = 'Checking…';
    try { toast(`World Radio League: ${await api.wrlTest(wrlKey.value.trim())}`, 'ok'); }
    catch (e) { toast(`World Radio League: ${String((e as Error).message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')}`, 'err'); }
    wrlTestBtn.textContent = 'Test';
  } }, 'Test') as HTMLButtonElement;
  // my LoTW log: worked before and confirmed for the decode list
  const lotwLogOn = h('input', { type: 'checkbox', checked: !!lg.lotwLog }) as HTMLInputElement;
  const lotwUser = h('input', { value: lg.lotwUser ?? '', placeholder: 'your LoTW user name', autocomplete: 'off', spellcheck: false }) as HTMLInputElement;
  const lotwPass = h('input', { type: 'password', autocomplete: 'off', placeholder: lg.hasLotwPassword ? '•••••• (saved)' : 'your LoTW website password', value: '' }) as HTMLInputElement;
  const lotwEvery = h('input', { type: 'number', min: 15, max: 1440, value: lg.lotwEveryMin ?? 30 }) as HTMLInputElement;
  const lotwLogLine = h('div', { class: 'hint' });
  /** Shows how old the LoTW log is. */
  const showLotwLog = (st: LotwLogStatus) => {
    lotwLogLine.textContent = st.busy ? 'Downloading…' : [
      st.downloaded ? `${st.qsos.toLocaleString()} QSOs, ${st.confirmed.toLocaleString()} confirmed, downloaded ${new Date(st.downloaded).toLocaleString()}` : 'Not downloaded yet',
      st.result && !/QSOs$/.test(st.result) ? st.result : ''].filter(Boolean).join(' · ');
  };
  const lotwLogBtn = h('button', { type: 'button', class: 'ghost', onclick: async () => {
    lotwLogBtn.disabled = true; lotwLogLine.textContent = 'Downloading… (save Settings first if you just typed the login)';
    try { showLotwLog(await api.updateLotwLog()); } catch (e) { lotwLogLine.textContent = String((e as Error).message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''); }
    lotwLogBtn.disabled = false;
  } }, 'Download now') as HTMLButtonElement;
  api.lotwLogStatus().then(showLotwLog).catch(() => {});
  // HRD Logbook's own database, read live for worked before and confirmed
  const hrdLogOn = h('input', { type: 'checkbox', checked: !!lg.hrdLog }) as HTMLInputElement;
  const hrdLogKind = h('select', {}, h('option', { value: 'sqlite' }, 'SQLite logbook file (HRD\'s default)'), h('option', { value: 'mysql' }, 'MySQL / MariaDB server')) as HTMLSelectElement;
  hrdLogKind.value = lg.hrdLogKind ?? 'sqlite';
  const hrdLogFile = h('input', { value: lg.hrdLogFile ?? '', placeholder: 'found by itself under %APPDATA%\\HRDLLC', spellcheck: false, list: 'hrd-log-files' }) as HTMLInputElement;
  const hrdLogFiles = h('datalist', { id: 'hrd-log-files' });
  const hrdLogFindBtn = h('button', { type: 'button', class: 'ghost', onclick: async () => {
    const f = await api.hrdLogFind().catch(() => [] as string[]);
    hrdLogFiles.replaceChildren(...f.map(x => h('option', { value: x })));
    if (f.length && !hrdLogFile.value) hrdLogFile.value = f[0];
    toast(f.length ? `Found ${f.length} logbook file${f.length > 1 ? 's' : ''}: pick from the list` : 'No HRD logbook file found under %APPDATA%\\HRDLLC', f.length ? 'ok' : 'err');
  } }, 'Find') as HTMLButtonElement;
  const hrdLogHost = h('input', { value: lg.hrdLogHost ?? '', placeholder: '127.0.0.1' }) as HTMLInputElement;
  const hrdLogPort = h('input', { type: 'number', min: 1, max: 65535, value: lg.hrdLogPort ?? 3306 }) as HTMLInputElement;
  const hrdLogDb = h('input', { value: lg.hrdLogDb ?? '', placeholder: 'the HRD database', spellcheck: false }) as HTMLInputElement;
  const hrdLogUser = h('input', { value: lg.hrdLogUser ?? '', placeholder: 'MySQL user', autocomplete: 'off', spellcheck: false }) as HTMLInputElement;
  const hrdLogPass = h('input', { type: 'password', autocomplete: 'off', placeholder: lg.hasHrdLogPassword ? '•••••• (saved)' : 'MySQL password', value: '' }) as HTMLInputElement;
  const hrdLogTable = h('input', { value: lg.hrdLogTable ?? '', placeholder: 'found by itself (TABLE_HRD_CONTACTS_V01)', spellcheck: false }) as HTMLInputElement;
  const hrdLogLine = h('div', { class: 'hint' });
  const hrdLogTestBtn = h('button', { type: 'button', onclick: async () => {
    hrdLogTestBtn.disabled = true; hrdLogLine.textContent = 'Reading…';
    try {
      hrdLogLine.textContent = await api.hrdLogTest({
        kind: hrdLogKind.value as 'sqlite' | 'mysql', file: hrdLogFile.value.trim() || undefined, host: hrdLogHost.value.trim() || undefined,
        port: Number(hrdLogPort.value) || undefined, database: hrdLogDb.value.trim() || undefined, user: hrdLogUser.value.trim() || undefined,
        password: hrdLogPass.value || undefined, table: hrdLogTable.value.trim() || undefined,
      });
    } catch (e) { hrdLogLine.textContent = String((e as Error).message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''); }
    hrdLogTestBtn.disabled = false;
  } }, 'Test') as HTMLButtonElement;
  const sqliteOnly = [field('Logbook file', h('div', { class: 'row' }, hrdLogFile, hrdLogFindBtn), 'full', 'Empty: the newest one HRD has under %APPDATA%\\HRDLLC'), hrdLogFiles];
  const mysqlOnly = [field('MySQL server', hrdLogHost), field('Port', hrdLogPort), field('Database', hrdLogDb), field('User', hrdLogUser),
    field('Password', hrdLogPass, 'full', 'Stored encrypted on this computer. DigiStation only reads the log, never writes to it.')];
  const showHrdKind = () => { for (const e of sqliteOnly) e.hidden = hrdLogKind.value !== 'sqlite'; for (const e of mysqlOnly) e.hidden = hrdLogKind.value !== 'mysql'; };
  hrdLogKind.addEventListener('change', showHrdKind);
  showHrdKind();
  // the WSJT-X Logging options
  const opCall = h('input', { value: lg.operator ?? '', placeholder: 'only if not the station call', style: 'text-transform:uppercase', spellcheck: false }) as HTMLInputElement;
  const asRtty = h('input', { type: 'checkbox', checked: !!lg.modeAsRtty }) as HTMLInputElement;
  const dbCmt = h('input', { type: 'checkbox', checked: !!lg.dbToComments }) as HTMLInputElement;
  const clearDx = h('input', { type: 'checkbox', checked: !!lg.clearAfterLog }) as HTMLInputElement;
  const logSection = [
    h('div', { class: 'full section-title' }, 'Logging'),
    h('div', { class: 'full note' }, 'Every logged QSO goes to DigiStation/Logs/digistation.adi.'),
    h('label', { class: 'check full' }, autoLog, 'Log completed QSOs without asking (off: DigiStation asks you to log each QSO; with Auto CQ or Auto Call on, they are always logged)'),
    field('Op call', opCall, '', 'The operator, when it isn\'t the station call (club or contest station); goes in the log as OPERATOR'),
    h('div'),
    h('label', { class: 'check full' }, asRtty, 'Log FT8, FT4 and the other WSJT-X modes as RTTY (some contests want this)'),
    h('label', { class: 'check full' }, dbCmt, 'Put the dB reports in the comment ("Sent: -10 Rcvd: -12")'),
    h('label', { class: 'check full' }, clearDx, 'Clear the DX call and grid after logging'),
    h('div', { class: 'full section-title-sub' }, 'Logged contact ADIF broadcast'),
    h('label', { class: 'check full' }, hrdOn, 'Send each logged QSO as ADIF over UDP (HRD Logbook, N1MM, Log4OM … — WSJT-X\'s "secondary UDP server")'),
    field('Server name or IP address', hrdHost, '', '127.0.0.1 if the logbook runs on this computer'),
    field('Server port number', hrdPort, '', 'HRD Logbook: 2333'),
    h('div', { class: 'full note' },
      'In HRD Logbook: Tools → Configure → QSO Forwarding. Under UDP Receive, tick the boxes, set port 2333, pick your log as the Target Database and set My Station to Merged. ',
      'Use only one route into HRD: if WSJT-X or JTAlert also forwards to it, you will get duplicates.'),
    h('label', { class: 'check full' }, wrlOn, 'Also log to World Radio League'),
    field('WRL API key', h('div', { class: 'row' }, wrlKey, wrlTestBtn), 'full', 'In World Radio League: Integrations → Developer API → create a key. Stored encrypted on this computer.'),
    field('WRL logbook id (optional)', wrlBook, 'full', 'Empty: your default logbook. Needed only if you have several logbooks and none is the default.'),
    h('div', { class: 'full section-title-sub' }, 'HRD Logbook (worked before and confirmed, live)'),
    h('label', { class: 'check full' }, hrdLogOn, 'Read my HRD Logbook every 10 seconds, so the decode list knows a QSO made minutes ago. Confirmed = confirmed in LoTW.'),
    field('Where HRD keeps it', hrdLogKind, 'full'),
    ...sqliteOnly, ...mysqlOnly,
    field('Table (optional)', hrdLogTable),
    h('div', { class: 'full data-file' }, hrdLogTestBtn, hrdLogLine),
    h('div', { class: 'full section-title-sub' }, 'My log from LoTW (worked before and confirmed)'),
    h('label', { class: 'check full' }, lotwLogOn, 'Use my LoTW log for worked and confirmed in the decode list. The first download is the whole log and can take a long time; after that only what is new'),
    field('LoTW user name', lotwUser),
    field('LoTW password', lotwPass, '', 'Your LoTW website login. Stored encrypted on this computer; sent only to lotw.arrl.org.'),
    field('Check LoTW every (minutes)', lotwEvery, '', 'New QSOs and confirmations; 15 at least, to spare ARRL\'s server'),
    h('div', { class: 'full data-file' }, lotwLogBtn, lotwLogLine),
  ];

  // the mode scanner's AI: asked what a clip's signal is, only when the user clicks Ask in Clips…
  const ai = s.scanAi ?? { provider: 'off' as const };
  const aiProv = h('select', {},
    h('option', { value: 'off' }, 'Off (nothing is ever sent)'), h('option', { value: 'claude' }, 'Claude (Anthropic API)'),
    h('option', { value: 'openai' }, 'OpenAI-style chat API (ChatGPT, Gemini, a local model …)')) as HTMLSelectElement;
  aiProv.value = ai.provider;
  const aiModel = h('input', { value: ai.model ?? '', spellcheck: false }) as HTMLInputElement;
  const aiUrl = h('input', { value: ai.endpoint ?? '', placeholder: 'https://api.openai.com/v1', spellcheck: false }) as HTMLInputElement;
  const aiKey = h('input', { type: 'password', autocomplete: 'off', placeholder: ai.hasKey ? '•••••• (saved)' : 'your API key', value: '' }) as HTMLInputElement;
  const aiUrlField = field('API address', aiUrl, 'full', 'The base URL, without /chat/completions. ChatGPT: https://api.openai.com/v1 · Gemini: https://generativelanguage.googleapis.com/v1beta/openai · Ollama: http://localhost:11434/v1 · LM Studio: http://localhost:1234/v1');
  /** Shows the fields for the chosen AI service. */
  const aiShow = () => {
    const p = aiProv.value;
    aiUrlField.hidden = p !== 'openai';
    aiModel.placeholder = p === 'claude' ? 'claude-opus-5-5 (empty: this)' : 'e.g. the model name your service lists';
  };
  aiProv.onchange = aiShow; aiShow();
  const aiSection = [
    h('div', { class: 'full section-title' }, 'Mode scanner AI'),
    h('div', { class: 'full note' }, 'With Scan on in the keyboard screen, Clip saves a 6 s clip of a signal (WAV, a picture of it and what the scanner measured) in the data folder\'s "Scan clips" folder. In Clips…, Ask sends that one clip\'s picture and measurements to the AI set here and shows its answer. Nothing is sent unless you click Ask. The service may charge for each question, on your own account.'),
    field('AI', aiProv, 'full'),
    aiUrlField,
    field('Model', aiModel, 'full', 'It has to read pictures.'),
    field('API key', aiKey, 'full', 'From the service\'s own site (Claude: the Claude Console → API keys). A local model may need none. Stored encrypted on this computer.'),
  ];

  // Reporting: PSK Reporter and the WSJT-X UDP server (WSJT-X's Settings → Reporting)
  const rp = s.reporting ?? {};
  const pskOn = h('input', { type: 'checkbox', checked: !!rp.pskReporter }) as HTMLInputElement;
  const pskTcp = h('input', { type: 'checkbox', checked: !!rp.pskReporterTcp }) as HTMLInputElement;
  const pskAll = h('input', { type: 'checkbox', checked: rp.pskAllStations ?? true }) as HTMLInputElement;
  const udpOn = h('input', { type: 'checkbox', checked: !!rp.udpServer }) as HTMLInputElement;
  const udpHost = h('input', { value: rp.udpHost ?? '224.0.0.1', placeholder: '224.0.0.1', spellcheck: false }) as HTMLInputElement;
  const udpPort = h('input', { type: 'number', min: 1, max: 65535, value: rp.udpPort ?? 2237 }) as HTMLInputElement;
  const udpTtl = h('input', { type: 'number', min: 0, max: 255, value: rp.udpTtl ?? 1 }) as HTMLInputElement;
  const udpAccept = h('input', { type: 'checkbox', checked: rp.udpAccept ?? true }) as HTMLInputElement;
  const udpNotify = h('input', { type: 'checkbox', checked: !!rp.udpNotify }) as HTMLInputElement;
  const udpRestore = h('input', { type: 'checkbox', checked: !!rp.udpRestore }) as HTMLInputElement;
  const hlStyle = h('select', {},
    ...([['color', 'Text colour'], ['background', 'Background'], ['underline', 'Underline'], ['bold', 'Bold']] as const)
      .map(([v, t]) => h('option', { value: v, selected: (rp.highlightStyle ?? 'color') === v }, t))) as HTMLSelectElement;
  const ifBox = h('div', { class: 'full if-list' }, h('span', { class: 'note' }, 'Reading network interfaces…'));
  const ifChecks = new Map<string, HTMLInputElement>();
  void api.netInterfaces().then(list => {
    const names = [...new Set(list.map(i => i.name))];
    const chosen = new Set(rp.udpInterfaces ?? []);
    ifBox.replaceChildren(h('span', { class: 'note' }, 'Outgoing interfaces (multicast): '), ...names.map(n => {
      const cb = h('input', { type: 'checkbox', checked: chosen.has(n) }) as HTMLInputElement;
      ifChecks.set(n, cb);
      const a = list.filter(i => i.name === n).map(i => i.address).join(', ');
      return h('label', { class: 'check inline' }, cb, `${n} (${a})`);
    }), h('span', { class: 'note' }, ' — none ticked: this computer only (loopback).'));
  }).catch(() => ifBox.replaceChildren(h('span', { class: 'note' }, 'Network interfaces could not be read.')));
  const reportSection = [
    h('div', { class: 'full section-title' }, 'Reporting'),
    h('div', { class: 'full section-title-sub' }, 'Network services'),
    h('label', { class: 'check full' }, pskOn, 'Send the stations I decode to PSK Reporter (pskreporter.info) — needs your call and grid'),
    h('label', { class: 'check full' }, pskTcp, 'Use a TCP connection to PSK Reporter (instead of UDP)'),
    h('label', { class: 'check full' }, pskAll, 'Enable PSK Reporter band activity feedback: send every station I decode (off: only CQs and messages with a grid, as WSJT-X)'),
    field('Decoded text highlight style', hlStyle, '', 'How CQs and calls to you stand out in the decode list'),
    h('div'),
    h('div', { class: 'full section-title-sub' }, 'UDP server (WSJT-X protocol)'),
    h('label', { class: 'check full' }, udpOn, 'Send decodes, status and logged QSOs as WSJT-X does (JTAlert, GridTracker, HRD Logbook, N1MM …)'),
    field('UDP server', udpHost, '', '224.0.0.1 lets several programs listen; 127.0.0.1 for one program on this computer'),
    field('UDP server port number', udpPort, '', '2237, as WSJT-X'),
    field('Multicast TTL', udpTtl, '', '1 = this network only'),
    h('div'),
    ifBox,
    h('label', { class: 'check full' }, udpAccept, 'Accept UDP requests (reply to a station, halt TX, free text)'),
    h('label', { class: 'check full' }, udpNotify, 'Notify on accepted UDP request'),
    h('label', { class: 'check full' }, udpRestore, 'Accepted UDP request restores window'),
    h('div', { class: 'full note' }, 'Run only one program this way on the same port: if WSJT-X is open too, give one of them another port.'),
  ];

  // Web access (managed from the desktop app only)
  const w = s.web ?? { enabled: false, port: 8073, bindAll: false, username: '' };
  const webOn = h('input', { type: 'checkbox', checked: w.enabled }) as HTMLInputElement;
  const webPort = h('input', { type: 'number', min: 1024, max: 65535, value: w.port }) as HTMLInputElement;
  const webAll = h('input', { type: 'checkbox', checked: w.bindAll }) as HTMLInputElement;
  const webUser = h('input', { value: w.username, placeholder: s.mycall || 'callsign', style: 'text-transform:uppercase' }) as HTMLInputElement;
  const webPass = h('input', { type: 'password', autocomplete: 'new-password', placeholder: w.hasPassword ? '•••••• (saved — type to change)' : 'required to turn it on' }) as HTMLInputElement;
  const webCert = h('input', { value: w.certPath ?? '', placeholder: 'optional: certificate .pem' }) as HTMLInputElement;
  const webKey = h('input', { value: w.keyPath ?? '', placeholder: 'optional: private key .pem' }) as HTMLInputElement;
  const webStatus = info.webUrls.length
    ? h('div', { class: 'full note web-urls' }, 'Running at ', ...info.webUrls.flatMap((u, i) => [i ? ' · ' : '', h('code', {}, u)]))
    : info.webError ? h('div', { class: 'full note err-note' }, `Web interface not running: ${info.webError}`) : null;
  const remote = api.isWeb ? null : remoteSection(api, s);
  const webSection = api.isWeb
    ? [h('div', { class: 'full section-title' }, 'Web access'),
      h('div', { class: 'full row' }, h('span', { class: 'note' }, 'You are using the web interface. It is set up in the desktop app.'),
        h('button', { type: 'button', onclick: () => { location.href = '/logout'; } }, 'Sign out'))]
    : [h('div', { class: 'full section-title' }, 'Web access'),
      h('label', { class: 'check full' }, webOn, 'Use DigiStation from a web browser (phone, tablet, another PC)'),
      field('Port', webPort),
      h('label', { class: 'check' }, webAll, 'Listen on all network interfaces (otherwise this computer only)'),
      field('Callsign to sign in with', webUser),
      field('Password', webPass, '', 'Stored as a salted hash'),
      field('HTTPS certificate', webCert, '', 'Leave both empty for plain HTTP (fine on your own LAN or VPN)'),
      field('HTTPS key', webKey),
      webStatus];

  // Clock: NTP check, and the system time service set up from here
  const ck = s.clock ?? {};
  const clockOn = h('input', { type: 'checkbox', checked: ck.enabled !== false }) as HTMLInputElement;
  const ntpServer = h('input', { value: ck.server ?? 'pool.ntp.org', list: 'ntp-servers', spellcheck: false, autocapitalize: 'off' }) as HTMLInputElement;
  const ntpList = h('datalist', { id: 'ntp-servers' }, ...['pool.ntp.org', 'north-america.pool.ntp.org', 'europe.pool.ntp.org', 'time.nist.gov', 'time.google.com', 'time.cloudflare.com', 'time.windows.com']
    .map(v => h('option', { value: v })));
  const everyMin = h('select', {}, ...[[15, 'Every 15 minutes'], [60, 'Every hour'], [360, 'Every 6 hours'], [1440, 'Once a day']]
    .map(([v, l]) => h('option', { value: v, selected: (ck.everyMin ?? 60) === v }, String(l)))) as HTMLSelectElement;
  const clockLine = h('div', { class: 'full clock-line' }, 'Checking…');
  const sysLine = h('div', { class: 'full note' });
  const applyMsg = h('pre', { class: 'full note clock-msg', hidden: true });
  /** Shows how far the computer's clock is off. */
  const showClock = (c: ClockStatus) => {
    if (c.error) { clockLine.className = 'full clock-line bad'; clockLine.textContent = `${c.server}: ${c.error}`; }
    else if (c.offsetMs !== undefined) {
      const off = Math.abs(c.offsetMs), ok = off < 500;
      clockLine.className = `full clock-line ${ok ? 'ok' : off < 1000 ? 'warn' : 'bad'}`;
      clockLine.textContent = `This computer's clock is ${off < 10 ? 'right' : `${(off / 1000).toFixed(off < 1000 ? 3 : 1)} s ${c.offsetMs > 0 ? 'slow' : 'fast'}`} (${c.server}, round trip ${c.delayMs} ms, ${new Date(c.checked ?? Date.now()).toLocaleTimeString()})${ok ? '' : off < 1000 ? ' — close to the 1 s FT8 limit' : ' — too far off for FT8'}`;
    }
    sysLine.textContent = c.system + (c.applied ? ` · set up by DigiStation: ${c.applied}` : '');
    applyBtn.hidden = api.isWeb || c.service === 'container' || c.service === 'none';
  };
  const checkBtn = h('button', { type: 'button', class: 'ghost' }, 'Check now') as HTMLButtonElement;
  checkBtn.addEventListener('click', async () => {
    checkBtn.disabled = true; clockLine.textContent = 'Checking…';
    try { showClock(await api.clockCheck(ntpServer.value.trim())); } catch (e) { clockLine.textContent = (e as Error).message; }
    checkBtn.disabled = false;
  });
  const applyBtn = h('button', { type: 'button' }, 'Set the system clock and keep it synced') as HTMLButtonElement;
  applyBtn.addEventListener('click', async () => {
    applyBtn.disabled = true; applyMsg.hidden = false;
    applyMsg.textContent = 'Saving, then setting up the system time service — allow it when the computer asks for the administrator…';
    try {
      saveClock(); await api.saveSettings(s);
      const c = await api.clockApply();
      showClock(c);
      applyMsg.textContent = `Done: the system now syncs with ${ntpServer.value.trim()} ${everyMin.selectedOptions[0].textContent!.toLowerCase()}, even with DigiStation closed.`;
    } catch (e) { applyMsg.textContent = (e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''); }
    applyBtn.disabled = false;
  });
  const saveClock = () => { s.clock = { enabled: clockOn.checked, server: ntpServer.value.trim() || 'pool.ntp.org', everyMin: Number(everyMin.value) || 60 }; };
  api.clockStatus().then(c => { showClock(c); if (c.offsetMs === undefined && !c.error) checkBtn.click(); }).catch(() => {});
  const clockSection = [
    h('div', { class: 'full note' }, "FT8 and the other WSJT-X modes need this computer's clock within about one second of the stations you work."),
    clockLine,
    field('NTP server', h('div', { class: 'row' }, ntpServer, ntpList, checkBtn), '', 'pool.ntp.org picks servers near you'),
    field('How often', everyMin, '', 'How often DigiStation checks, and how often the system syncs once set up'),
    h('label', { class: 'check full' }, clockOn, 'Check the clock on this schedule and warn on the FT8 screen when it is a second or more off'),
    h('div', { class: 'full section-title-sub' }, 'System time service'),
    h('div', { class: 'full note' }, api.isWeb ? 'Set up from the DigiStation app on the station computer.'
      : "Sets up the computer's own time service (Windows Time, or systemd-timesyncd / chrony on Linux) with this server and interval, and sets the clock now. It keeps the clock right even with DigiStation closed. The computer asks for the administrator once."),
    sysLine,
    h('div', { class: 'full' }, applyBtn),
    applyMsg,
  ];

  // Settings in tabs; each section's first heading becomes the tab name (headings further down stay).
  const noTitle = (els: (Node | null)[]) => els.filter((e, i) => !(i === 0 && e instanceof HTMLElement && e.classList.contains('section-title')));
  // Modes: which show in the sidebar and the keyboard screen's mode list (all by default)
  const hiddenNow = new Set(s.hiddenModes ?? []);
  const modeChecks = new Map(MODE_FAMILIES.map(f => [f.id, h('input', { type: 'checkbox', checked: !hiddenNow.has(f.id) }) as HTMLInputElement]));
  const topNow = new Set(s.topModes ?? []);
  const topChecks = new Map(MODE_FAMILIES.map(f => [f.id, h('input', { type: 'checkbox', checked: topNow.has(f.id), title: `Keep ${f.name} at the top` }) as HTMLInputElement]));
  const modesSection: (HTMLElement | null)[] = [
    h('div', { class: 'full note' }, "Untick a mode to hide it from the sidebar and the keyboard screen's mode list; all are shown at first. A hidden mode still works from a macro, the DX cluster or a saved setting. Tick Top to keep a mode at the top: those come first, A to Z, then the rest, A to Z."),
    // A to Z down the first column, then the second
    h('div', { class: 'full', style: 'columns: 2; column-gap: 24px' }, ...MODE_FAMILIES.map(f => h('div', { style: 'display: flex; align-items: center; gap: 12px; margin: 0 0 8px; break-inside: avoid' },
      h('label', { class: 'check', style: 'flex: 1' }, modeChecks.get(f.id)!, f.name),
      h('label', { class: 'check note' }, topChecks.get(f.id)!, 'Top')))),
    h('div', { class: 'full row' },
      h('button', { type: 'button', onclick: () => { for (const c of modeChecks.values()) c.checked = true; } }, 'Show all'),
      h('button', { type: 'button', onclick: () => { for (const c of modeChecks.values()) c.checked = false; } }, 'Hide all')),
  ];
  const tabDefs: [string, string, (Node | null)[]][] = [
    ['general', 'General', [
      field('My callsign', mycall, '', 'Used for AGW and KISS connections, 7PLUS and the digital modes'),
      field('Country', country, '', 'Whose bands apply: the mode screens offer the frequencies it allows'),
      field('Theme', theme),
      field('Terminal font size', font),
      h('label', { class: 'check full' }, logs, 'Write a log file for every session'),
      h('label', { class: 'check full' }, updates, `Tell me when a new version is out (checks packet.na7kr.radio every 6 hours) · this is ${version || 'DigiStation'}`),
      field('Data folder', h('div', { class: 'row' }, dataDir,
        api.isWeb ? null : h('button', { type: 'button', onclick: async () => { const d = await api.chooseDataDir(); if (d) dataDir.value = d; } }, 'Change…'),
        h('button', { type: 'button', onclick: () => api.openFolder(api.isWeb ? 'downloads' : 'data') }, 'Open')), 'full',
        'Downloads, 7PLUS incoming/outgoing parts, mail and logs live here'),
      h('div', { class: 'full note' }, api.isWeb ? 'DigiStation · web interface' : `DigiStation ${version} · ${PLATFORM_NAMES[info.platform] ?? info.platform}`)]],
    ['7plus', '7PLUS · YAPP', [
      h('label', { class: 'check full' }, auto, 'Decode 7PLUS automatically and hide its code lines in the terminal'),
      h('label', { class: 'check full' }, yapp, 'Receive YAPP files automatically into Downloads (when the BBS sends one, e.g. FBB YD)'),
      field('7PLUS lines per part', lpp, '', '138 is the classic default (~10 KB)'),
      h('div'),
      field('Sending 7PLUS: text before each part', head, 'full', '%O file name · %N part file (NAME.P01) · %P part · %Q parts · %C my call'),
      field('Text after each part', foot, 'full'),
      field('Template', preset, 'full')]],
    ['digital', 'Digital modes', noTitle(digiSection)],
    ['modes', 'Modes', modesSection],
    ['radio', 'Radio', noTitle(rigSection)],
    ['logging', 'Logging', noTitle(logSection)],
    ['reporting', 'Reporting', noTitle(reportSection)],
    ['scanai', 'Mode scanner AI', noTitle(aiSection)],
    ['clock', 'Clock', clockSection],
    ['web', 'Web access', noTitle(webSection)],
    ...(remote ? [['remote', 'Remote access', remote.els] as [string, string, Node[]]] : []),
  ];
  const panes = new Map<string, HTMLElement>();
  const tabBtns = new Map<string, HTMLElement>();
  /** Shows one tab of Settings; it opens there next time. */
  const showTab = (id: string) => {
    for (const [k, p] of panes) p.hidden = k !== id;
    for (const [k, b] of tabBtns) { b.classList.toggle('sel', k === id); b.setAttribute('aria-selected', String(k === id)); }
    lastSettingsTab = id;
  };
  /** bring the tab holding this field forward (for a field that needs fixing on Save) */
  const showTabFor = (el: Element) => { for (const [k, p] of panes) if (p.contains(el)) showTab(k); };
  const tabBar = h('div', { class: 'tabs-bar', role: 'tablist', tabindex: -1 }, ...tabDefs.map(([id, label]) => {
    const b = h('button', { type: 'button', role: 'tab', class: 'tab-btn', onclick: () => showTab(id) }, label);
    tabBtns.set(id, b);
    return b;
  }));
  const paneEls = tabDefs.map(([id, , els]) => {
    const p = h('div', { class: 'body pane', role: 'tabpanel' }, ...els);
    panes.set(id, p);
    return p;
  });
  showTab(panes.has(lastSettingsTab) ? lastSettingsTab : 'general');

  const form = h('form', { method: 'dialog', class: 'settings-form' },
    h('h2', {}, 'Settings'),
    tabBar,
    ...paneEls,
    h('div', { class: 'actions' },
      h('button', { type: 'button', class: 'ghost', onclick: () => dlg.close() }, 'Cancel'),
      h('button', { type: 'submit', class: 'primary' }, 'Save')),
  );
  form.addEventListener('submit', async e => {
    e.preventDefault();
    s.mycall = mycall.value.trim().toUpperCase();
    s.country = country.value || undefined;
    const themeWas = s.theme;
    s.theme = theme.value as Settings['theme'];
    s.fontSize = Math.min(24, Math.max(10, Number(font.value) || 14));
    s.auto7plus = auto.checked;
    s.yappAuto = yapp.checked;
    s.logSessions = logs.checked;
    s.updateCheck = updates.checked;
    s.linesPerPart = Math.min(512, Math.max(10, Number(lpp.value) || 138));
    s.sevenPlusHead = head.value;
    s.sevenPlusFoot = foot.value;
    s.dataDir = dataDir.value;
    const hiddenModes = MODE_FAMILIES.filter(f => !modeChecks.get(f.id)!.checked).map(f => f.id);
    s.hiddenModes = hiddenModes.length ? hiddenModes : undefined;
    const topModes = MODE_FAMILIES.filter(f => topChecks.get(f.id)!.checked).map(f => f.id);
    s.topModes = topModes.length ? topModes : undefined;
    s.ft8 = {
      ...f8, inputLabel: audioIn.value || undefined, jt9Path: jt9Path.value.trim() || undefined, depth: Number(depth.value), saveWav: saveWav.checked,
      myGrid: myGrid.value.trim().toUpperCase() || undefined, distKm: distKm.checked, outputLabel: audioOut.value || undefined,
      stopCalls: limit(stopCalls, 10, 200), autoStopMin: limit(autoStop, 60, 720), autoLog: autoLog.checked,
      wsprDbm: Number(wsprDbm.value), wsprPct: Math.max(0, Math.min(100, Number(wsprPct.value) || 0)),
      b4Color: b4Color.value, lotw: lotwOn.checked, wantDxcc: wantDxcc.checked, wantState: wantState.checked, wantCounty: wantCounty.checked, wantPfx: wantPfx.checked,
      lotwDays: Math.max(1, Math.min(3650, Number(lotwDays.value) || 365)), dataAuto: dataAuto.checked,
    };
    saveClock();
    readRig();
    s.rig = { ...rs };
    if (swrSet.source !== 'off' || s.swr || cs.enabled) {
      s.swr = { source: swrSet.source, host: swrHost.value.trim() || undefined, port: Number(swrPort.value) || undefined,
        limit: swrLimit.value === '' ? undefined : Math.max(0, Number(swrLimit.value) || 0),
        stopAbove: swrStop.value === '' ? undefined : Math.max(0, Number(swrStop.value) || 0) };
    }
    if (alSound.checked || alLight.checked || s.swrAlarm) s.swrAlarm = readAlarm();
    if (csOn.checked || s.catShare) {
      s.catShare = { enabled: csOn.checked, device: csDevice.value.trim() || undefined, baud: Number(csBaud.value) || undefined,
        port: Number(csPort.value) || undefined, lan: csLan.checked, hrdOptional: csNoHrd.checked };
    }
    if (csOn.checked) {
      const taken = rs.kind === 'hamlib' && rs.hamlibStart && rs.device?.toUpperCase() === csDevice.value.trim().toUpperCase();
      if (!csDevice.value.trim() || taken) {
        toast(taken ? 'Radio control already uses that CAT port through rigctld: a port opens only once.' : 'Radio sharing needs the radio\'s CAT port.', 'err');
        showTabFor(csDevice); csDevice.focus(); return;
      }
    }
    s.logging = {
      hrd: hrdOn.checked, hrdHost: hrdHost.value.trim() || '127.0.0.1', hrdPort: Number(hrdPort.value) || 2333,
      wrl: wrlOn.checked, wrlKey: wrlKey.value.trim() || undefined, hasWrlKey: lg.hasWrlKey, wrlLogbookId: wrlBook.value.trim() || undefined,
      lotwLog: lotwLogOn.checked, lotwEveryMin: Math.max(15, Math.min(1440, Number(lotwEvery.value) || 30)), lotwUser: lotwUser.value.trim() || undefined, lotwPassword: lotwPass.value || undefined, hasLotwPassword: lg.hasLotwPassword,
      hrdLog: hrdLogOn.checked, hrdLogKind: hrdLogKind.value as 'sqlite' | 'mysql', hrdLogFile: hrdLogFile.value.trim() || undefined,
      hrdLogHost: hrdLogHost.value.trim() || undefined, hrdLogPort: Number(hrdLogPort.value) || undefined, hrdLogDb: hrdLogDb.value.trim() || undefined,
      hrdLogUser: hrdLogUser.value.trim() || undefined, hrdLogPassword: hrdLogPass.value || undefined, hasHrdLogPassword: lg.hasHrdLogPassword,
      hrdLogTable: hrdLogTable.value.trim() || undefined,
      operator: opCall.value.trim().toUpperCase() || undefined, modeAsRtty: asRtty.checked, dbToComments: dbCmt.checked, clearAfterLog: clearDx.checked,
    };
    s.scanAi = {
      provider: aiProv.value as AiSettings['provider'], model: aiModel.value.trim() || undefined,
      endpoint: aiUrl.value.trim() || undefined, key: aiKey.value.trim() || undefined, hasKey: ai.hasKey,
    };
    s.reporting = {
      pskReporter: pskOn.checked, pskReporterTcp: pskTcp.checked, pskAllStations: pskAll.checked,
      udpServer: udpOn.checked, udpHost: udpHost.value.trim() || '224.0.0.1', udpPort: Number(udpPort.value) || 2237,
      udpTtl: Math.max(0, Math.min(255, Number(udpTtl.value) || 0)),
      udpInterfaces: ifChecks.size ? [...ifChecks].filter(([, c]) => c.checked).map(([n]) => n) : (rp.udpInterfaces ?? []),
      udpAccept: udpAccept.checked, udpNotify: udpNotify.checked, udpRestore: udpRestore.checked,
      highlightStyle: hlStyle.value as HighlightStyle,
    };
    if (pskOn.checked && !(s.ft8?.myGrid)) { toast('PSK Reporter needs your grid (Digital modes → My grid).', 'err'); showTabFor(myGrid); myGrid.focus(); return; }
    if (remote) {
      const r = remote.read();
      if (typeof r === 'string') { toast(r, 'err'); showTab('remote'); return; }
      s.remote = r;
    }
    if (!api.isWeb) {
      if (webOn.checked && !w.hasPassword && !webPass.value) { toast('Set a password to turn on web access.', 'err'); showTabFor(webPass); webPass.focus(); return; }
      s.web = {
        enabled: webOn.checked, port: Number(webPort.value) || 8073, bindAll: webAll.checked,
        username: webUser.value.trim().toUpperCase(), newPassword: webPass.value || undefined,
        hasPassword: w.hasPassword, certPath: webCert.value.trim() || undefined, keyPath: webKey.value.trim() || undefined,
      };
    }
    settings = await api.saveSettings(s);
    // in a browser the theme comes with the stylesheet (the desktop app switches by itself)
    if (api.isWeb && settings.theme !== themeWas) {
      const css = document.querySelector<HTMLLinkElement>('link[rel=stylesheet][href*="styles.css"]');
      if (css) css.href = `styles.css?theme=${settings.theme}`;
    }
    saved(settings);
    dlg.close();
    toast('Settings saved', 'ok');
    if (!api.isWeb && settings.web?.enabled) {
      // the server restarts on save; report where it is (or why it isn't)
      setTimeout(async () => {
        const i = await api.appInfo();
        if (i.webUrls.length) toast(`Web interface: ${i.webUrls[i.webUrls.length - 1]}`, 'ok');
        else if (i.webError) toast(`Web interface not running: ${i.webError}`, 'err');
      }, 600);
    }
  });
  dlg.replaceChildren(form);
  if (remote) dlg.addEventListener('close', () => remote.closed(), { once: true });
  dlg.showModal();
}
