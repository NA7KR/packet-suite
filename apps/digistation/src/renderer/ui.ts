/**
 * File Name ui.ts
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
 * Purpose : Small helpers to build the screens.
 *
 * Small DOM helpers shared by the app's screens.
 */

/** Attributes and event handlers for h. */
export type Attrs = Record<string, string | number | boolean | EventListener | undefined>;

/** Makes an element. Text goes in as text, never as HTML: it may come from strangers. */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Attrs = {}, ...kids: (Node | string | null | undefined | false)[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v as EventListener);
    else if (k === 'class') el.className = String(v);
    else if (v === true) el.setAttribute(k, '');
    else el.setAttribute(k, String(v));
  }
  for (const kid of kids) if (kid !== null && kid !== undefined && kid !== false) el.append(kid);
  return el;
}

export const $ = <T extends HTMLElement = HTMLElement>(sel: string) => document.querySelector(sel) as T;

/** A short message at the edge of the window. */
export function toast(text: string, kind: 'ok' | 'err' | '' = '') {
  const t = h('div', { class: `toast ${kind}` }, text);
  $('#toasts').append(t);
  setTimeout(() => t.remove(), 5000);
}

/** A label with its control and, below it, a line of help. */
export function field(label: string, input: HTMLElement, cls = '', note?: string) {
  return h('label', { class: cls }, label, input, note ? h('span', { class: 'note' }, note) : null);
}

export const PLATFORM_NAMES: Record<string, string> = { win32: 'Windows', linux: 'Linux', darwin: 'macOS', web: 'web interface' };

/**
 * One option in Settings: its name and a short help on the left, the control on the right (below, if wide or on a phone).
 * A set of buttons is no label's control: a click on the name would press the first.
 */
export function setRow(name: string, control: HTMLElement, help = '', cls = ''): HTMLElement {
  const box = control.matches('input[type=checkbox]');
  const buttons = control.matches('div') && !control.querySelector('input, select, textarea');
  return h(buttons ? 'div' : 'label', { class: `set-row${box ? ' toggle' : ''}${cls ? ' ' + cls : ''}` },
    h('span', { class: 'set-text' }, h('span', { class: 'set-name' }, name), help ? h('span', { class: 'note' }, help) : null), control);
}

/** What to say beside a password or key: how it is stored on this computer. */
export const keptHow = (info: { secretsPlain?: boolean } | null) => info?.secretsPlain
  ? 'Saved as plain text: this computer has no keyring (GNOME Keyring or KWallet) to encrypt it with'
  : 'Stored encrypted on this computer';

/** Text or buttons between the options of Settings, as wide as the page. */
export const setBlock = (...kids: (Node | string | null)[]) => h('div', { class: 'set-block' }, ...kids);

/** Options that belong together, under a heading. */
export const setSection = (title: string, ...kids: (Node | null)[]) =>
  h('section', { class: 'set-section' }, h('h3', { class: 'section-title' }, title), h('div', { class: 'set-card' }, ...kids));

/** Options few people need, folded away. */
export const setMore = (title: string, ...kids: (Node | null)[]) => h('details', { class: 'set-more' }, h('summary', {}, title), ...kids);

/** Options that only matter while another one is set so; the search finds them all the same. */
export function setWhen(master: HTMLElement, on: () => boolean, ...kids: (Node | null)[]) {
  const box = h('div', { class: 'set-dep' }, ...kids);
  const show = () => box.classList.toggle('off', !on());
  master.addEventListener('change', show);
  show();
  return box;
}
