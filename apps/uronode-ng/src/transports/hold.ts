/**
 * File Name hold.ts
 * NA7KR Packet Suite - URONode-NG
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
 *
 */
/*
 * Ports on one shared radio (Ports → Radio) take turns. A port is held while another port on the
 * radio has a session ('session': that port's name), or while the radio is on a channel of the
 * schedule that is not this port's ('schedule': the reason, as shown on the Ports page).
 */
export type HoldKey = 'session' | 'schedule';

export function holdText(holds: Map<HoldKey, string>): string {
  const s = holds.get('session');
  return s ? `radio in use by ${s}` : holds.get('schedule') ?? '';
}
