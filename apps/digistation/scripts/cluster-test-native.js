/**
 * File Name cluster-test-native.js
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
 * Purpose : DigiStation's own cluster window, for cluster-test.js.
 *
 * The native DX cluster window part of cluster-test.js.
 */
module.exports = async function nativeTest({ mjs, others, waitFor, sleep, shot, dxcSend, dxcOut, radio }) {
  const fail = m => { throw new Error(m); };
  const watchesOnServer = async () => {
    const before = dxcOut().length;
    dxcSend('watches');
    const line = await waitFor(() => { const m = /WATCHES (\[.*\])/.exec(dxcOut().slice(before)); return m && m[1]; }, 5000);
    return JSON.parse(line || '[]');
  };

  await mjs(`[...document.querySelectorAll('.profile')].find(p => p.textContent.includes('(telnet)')).click()`);
  const w = await waitFor(() => others()[0]);
  if (!w) throw new Error('native window did not open');
  const js = code => w.webContents.executeJavaScript(code);
  if (!(await waitFor(() => js(`document.querySelector('#conn-state').classList.contains('up')`), 15000))) {
    return fail('native: not connected ' + await js(`document.querySelector('#conn-state').textContent + ' | ' + document.querySelector('#conn-state').title`));
  }

  // live spots: country, flag, band, mode, and tune on click
  dxcSend('spot|21074.0|JA1XYZ|FT8 -12');
  dxcSend('spot|14195.0|3Y0K|up 5 ssb');
  if (!(await waitFor(() => js(`[...document.querySelectorAll('table.spots tbody tr')].some(r => r.textContent.includes('3Y0K') && r.textContent.includes('Antarctica') && r.querySelector('img.flag'))`), 15000))) {
    return fail('native: spot with country and flag not shown\n--- telnet text:\n' + (await js(`window.dxc.hello().then(x => x.text + '\\n--- spots: ' + x.spots.length)`)).slice(-1500));
  }
  await js(`[...document.querySelectorAll('button.tune')].find(b => b.textContent === '21074.0').click()`);
  if (!(await waitFor(() => radio.freq === 21_074_000 && radio.mode === 'PKTUSB', 8000))) return fail(`native: FT8 spot not tuned to the 15 m FT8 dial (${radio.freq} ${radio.mode})`);
  await js(`[...document.querySelectorAll('button.tune')].find(b => b.textContent === '14195.0').click()`);
  if (!(await waitFor(() => radio.freq === 14_195_000 && radio.mode === 'USB', 8000))) return fail(`native: SSB spot not tuned (${radio.freq} ${radio.mode})`);
  console.log('native spots OK — telnet login, country and flag, FT8 spot to the 21074.0 dial in data mode, SSB in USB');

  // watch list: added here -> on the cluster
  await js(`window.dxc.watchAdd({ kind: 'call', value: '3Y0*', bands: [], modes: [] })`);
  if (!(await waitFor(async () => (await watchesOnServer()).includes('call:3Y0*'), 15000))) return fail('sync: a watch added in DigiStation did not reach the cluster');
  if (!(await waitFor(() => js(`[...document.querySelectorAll('table.spots tbody tr.hit')].some(r => r.textContent.includes('3Y0K'))`), 8000))) {
    await js(`document.querySelector('#nav a[data-view=spots]').click()`);
    if (!(await waitFor(() => js(`[...document.querySelectorAll('table.spots tbody tr.hit')].some(r => r.textContent.includes('3Y0K'))`), 5000))) return fail('watch: matching spot not marked ★');
  }
  await shot(w, 'dxc-native.png');
  // added on the cluster -> here
  dxcSend('addwatch|VP8*');
  await js(`window.dxc.sync()`);
  if (!(await waitFor(() => js(`window.dxc.hello().then(x => x.watches.some(w => w.value === 'VP8*'))`), 10000))) return fail('sync: a watch added on the cluster did not come to DigiStation');
  // deleted here -> gone there
  await js(`window.dxc.hello().then(x => window.dxc.watchDelete(x.watches.find(w => w.value === '3Y0*').id))`);
  if (!(await waitFor(async () => { const s = await watchesOnServer(); return s.includes('call:VP8*') && !s.includes('call:3Y0*'); }, 15000))) return fail('sync: a watch deleted in DigiStation is still on the cluster: ' + JSON.stringify(await watchesOnServer()));
  const exp = JSON.parse(await js(`window.dxc.watchExport()`));
  if (exp.format !== 'dxcluster-ng-watch-list' || exp.watches.length !== 1 || exp.watches[0].value !== 'VP8*') return fail('export: ' + JSON.stringify(exp));
  await js(`document.querySelector('#nav a[data-view=watch]').click()`);
  await sleep(600);
  await shot(w, 'dxc-native-watch.png');
  const status = await js(`document.querySelector('#view').innerText`);
  if (!/Shared with 127\.0\.0\.1:\d+ both ways/.test(status)) return fail('watch page: no sync status\n' + status.slice(0, 400));
  console.log('watch list OK — added here reaches the cluster, added there comes here, deleted here goes there; ★ on matching spots; export');

  // the terminal: a command and its answer
  await js(`document.querySelector('#nav a[data-view=terminal]').click()`);
  await sleep(300);
  await js(`(() => { const i = document.querySelector('.term-input input'); i.value = 'sh/dx 5'; i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); })()`);
  if (!(await waitFor(() => js(`/3Y0K/.test(document.querySelector('pre.term').textContent.split('sh/dx 5').pop())`), 8000))) return fail('terminal: sh/dx answer not shown');
  console.log('terminal OK');
  w.close();
};
