/**
 * File Name copytext.ts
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
 * Part of : User interface – Main window
 * Purpose : Marking and pasting text: Ctrl+A in a text box, and pasting in a terminal.
 */
import { TEXT_BOXES } from '../shared/textboxes.js';

/** Where the user types: the keys work there by themselves. */
const typing = (e: Element | null) => !!e?.closest('input, textarea, select, [contenteditable]');

/** The marked text's element; also where the user clicked last, when nothing is marked. */
function markedIn(): Element | null {
  const n = getSelection()?.anchorNode ?? null;
  return n instanceof Element ? n : n?.parentElement ?? null;
}

/** Whether text in this box is marked now. Drawing the box again would take the mark away. */
export function hasMark(box: Element) {
  const s = getSelection();
  return !!s && !s.isCollapsed && (box.contains(s.anchorNode) || box.contains(s.focusNode));
}

/** Ctrl+A marks all of the text box the user is in, not everything in the window. Once for each window. */
export function markBoxes() {
  document.addEventListener('keydown', e => {
    if (e.defaultPrevented || !(e.ctrlKey || e.metaKey) || e.altKey || e.key.toLowerCase() !== 'a' || typing(document.activeElement)) return;
    const box = document.activeElement?.closest(TEXT_BOXES) ?? markedIn()?.closest(TEXT_BOXES);
    if (!box) return;
    e.preventDefault();
    getSelection()?.selectAllChildren(box);
  });
}

/** Pasting while the terminal has the focus (after marking text in it) puts the text in the line below it. Nothing is sent. */
export function pasteTo(term: HTMLElement, input: HTMLInputElement | HTMLTextAreaElement) {
  term.addEventListener('paste', e => {
    const text = e.clipboardData?.getData('text/plain') ?? '';
    if (!text || input.disabled) return;
    e.preventDefault();
    input.focus();
    input.setRangeText(input instanceof HTMLInputElement ? text.replace(/[\r\n]+/g, ' ') : text, input.selectionStart ?? 0, input.selectionEnd ?? 0, 'end');
    input.dispatchEvent(new Event('input'));
  });
}
