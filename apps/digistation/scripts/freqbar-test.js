/**
 * File Name freqbar-test.js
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
 * Purpose : The frequency bar.
 *
 * The frequency bar in the real app, with a stand-in for rigctld: every mode screen offers its usual frequencies for
 * the country set, choosing one puts the radio there in the right mode, and the dial is shown as in or out of range.
 * Run: npx electron scripts/freqbar-test.js [folder for screenshots]
 */
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');

const shots = process.argv.find((a, i) => i > 1 && !a.startsWith('-') && !a.endsWith('freqbar-test.js'));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-freq-'));
const userData = path.join(tmp, 'userData');
fs.mkdirSync(userData, { recursive: true });
app.setPath('userData', userData);
app.commandLine.appendSwitch('use-fake-device-for-media-stream');   // a PC without a sound card too
const sleep = ms => new Promise(r => setTimeout(r, ms));
/** Asks again and again until `fn` gives something, or gives up. */
async function waitFor(fn, ms = 20000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { try { const v = await fn(); if (v) return v; } catch { /* not yet */ } await sleep(200); }
  return null;
}
const fail = m => { console.error('FREQBAR FAIL: ' + m); app.exit(1); };

// a radio that only remembers what it was told
const radio = { hz: 14_300_000, mode: 'USB' };
const rigctld = net.createServer(s => {
  let buf = '';
  s.on('error', () => undefined);
  s.on('data', d => {
    buf += d;
    for (let i; (i = buf.indexOf('\n')) >= 0;) {
      const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
      const w = line.replace(/^[+\\]+/, '').split(/\s+/);
      if (w[0] === 'f' || w[0] === 'get_freq') s.write(`${radio.hz}\n`);
      else if (w[0] === 'm' || w[0] === 'get_mode') s.write(`${radio.mode}\n2700\n`);
      else if (w[0] === 'F' || w[0] === 'set_freq') { radio.hz = Math.round(Number(w[1])); s.write('RPRT 0\n'); }
      else if (w[0] === 'M' || w[0] === 'set_mode') { radio.mode = w[1]; s.write('RPRT 0\n'); }
      else if (w[0] === 't' || w[0] === 'get_ptt') s.write('0\n');
      else s.write('RPRT 0\n');
    }
  });
});

rigctld.listen(0, '127.0.0.1', () => {
  fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({
    mycall: 'N0CALL', dataDir: path.join(tmp, 'data'), theme: 'dark', fontSize: 14, auto7plus: true, linesPerPart: 138,
    sevenPlusHead: '', sevenPlusFoot: '', logSessions: false, updateCheck: false, profiles: [],
    rig: { kind: 'hamlib', host: '127.0.0.1', port: rigctld.address().port },
  }));
  process.env.DIGISTATION_NO_DOWNLOADS = '1';   // the FT8 screen would fetch the FCC's list
  require('../dist/main/main.js');
  app.whenReady().then(run).catch(e => fail(e.stack || e));
});

/** The test itself. */
async function run() {
  const w = await waitFor(() => BrowserWindow.getAllWindows().find(x => x.isVisible()));
  w.setContentSize(1280, 820);
  const js = code => w.webContents.executeJavaScript(code);
  const shot = async name => { if (shots) { await js("document.querySelectorAll('.toast').forEach(t => t.remove())"); await sleep(300); fs.mkdirSync(shots, { recursive: true }); fs.writeFileSync(path.join(shots, name + '.png'), (await w.webContents.capturePage()).toPNG()); } };
  await waitFor(() => js("!!document.querySelector('#open-freedv')?.onclick"));
  const bar = () => js(`(() => { const b = document.querySelector('.view.active .freq-bar'); if (!b) return null;
    const s = b.querySelector('select'), st = b.querySelector('.freq-state');
    return { list: [...s.options].map(o => o.text), value: s.value, canTune: !s.disabled && !!b.querySelector('.freq-type') && !!b.querySelector('.freq-knob'), state: st.hidden ? '' : st.textContent, cls: st.className, hint: b.querySelector(':scope > .note').textContent, right: b.scrollWidth <= b.clientWidth }; })()`);
  /** Chooses a country in Settings. */
  const country = async code => {
    await js("document.querySelector('#open-settings').click()");
    const sel = "[...document.querySelectorAll('#settings-dialog label')].find(l => l.textContent.startsWith('Country')).querySelector('select')";
    await waitFor(() => js("document.querySelector('#settings-dialog').open && !!" + sel)); // not the form of the last time
    await js(sel + ".value = '" + code + "'");
    if (code === 'US') await shot('settings');
    await js("document.querySelector('#settings-dialog button[type=submit]').click()");
    if (!await waitFor(() => js("!document.querySelector('#settings-dialog').open"))) throw new Error('Settings did not close');
  };
  const open = async id => { await js("document.querySelector('#open-" + id + "').click()"); await sleep(400); return waitFor(bar); };
  // choose the row starting with this; what the radio got
  const tune = async start => {
    await js(`(() => { const s = document.querySelector('.view.active .freq-bar select'); s.value = [...s.options].find(o => o.text.startsWith('${start}')).value; s.dispatchEvent(new Event('change')); })()`);
    await sleep(900);
    return { ...radio };
  };
  const is = (what, got, want) => { if (JSON.stringify(got) !== JSON.stringify(want)) throw new Error(what + ': ' + JSON.stringify(got) + ', not ' + JSON.stringify(want)); console.log('OK  ' + what); };

  let b = await open('psk');
  is('no country: says so', /Set your country/.test(b.hint), true);
  is('no country: both 40 m frequencies', b.list.filter(x => x.startsWith('40m')).length, 2);
  await country('US');
  b = await bar();
  is('USA: one 40 m PSK frequency', b.list.filter(x => x.startsWith('40m')), ['40m · 7.070 MHz USB']);
  is('PSK31 40 m', await tune('40m'), { hz: 7070000, mode: 'USB' });
  b = await bar();
  is('in range', [b.state, /ok/.test(b.cls)], ['Radio on 7.070 MHz: in range for USA', true]);
  await shot('psk-us');
  b = await open('rtty');
  is('RTTY 20 m, LSB, dial above the signal', await tune('20m'), { hz: 14085210, mode: 'LSB' });
  for (const id of ['cw', 'olivia', 'contestia', 'jtty', 'thor', 'domino', 'mt63', 'throb', 'fsq', 'ifkp', 'navtex', 'wefax', 'sstv', 'mfsk', 'hell']) {
    b = await open(id);
    is(id + ': ' + b.list.length + ' frequencies, can tune, fits', [b.canTune, b.right, b.list[0].includes('MHz')], [true, true, true]);
  }
  await open('sstv');
  is('SSTV 40 m on LSB', await tune('40m · 7.171'), { hz: 7171000, mode: 'LSB' });
  await js("document.querySelector('.view.active .toolbar button.primary').click()");
  await sleep(1500);
  is('SSTV started: still LSB', radio.mode, 'LSB');
  await shot('sstv-us');
  await js("[...document.querySelectorAll('.view.active .toolbar button')].find(x => x.textContent === 'Stop')?.click()");
  await open('freedv');
  is('FreeDV 20 m', await tune('20m · 14.236'), { hz: 14236000, mode: 'USB' });
  is('FreeDV 60 m channel is USB', await tune('60m'), { hz: 5403500, mode: 'USB' });
  await shot('voice-us');
  b = await open('ft8');
  is('FT8 has 60 m in the USA', b.list.some(x => x.startsWith('60m')), true);
  is('FT8 40 m', await tune('40m'), { hz: 7074000, mode: 'PKTUSB' });
  is('FT8 screen follows', await js("document.querySelector('.view.active .dial').textContent"), '7.074 MHz USB');
  await shot('ft8-us');
  is('FT8 has one frequency list', await js("[...document.querySelectorAll('.view.active select')].filter(s => [...s.options].some(o => o.text.includes('7.074'))).length"), 1);
  // choosing in the list is enough, no button
  const pick = async start => { await js(`(() => { const s = document.querySelector('.view.active .freq-bar select'); s.value = [...s.options].find(o => o.text.startsWith('${start}')).value; s.dispatchEvent(new Event('change')); })()`); await sleep(900); };
  await pick('20m');
  is('FT8: choosing 20 m moves the radio', [radio.hz, await js("document.querySelector('.view.active .dial').textContent")], [14074000, '14.074 MHz USB']);
  await js(`(() => { const s = [...document.querySelectorAll('.view.active .ft8-bar select')][0]; s.value = 'FT4'; s.dispatchEvent(new Event('change')); })()`);
  await sleep(900);
  is('FT4: the list follows', [(await bar()).value, radio.hz], ['14080000 USB', 14080000]);
  await js(`(() => { const s = [...document.querySelectorAll('.view.active .ft8-bar select')][0]; s.value = 'FT8'; s.dispatchEvent(new Event('change')); })()`);
  await sleep(900);
  is('the standard ones are named', (await bar()).list.every(x => x.includes(' · STD')), true);
  // my own frequency: added in MHz, listed by its name, gone to like the others
  await js("[...document.querySelectorAll('.view.active .freq-bar button')].find(x => x.textContent.startsWith('My freq')).click()");
  await js(`(() => { const d = document.querySelector('#freq-dialog'), i = d.querySelectorAll('input'); i[0].value = '14.090'; i[1].value = 'K1ABC'; d.querySelector('button[type=submit]').click(); })()`);
  await sleep(600);
  await shot('my-freqs');
  await js("document.querySelector('#freq-dialog').close()");
  b = await bar();
  is('my frequency is listed', [b.list.at(-1), b.right], ['20m · 14.090 MHz USB · K1ABC', true]);
  await pick('20m · 14.090');
  is('my frequency: the radio goes there', [radio.hz, (await bar()).value], [14090000, '14090000 USB']);
  await shot('ft8-mine');
  await country('US');
  is('my frequency is still there after Settings', (await bar()).list.at(-1), '20m · 14.090 MHz USB · K1ABC');
  await js("[...document.querySelectorAll('.view.active .freq-bar button')].find(x => x.textContent.startsWith('My freq')).click()");
  await js("document.querySelector('#freq-dialog .my-freq button').click()"); await sleep(600);
  await js("document.querySelector('#freq-dialog').close()");
  is('my frequency removed; the dial is still shown', (await bar()).list.filter(x => !x.includes(' · STD')), ['14.090 MHz · set now']);
  await pick('60m');
  await country('GB');
  b = await bar();
  is('UK: no FT8 on 60 m', b.list.some(x => x.startsWith('60m')), false);
  is('UK: a dial that is not in the list is shown', [b.list.at(-1).endsWith('set now'), b.value.split(' ')[0]], [true, String(radio.hz)]);
  is('UK: the bar fits', b.right, true);
  await country('FR');
  await open('psk');
  is('France: 40 m PSK is 7.040', (await bar()).list.filter(x => x.startsWith('40m')), ['40m · 7.040 MHz USB']);
  radio.hz = 7_250_000;
  await js("document.querySelector('.view.active .toolbar button.primary').click()");
  b = await waitFor(async () => { const x = await bar(); return /7\.250/.test(x.state) && x; }, 9000);
  is('France: 7.250 MHz is out of range', b && [b.state, /bad/.test(b.cls)], ['Radio on 7.250 MHz: out of range for France', true]);
  await shot('psk-fr-out');
  console.log('FREQBAR OK');
  app.exit(0);
}
