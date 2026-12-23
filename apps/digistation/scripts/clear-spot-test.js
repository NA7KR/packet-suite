/**
 * File Name clear-spot-test.js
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
/*
 * Part of : Scripts – Tests in the real app
 * Purpose : The Find clear button on the FT8 screen.
 *
 * Finding a clear spot to transmit on, in the app's window and in the web interface: a made-up band goes through the
 * real receive engine (noise, FT8 signals and a carrier nobody decodes), and the button has to move TX Hz to its gap,
 * then stay there. Also the option in the Auto dialog, and where the button is switched off or away. Nothing is keyed.
 * Run: npx electron scripts/clear-spot-test.js [folder for screenshots]
 */
const { app, BrowserWindow, session } = require('electron');
const crypto = require('crypto');
const { EventEmitter } = require('events');
const fs = require('fs');
const os = require('os');
const path = require('path');

const shots = process.argv.find((a, i) => i > 1 && !a.startsWith('-') && !a.endsWith('clear-spot-test.js'));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-clear-'));
const userData = path.join(tmp, 'userData'), file = path.join(userData, 'settings.json');
fs.mkdirSync(userData, { recursive: true });
app.setPath('userData', userData);
const PORT = 18093, base = `http://127.0.0.1:${PORT}`;
const pass = crypto.randomBytes(12).toString('hex'), salt = crypto.randomBytes(16);
fs.writeFileSync(file, JSON.stringify({
  mycall: 'N0CALL', dataDir: path.join(tmp, 'data'), theme: 'dark', fontSize: 14, auto7plus: true, linesPerPart: 138,
  sevenPlusHead: '', sevenPlusFoot: '', logSessions: false, updateCheck: false, profiles: [],
  ft8: { depth: 3, dialHz: 14074000, mode: 'FT8', saveWav: false, myGrid: 'CN84', dataAuto: false }, rig: { kind: 'vox' },
  web: { enabled: true, port: PORT, bindAll: false, username: 'N0CALL', passwordSalt: salt.toString('hex'), passwordHash: crypto.scryptSync(pass, salt, 32).toString('hex') },
}));
process.env.DIGISTATION_NO_DOWNLOADS = '1';
const { Core } = require('../dist/main/core.js');
const { ft8Wave } = require('../dist/main/ft8tx.js');
let core = null;
Core.prototype.on = function (...a) { core = this; return EventEmitter.prototype.on.apply(this, a); };
require('../dist/main/main.js');

const sleep = ms => new Promise(r => setTimeout(r, ms));
/** Asks again and again until `fn` gives something, or gives up. */
async function waitFor(fn, ms = 40000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { try { const v = await fn(); if (v) return v; } catch { /* not yet */ } await sleep(100); }
  return null;
}
const fail = m => { console.error('CLEAR SPOT FAIL: ' + m); app.exit(1); };
/** Compares, and ends the test when they differ. */
const is = (what, got, want) => { if (JSON.stringify(got) !== JSON.stringify(want)) throw new Error(`${what}: ${JSON.stringify(got)}, not ${JSON.stringify(want)}`); console.log(`ok  ${what}`); };

const RATE = 12000, P = 15000;
// the band: stations in the even and the odd periods, one of them on our 1500 Hz, and a carrier nobody decodes
const EVEN = [[420, 'CQ W1AW FN31'], [760, 'K1ABC G0ABC IO91'], [1490, 'CQ K1ABC FN42'], [2450, 'W1AW DL1ABC -12']];
const ODD = [[600, 'G0ABC K1ABC R-07'], [1010, 'CQ VK2ABC QF56'], [1240, 'CQ ZL1ABC RF73'], [2560, 'DL1ABC W1AW R-05']];
const CARRIER = 1800; // so the widest gap is from here to 2450 Hz

/** One period of that band, 12 kHz. */
function sound(list) {
  const out = new Float64Array(RATE * 15);
  for (let i = 0; i < out.length; i++) out[i] = (Math.random() + Math.random() + Math.random() - 1.5) * 500 + 60 * Math.sin(2 * Math.PI * CARRIER * i / RATE);
  list.forEach(([hz], k) => ft8Wave(Array.from({ length: 79 }, (_, i) => (i * 5 + k * 3) % 8), hz, RATE, 500).forEach((v, i) => { if (i + 6000 < out.length) out[i + 6000] += v; }));
  return Int16Array.from(out);
}

app.whenReady().then(async () => {
  const w = await waitFor(() => BrowserWindow.getAllWindows().find(x => x.isVisible()));
  w.setContentSize(1280, 860);
  const run = win => code => win.webContents.executeJavaScript(code);
  const shot = async (win, name) => { if (!shots) return; win.moveTop(); win.focus(); win.webContents.invalidate(); await sleep(700); await win.webContents.capturePage(); await sleep(300); /* a covered window gives an old picture */ fs.mkdirSync(shots, { recursive: true }); fs.writeFileSync(path.join(shots, name + '.png'), (await win.webContents.capturePage()).toPNG()); };
  const js = run(w);
  await waitFor(() => js(`!!document.querySelector('#open-settings')?.onclick && !!document.querySelector('#open-ft8')`));
  // a clock of our own, so that a minute of band goes through the engine at once; no decoder is needed
  let clock = Math.floor(Date.now() / (2 * P)) * 2 * P - 4 * P;
  const T0 = clock, bands = [sound(EVEN), sound(ODD)];
  core.ft8.now = core.tx.now = () => clock;
  core.ft8.o.jt9 = () => 'made up';
  Object.assign(core.tx.d, { ft8code: () => 'made up', jt9: () => 'made up' });
  core.ft8.decodeSlot = async slot => { core.ft8.emit('decodes', ((slot / P) % 2 ? ODD : EVEN).map(([freq, msg]) => ({ slot, utc: new Date(slot).toISOString().slice(11, 19).replace(/:/g, ''), snr: -8, dt: 0.1, freq, msg, mode: 'FT8', doubtful: false })), core.ft8.dialHz); return []; };
  let keyed = 0;
  core.tx.d.play = async () => { keyed++; };
  await js(`document.querySelector('#open-ft8').click()`);
  const btn = `document.querySelector('.ft8-view .tx-clear')`, hz = `document.querySelector('.ft8-view .tx-row input').value`;
  await waitFor(() => js(`!!${btn} && ${hz} === '1500'`));
  const said = `[...document.querySelectorAll('#toasts .toast')].map(t => t.textContent).at(-1) ?? ''`;
  const press = async (j, what) => { await j(`document.querySelectorAll('#toasts .toast').forEach(t => t.remove()); ${btn}.click()`); return waitFor(async () => { const t = await j(said); return what.test(t) && t; }, 8000); };

  is('nothing received yet: says so', !!await press(js, /Not enough received/), true);
  core.ft8.start();
  clearInterval(core.ft8.timer); // our clock drives it
  for (let n = 0; n < 4; n++) for (let i = 0; i + 2000 <= RATE * 15; i += 2000) {
    clock = T0 + n * P + ((i + 2000) * 1000) / RATE;
    core.ft8.push(bands[n % 2].subarray(i, i + 2000), clock);
    core.ft8.tick();
    if (i % 24000 === 0) await sleep(5);
  }
  await waitFor(() => js(`document.querySelectorAll('.ft8-view .ft8-row').length >= 16`));
  clock += 100;
  const text = await press(js, /TX is now on/);
  const f = Number(await js(hz));
  is('moves to the widest gap, right of the carrier', [f > 2000 && f < 2250, text?.startsWith(`Clear spot found: TX is now on ${f} Hz`)], [true, true]);
  is('the spot is marked on the waterfall', await js(`(() => { const m = document.querySelector('.wf-clear'), b = m.getBoundingClientRect(), t = document.querySelector('.wf-tx').getBoundingClientRect(); return !m.hidden && b.width > 5 && Math.abs(b.left - t.left) < 3; })()`), true);
  await js(`${btn}.scrollIntoView({ block: 'end' })`);
  await shot(w, 'clear-spot');
  is('again: stays', !!await press(js, /already clear/) && Number(await js(hz)), f);

  // where it makes no sense
  core.ft8Tx({ a: 'call', decode: { slot: T0 + 3 * P, utc: '', snr: -8, dt: 0, freq: 1010, msg: 'CQ VK2ABC QF56', mode: 'FT8', doubtful: false } });
  is('switched off in a QSO', !!await waitFor(() => js(`${btn}.disabled`), 5000), true);
  core.ft8Tx({ a: 'halt' });
  core.ft8Tx({ a: 'role', role: 'hound' });
  is('not there for a Hound', !!await waitFor(() => js(`getComputedStyle(${btn}).display === 'none'`), 5000), true);
  core.ft8Tx({ a: 'role', role: 'normal' });
  is('there again', !!await waitFor(() => js(`getComputedStyle(${btn}).display !== 'none' && !${btn}.disabled`), 5000), true);

  // the option: off at first, kept, and then a CQ starts on a clear spot
  const opt = `[...document.querySelectorAll('#auto-dialog label.check')].find(l => l.textContent.includes('Find a clear TX spot')).querySelector('input')`;
  const auto = () => js(`[...document.querySelectorAll('.ft8-view .tx-auto button')].find(b => b.textContent.includes('Auto')).click()`).then(() => waitFor(() => js(`!!document.querySelector('#auto-dialog[open]')`)));
  await auto();
  is('the option is off at first', await js(`${opt}.checked`), false);
  await js(`${opt}.checked = true`);
  await shot(w, 'clear-spot-option');
  await js(`document.querySelector('#auto-dialog button[type=submit]').click()`);
  is('the option is kept', !!await waitFor(() => JSON.parse(fs.readFileSync(file, 'utf8')).ft8.auto?.clearSpot === true, 8000), true);
  core.ft8Tx({ a: 'set', p: { txFreq: 1500, parity: 0 } });
  core.tx.stop(); // no timer: the CQ is made ready, not sent
  core.ft8Tx({ a: 'cq' });
  is('Call CQ starts on the clear spot', [core.tx.state().txFreq, core.tx.state().enabled], [f, true]);
  core.ft8Tx({ a: 'halt' });

  // the web interface, also as small as a phone
  let r = await fetch(base + '/login', { method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ user: 'N0CALL', pass }).toString() });
  const [name, value] = (r.headers.get('set-cookie') || '').split(';')[0].split('=');
  const ses = session.fromPartition('clear-spot');
  await ses.cookies.set({ url: base, name, value });
  const web = new BrowserWindow({ width: 1280, height: 820, useContentSize: true, webPreferences: { session: ses } });
  await web.loadURL(base + '/');
  const wjs = run(web);
  await sleep(1200);
  core.ft8Tx({ a: 'set', p: { txFreq: 1500 } });
  await wjs(`document.querySelector('#open-ft8').click()`);
  await waitFor(() => wjs(`!!${btn} && ${hz} === '1500'`));
  is('the web interface: moves too', [!!await press(wjs, /TX is now on/), Number(await wjs(hz)), core.tx.state().txFreq], [true, f, f]);
  web.webContents.enableDeviceEmulation({ screenPosition: 'desktop', screenSize: { width: 375, height: 812 }, viewSize: { width: 375, height: 812 }, deviceScaleFactor: 1, viewPosition: { x: 0, y: 0 }, scale: 1 });
  await sleep(500);
  is('as wide as a phone', await wjs('innerWidth'), 375);
  is('on a phone\'s width the row fits', await wjs(`(() => { ${btn}.scrollIntoView({ block: 'center' }); return [...document.querySelectorAll('.ft8-view .tx-row > *')].every(e => { const b = e.getBoundingClientRect(); return b.width > 40 && b.left >= 0 && b.right <= innerWidth; }); })()`), true);
  await shot(web, 'clear-spot-phone');
  is('nothing was sent', keyed, 0);
  console.log('CLEAR SPOT OK');
  app.exit(0);
}).catch(e => fail(e.stack || e));
