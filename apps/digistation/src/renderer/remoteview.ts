/**
 * File Name remoteview.ts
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
 * Part of : User interface – Remote access
 * Purpose : The remote access part of Settings.
 *
 * Settings → Remote access: on or off, the QR code for a new device, the devices let in, the password and the backup codes;
 * and the question that comes up when someone signed in with the password (main/remote.ts).
 */
import type { PacketApi, RemoteSettings, RemoteStatus, Settings } from '../shared/types';
import { qr } from '../shared/qr.js';
import { h, toast } from './ui.js';

const clean = (e: unknown) => String((e as Error).message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
const when = (t: number) => new Date(t).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });

/** The QR code as a picture. */
function picture(text: string): HTMLCanvasElement {
  const m = qr(text), k = 5, edge = 4, n = (m.length + 2 * edge) * k;
  const c = h('canvas', { width: n, height: n, class: 'remote-qr', role: 'img', 'aria-label': 'QR code that opens the page with the code' }) as HTMLCanvasElement;
  const g = c.getContext('2d')!;
  g.fillStyle = '#fff'; g.fillRect(0, 0, n, n);
  g.fillStyle = '#000';
  m.forEach((row, r) => row.forEach((x, i) => { if (x) g.fillRect((i + edge) * k, (r + edge) * k, k, k); }));
  return c;
}

const listeners = new Set<(s: RemoteStatus) => void>();

/** The remote access part of Settings; read gives the settings, or what is wrong with them. */
export interface RemoteSection { els: Node[]; read(): RemoteSettings | string; closed(): void }
/** Makes that part. */
export function remoteSection(api: PacketApi, s: Settings): RemoteSection {
  const r = s.remote ?? {};
  const on = h('input', { type: 'checkbox', checked: !!r.enabled }) as HTMLInputElement;
  const name = h('input', { value: r.name ?? '', placeholder: s.mycall || 'my callsign', spellcheck: false, autocapitalize: 'characters', maxlength: 9 }) as HTMLInputElement;
  const control = h('input', { type: 'checkbox', checked: r.control === true }) as HTMLInputElement;
  const transmit = h('input', { type: 'checkbox', checked: r.control === true && r.transmit === true, disabled: r.control !== true }) as HTMLInputElement;
  control.addEventListener('change', () => { transmit.disabled = !control.checked; if (!control.checked) transmit.checked = false; });
  const pass = h('input', { type: 'password', autocomplete: 'new-password', placeholder: r.hasPassword ? '•••••• (saved)' : 'at least 10 characters' }) as HTMLInputElement;
  const state = h('div', { class: 'full remote-state', role: 'status' }), codeBox = h('div', { class: 'full remote-code' }), devices = h('div', { class: 'full remote-devices' }), backup = h('div', { class: 'full' });
  const ask = async (c: Parameters<PacketApi['remote']>[0]) => { try { const a = await api.remote(c); draw(a); return a; } catch (e) { toast(clean(e), 'err'); return undefined; } };
  let codeDrawn = '', codeOn = false;

  /** Draws the state, the code and the devices. */
  function draw(st: RemoteStatus) {
    const text: Record<RemoteStatus['state'], string> = {
      off: r.enabled ? 'Not running.' : 'Off. Turn it on and Save: then the QR code for your phone shows here.',
      connecting: `Connecting to the introduction server…${st.error ? ` (${st.error})` : ''}`,
      waiting: `${st.name} is new on the server and waits to be approved. Nothing more to do here: it goes on by itself.`,
      online: `Ready: ${st.name} can be reached from away.${st.also ? st.also.online ? ' The backup server is connected too.' : ' The backup server isn\'t connected right now.' : ''}`,
      taken: `Another DigiStation uses the name ${st.name}. Use another one below (such as ${st.name.replace(/-\d+$/, '')}-2), or ask for the old one to be removed.`,
      error: st.error ?? 'Not working.',
    };
    state.className = `full remote-state ${st.state === 'online' ? 'ok' : st.state === 'taken' || st.state === 'error' ? 'bad' : ''}`;
    state.textContent = text[st.state];
    const key = `${st.state} ${st.code ?? ''}`;
    if (key !== codeDrawn) {
      codeDrawn = key;
      const link = st.code ? `${st.page}/#${st.name}/${st.code}` : '';
      codeBox.replaceChildren(...(st.state !== 'online' ? [] : st.code
        ? [picture(link), h('div', {}, h('div', {}, 'Scan this with the phone\'s camera and tap Connect.'), h('div', { class: 'note' }, 'Or open ', h('code', {}, st.page), ' and type your callsign and this code:'),
            h('div', { class: 'remote-digits' }, `${st.code.slice(0, 4)} ${st.code.slice(4)}`), h('div', { class: 'note' }, `It works once, until ${new Date(st.codeEnds!).toLocaleTimeString([], { timeStyle: 'short' })}. Don't show it to anyone else.`),
            h('button', { type: 'button', class: 'ghost', onclick: () => { codeOn = false; void ask({ a: 'code', on: false }); } }, 'Hide'))]
        : [h('button', { type: 'button', class: 'primary', onclick: () => { codeOn = true; void ask({ a: 'code', on: true }); } }, 'Add a phone or computer…')]));
      if (codeOn && !st.code) codeOn = false;   // used: the device is in the list now
    }
    devices.replaceChildren(...(st.devices.length ? st.devices.map(d => h('div', { class: 'my-freq' },
      h('span', {}, d.name, h('span', { class: 'note' }, d.control ? ' · in control now' : d.online ? ' · connected now' : ` · last here ${when(d.last)}`)),
      h('button', { type: 'button', class: 'ghost', onclick: () => { if (confirm(`Remove ${d.name}? It is disconnected, and has to be added again to come back.`)) void ask({ a: 'remove', id: d.id }); } }, 'Remove')))
      : [h('span', { class: 'note' }, 'None yet.')]));
    if (!backup.querySelector('.remote-backup')) {
      backup.replaceChildren(h('div', { class: 'row' }, h('span', { class: 'note' }, st.backupLeft ? `${st.backupLeft} left.` : 'None made yet.'),
        h('button', { type: 'button', class: 'ghost', onclick: async () => {
          if (st.backupLeft && !confirm('Make new backup codes? The old ones stop working.')) return;
          const a = await ask({ a: 'backup' });
          if (a?.backup) backup.replaceChildren(h('pre', { class: 'remote-backup' }, a.backup.join('\n')), h('div', { class: 'note' }, 'Write them down now: they are not shown again. Each works once, after your password.'));
        } }, st.backupLeft ? 'Make new ones…' : 'Make backup codes…')));
    }
  }
  listeners.add(draw);
  void ask({ a: 'status' });

  const label = (t: string, el: Node, note = '') => h('label', {}, t, el, note ? h('span', { class: 'note' }, note) : null);
  return {
    els: [
      h('label', { class: 'check full' }, on, 'Use this DigiStation from away, on a phone or any browser (no VPN, nothing to change in the router)'),
      state, codeBox,
      h('label', { class: 'check full' }, control, 'They may change the frequency and the mode (otherwise only look)'),
      h('label', { class: 'check full' }, transmit, 'They may also transmit: on the FT8 screen, in the keyboard modes, SSTV pictures and voice'),
      h('div', { class: 'full note' }, 'One at a time, after Control was tapped. Transmitting stops by itself 2 seconds after the phone is lost, also when it is locked. Packet connections, Tune, Auto, the TX level, Fox and Hound, and Settings stay at this computer.'),
      h('div', { class: 'full section-title' }, 'Phones and computers let in'), devices,
      h('div', { class: 'full section-title' }, 'Signing in on another computer'),
      label('Callsign to sign in with', name), label('Password', pass, 'It never leaves this computer: the server can\'t see it'),
      h('div', { class: 'full note' }, 'After the password, you also have to tap Allow on a phone that was let in, or here; or give a backup code.'),
      h('div', { class: 'full section-title' }, 'Backup codes, for when your phone isn\'t there'), backup,
    ],
    read: () => {
      const p = pass.value;
      if (p && p.length < 10) { pass.focus(); return 'The password for remote access needs at least 10 characters.'; }
      return { ...r, enabled: on.checked, name: name.value.trim().toUpperCase() || undefined, control: control.checked, transmit: control.checked && transmit.checked, newPassword: p || undefined };
    },
    closed: () => { if (listeners.delete(draw) && codeOn) void api.remote({ a: 'code', on: false }).catch(() => undefined); },
  };
}

/** The station's window asks too when someone signed in with the password. */
export function watchRemote(api: PacketApi) {
  if (api.isWeb) return;
  const dlg = document.body.appendChild(h('dialog', { id: 'remote-ask', class: 'modal' }) as HTMLDialogElement);
  let shown = 0;
  api.onRemote(st => {
    for (const f of listeners) f(st);
    const a = st.asks[0];
    if ((a?.id ?? 0) === shown) return;
    shown = a?.id ?? 0;
    if (!a) { dlg.close(); return; }
    const answer = (ok: 'no' | 'once' | 'always') => () => { void api.remote({ a: 'answer', id: a.id, ok }).catch(e => toast(clean(e), 'err')); };
    dlg.replaceChildren(h('form', { method: 'dialog', onsubmit: (e: Event) => e.preventDefault() },
      h('h2', {}, 'Let this one in?'),
      h('div', { class: 'body' }, h('div', { class: 'full' }, h('b', {}, a.name), ' gave your password and wants to use this DigiStation from away.'), h('div', { class: 'full note' }, 'If that isn\'t you, tap No and change the password in Settings → Remote access.')),
      h('div', { class: 'actions' }, h('button', { type: 'button', class: 'danger left', onclick: answer('no') }, 'No'),
        h('button', { type: 'button', onclick: answer('once') }, 'Just this once'), h('button', { type: 'button', class: 'primary', onclick: answer('always') }, 'Always'))));
    dlg.oncancel = e => e.preventDefault();
    if (!dlg.open) dlg.showModal();
  });
}
