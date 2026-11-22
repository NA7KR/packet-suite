/*
 * Outgoing connections for a user (AX.25, NET/ROM, telnet) and the bridge
 * that joins the user's channel to them.
 */
import net from 'node:net';
import dns from 'node:dns/promises';
import { Channel } from '../channel';
import { Ax25Channel, NetromChannel } from '../channels';
import { telnetConnect } from '../transports/telnet';
import { parseCall, callStr, normCall } from '../ax25/frame';
import { bus } from '../bus';
import type { Node } from '../node';

/** The call an AX.25 gateway connect goes out as: the user's call with SSID 15-n (Linux node style), or the node's. */
export function gatewayCall(node: Node, user: string): string {
  if (node.cfg.gatewayCall === 'node') return node.call;
  const a = parseCall(user);
  if (!a) return node.call;
  const c = callStr({ call: a.call, ssid: 15 - a.ssid });
  return c === node.call ? node.call : c;
}

export async function ax25Out(node: Node, user: string, port: string, target: string, digis: string[]): Promise<Channel> {
  let from = gatewayCall(node, user);
  // two users with the same base call on at once: fall back to the node's call
  if (node.stack.links.has(`${port}|${from}|${normCall(target)}`)) from = node.call;
  const link = await node.stack.connect(port, from, target, digis);
  link.owner = 'gateway';
  return new Ax25Channel(link);
}

export async function netromOut(node: Node, user: string, dest: string): Promise<Channel> {
  const c = await node.netrom.connect(dest, user);
  return new NetromChannel(c, c.remoteNode);
}

/** private, loopback and AMPRNet (44/8) addresses count as "local" for permissions */
export function isLocalAddress(ip: string): boolean {
  if (net.isIPv6(ip)) return ip === '::1' || /^f[cd]/i.test(ip) || /^fe80/i.test(ip) || ip.startsWith('::ffff:') && isLocalAddress(ip.slice(7));
  const [a, b] = ip.split('.').map(Number);
  return a === 10 || a === 127 || a === 44 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254);
}

export async function resolveHost(host: string): Promise<string> {
  if (net.isIP(host)) return host;
  return (await dns.lookup(host)).address;
}

export async function telnetOut(host: string, port: number, user: string): Promise<Channel> {
  const ch = await telnetConnect(host, port, user);
  ch.eol = '\r\n';
  return ch;
}

export interface BridgeOpts {
  /** the user typed this alone on a line: drop the far end */
  escape: string;
  /** minutes without traffic either way before the far end is dropped (0 = never) */
  idleMin: number;
  /** answer a "call" / "login" prompt from the far end with this, once */
  autoCall?: string;
}


/**
 * Join user ⇄ remote until one side goes. Returns why it ended: 'remote'
 * (the far end disconnected), 'escape' (the user typed the escape), 'idle',
 * or 'user' (the user disconnected).
 */
export async function bridge(user: Channel, remote: Channel, o: BridgeOpts): Promise<'remote' | 'user' | 'escape' | 'idle'> {
  let last = Date.now();
  let result: 'remote' | 'user' | 'escape' | 'idle' | null = null;
  let autoCall = o.autoCall;
  let seen = '';
  let wake: () => void = () => {};
  const stopped = new Promise<void>(r => { wake = r; });
  const finish = (r: 'remote' | 'user' | 'escape' | 'idle') => { if (!result) result = r; wake(); };
  const esc = o.escape;
  const escText = esc.length === 1 && esc.charCodeAt(0) < 32 ? '^' + String.fromCharCode(esc.charCodeAt(0) + 64) : esc;

  const idle = o.idleMin > 0 ? setInterval(() => {
    if (Date.now() - last > o.idleMin * 60_000 && !result) { finish('idle'); remote.disconnect(); }
  }, 15_000) : null;

  void (async () => {
    let lastCR = false;
    for (;;) {
      const b = await remote.readSome();
      if (b === null || result) break;
      last = Date.now();
      let t = b.toString('latin1');
      if (lastCR && t.startsWith('\n')) t = t.slice(1);
      lastCR = t.endsWith('\r');
      // remote end of lines (CR on AX.25, CR LF on telnet) become the user's
      user.write(t.replace(/\r\n?|\n/g, '\n'));
      if (autoCall) {
        seen = (seen + t).slice(-200);
        if (/(call(sign)?|login|user(name)?)\s*[:>?]?\s*$/i.test(seen.trimEnd())) {
          remote.writeLine(autoCall);
          autoCall = undefined;
        }
      }
    }
    finish('remote');
  })();

  void (async () => {
    for (;;) {
      const line = await user.readLine();
      if (result) break;
      if (line === null) {
        if (user.closed) { finish('user'); remote.disconnect(); }
        break;
      }
      last = Date.now();
      const t = line.trim();
      if (line === esc || t === esc || t.toUpperCase() === escText) {
        finish('escape');
        remote.disconnect();
        break;
      }
      autoCall = undefined; // the user is typing for themselves
      remote.writeLine(line);
    }
  })();

  await stopped;
  if (idle) clearInterval(idle);
  // hand the user back to the node: the bridge's pending read ends here
  if (!user.closed) user.cancelRead();
  bus.emit('sessions:changed');
  return result ?? 'remote';
}

/** "^T" → Ctrl-T (the default when unset) */
export function escapeChar(s: string): string {
  const t = (s ?? '').trim();
  const m = /^\^([@A-Z_^\]\[\\])$/i.exec(t);
  if (m) return String.fromCharCode(m[1].toUpperCase().charCodeAt(0) - 64);
  return t || String.fromCharCode(20);
}
