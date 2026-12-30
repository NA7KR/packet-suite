/**
 * File Name textboxes.ts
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
 * Part of : Shared – Text boxes
 * Purpose : Which boxes hold text to read and copy, for the keys and for the right-click menu.
 */

/** The boxes with text to read: terminals, a mail, what the keyboard modes received. Ctrl+A marks one of them, not the window. */
export const TEXT_BOXES = '.term, .mail-reader pre, .rtty-rx, .send-preview, .remote-backup';
