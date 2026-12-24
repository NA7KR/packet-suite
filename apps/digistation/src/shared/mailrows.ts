/**
 * File Name mailrows.ts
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
 * Part of : Shared – Mail
 * Purpose : Which messages the Mail window lists: gone ones left out, received and sent apart.
 */
import type { MailRow, MailState } from './types';

/** Which messages the list shows. */
export type MailFilter = 'all' | 'wanted' | 'got' | 'unread' | 'bulletins' | 'personal' | 'received' | 'sent';

/** A callsign without its SSID, for comparing. */
const base = (c: string) => c.toUpperCase().replace(/-\d+$/, '');

/** Deleted on the BBS (status K). */
export const isKilled = (r: MailRow) => /K/.test(r.ts.slice(1));

/** The messages there is still something to do with: on the BBS, or a copy on this computer. */
export const listedRows = (v: Pick<MailState, 'rows' | 'got'>) => v.rows.filter(r => !isKilled(r) || !!v.got[r.num]);

/** Whether a message is personal mail to (received) or from (sent) this callsign, whatever the SSID. */
export function isPersonal(r: MailRow, way: 'received' | 'sent', mycall: string): boolean {
  return r.ts[0] === 'P' && !!mycall && base(way === 'received' ? r.to : r.from) === base(mycall);
}
