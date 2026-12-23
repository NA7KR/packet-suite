/**
 * File Name lzhuf.ts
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
 * Part of : Main process – Packet and terminal
 * Purpose : Hands on the shared LZHUF compression (packages/common).
 *
 * LZHUF (adapted from F6FBB's lzhuf.c, GPL: see CREDITS.md) is shared with FBB-NG: one copy in
 * packages/common/src/lzhuf.ts, copied into src/main/common/ by scripts/copy-common.js before each build.
 */
export * from './common/lzhuf';
