/**
 * File Name remotelink.ts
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
 * Purpose : The direct connections to phones.
 *
 * The station's end of the direct connections to phones (main/remote.ts). A message goes out as blocks of up to 16 KB: one byte
 * that says what it is (1 last block, 2 gzip), then the data. The phone confirms what it got, and never more than AHEAD bytes are
 * on the way: sent at full speed, a large message overruns the connection, which then crawls for many seconds.
 */
/** What the main process gives this window to talk to it. */
interface Station {
  intro(m: object): void; state(id: number, s: string): void; heard(id: number, text: string): void;
  onNew(f: (id: number, stun: string[]) => void): void;
  onDrop(f: (id: number) => void): void;
  onIntro(f: (m: { phone: number; sdp?: RTCSessionDescriptionInit; cand?: RTCIceCandidateInit }) => void): void;
  onSend(f: (m: { id: number; live: boolean; zip: boolean; data: Uint8Array }) => void): void;
}
const station = (window as unknown as { station: Station }).station;
const BLOCK = 16384, AHEAD = 131072, LIVE_MAX = 65536, WAITING_MAX = 8 * 1048576, QUIET_MS = 15000;

/** The direct connection to one phone. */
class Phone {
  private pc: RTCPeerConnection;
  private ch: RTCDataChannel | null = null;
  private chain: Promise<unknown> = Promise.resolve();
  private early: RTCIceCandidateInit[] = [];
  private blocks: Uint8Array<ArrayBuffer>[] = [];
  private waiting = 0; private sent = 0; private acked = 0;
  private heardAt = Date.now();
  private watch = setInterval(() => { if (Date.now() - this.heardAt > (this.ch ? QUIET_MS : 60000)) this.close('nothing heard'); }, 1000);

  /** `id` is remote.ts's number for the phone. */
  constructor(private id: number, stun: string[]) {
    this.pc = new RTCPeerConnection({ iceServers: stun.length ? [{ urls: stun }] : [] });
    this.pc.onicecandidate = e => { if (e.candidate?.candidate) station.intro({ to: id, cand: e.candidate.toJSON() }); };
    this.pc.onconnectionstatechange = () => { if (this.pc.connectionState === 'failed') this.close('failed'); };
    this.pc.ondatachannel = e => {
      if (this.ch) { e.channel.close(); return; }
      this.ch = e.channel;
      this.ch.onclose = () => this.close('the phone left');
      this.ch.onmessage = ev => this.heard(ev.data);
    };
  }

  /** Connection details that came through the introduction server, taken one after another. */
  intro(m: { sdp?: RTCSessionDescriptionInit; cand?: RTCIceCandidateInit }) {
    this.chain = this.chain.then(async () => {
      if (m.sdp) {
        await this.pc.setRemoteDescription(m.sdp);
        for (const c of this.early.splice(0)) await this.pc.addIceCandidate(c);
        await this.pc.setLocalDescription();
        const d = this.pc.localDescription!;
        station.intro({ to: this.id, sdp: { type: d.type, sdp: d.sdp } });
      }
      if (m.cand) { if (this.pc.remoteDescription) await this.pc.addIceCandidate(m.cand); else this.early.push(m.cand); }
    }).catch(e => this.close(String(e)));
  }

  /** A message from the phone. */
  private heard(d: unknown) {
    if (typeof d !== 'string' || d.length > 65536) return;
    this.heardAt = Date.now();
    if (d.startsWith('{"c":"ack"')) { this.acked = Number(JSON.parse(d).n) || 0; this.pump(); return; }
    if (d.startsWith('{"c":"beat"')) { this.ch!.send(d); station.heard(this.id, d); return; }
    station.heard(this.id, d);
  }

  /** Cuts a message into blocks and queues them. */
  send(m: { live: boolean; zip: boolean; data: Uint8Array }) {
    if (m.live && this.waiting > LIVE_MAX) return;
    if (this.waiting > WAITING_MAX) { this.close('too slow'); return; }
    const n = Math.max(1, Math.ceil(m.data.length / BLOCK));
    for (let i = 0; i < n; i++) {
      const part = m.data.subarray(i * BLOCK, (i + 1) * BLOCK), b = new Uint8Array(part.length + 1);
      b[0] = (i === n - 1 ? 1 : 0) | (m.zip ? 2 : 0);
      b.set(part, 1);
      this.blocks.push(b);
      this.waiting += b.length;
    }
    this.pump();
  }

  /** Sends blocks, but never far ahead of what the phone has confirmed. */
  private pump() {
    while (this.blocks.length && this.ch?.readyState === 'open' && this.sent - this.acked < AHEAD) {
      const b = this.blocks.shift()!;
      this.waiting -= b.length;
      this.sent += b.length;
      this.ch.send(b);
    }
  }

  /** Ends the connection and tells remote.ts why. */
  close(why: string) {
    if (phones.get(this.id) !== this) return;
    phones.delete(this.id);
    clearInterval(this.watch);
    this.pc.close();
    station.state(this.id, why);
    station.state(this.id, 'closed');
  }
}

const phones = new Map<number, Phone>();
station.onNew((id, stun) => { phones.set(id, new Phone(id, stun)); });
station.onDrop(id => phones.get(id)?.close('removed'));
station.onIntro(m => phones.get(m.phone)?.intro(m));
station.onSend(m => phones.get(m.id)?.send(m));
