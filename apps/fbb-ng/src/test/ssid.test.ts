/*
 * A BBS on the air with an SSID (NA7KR-1): mail addresses, BIDs and forwarding logins use
 * the call without it, as in FBB, so mail for @NA7KR stays local.
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { boot } from '../main';
import { defaultConfig } from '../config';

process.env.FBB_QUIET = '1';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fbbng-ssid-'));
const c: any = defaultConfig();
c.bbs.call = 'NA7KR-1';
c.bbs.hierarchy = 'NA7KR.#WOR.OR.USA.NOAM';
c.bbs.sysopCall = 'NA7KR';
c.telnet.enabled = false;
c.web.enabled = false;
c.agw = [];
c.forwarding.partners = [];
fs.writeFileSync(path.join(dir, 'fbb.json'), JSON.stringify(c, null, 2));
const { bbs, forwarder } = boot(dir);
after(() => { forwarder.stop(); setTimeout(() => process.exit(0), 200).unref(); });

test('the on-air call keeps its SSID; the mail call does not', () => {
  assert.equal(bbs.call, 'NA7KR-1');
  assert.equal(bbs.mailCall, 'NA7KR');
});

test('mail for @NA7KR, @NA7KR-1 and the full hierarchy is local', () => {
  for (const at of ['NA7KR', 'NA7KR-1', 'NA7KR.#WOR.OR.USA.NOAM']) assert.ok(bbs.isLocal(at), at);
  assert.ok(!bbs.isLocal('W0CALL.#WOR.OR.USA.NOAM'));
});

test('a private message to @NA7KR gets our hierarchy and a BID without the SSID', () => {
  const m = bbs.post({ type: 'P', from: 'K7EK', to: 'NA7KR', at: 'NA7KR', subject: 'test', body: 'hi' });
  assert.equal(m.at_bbs, 'NA7KR.#WOR.OR.USA.NOAM');
  assert.match(m.bid, /_NA7KR$/);
  assert.match(m.headers ?? '', /@:NA7KR\.#WOR/);
});
