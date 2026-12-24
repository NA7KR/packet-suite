/**
 * File Name band-test.js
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
 * Purpose : Choosing a band, with every kind of radio control.
 *
 * Choosing a band in the real app, with a pretend radio behind Hamlib, HRD or radio sharing, or none (VOX), and with
 * Transmit mode on DATA and on USB. After each choice the radio must be on that band in the right mode, and the screen
 * must say so, at once and still after a few seconds. The pretend radio is slow and moves its dial when its mode changes,
 * as an FTDX10 does. Also: nothing changes band while it transmits, and Tune's carrier ends first.
 * Run: npx electron scripts/band-test.js hamlib|hrd|share|vox [DATA|USB] [folder for screenshots]
 */
const { app, BrowserWindow } = require('electron');
const { EventEmitter } = require('events');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');

const args = process.argv.slice(2).filter(a => !a.startsWith('-') && !a.endsWith('band-test.js'));
const KIND = args[0] ?? 'hamlib', TXMODE = args[1] ?? 'DATA', shots = args[2];
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-band-'));
const userData = path.join(tmp, 'userData');
fs.mkdirSync(userData, { recursive: true });
app.setPath('userData', userData);
app.commandLine.appendSwitch('use-fake-device-for-media-stream');
app.commandLine.appendSwitch('use-fake-ui-for-media-stream');
const sleep = ms => new Promise(r => setTimeout(r, ms));
/** Asks again and again until `fn` gives something, or gives up. */
async function waitFor(fn, ms = 20000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { try { const v = await fn(); if (v) return v; } catch { /* not yet */ } await sleep(100); }
  return null;
}
const fail = m => { console.error(`BAND FAIL (${KIND} ${TXMODE}): ${m}`); app.exit(1); };

// the radio: a new mode moves the dial, and for a short time after a change it still tells the old frequency
const radio = { hz: 14_300_000, told: 14_300_000, mode: 'USB', tx: false, movedInTx: false, log: [] };
const setHz = hz => { if (radio.tx) radio.movedInTx = true; radio.log.push('F ' + hz); radio.hz = hz; setTimeout(() => { radio.told = radio.hz; }, 250); };
const setMode = m => { radio.log.push('M ' + m); if (m === radio.mode) return; radio.mode = m; radio.hz += 700; radio.told = radio.hz; };

const rigctld = net.createServer(s => {
  let buf = '';
  s.on('error', () => undefined);
  s.on('data', d => {
    buf += d;
    for (let i; (i = buf.indexOf('\n')) >= 0;) {
      const w = buf.slice(0, i).trim().split(' '); buf = buf.slice(i + 1);
      if (w[0] === 'f') { s.write(`${radio.told}\n`); continue; }
      if (w[0] === 'F') setHz(Number(w[1]));
      if (w[0] === 'M') setMode({ PKTUSB: 'DATA' }[w[1]] ?? w[1]);
      if (w[0] === 'T') radio.tx = w[1] === '1';
      s.write('RPRT 0\n');
    }
  });
});
const HRD_LIST = ['LSB', 'USB', 'CW-U', 'DATA-U'];
const hrd = net.createServer(s => {
  const { hrdFrame, hrdUnframe } = require('../dist/main/rig.js');
  let rx = Buffer.alloc(0);
  s.on('error', () => undefined);
  s.on('data', d => {
    rx = Buffer.concat([rx, d]);
    for (let m = hrdUnframe(rx); m; m = hrdUnframe(rx)) {
      rx = m.rest;
      const c = m.text.replace(/^\[\d+\] /, ''), w = c.split(' ');
      let a = { 'get context': '7', 'get radios': '1:FTDX10', 'get radio': 'FTDX10', 'get buttons': 'TX', 'get dropdowns': 'Mode,Band',
        'get dropdown-list {Mode}': HRD_LIST.join(','), 'get frequency': String(radio.told) }[c] ?? 'OK';
      if (c.startsWith('set frequency-hz ')) setHz(Number(w[2]));
      if (c.startsWith('set dropdown Mode ')) setMode({ 'DATA-U': 'DATA' }[w[3]] ?? w[3]);
      if (c.startsWith('set button-select TX ')) radio.tx = w[3] === '1';
      s.write(hrdFrame(a));
    }
  });
});
/** The serial port with the radio behind it, for radio sharing. */
class SimPort extends EventEmitter {
  /** The ports to choose from. */
  static async list() { return [{ path: 'COM91', friendlyName: 'CP2105: Enhanced COM Port (COM91)' }]; }
  isOpen = false;
  /** Opens it. */
  open(cb) { this.isOpen = true; setImmediate(cb, null); }
  /** Sets its control lines: nothing to do. */
  set(_o, cb) { setImmediate(cb, null); }
  /** Everything is sent at once. */
  drain(cb) { setImmediate(cb, null); }
  /** Closes it. */
  close(cb) { this.isOpen = false; setImmediate(() => { cb?.(null); this.emit('close'); }); }
  /** Answers a CAT command as the radio would. */
  write(b, cb) {
    for (const c of b.toString('latin1').match(/[^;]*;/g) ?? []) {
      const a = c === 'TX;' ? `TX${radio.tx ? 1 : 0};` : c === 'FA;' ? `FA${String(radio.told).padStart(9, '0')};` : c === 'RM6;' ? 'RM6030000;' : c === 'RM4;' ? 'RM4010000;' : null;
      if (/^FA\d/.test(c)) setHz(Number(c.slice(2, -1)));
      if (/^MD0./.test(c)) setMode({ 1: 'LSB', 2: 'USB', 3: 'CW', C: 'DATA' }[c[3]]);
      if (c === 'TX1;') radio.tx = true;
      if (c === 'TX0;') radio.tx = false;
      if (a) setTimeout(() => this.emit('data', Buffer.from(a)), 5);
    }
    setImmediate(cb, null);
  }
}
const real = require('serialport');
require.cache[require.resolve('serialport')].exports = { ...real, SerialPort: SimPort };

const free = net.createServer().listen(0, '127.0.0.1', () => {
  const sharePort = free.address().port;
  free.close(() => rigctld.listen(0, '127.0.0.1', () => hrd.listen(0, '127.0.0.1', () => {
    const rig = { hamlib: { kind: 'hamlib', host: '127.0.0.1', port: rigctld.address().port }, hrd: { kind: 'hrd', host: '127.0.0.1', port: hrd.address().port }, share: { kind: 'share' }, vox: { kind: 'vox' } }[KIND];
    fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({
      mycall: 'N0CALL', dataDir: path.join(tmp, 'data'), theme: 'dark', fontSize: 14, auto7plus: true, linesPerPart: 138, country: 'US',
      sevenPlusHead: '', sevenPlusFoot: '', logSessions: false, updateCheck: false, profiles: [], rig: { ...rig, mode: TXMODE, qsy: true },
      ...(KIND === 'share' ? { catShare: { enabled: true, device: 'COM91', port: sharePort, hrdOptional: true }, swr: { source: 'share' } } : {}),
      ft8: { depth: 3, dialHz: 14074000, mode: 'FT8', saveWav: false, dataAuto: false },
    }));
    process.env.DIGISTATION_NO_DOWNLOADS = '1';
    require('../dist/main/main.js');
    app.whenReady().then(run).catch(e => fail(e.stack || e));
  })));
});

/** The test itself. */
async function run() {
  const w = await waitFor(() => BrowserWindow.getAllWindows().find(x => x.isVisible()));
  w.setContentSize(1280, 820);
  w.webContents.setBackgroundThrottling(false);
  const js = code => w.webContents.executeJavaScript(code);
  const bad = [];
  const is = (what, got, want) => { if (JSON.stringify(got) === JSON.stringify(want)) { console.log('OK  ' + what); return; } console.log(`BAD ${what}: ${JSON.stringify(got)}, not ${JSON.stringify(want)}  [${radio.log.splice(0).join(', ')}]`); bad.push(what); };
  const shot = async name => { if (shots) { await sleep(300); fs.mkdirSync(shots, { recursive: true }); fs.writeFileSync(path.join(shots, name + '.png'), (await w.webContents.capturePage()).toPNG()); } };
  const cat = KIND !== 'vox', DATA = TXMODE;
  const bar = () => js("(() => { const b = document.querySelector('.view.active .freq-bar'), s = b.querySelector('select'), d = document.querySelector('.view.active .dial'); return { hz: Number(s.value.split(' ')[0]), off: s.disabled, typed: b.querySelector('.freq-type').value, dial: d ? parseFloat(d.textContent) : null, state: b.querySelector('.freq-state').textContent, all: [...s.options].map(o => [o.text.split(' ')[0], Number(o.value.split(' ')[0]), o.value.split(' ')[1]]) }; })()");
  const choose = hz => js(`(() => { document.querySelectorAll('.toast').forEach(t => t.remove()); const s = document.querySelector('.view.active .freq-bar select'); s.value = [...s.options].find(o => o.value.startsWith('${hz} ')).value; s.dispatchEvent(new Event('change')); })()`);
  /** What the radio and the screen are on. */
  const now = async ft8 => { const b = await bar(); return [...(cat ? [radio.hz, radio.mode] : []), b.hz, Math.round(parseFloat(b.typed) * 1e6), ...(ft8 ? [Math.round(b.dial * 1e6)] : [])]; };
  const want = (hz, mode, ft8) => [...(cat ? [hz, mode] : []), hz, hz, ...(ft8 ? [hz] : [])];
  await waitFor(() => js("!!document.querySelector('#open-ft8')?.onclick"));
  if (KIND === 'share') await waitFor(async () => (await js('packet.catShareStatus()')).radio);
  await js("document.querySelector('#open-ft8').click()");
  await waitFor(bar);
  await sleep(500);
  /** Chooses each band. */
  const all = async (when, ft8, late) => {
    for (const [band, hz] of (await bar()).all) {
      await choose(hz); await sleep(900);
      is(`${when}: ${band}`, await now(ft8), want(hz, DATA, ft8));
      if (late) { await sleep(3400); is(`${when}: ${band}, 4 s later`, await now(ft8), want(hz, DATA, ft8)); }
      const t = await js("[...document.querySelectorAll('.toast.err')].map(t => t.textContent)");
      if (t.length) is(`${when}: ${band}: no error`, t, []);
    }
  };
  await all('FT8 stopped', true, false);
  await js("[...document.querySelectorAll('.view.active button')].find(b => b.textContent === 'Start').click()");
  await waitFor(() => js("[...document.querySelectorAll('.view.active button')].some(b => b.textContent === 'Stop')"));
  await sleep(2500);
  await all('FT8 running', true, true);
  await shot(`band-${KIND}`);
  is('the frequency box and Slots show all of their text', await js("(() => { const v = document.querySelector('.view.active'), f = v.querySelector('.freq-type'), s = v.querySelector('.tx-row select'), p = document.createElement('select'); p.style.cssText = 'position:absolute;width:auto;font:' + getComputedStyle(s).font + ';padding:' + getComputedStyle(s).padding; p.innerHTML = s.innerHTML; v.append(p); const ok = [f.scrollWidth <= f.clientWidth, s.offsetWidth >= p.offsetWidth - 1, s.getBoundingClientRect().right <= v.querySelector('.ft8-tx').getBoundingClientRect().right]; p.remove(); return ok; })()"), [true, true, true]);
  // FT4 and back: another list, the radio follows
  for (const [m, hz] of [['FT4', 14080000], ['FT8', 14074000]]) {
    await choose((await bar()).all.find(x => x[0] === '20m')[1]); await sleep(900);
    await js(`(() => { const s = document.querySelector('.view.active .ft8-bar select'); s.value = '${m}'; s.dispatchEvent(new Event('change')); })()`);
    await sleep(3800);
    is(`${m} chosen: the radio follows`, await now(true), want(hz, DATA, true));
  }
  if (cat) {
    // a band chosen while Tune's carrier is on
    await js("[...document.querySelectorAll('.view.active .tune-btn')][0].click()");
    is('Tune: on the air', !!await waitFor(() => radio.tx, 5000), true);
    radio.movedInTx = false;
    await choose(7074000); await sleep(1500);
    is('a band chosen during Tune: the carrier ends first, then the radio moves', [radio.tx, radio.movedInTx, radio.hz], [false, false, 7074000]);
  }
  await js("[...document.querySelectorAll('.view.active button')].find(b => b.textContent === 'Stop').click()");
  await sleep(500);
  for (const id of ['psk', 'freedv']) {
    await js(`document.querySelector('#open-${id}').click()`); await sleep(700);
    for (const [band, hz, sb] of (await bar()).all.slice(0, 6)) {
      await choose(hz); await sleep(900);
      const n = await now(false);
      is(`${id}: ${band}`, n, want(hz, cat ? sb : '', false));
    }
  }
  if (bad.length) { fail(bad.length + ' wrong'); return; }
  console.log(`BAND OK (${KIND} ${TXMODE})`);
  app.exit(0);
}
