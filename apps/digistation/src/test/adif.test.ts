/**
 * File Name adif.test.ts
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
 * Part of : Tests – npm test
 * Purpose : Tests ADIF records and sending them.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import dgram from 'node:dgram';
import type { Ft8Qso } from '../shared/types';
import { adifDatagram, adifRecord, bandOf, sendAdifUdp } from '../main/adif';

const qso: Ft8Qso = {
  call: 'W9XYZ', grid: 'EN37', rstSent: '-13', rstRcvd: '-08', freqHz: 14_075_500, mode: 'FT8',
  timeOn: Date.UTC(2026, 10, 17, 12, 0, 15), timeOff: Date.UTC(2026, 10, 17, 12, 1, 30), myCall: 'NA7KR', myGrid: 'CN84',
};

test('ADIF record has what a logbook needs', () => {
  assert.equal(adifRecord(qso),
    '<call:5>W9XYZ <gridsquare:4>EN37 <mode:3>FT8 <rst_sent:3>-13 <rst_rcvd:3>-08 '
    + '<qso_date:8>20261117 <time_on:6>120015 <qso_date_off:8>20261117 <time_off:6>120130 '
    + '<band:3>20m <freq:9>14.075500 <station_callsign:5>NA7KR <my_gridsquare:4>CN84 <eor>');
  assert.match(adifRecord({ ...qso, mode: 'FT4' }), /<mode:4>MFSK <submode:3>FT4 /);
  assert.match(adifRecord({ ...qso, mode: 'PSK31' }), /<mode:3>PSK <submode:5>PSK31 /);
  assert.match(adifRecord({ ...qso, mode: 'PSK250' }), /<mode:3>PSK <submode:6>PSK250 /);
  assert.match(adifRecord({ ...qso, mode: 'QPSK31' }), /<mode:3>PSK <submode:6>QPSK31 /);
  assert.match(adifRecord({ ...qso, mode: 'OLIVIA 16/500' }), /<mode:6>OLIVIA <submode:13>OLIVIA 16\/500 /);
  assert.match(adifRecord({ ...qso, mode: 'THOR16' }), /<mode:4>THOR <submode:6>THOR16 /);
  assert.match(adifRecord({ ...qso, mode: 'THOR-M' }), /<mode:4>THOR <submode:6>THOR-M /);
  assert.match(adifRecord({ ...qso, mode: 'THOR25X4' }), /<mode:4>THOR <submode:8>THOR25X4 /);
  assert.match(adifRecord({ ...qso, mode: 'THOR100' }), /<mode:4>THOR <submode:7>THOR100 /);
  assert.match(adifRecord({ ...qso, mode: 'DOM11' }), /<mode:6>DOMINO <submode:5>DOM11 /);
  assert.match(adifRecord({ ...qso, mode: 'DOM-M' }), /<mode:6>DOMINO <submode:5>DOM-M /);
  assert.match(adifRecord({ ...qso, mode: 'MT63-1KL' }), /<mode:4>MT63 /);
  assert.doesNotMatch(adifRecord({ ...qso, mode: 'MT63-1KL' }), /submode/);
  // Throb: mode THRB, submode THROB1 … THROB4; ThrobX: THRBX1 … THRBX4 (ADIF 3.1)
  assert.match(adifRecord({ ...qso, mode: 'THROB2' }), /<mode:4>THRB <submode:6>THROB2 /);
  assert.match(adifRecord({ ...qso, mode: 'THROBX1' }), /<mode:4>THRB <submode:6>THRBX1 /);
  // FSQ: MFSK with submode FSQCALL (ADIF 3.1)
  assert.match(adifRecord({ ...qso, mode: 'IFKP' }), /<mode:4>MFSK <submode:4>IFKP /);
  // NAVTEX and SITOR-B: TOR with that as submode (ADIF 3.1)
  assert.match(adifRecord({ ...qso, mode: 'NAVTEX' }), /<mode:3>TOR <submode:6>NAVTEX /);
  assert.match(adifRecord({ ...qso, mode: 'SITORB' }), /<mode:3>TOR <submode:6>SITORB /);
  assert.match(adifRecord({ ...qso, mode: 'FAX' }), /<mode:3>FAX <(?!submode)/);
  assert.match(adifRecord({ ...qso, mode: 'FSQ' }), /<mode:4>MFSK <submode:7>FSQCALL /);
  // Feld Hell: HELL; the variants HELL with their submode (ADIF 3.1)
  assert.match(adifRecord({ ...qso, mode: 'HELL' }), /<mode:4>HELL (?!<submode)/);
  assert.match(adifRecord({ ...qso, mode: 'SLOWHELL' }), /<mode:4>HELL <submode:8>SLOWHELL /);
  assert.match(adifRecord({ ...qso, mode: 'HELLX9' }), /<mode:4>HELL <submode:6>HELLX9 /);
  assert.match(adifRecord({ ...qso, mode: 'FSKHELL' }), /<mode:4>HELL <submode:7>FSKHELL /);
  assert.match(adifRecord({ ...qso, mode: 'HFSK' }), /<mode:4>HELL <submode:4>HFSK /);
  assert.match(adifRecord({ ...qso, mode: 'HELL80' }), /<mode:4>HELL <submode:6>HELL80 /);
  assert.match(adifRecord({ ...qso, mode: 'HELL' }), /<mode:4>HELL /);
  assert.match(adifRecord({ ...qso, mode: 'MFSK16' }), /<mode:4>MFSK <submode:6>MFSK16 /);
  assert.match(adifRecord({ ...qso, mode: 'MFSK4' }), /<mode:4>MFSK <submode:5>MFSK4 /);
  assert.match(adifRecord({ ...qso, mode: 'MFSK128' }), /<mode:4>MFSK <submode:7>MFSK128 /);
  assert.match(adifRecord({ ...qso, mode: 'MFSK64L' }), /<mode:4>MFSK <submode:7>MFSK64L /);
  assert.match(adifRecord({ ...qso, mode: 'PSK1000' }), /<mode:3>PSK <submode:7>PSK1000 /);
  assert.match(adifRecord({ ...qso, mode: 'QPSK500' }), /<mode:3>PSK <submode:7>QPSK500 /);
  assert.match(adifRecord({ ...qso, mode: 'CONTESTIA 8/250' }), /<mode:8>CONTESTI /);
  assert.doesNotMatch(adifRecord({ ...qso, mode: 'CONTESTIA 8/250' }), /submode/);
  assert.equal(bandOf(7_074_000), '40m');
  assert.equal(bandOf(50_313_000), '6m');
});

test('UDP datagram to HRD Logbook (as WSJT-X\'s logged-contact ADIF broadcast)', async () => {
  const d = adifDatagram(qso).toString();
  assert.ok(d.startsWith('<adif_ver:5>3.1.0\n<programid:11>DigiStation\n<EOH>\n<call:5>W9XYZ '));
  assert.ok(d.endsWith('<my_gridsquare:4>CN84 <EOR>'));

  const rx = dgram.createSocket('udp4');
  await new Promise<void>(r => rx.bind(0, '127.0.0.1', () => r()));
  const got = new Promise<string>(r => rx.once('message', m => r(m.toString())));
  await sendAdifUdp(qso, '127.0.0.1', rx.address().port);
  assert.equal(await got, d);
  rx.close();
});
