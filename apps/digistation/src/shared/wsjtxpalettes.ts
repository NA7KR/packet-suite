/**
 * File Name wsjtxpalettes.ts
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
 * Part of : Shared
 * Purpose : WSJT-X's waterfall palettes.
 *
 * The colours of the palette files that come with WSJT-X (its folder Palettes, by the WSJT Development Group and the users some
 * of them are named after, GNU GPL version 3), unchanged. Each colour is six hex digits, RRGGBB, from quiet to strong; paletteTable
 * (waterfall.ts) makes the 256 steps between them. See CREDITS.md.
 */

/** Name of the file without .pal: its colours. */
export const WSJTX_PALETTES: Readonly<Record<string, string>> = {
  Banana: '000000 3b3b1b 77773b b3b35b e3e37b ebeb97 efefb7 f7f7db ffffff',
  Blue1: '000002 000040 070b80 272fc0 5f73d9 97b3e7 bbcbef dbe3f7 ffffff',
  Blue2: '030340 070b80 272fc0 5f73d9 97b3e7 bbcbef dbe3f7 ffffff fffd6c',
  Blue3: '000000 1f1f1f 3f3f3f 5b5ba7 7777bf 9b9bdb bfbfbf dfdfdf ffffff',
  Brown: '000000 6b3f0b af5f1f c7772b d7a33f e7d357 f3f76f f7fbb3 ffffff',
  Cyan1: '000000 050a0a 162a2a 346363 5eafaf 83d1d1 a2e0e0 caefef ffffff',
  Cyan2: '000000 233333 4b6767 739f9f 9bd3d3 b7e7e7 cbefef e3f7f7 ffffff',
  Cyan3: '000000 5e7272 8aa2a2 abc9c9 c7e8e8 d8f3f3 e4f7f7 f1fbfb ffffff',
  Default: '000000 000688 0013c6 0020ef aca769 c2c631 e1e46b ffff00 ff3300',
  Digipan: '000000 000040 000080 0000d9 96935c b7ba2e e1e46b ffff00 ff3300',
  Fldigi: '000000 0000b1 036ee3 00cccc dfdfdf 00ea00 f4f400 fa7e00 f40000',
  Gmfsk: '0000ff 003ec2 007e82 00be42 00fe02 3ec200 7e8200 be4200 fe0200',
  Gray1: '000000 454545 636363 797979 8c8c8c 9d9d9d acacac bababa c7c7c7',
  Gray2: '000000 585858 7e7e7e 9b9b9b b3b3b3 c8c8c8 dcdcdc ededed fefefe',
  Green1: '000000 002000 004000 006000 008000 00a000 00c000 00e000 ffffff',
  Green2: '000000 003c00 006600 009700 00f200 ffff59 f07800 ff9428 ff0000',
  Jungle: '000000 6b4300 df8f00 ff7b1b ff5b47 ffc35f c3ff6f 97ff97 ffffff',
  Linrad: '000000 000009 000015 000022 00002d 000039 000043 00004d 000056 00005e 000c65 00176a 00236e 002e71 003973 004473 004e72 '
    + '005870 00616c 006a67 007261 007a5a 008151 008848 008d3e 009233 009727 0b9a1b 1d9d0f 2e9e02 3f9f00 4f9f00 609f00 6f9d00 '
    + '7f9b00 8e9800 9c9400 a98f00 b68a00 c18300 cc7c00 d67500 df6d00 e76400 ee5b00 f45100 f84700 fc3c05 fe3213 ff2621 ff2f2f '
    + 'ff3d3d ff4b4b ff5a5a ff6969 ff7979 ff8a8a ff9c9c ffafaf ffc4c4 ffdada fff3f3 ffffff ffffff ffffff',
  Negative: 'ffffff dfdfdf bfbfbf 9f9f9f 7f7f7f 5f5f5f 3f3f3f 1f1f1f 000000',
  Orange: '000000 3f1b00 833f00 c75f00 fb7f0b fb9b47 fbbb83 fbdbbf ffffff',
  Pink: '000000 3f2323 874b4b cb6f6f ff9393 ffafaf ffc7c7 ffe3e3 ffffff',
  Rainbow: '0000a3 0057bf 00cfdb 00f78b 00ff17 5fff00 dbff00 ffab9b ffffff',
  Scope: '000000 0000a7 004fff 00efff 00ff4b 5fff00 ffff00 ff7f00 ff0000',
  Sunburst: '000000 00003b 00007b 8300b3 eb004b ff2b2b ffd76f ffffb7 ffffff',
  VK4BDJ: '000000 002000 009a00 00a100 00b100 9cd190 c0b9b7 d6dee0 ffffff',
  Yellow1: '000000 1f1f00 3f3f00 5f5f00 7f7f00 9f9f00 bfbf00 dfdf00 ffff00',
  Yellow2: '000000 272700 4b4b00 6f6f00 939300 b7b700 dbdb00 ffff00 ffffff',
  YL2KF: '000000 000077 070bc3 272f9f 5f73cb 97b3ff bbcbff dbe3ff ffff05',
  ZL1FZ: '000000 000000 000000 000000 00ff00 ffff00 ffff00 ffff00 ff0000',
};
