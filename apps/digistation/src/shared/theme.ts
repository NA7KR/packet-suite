/**
 * File Name theme.ts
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
/** the stylesheet with its light-theme rules always on (light), always off (dark) or left to the browser (system) */
export function themedCss(css: string, theme: 'dark' | 'light' | 'system' | undefined): string {
  return theme === 'system' ? css : css.replace(/@media \(prefers-color-scheme: light\)/g, theme === 'light' ? '@media all' : '@media not all');
}
