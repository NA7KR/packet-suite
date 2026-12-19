/**
 * File Name remote-demo.js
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
 * DigiStation with made-up FT8 decodes, a throwaway profile and a pretend radio, for trying remote control from a phone.
 * DEMO_CONTROL=1: phones may change the frequency and the mode from the start (else turn it on in Settings → Remote access).
 * DEMO_SERVER: the introduction server; DEMO_PASSWORD: the password to sign in with; DEMO_DIR: a folder that keeps the profile (and
 * the devices let in) for the next time. Run: npm run build && npx electron scripts/remote-demo.js
 */
const { app } = require('electron');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');

const crypto = require('crypto');
const tmp = process.env.DEMO_DIR ? path.resolve(process.env.DEMO_DIR) : fs.mkdtempSync(path.join(os.tmpdir(), 'ds-demo-'));
const radio = { hz: 14074000, mode: 'USB' };
const rigctld = net.createServer(s => {
  let buf = '';
  s.on('error', () => undefined);
  s.on('data', d => {
    buf += d;
    for (let i; (i = buf.indexOf('\n')) >= 0;) {
      const w = buf.slice(0, i).trim().replace(/^[+\\]+/, '').split(/\s+/); buf = buf.slice(i + 1);
      if (w[0] === 'f' || w[0] === 'get_freq') s.write(`${radio.hz}\n`);
      else if (w[0] === 'm' || w[0] === 'get_mode') s.write(`${radio.mode}\n2700\n`);
      else if (w[0] === 't' || w[0] === 'get_ptt') s.write('0\n');
      else {
        if (w[0] === 'F' || w[0] === 'set_freq') { radio.hz = Math.round(Number(w[1])); console.log('RADIO ' + radio.hz); }
        if (w[0] === 'M' || w[0] === 'set_mode') { radio.mode = w[1]; console.log('RADIO ' + radio.mode); }
        if ((w[0] === 'T' || w[0] === 'set_ptt') && w[1] !== '0') console.log('RADIO KEYED');
        s.write('RPRT 0\n');
      }
    }
  });
});
app.setPath('userData', path.join(tmp, 'userData'));
fs.mkdirSync(path.join(tmp, 'userData'), { recursive: true });
rigctld.listen(0, '127.0.0.1', () => {
const kept = path.join(tmp, 'userData', 'settings.json'), was = fs.existsSync(kept) ? JSON.parse(fs.readFileSync(kept, 'utf8')).remote : undefined;
const remote = was ?? { enabled: !!process.env.DEMO_SERVER, server: process.env.DEMO_SERVER, control: process.env.DEMO_CONTROL === '1', keyPlain: crypto.randomBytes(32).toString('hex'),
  ...(process.env.DEMO_PASSWORD ? { password: require('../dist/main/remoteauth.js').makePassword(process.env.DEMO_PASSWORD) } : {}) };
fs.writeFileSync(path.join(tmp, 'userData', 'settings.json'), JSON.stringify({
  mycall: 'N0CALL', dataDir: path.join(tmp, 'data'), theme: 'dark', fontSize: 14, auto7plus: true, linesPerPart: 138,
  sevenPlusHead: '', sevenPlusFoot: '', logSessions: false, updateCheck: false, profiles: [], ft8: { depth: 3, dialHz: 14074000, mode: 'FT8', saveWav: false, myGrid: 'CN84', dataAuto: false },
  country: 'US', rig: { kind: 'hamlib', host: '127.0.0.1', port: rigctld.address().port, qsy: true }, remote,
}));
process.env.DIGISTATION_NO_DOWNLOADS = '1';
const { Core } = require('../dist/main/core.js');
let core = null;
Core.prototype.on = function (...a) { core = this; return EventEmitter.prototype.on.apply(this, a); };
require('../dist/main/main.js');

const ASK = [['CQ', 'W1AW', 'FN31'], ['CQ', 'K1ABC', 'FN42'], ['K1ABC', 'G0ABC', 'IO91'], ['CQ DX', 'JA1XYZ', 'PM95'], ['W1AW', 'DL1ABC', '-12'], ['CQ', 'VK2ABC', 'QF56'], ['G0ABC', 'K1ABC', 'R-07'], ['CQ', 'ZL1ABC', 'RF73']];
const noise = () => Math.random() * 40;
app.whenReady().then(() => {
  const was = core.ft8.status.bind(core.ft8);
  // receiving is made up (no sound card): Start and Stop only turn the decodes on and off
  let on = true;
  core.ft8.status = () => ({ ...was(), running: on, device: 'Demo (no radio)', error: undefined });
  core.ft8Start = () => { on = true; core.ft8.emit('status', core.ft8.status()); return core.ft8.status(); };
  core.ft8Stop = () => { on = false; core.ft8.emit('status', core.ft8.status()); return core.ft8.status(); };
  void core.openRig();
  core.ft8.emit('status', core.ft8.status());
  setInterval(() => {
    if (!on) return;
    const row = new Uint8Array(500);
    for (let i = 0; i < row.length; i++) row[i] = noise() + (ASK.some((_, k) => Math.abs(i - 40 - k * 55) < 3) && Date.now() % 15000 < 12600 ? 150 : 0);
    core.emit('ft8', { type: 'spectrum', row: Buffer.from(row).toString('base64') });
  }, 200);
  const slot = () => {
    if (!on) return;
    const at = Math.floor(Date.now() / 15000) * 15000 - 15000;
    core.ft8.emit('decodes', ASK.filter(() => Math.random() < .7).map((m, i) => ({ slot: at, utc: new Date(at).toISOString().slice(11, 19).replace(/:/g, ''), snr: -Math.round(Math.random() * 20), dt: 0.1, freq: 300 + i * 290, msg: m.join(' '), mode: core.ft8.mode, doubtful: false })), core.ft8.dialHz);
  };
  setTimeout(function again() { slot(); setTimeout(again, 15000 - Date.now() % 15000 + 300); }, 3000);
  console.log('demo station running');
});
});
