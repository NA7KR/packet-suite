/**
 * File Name help.ts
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
 */
/*
 * Part of : User commands
 * Purpose : The help texts.
 */
/* Help texts for the node commands (H <command>). */

export const HELP: Record<string, string> = {
  help: `Help [<command>]
  Without a command: the list of commands. With one: how to use it.`,
  bye: `Bye   (also Quit, EXit)
  Disconnect from the node.`,
  connect: `Connect <port> <call> [via <digi> ...] [s|d]   AX.25 on a port
Connect <node | alias | link> [s|d]               NET/ROM node, fixed link or station heard
Connect <call> <ROSE address> [s|d]               over ROSE, when it is on
  Opens a connection for you. With one name the node looks in the
  NET/ROM nodes list, then its fixed links, then the stations it has
  heard. "s" brings you back to this node when the far end disconnects,
  "d" disconnects you as well. Coming in over NET/ROM the default is d,
  otherwise s. A line with only the escape character (Ctrl-T) drops the
  connection and brings you back here.`,
  telnet: `Telnet <host> [<port>] [s|d]
  Telnet to a host (default port 23). Same s / d and escape as Connect.`,
  nodes: `Nodes [<node> | *]
  The NET/ROM nodes this node knows. With a node: its routes.
  "N *" also shows the quality and neighbour of each.`,
  routes: `Routes
  The NET/ROM neighbours: port, callsign, quality, number of nodes
  reached through each, and whether a link to it is up.`,
  rose: `ROSE
  This node's ROSE call and address, its ROSE neighbours and routes. To call a
  station over ROSE: C <call> <10-digit address>, or the last 6 digits for an
  address in the same country, e.g. C F6KKR-8 2080 178520.`,
  links: `Links
  The fixed AX.25 links set up by the sysop, and the AX.25 links up now.`,
  interfaces: `INTerfaces   (also Ports)
  This node's ports: AXUDP and radio (KISS).`,
  ports: `Ports  - see INTerfaces`,
  sessions: `Sessions
  The AX.25 links and NET/ROM circuits up now.`,
  users: `Users
  Who is on the node now, and how they came in.`,
  jheard: `Jheard [<port>]
  The stations heard most recently, newest first.`,
  jlong: `JLong [<port>]
  Like Jheard, with the destination and path each station used.`,
  who: `Who
  The last logins on this node.`,
  status: `STatus
  The node's uptime, memory, sessions and routing table size.`,
  version: `Version
  The software version.`,
  msg: `MSg <call> <text>
  Send a one-line message to a user on this node.`,
  info: `Info
  About this node.`,
  announce: `Announce
  The sysop's announcements.`,
  ping: `Ping <host>
  Check that an internet host answers (four pings).`,
  host: `HOst <name | address>
  Look up a host name or address in DNS.`,
  finger: `Finger [<user>@]<host>
  Ask a host's finger service about a user. Without a host: who is on here.`,
  escape: `Escape
  Shows the escape character: a line holding only it drops an outgoing
  connection and brings you back to the node.`,
  mheard: `MHeard - see Jheard`,
};

/** The help for a command, also by its first letters. */
export function helpFor(word: string): string | undefined {
  const w = word.toLowerCase();
  if (HELP[w]) return HELP[w];
  const k = Object.keys(HELP).find(x => x.startsWith(w));
  return k ? HELP[k] : undefined;
}
