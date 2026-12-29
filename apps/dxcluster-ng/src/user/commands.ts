/**
 * File Name commands.ts
 * NA7KR Packet Suite - DXCluster-NG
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
 * Part of : User session
 * Purpose : Every command a user can type.
 *
 * DXSpider's commands. Names are matched the DXSpider way: each part of
 * "show/dx" may be shortened ("sh/dx"), and the aliases from cmd/Aliases
 * (a, b, d, l, r, s, t, w, sh/c, set/nobeep …) work too.
 */
import { wrong, type UserSession } from './session';
import { checkPassword, hashPassword, LoginLimit, LOCKED_OUT } from '@na7kr/packet-common/dist/access';
import { Store, User, NODE_SORTS, FLAG_DEFAULTS, UserSort } from '../db';
import { cty } from '../prefix';
import { bandRanges, BANDS, REGIONS, bandOf } from '../bands';
import { compile, describe, FILTER_KINDS, parseFilters, passes } from '../filter';
import { SOFTWARE, VERSION } from '../protocol';
import { bus } from '../bus';
import {
  baseCall, bearingDistance, cldate, ztime, fmtLatLon, hhmm, isCallsign, isLocator, locatorToLatLon,
  latLonToLocator, sunTimes, uptime,
} from '../util';
import { HELP } from './help';

/** What a command does; `args` is what was typed after it. */
type Handler = (s: UserSession, args: string, name: string) => void | Promise<void>;
/** A command with the privilege it needs. */
interface Cmd { name: string; priv: number; run: Handler }

const commands: Cmd[] = [];
function def(name: string, priv: number, run: Handler) { commands.push({ name, priv, run }); }

/** cmd/Aliases: [regex on the first word, replacement command] */
const ALIASES: [RegExp, string][] = [
  [/^\?$/, 'apropos'],
  [/^a$/, 'announce'],
  [/^ann?o?u?n?c?e?\/full$/, 'announce full'],
  [/^ann?o?u?n?c?e?\/sysop$/, 'announce sysop'],
  [/^b$/, 'bye'], [/^exi?t?$/, 'bye'], [/^qu?i?t?$/, 'bye'],
  [/^dele?t?e?$/, 'kill'],
  [/^l$/, 'directory'], [/^ll$/, 'directory'], [/^lm$/, 'directory own'],
  [/^r$/, 'read'],
  [/^s$/, 'send'], [/^sp$/, 'send'], [/^s\/p$/, 'send'], [/^sb$/, 'send noprivate'],
  [/^t$/, 'talk'], [/^ta$/, 'talk'],
  [/^w$/, 'who'],
  [/^set\/home$/, 'set/homenode'],
  [/^set\/no(\w+)$/, 'unset/$1'],
  [/^set\/ski?m?m?e?r?$/, 'set/skimmer'],
  [/^sho?w?\/c$/, 'show/configuration'],
  [/^sho?w?\/co?n?\w*\/n\w*$/, 'show/configuration nodes'],
  [/^sho?w?\/u$/, 'show/users'],
  [/^sho?w?\/up$/, 'show/cluster'],
  [/^sho?w?\/sta?$/, 'show/station'],
  [/^sho?w?\/dx\/(\d+)$/, 'show/dx $1'],
  [/^sho?w?\/dx\/(\d+)-(\d+)$/, 'show/dx $1-$2'],
  [/^sho?w?\/myd?x?$/, 'show/dx filter'],
  [/^sho?w?\/myd?x?\/(\d+)$/, 'show/dx filter $1'],
  [/^sho?w?\/ww?v?\/(\d+)$/, 'show/wwv $1'],
  [/^shutd?\w*$/, 'shutdown'],
];

/** Find the command for what was typed; returns the command and any words an alias added. */
export function resolve(word: string): { cmd: Cmd; extra: string } | null {
  let w = word.toLowerCase();
  let extra = '';
  for (const [re, rep] of ALIASES) {
    const m = re.exec(w);
    if (m) {
      const r = rep.replace(/\$(\d)/g, (_, i) => m[Number(i)] ?? '');
      const sp = r.indexOf(' ');
      w = sp < 0 ? r : r.slice(0, sp);
      extra = sp < 0 ? '' : r.slice(sp + 1);
      break;
    }
  }
  const exact = commands.find(c => c.name === w);
  if (exact) return { cmd: exact, extra };
  const parts = w.split('/');
  const hit = commands.find(c => {
    const cp = c.name.split('/');
    return cp.length === parts.length && parts.every((p, i) => p && cp[i].startsWith(p));
  });
  return hit ? { cmd: hit, extra } : null;
}

/** Do what the user typed: find the command, check the privilege, run it. */
export async function runCommand(s: UserSession, line: string) {
  const user = s.user();
  if (Store.flag(user, 'echo') === false) { /* nothing: telnet clients echo themselves */ }
  const m = /^(\S+)\s*(.*)$/.exec(line.trim())!;
  let word = m[1], args = m[2];
  // DXSpider also accepts "sh dx" for "sh/dx" when the first word is a group name
  if (!word.includes('/') && /^(sh|sho|show|set|unset|uns|acc|accept|rej|reject|clear|clr|cle)$/i.test(word)) {
    const m2 = /^(\S+)\s*(.*)$/.exec(args);
    if (m2) { word = `${word}/${m2[1]}`; args = m2[2]; }
  }
  const r = resolve(word);
  if (!r) { s.writeLine(`Sorry, I don't understand '${word}'. Type HELP for a list of commands.`); return; }
  if (r.cmd.priv > s.priv) { s.writeLine(`Sorry, ${r.cmd.name.toUpperCase()} needs privilege ${r.cmd.priv}.`); return; }
  if (r.cmd.priv >= 5) bus.info('sysop', `${s.call}: ${line}`);
  await r.cmd.run(s, [r.extra, args].filter(Boolean).join(' ').trim(), r.cmd.name);
}

// ================================================================ helpers

const say = (s: UserSession, ...lines: string[]) => { for (const l of lines) s.writeLine(l); };
const words = (a: string) => a.split(/\s+/).filter(Boolean);
const ok = (s: UserSession, t: string) => s.writeLine(t);

/** Makes a SET command for one field of the user. `transform` may refuse the value with null. */
function setField(field: keyof User, label: string, transform: (v: string) => string | null = v => v) {
  return (s: UserSession, a: string) => {
    if (!a) { s.writeLine(`Usage: set/${label} <value>`); return; }
    const v = transform(a.trim());
    if (v === null) { s.writeLine(`Sorry, '${a}' is not a valid ${label}`); return; }
    s.node.store.updateUser(s.call, { [field]: v } as Partial<User>);
    ok(s, `Your ${label} is now ${v}`);
  };
}

/** Makes a SET or UNSET command for a switch. A sysop may name another user. */
function setFlag(flag: string, on: boolean, text: string) {
  return (s: UserSession, a: string) => {
    const who = a && s.priv >= 8 && isCallsign(words(a)[0]) ? words(a)[0].toUpperCase() : s.call;
    s.node.store.setFlag(who, flag, on);
    if (flag === 'here' && who === s.call) s.here = on;
    ok(s, `${text} ${on ? 'enabled' : 'disabled'} for ${who}`);
  };
}

/** Parse SH/DX arguments into an SQL where clause. */
function dxQuery(s: UserSession, a: string) {
  const w = words(a);
  const where: string[] = [];
  const params: (string | number)[] = [];
  let limit = s.node.cfg.spots.showLines, offset = 0;
  let filtered = false;
  let dxccName = '';
  for (let i = 0; i < w.length; i++) {
    const t = w[i].toLowerCase();
    const next = () => w[++i] ?? '';
    if (/^\d+$/.test(t)) { limit = Math.min(500, Number(t)); continue; }
    const rng = /^(\d+)-(\d+)$/.exec(t);
    if (rng) { offset = Number(rng[1]) - 1; limit = Math.min(500, Number(rng[2]) - offset); continue; }
    if (t === 'on' || t === 'freq') {
      const r = bandRanges(next());
      if (!r) throw new Error('unknown band');
      const parts: string[] = [];
      for (let j = 0; j + 1 < r.length; j += 2) { parts.push('(freq >= ? AND freq <= ?)'); params.push(r[j], r[j + 1]); }
      where.push(`(${parts.join(' OR ')})`);
      continue;
    }
    if (t === 'info') { where.push('comment LIKE ?'); params.push(`%${next()}%`); continue; }
    if (t === 'by' || t === 'spotter') { where.push('spotter LIKE ?'); params.push(next().toUpperCase().replace(/\*/g, '%') + '%'); continue; }
    if (t === 'origin') { where.push('origin LIKE ?'); params.push(next().toUpperCase().replace(/\*/g, '%') + '%'); continue; }
    if (t === 'day') { const d = Number(next()) || 1; where.push('time >= ?'); params.push(Date.now() - d * 86400_000); continue; }
    if (t === 'exact') { where.push('call = ?'); params.push(next().toUpperCase()); continue; }
    if (t === 'filter') { filtered = true; continue; }
    if (t === 'real' || t === 'iota' || t === 'qsl') continue;
    if (t === 'dxcc') {
      const e = cty.lookup(next() || s.call);
      if (e) dxccName = e.name;
      continue;
    }
    // a callsign or prefix, with * wildcards
    const c = w[i].toUpperCase();
    where.push('call LIKE ?');
    params.push(c.includes('*') ? c.replace(/\*/g, '%') : c + '%');
  }
  return { where: where.join(' AND '), params, limit, offset, filtered, dxccName };
}

/** One line with where a place is, and its bearing and distance from the user. */
function heading(s: UserSession, to: { lat: number; lon: number }, label: string) {
  const me = s.node.locatorOf(s.call) ?? { lat: s.node.myLatLon[0], lon: s.node.myLatLon[1] };
  const b = bearingDistance(me.lat, me.lon, to.lat, to.lon);
  return `${label.padEnd(24)} ${fmtLatLon(to.lat, to.lon).padEnd(20)} bearing ${Math.round(b.bearing).toString().padStart(3)}° (long ${Math.round(b.longBearing)}°) ${Math.round(b.km)} km / ${Math.round(b.km * 0.621371)} mi`;
}

// ================================================================ basic

/** The answer to an announcement that was dropped. */
const REPEATED = 'You said the same less than 3 hours ago; it was not sent again.';

def('announce', 0, (s, a) => {
  let to = 'LOCAL', sysop = false, text = a;
  const w = words(a);
  if (w[0]?.toLowerCase() === 'full') { to = '*'; text = a.replace(/^\S+\s*/, ''); }
  else if (w[0]?.toLowerCase() === 'sysop') { to = 'SYSOP'; sysop = true; text = a.replace(/^\S+\s*/, ''); }
  if (!text) { s.writeLine('Usage: announce [full|sysop] <text>'); return; }
  if (to === '*' && s.priv < 0) return;
  if (!s.node.announce(s.call, to, text, { sysop })) s.writeLine(REPEATED);
});

def('wx', 0, (s, a) => {
  const full = /^full\b/i.test(a);
  const text = full ? a.replace(/^\S+\s*/, '') : a;
  if (!text) { s.writeLine('Usage: wx [full] <weather report>'); return; }
  if (!s.node.announce(s.call, full ? '*' : 'LOCAL', text, { wx: true })) s.writeLine(REPEATED);
});

def('dx', 0, (s, a) => {
  // DX [BY call] freq call comment   or   DX call freq comment
  let w = words(a);
  let spotter = s.call;
  if (w[0]?.toLowerCase() === 'by' && w[1]) {
    if (s.priv < 5) { s.writeLine('Sorry, only the sysop may spot for someone else.'); return; }
    spotter = w[1].toUpperCase(); w = w.slice(2);
  }
  if (w.length < 2) { s.writeLine('Usage: DX <freq kHz> <callsign> [comment]'); return; }
  let freq = Number(w[0]), call = w[1];
  if (!Number.isFinite(freq)) { freq = Number(w[1]); call = w[0]; }
  if (!Number.isFinite(freq) || freq <= 0) { s.writeLine('Sorry, the frequency must be a number in kHz, e.g. DX 14025 K1ABC'); return; }
  if (freq < 1000 && freq > 0) freq *= 1000; // MHz typed
  call = call.toUpperCase();
  if (!isCallsign(call) && !/^[A-Z0-9/]{3,}$/.test(call)) { s.writeLine(`Sorry, ${call} is not a valid callsign`); return; }
  if (!bandOf(freq)) { s.writeLine(`Sorry, ${freq} kHz is not in a ham band`); return; }
  const comment = w.slice(2).join(' ').slice(0, 60);
  const err = s.node.spot({ freq, call, comment, spotter, origin: s.node.call, ip: s.addr.split(':')[0] });
  if (err) s.writeLine(err);
});

def('talk', 0, (s, a) => {
  const w = words(a);
  if (!w[0]) { s.writeLine('Usage: talk <callsign> <text>'); return; }
  const to = w[0].toUpperCase();
  let text = w.slice(1).join(' ');
  if (/^>$/.test(w[1] ?? '')) text = w.slice(3).join(' ');
  if (!text) { s.writeLine('Usage: talk <callsign> <text>'); return; }
  const err = s.node.talk(s.call, to, text);
  if (err) s.writeLine(err);
});

def('bye', 0, s => {
  s.writeLine(`73 de ${s.node.call}`);
  s.quitting = true;
  setTimeout(() => s.channel.disconnect(), 200);
});

def('echo', 0, (s, a) => s.writeLine(a));
def('blank', 0, (s, a) => { const n = Math.min(9, Number(a) || 1); for (let i = 0; i < n; i++) s.writeLine(); });

def('who', 0, s => {
  say(s, ' Callsign  Type      Started            Name                 Ave RTT  Link');
  for (const l of s.node.links.values()) {
    say(s, ` ${l.call.padEnd(9)} ${('NODE ' + (l.pc9x ? 'pc9x' : 'old')).padEnd(9)} ${cldate(l.started)} ${ztime(l.started)}  ${(l.software || '').slice(0, 20).padEnd(20)} ${l.rtt === null ? '     ' : (l.rtt / 1000).toFixed(2).padStart(5)}  ${l.ch.kind}`);
  }
  for (const u of s.node.locals.values()) {
    const usr = u.user();
    say(s, ` ${u.call.padEnd(9)} ${'USER'.padEnd(9)} ${cldate((u as UserSession).connectedAt ?? Date.now())} ${ztime((u as UserSession).connectedAt ?? Date.now())}  ${usr.name.slice(0, 20).padEnd(20)}          ${u.channel.kind}`);
  }
});

def('links', 0, s => {
  if (!s.node.links.size) { s.writeLine('No other nodes are linked.'); return; }
  say(s, '                                      Ave  Obs  Ping  Next      Filters', 'Callsign Type Started                 RTT  count Int.  Ping Iso? In  Out PC92? Address');
  for (const l of s.node.links.values()) {
    say(s, `${l.call.padEnd(9)}${(l.pc9x ? 'DXSP' : 'NODE').padEnd(5)}${cldate(l.started)} ${ztime(l.started)}  ${l.rtt === null ? '   ' : (l.rtt / 1000).toFixed(2).padStart(5)}  ${String(s.node.cfg.links.pingObscount).padStart(2)}  ${String(s.node.cfg.links.pingIntervalSec).padStart(5)}  ${(l.isolate ? 'Y' : ' ')}  ${l.pc9x ? 'Y' : 'N'} ${l.outbound ? 'outbound' : 'inbound'}`);
  }
});

def('uptime', 0, s => s.writeLine(`${s.node.call} has been up ${uptime(Date.now() - s.node.startedAt)}`));
def('ping', 0, (s, a) => {
  const to = (words(a)[0] ?? '').toUpperCase();
  const l = s.node.links.get(to);
  if (!l) { s.writeLine(`${to || 'That node'} is not directly linked`); return; }
  const t0 = Date.now();
  l.ping();
  const done = (e: unknown) => { void e; };
  s.node.once('links', done);
  setTimeout(() => s.writeLine(l.rtt !== null ? `Ping ${to}: ${(l.rtt / 1000).toFixed(2)} s` : `No answer from ${to} after ${((Date.now() - t0) / 1000).toFixed(0)} s`), 5000);
});

def('wwv', 0, (s, a) => {
  // WWV SFI=nnn,A=nn,K=n,forecast
  if (s.priv < 0) return;
  const sfi = /SFI\s*=\s*(\d+)/i.exec(a), aa = /\bA\s*=\s*(\d+)/i.exec(a), k = /\bK\s*=\s*(\d+)/i.exec(a);
  if (!sfi || !aa || !k) { s.writeLine('Usage: WWV SFI=<n>,A=<n>,K=<n>,<forecast>'); return; }
  const forecast = a.replace(/SFI\s*=\s*\d+|\bA\s*=\s*\d+|\bK\s*=\s*\d+/gi, '').replace(/^[\s,]+|[\s,]+$/g, '');
  const t = Date.now();
  const d = new Date(t);
  const time = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), d.getUTCHours(), 18);
  s.node.wwv({ time, sfi: Number(sfi[1]), a: Number(aa[1]), k: Number(k[1]), forecast, logger: s.call, origin: s.node.call });
});

def('wcy', 5, (s, a) => {
  const g = (re: RegExp) => Number(re.exec(a)?.[1] ?? 0);
  const t = new Date();
  const time = Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate(), t.getUTCHours(), 18);
  s.node.wcy({ time, sfi: g(/\bSFI?\s*=\s*(\d+)/i) /* DK0WCY and DXSpider write sf= */, a: g(/\bA\s*=\s*(\d+)/i), k: g(/\bK\s*=\s*(\d+)/i), expk: g(/expK\s*=\s*(\d+)/i), r: g(/\bR\s*=\s*(\d+)/i),
    sa: /SA\s*=\s*(\w+)/i.exec(a)?.[1] ?? '', gmf: /GMF\s*=\s*(\w+)/i.exec(a)?.[1] ?? '', aurora: /Au\s*=\s*(\w+)/i.exec(a)?.[1] ?? 'no', logger: s.call, origin: s.node.call });
});

def('help', 0, (s, a) => {
  const k = a.trim().toLowerCase();
  if (!k) { for (const l of HELP.index.split('\n')) s.writeLine(l); return; }
  const r = resolve(k.replace(/\s+/, '/'));
  const key = r ? r.cmd.name : k;
  const text = HELP[key] ?? Object.entries(HELP).find(([n]) => n.startsWith(k))?.[1];
  if (!text) { s.writeLine(`Sorry, no help for '${a}'. Try APROPOS ${a}.`); return; }
  for (const l of text.split('\n')) s.writeLine(l);
});

def('apropos', 0, (s, a) => {
  const k = a.trim().toLowerCase();
  const hits = commands.filter(c => c.priv <= s.priv && (!k || c.name.includes(k) || (HELP[c.name] ?? '').toLowerCase().includes(k)));
  if (!hits.length) { s.writeLine(`Nothing found for '${a}'`); return; }
  for (const c of hits) s.writeLine(`${c.name.toUpperCase().padEnd(24)} ${(HELP[c.name] ?? '').split('\n')[0].replace(/^\S+(\s+\S+)*?\s{2,}/, '')}`);
});

// ================================================================ mail

def('send', 0, async (s, a) => {
  const w = words(a);
  let priv = true, rr = false;
  while (w.length && /^(noprivate|private|rr|copy)$/i.test(w[0])) {
    const t = w.shift()!.toLowerCase();
    if (t === 'noprivate') priv = false;
    if (t === 'private') priv = true;
    if (t === 'rr') rr = true;
  }
  const to = (w[0] ?? '').toUpperCase();
  if (!to) { s.writeLine('Usage: SEND [NOPRIVATE] [RR] <callsign or ALL>'); return; }
  if (/^(ALL|DX|FORSALE|WX)$/.test(to)) priv = false;
  s.holding = true;
  try {
    s.writeLine('Enter Subject (30 characters):');
    const subject = await s.readLine(600_000);
    if (subject === null) return;
    s.writeLine('Enter Message, /EX (or Ctrl-Z) to send it, /ABORT to cancel:');
    const body: string[] = [];
    for (;;) {
      const l = await s.readLine(1_800_000);
      if (l === null) return;
      if (/^\/ABORT\s*$/i.test(l)) { s.writeLine('Message aborted'); return; }
      if (/^\/EX\s*$/i.test(l) || l.includes('\x1a')) break;
      body.push(l);
    }
    const m = s.node.store.addMail({ from_call: s.call, to_call: to, subject: subject.slice(0, 60), body: body.join('\n'), private: priv ? 1 : 0, rr: rr ? 1 : 0, created: Date.now(), origin: s.node.call });
    s.writeLine(`Message no ${m.num} saved and directed to ${to}`);
    const local = s.node.locals.get(to);
    if (local) local.deliver('info', `New mail has arrived for you (#${m.num} from ${s.call})`);
  } finally { s.releaseHeld(); }
});

def('directory', 0, (s, a) => {
  const w = words(a.toLowerCase());
  let list = s.node.store.listMail(s.call, s.priv >= 5, Number(w.find(x => /^\d+$/.test(x))) || 20);
  if (w.includes('own') || w.includes('to')) list = list.filter(m => m.to_call === s.call);
  if (w.includes('new')) list = list.filter(m => !m.read);
  if (w.includes('from')) list = list.filter(m => m.from_call === s.call);
  if (!list.length) { s.writeLine('No messages'); return; }
  for (const m of list.reverse()) {
    s.writeLine(`${String(m.num).padStart(5)}${m.read ? ' ' : '-'}${m.private ? 'p' : ' '} ${String(m.body.length).padStart(6)} ${m.to_call.padEnd(9)} ${m.from_call.padEnd(9)} ${cldate(m.created).slice(0, 6)} ${ztime(m.created)} ${m.subject}`);
  }
});

def('read', 0, (s, a) => {
  let num = Number(words(a)[0]);
  if (!num) {
    const next = s.node.store.listMail(s.call, false, 200).reverse().find(m => m.to_call === s.call && !m.read);
    if (!next) { s.writeLine('No new messages for you'); return; }
    num = next.num;
  }
  const m = s.node.store.getMail(num);
  if (!m || (m.private && m.to_call !== s.call && m.from_call !== s.call && s.priv < 5)) { s.writeLine(`Message ${num} not found`); return; }
  say(s, `Msg: ${m.num} From: ${m.from_call} Date: ${cldate(m.created)} ${ztime(m.created)} Subj: ${m.subject}`, '', ...m.body.split('\n'));
  if (m.to_call === s.call && !m.read) s.node.store.markRead(m.num);
});

def('reply', 0, async (s, a) => {
  const num = Number(words(a)[0]);
  const last = num ? s.node.store.getMail(num) : s.node.store.listMail(s.call, false, 50).find(m => m.to_call === s.call);
  if (!last) { s.writeLine('Nothing to reply to'); return; }
  await commands.find(c => c.name === 'send')!.run(s, last.private ? last.from_call : `noprivate ${last.to_call}`, 'send');
});

def('kill', 0, (s, a) => {
  for (const n of words(a).map(Number).filter(Boolean)) {
    const m = s.node.store.getMail(n);
    if (!m) { s.writeLine(`Message ${n} not found`); continue; }
    if (m.to_call !== s.call && m.from_call !== s.call && s.priv < 5) { s.writeLine(`Message ${n} is not yours`); continue; }
    s.node.store.deleteMail(n);
    s.writeLine(`Message ${n} deleted`);
  }
});

// ================================================================ show

def('show/dx', 0, (s, a) => {
  let q;
  try { q = dxQuery(s, a); } catch (e) { s.writeLine(`Sorry, ${(e as Error).message}`); return; }
  const post = q.filtered || !!q.dxccName;
  let rows = s.node.store.spots(q.where, q.params, post ? 5000 : q.limit, q.offset);
  if (q.dxccName) rows = rows.filter(r => cty.lookup(r.call)?.name === q.dxccName);
  if (q.filtered) {
    const set = s.filters;
    rows = rows.filter(r => passes(set, 'spots', { freq: r.freq, call: r.call, info: r.comment, by: r.spotter, origin: r.origin }));
  }
  if (post) rows = rows.slice(0, q.limit);
  if (!rows.length) { s.writeLine('No spots found'); return; }
  const cc = Store.flag(s.user(), 've7cc');
  for (const r of rows) s.writeLine(cc ? s.node.formatCC11(r) : s.node.formatShow(r));
});

def('show/announce', 0, (s, a) => {
  for (const x of s.node.store.anns(Number(a) || 10).reverse()) s.writeLine(`${cldate(x.time)} ${ztime(x.time)} To ${x.to === '*' ? 'ALL' : x.to} de ${x.from_call}: ${x.text}`);
});

def('show/wwv', 0, (s, a) => {
  say(s, ' Date        Hour   SFI   A   K Forecast                               Logger');
  for (const w of s.node.store.wwv(Number(a) || 5)) s.writeLine(`${cldate(w.time).padStart(11)}   ${String(new Date(w.time).getUTCHours()).padStart(2, '0')}   ${String(w.sfi).padStart(3)} ${String(w.a).padStart(3)} ${String(w.k).padStart(3)} ${w.forecast.padEnd(38)} <${w.logger}>`);
});

def('show/wcy', 0, (s, a) => {
  say(s, ' Date        Hour   SFI   A   K Exp.K   R SA       GMF      Aurora   Logger');
  for (const w of s.node.store.wcy(Number(a) || 5)) s.writeLine(`${cldate(w.time).padStart(11)}   ${String(new Date(w.time).getUTCHours()).padStart(2, '0')}   ${String(w.sfi).padStart(3)} ${String(w.a).padStart(3)} ${String(w.k).padStart(3)}   ${String(w.expk).padStart(3)} ${String(w.r).padStart(3)} ${w.sa.padEnd(8)} ${w.gmf.padEnd(8)} ${w.aurora.padEnd(8)} <${w.logger}>`);
});

def('show/users', 0, s => {
  const calls = [...s.node.locals.keys()].sort();
  s.writeLine(`Local users (${calls.length}):`);
  for (let i = 0; i < calls.length; i += 8) s.writeLine('  ' + calls.slice(i, i + 8).map(c => c.padEnd(9)).join(''));
});

/** The nodes with their users, as SH/CONFIGURATION prints them. */
function showConfig(s: UserSession, nodesOnly: boolean) {
  s.writeLine('Node         Callsigns');
  for (const n of s.node.routeTable()) {
    const ver = n.version ? `(${n.version})` : '';
    const head = `${n.call.padEnd(9)}${ver.padEnd(7)}`.slice(0, 16).padEnd(13);
    if (nodesOnly || !n.users.length) { s.writeLine(head); continue; }
    for (let i = 0; i < n.users.length; i += 5) s.writeLine((i ? ' '.repeat(13) : head) + n.users.slice(i, i + 5).map(c => c.padEnd(10)).join(''));
  }
}
def('show/configuration', 0, (s, a) => showConfig(s, /^n/i.test(a.trim())));
def('show/route', 0, (s, a) => {
  for (const c of words(a)) {
    const w = s.node.findUser(c) ?? (s.node.route.has(c.toUpperCase()) ? { node: c.toUpperCase(), via: s.node.route.get(c.toUpperCase())!.via } : null);
    s.writeLine(w ? `${c.toUpperCase()} is on ${w.node}${w.via ? ` via ${w.via}` : ' (here)'}` : `${c.toUpperCase()} not found`);
  }
});
def('show/node', 0, (s, a) => {
  const list = a ? words(a).map(x => x.toUpperCase()) : [...s.node.route.keys()];
  for (const c of list) {
    const n = s.node.route.get(c);
    s.writeLine(n ? `${c.padEnd(10)} version ${n.version} ${n.users.size} users, via ${n.via || '(here)'}` : `${c} not known`);
  }
});

def('show/cluster', 0, s => {
  const total = [...s.node.route.values()].reduce((a, n) => a + n.users.size, 0);
  s.writeLine(`  ${s.node.route.size} nodes, ${s.node.locals.size} local / ${total} total users  Max users ${s.node.cfg.limits.maxUsers}  Uptime ${uptime(Date.now() - s.node.startedAt)}`);
});

def('show/version', 0, s => say(s, `${SOFTWARE} ${VERSION} on Node.js ${process.version} (${process.platform})`, `Country file: ${cty.version || 'cty.dat'} (${cty.entities.length} entities)`));

def('show/date', 0, (s, a) => {
  const calls = words(a);
  const now = Date.now();
  if (!calls.length) { s.writeLine(`${cldate(now)} ${ztime(now)} UTC`); return; }
  for (const c of calls) {
    const e = cty.lookup(c);
    if (!e) { s.writeLine(`${c.toUpperCase()} unknown`); continue; }
    const t = now + e.utc * 3600_000;
    s.writeLine(`${c.toUpperCase().padEnd(10)} ${e.name.padEnd(28)} ${cldate(t)} ${ztime(t).replace('Z', '')} local (UTC${e.utc >= 0 ? '+' : ''}${e.utc})`);
  }
});
def('show/time', 0, (s, a) => commands.find(c => c.name === 'show/date')!.run(s, a, 'show/date'));

def('show/prefix', 0, (s, a) => {
  for (const c of words(a.toUpperCase())) {
    const e = cty.lookup(c);
    if (!e) { s.writeLine(`${c}: not found`); continue; }
    s.writeLine(`${c.padEnd(10)} ${e.matched.padEnd(6)} ${e.name}  ${e.cont}  CQ ${e.cq}  ITU ${e.itu}  ${fmtLatLon(e.lat, e.lon)}  UTC${e.utc >= 0 ? '+' : ''}${e.utc}`);
  }
});
def('show/dxcc', 0, (s, a) => {
  for (const q of words(a)) {
    const list = cty.lookup(q) ? [cty.lookup(q)!] : cty.find(q);
    if (!list.length) s.writeLine(`${q}: not found`);
    for (const e of list.slice(0, 20)) s.writeLine(`${e.prefix.padEnd(8)} ${e.name.padEnd(30)} ${e.cont}  CQ ${String(e.cq).padStart(2)}  ITU ${String(e.itu).padStart(2)}`);
  }
});

def('show/heading', 0, (s, a) => {
  for (const c of words(a.toUpperCase())) {
    const e = cty.lookup(c);
    if (!e) { s.writeLine(`${c}: not found`); continue; }
    s.writeLine(heading(s, e, `${c} ${e.name}`.slice(0, 24)));
  }
});

def('show/qra', 0, (s, a) => {
  const w = words(a.toUpperCase());
  if (!w.length) { s.writeLine('Usage: SH/QRA <locator> [<locator>]  or  SH/QRA <lat> <lon>'); return; }
  if (w.length >= 2 && isLocator(w[0]) && isLocator(w[1])) {
    const p1 = locatorToLatLon(w[0])!, p2 = locatorToLatLon(w[1])!;
    const b = bearingDistance(p1[0], p1[1], p2[0], p2[1]);
    s.writeLine(`${w[0]} to ${w[1]}: bearing ${Math.round(b.bearing)}°, ${Math.round(b.km)} km`);
    return;
  }
  if (isLocator(w[0])) { const p = locatorToLatLon(w[0])!; s.writeLine(heading(s, { lat: p[0], lon: p[1] }, w[0])); return; }
  const lat = Number(w[0]), lon = Number(w[1]);
  if (Number.isFinite(lat) && Number.isFinite(lon)) s.writeLine(`${fmtLatLon(lat, lon)} is ${latLonToLocator(lat, lon)}`);
});

def('show/station', 0, (s, a) => {
  const list = words(a.toUpperCase());
  if (!list.length) list.push(s.call);
  for (const c of list) {
    const u = s.node.store.getUser(c);
    if (!u) { s.writeLine(`${c}: unknown`); continue; }
    const where = s.node.findUser(c);
    say(s,
      `Call:        ${u.call}${NODE_SORTS.has(u.sort) ? ' (node)' : ''}`,
      `Name:        ${u.name}`,
      `QTH:         ${u.qth}`,
      `Locator:     ${u.qra}`,
      `Home node:   ${u.homenode}`,
      `Last in:     ${u.last_in ? cldate(u.last_in) + ' ' + ztime(u.last_in) : '-'}`,
      `Connected:   ${where ? `yes, on ${where.node}` : 'no'}`,
      ...(s.priv >= 5 ? [`Privilege:   ${u.priv}`, `Email:       ${u.email}`, `Locked out:  ${u.lockout ? 'yes' : 'no'}`, `Registered:  ${u.registered ? 'yes' : 'no'}`] : []));
  }
});

def('show/sun', 0, (s, a) => {
  const calls = words(a.toUpperCase());
  const now = Date.now();
  const rows: { label: string; lat: number; lon: number }[] = [];
  if (!calls.length) { const me = s.node.locatorOf(s.call); rows.push({ label: s.call, lat: me?.lat ?? s.node.myLatLon[0], lon: me?.lon ?? s.node.myLatLon[1] }); }
  for (const c of calls) {
    if (isLocator(c)) { const p = locatorToLatLon(c)!; rows.push({ label: c, lat: p[0], lon: p[1] }); continue; }
    const e = cty.lookup(c);
    if (e) rows.push({ label: `${c} ${e.name}`.slice(0, 26), lat: e.lat, lon: e.lon });
  }
  s.writeLine(`Location                    Rise   Set     (UTC, ${cldate(now)})`);
  for (const r of rows) { const t = sunTimes(now, r.lat, r.lon); s.writeLine(`${r.label.padEnd(26)}  ${hhmm(t.rise)}Z  ${hhmm(t.set)}Z`); }
});

def('show/motd', 0, s => { for (const l of s.node.cfg.node.motd.replace(/\$C/g, s.node.call).replace(/\$N/g, s.user().name || s.call).replace(/\$U/g, s.call).split('\n')) s.writeLine(l); });

def('show/filter', 0, (s, a) => {
  const who = a && s.priv >= 8 ? a.trim().toUpperCase() : s.call;
  const u = s.node.store.getUser(who);
  const lines = describe(parseFilters(u?.filters ?? '{}'));
  if (!lines.length) { s.writeLine(`No filters set for ${who}`); return; }
  for (const l of lines) s.writeLine(`${who}: ${l}`);
});

def('show/bands', 0, s => {
  for (const [name, b] of Object.entries(BANDS)) {
    if (['hf', 'vhf', 'uhf', 'shf'].includes(name)) continue;
    const modes = Object.entries(b).filter(([k]) => k !== 'band').map(([k, r]) => `${k} ${r.join('-')}`).join(', ');
    s.writeLine(`${name.padEnd(8)} ${b.band.join('-').padEnd(20)} ${modes}`);
  }
  s.writeLine('Regions: ' + Object.entries(REGIONS).filter(([k]) => k !== 'all').map(([k, v]) => `${k} (${v.join(' ')})`).join('; '));
});

def('show/dxstats', 0, (s, a) => {
  const days = Math.min(31, Number(a) || 7);
  const rows = s.node.store.db.prepare(`SELECT date(time/1000, 'unixepoch') AS d, COUNT(*) AS n FROM spots WHERE time > ? GROUP BY d ORDER BY d DESC`).all(Date.now() - days * 86400_000) as { d: string; n: number }[];
  for (const r of rows) s.writeLine(`${r.d}  ${String(r.n).padStart(6)}`);
});

def('show/hfstats', 0, s => {
  const rows = s.node.store.spots('time > ?', [Date.now() - 86400_000], 100000);
  const by: Record<string, number> = {};
  for (const r of rows) { const b = bandOf(r.freq); if (b) by[b] = (by[b] ?? 0) + 1; }
  s.writeLine('Spots in the last 24 hours by band:');
  for (const b of REGIONS.hf.concat(REGIONS.vhf)) if (by[b]) s.writeLine(`${b.padEnd(6)} ${String(by[b]).padStart(6)}`);
});
def('show/vhfstats', 0, s => commands.find(c => c.name === 'show/hfstats')!.run(s, '', 'show/hfstats'));

def('show/buddy', 0, s => {
  const list = s.user().buddies.split(',').filter(Boolean);
  if (!list.length) { s.writeLine('Your buddy list is empty (SET/BUDDY <call> to add)'); return; }
  for (const b of list) { const w = s.node.findUser(b); s.writeLine(`${b.padEnd(10)} ${w ? `on ${w.node}` : 'not connected'}`); }
});

def('show/talk', 0, s => s.writeLine('Talk is not logged.'));
def('show/log', 5, (s, a) => { for (const e of bus.recentLogs().slice(-(Number(a) || 30))) s.writeLine(`${ztime(e.ts)} ${e.level.padEnd(5)} [${e.cat}] ${e.text}`); });
def('show/lockout', 5, s => { for (const u of s.node.store.listUsers().filter(x => x.lockout)) s.writeLine(u.call); });
def('show/registered', 5, s => { for (const u of s.node.store.listUsers().filter(x => x.registered)) s.writeLine(u.call); });
def('show/isolate', 5, s => { for (const p of s.node.cfg.partners.filter(x => x.isolate)) s.writeLine(p.call); });
def('show/connect', 5, s => { for (const p of s.node.cfg.partners) s.writeLine(`${p.call.padEnd(10)} ${p.kind.padEnd(9)} ${p.enabled ? 'enabled ' : 'disabled'} ${p.outbound ? 'we call' : 'they call'} ${p.connect.via === 'telnet' ? `${p.connect.host}:${p.connect.port}` : `AGW ${p.connect.agw} port ${p.connect.radioPort} ${p.connect.target}`}`); });
def('show/rbn', 0, s => s.writeLine(s.node.cfg.rbn.enabled ? `RBN skimmer spots are on. SET/SKIMMER to get them, UNSET/SKIMMER to stop.` : 'The RBN feed is not enabled on this node.'));

// ================================================================ set / unset

for (const [flag, text] of Object.entries({
  announce: 'Announcements', anntalk: 'Talk-like announcements', beep: 'Beeps', dx: 'DX spots', dxcq: 'CQ zones on DX spots',
  dxgrid: 'Locators on DX spots', dxitu: 'ITU zones on DX spots', echo: 'Echo', here: 'Here', logininfo: 'Login info',
  talk: 'Talk', wcy: 'WCY', wwv: 'WWV', wx: 'WX', skimmer: 'Skimmer (RBN) spots', ve7cc: 'VE7CC client mode', prompt: 'Prompt',
})) {
  def(`set/${flag}`, 0, setFlag(flag, true, text));
  def(`unset/${flag}`, 0, setFlag(flag, false, text));
}
def('set/wantrbn', 0, (s, a) => setFlag('skimmer', !/none/i.test(a), 'Skimmer (RBN) spots')(s, ''));
def('set/rbn', 0, setFlag('skimmer', true, 'Skimmer (RBN) spots'));

def('set/name', 0, setField('name', 'name'));
def('set/qth', 0, setField('qth', 'qth'));
def('set/qra', 0, (s, a) => {
  const l = a.trim();
  if (!isLocator(l)) { s.writeLine(`Sorry, '${l}' is not a valid locator (e.g. CN85or)`); return; }
  const p = locatorToLatLon(l)!;
  s.node.store.updateUser(s.call, { qra: l.slice(0, 2).toUpperCase() + l.slice(2), lat: p[0], lon: p[1] });
  s.writeLine(`Your locator is now ${l.toUpperCase()}`);
});
def('set/location', 0, (s, a) => {
  const m = /(-?\d+(?:\.\d+)?)\s*([NS])?\s+(-?\d+(?:\.\d+)?)\s*([EW])?/i.exec(a);
  if (!m) { s.writeLine('Usage: set/location <lat> <lon>  e.g. 45.5 N 122.6 W'); return; }
  const lat = Number(m[1]) * (/s/i.test(m[2] ?? '') ? -1 : 1), lon = Number(m[3]) * (/w/i.test(m[4] ?? '') ? -1 : 1);
  s.node.store.updateUser(s.call, { lat, lon, qra: s.user().qra || latLonToLocator(lat, lon) });
  s.writeLine(`Your location is now ${fmtLatLon(lat, lon)}`);
});
def('set/homenode', 0, setField('homenode', 'home node', v => isCallsign(v) ? v.toUpperCase() : null));
def('set/email', 0, setField('email', 'email address', v => /^[^@\s]+@[^@\s]+$/.test(v) ? v : null));
def('set/address', 0, setField('notes', 'address'));
def('set/language', 0, (s, a) => s.writeLine(a.trim().toLowerCase() === 'en' ? 'Language is English' : 'Sorry, only English (en) is available'));
def('set/page', 0, (s, a) => { const n = Math.max(0, Math.min(200, Number(a) || 0)); s.node.store.updateUser(s.call, { page: n }); s.writeLine(`Page length is now ${n}`); });
def('set/width', 0, (s, a) => s.writeLine(`Width ${Number(a) || 80} noted`));
def('set/buddy', 0, (s, a) => {
  const cur = new Set(s.user().buddies.split(',').filter(Boolean));
  for (const c of words(a.toUpperCase())) if (isCallsign(c)) cur.add(c);
  s.node.store.updateUser(s.call, { buddies: [...cur].join(',') });
  s.writeLine(`Buddies: ${[...cur].join(' ') || '(none)'}`);
});
def('unset/buddy', 0, (s, a) => {
  const drop = new Set(words(a.toUpperCase()));
  const cur = s.user().buddies.split(',').filter(b => b && !drop.has(b));
  s.node.store.updateUser(s.call, { buddies: cur.join(',') });
  s.writeLine(`Buddies: ${cur.join(' ') || '(none)'}`);
});
def('unset/email', 0, s => { s.node.store.updateUser(s.call, { email: '' }); s.writeLine('Email removed'); });
def('set/prompt', 0, setFlag('prompt', true, 'Prompt'));

// ---- sysop settings on other users
def('set/privilege', 9, (s, a) => {
  const [c, p] = words(a);
  if (!c || p === undefined || !/^\d$/.test(p)) { s.writeLine('Usage: set/privilege <call> <0-9>'); return; }
  s.node.store.ensureUser(c);
  s.node.store.updateUser(c, { priv: Number(p) });
  s.writeLine(`${c.toUpperCase()} privilege set to ${p}`);
});
def('set/password', 0, async (s, a) => {
  const w = words(a);
  if (s.priv >= 9 && w.length >= 2) {
    s.node.store.ensureUser(w[0]);
    s.node.store.updateUser(w[0], { password: await hashPassword(w.slice(1).join(' ')), must_change: 1 });
    s.writeLine(`Temporary password set for ${w[0].toUpperCase()}: they choose their own at the next sign-in (web) or with SET/PASSWORD`);
    return;
  }
  const u = s.user();
  s.holding = true;
  try {
    if (u.password) {
      s.channel.write('Enter old password: '); s.channel.echo(false);
      const old = await s.readLine(120_000); s.channel.echo(true); s.writeLine();
      if (old === null || !await checkPassword(u.password, old.trim())) { s.writeLine('Sorry, that is not your password'); return; }
    }
    s.channel.write('Enter new password: '); s.channel.echo(false);
    const p1 = await s.readLine(120_000); s.writeLine();
    s.channel.write('Re-enter new password: ');
    const p2 = await s.readLine(120_000); s.channel.echo(true); s.writeLine();
    if (!p1 || p1 !== p2 || p1.trim().length < 6) { s.writeLine('Passwords did not match (or were shorter than 6 characters); not changed'); return; }
    s.node.store.updateUser(s.call, { password: await hashPassword(p1.trim()), must_change: 0 });
    s.writeLine('Password changed');
  } finally { s.releaseHeld(); }
});
def('unset/password', 9, (s, a) => { for (const c of words(a)) { s.node.store.updateUser(c, { password: '' }); s.writeLine(`Password removed for ${c.toUpperCase()}`); } });
def('set/lockout', 9, (s, a) => {
  for (const c of words(a.toUpperCase())) {
    s.node.store.ensureUser(c);
    s.node.store.updateUser(c, { lockout: 1 });
    const u = s.node.locals.get(c) as UserSession | undefined;
    if (u) { u.writeLine('You have been locked out by the sysop.'); u.quitting = true; u.channel.disconnect(); }
    s.writeLine(`${c} locked out`);
  }
});
def('unset/lockout', 9, (s, a) => { for (const c of words(a.toUpperCase())) { s.node.store.updateUser(c, { lockout: 0 }); s.writeLine(`${c} lockout removed`); } });
def('set/register', 9, (s, a) => { for (const c of words(a.toUpperCase())) { s.node.store.ensureUser(c); s.node.store.updateUser(c, { registered: 1 }); s.writeLine(`${c} registered`); } });
def('unset/register', 9, (s, a) => { for (const c of words(a.toUpperCase())) { s.node.store.updateUser(c, { registered: 0 }); s.writeLine(`${c} unregistered`); } });

const SORTS: Record<string, UserSort> = { spider: 'S', arcluster: 'R', clx: 'C', ccluster: 'L', node: 'A', user: 'U' };
for (const [name, sort] of Object.entries(SORTS)) {
  def(`set/${name}`, 9, (s, a) => {
    for (const c of words(a.toUpperCase())) {
      if (c === s.node.call) continue;
      s.node.store.ensureUser(c, sort);
      s.node.store.updateUser(c, { sort, priv: sort === 'U' ? 0 : 1 });
      s.writeLine(`${c} is now ${sort === 'U' ? 'a user' : `a ${name} node`}`);
    }
  });
}
def('set/isolate', 9, (s, a) => { const p = s.node.cfg.partners.find(x => x.call === a.trim().toUpperCase()); if (!p) { s.writeLine('Not a partner node'); return; } p.isolate = true; s.node.conf.save(); s.writeLine(`${p.call} isolated (takes effect on the next connect)`); });
def('unset/isolate', 9, (s, a) => { const p = s.node.cfg.partners.find(x => x.call === a.trim().toUpperCase()); if (!p) { s.writeLine('Not a partner node'); return; } p.isolate = false; s.node.conf.save(); s.writeLine(`${p.call} not isolated`); });

// ================================================================ filters

/** Makes ACCEPT, REJECT or CLEAR for one kind of traffic. The text is checked before it is kept. */
function filterCmd(mode: 'accept' | 'reject' | 'clear', kindWord: string) {
  return (s: UserSession, a: string) => {
    const kind = FILTER_KINDS[kindWord];
    let w = words(a);
    let who = s.call;
    if (s.priv >= 8 && w[0] && isCallsign(w[0]) && !/^\d$/.test(w[0]) && !['on', 'call', 'by', 'info', 'origin', 'freq', 'input', 'all', 'not'].includes(w[0].toLowerCase())) { who = w[0].toUpperCase(); w = w.slice(1); }
    let slot = '1';
    if (/^\d$/.test(w[0] ?? '')) { slot = w[0]; w = w.slice(1); }
    let input = false;
    if ((w[0] ?? '').toLowerCase() === 'input') { input = true; w = w.slice(1); }
    const key = input ? `${kind}_in` : kind;
    const u = s.node.store.ensureUser(who);
    const set = parseFilters(u.filters);
    if (input && mode !== 'clear' && u.sort === 'U' && !s.node.cfg.partners.some(p => p.call === who)) {
      s.writeLine(`Input filters are for partner nodes: ${mode}/${kindWord} <node call> input <filter> (sysop)`);
      return;
    }
    if (mode === 'clear') {
      const what = (w[0] ?? '').toLowerCase();
      if (what === 'all' || !w.length && !/^\d$/.test(words(a).slice(-1)[0] ?? '')) delete set[key];
      else if (set[key]) delete set[key][/^\d$/.test(what) ? what : slot];
      s.node.store.updateUser(who, { filters: JSON.stringify(set) });
      s.node.reloadFilters(who);
      s.writeLine(`${kindWord} filter${what === 'all' || !w.length ? 's' : ' ' + slot} cleared for ${who}`);
      return;
    }
    const expr = w.join(' ');
    if (!expr) { s.writeLine(`Usage: ${mode}/${kindWord} [0-9] <filter>   e.g. ${mode}/${kindWord} on hf/cw`); return; }
    try { compile(expr); } catch (e) { s.writeLine(`Sorry, ${(e as Error).message}`); return; }
    set[key] ??= {};
    set[key][slot] = { ...set[key][slot], [mode]: expr };
    s.node.store.updateUser(who, { filters: JSON.stringify(set) });
    s.node.reloadFilters(who);
    s.writeLine(`${kindWord} ${input ? 'input ' : ''}filter ${slot} ${mode}: ${expr}  (for ${who})`);
  };
}
for (const k of ['spots', 'announce', 'wwv', 'wcy']) {
  def(`accept/${k}`, 0, filterCmd('accept', k));
  def(`reject/${k}`, 0, filterCmd('reject', k));
  def(`clear/${k}`, 0, filterCmd('clear', k));
}

// ================================================================ sysop

def('connect', 5, async (s, a) => {
  const c = words(a.toUpperCase())[0];
  if (!c) { s.writeLine('Usage: connect <node call>'); return; }
  if (!s.node.connectPartner) { s.writeLine('Not available'); return; }
  s.writeLine(await s.node.connectPartner(c));
});
def('disconnect', 5, (s, a) => {
  for (const c of words(a.toUpperCase())) {
    const l = s.node.links.get(c);
    if (l) { l.send(`PC39^${s.node.call}^Disconnected by sysop^`); l.close(); s.writeLine(`${c} disconnected`); continue; }
    const u = s.node.locals.get(c) as UserSession | undefined;
    if (u) { u.writeLine('*** You have been disconnected by the sysop.'); u.quitting = true; u.channel.disconnect(); s.writeLine(`${c} disconnected`); continue; }
    s.writeLine(`${c} is not connected here`);
  }
});
def('pc', 8, (s, a) => {
  const [c, ...rest] = words(a);
  const l = s.node.links.get((c ?? '').toUpperCase());
  if (!l || !rest.length) { s.writeLine('Usage: pc <linked node> <PC sentence>'); return; }
  l.send(rest.join(' '));
});
def('shutdown', 5, s => {
  s.writeLine('Shutting down');
  bus.warn('node', `shutdown by ${s.call}`);
  s.node.emit('shutdown');
});
def('load/cty', 5, s => { s.node.emit('reload-cty', (msg: string) => s.writeLine(msg)); });
def('load/prefixes', 5, s => { s.node.emit('reload-cty', (msg: string) => s.writeLine(msg)); });
def('delete/user', 9, (s, a) => { for (const c of words(a.toUpperCase())) { if (c === s.call || c === s.node.call) continue; s.node.store.deleteUser(c); s.writeLine(`${c} deleted`); } });
def('sysop', 0, async s => {
  const u = s.user();
  if (s.priv >= u.priv && s.priv > 0) { s.writeLine(`You are already privilege ${s.priv}.`); return; }
  if (u.priv <= 0 || !u.password) { s.writeLine('Sorry, you have no sysop privilege here.'); return; }
  const lock = LoginLimit.key(s.addr, s.call, s.channel.kind === 'telnet');
  if (wrong.blocked(lock)) { s.writeLine(LOCKED_OUT); return; }
  s.holding = true;
  try {
    s.channel.write('password: ');
    s.channel.echo(false);
    const pw = await s.readLine(120_000);
    s.channel.echo(true);
    s.writeLine();
    if (pw === null) return;
    // counted before the check, for those that come during it
    const may = !wrong.blocked(lock);
    if (may) wrong.fail(lock);
    if (!may || !await s.node.store.signIn(s.call, u.password, pw.trim())) {
      bus.warn('login', `wrong SYSOP password for ${s.call} from ${s.addr}`);
      await new Promise(r => setTimeout(r, 1500));
      s.writeLine('Sorry.');
      return;
    }
    wrong.ok(lock);
    s.priv = u.priv;
    bus.info('sysop', `${s.call} is now privilege ${s.priv}`);
    s.writeLine(`You are now privilege ${s.priv}.`);
  } finally { s.releaseHeld(); }
});
def('announce/sysop', 5, (s, a) => { if (!s.node.announce(s.call, 'SYSOP', a, { sysop: true })) s.writeLine(REPEATED); });
def('dbavail', 0, s => s.writeLine('No databases are configured on this node.'));
def('chat', 0, s => s.writeLine('Chat groups are not available on this node yet.'));
def('show/files', 0, s => s.writeLine('No file areas on this node.'));

export const COMMAND_NAMES = () => commands.map(c => ({ name: c.name, priv: c.priv }));
export { FLAG_DEFAULTS };
