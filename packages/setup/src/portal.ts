/**
 * File Name portal.ts
 * NA7KR Packet Suite - Setup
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
 * Part of : Setup
 * Purpose : The landing page of the station on port 8070.
 *
 * packet-portal: the suite's landing page. One small web page for the station: each installed app with its
 * call and alias, whether it is running (its telnet port answers), how to connect, and a link to its web
 * console. It reads the setup answers (<data-root>/packet-suite/setup.json) on every request, so a new
 * setup run shows up without a restart. No sign-in here: it shows nothing that isn't public.
 *
 *   node portal.js [--data-root /var/lib] [--port 8070] [--bind 0.0.0.0]
 */
import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import { APPS, AppKey, Answers } from './configs';

const arg = (name: string, def: string) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : def; };
const dataRoot = arg('--data-root', process.platform === 'win32' ? path.join(process.env.ProgramData ?? 'C:\\ProgramData', 'PacketSuite') : '/var/lib');
const port = Number(arg('--port', '8070'));
const bind = arg('--bind', '0.0.0.0');

const esc = (s: string) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));

// ---- "a new version is available": the downloads page publishes latest.json; checked at most every 6 hours

export const LATEST_URL = 'https://packet.na7kr.radio/downloads/latest.json';
export const DOWNLOADS_URL = 'https://packet.na7kr.radio/downloads.html';
/** The newest release, from the downloads page. */
export interface Latest { version: string; date?: string }
/** The version here and the newest one. */
export interface VersionInfo { installed: string; latest: Latest | null }

/** The suite's version, from the top package.json (installed as <suite>/package.json). */
export function installedVersion(): string {
  try { return String(JSON.parse(fs.readFileSync(path.resolve(__dirname, '..', '..', '..', 'package.json'), 'utf8')).version ?? ''); } catch { return ''; }
}

/** Is release `a` newer than `b`? x.y.z compared as numbers; a build with a suffix (0.1.2-dev.1, 0.1.2~dev.1) is older than the release. */
export function newer(a: string, b: string): boolean {
  const split = (v: string) => { const m = /^(\d+(?:\.\d+)*)(.*)$/.exec(String(v ?? '').trim()); return m ? { n: m[1].split('.').map(Number), pre: m[2] } : null; };
  const x = split(a), y = split(b);
  if (!x || !y) return false;
  for (let i = 0; i < Math.max(x.n.length, y.n.length); i++) {
    const d = (x.n[i] ?? 0) - (y.n[i] ?? 0);
    if (d) return d > 0;
  }
  return !x.pre && !!y.pre;
}

let latestCache: { at: number; latest: Latest | null } = { at: 0, latest: null };
const SIX_HOURS = 6 * 3_600_000;
/** Ask for the newest release, every six hours at most. It never makes the page fail. */
async function latestRelease(installed: string): Promise<Latest | null> {
  if (Date.now() - latestCache.at < SIX_HOURS) return latestCache.latest;
  latestCache.at = Date.now();
  try {
    const r = await fetch(LATEST_URL, { signal: AbortSignal.timeout(5000), headers: { 'user-agent': `packet-suite/${installed || '?'}` } });
    const j = r.ok ? await r.json() as { version?: unknown; date?: unknown } : null;
    if (j && typeof j.version === 'string' && /^\d+(\.\d+)*$/.test(j.version)) latestCache.latest = { version: j.version, date: typeof j.date === 'string' ? j.date : undefined };
  } catch {
    latestCache.at = Date.now() - SIX_HOURS + 30 * 60_000; // offline or blocked: try again in half an hour
  }
  return latestCache.latest;
}

/** The station, read again for every visitor. */
function answers(): Answers | null {
  try { return JSON.parse(fs.readFileSync(path.join(dataRoot, 'packet-suite', 'setup.json'), 'utf8')); } catch { return null; }
}

/** Does something answer on this port of this computer? */
function up(p: number): Promise<boolean> {
  return new Promise(resolve => {
    const s = net.connect({ host: '127.0.0.1', port: p });
    const done = (ok: boolean) => { s.destroy(); resolve(ok); };
    s.setTimeout(800, () => done(false));
    s.once('connect', () => done(true));
    s.once('error', () => done(false));
  });
}

const PORTS: Record<AppKey, (a: Answers) => { telnet: number; web: number }> = {
  bbs: a => ({ telnet: a.ports.bbs, web: a.ports.bbsWeb }),
  node: a => ({ telnet: a.ports.node, web: a.ports.nodeWeb }),
  cluster: a => ({ telnet: a.ports.cluster, web: a.ports.clusterWeb }),
  chat: a => ({ telnet: a.ports.chat, web: a.ports.chatWeb }),
};
const COLORS: Record<AppKey, string> = { bbs: '#2563eb', cluster: '#059669', node: '#d97706', chat: '#9333ea' };

/** The notice and footer line about versions. */
export function versionHtml(v: VersionInfo | undefined): { banner: string; footer: string } {
  if (!v) return { banner: '', footer: '' };
  const banner = v.latest && v.installed && newer(v.latest.version, v.installed)
    ? `<div class="update"><b>A new version is available: ${esc(v.latest.version)}</b>${v.latest.date ? ` (${esc(v.latest.date)})` : ''}. This station runs ${esc(v.installed)}. <a href="${DOWNLOADS_URL}">Release notes and download</a></div>`
    : '';
  const footer = v.installed ? `<p class="note">Packet Suite ${esc(v.installed)}${v.latest && !banner ? ' · up to date' : ''}</p>` : '';
  return { banner, footer };
}

/** The page: a card for each app. */
export async function page(a: Answers | null, host: string, ver?: VersionInfo): Promise<string> {
  const vh = versionHtml(ver);
  if (!a) return shell('Packet station', `${vh.banner}<p>Not set up yet. Run <code>sudo packet-suite-setup</code> on this computer.</p>${vh.footer}`);
  const hostOnly = host.replace(/:\d+$/, '').replace(/^\[|\]$/g, '') || 'localhost';
  const cards = await Promise.all(APPS.filter(x => a.apps.includes(x.key)).map(async x => {
    const p = PORTS[x.key](a);
    const call = a.ssid[x.key] ? `${a.call}-${a.ssid[x.key]}` : a.call;
    const alias = { bbs: a.bbsAlias, node: a.nodeAlias, cluster: a.clusterAlias, chat: a.chatAlias }[x.key];
    const running = await up(p.telnet);
    const web = a.webOnLan || /^(localhost|127\.|::1)/.test(hostOnly) ? `http://${hostOnly.includes(':') ? `[${hostOnly}]` : hostOnly}:${p.web}/` : '';
    const extra = x.key === 'node' ? `<dt>AXUDP</dt><dd><code>${esc(a.hostName)}</code> UDP ${a.ports.axudp}</dd>` : '';
    return `<div class="card"><h2><span class="dot" style="background:${COLORS[x.key]}"></span>${esc(alias)}:${esc(call)}</h2>
      <p class="sub">${esc(x.label)} · <span class="${running ? 'ok' : 'down'}">${running ? 'running' : 'not running'}</span></p>
      <dl><dt>Telnet</dt><dd><code>${esc(a.hostName)} ${p.telnet}</code></dd>${extra}</dl>
      ${web ? `<a class="btn" style="background:${COLORS[x.key]}" href="${esc(web)}">Open the web console</a>` : '<p class="note">Web console: on the station computer only.</p>'}</div>`;
  }));
  const title = `${a.call} packet station`;
  return shell(title, `${vh.banner}<p class="lead">${esc([a.name, a.qth, a.locator].filter(Boolean).join(' · '))}</p><div class="grid">${cards.join('')}</div>
    <p class="note">One password per user works in every app. New here? Connect by telnet with your callsign, or ask ${esc(a.call)} for an account.</p>${vh.footer}`);
}

/** The HTML around it. */
function shell(title: string, body: string) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title><style>
:root{--bg:#f8fafc;--fg:#0f172a;--card:#fff;--line:#e2e8f0;--muted:#64748b}
@media (prefers-color-scheme:dark){:root{--bg:#0b1220;--fg:#e2e8f0;--card:#111a2e;--line:#1e293b;--muted:#94a3b8}}
body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.5 system-ui,sans-serif}
.wrap{max-width:960px;margin:0 auto;padding:24px 16px}h1{margin:0 0 4px;font-size:26px}.lead{color:var(--muted);margin:0 0 20px}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:14px}
.card{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:16px}
.card h2{font-size:18px;margin:0 0 2px;display:flex;align-items:center;gap:8px}.dot{width:10px;height:10px;border-radius:50%;display:inline-block}
.sub{color:var(--muted);font-size:14px;margin:0 0 10px}.ok{color:#16a34a}.down{color:#dc2626}
dl{display:grid;grid-template-columns:auto 1fr;gap:4px 10px;margin:0 0 12px;font-size:14px}dt{color:var(--muted)}dd{margin:0}
code{font-size:13px}.btn{display:inline-block;color:#fff;text-decoration:none;padding:7px 12px;border-radius:8px;font-size:14px}
.note{color:var(--muted);font-size:14px}
.update{background:#2563eb18;border:1px solid #2563eb;border-radius:12px;padding:12px 14px;margin:0 0 18px;font-size:15px}.update a{font-weight:600}</style></head><body><div class="wrap"><h1>${esc(title)}</h1>${body}</div></body></html>`;
}

if (require.main === module) {
  http.createServer(async (req, res) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405).end(); return; }
    if ((req.url ?? '/').split('?')[0] !== '/') { res.writeHead(404, { 'content-type': 'text/plain' }).end('not found'); return; }
    const a = answers();
    const installed = installedVersion();
    const ver: VersionInfo = { installed, latest: a?.updateCheck === false ? null : await latestRelease(installed) };
    const html = await page(a, req.headers.host ?? 'localhost', ver);
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }).end(req.method === 'HEAD' ? undefined : html);
  }).listen(port, bind, () => console.log(`packet-portal: http://${bind}:${port}/ (setup answers from ${path.join(dataRoot, 'packet-suite', 'setup.json')})`));
}
