/**
 * File Name mail-demo.js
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
 * Purpose : Shows the Mail window with sample mail.
 *
 * Mini BBS demo: a local FBB-NG (apps/fbb-ng in this repo, built) with sample mail, and the app in a
 * throwaway profile with the web interface on, so the Mail window can be looked at.
 *
 *   npx electron scripts/mail-demo.js        (web interface: http://127.0.0.1:18081, N0CALL / demo-pass-123)
 */
const { app } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-maildemo-'));
const userData = path.join(tmp, 'userData');
fs.mkdirSync(userData, { recursive: true });
app.setPath('userData', userData);
const salt = crypto.randomBytes(16);
fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({
  mycall: 'N0CALL', dataDir: path.join(tmp, 'data'), theme: 'dark', fontSize: 14, auto7plus: true, linesPerPart: 138,
  sevenPlusHead: '', sevenPlusFoot: '', logSessions: false,
  web: { enabled: true, port: 18081, bindAll: false, username: 'N0CALL', passwordSalt: salt.toString('hex'), passwordHash: crypto.scryptSync('demo-pass-123', salt, 32).toString('hex') },
  profiles: [{ id: 'demo', name: 'DEMO-1 BBS', kind: 'telnet', host: '127.0.0.1', port: 16396, loginUser: 'N0CALL', eol: 'CR', charset: 'latin1', mailAuto: true }],
}));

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
P('P', 'K7EK', 'N0CALL', '', 'Sked tonight on 20m', 'Can you make 14.105 at 0300Z?\n73 Gary');
P('B', 'W7JD', 'WW', 'WW', 'AX25 over AXUDP: how to link', 'Long text about linking nodes. '.repeat(40));
P('B', 'G0ABC', 'KEPS', 'WW', 'Weekly keps 2026-47', 'ISS\n1 25544U ...\n2 25544 ...');
P('B', 'K7EK', 'WX', 'OR', 'Salem forecast', 'Rain, then more rain.');
P('B', 'N7XYZ', 'SALE', 'USA', 'FT-991A for sale', 'Like new.');
P('B', 'W1AW', 'ALL', 'WW', 'ARRL bulletin 47', 'Propagation forecast.');
P('B', 'PA0ABC', 'WW', 'WW', 'Dutch packet news', 'PI1ZTM is linked to the USA.');
P('B', 'K7EK', 'DX', 'WW', 'DX news week 47', 'VP8 on 20m.');
const enc = require('../dist/main/sevenplus.js').encode7plus('logo.png', crypto.randomBytes(5000), 40);
for (const p of enc.parts) P('B', 'K7EK', 'ALL', 'WW', `7P logo.png ${p.part}/${p.parts}`, p.lines.join('\n'));

require('../dist/main/main.js');
app.on('window-all-closed', () => { fbb.forwarder.stop(); app.quit(); });
console.log('mail demo: web interface http://127.0.0.1:18081 (N0CALL / demo-pass-123); data in', tmp);
