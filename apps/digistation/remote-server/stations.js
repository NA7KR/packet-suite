/**
 * File Name stations.js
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
 * Part of : Introduction server – Remote access
 * Purpose : The list of stations that may use the server.
 *
 * The stations that may use the introduction server, in one JSON file:
 *   { "W1AW": { "key": "<SHA-256 of the station's key, hex>", "state": "waiting" | "ok", "since": "2026-12-19T…" } }
 * A station that is new is added as "waiting" by the server and can't be reached until it is approved (admin.js). A callsign
 * belongs to the first key it came with: another station can't take it until it is removed from the list.
 */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const CALL = /^(?=.{3,9}$)[A-Z0-9]{0,3}\d[A-Z0-9]{0,4}[A-Z](-\d{1,2})?$/;
const MAX_WAITING = 200, WAITING_MS = 30 * 86400000;
const hash = k => crypto.createHash('sha256').update(k).digest('hex');

/** The stations that may use this server, in one JSON file that `admin` also changes. */
class Stations {
  constructor(file) { this.file = file; this.stamp = ''; this.all = {}; this.version = 0; this.reload(); }
  /** Read the file again when it changed; true when it did. `version` counts the changes, for whoever looks only now and then. */
  reload() {
    let st;
    try { st = fs.statSync(this.file); } catch { const had = this.stamp !== ''; this.stamp = ''; this.all = {}; if (had) this.version++; return had; }
    const stamp = `${st.mtimeMs} ${st.size} ${st.ino}`;
    if (stamp === this.stamp) return false;
    let parsed;
    // a damaged or half-written stations.json must not crash the gateway: keep the last good list and
    // try again when the file changes. Log once per bad version, not every reload.
    try { parsed = JSON.parse(fs.readFileSync(this.file, 'utf8')); }
    catch (e) { console.error(`stations.json could not be read, keeping the last good list: ${e.message}`); this.stamp = stamp; return false; }
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) { console.error('stations.json is not an object, keeping the last good list'); this.stamp = stamp; return false; }
    this.all = parsed;
    this.stamp = stamp;
    this.version++;
    return true;
  }
  /** Writes the file in one step, so that nobody reads half of it. */
  save() {
    const tmp = path.join(path.dirname(this.file), `.stations-${process.pid}.tmp`);
    fs.writeFileSync(tmp, JSON.stringify(this.all, null, 1) + '\n', { mode: 0o640 });
    fs.renameSync(tmp, this.file);
    this.stamp = ''; this.reload();
  }
  /** 'ok', 'waiting', or undefined for a call it does not know. */
  state(call) { return Object.hasOwn(this.all, call) ? this.all[call].state : undefined; }
  /** 'ok' or 'waiting' (its own key), 'other' (the callsign is another station's), 'new' */
  check(call, key) {
    this.reload();
    if (!Object.hasOwn(this.all, call)) return 'new';
    const a = Buffer.from(this.all[call].key, 'hex'), b = Buffer.from(hash(key), 'hex');
    return a.length === b.length && crypto.timingSafeEqual(a, b) ? this.all[call].state : 'other';
  }
  /** Puts a new station on the waiting list; false when the list is full. Only a hash of its key is kept. */
  add(call, key) {
    this.reload();
    const old = Date.now() - WAITING_MS;
    for (const [c, s] of Object.entries(this.all)) if (s.state === 'waiting' && Date.parse(s.since) < old) delete this.all[c];
    if (Object.values(this.all).filter(s => s.state === 'waiting').length >= MAX_WAITING) return false;
    this.all[call] = { key: hash(key), state: 'waiting', since: new Date().toISOString() };
    this.save();
    return true;
  }
  /** Lets a waiting station in; false when the call is not known. */
  approve(call) { this.reload(); if (!this.state(call)) return false; this.all[call].state = 'ok'; this.all[call].approved = new Date().toISOString(); this.save(); return true; }
  /** Takes a station off; false when the call is not known. */
  remove(call) { this.reload(); if (!this.state(call)) return false; delete this.all[call]; this.save(); return true; }
}
module.exports = { Stations, CALL };
