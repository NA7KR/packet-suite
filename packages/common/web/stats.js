/**
 * File Name stats.js
 * NA7KR Packet Suite - Common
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
 * Part of : Shared web pages
 * Purpose : The parts the Stats pages are made of: charts, tables and the buttons for the range.
 */
'use strict';
/* The Stats page of URONode-NG, FBB-NG and Chat-NG (the same look as DXCluster-NG's), and the
   Settings → MySQL archive card. Copied into each app's web folder at build time; keep one copy.
   Uses the app's own h(), card(), get(), api(), guard(), actions(), toast() and field(). */

const STATS_RANGES = { day: 'Day', week: 'Week', month: 'Month', year: 'Year', years: 'All years' };
const STATS_PER = { day: 'hour', week: 'day', month: 'day', year: 'month', years: 'year' };
const STATS_SVG = 'http://www.w3.org/2000/svg';
let statsRange = 'day';

/** Make an SVG element, as h() does for HTML. */
function statsSvg(tag, attrs, ...kids) {
  const el = document.createElementNS(STATS_SVG, tag);
  for (const [k, v] of Object.entries(attrs || {})) el.setAttribute(k, v);
  for (const k of kids) el.append(k instanceof Node ? k : document.createTextNode(String(k)));
  return el;
}
const statsN = n => Number(n || 0).toLocaleString();
const statsDay = t => new Date(t).toISOString().slice(0, 10);
/** "3h05" / "2d 4h" from seconds */
function statsSecs(s) {
  s = Math.round(s || 0);
  const p = n => String(n).padStart(2, '0');
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h${p(Math.floor((s % 3600) / 60))}`;
  return `${Math.floor(s / 86400)}d ${Math.floor((s % 86400) / 3600)}h`;
}

/** Bar chart of one value per time bucket (stacked when value returns several), with a hover title per bar. */
function statsBars(s, values, tipOf, colors = ['var(--accent)', 'var(--bull)', 'var(--muted)']) {
  const W = 900, H = 220, L = 48, B = 24, T = 10;
  const keys = s.keys, r = s.range;
  const vals = keys.map((k, i) => [].concat(values(i)));
  const max = Math.max(1, ...vals.map(v => v.reduce((a, b) => a + b, 0)));
  const nice = (() => { const p = 10 ** Math.floor(Math.log10(max)); for (const m of [1, 2, 2.5, 5, 10]) if (m * p >= max) return m * p; return max; })();
  const n = keys.length, slot = (W - L) / n, bw = Math.max(2, slot * 0.72);
  const g = statsSvg('svg', { viewBox: `0 0 ${W} ${H}`, class: 'chart', role: 'img' });
  for (let i = 0; i <= 4; i++) {
    const y = T + (H - T - B) * (1 - i / 4);
    g.append(statsSvg('line', { x1: L, x2: W, y1: y, y2: y, class: 'grid-line' }),
      statsSvg('text', { x: L - 6, y: y + 4, 'text-anchor': 'end', class: 'axis' }, statsN(Math.round(nice * i / 4))));
  }
  const every = Math.ceil(n / 12);
  const short = k => r === 'day' ? k.slice(11) + 'Z' : r === 'year' ? k.slice(0, 7) : r === 'years' ? k : k.slice(5);
  keys.forEach((k, i) => {
    const x = L + i * slot + (slot - bw) / 2;
    let base = H - B;
    vals[i].forEach((v, j) => {
      const hgt = (H - T - B) * v / nice;
      if (v) g.append(statsSvg('rect', { x, y: base - hgt, width: bw, height: Math.max(hgt, 1), rx: 2, fill: colors[j % colors.length] },
        statsSvg('title', {}, `${k}${r === 'day' ? 'Z' : ''}: ${tipOf(i)}`)));
      base -= hgt;
    });
    if (i % every === 0) g.append(statsSvg('text', { x: x + bw / 2, y: H - 6, 'text-anchor': 'middle', class: 'axis' }, short(k)));
  });
  return h('div', { class: 'chart-wrap' }, g);
}

/** Ranked list with a proportional bar behind each row. */
function statsRank(rows, name = x => x.k, extra = null, value = x => x.n) {
  if (!rows || !rows.length) return h('div', { class: 'empty' }, 'Nothing in this period.');
  const max = Math.max(1, ...rows.map(value));
  return h('div', { class: 'rank' }, rows.map(x => h('div', { class: 'rank-row' },
    h('span', { class: 'rank-bar', style: { width: `${(100 * value(x) / max).toFixed(1)}%` } }),
    h('span', { class: 'rank-k' }, name(x)), extra ? h('span', { class: 'muted rank-x' }, extra(x)) : null, h('span', { class: 'rank-n' }, statsN(value(x))))));
}

/** Colour key for a stacked chart, for the card head: statsKey('in', 'out'). */
function statsKey(...labels) {
  const colors = ['var(--accent)', 'var(--bull)', 'var(--muted)'];
  return h('span', { class: 'chart-key' }, labels.map((l, i) => h('span', {}, h('i', { style: { background: colors[i % colors.length] } }), l)));
}

function statsTile(k, v, sub, accent) {
  return h('div', { class: 'card stat' + (accent ? ' accent' : '') }, h('div', { class: 'k' }, k), h('div', { class: 'v' }, statsN(v)), h('div', { class: 's' }, sub));
}

/** Where the numbers came from, under the page. */
function statsSource(s, what) {
  return h('div', { class: 'muted' }, s.source === 'mysql'
    ? `From the MySQL archive (${what} since ${statsDay(s.since)}). Times are UTC.`
    : `From this app's own database, which keeps ${what} for ${s.keepDays} days${s.since < s.generated ? ` (oldest ${statsDay(s.since)})` : ''}. Times are UTC.` +
      (s.range === 'years' ? ' Longer periods need the MySQL archive (Settings).' : ''));
}

/** "Logins by user" card (the server sends users to the sysop only). */
function statsUsersCard(s) {
  return s.users ? card('Logins by user', statsRank(s.users, x => x.k, x => x.secs >= 1 ? statsSecs(x.secs) + ' on' : '—')) : null;
}

/**
 * The page: range buttons, then draw(s, per) for /api/stats?range=… .
 * draw returns the cards; the range is kept in the address (#/stats?r=week) and while the page is open.
 */
async function statsPage(view, draw) {
  const want = new URLSearchParams(location.hash.split('?')[1] || '').get('r');
  let range = STATS_RANGES[want] ? want : statsRange;
  const tabs = h('div', { class: 'filters' });
  const body = h('div', { class: 'grid' });
  const drawTabs = () => tabs.replaceChildren(...Object.entries(STATS_RANGES).map(([k, t]) =>
    h('button', { class: 'btn small' + (k === range ? ' sel' : ''), type: 'button', onclick: () => { range = k; statsRange = k; drawTabs(); load(); } }, t)));
  const load = guard(async () => {
    body.replaceChildren(h('div', { class: 'muted' }, 'Counting…'));
    const s = await get('/api/stats?range=' + range);
    body.replaceChildren(...draw(s, STATS_PER[range]).filter(Boolean));
  });
  actions(h('button', { class: 'btn', onclick: () => load() }, 'Refresh'));
  view.replaceChildren(tabs, body);
  drawTabs();
  await load();
}

/** Settings → MySQL archive: the switch, the connection, Test, and how far along the copy is. */
function mysqlArchiveCard(cfg, what) {
  const state = h('div', { class: 'muted full' }, 'Checking…');
  const result = h('div', { class: 'full' });
  get('/api/mysql/status').then(a => {
    state.textContent = !a.enabled ? `Off: ${what} stay in this app's own database only (about a year).`
      : a.connected ? `On and connected. ${statsN(a.rows)} rows in MySQL${a.since ? ' since ' + statsDay(a.since) : ''}${a.behind ? `, ${statsN(a.behind)} still to copy` : ', all copied'}.`
      : `On, but not connected${a.error ? ': ' + a.error : ''}. ${statsN(a.behind)} rows waiting; they are sent when it connects.`;
  }).catch(() => { state.textContent = ''; });
  const test = h('button', { class: 'btn', type: 'button', onclick: guard(async () => {
    result.textContent = 'Testing…';
    result.textContent = (await api('POST', '/api/mysql/test', cfg.mysql)).result;
  }) }, 'Test connection');
  return card('MySQL archive (stats, kept for years)', h('div', { class: 'card-body form-grid' },
    field(cfg, 'mysql.enabled', `Copy ${what} to MySQL / MariaDB (the Stats page then reads from it)`, 'check', null, 'full'),
    field(cfg, 'mysql.host', 'Server'), field(cfg, 'mysql.port', 'Port', 'number'), field(cfg, 'mysql.database', 'Database'),
    field(cfg, 'mysql.user', 'User'), field(cfg, 'mysql.password', 'Password', 'password'),
    h('div', { class: 'full', style: { display: 'flex', gap: '10px', alignItems: 'center' } }, test, h('span', { class: 'muted' }, 'creates the table if it is missing; Save to switch it on')),
    result, state));
}
