/**
 * File Name remote-server-test.js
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
 * Purpose : The introduction server.
 *
 * The introduction server (remote-server/server.js) on this computer: who gets in, what is passed on, and its limits. Run: node scripts/remote-server-test.js
 */
const { spawn, spawnSync } = require('child_process');
const crypto = require('crypto');
const dgram = require('dgram');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { once } = require('events');
const { WebSocket } = require('ws');
const PORT = 18443, SP = 13478, ORIGIN = `http://127.0.0.1:${PORT}`, KEY = crypto.randomBytes(32).toString('hex'), KEY2 = crypto.randomBytes(32).toString('hex');
const state = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-stations-')), file = path.join(state, 'stations.json');
const admin = (...a) => spawnSync(process.execPath, [path.join(__dirname, '../remote-server/admin.js'), ...a], { env: { ...process.env, STATE_DIRECTORY: state }, encoding: 'utf8' });
const srv = spawn(process.execPath, [path.join(__dirname, '../remote-server/server.js')], { env: { ...process.env, LOCAL: '1', TRIES: '24', PORT, STUN_PORT: SP, ORIGIN, STATE_DIRECTORY: state } });
let out = '', bad = 0; srv.stdout.on('data', d => { out += d; }); srv.stderr.on('data', d => { out += d; });
const check = (ok, t) => { if (!ok) bad++; console.log((ok ? 'ok   ' : 'FAIL ') + t); };
const wait = async (f, ms = 3000) => { for (const e = Date.now() + ms; Date.now() < e; await new Promise(r => setTimeout(r, 10))) if (f()) return true; return false; };
function open(first, origin, port = PORT) { const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, origin ? { origin } : {}); const c = { ws, got: [], closed: false };
  ws.on('message', d => c.got.push(JSON.parse(d))); ws.on('error', () => {}); ws.on('close', () => { c.closed = true; }); ws.on('open', () => first && ws.send(JSON.stringify(first))); return c; }
const say = (c, m) => c.ws.send(typeof m === 'string' ? m : JSON.stringify(m));
(async () => {
  await wait(() => out.includes('ready'), 8000);
  const r = await fetch(ORIGIN + '/'); const body = await r.text(), csp0 = r.headers.get('content-security-policy');
  check(r.status === 200 && body.includes(`:' + '${SP}'`) === false && body.includes(String(SP)), 'the page is served, with the address port filled in');
  check(/script-src 'sha256-/.test(r.headers.get('content-security-policy')), 'and may only run its own script');
  const pic = await fetch(ORIGIN + '/banner.jpg');
  check(pic.status === 200 && pic.headers.get('content-type') === 'image/jpeg' && Buffer.from(await pic.arrayBuffer()).equals(fs.readFileSync(path.join(__dirname, '../remote-server/banner.jpg'))) && /img-src 'self' data:;/.test(r.headers.get('content-security-policy')), 'with its picture, from this server only');
  const f = await fetch(ORIGIN + '/screen'), csp = f.headers.get('content-security-policy');
  check(f.status === 200 && /^sandbox allow-scripts allow-modals allow-forms;/.test(csp) && !/allow-same-origin|connect-src|https?:(?!\/\/127)/.test(csp) && /default-src 'none'/.test(csp), 'the frame for the screens is shut in');
  for (const p of ['/server.js', '/../server.js', '/phone.html', '/.env']) check((await fetch(ORIGIN + p)).status === 404, 'no other file: ' + p);
  check((await fetch(ORIGIN + '/', { method: 'POST', body: 'x' })).status === 405, 'nothing can be posted');
  const call = 'W1AW', phone = m => open({ call, ...m }, ORIGIN);
  let x = phone({ code: '1' }); await wait(() => x.closed); check(x.got[0]?.no === 'station', 'without a station a phone is told so');
  x = open({ call, code: '1' }, 'https://evil.example'); await wait(() => x.closed); check(x.closed && !x.got.length, 'a page from another site is refused');
  for (const c of ['', 'HELLO', '__proto__', 'W1AW/P', '../x']) { x = open({ station: KEY, call: c }); await wait(() => x.closed); if (x.got[0]?.no !== 'call') check(false, 'not a callsign: ' + c, x.got); }
  let st = open({ station: KEY, call: 'w1aw' }); await wait(() => st.got.length); check(st.got[0]?.waiting === 1, 'a new station has to wait');
  x = phone({ code: '1' }); await wait(() => x.closed); check(x.got[0]?.no === 'station', 'and can\'t be reached');
  check(/W1AW +waiting/.test(admin('list').stdout) && !fs.readFileSync(file, 'utf8').includes(KEY), 'it is on the list, with only a hash of its key');
  check(admin('approve', 'K1ABC').status === 1 && admin('approve', 'w1aw').status === 0, 'approved by hand'); await wait(() => st.got.length > 1); check(st.got[1]?.welcome === 1, 'it goes on without coming again');
  x = open({ station: KEY2, call }); await wait(() => x.closed); check(x.got[0]?.no === 'taken' && st.ws.readyState === 1, 'another station can\'t take the callsign');
  x = open({ station: KEY, call }, ORIGIN); await wait(() => x.closed); check(x.closed && st.ws.readyState === 1 && !x.got.some(m => m.welcome), 'a browser can\'t be the station');
  st.got.length = 1;
  const p = phone({ code: '12345678', more: 'x' }); await wait(() => st.got.length > 1);
  const id = st.got[1].phone; check(st.got[1].code === '12345678' && !('more' in st.got[1]), 'the code reaches the station');
  say(p, { sdp: { type: 'offer', sdp: 'early' } }); await new Promise(r => setTimeout(r, 200)); check(st.got.length === 2, 'nothing else is passed on before the station says yes');
  say(st, { to: id, ok: 1, pass: 'P' }); await wait(() => p.got.length); say(p, { sdp: { type: 'offer', sdp: 'S', evil: 1 }, evil: 2 }); say(p, { evil: 3 }); say(p, 'not json'); say(p, { cand: { candidate: 'C', sdpMid: '0', sdpMLineIndex: 0 } });
  await wait(() => st.got.length > 3);
  check(JSON.stringify(st.got.slice(2)) === JSON.stringify([{ phone: id, sdp: { type: 'offer', sdp: 'S' } }, { phone: id, cand: { candidate: 'C', sdpMid: '0', sdpMLineIndex: 0 } }]), 'after that only introductions, nothing extra');
  say(p, JSON.stringify({ sdp: { type: 'offer', sdp: 'x'.repeat(20000) } })); await wait(() => p.closed && st.got.at(-1).gone); check(p.closed && st.got.at(-1).gone, 'a message that is too large ends the connection, and the station hears of it');
  const q = phone({ code: '2' }); await wait(() => st.got.at(-1).code === '2'); const qid = st.got.at(-1).phone; say(st, { to: qid, ok: 1 }); await wait(() => q.got.length);
  for (let i = 0; i < 120 && q.ws.readyState === 1; i++) say(q, { cand: { candidate: 'f' + i } }); await wait(() => q.closed); check(q.closed && st.got.filter(m => m.phone === qid && m.cand).length === 80, 'a flood is cut off');
  const lo = phone({ login: 1, name: 'PC' }); await wait(() => st.got.at(-1).login); const lid = st.got.at(-1).phone;
  say(lo, { sdp: { type: 'offer', sdp: 'early' } }); say(st, { to: lid, ask: { salt: 'aa', iterations: 5, nonce: 'bb', x: 1 } }); await wait(() => lo.got.length); check(JSON.stringify(lo.got[0]) === JSON.stringify({ ask: { salt: 'aa', iterations: 5, nonce: 'bb' } }), 'signing in: the station\'s question gets to the phone');
  say(lo, { proof: 'P' }); await wait(() => st.got.at(-1).proof); check(st.got.at(-1).proof === 'P' && !st.got.some(m => m.phone === lid && m.sdp), 'and the answer to the station, but no introduction yet');
  say(st, { to: lid, wait: 1, backup: true }); await wait(() => lo.got.length > 1); check(lo.got[1].wait === 1 && lo.got[1].backup === true, 'waiting to be allowed'); say(st, { to: lid, ok: 1 }); await wait(() => lo.got.length > 2); check(lo.got[2].ok === 1, 'allowed'); lo.ws.close();
  const w = phone({ code: '3' }); await wait(() => st.got.at(-1).code === '3'); say(st, { to: st.got.at(-1).phone, no: 'code' }); await wait(() => w.closed); check(w.got[0]?.no === 'code', 'a wrong code is refused');
  let lets = 0; for (let i = 0; i < 40; i++) { const g = phone({ pass: 'g' + i }); await wait(() => g.got.length || st.got.at(-1).pass === 'g' + i); if (!g.got.length) { say(st, { to: st.got.at(-1).phone, ok: 1 }); await wait(() => g.got.length); } if (g.got[0]?.ok) lets++; g.ws.close(); await wait(() => st.got.at(-1).gone); }
  check(lets === 40, 'a phone that is let in may come back as often as it likes: ' + lets + ' of 40');
  // a change of the list is seen also when another station comes just after it (the list is read again for that one)
  const late = open({ station: KEY2, call: 'K1ABC' }); await wait(() => late.got.length); admin('approve', 'K1ABC'); let other = open({ station: KEY, call: 'K2ABC' });
  check(await wait(() => late.got.some(m => m.welcome), 4000), 'approved just before another station came: it goes on'); other.ws.close();
  admin('remove', 'K1ABC'); other = open({ station: KEY, call: 'K2ABC' }); check(await wait(() => late.closed, 4000), 'and removed just before: it is put off'); other.ws.close();
  let last; for (let i = 0; i < 30; i++) { last = phone({ code: 'x' }); await wait(() => last.got.length || st.got.at(-1).code === 'x'); if (last.got.length) break; st.got.push({}); }
  check(last.got[0]?.no === 'tries', 'too many tries from one address are refused');
  last = phone({ code: 'x' }); await wait(() => last.closed); check(last.got[0]?.no === 'tries' && out.match(/^too many tries from 127\.0\.0\.1$/gm)?.length === 1, 'and the address is in the log once, for fail2ban');
  const again = open({ station: KEY, call }); await wait(() => again.got.length); check(again.got[0]?.welcome === 1 && await wait(() => st.closed), 'but the station can still come back, and takes over');
  admin('remove', 'W1AW'); check(await wait(() => again.closed, 4000), 'removed from the list: it is put off');
  const u = dgram.createSocket('udp4'); u.bind(0, '127.0.0.1'); await once(u, 'listening'); const ask = Buffer.alloc(20); ask.writeUInt16BE(1, 0); ask.writeUInt32BE(0x2112a442, 4); crypto.randomFillSync(ask, 8);
  let a = null, n = 0; u.on('message', m => { a = m; n++; }); u.send(Buffer.from('junk'), SP, '127.0.0.1'); u.send(Buffer.alloc(600), SP, '127.0.0.1'); u.send(ask, SP, '127.0.0.1'); await wait(() => a); await new Promise(r => setTimeout(r, 200));
  check(n === 1 && a.subarray(8, 20).equals(ask.subarray(8)) && (a.readUInt16BE(26) ^ 0x2112) === u.address().port, 'the address server gives the right address, and ignores junk'); u.close();
  // a second server whose list is a copy of the first one's
  const state2 = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-stations-')), file2 = path.join(state2, 'stations.json'), PORT2 = 18453, O2 = `http://127.0.0.1:${PORT2}`;
  const srv2 = spawn(process.execPath, [path.join(__dirname, '../remote-server/server.js')], { env: { ...process.env, LOCAL: '1', COPY: '1', ALSO: ORIGIN, TRIES: '24', PORT: PORT2, STUN_PORT: 13488, ORIGIN: O2, STATE_DIRECTORY: state2 } });
  let out2 = ''; srv2.stdout.on('data', d => { out2 += d; }); srv2.stderr.on('data', d => { out2 += d; });
  try {
    await wait(() => out2.includes('ready'), 8000);
    const at2 = (m, origin) => open(m, origin, PORT2), r2 = await fetch(O2 + '/'), csp2 = r2.headers.get('content-security-policy');
    check((await r2.text()).includes(`'${ORIGIN}'`) && csp2.includes(`connect-src 'self' ws://127.0.0.1:${PORT2} ws://127.0.0.1:${PORT};`) && csp2.includes(`frame-src ${O2}/screen ${ORIGIN}/screen;`), 'two servers: the page knows the other one, and may use only those two');
    const a = at2({ station: KEY, call }), b = at2({ station: KEY2, call }); await wait(() => a.got.length); check(a.got[0]?.waiting === 1 && !fs.existsSync(file2), 'the backup adds nobody to its list itself');
    b.ws.close(); await wait(() => b.closed); a.ws.close(); await wait(() => a.closed);
    const wrong = at2({ station: KEY2, call }); await wait(() => wrong.got.length);
    const good = { [call]: { key: crypto.createHash('sha256').update(KEY).digest('hex'), state: 'ok', since: '2026-12-19T00:00' } };
    fs.writeFileSync(file2, JSON.stringify(good)); check(await wait(() => wrong.closed, 4000) && !wrong.got.some(m => m.welcome), 'the list came: a station with the right callsign but another key is not let on');
    const right = at2({ station: KEY, call }); await wait(() => right.got.length); check(right.got[0]?.welcome === 1 && right.got[0].also === ORIGIN, 'the right one is, and is told of the other server');
    const ph = at2({ call, code: '9' }, ORIGIN), bad2 = at2({ call, code: '9' }, 'https://evil.example'); await wait(() => right.got.length > 1 && bad2.closed); check(right.got[1]?.code === '9' && bad2.closed && !bad2.got.length, 'the other server\'s page may come here, other sites may not'); ph.ws.close();
    fs.writeFileSync(file2, JSON.stringify({ [call]: { ...good[call], key: 'ab'.repeat(32) } }) + '  '); check(await wait(() => right.closed, 4000), 'the callsign went to another key: the old station is put off');
  } finally { srv2.kill(); await new Promise(r => setTimeout(r, 200)); fs.rmSync(state2, { recursive: true, force: true }); }
  const worker = await fetch(ORIGIN + '/sw.js'); check(worker.headers.get('content-type').startsWith('text/javascript') && /worker-src 'self'/.test(csp0), 'the page can keep a copy of itself');
  const idle = open(null, ORIGIN); check(await wait(() => idle.closed, 10000), 'a caller that says nothing is dropped');
  check(!/1234|127\.0\.0\.1|undefined|Error/.test(out.replace('too many tries from 127.0.0.1', '')) && !out.includes(KEY), 'no codes or other addresses in the log');
})().catch(e => check(false, e.stack)).finally(() => { srv.kill(); fs.rmSync(state, { recursive: true, force: true }); console.log(bad ? bad + ' FAILED' : 'All passed'); if (bad) console.log(out); process.exit(bad ? 1 : 0); });
