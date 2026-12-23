/**
 * File Name housekeeping.ts
 * NA7KR Packet Suite - FBB-NG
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
 * Part of : Program core
 * Purpose : The daily clean-up, and the daily white pages update.
 *
 * Daily maintenance, FBB's EPURMESS + WP update generation.
 */
import { Bbs, baseCall, partnerKey } from './core';
import { bus } from './bus';
import { originDate } from './msgfilter';

const DAY = 86_400_000;

/** The time a message's age is counted from: when it arrived here, or (expireFrom 'origin') when it was first sent. */
export function ageFrom(m: { received: number; headers: string }, mode: 'received' | 'origin' | undefined): number {
  return mode === 'origin' ? originDate(m.headers) ?? m.received : m.received;
}

/** Kill what is too old, remove what was killed long ago, and send the WP updates. The web console and PURGE run it too. */
export function runHousekeeping(bbs: Bbs) {
  const h = bbs.cfg.housekeeping;
  const st = bbs.store;
  const now = Date.now();
  let killed = 0, purged = 0;

  // bulletins by age, with per-category (TO field) lifetimes
  for (const m of st.listMessages({ type: 'B', status: ['$', 'F', 'Y', 'N'] })) {
    const days = h.bulletinDaysByTo[m.to_call] ?? h.bulletinDays;
    if (days > 0 && now - ageFrom(m, h.expireFrom) > days * DAY) { st.setStatus(m.num, 'K'); killed++; }
  }
  // private / NTS: read or forwarded, and unread
  for (const m of st.listMessages({ status: ['Y', 'F'], excludeStatus: [] }).filter(m => m.type !== 'B')) {
    if (h.privateReadDays > 0 && now - m.changed > h.privateReadDays * DAY) { st.setStatus(m.num, 'K'); killed++; }
  }
  for (const m of st.listMessages({ status: ['N'] }).filter(m => m.type !== 'B')) {
    if (h.privateUnreadDays > 0 && now - ageFrom(m, h.expireFrom) > h.privateUnreadDays * DAY) { st.setStatus(m.num, 'K'); killed++; }
  }
  // killed messages are removed for good after a grace period (BIDs are kept for dupe checks)
  for (const m of st.listMessages({ status: ['K'] })) {
    if (now - m.changed > h.killedPurgeDays * DAY) { st.deleteMessage(m.num); purged++; }
  }
  const bids = st.purgeBids(now - h.bidKeepDays * DAY);
  st.db.prepare(`DELETE FROM connects WHERE start < ?`).run(now - 180 * DAY);
  st.db.prepare(`DELETE FROM heard WHERE last < ?`).run(now - 30 * DAY);
  st.db.exec('PRAGMA optimize');

  if (bbs.cfg.wp.enabled && bbs.cfg.wp.sendUpdates) sendWpUpdates(bbs);

  st.kvSet('housekeeping.last', String(now));
  bus.info('housekeeping', `done: ${killed} killed, ${purged} purged, ${bids} old BIDs dropped`);
  bus.emit('stats:changed');
  return { killed, purged, bids };
}

/** One WP update message per partner with the local changes since the last run. */
export function sendWpUpdates(bbs: Bbs) {
  const since = Number(bbs.store.kvGet('wp.lastSent') ?? 0);
  const local = bbs.store.wpChangedSince(since, 'U');
  if (!local.length) return;
  const p2 = (n: number) => String(n).padStart(2, '0');
  const lines = local.map(e => {
    const d = new Date(e.updated);
    return `On ${p2(d.getUTCFullYear() % 100)}${p2(d.getUTCMonth() + 1)}${p2(d.getUTCDate())} ${e.call}/U @ ${e.home_bbs || bbs.hierarchy} zip ${e.zip || '?'} ${e.name || '?'} ${e.qth || '?'}`;
  });
  const partners = bbs.cfg.forwarding.partners.filter(x => x.enabled);
  for (const p of partners) {
    // a BBS knows itself by its call without the SSID, unless that is another partner of ours
    const base = baseCall(p.call);
    const at = partners.some(x => x !== p && partnerKey(x.call) === base) ? partnerKey(p.call) : base;
    bbs.post({ type: 'P', from: bbs.mailCall, to: bbs.cfg.wp.updateTo || 'WP', at, subject: 'WP Update', body: lines.join('\n') });
  }
  bbs.store.kvSet('wp.lastSent', String(Date.now()));
}

/** Once a day in the hour that is set, by this computer's own time. */
export function scheduleHousekeeping(bbs: Bbs) {
  bus.on('housekeeping:run', () => { try { runHousekeeping(bbs); } catch (e) { bus.error('housekeeping', (e as Error).message); } });
  setInterval(() => {
    const d = new Date();
    const last = Number(bbs.store.kvGet('housekeeping.last') ?? 0);
    if (d.getHours() === bbs.cfg.housekeeping.hour && Date.now() - last > 20 * 3600_000) bus.emit('housekeeping:run');
  }, 5 * 60_000);
}
