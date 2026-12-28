/**
 * File Name smoke.js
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
 * Purpose : The main path: connect, read and decode 7PLUS.
 *
 * End-to-end smoke test: runs the real app against the fake BBS in a throwaway
 * profile, reads a message carrying 7PLUS over Telnet and over AGW, and checks
 * the decoded files. Screenshots go to the folder given as the first argument.
 *
 *   npx electron scripts/smoke.js <screenshot-dir>
 */
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');

const shots = path.resolve(process.argv.find((a, i) => i > 1 && !a.startsWith('-') && !a.endsWith('smoke.js')) || os.tmpdir());
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pt-smoke-'));
const userData = path.join(tmp, 'userData');
const dataDir = path.join(tmp, 'data');
fs.mkdirSync(userData, { recursive: true });
app.setPath('userData', userData);
const WEB_PORT = 18080;
const RIG_PORT = 14532;
const salt = require('crypto').randomBytes(16);
fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({
  mycall: 'N0CALL', dataDir, theme: 'dark', fontSize: 14, auto7plus: true, linesPerPart: 138,
  sevenPlusHead: '', sevenPlusFoot: '', logSessions: true,
  ft8: { depth: 3, dialHz: 14_074_000, mode: 'FT8', saveWav: false, myGrid: 'CN84', txLevel: 0.05, stopCalls: 10, autoStopMin: 60 },
  rig: { kind: 'hamlib', host: '127.0.0.1', port: RIG_PORT, qsy: true },
  web: {
    enabled: true, port: WEB_PORT, bindAll: false, username: 'N0CALL',
    passwordSalt: salt.toString('hex'), passwordHash: require('crypto').scryptSync('test-pass-123', salt, 32).toString('hex'),
  },
  profiles: [
    { id: 't', name: 'N0BBS (telnet)', kind: 'telnet', host: '127.0.0.1', port: 2323, loginUser: 'N0CALL', loginPassPlain: 'secret', eol: 'CR', charset: 'latin1' },
    { id: 'a', name: 'N0BBS-1 via Direwolf', kind: 'agw', host: '127.0.0.1', port: 18000, target: 'N0BBS-1', radioPort: 0, eol: 'CR', charset: 'latin1' },
    { id: 'm', name: 'Monitor (Direwolf)', kind: 'monitor', host: '127.0.0.1', port: 18000, eol: 'CR', charset: 'latin1' },
    { id: 'k', name: 'N0BBS-1 via KISS', kind: 'kiss', kissLink: 'tcp', host: '127.0.0.1', port: 18001, target: 'N0BBS-1', via: 'N7DIG-2', eol: 'CR', charset: 'latin1' },
    { id: 'km', name: 'KISS monitor', kind: 'monitor', monitorVia: 'kiss', kissLink: 'tcp', host: '127.0.0.1', port: 18001, eol: 'CR', charset: 'latin1' },
  ],
}));

// The radio's audio input, for FT8: Chromium plays this WAV (4 FT8 stations, 15 s, looping) as the microphone.
app.commandLine.appendSwitch('use-fake-device-for-media-stream');
app.commandLine.appendSwitch('use-file-for-fake-audio-capture', path.join(__dirname, '..', 'test-fixtures', 'ft8-4signals.wav'));
app.commandLine.appendSwitch('mute-audio'); // transmit tests must not play FT8 through the speakers

// A fake Hamlib rigctld: the "radio" for transmit tests.
const rigLog = [];
let rigFreq = 14_074_000;
require('net').createServer(sock => {
  let buf = '';
  sock.on('data', d => {
    buf += d.toString();
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const c = buf.slice(0, i); buf = buf.slice(i + 1);
      rigLog.push({ c, at: Date.now() });
      if (c === 'f') sock.write(`${rigFreq}\n`);
      else if (c.startsWith('F ')) { rigFreq = Number(c.slice(2)); sock.write('RPRT 0\n'); }
      else if (c.startsWith('T ') || c.startsWith('M ')) sock.write('RPRT 0\n');
      else sock.write('RPRT -11\n');
    }
  });
  sock.on('error', () => {});
}).listen(RIG_PORT, '127.0.0.1');

const fake = require('./fake-bbs.js');
fake.startTelnet(2323);
fake.startAgw(18000);
fake.startKiss(18001);
process.env.DIGISTATION_NO_DOWNLOADS = '1';   // the FT8 screen would fetch the FCC's list
require('../dist/main/main.js');

const sleep = ms => new Promise(r => setTimeout(r, ms));
const fail = msg => { console.error('SMOKE FAIL:', msg); app.exit(1); };
// never hang: anything that throws ends the run
process.on('uncaughtException', e => fail(e.stack || String(e)));
setTimeout(() => fail('timed out'), 420_000).unref();
/** Asks again and again until `fn` gives something, or gives up. */
const waitFor = async (cond, ms = 20000) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(200)) if (await cond()) return true;
  return false;
};

app.whenReady().then(async () => {
  await sleep(1500);
  const win = BrowserWindow.getAllWindows()[0];
  const js = code => win.webContents.executeJavaScript(code);
  win.show();
  win.focus();
  const shot = async name => {
    // another window may have taken focus; make sure this one has painted its current state
    win.show(); win.focus(); win.webContents.invalidate();
    await sleep(250);
    try { fs.writeFileSync(path.join(shots, name), (await win.webContents.capturePage()).toPNG()); }
    catch (e) { console.log(`(screenshot ${name} skipped: ${e.message})`); }
  };
  const type = text => js(`(() => { const v = document.querySelector('.view.active'); const t = v.querySelector('textarea'); t.value = ${JSON.stringify(text)}; v.querySelector('.inputbar .primary').click(); })()`);
  const termText = () => js(`document.querySelector('.view.active .term').innerText`);

  await shot('01-welcome.png');

  // Telnet
  await js(`document.querySelectorAll('.profile')[0].click()`);
  await sleep(1500);
  let t = await termText();
  if (!t.includes('de N0BBS>')) return fail('telnet login/prompt not seen:\n' + t);
  await type('R 1');
  const dl = path.join(dataDir, 'Downloads', fake.FILE_NAME);
  await waitFor(() => fs.existsSync(dl));
  await sleep(500);
  t = await termText();
  if (t.includes('go_7+')) return fail('7PLUS code lines leaked into the terminal');
  if (!fs.existsSync(dl)) return fail('telnet: decoded file missing. Terminal:\n' + t);
  if (!fs.readFileSync(dl).equals(fake.FILE)) return fail('telnet: decoded file differs');
  console.log('telnet OK — decoded', fake.FILE_NAME);

  // Upload: Send 7PLUS with the file dialog stubbed out.
  const up = path.join(tmp, 'upload test.bin');
  const upData = require('crypto').randomBytes(15000);
  fs.writeFileSync(up, upData);
  require('electron').dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [up] });
  await js(`[...document.querySelectorAll('.view.active .toolbar button')].find(b => b.textContent.includes('Send 7PLUS')).click()`);
  await sleep(800);
  const formState = await js(`(() => { const d = document.querySelector('#send-dialog'); return { open: d.open, file: d.querySelector('.row .note').textContent, preview: d.querySelector('.send-preview').textContent }; })()`);
  if (!formState.open || !formState.file.includes('upload test.bin') || !formState.preview.startsWith('SP N0CALL\n7+ upload test.bin 1/')) {
    return fail('send form not filled as expected: ' + JSON.stringify(formState));
  }
  await shot('06-send-form.png');
  await js(`document.querySelector('#send-dialog button[type=submit]').click()`);
  const sha = require('crypto').createHash('sha256').update(upData).digest('hex').slice(0, 16);
  if (!(await waitFor(async () => (await termText()).includes(`Upload OK: upload test.bin 15000 bytes sha ${sha}`)))) {
    return fail('upload: BBS did not confirm\n' + (await termText()).slice(-1500));
  }
  console.log('upload OK — BBS decoded our 7PLUS, sha', sha);
  const saved = JSON.parse(fs.readFileSync(path.join(userData, 'settings.json'), 'utf8'));
  if (!saved.recentSends || saved.recentSends[0].to !== 'N0CALL') return fail('send destination not remembered: ' + JSON.stringify(saved.recentSends));
  console.log('recent destination saved:', saved.recentSends[0].type, saved.recentSends[0].to);

  // The same file in 5 parts, two at a time: it waits for Continue. Then parts 1-2 now and 3-5 as a second send.
  const uploads = async () => (await termText()).split(`Upload OK: upload test.bin 15000 bytes sha ${sha}`).length - 1;
  const openSend = async (parts, pause) => {
    await js(`[...document.querySelectorAll('.view.active .toolbar button')].find(b => b.textContent.includes('Send 7PLUS')).click()`);
    await sleep(800);
    return js(`(() => {
      const d = document.querySelector('#send-dialog');
      const set = (name, v) => { const i = [...d.querySelectorAll('label')].find(l => l.firstChild.textContent === name).querySelector('input'); i.value = v; i.dispatchEvent(new Event('input')); };
      set('Lines per part', '60'); set('Pause after', ${JSON.stringify(pause)});
      set('Send parts', '9'); const refused = d.querySelector('button[type=submit]').disabled;
      set('Send parts', ${JSON.stringify(parts)});
      return { refused, ok: !d.querySelector('button[type=submit]').disabled, preview: d.querySelector('.send-preview').textContent };
    })()`);
  };
  const submitSend = () => js(`document.querySelector('#send-dialog button[type=submit]').click()`);
  const barText = () => js(`(() => { const b = document.querySelector('.view.active .sendbar'); return b.classList.contains('show') ? b.innerText : ''; })()`);
  const goOn = () => js(`[...document.querySelectorAll('.view.active .sendbar button')].find(b => b.textContent === 'Continue').click()`);
  let form = await openSend('', '2');
  if (!form.refused || !form.ok) return fail('send form: part 9 of 5 must be refused, all parts accepted: ' + JSON.stringify(form));
  await shot('06-send-form-parts.png');
  await submitSend();
  for (const next of ['next 3-4', 'next 5']) {
    if (!(await waitFor(async () => (await barText()).includes(next)))) return fail(`pause: the bar does not say "${next}": ` + await barText());
    await sleep(1200);   // the bar of the last part would have gone by now
    if (!(await barText()).includes('Continue')) return fail('pause: the Continue button went away');
    if (next === 'next 3-4') await shot('06-send-paused.png');
    if (await uploads() !== 1) return fail('pause: the BBS has the whole file already');
    await goOn();
  }
  if (!(await waitFor(async () => await uploads() === 2))) return fail('pause: BBS did not confirm\n' + (await termText()).slice(-1500));
  form = await openSend('1-2', '');
  await submitSend();
  if (!(await waitFor(async () => (await termText()).includes('parts 1-2 of 5 sent')))) return fail('parts 1-2 not sent\n' + (await termText()).slice(-1500));
  if (await uploads() !== 2) return fail('parts 1-2: more was sent');
  form = await openSend('3-', '');
  if (!form.preview.includes('upload test.bin 3/5')) return fail('parts 3-5: preview is ' + form.preview);
  await submitSend();
  if (!(await waitFor(async () => await uploads() === 3))) return fail('parts 3-5: BBS did not confirm\n' + (await termText()).slice(-1500));
  console.log('parts OK — two at a time with Continue, and 1-2 and 3-5 as two sends');

  // Repair loop: damaged file -> error report sent from the card -> BBS answers with a .cor -> decoded.
  await type('R 2');
  const hasReportBtn = () => js(`[...document.querySelectorAll('.transfer button')].some(b => b.textContent === 'Send report…')`);
  if (!(await waitFor(hasReportBtn))) return fail('repair: no "Send report…" button on the damaged transfer\n' + (await termText()).slice(-800));
  await js(`[...document.querySelectorAll('.transfer button')].find(b => b.textContent === 'Send report…').click()`);
  await sleep(800);
  const rep = await js(`(() => { const d = document.querySelector('#send-dialog'); return { open: d.open, title: d.querySelector('h2').textContent, preview: d.querySelector('.send-preview').textContent }; })()`);
  if (!rep.open || !/\.err$/i.test(rep.title)) return fail('repair: report send form not shown: ' + JSON.stringify(rep));
  await js(`(() => { const d = document.querySelector('#send-dialog'); const to = d.querySelector('.dest input'); to.value = 'N0BBS'; to.dispatchEvent(new Event('input')); d.querySelector('button[type=submit]').click(); })()`);
  const dl3 = path.join(dataDir, 'Downloads', fake.FILE2_NAME);
  if (!(await waitFor(() => fs.existsSync(dl3)))) return fail('repair: correction not applied\n' + (await termText()).slice(-1500));
  if (!fs.readFileSync(dl3).equals(fake.FILE2)) return fail('repair: repaired file differs');
  console.log('repair OK — error report sent, correction applied,', fake.FILE2_NAME, 'decoded');
  await shot('07-repaired.png');
  await shot('02-telnet-7plus.png');

  // AGW
  await js(`document.querySelectorAll('.profile')[1].click()`);
  await sleep(1500);
  t = await termText();
  if (!/CONNECTED With Station N0BBS-1/.test(t)) return fail('agw: no connect\n' + t);
  // The download was deleted, so reading the file again decodes it again.
  fs.rmSync(dl);
  await type('R 1');
  const dl2 = dl;
  await waitFor(() => fs.existsSync(dl2));
  await sleep(500);
  if (!fs.existsSync(dl2) || !fs.readFileSync(dl2).equals(fake.FILE)) return fail('agw: decoded file missing or differs\n' + (await termText()));
  if ((await termText()).includes('missing part')) return fail('agw: spurious "missing part" after re-receiving a file');
  console.log('agw OK — decoded again as', path.basename(dl2));
  await shot('03-agw-7plus.png');

  // Settings and connection dialogs render
  await js(`document.querySelector('#open-settings').click()`);
  await sleep(400);
  await shot('04-settings.png');
  await js(`document.querySelector('#settings-dialog').close(); document.querySelector('#add-conn').click()`);
  await sleep(400);
  await shot('05-new-connection.png');
  await js(`document.querySelector('#conn-dialog').close()`);

  // Disconnect
  await type('B');
  await sleep(800);
  const dot = await js(`document.querySelector('.tab.active .status-dot').className`);
  if (!dot.includes('closed')) return fail('agw: did not show closed after B, dot=' + dot);

  // KISS: a monitor and a connected session sharing one KISS TCP connection.
  await js(`document.querySelectorAll('.profile')[4].click()`);
  await sleep(500);
  await js(`document.querySelectorAll('.profile')[3].click()`);
  if (!(await waitFor(async () => /CONNECTED to N0BBS-1/.test(await termText()) && (await termText()).includes('de N0BBS>'), 15000))) {
    return fail('kiss: no connect\n' + (await termText()));
  }
  // Still in Downloads this time: the repeat is read in full and ignored, no duplicate.
  await type('R 1');
  if (!(await waitFor(async () => (await termText()).includes('already decoded earlier, ignored'), 60000))) return fail('kiss: 7PLUS parts not read\n' + (await termText()).slice(-1500));
  const dupes = fs.readdirSync(path.join(dataDir, 'Downloads')).filter(f => f.startsWith(fake.FILE_NAME.replace('.jpg', ' (')));
  if (dupes.length) return fail('kiss: repeat was decoded as a duplicate: ' + dupes.join(', '));
  const listed = await js(`[...document.querySelectorAll('.transfer .fname')].filter(e => e.textContent === ${JSON.stringify(fake.FILE_NAME)}).length`);
  if (listed !== 1) return fail('kiss: repeat changed the transfer list, entries=' + listed);
  // ✕ takes it off the list
  await js(`[...document.querySelectorAll('.transfer')].find(li => li.querySelector('.fname').textContent === ${JSON.stringify(fake.FILE_NAME)}).querySelector('.remove').click()`);
  if (!(await waitFor(async () => (await js(`[...document.querySelectorAll('.transfer .fname')].some(e => e.textContent === ${JSON.stringify(fake.FILE_NAME)})`)) === false, 5000))) return fail('kiss: ✕ did not remove the transfer');
  console.log('kiss OK — AX.25 via KISS, 7PLUS repeat read and ignored; ✕ removes from the list');
  await shot('08-kiss.png');
  await type('B');
  if (!(await waitFor(async () => (await js(`document.querySelector('.tab.active .status-dot').className`)).includes('closed'), 15000))) {
    return fail('kiss: did not close after B\n' + (await termText()).slice(-600));
  }
  // the monitor tab saw the beacon and the connected-mode traffic
  const mon = await js(`[...document.querySelectorAll('.view')].find(v => v.querySelector('.toolbar .title').textContent.includes('KISS monitor')).querySelector('.term').innerText`);
  if (!mon.includes('N0BBS-1>BEACON <UI C pid=F0>: N0BBS-1 test BBS on KISS') || !/N0BBS-1>N0CALL,N7DIG-2\* <I C R\d S\d pid=F0>/.test(mon)) {
    return fail('kiss monitor: expected frames missing\n' + mon.slice(-1200));
  }
  console.log('kiss monitor OK — beacon and I-frames shown');

  // ---------------- web interface
  const base = `http://127.0.0.1:${WEB_PORT}`;
  const r0 = await fetch(base + '/', { redirect: 'manual' });
  if (r0.status !== 303 || r0.headers.get('location') !== '/login') return fail('web: / without login should redirect, got ' + r0.status);
  const login = (user, pass) => fetch(base + '/login', {
    method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ user, pass }).toString(),
  });
  if ((await login('N0CALL', 'wrong')).status !== 401) return fail('web: wrong password accepted');
  const ok = await login('n0call', 'test-pass-123');
  const cookie = (ok.headers.get('set-cookie') || '').split(';')[0];
  if (ok.status !== 303 || !cookie.startsWith('pt_session=')) return fail('web: login failed ' + ok.status);
  const page = await (await fetch(base + '/', { headers: { cookie } })).text();
  if (!page.includes('web-api.js') || !page.includes(`connect-src 'self' ws://127.0.0.1:${WEB_PORT}`)) return fail('web: index not rewritten');
  const outside = await fetch(base + '/download?path=' + encodeURIComponent(path.join(userData, 'settings.json')), { headers: { cookie } });
  if (outside.status !== 404) return fail('web: served a file outside the data folder');
  const inside = await fetch(base + '/download?path=' + encodeURIComponent(dl), { headers: { cookie } });
  if (inside.status !== 200 || !Buffer.from(await inside.arrayBuffer()).equals(fake.FILE)) return fail('web: download of a decoded file failed');
  const { WebSocket } = require('ws');
  const wsTry = headers => new Promise(res => {
    const w = new WebSocket(`ws://127.0.0.1:${WEB_PORT}/ws`, { headers });
    w.on('open', () => { w.close(); res('open'); });
    w.on('error', () => res('refused'));
    w.on('unexpected-response', () => res('refused'));
  });
  if (await wsTry({}) !== 'refused') return fail('web: WebSocket without login accepted');
  if (await wsTry({ cookie, origin: 'http://evil.example' }) !== 'refused') return fail('web: cross-site WebSocket accepted');
  if (await wsTry({ cookie, origin: base }) !== 'open') return fail('web: WebSocket with login refused');
  console.log('web server OK — login, redirects, path checks, WebSocket origin checks');

  // The web UI in a browser window: same sessions, and typing there drives the shared session.
  const { session: esession } = require('electron');
  const ws2 = esession.fromPartition('web-test');
  await ws2.cookies.set({ url: base, name: 'pt_session', value: cookie.split('=')[1] });
  const bw = new BrowserWindow({ width: 900, height: 700, webPreferences: { session: ws2 } });
  await bw.loadURL(base + '/');
  const bjs = code => bw.webContents.executeJavaScript(code);
  if (!(await waitFor(async () => (await bjs(`document.querySelectorAll('.tab').length`)) === (await js(`document.querySelectorAll('.tab').length`)), 10000))) {
    return fail('web UI: tabs differ from the desktop');
  }
  const telnetTab = `[...document.querySelectorAll('.tab')].find(t => t.textContent.includes('N0BBS (telnet)'))`;
  await bjs(`${telnetTab}.click()`);
  await sleep(300);
  const replayed = await bjs(`document.querySelector('.view.active .term').innerText`);
  if (!replayed.includes('Upload OK: upload test.bin')) return fail('web UI: session history not replayed\n' + replayed.slice(-500));
  await bjs(`(() => { const v = document.querySelector('.view.active'); v.querySelector('textarea').value = 'L'; v.querySelector('.inputbar .primary').click(); })()`);
  await js(`${telnetTab}.click()`);
  if (!(await waitFor(async () => (await termText()).includes('Station Photo 2026.jpg 7PLUS'), 8000))) return fail('web UI: command typed in the browser did not reach the shared session');
  try { fs.writeFileSync(path.join(shots, '09-web.png'), (await bw.webContents.capturePage()).toPNG()); } catch { /* optional */ }
  // a 7PLUS file from the browser, with a pause: the file box is answered here, the rest is the real page
  await bjs(`(() => {
    HTMLInputElement.prototype.click = function () { const d = new DataTransfer(); d.items.add(new File([new Uint8Array(15000).fill(65)], 'web.bin')); this.files = d.files; this.dispatchEvent(new Event('change')); };
    [...document.querySelectorAll('.view.active .toolbar button')].find(b => b.textContent.includes('Send 7PLUS')).click();
  })()`);
  if (!(await waitFor(() => bjs(`(document.querySelector('#send-dialog .row .note')?.textContent ?? '').includes('web.bin')`), 8000))) return fail('web UI: file not taken by the send form');
  await bjs(`(() => {
    const d = document.querySelector('#send-dialog');
    for (const [name, v] of [['Lines per part', '60'], ['Pause after', '3'], ['Send parts', '']]) { const i = [...d.querySelectorAll('label')].find(l => l.firstChild.textContent === name).querySelector('input'); i.value = v; i.dispatchEvent(new Event('input')); }
    d.querySelector('button[type=submit]').click();
  })()`);
  if (!(await waitFor(() => bjs(`document.querySelector('.view.active .sendbar').innerText.includes('next 4-5')`)))) return fail('web UI: no pause after 3 parts');
  // on a phone the bar must be readable: inside the window, its text on three lines at most
  bw.setSize(390, 800);
  await sleep(400);
  const bar = await bjs(`(() => { const b = document.querySelector('.view.active .sendbar'), r = b.getBoundingClientRect(), t = b.querySelector('span'); return { left: r.left, right: r.right, wide: innerWidth, lines: Math.round(t.getBoundingClientRect().height / parseFloat(getComputedStyle(t).lineHeight) * 10) / 10 || t.getClientRects().length, text: t.getBoundingClientRect().width }; })()`);
  try { fs.writeFileSync(path.join(shots, '10-web-phone-paused.png'), (await bw.webContents.capturePage()).toPNG()); } catch { /* optional */ }
  if (bar.left < 0 || bar.right > bar.wide || bar.text < 120 || bar.lines > 3) return fail('web UI: the pause bar does not fit on a phone: ' + JSON.stringify(bar));
  bw.setSize(1200, 800);
  await bjs(`[...document.querySelectorAll('.view.active .sendbar button')].find(b => b.textContent === 'Continue').click()`);
  if (!(await waitFor(async () => (await termText()).includes('Upload OK: web.bin 15000 bytes')))) return fail('web UI: the file did not arrive after Continue');
  console.log('web send OK — a file from the browser, paused after 3 parts, then Continue');
  bw.setSize(390, 800);
  await sleep(400);
  try { fs.writeFileSync(path.join(shots, '10-web-phone.png'), (await bw.webContents.capturePage()).toPNG()); } catch { /* optional */ }
  bw.destroy();
  for (let i = 0; i < 5; i++) await login('N0CALL', 'nope');
  if ((await login('n0call', 'test-pass-123')).status !== 429) return fail('web: no lockout after repeated wrong passwords');
  console.log('web UI OK — shared sessions, history replay, browser input reaches the session, lockout');

  // ---------------- FT8: audio capture -> slot recording -> jt9 -> screen
  const jt9 = require('../dist/main/ft8.js').findJt9();
  if (!jt9) {
    console.log('ft8 SKIPPED — WSJT-X (jt9) not installed');
  } else {
    await js(`document.querySelector('#open-ft8').click()`);
    await sleep(500);
    // warm up the audio window, then start right on a UTC slot boundary so the looping
    // test recording lines up with the slots like a real band would
    await js(`window.packet.audioDevices()`);
    const toBoundary = 15000 - (Date.now() % 15000);
    await sleep(toBoundary < 1500 ? toBoundary + 15000 - 300 : toBoundary - 300);
    await js(`[...document.querySelectorAll('.ft8-bar button')].find(b => b.textContent === 'Start').click()`);
    const want = ['CQ DX K1ABC FN42', 'W9XYZ G4ABC IO91', 'CQ NA7KR CN84', 'NA7KR W9XYZ EN37'];
    const rowsText = () => js(`[...document.querySelectorAll('.ft8-row .msg')].map(e => e.textContent)`);
    if (!(await waitFor(async () => (await rowsText()).length >= 4, 50000))) {
      const st = await js(`document.querySelector('.ft8-status').textContent`);
      return fail('ft8: no decodes from the audio input. Status: ' + st + ' rows: ' + JSON.stringify(await rowsText()));
    }
    const rows = await rowsText();
    for (const m of want) if (!rows.includes(m)) return fail('ft8: missing decode ' + m + ' in ' + JSON.stringify(rows));
    const level = await js(`document.querySelector('.lvl-text').textContent`);
    const cq = await js(`document.querySelectorAll('.ft8-row.cq').length`);
    const me = await js(`document.querySelectorAll('.ft8-row.me').length`);
    console.log(`ft8 OK — ${rows.length} decodes from the audio input (level ${level}), CQ rows ${cq}, rows for me ${me}`);
    await shot('11-ft8.png');
    const all = fs.readdirSync(path.join(dataDir, 'FT8')).filter(f => f.startsWith('ALL '));
    if (!all.length) return fail('ft8: no ALL.TXT log written');

    // ---- transmit: the radio is a fake rigctld; double-click a CQ and watch PTT and timing
    if (!(await waitFor(async () => (await js(`document.querySelector('.tx-rig').textContent`)).includes('14.074'), 8000))) {
      return fail('ft8 tx: dial frequency not read from the radio: ' + await js(`document.querySelector('.tx-rig').textContent`));
    }
    // band change moves the radio
    await js(`(() => { const b = document.querySelector('.ft8-view.active select.freq-sel'); b.value = '7074000 USB'; b.dispatchEvent(new Event('change')); })()`);
    if (!(await waitFor(() => rigFreq === 7_074_000, 5000))) return fail('ft8 tx: radio not moved to 7.074 MHz');
    await js(`(() => { const b = document.querySelector('.ft8-view.active select.freq-sel'); b.value = '14074000 USB'; b.dispatchEvent(new Event('change')); })()`);
    // wait for a fresh decode of K1ABC's CQ and answer it right away, as an operator would
    const before = rigLog.length;
    if (!(await waitFor(async () => (await js(`(() => { const r = [...document.querySelectorAll('.ft8-row')].reverse().find(r => r.textContent.includes('CQ DX K1ABC FN42')); return r ? (r.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })), true) : false; })()`)), 30000))) {
      return fail('ft8 tx: no CQ to answer');
    }
    const armedAt = Date.now();
    const st = await js(`window.packet.ft8TxState()`);
    if (!st.enabled || st.dxCall !== 'K1ABC' || st.msgs[st.next] !== 'K1ABC N0CALL CN84') return fail('ft8 tx: not armed to call K1ABC: ' + JSON.stringify(st));
    const keyed = () => rigLog.slice(before).filter(e => e.c.startsWith('T '));
    // the next slot of the right parity can be up to 30 s away
    if (!(await waitFor(() => keyed().some(e => e.c === 'T 1'), 45000))) return fail('ft8 tx: PTT never keyed');
    const on = keyed().find(e => e.c === 'T 1').at;
    // Key at the slot start, or straight away if we answered after our slot had begun
    // (a slow decoder can deliver the CQ a second or two into the next slot).
    const due = Math.max(on - (on % 15000), armedAt);
    if (on - due > 300) return fail(`ft8 tx: keyed ${on - due} ms late (${on % 15000} ms into the slot)`);
    const banner = await js(`document.querySelector('.tx-banner').textContent`);
    if (!banner.includes('K1ABC N0CALL CN84')) return fail('ft8 tx: no TX banner: ' + banner);
    await shot('12-ft8-tx.png');
    if (!(await waitFor(() => keyed().some(e => e.c === 'T 0'), 20000))) return fail('ft8 tx: PTT never released');
    const offAt = keyed().find(e => e.c === 'T 0').at;
    const secs = (offAt - on) / 1000;
    if (secs < 12 || secs > 14.5) return fail(`ft8 tx: keyed for ${secs.toFixed(1)} s (FT8 is 12.6 s of audio)`);
    console.log(`ft8 tx OK — called K1ABC: PTT on ${on % 15000} ms into the slot for ${secs.toFixed(1)} s; dial read and set via Hamlib`);
    await js(`[...document.querySelectorAll('.tx-buttons button')].find(b => b.textContent === 'Halt TX').click()`);

    // Auto CQ arms a CQ; turning it off stops it
    await js(`(() => { const c = [...document.querySelectorAll('.tx-auto label')].find(l => l.textContent.includes('Auto CQ')).querySelector('input'); c.checked = true; c.dispatchEvent(new Event('change')); })()`);
    if (!(await waitFor(async () => { const s = await js(`window.packet.ft8TxState()`); return s.autoCq && s.enabled && s.next === 5; }, 5000))) return fail('auto cq: not armed');
    await shot('13-auto.png');
    await js(`(() => { const c = [...document.querySelectorAll('.tx-auto label')].find(l => l.textContent.includes('Auto CQ')).querySelector('input'); c.checked = false; c.dispatchEvent(new Event('change')); })()`);
    if (!(await waitFor(async () => { const s = await js(`window.packet.ft8TxState()`); return !s.autoCq && !s.enabled; }, 5000))) return fail('auto cq: did not stop');
    // the options dialog opens and saves
    await js(`[...document.querySelectorAll('.tx-auto button')][0].click()`);
    await sleep(500);
    await shot('15-auto-options.png');
    await js(`(() => { const d = document.querySelector('#auto-dialog'); d.querySelector('select').value = 'DX'; d.querySelector('button[type=submit]').click(); })()`);
    if (!(await waitFor(async () => (await js(`window.packet.ft8TxState()`)).msgs[5] === 'CQ DX N0CALL CN84', 5000))) return fail('auto options: CQ DX not applied');
    console.log('auto OK — Auto CQ arms and stops, options dialog saves (Tx6 now CQ DX)');

    // mode picker: WSPR shows WSPR bands and the beacon panel; FST4 is receive-only; Q65 offers periods and submodes
    const pickMode = m => js(`(() => { const m = document.querySelector('.ft8-bar select'); m.value = '${m}'; m.dispatchEvent(new Event('change')); })()`);
    await pickMode('WSPR');
    if (!(await waitFor(async () => (await js(`window.packet.ft8Status()`)).mode === 'WSPR', 5000))) return fail('modes: WSPR not selected');
    const w = await js(`({ dial: document.querySelector('.dial').textContent, cls: document.querySelector('.ft8-tx').className, tab: document.querySelector('.tab.active').textContent })`);
    if (!w.dial.startsWith('14.0956') || !w.cls.includes('wspr') || w.cls.includes('no-tx') || !w.tab.includes('WSPR')) return fail('modes: WSPR screen wrong ' + JSON.stringify(w));
    await pickMode('FST4');
    await sleep(400);
    if (!(await js(`document.querySelector('.ft8-tx').classList.contains('no-tx')`))) return fail('modes: FST4 should be receive-only');
    // JT65: Tx4 becomes RRR
    await pickMode('JT65');
    if (!(await waitFor(async () => (await js(`window.packet.ft8TxState()`)).msgs[3].endsWith(' RRR'), 5000))) return fail('modes: JT65 Tx4 not RRR');
    await js(`(() => { const m = document.querySelector('.ft8-bar select'); m.value = 'Q65'; m.dispatchEvent(new Event('change')); })()`);
    await sleep(400);
    const q = await js(`[...document.querySelectorAll('.ft8-bar select')].map(s => s.style.display === 'none' ? null : [...s.options].map(o => o.textContent).join(','))`);
    if (!q[1]?.includes('30 s') || !q[1]?.includes('5 min') || !q[2]?.includes('Sub E')) return fail('modes: Q65 period/submode pickers wrong ' + JSON.stringify(q));
    await shot('14-q65.png');
    await js(`(() => { const m = document.querySelector('.ft8-bar select'); m.value = 'FT8'; m.dispatchEvent(new Event('change')); })()`);
    console.log('modes OK — WSPR beacon panel and dial, FST4 receive-only, JT65 RRR, Q65 periods and submodes');
    await js(`[...document.querySelectorAll('.ft8-bar button')].find(b => b.textContent === 'Stop').click()`);
  }
  const logs = fs.readdirSync(path.join(dataDir, 'Logs'));
  if (!logs.length) return fail('no session logs written');
  console.log('logs:', logs.join(', '));
  console.log('SMOKE OK');
  app.exit(0);
}).catch(e => fail(e.stack || String(e)));
