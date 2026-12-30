/**
 * File Name textmenu.ts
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
 * Part of : Main process – Start and settings
 * Purpose : The right-click menu for text: Cut, Copy, Paste and Select all.
 *
 * Electron has no such menu of its own. In the web interface the browser's menu is there.
 */
import { app, BrowserWindow, Menu, type MenuItemConstructorOptions, type WebContents } from 'electron';
import { TEXT_BOXES } from '../shared/textboxes';

/** What was clicked: a box to type in, marked text, a box with text to read, and whether a terminal takes a paste there. */
export interface Clicked { editable: boolean; marked: boolean; readOnly: boolean; box: boolean; terminal: boolean }

/** The menu's lines; none where there is nothing to copy or paste. */
export function textMenu(c: Clicked, selectAll: () => void): MenuItemConstructorOptions[] {
  if (!c.editable && !c.marked && !c.box) return [];
  const typed = c.editable && !c.readOnly;
  return [
    ...(typed ? [{ id: 'cut', role: 'cut', label: 'Cut', enabled: c.marked } as const] : []),
    { id: 'copy', role: 'copy', label: 'Copy', enabled: c.marked },
    ...(typed || c.terminal ? [{ id: 'paste', role: 'paste', label: 'Paste' } as const] : []),
    ...(c.editable ? [{ type: 'separator' }, { id: 'selectAll', role: 'selectAll', label: 'Select all' }] as const
      : c.box ? [{ type: 'separator' }, { id: 'selectAll', label: 'Select all', click: selectAll }] as const : []),
  ];
}

/** Gives every window of DigiStation the menu. */
export function setupTextMenu() {
  app.on('web-contents-created', (_e, wc: WebContents) => {
    wc.on('context-menu', (_ev, p) => {
      const zoom = wc.getZoomFactor() || 1;
      const box = `document.elementFromPoint(${p.x / zoom}, ${p.y / zoom})?.closest(${JSON.stringify(TEXT_BOXES)})`;
      void (async () => {
        const at = p.isEditable ? '' : await wc.executeJavaScript(`(() => { const b = ${box}; return !b ? '' : b.matches('.term') ? 'terminal' : 'box'; })()`) as string;
        const items = textMenu({ editable: p.isEditable, marked: !!p.selectionText.trim(), readOnly: p.isEditable && !p.editFlags.canPaste && !p.editFlags.canCut, box: !!at, terminal: at === 'terminal' },
          () => { void wc.executeJavaScript(`(() => { const b = ${box}; if (b) getSelection().selectAllChildren(b); })()`).catch(() => { /* closed */ }); });
        const w = BrowserWindow.fromWebContents(wc);
        if (items.length && w) Menu.buildFromTemplate(items).popup({ window: w });
      })().catch(() => { /* the page went away meanwhile */ });
    });
  });
}
