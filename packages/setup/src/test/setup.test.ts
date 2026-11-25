/*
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
  if (process.platform !== 'win32') assert.match(out, /systemctl enable --now fbb-ng uronode-ng dxcluster-ng chat-ng/);
  const bbs = JSON.parse(fs.readFileSync(path.join(root, 'fbb-ng', 'fbb.json'), 'utf8'));
  assert.equal(bbs.bbs.call, 'NA7KR-1');
  assert.equal(bbs.forwarding.partners[0].call, 'K7EK');
  assert.ok(fs.readdirSync(path.join(root, 'fbb-ng')).some(f => f.startsWith('fbb.json.bak-')), 'backup made');
  for (const f of ['uronode-ng/uronode.json', 'dxcluster-ng/dxcluster.json', 'chat-ng/chat.json', 'packet-suite/setup.json']) assert.ok(fs.existsSync(path.join(root, f)), f);
  fs.rmSync(root, { recursive: true, force: true });
});
