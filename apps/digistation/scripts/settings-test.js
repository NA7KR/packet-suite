/**
 * File Name settings-test.js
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
 * Part of : Scripts – Tests in the real app
 * Purpose : The Settings window: every option can be reached and is saved.
 *
 * Sets every option on its page by its name, saves, and looks where each one ended up in what the window hands over
 * (it goes no further: no radio, server or download is started). Then: saving without a change changes nothing, the
 * search, a number out of range, and the layout on a low screen and a phone, dark and light.
 * A new option in Settings belongs in the list below. Run: npx electron scripts/settings-test.js [folder for screenshots]
 */
const { app, BrowserWindow, ipcMain, nativeTheme } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');

const shots = process.argv.find((a, i) => i > 1 && !a.startsWith('-') && !a.endsWith('settings-test.js'));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-settings-'));
const userData = path.join(tmp, 'userData');
fs.mkdirSync(userData, { recursive: true });
app.setPath('userData', userData);
// a window behind another one would run its timers once a second
for (const s of ['disable-backgrounding-occluded-windows', 'disable-renderer-backgrounding', 'disable-background-timer-throttling']) app.commandLine.appendSwitch(s);
fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({
  mycall: 'N0CALL', dataDir: path.join(tmp, 'data'), theme: 'dark', fontSize: 14, auto7plus: true, linesPerPart: 138, sevenPlusHead: '', sevenPlusFoot: '',
  logSessions: true, updateCheck: false, clock: { enabled: false }, profiles: [], ft8: { depth: 3, dialHz: 14_074_000, mode: 'FT8', saveWav: false, myGrid: 'CN84', txLevel: 0.05 },
}));
const sleep = ms => new Promise(r => setTimeout(r, ms));
let at = 'start';
const fail = m => { console.error(`SETTINGS FAIL (${at}): ${m}`); app.exit(1); };
process.on('unhandledRejection', e => fail(e.stack || e));
setTimeout(() => fail('timed out'), 240_000).unref();
const is = (what, got, want) => { if (JSON.stringify(got) !== JSON.stringify(want)) throw new Error(`${what}: ${JSON.stringify(got)}, not ${JSON.stringify(want)}`); console.log('ok  ' + what); };

const CLICK = {};   // a button instead of a value
const net = Object.keys(os.networkInterfaces())[0];
/** [page, name of the option (its start), value, where it is saved, what is saved if not the value] */
const ALL = [
  ['General', 'My callsign', 'w1aw', 'mycall', 'W1AW'], ['General', 'My grid', 'fn31', 'ft8.myGrid', 'FN31'], ['General', 'Country', 'GB', 'country'],
  ['General', 'Theme', 'light', 'theme'], ['General', 'Terminal font size', 17, 'fontSize'],
  ['General', 'Write a log file', false, 'logSessions'], ['General', 'Tell me when a new version', true, 'updateCheck'],
  ['Radio', 'Radio audio input', 'Radio in', 'ft8.inputLabel'], ['Radio', 'Radio audio output', 'Radio out', 'ft8.outputLabel'],
  ['Radio', 'Hamlib', CLICK, 'rig.kind', 'hamlib'], ['Radio', 'Start rigctld', true, 'rig.hamlibStart'], ['Radio', 'Radio model', '1 Dummy', 'rig.model', 1],
  ['Radio', 'CAT port', 'COM7', 'rig.device'], ['Radio', 'Baud', 19200, 'rig.baud'], ['Radio', 'PTT', 'RTS', 'rig.pttType'], ['Radio', 'PTT port', 'COM8', 'rig.pttDevice'],
  ['Radio', 'rigctld program', '/x/rigctld', 'rig.rigctldPath'], ['Radio', 'Serve HRD', true, 'rig.hrdBridge'], ['Radio', 'HRD port', 2005, 'rig.hrdBridgePort'],
  ['Radio', 'Transmit mode', 'USB', 'rig.mode'], ['Radio', 'Split', 'fake', 'rig.split'], ['Radio', 'Change the radio', false, 'rig.qsy'],
  ['Radio', 'Share the radio with HRD', true, 'catShare.enabled'], ['Radio', 'CAT port', 'COM3', 'catShare.device', 'COM3', 1], ['Radio', 'Baud', 38400, 'catShare.baud', 38400, 1],
  ['Radio', 'Port for HRD', 2002, 'catShare.port'], ['Radio', 'Let other computers', true, 'catShare.lan'], ['Radio', "I don't always run HRD", true, 'catShare.hrdOptional'],
  ['Radio', 'Another rigctld', CLICK, 'swr.source', 'net'], ['Radio', 'rigctld host', '10.0.0.2', 'swr.host'], ['Radio', 'rigctld port', 4600, 'swr.port'],
  ['Radio', 'Warn above SWR', 2, 'swr.limit'], ['Radio', 'Stop transmitting above', 4, 'swr.stopAbove'],
  ['Radio', 'Sound an alarm', true, 'swrAlarm.sound'], ['Radio', 'Alarm sound card', 'Speaker', 'swrAlarm.device'], ['Radio', 'Alarm sound', 'siren', 'swrAlarm.tone', 'siren', 1], ['Radio', 'Volume', 33, 'swrAlarm.volume'],
  ['Radio', 'Light up an', true, 'swrAlarm.light'], ['Radio', 'Colour', '#00ff00', 'swrAlarm.color'], ['Radio', 'Flashing', 'slow', 'swrAlarm.flash'], ['Radio', "Light's own sound", 3, 'swrAlarm.tune'], ['Radio', "Light's volume", 12, 'swrAlarm.lightVolume'],
  ['Clock', 'Check the clock', true, 'clock.enabled'], ['Clock', 'NTP server', 'time.nist.gov', 'clock.server'], ['Clock', 'How often', 360, 'clock.everyMin'],
  ['Modes', 'Olivia', false, 'hiddenModes', ['olivia']], ['Modes', 'Top', true, 'topModes', ['contestia']],
  ['FT8 and WSPR', 'Decode depth', 2, 'ft8.depth'], ['FT8 and WSPR', 'WSJT-X decoder', '/w/jt9', 'ft8.jt9Path'], ['FT8 and WSPR', 'Keep a WAV', true, 'ft8.saveWav'],
  ['FT8 and WSPR', 'Stop after calls', 7, 'ft8.stopCalls'], ['FT8 and WSPR', 'Auto: stop after minutes', 33, 'ft8.autoStopMin'], ['FT8 and WSPR', 'WSPR power', 23, 'ft8.wsprDbm'], ['FT8 and WSPR', 'WSPR transmit %', 35, 'ft8.wsprPct'],
  ['Decode list', 'Decoded text highlight', 'bold', 'reporting.highlightStyle'], ['Decode list', 'Colour of ✓', '#112233', 'ft8.b4Color'], ['Decode list', 'Show distances in km', true, 'ft8.distKm'],
  ['Decode list', 'A new DXCC', false, 'ft8.wantDxcc'], ['Decode list', 'A new US state', true, 'ft8.wantState'], ['Decode list', 'A new US county', true, 'ft8.wantCounty'], ['Decode list', 'A new WPX', true, 'ft8.wantPfx'],
  ['Decode list', 'Uploaded in the last', 100, 'ft8.lotwDays'], ['Decode list', 'Mark LoTW users', false, 'ft8.lotw'], ['Decode list', 'Download these by themselves', false, 'ft8.dataAuto'],
  ['Mode scanner AI', 'AI service', 'openai', 'scanAi.provider'], ['Mode scanner AI', 'API address', 'http://localhost:1234/v1', 'scanAi.endpoint'], ['Mode scanner AI', 'Model', 'm1', 'scanAi.model'], ['Mode scanner AI', 'API key', 'example-key-1', 'scanAi.key'],
  ['Logging', 'Log completed QSOs', true, 'ft8.autoLog'], ['Logging', 'Clear the DX call', true, 'logging.clearAfterLog'], ['Logging', 'Put the dB', true, 'logging.dbToComments'], ['Logging', 'Operator', 'K1ABC', 'logging.operator'], ['Logging', 'Log FT8, FT4', true, 'logging.modeAsRtty'],
  ['Logging', 'Send each logged QSO', true, 'logging.hrd'], ['Logging', 'Server name', '10.1.1.1', 'logging.hrdHost'], ['Logging', 'Server port', 2444, 'logging.hrdPort'],
  ['Logging', 'Log to World Radio League', true, 'logging.wrl'], ['Logging', 'API key', 'example-key-2', 'logging.wrlKey'], ['Logging', 'Logbook id', 'book7', 'logging.wrlLogbookId'],
  ['Logging', 'Read my HRD Logbook', true, 'logging.hrdLog'], ['Logging', 'Logbook file', '/h/log.db', 'logging.hrdLogFile'], ['Logging', 'Where HRD keeps it', 'mysql', 'logging.hrdLogKind'], ['Logging', 'MySQL server', '10.1.1.2', 'logging.hrdLogHost'],
  ['Logging', 'Port', 3307, 'logging.hrdLogPort'], ['Logging', 'Database', 'hrd', 'logging.hrdLogDb'], ['Logging', 'User', 'someone', 'logging.hrdLogUser'], ['Logging', 'Password', 'example-pass-1', 'logging.hrdLogPassword'], ['Logging', 'Table', 'T1', 'logging.hrdLogTable'],
  ['Logging', 'Use my LoTW log', true, 'logging.lotwLog'], ['Logging', 'LoTW user name', 'w1aw', 'logging.lotwUser'], ['Logging', 'LoTW password', 'example-pass-2', 'logging.lotwPassword'], ['Logging', 'Check LoTW every', 45, 'logging.lotwEveryMin'],
  ['Reporting', 'Send the stations I decode', true, 'reporting.pskReporter'], ['Reporting', 'Send every station', false, 'reporting.pskAllStations'], ['Reporting', 'Use a TCP connection', true, 'reporting.pskReporterTcp'],
  ['Reporting', 'Send decodes, status', true, 'reporting.udpServer'], ['Reporting', 'UDP server address', '127.0.0.1', 'reporting.udpHost'], ['Reporting', 'UDP server port', 2238, 'reporting.udpPort'], ['Reporting', 'Notify on', true, 'reporting.udpNotify'],
  ['Reporting', 'Accepted UDP request', true, 'reporting.udpRestore'], ['Reporting', 'Accept UDP requests', false, 'reporting.udpAccept'], ['Reporting', 'Multicast TTL', 3, 'reporting.udpTtl'], ['Reporting', `${net} (`, true, 'reporting.udpInterfaces', [net]],
  ['7PLUS and YAPP', 'Decode 7PLUS', false, 'auto7plus'], ['7PLUS and YAPP', 'Receive YAPP', false, 'yappAuto'], ['7PLUS and YAPP', 'Lines per part', 77, 'linesPerPart'],
  ['7PLUS and YAPP', 'Text before', 'SP W1AW\n%O', 'sevenPlusHead'], ['7PLUS and YAPP', 'Text after', '/EX', 'sevenPlusFoot'],
  ['Web access', 'Use DigiStation from a web', true, 'web.enabled'], ['Web access', 'Port', 8099, 'web.port'], ['Web access', 'Listen on all', true, 'web.bindAll'], ['Web access', 'Callsign to sign in', 'W1AW', 'web.username'], ['Web access', 'Password', 'example-pass-3', 'web.newPassword'],
  ['Web access', 'HTTPS certificate', '/c.pem', 'web.certPath'], ['Web access', 'HTTPS key', '/k.pem', 'web.keyPath'],
  ['Remote access', 'Use this DigiStation from away', true, 'remote.enabled'], ['Remote access', 'They may change', true, 'remote.control'], ['Remote access', 'They may also transmit', true, 'remote.transmit'], ['Remote access', 'Callsign to sign in', 'W1AW-2', 'remote.name'], ['Remote access', 'Password', 'example-pass-4', 'remote.newPassword'],
];
/** the other ways to control the radio, one after the other */
const RADIOS = [
  [['Radio', 'Hamlib', CLICK, 'rig.kind', 'hamlib'], ['Radio', 'Start rigctld', false, 'rig.hamlibStart'], ['Radio', 'rigctld host', '10.0.0.4', 'rig.host'], ['Radio', 'rigctld port', 4533, 'rig.port']],
  [['Radio', 'Ham Radio Deluxe', CLICK, 'rig.kind', 'hrd'], ['Radio', 'HRD host', '10.0.0.3', 'rig.host'], ['Radio', 'HRD port', 7810, 'rig.port']],
  [['Radio', 'Radio sharing', CLICK, 'rig.kind', 'share'], ['Radio', 'Split', 'rig', 'rig.split']],
  [['Radio', 'VOX (no CAT)', CLICK, 'rig.kind', 'vox']],
];

require('../dist/main/main.js');
app.whenReady().then(async () => {
  let saved = null;
  ipcMain.removeHandler('settings:save');
  ipcMain.handle('settings:save', (_e, s) => {
    saved = s;
    const back = JSON.parse(JSON.stringify(s));   // as the app: a password doesn't come back
    for (const k of ['web', 'remote']) if (back[k]?.newPassword) { delete back[k].newPassword; back[k].hasPassword = true; }
    ipcMain.removeHandler('settings:get');        // Settings reads them again when it opens
    ipcMain.handle('settings:get', () => back);
    return back;
  });
  let win;
  for (let i = 0; i < 300 && !win; i++) {
    await sleep(100);
    for (const w of BrowserWindow.getAllWindows()) if (await w.webContents.executeJavaScript("document.querySelector('#mycall')?.textContent === 'N0CALL'").catch(() => false)) win = w;
  }
  if (!win) throw new Error('no window');
  win.webContents.setBackgroundThrottling(false);
  const js = code => win.webContents.executeJavaScript(`(async () => { const w = ms => new Promise(r => setTimeout(r, ms)), d = document.querySelector('#settings-dialog'), page = () => d.querySelector('.pane:not([hidden])'); ${code} })()`);
  await js('window.confirm = () => true');
  const open = () => js("document.querySelector('#open-settings').click(); for (let i = 0; i < 200 && !d.querySelector('.tab-btn')?.checkVisibility() && !d.querySelector('.set-pick')?.checkVisibility(); i++) await w(50); await w(300);");
  const press = () => js("document.querySelector('#toasts').replaceChildren(); d.querySelector('button[type=submit]').click(); for (let i = 0; i < 30 && d.open; i++) await w(50); return d.open ? document.querySelector('#toasts').textContent || 'open' : '';");
  const save = async () => { saved = null; const r = await press(); if (r) throw new Error('not saved: ' + r); return saved; };
  const shot = async (name, rect) => { if (!shots) return; await sleep(200); fs.mkdirSync(shots, { recursive: true }); fs.writeFileSync(path.join(shots, name + '.png'), (await win.webContents.capturePage(rect)).toPNG()); };
  /** Sets one option as a person would: only what is in sight, after unfolding, can be set. */
  const set = async ([p, name, value, , , nth = 0]) => {
    at = `${p}: ${name}`;
    const r = await js(`[...d.querySelectorAll('.tab-btn')].find(b => b.textContent === ${JSON.stringify(p)}).click();
      const v = ${JSON.stringify(value)}, name = ${JSON.stringify(name)};
      if (${value === CLICK}) { [...page().querySelectorAll('.kinds button')].find(b => b.textContent === name).click(); await w(100); return ''; }
      for (const x of page().querySelectorAll('details')) x.open = true;
      let e; for (let i = 0; i < 100 && !e; i++) { e = [...page().querySelectorAll('label')].filter(l => l.textContent.startsWith(name))[${nth}]?.querySelector('input, select, textarea'); if (!e) await w(50); }
      if (!e) return 'not found';
      if (!e.checkVisibility()) return 'not in sight';
      if (e.type === 'checkbox') { if (e.checked !== v) e.click(); return e.checked === v ? '' : 'not switched'; }
      if (e.tagName === 'SELECT' && ![...e.options].some(o => o.value === String(v))) e.append(new Option(v, v));
      e.value = v; e.dispatchEvent(new Event('change', { bubbles: true })); return e.value === String(v) ? '' : 'value refused';`);
    if (r) throw new Error(r);
  };
  const check = (list, s) => { for (const [p, name, value, where, want = value] of list) {
    const got = where.split('.').reduce((o, k) => o?.[k], s);
    if (JSON.stringify(got) !== JSON.stringify(want)) throw new Error(`${p}: ${name} is saved as ${where} = ${JSON.stringify(got)}, not ${JSON.stringify(want)}`);
  } };

  await open();
  await shot('general');
  const warned = () => js("return !![...d.querySelectorAll('.err-note')].find(e => e.textContent.startsWith('Without HTTPS'))?.checkVisibility()");
  await set(['Web access', 'Use DigiStation from a web', true]);
  const warn = [await warned()];
  for (const o of [['Listen on all', true], ['HTTPS certificate', '/c.pem'], ['HTTPS key', '/k.pem'], ['HTTPS key', ''], ['Listen on all', false]]) {
    await set(['Web access', ...o]); warn.push(await warned());
    if (o[1] === true) await shot('web-warning');
  }
  is('open to the network without HTTPS: a warning', warn, [false, true, true, false, true, false]);
  for (const o of ALL) await set(o);
  at = 'saving all';
  const first = await save();
  check(ALL, first);
  console.log(`ok  all ${ALL.length} options are saved`);
  at = 'saving again';
  await open();
  const again = await save();
  // a password or key typed once is not sent again
  for (const s of [first, again]) {
    s.web.hasPassword = s.remote.hasPassword = true;
    for (const [o, k] of [[s.web, 'newPassword'], [s.remote, 'newPassword'], [s.logging, 'wrlKey'], [s.logging, 'lotwPassword'], [s.logging, 'hrdLogPassword'], [s.scanAi, 'key']]) delete o[k];
  }
  is('saved again without a change: the same', again, first);
  for (const list of RADIOS) { await open(); for (const o of list) await set(o); check(list, await save()); }
  console.log('ok  the other ways to control the radio');

  at = 'template';
  await open();
  await set(['7PLUS and YAPP', 'Template', 'bull']);
  is('a 7PLUS template fills in the texts', (s => [s.sevenPlusHead, s.sevenPlusFoot])(await save()), ['SB 7PLUS @ WW\n%O %P/%Q\n', '/EX\n']);

  at = 'search';
  await open();
  await set(['Logging', 'Log to World Radio League', false]);
  await js("for (const x of d.querySelectorAll('details')) x.open = false;");
  const search = q => js(`const s = d.querySelector('.set-search'); s.value = ${JSON.stringify(q)}; s.dispatchEvent(new Event('input')); await w(100);
    return [...d.querySelectorAll('.set-row')].filter(r => r.checkVisibility()).map(r => r.querySelector('.set-name').textContent);`);
  is('search: an option folded away', await search('jt9'), ['WSJT-X decoder (jt9)']);
  const id = await search('several logbooks');
  is('search: an option switched off comes with its switch', id, ['Log to World Radio League', 'Logbook id']);
  await search('sound card'); await shot('search');
  is('search: nothing found', [await search('qqq'), await js("return d.querySelector('.set-nothing').textContent")], [[], 'Nothing found for “qqq”.']);
  await js("d.querySelector('.set-search').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))");
  is('search ended: the page as before', await js("return [d.open, d.querySelectorAll('.pane:not([hidden])').length, page().querySelector('h3').textContent, d.querySelectorAll('.miss').length, d.querySelectorAll('details[open]').length]"), [true, 1, 'Logging', 0, 0]);

  at = 'a number out of range';
  await set(['Logging', 'Check LoTW every', 5]);
  await set(['Logging', 'Use my LoTW log', false]);
  await js("[...d.querySelectorAll('.tab-btn')][0].click()");
  is('a number out of range, switched off and on another page: not saved', await press(), 'open');
  is('… but shown', await js("return [page().querySelector('h3').textContent, document.activeElement.checkVisibility(), document.activeElement.value]"), ['Logging', true, '5']);
  await js('d.close()');

  for (const theme of ['dark', 'light']) {
    nativeTheme.themeSource = theme;
    for (const [n, x, y] of [['desktop', 1200, 800], ['low', 1024, 600], ['phone', 375, 812], ['phone-sideways', 812, 375]]) {
      at = `${n}, ${theme}`;
      win.setContentSize(Math.max(x, 500), y);
      win.webContents.enableDeviceEmulation({ screenPosition: 'desktop', screenSize: { width: x, height: y }, viewSize: { width: x, height: y }, deviceScaleFactor: 1, viewPosition: { x: 0, y: 0 }, scale: 1 });
      await sleep(300);
      await open();
      const bad = await js(`const bad = [], pick = d.querySelector('.set-pick'), names = [...pick.options].map(o => o.value);
        for (const id of names) { pick.value = id; pick.dispatchEvent(new Event('change')); await w(20); const b = d.querySelector('.set-pages').getBoundingClientRect();
          for (const e of page().querySelectorAll('*')) { const r = e.getBoundingClientRect(); if (r.width && (r.right > b.right + 1 || r.left < b.left - 1)) { bad.push(id + ': ' + (e.textContent || e.tagName).slice(0, 40)); break; } }
          if (b.height < 150) bad.push(id + ': only ' + b.height + ' px to scroll in'); }
        const s = d.querySelector('button[type=submit]').getBoundingClientRect(); if (s.bottom > innerHeight || s.right > innerWidth || d.scrollHeight > d.clientHeight) bad.push('Save is out of sight');
        if (names.length !== 12) bad.push(names.length + ' pages'); pick.value = 'radio'; pick.dispatchEvent(new Event('change')); return bad;`);
      is(`${at}: all pages fit`, bad, []);
      await shot(`${n}-${theme}`, { x: 0, y: 0, width: x, height: y });
      await js('d.close()');
    }
  }
  console.log('SETTINGS OK');
  app.exit(0);
}).catch(e => fail(e.stack || e));
