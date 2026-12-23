/**
 * File Name help.ts
 * NA7KR Packet Suite - FBB-NG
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
 * Part of : BBS session
 * Purpose : The help texts. A new command needs a line here.
 *
 * On-line help, modelled on FBB's command set.
 */
const TOPICS: Record<string, string[]> = {
  L: [
    'List commands:',
    '  L            new messages since your last L',
    '  L n / L n-m  from message n / range n to m',
    '  LL n         last n messages',
    '  LM           messages for you        LN   your unread messages',
    '  LB [to]      bulletins (optionally to a category, e.g. LB WX)',
    '  LP / LT      private / NTS traffic',
    '  L< call      from call   L> call   to call   L@ area   @BBS or distribution',
    '  LS text      search subjects          LC [cat]  bulletin categories',
    '  LY / LF      read / forwarded messages',
  ],
  R: [
    'Read commands:',
    '  R n [n ...]  read messages (R 100-105 for a range)',
    '  RM           read all your messages   RN  read your new messages',
    '  V n          read with all R: forwarding headers (OH makes this the default)',
    '  RC n [n ...] read compressed (LZHUF), for terminal programs like DigiStation',
  ],
  S: [
    'Send commands:',
    '  SP call [@ bbs]   private message      SB cat @ dist   bulletin (SB WX @ WOR)',
    '  ST zip @ NTSxx    NTS traffic          SR [n]          reply to message n',
    '  SC n call[@bbs]   copy message n to someone',
    'End the text with /EX or Ctrl-Z on a line of its own, /ABORT cancels. In a reply /Q quotes.',
    'If you leave out @bbs for private mail the BBS finds the home BBS in the white pages.',
  ],
  K: ['K n [n ...]  kill your messages        KM  kill all your read messages'],
  N: [
    'Personal information (also sent to the white pages):',
    '  N name    NH homebbs (full address, e.g. NA7KR.#WOR.OR.USA.NOAM)',
    '  NQ qth    NZ zip     NL locator     N alone shows what is set',
    '  NP        change your password',
  ],
  O: ['Options:', '  O       show options       OP n   lines per page (0 = no paging)', '  OH      show/hide R: lines  X     expert mode (short prompt)'],
  I: ['Information:', '  I         about this BBS     I call    white pages entry for a call', '  IH bbs    users of a BBS     IZ zip    users in a zip code   IN name   by name'],
  J: ['J / JK  last users connected   JB last BBS connections   JA all   JH stations heard on the air'],
  F: [
    'File server:',
    '  F          enter the file server      W [dir] / DIR   list files',
    '  CD dir     change directory           D file          download a text file',
    '  YD file    download with YAPP         U file / YU     upload (text / YAPP)',
  ],
  T: ['T [text]  page the sysop. If the sysop answers, you can chat on this channel.'],
  C: ['C  conference with the other connected users. /W who is there, /EX leave.'],
  SERVERS: [
    'Mail servers (send a private message, the answer comes back by mail):',
    '  SP REQDIR @ <this bbs>   title: folder (empty = top)   list the files',
    '  SP REQFIL @ <this bbs>   title: /folder/file           get a file (binary files come as 7PLUS)',
    '  SP 7PLSRV @ <this bbs>   title: /folder/file           get any file as 7PLUS',
    '  SP REQKEP @ <this bbs>   title: satellite names or ALL  Keplerian elements',
    'Add @ yourbbs to the title if the answer should go somewhere else, e.g.  title: /public/x.zip @ K7XYZ',
    'To 7PLSRV you can also mail a 7PLUS error report (.err); you get the correction file (.cor) back.',
  ],
  '7PLUS': [
    '7PLUS files sent as bulletins or mail are collected here and decoded into /public/7plus',
    '(parts in /public/7plus/parts). Missing or damaged parts are requested from the sender after a day.',
    'Get them with the file server (F, YD) or by mail with REQFIL. H SERVERS for the mail servers.',
  ],
  SYS: ['SYS  RF sysop login: answer the five characters asked from the sysop password string.'],
  SAT: [
    'Satellites (also F then T, as on FBB):',
    '  SAT            list the satellites with elements here',
    '  SAT <n|name>   next passes over your locator (set it with NL CN84LV)',
    '  SAT <n> FULL   the next pass minute by minute (azimuth, elevation, range)',
    '  SAT P <n>      Keplerian elements (NASA two-line)    SAT C <n>  notes',
    'By mail: SP REQKEP @ <this bbs>, title = satellite names or ALL; the elements come back by mail.',
  ],
};

const SYSOP = [
  'Sysop commands:',
  '  K / R / L any message, LK killed, LH held',
  '  HOLD n      hold a message            REL n     release a held message',
  '  UK n        un-kill a message         FWD [bbs] start forwarding now',
  '  EU call [+sysop|-sysop|+bbs|-bbs|+excl|-excl|pw password]   edit a user',
  '  EPUR        run housekeeping now      DISC ch   disconnect a channel',
  '  WHO         who is connected',
];

/** The answer to H: every command in short, with the sysop's own at the end. */
export function HELP(sysop: boolean): string[] {
  return [
    'Commands (H <cmd> for details):',
    '  B     bye                  L...  list messages            R...  read messages',
    '  S...  send a message       K...  kill messages            V     version',
    '  N...  your name/home/qth   I...  info, white pages        J...  last connects, heard',
    '  O...  options, paging      X     expert mode              T     page the sysop',
    '  C     conference           F     file server (W D U YD YU) WHO  who is connected',
    '  STAT  statistics           SYS   sysop login (RF)         H     this help',
    '  SAT   satellites, passes  H SAT for details',
    '  H SERVERS  REQDIR / REQFIL / 7PLSRV mail servers         H 7PLUS  7PLUS collection',
    ...(sysop ? ['', ...SYSOP] : []),
  ];
}

/** The answer to H <topic>. LM, LL ... all give the topic of their first letter. */
export function helpFor(topic: string, sysop: boolean): string[] {
  const k = topic.replace(/^(.).*$/, (m) => (TOPICS[m] ? m : m[0]));
  if (topic === 'SYSOP' && sysop) return SYSOP;
  return TOPICS[topic] ?? TOPICS[k] ?? ['No help for that. H lists the commands.'];
}
