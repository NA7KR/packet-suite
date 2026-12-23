/**
 * File Name suite-apps.js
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
 * Purpose : The settings of each app on the Settings screen. A new setting of an app needs a field here.
 */
'use strict';
/* Each app's own settings cards for the Settings screen (suite-settings.js), the same in every console: these were
   the four apps' Settings pages. Copied into each app's web folder at build time; keep one copy.
   A builder gets (cfg, x): cfg = the app's settings (edited in place), x.F = field() that leaves out what the Station
   tab owns, x.A = { api, get } that reach this app (through the console's /api/suite/to/<app>/ forwarder). */

const SUITE_APPS = {};
const suiteSec = (title, ...kids) => card(title, h('div', { class: 'card-body form-grid' }, ...kids.filter(Boolean)));
const suiteRow = (...kids) => h('div', { class: 'grid g2' }, ...kids.filter(Boolean));

/** Settings → MySQL archive (BBS, node, chat): the switch, the connection, Test, and how far the copy is. */
function suiteMysqlCard(cfg, what, x) {
  const F = x.F;
  const state = h('div', { class: 'muted full' }, 'Checking…');
  const result = h('div', { class: 'full' });
  const n = v => Number(v || 0).toLocaleString();
  x.A.get('/api/mysql/status').then(a => {
    state.textContent = !a.enabled ? `Off: ${what} stay in this app's own database only.`
      : a.connected ? `On and connected. ${n(a.rows ?? a.spots)} rows in MySQL${a.since ? ' since ' + new Date(a.since).toISOString().slice(0, 10) : ''}${a.behind ? `, ${n(a.behind)} still to copy` : ', all copied'}.`
      : `On, but not connected${a.error ? ': ' + a.error : ''}. ${n(a.behind)} rows waiting; they are sent when it connects.`;
  }).catch(() => { state.textContent = ''; });
  const test = h('button', { class: 'btn', type: 'button', onclick: guard(async () => {
    result.textContent = 'Testing…';
    result.textContent = (await x.A.api('POST', '/api/mysql/test', cfg.mysql)).result;
  }) }, 'Test connection');
  return suiteSec(`MySQL archive (${what}, kept for years)`,
    F(cfg, 'mysql.enabled', `Copy ${what} to MySQL / MariaDB (the Stats page then reads from it)`, 'check', null, 'full'),
    F(cfg, 'mysql.host', 'Server'), F(cfg, 'mysql.port', 'Port', 'number'), F(cfg, 'mysql.database', 'Database'),
    F(cfg, 'mysql.user', 'User'), F(cfg, 'mysql.password', 'Password', 'password'),
    h('div', { class: 'full', style: { display: 'flex', gap: '10px', alignItems: 'center' } }, test, h('span', { class: 'muted' }, 'creates the tables if they are missing; Save to switch it on')),
    result, state);
}

/** The web console card, the same for every app. */
const suiteWeb = (cfg, F, what) => suiteSec('Web console',
  F(cfg, 'web.enabled', 'Enabled', 'check'), F(cfg, 'web.bind', 'Listen address (127.0.0.1 = this machine only)'), F(cfg, 'web.port', 'Port', 'number'),
  F(cfg, 'web.trustProxy', `Reverse proxies in front of the ${what} (their IPs; visitor addresses then come from X-Forwarded-For)`, 'list', null, 'full'),
  F(cfg, 'accounts.file', 'Shared accounts file (one password for every app on this computer; empty = this app’s own; restart after changing)', 'text', null, 'full'));

// ------------------------------------------------------------------ BBS (FBB-NG)

SUITE_APPS.bbs = (cfg, x) => {
  const { F, A } = x;
  cfg.agw ??= [];
  const agwBox = h('div', { class: 'grid' });
  const drawAgw = () => agwBox.replaceChildren(...cfg.agw.map((a, i) => h('div', { class: 'card card-body' },
    h('div', { class: 'form-grid' },
      F(a, 'name', 'Name'), F(a, 'enabled', 'Enabled', 'check'),
      F(a, 'host', 'Host (Direwolf / SoundModem / BPQ)'), F(a, 'port', 'AGW port', 'number'),
      F(a, 'calls', 'Callsigns to answer (first is used for outgoing)', 'list', null, 'full'),
      F(a, 'radioPorts', 'Radio ports open to users (empty = all)', 'list', null, 'full'),
      F(a, 'monitor', 'Monitor traffic (heard list, Monitor page)', 'check')),
    h('div', { class: 'actions', style: { marginTop: '10px' } }, h('button', { class: 'btn small danger', onclick: () => { cfg.agw.splice(i, 1); drawAgw(); } }, 'Remove engine')))),
    h('div', {}, h('button', { class: 'btn', onclick: () => { cfg.agw.push({ name: `radio${cfg.agw.length + 1}`, enabled: true, host: '127.0.0.1', port: 8000, calls: [cfg.bbs.call + '-1'], monitor: true, radioPorts: [] }); drawAgw(); } }, '＋ Add AGW engine')));
  for (const a of cfg.agw) a.radioPorts = (a.radioPorts || []).map(Number);
  drawAgw();
  return [
    suiteSec('BBS',
      F(cfg, 'bbs.call', 'BBS callsign'), F(cfg, 'bbs.hierarchy', 'Hierarchical address (CALL.#AREA.ST.CTRY.CONT)'),
      F(cfg, 'bbs.qth', 'QTH'), F(cfg, 'bbs.locator', 'Locator'),
      F(cfg, 'bbs.zip', 'Zip'), F(cfg, 'bbs.firstMessageNumber', 'First message number (new database only)', 'number'),
      F(cfg, 'bbs.sysopCall', 'Sysop callsign'), F(cfg, 'bbs.sysopName', 'Sysop name'),
      F(cfg, 'bbs.welcome', 'Welcome text ($N name, $C BBS call, $Q QTH, $M last msg, $S sysop)', 'textarea', null, 'full'),
      F(cfg, 'bbs.newUserText', 'Text for new users', 'textarea', null, 'full'),
      F(cfg, 'bbs.sysPassword', 'SYS password string (RF sysop challenge, 30+ characters)', 'password', null, 'full')),
    suiteRow(
      suiteSec('Telnet', F(cfg, 'telnet.enabled', 'Enabled', 'check'), F(cfg, 'telnet.allowNewUsers', 'New users may register a password', 'check'),
        F(cfg, 'telnet.trustedHosts', 'Packet nodes trusted to log users in by callsign (IPs; this computer’s node: see Connections; never sysop)', 'list', null, 'full'),
        F(cfg, 'telnet.bind', 'Listen address'), F(cfg, 'telnet.port', 'Port', 'number')),
      suiteWeb(cfg, F, 'BBS')),
    card('AX.25 radio ports via AGWPE', h('div', { class: 'card-body' }, agwBox)),
    suiteRow(
      suiteSec('Forwarding', F(cfg, 'forwarding.enabled', 'Enabled', 'check'), F(cfg, 'forwarding.blockSize', 'Default block size (bytes)', 'number')),
      suiteSec('Limits', F(cfg, 'limits.maxMessageSize', 'Max message size', 'number'), F(cfg, 'limits.idleTimeoutMin', 'Idle timeout (min)', 'number'),
        F(cfg, 'limits.maxChannels', 'Max connected', 'number'), F(cfg, 'limits.shutdownWaitMin', 'On stop, wait for users to finish (min)', 'number'))),
    suiteSec('Housekeeping (EPURMESS)',
      F(cfg, 'housekeeping.hour', 'Run at hour (local)', 'number'), F(cfg, 'housekeeping.bulletinDays', 'Bulletin lifetime (days)', 'number'),
      F(cfg, 'housekeeping.bulletinDaysByTo', 'Per category, e.g. WX=3 DX=7 SALE=14', 'map', null, 'full'),
      F(cfg, 'housekeeping.privateReadDays', 'Read/forwarded private kept (days)', 'number'), F(cfg, 'housekeeping.privateUnreadDays', 'Unread private kept (days)', 'number'),
      F(cfg, 'housekeeping.killedPurgeDays', 'Killed messages purged after (days)', 'number'), F(cfg, 'housekeeping.bidKeepDays', 'BIDs remembered (days)', 'number'),
      F(cfg, 'housekeeping.expireFrom', 'Count lifetimes from', 'select', [['received', 'when it arrived here'], ['origin', 'when it was first sent (oldest R: line)']], 'full'),
      h('div', { class: 'full actions' }, h('button', { class: 'btn', onclick: guard(async () => { const r = await A.api('POST', '/api/housekeeping', {}); toast(`Housekeeping: ${r.killed} killed, ${r.purged} purged`); }) }, 'Run housekeeping now'))),
    suiteRow(
      suiteSec('File server', F(cfg, 'files.enabled', 'Enabled', 'check'), F(cfg, 'files.uploads', 'Allow uploads', 'check'),
        F(cfg, 'files.root', 'Folder (relative to the data folder)'), F(cfg, 'files.maxUpload', 'Max upload (bytes)', 'number')),
      suiteSec('White pages', F(cfg, 'wp.enabled', 'Enabled', 'check'), F(cfg, 'wp.sendUpdates', 'Send daily WP updates to partners', 'check'),
        F(cfg, 'wp.updateTo', 'WP update addressee'))),
    suiteRow(
      suiteSec('7PLUS collection', F(cfg, 'sevenPlus.enabled', 'Collect and decode 7PLUS from all mail', 'check'), F(cfg, 'sevenPlus.keepParts', 'Keep the parts after decoding', 'check'),
        F(cfg, 'sevenPlus.dir', 'Folder in the file server'), F(cfg, 'sevenPlus.requestAfterHours', 'Ask sender for missing lines after (hours)', 'number'),
        F(cfg, 'sevenPlus.maxRequests', 'Error reports per file', 'number'), F(cfg, 'sevenPlus.giveUpDays', 'Give up after (days)', 'number')),
      suiteSec('Mail servers (REQDIR, REQFIL, 7PLSRV)', F(cfg, 'servers.enabled', 'Enabled', 'check'), F(cfg, 'servers.maxFileBytes', 'Largest file sent (bytes)', 'number'),
        F(cfg, 'sevenPlus.linesPerPart', '7PLUS lines per part when sending', 'number'))),
    suiteBbsConnectFilter(cfg, x),
    suiteBbsMessageFilter(cfg, x),
    suiteSec('Satellites (keps, passes, REQKEP — like FBB’s satellite server and SATUPDAT)',
      F(cfg, 'satellites.enabled', 'Satellite server on (F then T, or SAT)', 'check'), F(cfg, 'satellites.reqkep', 'REQKEP mail server', 'check'),
      F(cfg, 'satellites.fromBulletins', 'Take two-line sets from AMSAT / KEPS bulletins', 'check'),
      F(cfg, 'satellites.celestrakGroup', 'CelesTrak group to fetch (amateur; empty = never use the internet)'),
      F(cfg, 'satellites.updateHours', 'CelesTrak every (hours)', 'number'), F(cfg, 'satellites.dropAfterDays', 'Drop elements older than (days)', 'number'),
      F(cfg, 'satellites.minElevation', 'Lowest pass elevation shown (degrees)', 'number')),
    suiteBbsEmail(cfg, x),
    suiteMysqlCard(cfg, 'logins, messages and forwarding sessions', x),
  ];
};

/** FBB C_FILTER: who may connect */
function suiteBbsConnectFilter(cfg, x) {
  const F = x.F;
  const cf = (cfg.connectFilter ??= { mode: 'open', calls: [] });
  cf.calls ??= [];
  const box = h('div');
  /** The calls of the filter, drawn again after a change. */
  const draw = () => box.replaceChildren(
    cf.calls.length ? h('div', { class: 'table-wrap' }, h('table', {},
      h('thead', {}, h('tr', {}, h('th', {}, 'Call'), h('th', {}, 'Flag'), h('th', {}, 'Password (for flag 1)'), h('th', {}))),
      h('tbody', {}, cf.calls.map((e, i) => h('tr', {},
        h('td', {}, h('input', { value: e.call, style: { width: '110px' }, oninput: ev => { e.call = ev.target.value.toUpperCase().trim(); } })),
        h('td', {}, h('select', { onchange: ev => { e.flag = Number(ev.target.value); } },
          h('option', { value: 0, selected: e.flag === 0 }, cf.mode === 'open' ? '0 — shut out' : '0 — let in, no password'),
          h('option', { value: 1, selected: e.flag === 1 }, '1 — let in with the password'))),
        h('td', {}, h('input', { value: e.password || '', type: 'text', autocomplete: 'off', placeholder: '8+ characters', oninput: ev => { e.password = ev.target.value; } })),
        h('td', {}, h('button', { class: 'btn small danger', onclick: () => { cf.calls.splice(i, 1); draw(); } }, 'Remove'))))))) : h('div', { class: 'muted' }, 'No calls listed.'),
    h('div', { style: { marginTop: '8px' } }, h('button', { class: 'btn small', onclick: () => { cf.calls.push({ call: '', flag: 1, password: '' }); draw(); } }, '＋ Add call')));
  draw();
  return card('Connection filter (FBB C_FILTER)', h('div', { class: 'card-body' },
    h('div', { class: 'form-grid' },
      h('label', {}, 'Mode', h('select', { onchange: ev => { cf.mode = ev.target.value; draw(); } },
        [['open', 'Open — anyone; listed flag 0 are shut out'], ['closed', 'Closed — only listed calls'], ['readonly', 'Read-only — unlisted calls may read but not send']]
          .map(([v, t]) => h('option', { value: v, selected: cf.mode === v }, t)))),
      F(cfg, 'connectFilter.program', 'External C_FILTER program (optional, FBB exit codes)')),
    h('p', { class: 'muted' }, 'Flag 1 calls get FBB’s challenge on radio and through the node: “N0CALL-1> 12 3 27 8 15 [1763876543]”. They answer with the password letters at those places (in any line of text) or the MD5 of the number and password, as FBB terminal programs do. Telnet and web users have given their own password already. Forwarding partners always get in. Passwords here are kept as typed (the challenge needs them).'),
    box));
}

/** FBB M_FILTER: what happens to new messages */
function suiteBbsMessageFilter(cfg, x) {
  const F = x.F;
  const mf = (cfg.messageFilter ??= { rules: [] });
  mf.rules ??= [];
  const box = h('div');
  /** The rules of the filter, drawn again after a change. */
  const draw = () => box.replaceChildren(
    ...mf.rules.map((r, i) => h('div', { class: 'card card-body', style: { marginBottom: '8px' } }, h('div', { class: 'form-grid' },
      F(r, 'name', 'Name'), F(r, 'enabled', 'Enabled', 'check'),
      F(r, 'type', 'Type', 'select', [['', 'any'], ['P', 'private'], ['B', 'bulletin'], ['T', 'NTS traffic']]),
      F(r, 'action', 'Then', 'select', [['hold', 'hold for the sysop'], ['kill', 'kill'], ['archive', 'archive']]),
      F(r, 'from', 'From (calls, * and ? allowed)'), F(r, 'to', 'To (e.g. SALE, WX, *)'),
      F(r, 'at', '@ BBS or area (e.g. WW, #WOR, N0*)'), F(r, 'subject', 'Title contains (or /regex/)'),
      F(r, 'text', 'Text contains (or /regex/)', 'text', null, 'full'),
      F(r, 'olderThanDays', 'Older than (days, from the oldest R: line; empty or 0 = any age)', 'number'),
      h('div', {}, h('button', { class: 'btn small danger', onclick: () => { mf.rules.splice(i, 1); draw(); } }, 'Remove rule'))))),
    h('button', { class: 'btn small', onclick: () => { mf.rules.push({ enabled: true, name: '', type: '', from: '', to: '', at: '', subject: '', text: '', action: 'hold' }); draw(); } }, '＋ Add rule'));
  draw();
  return card('Message filter (FBB M_FILTER)', h('div', { class: 'card-body' },
    h('p', { class: 'muted' }, 'Every new message, typed here or forwarded in, is checked. The first rule whose filled-in fields all match decides. Held messages wait in Messages (status H) for you to release (REL) or kill; killed and archived ones are not forwarded but their BIDs still stop copies.'),
    box,
    h('div', { class: 'form-grid', style: { marginTop: '10px' } }, F(cfg, 'messageFilter.program', 'External M_FILTER program (optional: FILE TYPE FROM TO 0; exit 1 kill, 2 archive, 3 hold)', 'text', null, 'full'))));
}

/** the BBS's email gateway */
function suiteBbsEmail(cfg, x) {
  const { F, A } = x;
  const testTo = { to: '' };
  const out = h('div', { class: 'muted full' });
  return suiteSec('Email (personal mail to approved users’ email; their replies and new personal mail come back)',
    F(cfg, 'email.enabled', 'Email gateway on', 'check'), F(cfg, 'email.allowNew', 'Allow new messages by email (not only replies), with the user’s personal key', 'check'),
    F(cfg, 'email.address', 'BBS mailbox (From and Reply-To), e.g. bbs@example.org'), F(cfg, 'email.fromName', 'Sender name ($C = BBS call)'),
    F(cfg, 'email.smtp.host', 'Send through (mail relay host)'), F(cfg, 'email.smtp.port', 'Relay port', 'number'),
    F(cfg, 'email.imap.host', 'Mailbox server (IMAP)'), F(cfg, 'email.imap.port', 'IMAP port', 'number'),
    F(cfg, 'email.imap.user', 'Mailbox login (empty = the BBS mailbox address)'), F(cfg, 'email.imap.pass', 'Mailbox password', 'password'),
    F(cfg, 'email.imap.tls', 'TLS (port 993)', 'check'), F(cfg, 'email.pollSec', 'Check the mailbox every (seconds)', 'number'),
    F(cfg, 'email.keepDays', 'Delete handled mail from the mailbox after (days)', 'number'), h('div'),
    F(cfg, 'email.repliesPerEmail', 'Replies allowed to one email', 'number'), F(cfg, 'email.perUserPerDay', 'Messages by email per user per day', 'number'),
    F(cfg, 'email.webUrl', 'Web page address for links (https://bbs.example.org)'), F(cfg, 'email.telnetHint', 'Telnet address shown in emails (host port)'),
    F(testTo, 'to', 'Send a test email to'),
    h('div', { class: 'actions' },
      h('button', { class: 'btn', onclick: guard(async () => { out.textContent = 'Testing… (save settings first)'; const r = await A.api('POST', '/api/email/test', testTo); out.textContent = `Test email: ${r.sent}. Mailbox: ${r.mailbox}.`; }) }, 'Test'),
      h('button', { class: 'btn', onclick: guard(async () => { const r = await A.api('POST', '/api/email/poll', {}); out.textContent = `Mailbox check: ${r.result}.`; }) }, 'Check mailbox now')),
    out,
    h('div', { class: 'muted full' }, 'Users ask on their web page (My account), confirm by a link, and you approve them under Users. Only personal mail goes out, and only personal mail comes back: never bulletins.'));
}

// ------------------------------------------------------------------ Node (URONode-NG)

SUITE_APPS.node = (cfg, x) => {
  const { F } = x;
  cfg.aliases ??= []; cfg.links ??= []; cfg.ports ??= [];
  const aliasBox = h('div');
  // the aliases for this station's apps are made from Connections; only the others are edited here
  const drawAliases = () => aliasBox.replaceChildren(
    ...cfg.aliases.map((a, i) => x.isLocal(a) ? null : h('div', { class: 'card-body form-grid', style: { borderTop: '1px solid var(--line)' } },
      F(a, 'name', 'Name (what users type)'), F(a, 'minLen', 'Letters needed', 'number'),
      F(a, 'command', 'Command (telnet <host> <port> / connect <node>; %u = user call)'), F(a, 'description', 'Shown in help'),
      F(a, 'sendCall', 'Answer the far end’s callsign / login prompt with the user’s call', 'check'),
      h('div', {}, h('button', { class: 'btn small danger', onclick: () => { cfg.aliases.splice(i, 1); drawAliases(); } }, 'Remove')))).filter(Boolean),
    h('div', { class: 'card-body' },
      h('div', { class: 'muted', style: { marginBottom: '8px' } }, 'The commands for this station’s BBS, cluster and chat are under Connections above.'),
      h('button', { class: 'btn small', onclick: () => { cfg.aliases.push({ name: '', minLen: 2, command: 'telnet 127.0.0.1 23', sendCall: false, description: '' }); drawAliases(); } }, '+ Add alias')));
  drawAliases();
  const linkBox = h('div');
  const drawLinks = () => linkBox.replaceChildren(
    ...cfg.links.map((l, i) => h('div', { class: 'card-body form-grid', style: { borderTop: '1px solid var(--line)' } },
      F(l, 'name', 'Name'), F(l, 'port', 'Port', 'select', cfg.ports.map(p => [p.name, p.name])), F(l, 'call', 'Callsign'), F(l, 'digis', 'Via (digipeaters)', 'list'),
      h('div', {}, h('button', { class: 'btn small danger', onclick: () => { cfg.links.splice(i, 1); drawLinks(); } }, 'Remove')))),
    h('div', { class: 'card-body' }, h('button', { class: 'btn small', onclick: () => { cfg.links.push({ name: '', port: cfg.ports[0]?.name || '', call: '', digis: [] }); drawLinks(); } }, '+ Add link')));
  drawLinks();
  return [
    suiteSec('Node', F(cfg, 'node.call', 'Node callsign (e.g. N0CALL-3)'), F(cfg, 'node.alias', 'NET/ROM alias (up to 6, e.g. SALEM)'),
      F(cfg, 'node.sysopCall', 'Sysop callsign'), F(cfg, 'node.hostName', 'Host name (shown at telnet login)'),
      F(cfg, 'node.qth', 'QTH'), F(cfg, 'node.locator', 'Locator'), F(cfg, 'node.email', 'Sysop email (shown when a password is needed)'),
      F(cfg, 'node.prompt', 'Prompt ($A alias, $C call, $U user)'),
      F(cfg, 'node.motd', 'Welcome text ($A alias, $C call, $U user)', 'textarea', null, 'full'),
      F(cfg, 'node.info', 'Info command text', 'textarea', null, 'full'), F(cfg, 'node.announce', 'Announce command text', 'textarea', null, 'full')),
    suiteRow(
      suiteSec('Telnet (users)', F(cfg, 'telnet.enabled', 'Enabled', 'check'), F(cfg, 'telnet.bind', 'Listen on (0.0.0.0 = everywhere)'), F(cfg, 'telnet.port', 'Port (URONode uses 3694)', 'number'),
        F(cfg, 'telnet.requirePassword', 'A password is needed over telnet', 'check'), F(cfg, 'telnet.allowNewUsers', 'Without a password: let unknown calls in', 'check'),
        F(cfg, 'telnet.trustedHosts', 'Programs that log users in by callsign (IPs, e.g. 127.0.0.1: the BBS forwarding out through the node)', 'list', null, 'full')),
      suiteWeb(cfg, F, 'node')),
    suiteSec('NET/ROM', F(cfg, 'netrom.enabled', 'Enabled', 'check'), F(cfg, 'netrom.nodesIntervalMin', 'NODES broadcast every (min)', 'number'),
      F(cfg, 'netrom.minQuality', 'Lowest quality kept', 'number'), F(cfg, 'netrom.obsInit', 'Obsolescence start', 'number'),
      F(cfg, 'netrom.obsMinBroadcast', 'Lowest obsolescence broadcast', 'number'), F(cfg, 'netrom.ttl', 'Time to live (hops)', 'number'),
      F(cfg, 'netrom.window', 'Circuit window', 'number'), F(cfg, 'netrom.timeoutSec', 'Circuit timeout (s)', 'number'), F(cfg, 'netrom.retries', 'Circuit retries', 'number'),
      F(cfg, 'netrom.linkIdleMin', 'Drop an idle neighbour link after (min)', 'number')),
    suiteSec('What users may do (defaults; per user under Users)', F(cfg, 'perms.rf', 'AX.25 connects out', 'check'), F(cfg, 'perms.netrom', 'NET/ROM connects', 'check'),
      F(cfg, 'perms.telnetLocal', 'Telnet to local / AMPRNet hosts', 'check'), F(cfg, 'perms.telnetInternet', 'Telnet to internet hosts', 'check'),
      F(cfg, 'gatewayCall', 'AX.25 connects go out as', 'select', [['invert', 'the user’s call, SSID 15-n (Linux node style)'], ['node', 'the node’s call']]),
      F(cfg, 'escapeChar', 'Escape character (^T = Ctrl-T)')),
    suiteSec('Limits', F(cfg, 'limits.maxUsers', 'Most users at once', 'number'), F(cfg, 'limits.idleTimeoutMin', 'Disconnect idle users after (min, 0 = never)', 'number'),
      F(cfg, 'limits.connTimeoutMin', 'Drop an outgoing connection with no traffic after (min)', 'number')),
    suiteMysqlCard(cfg, 'logins, NET/ROM circuits and frame counts', x),
    card('Command aliases', aliasBox),
    card('Fixed AX.25 links (C <name>)', linkBox),
  ];
};

// ------------------------------------------------------------------ Cluster (DXCluster-NG)

SUITE_APPS.cluster = (cfg, x) => {
  const { F, A } = x;
  cfg.agw ??= [];
  const agw = cfg.agw[0] || (cfg.agw[0] = { name: 'radio', enabled: false, host: '127.0.0.1', port: 8000, calls: [cfg.node?.call], monitor: false });
  const ctyIn = h('input', { type: 'file', accept: '.dat', onchange: guard(async e => {
    const f = e.target.files[0]; if (!f) return;
    const r = await A.api('POST', '/api/cty', await f.text(), true);
    toast(r.result);
  }) });
  return [
    suiteSec('Cluster', F(cfg, 'node.call', 'Cluster callsign (e.g. N0CALL-2)'), F(cfg, 'node.sysopCall', 'Sysop callsign'), F(cfg, 'node.sysopName', 'Sysop name'),
      F(cfg, 'node.qth', 'QTH'), F(cfg, 'node.locator', 'Locator'), F(cfg, 'node.email', 'Sysop email'),
      F(cfg, 'node.motd', 'Message of the day ($C node, $N name, $U call)', 'textarea', null, 'full')),
    suiteRow(
      suiteSec('Telnet (users and nodes)', F(cfg, 'telnet.enabled', 'Enabled', 'check'), F(cfg, 'telnet.bind', 'Listen on (0.0.0.0 = everywhere)'), F(cfg, 'telnet.port', 'Port', 'number'),
        F(cfg, 'telnet.allowNewUsers', 'Let new users log in', 'check'), F(cfg, 'telnet.requirePassword', 'Users must have a password (telnet; not on the radio)', 'check'),
        F(cfg, 'telnet.trustedHosts', 'Packet nodes whose users need only their callsign (IPs; 127.0.0.1 = this computer’s node; never sysop)', 'list', null, 'full')),
      suiteWeb(cfg, F, 'cluster')),
    suiteSec('Radio (AGWPE: Direwolf, SoundModem)', F(agw, 'enabled', 'Enabled', 'check'), F(agw, 'host', 'Host'), F(agw, 'port', 'Port', 'number'),
      F(agw, 'calls', 'Callsigns to answer on', 'list')),
    suiteRow(
      suiteSec('Spots', F(cfg, 'spots.keepDays', 'Keep spots for (days)', 'number'), F(cfg, 'spots.dupeMinutes', 'Same spot again refused for (minutes)', 'number'),
        F(cfg, 'spots.showLines', 'SH/DX default lines', 'number')),
      suiteSec('Links', F(cfg, 'links.pingIntervalSec', 'Ping interval (s)', 'number'), F(cfg, 'links.pingObscount', 'Unanswered pings before dropping', 'number'),
        F(cfg, 'links.retrySec', 'Reconnect after (s)', 'number'))),
    suiteSec('Reverse Beacon Network', F(cfg, 'rbn.enabled', 'Get skimmer spots (users SET/SKIMMER to see them)', 'check'), F(cfg, 'rbn.host', 'Host'),
      F(cfg, 'rbn.port', 'CW/RTTY port', 'number'), F(cfg, 'rbn.ft8Port', 'FT8/FT4 port (0 = off)', 'number'), F(cfg, 'rbn.call', 'Log in as (empty = cluster call)')),
    suiteSec('Alerts (watch list)', F(cfg, 'alerts.enabled', 'Send watch-list alerts', 'check'), F(cfg, 'alerts.smtpHost', 'Mail server (SMTP)'), F(cfg, 'alerts.smtpPort', 'SMTP port', 'number'),
      F(cfg, 'alerts.from', 'From address (empty = dxcluster@this host)'), F(cfg, 'alerts.ntfyServer', 'ntfy server'), F(cfg, 'alerts.repeatMinutes', 'Same station alerts again after (min)', 'number'),
      F(cfg, 'alerts.userWebhooks', 'Users may use webhooks (the cluster then calls any address they type; the sysop always may)', 'check', null, 'full')),
    suiteMysqlCard(cfg, 'spots and logins', x),
    suiteSec('Limits', F(cfg, 'limits.maxUsers', 'Most users at once', 'number'), F(cfg, 'limits.idleTimeoutMin', 'Disconnect idle users after (min, 0 = never)', 'number')),
    suiteClusterCty(cfg, ctyIn, x),
  ];
};

/** Cluster → Country file: automatic updates from country-files.com, Check now, or upload by hand. */
function suiteClusterCty(cfg, ctyIn, x) {
  const { F, A } = x;
  const line = h('div', { class: 'muted' });
  const when = t => new Date(t).toISOString().slice(0, 16).replace('T', ' ') + 'Z';
  /** The country file in use and when it is checked. */
  const show = c => {
    const parts = [`${c?.entities ?? '?'} countries, ${c?.version ? 'released ' + c.version : 'release date unknown'}.`];
    if (c?.lastCheck) parts.push(`Last checked ${when(c.lastCheck)}: ${c.lastResult}`);
    if (c?.auto !== 'off' && c?.nextCheck) parts.push(`Next check about ${when(c.nextCheck)}.`);
    line.textContent = parts.join(' ');
  };
  A.get('/api/status').then(s => show(s?.cty)).catch(() => {});
  const check = guard(async () => { const r = await A.api('POST', '/api/cty/update', {}); toast(r.result); show(r.cty); });
  return card('Country file (cty.dat)', h('div', { class: 'card-body form-grid' },
    F(cfg, 'cty.auto', 'Update automatically (Save to apply)', 'select', [['weekly', 'Every week'], ['monthly', 'Every month'], ['off', 'Off (load it by hand)']]),
    F(cfg, 'cty.url', 'Download from'),
    h('div', { class: 'full' }, line),
    h('div', { class: 'full', style: { display: 'flex', gap: '12px', alignItems: 'center', flexWrap: 'wrap' } },
      h('button', { class: 'btn', onclick: check }, 'Check now'), h('span', { class: 'muted' }, 'or load a cty.dat file:'), ctyIn)));
}

// ------------------------------------------------------------------ Chat (Chat-NG)

SUITE_APPS.chat = (cfg, x) => {
  const { F } = x;
  return [
    suiteSec('Chat server', F(cfg, 'chat.call', 'Callsign (e.g. N0CALL-4)'), F(cfg, 'chat.alias', 'Alias (up to 6, e.g. SALCHT)'),
      F(cfg, 'chat.sysopCall', 'Sysop callsign'), F(cfg, 'chat.sysopName', 'Sysop name'),
      F(cfg, 'chat.qth', 'QTH'), F(cfg, 'chat.hostName', 'Host name'),
      F(cfg, 'chat.welcome', 'Welcome text ($A alias, $C call, $U user, $W new line)', 'textarea', null, 'full'),
      F(cfg, 'chat.signoff', 'Said on /B and /QUIT'),
      F(cfg, 'chat.idleMin', 'Disconnect users idle for (min, 0 = never)', 'number'),
      F(cfg, 'chat.historyHours', 'Keep messages for /HISTORY (hours)', 'number')),
    suiteRow(
      suiteSec('Telnet', F(cfg, 'telnet.enabled', 'Enabled', 'check'), F(cfg, 'telnet.bind', 'Listen on (0.0.0.0 = everywhere)'), F(cfg, 'telnet.port', 'Port', 'number'),
        F(cfg, 'telnet.trustedHosts', 'Packet nodes that log users in by callsign only (their IPs; this computer’s node: see Connections)', 'list', null, 'full')),
      suiteWeb(cfg, F, 'chat')),
    suiteMysqlCard(cfg, 'logins, messages and link sessions', x),
  ];
};
