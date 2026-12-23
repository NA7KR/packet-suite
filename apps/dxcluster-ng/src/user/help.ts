/**
 * File Name help.ts
 * NA7KR Packet Suite - DXCluster-NG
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
 * Part of : User session
 * Purpose : The help texts. A new command needs one here.
 */
/* Help texts for HELP <command>. The first line of each is the one-line summary APROPOS shows. */
export const HELP: Record<string, string> = {
  index: `Commands (parts can be shortened, e.g. SH/DX for SHOW/DX):

  DX <freq> <call> [comment]   post a spot          SH/DX [n] [call] [on band]  list spots
  ANNOUNCE [FULL] <text>       announcement         TALK <call> <text>          talk to a user
  WX [FULL] <text>             weather              WWV SFI=..,A=..,K=..,text   propagation report
  WHO / SH/USERS / LINKS       who is here          SH/C  SH/CLUSTER            the network
  SH/PREFIX <call>  SH/DXCC <pfx>  SH/HEADING <call>  SH/SUN [call]  SH/QRA <loc>  SH/DATE [call]
  SH/WWV  SH/WCY  SH/ANNOUNCE  SH/STATION [call]  SH/FILTER  SH/DXSTATS  SH/HFSTATS  SH/BANDS
  SET/NAME  SET/QTH  SET/QRA  SET/LOCATION  SET/HOMENODE  SET/EMAIL  SET/PASSWORD
  SET/ and UNSET/ DX ANNOUNCE TALK WWV WCY WX BEEP HERE DXGRID DXCQ DXITU SKIMMER
  ACCEPT/SPOTS, REJECT/SPOTS, CLEAR/SPOTS (and /ANNOUNCE /WWV /WCY)   your filters
  SEND <call|ALL>  READ [n]  REPLY  DIRECTORY (L)  KILL <n>          mail on this node
  HELP <command>   APROPOS <word>   BYE`,

  announce: `ANNOUNCE [FULL|SYSOP] <text>   send an announcement
ANNOUNCE goes to users on this node. ANNOUNCE FULL goes to every node in the network.`,
  'announce/sysop': 'ANNOUNCE/SYSOP <text>   announcement to sysops only',
  wx: 'WX [FULL] <text>   weather announcement (local, or the whole network with FULL)',
  dx: `DX [BY <call>] <freq kHz> <call> [comment]   post a DX spot
Example: DX 14025 K1ABC up 2 559
The frequency is in kHz (a value under 1000 is taken as MHz). Spotting the same call on
the same frequency again within an hour is refused as a duplicate.`,
  talk: `TALK <call> <text>   send a line to another user, on this node or anywhere in the network`,
  bye: 'BYE   disconnect (also QUIT, EXIT, B)',
  echo: 'ECHO <text>   echo the text back',
  blank: 'BLANK [n]   print n blank lines',
  who: 'WHO   everyone connected to this node, users and nodes',
  links: 'LINKS   nodes linked to this one, with their ping times',
  uptime: 'UPTIME   how long the node has been running',
  ping: 'PING <node>   ping a directly linked node',
  wwv: `WWV SFI=<n>,A=<n>,K=<n>,<forecast>   post a WWV propagation report`,
  wcy: 'WCY K=..,expK=..,A=..,R=..,SFI=..,SA=..,GMF=..,Au=..   post a WCY report (sysop)',
  help: 'HELP [command]   this help',
  apropos: 'APROPOS <word>   commands whose name or help mentions the word',
  send: `SEND [NOPRIVATE] [RR] <call|ALL>   write a message
You are asked for a subject, then the text; end it with /EX on a line of its own, or /ABORT to cancel.
SP is private, SB (or SEND to ALL) is a bulletin.`,
  directory: 'DIRECTORY [OWN|NEW|FROM] [n]   list messages (L, LL, LM)',
  read: 'READ [n]   read a message, or your next unread one (R)',
  reply: 'REPLY [n]   answer a message',
  kill: 'KILL <n> [n …]   delete your messages (DELETE)',
  'show/dx': `SHOW/DX [n|n-m] [call|prefix*] [ON <band>] [BY <spotter>] [INFO <text>] [ORIGIN <node>] [DAY <n>] [DXCC <call>] [FILTER]
List spots, newest first. Examples:
  SH/DX 20            last 20 spots          SH/DX K1ABC         spots of K1ABC
  SH/DX ON 20m/cw     20 m CW                SH/DX VP8*          wildcards
  SH/DX DXCC 3B8      everything in that country   SH/MYDX   through your own filters`,
  'show/announce': 'SHOW/ANNOUNCE [n]   recent announcements',
  'show/wwv': 'SHOW/WWV [n]   recent WWV reports',
  'show/wcy': 'SHOW/WCY [n]   recent WCY reports',
  'show/users': 'SHOW/USERS   users on this node',
  'show/configuration': 'SHOW/CONFIGURATION [NODES]   every node in the network and its users (SH/C)',
  'show/cluster': 'SHOW/CLUSTER   node and user counts, uptime',
  'show/route': 'SHOW/ROUTE <call>   which node a user or node is reached through',
  'show/node': 'SHOW/NODE [call]   nodes and their versions',
  'show/version': 'SHOW/VERSION   software version',
  'show/date': 'SHOW/DATE [call …]   UTC now, or local time in the countries of the calls (SH/TIME)',
  'show/prefix': 'SHOW/PREFIX <call …>   country, continent, zones of a call',
  'show/dxcc': 'SHOW/DXCC <prefix or country name>   look up a DXCC entity',
  'show/heading': 'SHOW/HEADING <call …>   beam heading and distance from you',
  'show/qra': 'SHOW/QRA <loc> [loc] | <lat> <lon>   locator bearing/distance, or lat/lon to locator',
  'show/station': 'SHOW/STATION [call …]   what the node knows about a station',
  'show/sun': 'SHOW/SUN [call|locator …]   sunrise and sunset today (UTC)',
  'show/motd': 'SHOW/MOTD   the login message',
  'show/filter': 'SHOW/FILTER   your filters',
  'show/bands': 'SHOW/BANDS   the band plan used by ON <band> in filters and SH/DX',
  'show/dxstats': 'SHOW/DXSTATS [days]   spots per day',
  'show/hfstats': 'SHOW/HFSTATS   spots per band in the last 24 hours',
  'show/buddy': 'SHOW/BUDDY   whether your buddies are on the network',
  'show/rbn': 'SHOW/RBN   whether skimmer (RBN) spots are available',
  'set/name': 'SET/NAME <name>   your first name',
  'set/qth': 'SET/QTH <town>   where you are',
  'set/qra': 'SET/QRA <locator>   your Maidenhead locator (sets your position too)',
  'set/location': 'SET/LOCATION <lat> <N|S> <lon> <E|W>   your position',
  'set/homenode': 'SET/HOMENODE <node>   the node you normally use',
  'set/email': 'SET/EMAIL <address>   your email address (sysop only sees it)',
  'set/password': 'SET/PASSWORD   change your password (sysop: SET/PASSWORD <call> <password>)',
  'set/skimmer': 'SET/SKIMMER   receive Reverse Beacon Network skimmer spots (UNSET/SKIMMER to stop)',
  'set/buddy': 'SET/BUDDY <call …>   add to your buddy list',
  'accept/spots': `ACCEPT/SPOTS [0-9] <filter>   only show spots that match
Filter words: ON <band[/mode]>  CALL <pfx*>  BY <pfx*>  CALL_DXCC  BY_DXCC  CALL_ZONE  BY_ZONE
CALL_ITU  BY_ITU  CALL_CONT  BY_CONT  INFO <text>  ORIGIN <node>, joined with AND OR NOT ( ).
Examples:  ACC/SPOTS ON HF/CW     REJ/SPOTS CALL_CONT EU     ACC/SPOTS 2 BY_ZONE 3,4,5
Slots 0-9 are checked in order; reject wins over accept in the same slot.`,
  'reject/spots': 'REJECT/SPOTS [0-9] <filter>   hide spots that match (see HELP ACCEPT/SPOTS)',
  'clear/spots': 'CLEAR/SPOTS [0-9|ALL]   remove spot filters',
  connect: 'CONNECT <node>   link to a partner node now (sysop)',
  disconnect: 'DISCONNECT <call …>   drop a user or node link (sysop)',
  shutdown: 'SHUTDOWN   stop the node (sysop); a service manager restarts it',
  pc: 'PC <node> <sentence>   send a raw PC sentence on a link (sysop)',
  'set/privilege': 'SET/PRIVILEGE <call> <0-9>   (sysop)',
  'set/lockout': 'SET/LOCKOUT <call …>   bar a callsign (sysop)',
  'set/register': 'SET/REGISTER <call …>   mark as registered (sysop)',
  'set/spider': 'SET/SPIDER <call>   make a call a DXSpider-type partner node; also SET/ARCLUSTER, SET/CLX, SET/CCLUSTER, SET/NODE, SET/USER (sysop)',
  'load/cty': 'LOAD/CTY   reload the country file (sysop)',
};
