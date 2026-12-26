/**
 * File Name guide-shots.js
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
 * Part of : Scripts – Demos and stand-ins
 * Purpose : Takes pictures for the user guide.
 *
 * Screenshots for the user guide that the smoke test doesn't take: the sidebar with a 7PLUS file
 * waiting for a part and the new-version notice, the mail list downloaded on connect, the Mail
 * window opened offline, the reader, and About. A throwaway profile, a local FBB-NG with sample mail
 * (apps/fbb-ng/dist in this repo), and a local latest.json saying a newer version is out.
 *   npm run build && npx electron scripts/guide-shots.js <folder>   (DS_THEME=light for the light theme)
 */
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');

const out = path.resolve(process.argv.find((a, i) => i > 1 && !a.startsWith('-') && !a.endsWith('guide-shots.js')) || os.tmpdir());
fs.mkdirSync(out, { recursive: true });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-guide-'));
const userData = path.join(tmp, 'userData');
const dataDir = path.join(tmp, 'data');
fs.mkdirSync(userData, { recursive: true });
app.setPath('userData', userData);
fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({
  mycall: 'N0CALL', dataDir, theme: process.env.DS_THEME || 'dark', fontSize: 14, auto7plus: true, linesPerPart: 138,
  sevenPlusHead: '', sevenPlusFoot: '', logSessions: false,
  profiles: [
    { id: 'demo', name: 'DEMO-1 BBS', kind: 'telnet', host: '127.0.0.1', port: 16396, loginUser: 'N0CALL', eol: 'CR', charset: 'latin1', mailAuto: true },
    { id: 'node', name: 'DEMO node via Direwolf', kind: 'agw', host: '127.0.0.1', port: 8000, target: 'DEMO-7', eol: 'CR', charset: 'latin1' },
  ],
}));

const sp = require('../dist/main/sevenplus.js');
// A picture with part 1 still missing, as if parts 2-6 came in from a bulletin.
const pic = crypto.randomBytes(18922);
const enc = sp.encode7plus('norths_1.jpg', pic, 50);
const tdir = path.join(dataDir, '7plus', 'incoming', `norths_1.jpg_${pic.length}_${enc.parts.length}p`);
fs.mkdirSync(tdir, { recursive: true });
for (const p of enc.parts.slice(1)) fs.writeFileSync(path.join(tdir, p.fileName), p.lines.join('\n') + '\n', 'latin1');

// "a new version is out", for the sidebar shot only: the next patch version, so it looks real
const ver = require('../package.json').version;
const next = ver.replace(/-.*/, '').replace(/(\d+)$/, n => String(Number(n) + 1));
let offer = true;
const server = http.createServer((q, r) => { r.setHeader('content-type', 'application/json'); r.end(JSON.stringify({ version: offer ? next : ver, date: new Date().toISOString().slice(0, 10) })); });
server.listen(0, '127.0.0.1');

// the BBS
process.env.FBB_QUIET = '1';
const fbbDist = path.resolve(__dirname, '../../fbb-ng/dist');
const bbsDir = path.join(tmp, 'bbs');
fs.mkdirSync(bbsDir);
const c = require(path.join(fbbDist, 'config.js')).defaultConfig();
c.bbs.call = 'DEMO-1'; c.bbs.hierarchy = 'DEMO.#TST.XX.USA.NOAM'; c.bbs.sysopCall = 'DEMO';
c.telnet.port = 16396; c.telnet.bind = '127.0.0.1'; c.telnet.trustedHosts = ['127.0.0.1'];
c.web.enabled = false; c.agw = []; c.forwarding.partners = []; c.satellites.celestrakGroup = '';
fs.writeFileSync(path.join(bbsDir, 'fbb.json'), JSON.stringify(c));
const fbb = require(path.join(fbbDist, 'main.js')).boot(bbsDir);
const P = (type, from, to, at, subject, body) => fbb.bbs.post({ type, from, to, at, subject, body });
P('P', 'K1ABC', 'N0CALL', '', 'Sked tonight on 20m', 'Can you make 14.105 at 0300Z?\n\n73');
P('P', 'W1AW', 'N0CALL', '', 'AXUDP link details', 'Here are the settings for the link:\n\nHost  node.example.net\nPort  10093\nCall  W1AW-7\n\n73');
P('B', 'W1AW', 'WW', 'WW', 'AX25 over AXUDP: how to link', 'Long text about linking nodes. '.repeat(40));
P('B', 'G0ABC', 'KEPS', 'WW', 'Weekly keps 2026-47', 'ISS\n1 25544U ...\n2 25544 ...');
P('B', 'K1ABC', 'WX', 'OR', 'Salem forecast', 'Rain, then more rain.');
P('B', 'N7XYZ', 'SALE', 'USA', 'FT-991A for sale', 'Like new.');
P('B', 'W1AW', 'ALL', 'WW', 'ARRL bulletin 47', 'Propagation forecast.');
P('B', 'PA0ABC', 'WW', 'WW', 'Dutch packet news', 'PI1ZTM is linked to the USA.');

const sleep = ms => new Promise(r => setTimeout(r, ms));
/** Asks again and again until `fn` gives something, or gives up. */
async function waitFor(fn, ms = 30000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { try { if (await fn()) return true; } catch { /* not yet */ } await sleep(300); }
  return false;
}

server.on('listening', () => {
  process.env.DIGISTATION_LATEST_URL = `http://127.0.0.1:${server.address().port}/latest.json`;
  process.env.DIGISTATION_NO_DOWNLOADS = '1';   // the FT8 screen would fetch the FCC's list
  require('../dist/main/main.js');
  app.whenReady().then(run).catch(e => { console.error(e); app.exit(1); });
});

/** Opens each screen and saves its picture. */
async function run() {
  await waitFor(() => BrowserWindow.getAllWindows().length > 0);
  const win = BrowserWindow.getAllWindows()[0];
  win.setContentSize(1280, 800);
  const js = code => win.webContents.executeJavaScript(code);
  const shot = async name => { await sleep(400); fs.writeFileSync(path.join(out, name), (await win.webContents.capturePage()).toPNG()); console.log('shot', name); };
  await waitFor(() => js(`!!document.querySelector('.profile')`));

  // sidebar: the waiting file and, after ~20 s, the new-version notice
  if (!(await waitFor(() => js(`!document.querySelector('#update-note').classList.contains('hidden')`), 40000))) throw new Error('no update notice');
  await shot('g01-sidebar.png');
  // the other shots show no notice
  offer = false;
  await js(`document.querySelector('#update-note').classList.add('hidden')`);

  // connect: mail is listed and downloaded on connect
  await js(`document.querySelectorAll('.profile')[0].click()`);
  if (!(await waitFor(() => js(`document.querySelector('#mail-unread').textContent === '2'`), 60000))) throw new Error('mail not downloaded');
  await sleep(1500);
  await shot('g02-session.png');

  // disconnect, then open Mail from the sidebar
  await js(`(() => { const v = document.querySelector('.view.active'); v.querySelector('textarea').value = 'B'; v.querySelector('.inputbar .primary').click(); })()`);
  await waitFor(() => js(`document.querySelector('.tab.active .status-dot').className.includes('closed')`), 10000);
  await js(`document.querySelector('.profile .icon-btn.mail').click()`);
  await waitFor(() => js(`!!document.querySelector('.mail-dialog[open] .mail-item')`));
  const press = (box, t) => js(`[...document.querySelectorAll('${box} button')].find(b => b.offsetParent && b.textContent.trim() === '${t}').click()`);
  const place = p => js(`document.querySelector('.mail-nav button[data-place=${p}]').click()`);
  await js(`[...document.querySelectorAll('.mail-item')].find(x => x.textContent.includes('AXUDP')).click()`);
  await waitFor(() => js(`!!document.querySelector('.mail-reader pre')`));
  await shot('g03-mail-offline.png');
  // a reply, and the question when it should go out
  await press('.mail-reader', '↩ Reply');
  await js(`document.querySelector('.mail-compose textarea').value = 'Thanks, the link is up.\\n\\n73'`);
  await press('.mail-compose', 'Send…');
  await shot('g04-mail-compose.png');
  await press('.mail-ask', 'At the next connect');
  await sleep(400);
  await place('outbox');
  await sleep(400);
  await js(`document.querySelector('.mail-item').click()`);
  await sleep(400);
  await shot('g04-mail-outbox.png');
  // deleted here, and on the BBS at the next connection
  await place('inbox');
  await sleep(400);
  await js(`document.querySelector('.mail-item').click()`);
  await sleep(400);
  await press('.mail-reader', 'Delete');
  await sleep(400);
  await place('deleted');
  if (!(await waitFor(() => js(`!!document.querySelector('.mail-item .badge')`), 5000))) throw new Error('nothing is deleting');
  await js(`document.querySelector('.mail-item').click()`);
  await shot('g04-mail-deleting.png');
  await place('list');
  await waitFor(() => js(`!!document.querySelector('.mail-bbs tbody tr')`));
  await shot('g04-mail-bbs-list.png');

  // About: version, the new-version notice, links, data folder, licence
  await press('.mail-actions', 'Close');
  await js(`document.querySelector('#app-version').click()`);
  await waitFor(() => js(`!!document.querySelector('#about-dialog[open] .about-grid')`));
  // About remembers the example offer from the sidebar shot: leave it out here
  await js(`document.querySelector('#about-dialog .about-update.new')?.remove()`);
  await shot('g05-about.png');

  // Settings, one shot per tab
  await js(`document.querySelector('#about-dialog').close(); document.querySelector('#open-settings').click()`);
  await waitFor(() => js(`!!document.querySelector('#settings-dialog[open] .tab-btn')`));
  const tabs = await js(`[...document.querySelectorAll('#settings-dialog .tab-btn')].map(b => b.textContent)`);
  for (const [i, t] of tabs.entries()) {
    await js(`document.querySelectorAll('#settings-dialog .tab-btn')[${i}].click()`);
    await shot(`g06-settings-${t.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.png`);
  }
  console.log('done, shots in', out);
  fbb.forwarder.stop();
  server.close();
  app.exit(0);
}
