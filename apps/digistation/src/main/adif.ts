/**
 * File Name adif.ts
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
// ADIF (Amateur Data Interchange Format) records for logged QSOs, and sending
// them to a logbook (HRD Logbook's QSO Forwarding, N1MM, Log4OM …) over UDP.
import dgram from 'node:dgram';
import type { Ft8Qso, LogSettings } from '../shared/types';

const BANDS: [string, number, number][] = [
  ['2190m', 0.1357, 0.1378], ['630m', 0.472, 0.479], ['160m', 1.8, 2.0], ['80m', 3.5, 4.0], ['60m', 5.06, 5.45],
  ['40m', 7.0, 7.3], ['30m', 10.1, 10.15], ['20m', 14.0, 14.35], ['17m', 18.068, 18.168], ['15m', 21.0, 21.45],
  ['12m', 24.89, 24.99], ['10m', 28.0, 29.7], ['6m', 50, 54], ['4m', 70, 71], ['2m', 144, 148], ['1.25m', 222, 225], ['70cm', 420, 450],
];

export const bandOf = (hz: number) => BANDS.find(([, lo, hi]) => hz / 1e6 >= lo && hz / 1e6 <= hi)?.[0] ?? '';

const field = (name: string, v: string | undefined) => (v ? `<${name}:${Buffer.byteLength(v, 'utf8')}>${v} ` : '');

function dateTime(ms: number) {
  const iso = new Date(ms).toISOString(); // 2026-11-17T12:00:15.000Z
  return { date: iso.slice(0, 10).replace(/-/g, ''), time: iso.slice(11, 19).replace(/:/g, '') };
}

/** ADIF mode fields: FT8 is a mode of its own; FT4 is MFSK with submode FT4 (as WSJT-X logs it);
 * JTTY is MFSK with submode JTTY (as WSJT-X logs it);
 * PSK31 … PSK1000, QPSK31 … QPSK500 PSK125R … PSK1000R and 8PSK125 … 8PSK1000 and 8PSK125F … 8PSK1200F and PSK63RC4 … PSK1000RC2, PSK63F and PSK125C12 … PSK1000C2 are PSK with that as submode (ADIF 3, as fldigi); OFDM500F … OFDM3500 are OFDM (fldigi's export mode) with that as submode; "OLIVIA 16/500" is OLIVIA with that as its submode;
 * THOR-M, THOR4 … THOR22 and THOR25X4 … THOR100 are THOR with that as submode (ADIF 3.1); DominoEX DOM-M, DOM4 … DOM22 are DOMINO with that as submode (ADIF 3.1); MT63 has no submodes in ADIF: MT63-1KL is logged as MT63; Throb is THRB with submode THROB1, THROB2 or THROB4, ThrobX THRB with THRBX1, THRBX2 or THRBX4 (ADIF 3.1); Feld Hell is HELL; Slow Hell, Feld Hell X5 and X9, FSK Hell-245 and -105 and Hell 80 are HELL with submode SLOWHELL, HELLX5, HELLX9, FSKHELL, HFSK or HELL80 (ADIF 3.1); MFSK4 … MFSK128 are MFSK with that as submode (ADIF 3.1); FSQ is MFSK with submode FSQCALL (ADIF 3.1); IFKP, which ADIF does not list, is MFSK with fldigi's name
 * for it as submode, as JTTY; NAVTEX and SITORB are TOR with that as submode (ADIF 3.1); WEFAX is FAX (ADIF 3.1). */
const modeFields = (m: string) => (m === 'FT4' || m === 'JTTY' || /^MFSK\d+L?$/.test(m) ? field('mode', 'MFSK') + field('submode', m)
  : m === 'FSQ' ? field('mode', 'MFSK') + field('submode', 'FSQCALL')
  : m === 'IFKP' ? field('mode', 'MFSK') + field('submode', 'IFKP')
  : m === 'NAVTEX' || m === 'SITORB' ? field('mode', 'TOR') + field('submode', m)
  : m === 'FAX' ? field('mode', 'FAX')
  : /^[Q8]?PSK\d+(R|F|FL|RC\d+|C\d+)?$/.test(m) ? field('mode', 'PSK') + field('submode', m)
  : /^OFDM\d+F?$/.test(m) ? field('mode', 'OFDM') + field('submode', m)
    : /^OLIVIA \d+\/\d+$/.test(m) ? field('mode', 'OLIVIA') + field('submode', m)
    // ADIF has no Contestia submodes: the speed is not logged
    : /^CONTESTIA/.test(m) ? field('mode', 'CONTESTI')
      : /^THOR(\d+|-M|\d+X\d)$/.test(m) ? field('mode', 'THOR') + field('submode', m)
        : /^DOM(\d+|-M)$/.test(m) ? field('mode', 'DOMINO') + field('submode', m)
          : /^MT63/.test(m) ? field('mode', 'MT63')
            : /^(SLOWHELL|HELLX5|HELLX9|FSKHELL|HFSK|HELL80)$/.test(m) ? field('mode', 'HELL') + field('submode', m)
            : /^THROBX?\d$/.test(m) ? field('mode', 'THRB') + field('submode', m.replace('THROBX', 'THRBX')) : field('mode', m));

export function adifRecord(q: Ft8Qso): string {
  const on = dateTime(q.timeOn), off = dateTime(q.timeOff);
  return field('call', q.call) + field('gridsquare', q.grid) + modeFields(q.mode)
    + field('rst_sent', q.rstSent) + field('rst_rcvd', q.rstRcvd)
    + field('qso_date', on.date) + field('time_on', on.time) + field('qso_date_off', off.date) + field('time_off', off.time)
    + field('band', bandOf(q.freqHz)) + field('freq', (q.freqHz / 1e6).toFixed(6))
    + field('name', q.name) + field('qth', q.qth) + field('comment', q.notes)
    + field('station_callsign', q.myCall) + field('operator', q.operator) + field('my_gridsquare', q.myGrid) + '<eor>';
}

/** The datagram WSJT-X's "logged contact ADIF broadcast" sends: an ADIF header and one record. */
export function adifDatagram(q: Ft8Qso): Buffer {
  return Buffer.from(`<adif_ver:5>3.1.0\n<programid:11>DigiStation\n<EOH>\n${adifRecord(q).replace(/<eor>$/, '<EOR>')}`, 'utf8');
}

export function sendAdifUdp(q: Ft8Qso, host: string, port: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const sock = dgram.createSocket(host.includes(':') ? 'udp6' : 'udp4');
    const msg = adifDatagram(q);
    sock.send(msg, port, host, err => {
      sock.close();
      if (err) reject(err); else resolve();
    });
  });
}

/** the keyboard screen's modes (Olivia is logged as "OLIVIA 16/500"): not WSJT-X modes */
const isKeyboard = (m: string) => m === 'RTTY' || /^OFDM\d+F?$/.test(m) || /^[Q8]?PSK\d+(R|F|FL|RC\d+|C\d+)?$/.test(m) || /^OLIVIA/.test(m) || /^CONTESTIA/.test(m) || m === 'CW' || /^THOR(\d+|-M|\d+X\d)$/.test(m) || /^DOM(\d+|-M)$/.test(m) || /^MT63/.test(m) || /^THROBX?\d$/.test(m) || m === 'FSQ' || m === 'IFKP' || m === 'NAVTEX' || m === 'SITORB' || m === 'FAX' || /^(HELL|SLOWHELL|HELLX5|HELLX9|FSKHELL|HFSK|HELL80)$/.test(m) || /^MFSK\d+L?$/.test(m);

/** The QSO as it goes into the log, after the Logging options (operator, mode as RTTY, dB reports in the comment). */
export function logForm(q: Ft8Qso, lg?: LogSettings): Ft8Qso {
  const wsjt = !isKeyboard(q.mode);
  const out: Ft8Qso = { ...q };
  const op = (lg?.operator ?? '').trim().toUpperCase();
  if (op && op !== q.myCall.toUpperCase()) out.operator = op;
  if (wsjt && lg?.dbToComments && (q.rstSent || q.rstRcvd)) {
    out.notes = [q.notes, `Sent: ${q.rstSent ?? '?'} Rcvd: ${q.rstRcvd ?? '?'}`].filter(Boolean).join('  ');
  }
  if (wsjt && lg?.modeAsRtty) out.mode = 'RTTY';
  return out;
}
