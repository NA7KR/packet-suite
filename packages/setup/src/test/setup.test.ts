/**
 * File Name setup.test.ts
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
 * Part of : Tests
 * Purpose : The settings that setup makes, and the program itself.
 *
 * Setup: answers → each app's settings, checks, merging into existing files, and the CLI end to end.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { buildConfigs, check, defaultAnswers, mergeInto } from '../configs';

const salem = () => ({ ...defaultAnswers('NA7KR'), name: 'Kevin', qth: 'Salem, OR', locator: 'cn84LV', zip: '97302', hierarchy: 'NA7KR.#WOR.OR.USA.NOAM',
  nodeAlias: 'SALEM', bbsAlias: 'SALBBS', clusterAlias: 'SALDX', chatAlias: 'SALCHT', hostName: 'node.example.org', accountsFile: '/var/lib/packet-accounts/accounts.db' });

test('the four apps get matching calls, aliases and ports, and the node knows the other three', () => {
  const c = buildConfigs(salem());
  assert.equal(c.bbs.bbs.call, 'NA7KR-1');
  assert.equal(c.bbs.bbs.locator, 'CN84lv');
  assert.equal(c.cluster.node.call, 'NA7KR-2');
  assert.equal(c.node.node.call, 'NA7KR-3');
  assert.equal(c.chat.chat.call, 'NA7KR-4');
  assert.deepEqual(c.node.applications.map((x: any) => `${x.alias}:${x.call} ${x.command}`), [
    'SALCHT:NA7KR-4 telnet 127.0.0.1 3600', 'SALBBS:NA7KR-1 telnet 127.0.0.1 6300', 'SALDX:NA7KR-2 telnet 127.0.0.1 7300']);
  assert.deepEqual(c.node.aliases.map((x: any) => x.name), ['BBS', 'DXCluster', 'CHAT']);
  assert.deepEqual(c.bbs.telnet.trustedHosts, ['127.0.0.1'], 'the BBS trusts the node on this machine');
  assert.equal(c.node.ports[0].quality, 203);
  for (const k of ['bbs', 'node', 'cluster', 'chat'] as const) {
    assert.equal(c[k].telnet.bind, '::', `${k} telnet on IPv6 and IPv4`);
    assert.equal(c[k].web.bind, '127.0.0.1', `${k} web console on this computer only by default`);
    assert.equal(c[k].accounts.file, '/var/lib/packet-accounts/accounts.db');
  }
  assert.deepEqual(check(salem()), []);
});

test('only the chosen apps; the node only links to what is installed', () => {
  const a = { ...salem(), apps: ['node', 'cluster'] as any };
  const c = buildConfigs(a);
  assert.deepEqual(Object.keys(c).sort(), ['cluster', 'node']);
  assert.deepEqual(c.node.applications.map((x: any) => x.alias), ['SALDX']);
  assert.deepEqual(c.node.telnet.trustedHosts, [], 'no BBS here: nobody is trusted by callsign');
});

test('checks catch bad calls, clashing SSIDs and ports, long aliases', () => {
  const a = { ...salem(), call: 'NA7KR-1', ssid: { bbs: 1, node: 1, cluster: 2, chat: 4 }, nodeAlias: 'SALEMOR', locator: 'ZZ99' };
  a.ports = { ...a.ports, chat: 6300 };
  const p = check(a).join(' | ');
  for (const w of ['callsign', 'own SSID', 'node alias', 'locator', 'share a port']) assert.ok(p.includes(w), `expected "${w}" in: ${p}`);
});

test('merging keeps everything setup does not own, and an existing node keeps its ports and peers', () => {
  const existing = {
    bbs: { call: 'OLD-1', qth: 'Old' }, forwarding: { partners: [{ call: 'PI8ZTM' }] }, telnet: { port: 6300, allowNewUsers: false },
  };
  const m = mergeInto(existing, buildConfigs(salem()).bbs, 'bbs');
  assert.equal(m.bbs.call, 'NA7KR-1');
  assert.equal(m.forwarding.partners[0].call, 'PI8ZTM', 'partners kept');
  assert.equal(m.telnet.allowNewUsers, false, 'other telnet settings kept');
  const node = mergeInto({ ports: [{ name: 'udp', udpPort: 10093, peers: [{ call: 'PI1ZTM' }] }, { name: 'axip', kind: 'kiss-tcp' }] },
    buildConfigs({ ...salem(), ports: { ...salem().ports, axudp: 10094 } }).node, 'node');
  assert.equal(node.ports.length, 2);
  assert.equal(node.ports[0].peers[0].call, 'PI1ZTM');
  assert.equal(node.ports[0].udpPort, 10094);
});

test('CLI with --answers writes every file, backs up an existing one, and remembers the answers', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'suite-setup-'));
  fs.mkdirSync(path.join(root, 'fbb-ng'));
  fs.writeFileSync(path.join(root, 'fbb-ng', 'fbb.json'), JSON.stringify({ forwarding: { partners: [{ call: 'K7EK' }] } }));
  const ans = path.join(root, 'answers.json');
  fs.writeFileSync(ans, JSON.stringify({ call: 'na7kr', name: 'Kevin', locator: 'CN84lv', nodeAlias: 'SALEM', bbsAlias: 'SALBBS', clusterAlias: 'SALDX', chatAlias: 'SALCHT', hierarchy: 'NA7KR.#WOR.OR.USA.NOAM' }));
  const out = execFileSync(process.execPath, [path.join(__dirname, '..', 'cli.js'), '--data-root', root, '--answers', ans], { encoding: 'utf8' });
  assert.match(out, /Written:/);
  if (process.platform !== "win32") assert.match(out, /systemctl enable --now fbb-ng uronode-ng dxcluster-ng chat-ng packet-portal/);
  const bbs = JSON.parse(fs.readFileSync(path.join(root, 'fbb-ng', 'fbb.json'), 'utf8'));
  assert.equal(bbs.bbs.call, 'NA7KR-1');
  assert.equal(bbs.forwarding.partners[0].call, 'K7EK');
  assert.ok(fs.readdirSync(path.join(root, 'fbb-ng')).some(f => f.startsWith('fbb.json.bak-')), 'backup made');
  for (const f of ['uronode-ng/uronode.json', 'dxcluster-ng/dxcluster.json', 'chat-ng/chat.json', 'packet-suite/setup.json']) assert.ok(fs.existsSync(path.join(root, f)), f);
  fs.rmSync(root, { recursive: true, force: true });
});

test('with shared accounts, setup creates the sysop once: one starting password for every app, changed at first sign-in', async () => {
  const { SharedAccounts } = await import('@na7kr/packet-common/dist/accounts');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'suite-setup-'));
  const ans = path.join(root, 'answers.json');
  const db = path.join(root, 'packet-accounts', 'accounts.db');
  fs.writeFileSync(ans, JSON.stringify({ call: 'N0CALL', nodeAlias: 'TSTND', accountsFile: db, apps: ['bbs', 'node'] }));
  const cli = path.join(__dirname, '..', 'cli.js');
  const out = execFileSync(process.execPath, [cli, '--data-root', root, '--answers', ans], { encoding: 'utf8' });
  assert.match(out, /the same in every app/);
  const pwf = path.join(root, 'packet-suite', 'INITIAL-SYSOP-PASSWORD.txt');
  assert.match(fs.readFileSync(pwf, 'utf8'), /callsign: N0CALL\n  password: \S{12}/);
  const sa = new SharedAccounts(db, 'bbs');
  const acct = sa.get('N0CALL')!;
  assert.ok(acct.password.startsWith('scrypt$'));
  assert.equal(acct.mustChange, true);
  assert.deepEqual(acct.apps, ['bbs', 'node']);
  sa.close();
  // a second run keeps the password and only adds apps
  fs.writeFileSync(ans, JSON.stringify({ call: 'N0CALL', nodeAlias: 'TSTND', accountsFile: db, apps: ['bbs', 'node', 'chat'] }));
  fs.rmSync(pwf);
  const out2 = execFileSync(process.execPath, [cli, '--data-root', root, '--answers', ans], { encoding: 'utf8' });
  assert.match(out2, /existing password/);
  const sa2 = new SharedAccounts(db, 'bbs');
  assert.equal(sa2.get('N0CALL')!.password, acct.password);
  assert.deepEqual(sa2.get('N0CALL')!.apps, ['bbs', 'node', 'chat']);
  sa2.close();
  assert.ok(!fs.existsSync(pwf));
  fs.rmSync(root, { recursive: true, force: true });
});

test('landing page: each installed app with its call, alias, telnet address and console link; running or not', async () => {
  const { page } = await import('../portal');
  const net = await import('node:net');
  const srv = net.createServer(s => s.end());
  await new Promise<void>(r => srv.listen(0, '127.0.0.1', () => r()));
  const p = (srv.address() as import('node:net').AddressInfo).port;
  const a = { ...salem(), apps: ['bbs', 'node'] as any, ports: { ...salem().ports, bbs: p } };
  const html = await page(a, 'localhost:8070');
  assert.match(html, /SALBBS:NA7KR-1/);
  assert.match(html, /SALEM:NA7KR-3/);
  assert.doesNotMatch(html, /SALDX/, 'cluster not installed, not shown');
  assert.match(html, /node\.example\.org 3694/);
  assert.match(html, /http:\/\/localhost:8088\//);
  assert.match(html, /BBS \(FBB-NG\) · <span class="ok">running/);
  assert.match(html, /Node \(URONode-NG\) · <span class="down">not running/);
  const far = await page(a, 'station.example.org:8070');
  assert.doesNotMatch(far, /Open the web console/, 'consoles on this computer only: no links for visitors');
  assert.match(await page(null, 'x'), /packet-suite-setup/);
  srv.close();
});

test('interactive setup works with answers piped in (as a script would)', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'suite-setup-'));
  const input = ['GW1NGL', 'Kevin', 'Test station', '', 'y', 'y', 'y', 'y', '', '', '', '', 'GWTEST', 'packet-test.example.org', '', '', '', 'GW1NGL.#WLS.GBR.EURO', '', 'y', 'n', 'n'].join('\n') + '\n';
  const out = execFileSync(process.execPath, [path.join(__dirname, '..', 'cli.js'), '--data-root', root], { input, encoding: 'utf8' });
  assert.match(out, /Written:/);
  const node = JSON.parse(fs.readFileSync(path.join(root, 'uronode-ng', 'uronode.json'), 'utf8'));
  assert.equal(node.node.call, 'GW1NGL-3');
  assert.equal(node.node.alias, 'GWTEST');
  assert.deepEqual(node.applications.map((x: any) => x.alias), ['GWTCHT', 'GWTBBS', 'GWTDX']);
  const bbs = JSON.parse(fs.readFileSync(path.join(root, 'fbb-ng', 'fbb.json'), 'utf8'));
  assert.equal(bbs.bbs.hierarchy, 'GW1NGL.#WLS.GBR.EURO');
  assert.equal(bbs.web.bind, '0.0.0.0', 'web on the LAN as answered');
  fs.rmSync(root, { recursive: true, force: true });
});

test('landing page version notice: shown only when the published release is newer', async () => {
  const { newer, versionHtml, page } = await import('../portal');
  assert.equal(newer('0.1.3', '0.1.2'), true);
  assert.equal(newer('0.2.0', '0.1.12'), true);
  assert.equal(newer('0.1.10', '0.1.9'), true);
  assert.equal(newer('0.1.2', '0.1.2'), false);
  assert.equal(newer('0.1.2', '0.1.3'), false);
  assert.equal(newer('0.1.2', '0.1.2-dev.1'), true, 'the release is newer than its dev build');
  assert.equal(newer('0.1.2', '0.1.2~dev.1'), true);
  assert.equal(newer('junk', '0.1.2'), false);
  const up = versionHtml({ installed: '0.1.2', latest: { version: '0.1.3', date: '2026-12-01' } });
  assert.match(up.banner, /A new version is available: 0\.1\.3/);
  assert.match(up.banner, /href="https:\/\/packet\.na7kr\.radio\/downloads\.html"/);
  const same = versionHtml({ installed: '0.1.3', latest: { version: '0.1.3' } });
  assert.equal(same.banner, '');
  assert.match(same.footer, /Packet Suite 0\.1\.3 · up to date/);
  assert.equal(versionHtml({ installed: '0.1.2', latest: null }).banner, '', 'no check or offline: no notice');
  const html = await page({ ...salem(), apps: [] as any }, 'localhost:8070', { installed: '0.1.2', latest: { version: '0.1.3' } });
  assert.match(html, /class="update"/);
});
