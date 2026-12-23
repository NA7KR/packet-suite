/**
 * File Name commands.ts
 * NA7KR Packet Suite - Chat-NG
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
 * The BPQ Chat commands (/U /N /Q /T /P /K /S /A /E /H /HISTORY …), the same
 * for telnet users and the web page. Output goes back as info lines.
 */
import { ChatServer, Member, ChatUser, DEFAULT_TOPIC } from './chat';
import { expand } from './config';

const pad6 = (s: string) => s.slice(0, 6).padEnd(6);
const pad9 = (s: string) => s.slice(0, 9).padEnd(9);
const hhmm = (t: number) => { const d = new Date(t); return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`; };
const onOff = (b: boolean) => (b ? 'Enabled' : 'Disabled');

/** What to do after a command: go on, back to the node (`bye`), or hang up (`quit`). */
export type CmdResult = 'ok' | 'bye' | 'quit';

/** /U: who is on. */
export function usersText(server: ChatServer): string[] {
  const list = server.userList();
  const now = Date.now();
  return [`${list.length} Station(s) connected:`, ...list.map((u: ChatUser) =>
    `${pad6(u.call)} at ${pad9(server.nodeAlias(u.node))} ${u.name}, ${u.qth || '?'} [${u.topic}] Idle for ${Math.floor((now - u.lastMsg) / 1000)} seconds`)];
}

/** /T: the topics with their users. */
function topicsText(server: ChatServer): string[] {
  const out = ['Active Topics are:'];
  for (const [t, us] of server.topics()) { out.push(t); out.push('   ' + us.map(u => u.call).join(' ')); }
  return out;
}

/** Who is in this member's topic. */
function topicUsers(server: ChatServer, m: Member): string[] {
  const t = m.user!.topic.toUpperCase();
  return ['Users in Topic:', [...server.users.values()].filter(u => u.topic.toUpperCase() === t).map(u => u.call).join(' ')];
}

/** /P: nodes and links, as BPQ shows them. */
function circuitsText(server: ChatServer, byCall: boolean): string[] {
  const out: string[] = [];
  const nodes = [...server.nodes.values()];
  out.push(`${nodes.length + 1} Node(s)`);
  out.push(`Here ${pad6(byCall ? server.call : server.alias)} <-` + nodes.map(n => ' ' + (byCall ? n.call : n.alias)).join(''));
  for (const c of server.circuits) {
    if (c.state !== 'up') continue;
    const users = [...server.users.values()].filter(u => u.via === c).length;
    out.push(`Nodes via ${pad6(byCall ? c.link.call : c.link.alias || c.link.call)}(${users}) -` + [...c.nodes].map(n => ' ' + (byCall ? n : server.nodes.get(n)?.alias ?? n)).join(''));
  }
  for (const m of server.members) if (m.user) out.push(`User ${pad6(m.user.call)}`);
  out.push('Links Defined:');
  for (const l of server.cfg.links) {
    if (!l.enabled) continue;
    const st = server.state(l);
    const c = [...server.circuits].find(x => x.link.call.toUpperCase() === l.call.toUpperCase());
    const name = l.call.slice(0, 10).padEnd(10);
    if (st.state === 'up') out.push(`  ${name} Open${c?.supportsPolls ? `       RTT ${c.rtt}` : ''}`);
    else if (st.state === 'setup') out.push(`  ${name} Connecting`);
    else if (st.state === 'failed') out.push(`  ${name} Connect failed`);
    else out.push(`  ${name} Idle`);
  }
  return out;
}

function knownNodes(server: ChatServer): string[] {
  return ['Known Nodes:', ...[...server.nodes.values()].map(n => `${n.alias}:${n.call} ${n.version || 'Not Known'}`)];
}

/** /H: the commands, with the state of the user's switches. */
export function helpText(m: Member): string[] {
  const f = m.account.flags;
  return [
    'Commands can be in upper or lower case.',
    '/U - Show Users.', '/N - Enter your Name.', '/Q - Enter your QTH.', '/T - Show Topics.',
    '/T Name - Join Topic or Create new Topic. Topic Names are not case sensitive', '/P - Show Ports and Links.',
    `/A - Toggle Alert on user join - ${onOff(f.bells)}.`,
    `/E - Toggle Echo - ${onOff(f.echo)}.`,
    `/Keepalive - Toggle sending Keepalive messages every 10 minutes - ${onOff(f.keepalive)}.`,
    `/ShowNames - Toggle displaying name as well as call on each message - ${onOff(f.shownames)}`,
    `/Time - Toggle displaying timestamp on each message - ${onOff(f.showtime)}.`,
    '/S CALL Text - Send Text to that station only.',
    '/F - Force all links to be made.', '/K - Show Known nodes.',
    '/B - Leave Chat and return to node.', '/QUIT - Leave Chat and disconnect from node.',
    '/History nn - Display chat messages received in last nn minutes.',
  ];
}

/** /HISTORY: what was said in the last minutes. */
export function historyText(server: ChatServer, minutes: number): string[] {
  const from = Date.now() - minutes * 60_000;
  return server.store.history.filter(e => e.ts > from).map(e =>
    `${hhmm(e.ts)} ${pad6(e.call)}${e.topic.toUpperCase() === DEFAULT_TOPIC.toUpperCase() ? '' : ` [${e.topic}]`} : ${e.text}`);
}

/** A line starting with "/". */
export function runCommand(server: ChatServer, m: Member, line: string): CmdResult {
  const say = (...lines: string[]) => { for (const l of lines) server.info(m, l); };
  const body = line.slice(1);
  const sp = body.indexOf(' ');
  const word = (sp < 0 ? body : body.slice(0, sp)).toLowerCase();
  const param = sp < 0 ? '' : body.slice(sp + 1).trim();
  const is = (full: string, min: number) => word.length >= min && full.startsWith(word);

  if (is('bye', 1)) { say(expand(server.cfg.chat.signoff, server.cfg)); return 'bye'; }
  if (is('quit', 4)) { say(expand(server.cfg.chat.signoff, server.cfg)); return 'quit'; }
  if (is('history', 2)) {
    const n = parseInt(param, 10);
    if (!(n >= 1)) { say('Format is /history n, where n is history time in minutes'); return 'ok'; }
    const max = server.cfg.chat.historyHours * 60;
    if (n > max) say(`History is only held for ${server.cfg.chat.historyHours} Hours (${max} Minutes)`);
    const lines = historyText(server, Math.min(n, max));
    say(...(lines.length ? lines : ['No messages in that time.']));
    return 'ok';
  }
  if (is('keepalive', 4)) { say(`Keepalive is ${onOff(server.setFlag(m, 'keepalive'))}`); return 'ok'; }
  if (is('shownames', 4)) { say(`Shownames is ${onOff(server.setFlag(m, 'shownames'))}`); return 'ok'; }
  if (is('time', 4)) { say(`Show Time is ${onOff(server.setFlag(m, 'showtime'))}`); return 'ok'; }
  if (is('utf-8', 3) || is('autocharset', 4) || is('codepage', 3) || word === 'cp') { say('Chat-NG always uses UTF-8.'); return 'ok'; }
  if (is('colours', 4) || word === 'c') { say('Colour mode is not supported here.'); return 'ok'; }

  switch (word[0]) {
    case 'a': say(`Alert ${onOff(server.setFlag(m, 'bells'))}`); return 'ok';
    case 'e': say(`Echo ${onOff(server.setFlag(m, 'echo'))}`); return 'ok';
    case 'f': server.forceLinks(); say('Ok'); return 'ok';
    case 'h': case '?': say(...helpText(m)); return 'ok';
    case 'k': say(...knownNodes(server)); return 'ok';
    case 'n':
      if (!param) say(`Name is ${m.user?.name ?? ''}`);
      else { server.setName(m, param); say(`Name set to ${m.user?.name}`); }
      return 'ok';
    case 'q':
      if (!param) say(`QTH is ${m.user?.qth || ''}`);
      else { server.setQth(m, param); say(`QTH set to ${m.user?.qth}`); }
      return 'ok';
    case 'p': say(...circuitsText(server, param.toLowerCase().startsWith('c') || body[2]?.toLowerCase() === 'c')); return 'ok';
    case 's': {
      const s2 = param.indexOf(' ');
      if (s2 < 0) { say('Format is /S CALL text'); return 'ok'; }
      const err = server.sendTo(m, param.slice(0, s2).toUpperCase(), param.slice(s2 + 1));
      if (err) say(err);
      return 'ok';
    }
    case 't':
      if (!param) { say(...topicsText(server)); return 'ok'; }
      if (server.setTopic(m, param)) { say(`Switched to Topic ${m.user!.topic}`, ...topicUsers(server, m)); }
      else say(`You were already in Topic ${m.user!.topic}`);
      return 'ok';
    case 'u': say(...usersText(server)); return 'ok';
    default: say('Invalid Command'); return 'ok';
  }
}
