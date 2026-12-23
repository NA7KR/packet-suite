/**
 * File Name sw.js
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
 * Part of : User interface – Main window
 * Purpose : Service worker for the web interface as a phone app.
 *
 * Service worker for the web interface installed as a phone app (PWA). It caches nothing the
 * station sends: every page and file comes from DigiStation as before. When DigiStation can't be
 * reached (computer off, phone away from home without the VPN) the app shows a short page saying
 * so, instead of the browser's own error.
 */
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));

const OFFLINE = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>DigiStation</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0b1120;color:#e2e8f0;font:16px system-ui,sans-serif;text-align:center}
div{max-width:22em;padding:24px}b{color:#38bdf8}button{margin-top:16px;padding:10px 18px;border:0;border-radius:8px;background:#38bdf8;color:#0b1120;font:inherit}</style>
</head><body><div><p><b>◆ DigiStation</b> can't be reached.</p>
<p>Check that DigiStation is running with web access on, and that this phone is on your network (or the VPN).</p>
<button onclick="location.reload()">Try again</button></div></body></html>`;

self.addEventListener('fetch', e => {
  if (e.request.mode !== 'navigate') return; // everything else straight to the network
  e.respondWith(fetch(e.request).catch(() =>
    new Response(OFFLINE, { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } })));
});
