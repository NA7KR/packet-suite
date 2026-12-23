/**
 * File Name lzhuf.ts
 * NA7KR Packet Suite - Common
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
 * Part of : Shared code
 * Purpose : LZHUF compression. FBB-NG and DigiStation both use this copy.
 *
 * LZHUF (Yoshizaki/Okumura) as used by FBB compressed forwarding.
 *
 * Adapted from FBB's lzhuf.c:
 *   Copyright (C) 1986-2000 F6FBB - Jean-Paul Roubelat, under the GNU General Public License,
 *   version 3 or (at your option) any later version.
 *   lzhuf.c was written by Haruyasu Yoshizaki 11/20/1988, comments translated by
 *   Haruhiko Okumura 4/7/1989, adapted for FBB by Jean-Paul Roubelat F6FBB 10/31/90.
 *
 * Faithful port of LZHUF_1.C so the output is byte-identical to FBB:
 *   version 1 ("e1"): CRC16 (2 bytes LE) + length (4 bytes LE) + data
 *   version 0 ("e"):  length (4 bytes LE) + data
 * The CRC covers the 4 length bytes and the compressed data.
 */

const N = 2048, F = 60, THRESHOLD = 2, NIL = N;
const N_CHAR = 256 - THRESHOLD + F;
const T = N_CHAR * 2 - 1;
const R = T - 1;
const MAX_FREQ = 0x8000;

const CRCTAB = (() => {
  const t = new Uint16Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i << 8;
    for (let k = 0; k < 8; k++) c = c & 0x8000 ? ((c << 1) ^ 0x1021) & 0xffff : (c << 1) & 0xffff;
    t[i] = c;
  }
  return t;
})();

/** The check in front of a version 1 block (CRC-16, polynomial 0x1021). */
export function crc16(buf: Uint8Array, crc = 0): number {
  for (const b of buf) crc = ((crc << 8) ^ CRCTAB[(b & 0xff) ^ (crc >> 8)]) & 0xffff;
  return crc;
}

const p_len = Uint8Array.from([
  3, 4, 4, 4, 5, 5, 5, 5, 5, 5, 5, 5, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 7, 7, 7, 7, 7, 7, 7, 7,
  7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8,
]);
const p_code = Uint8Array.from([
  0x00, 0x20, 0x30, 0x40, 0x50, 0x58, 0x60, 0x68, 0x70, 0x78, 0x80, 0x88, 0x90, 0x94, 0x98, 0x9c,
  0xa0, 0xa4, 0xa8, 0xac, 0xb0, 0xb4, 0xb8, 0xbc, 0xc0, 0xc2, 0xc4, 0xc6, 0xc8, 0xca, 0xcc, 0xce,
  0xd0, 0xd2, 0xd4, 0xd6, 0xd8, 0xda, 0xdc, 0xde, 0xe0, 0xe2, 0xe4, 0xe6, 0xe8, 0xea, 0xec, 0xee,
  0xf0, 0xf1, 0xf2, 0xf3, 0xf4, 0xf5, 0xf6, 0xf7, 0xf8, 0xf9, 0xfa, 0xfb, 0xfc, 0xfd, 0xfe, 0xff,
]);

// d_code / d_len are the inverse tables; build them from p_len/p_code.
const d_code = new Uint8Array(256);
const d_len = new Uint8Array(256);
for (let i = 0; i < 64; i++) {
  const span = 1 << (8 - p_len[i]);
  for (let j = 0; j < span; j++) { d_code[p_code[i] + j] = i; d_len[p_code[i] + j] = p_len[i]; }
}

/** The Huffman tree, which changes with every character. Both sides must change it in exactly the same way. */
class Huff {
  freq = new Uint32Array(T + 1);
  prnt = new Int32Array(T + N_CHAR);
  son = new Int32Array(T);

  /** The tree both sides begin with. */
  start() {
    const { freq, son, prnt } = this;
    for (let i = 0; i < N_CHAR; i++) { freq[i] = 1; son[i] = i + T; prnt[i + T] = i; }
    let i = 0, j = N_CHAR;
    while (j <= R) { freq[j] = freq[i] + freq[i + 1]; son[j] = i; prnt[i] = prnt[i + 1] = j; i += 2; j++; }
    freq[T] = 0xffff;
    prnt[R] = 0;
  }

  /** The counts are full: halve them and build the tree again. */
  reconst() {
    const { freq, son, prnt } = this;
    let j = 0;
    for (let i = 0; i < T; i++) {
      if (son[i] >= T) { freq[j] = (freq[i] + 1) >>> 1; son[j] = son[i]; j++; }
    }
    for (let i = 0, jj = N_CHAR; jj < T; i += 2, jj++) {
      let k = i + 1;
      const f = freq[jj] = freq[i] + freq[k];
      for (k = jj - 1; f < freq[k]; k--);
      k++;
      freq.copyWithin(k + 1, k, jj);
      freq[k] = f;
      son.copyWithin(k + 1, k, jj);
      son[k] = i;
    }
    for (let i = 0; i < T; i++) {
      const k = son[i];
      if (k >= T) prnt[k] = i; else prnt[k] = prnt[k + 1] = i;
    }
  }

  /** Count a character and move it up in the tree. */
  update(c: number) {
    const { freq, son, prnt } = this;
    if (freq[R] === MAX_FREQ) this.reconst();
    c = prnt[c + T];
    do {
      const k = ++freq[c];
      let l = c + 1;
      if (k > freq[l]) {
        while (k > freq[++l]);
        l--;
        freq[c] = freq[l];
        freq[l] = k;
        const i = son[c];
        prnt[i] = l;
        if (i < T) prnt[i + 1] = l;
        const j = son[l];
        son[l] = i;
        prnt[j] = c;
        if (j < T) prnt[j + 1] = c;
        son[c] = j;
        c = l;
      }
    } while ((c = prnt[c]) !== 0);
  }
}

/** Compress. version 1 adds the leading CRC16 (FBB B1); version 0 is plain (FBB B). */
export function lzhufEncode(input: Uint8Array, version: 0 | 1 = 1): Buffer {
  const out: number[] = [];
  const textsize = input.length;
  const sizeBytes = [textsize & 0xff, (textsize >>> 8) & 0xff, (textsize >>> 16) & 0xff, (textsize >>> 24) & 0xff];
  out.push(...sizeBytes);

  if (textsize > 0) {
    const text_buf = new Uint8Array(N + F - 1);
    const lson = new Int32Array(N + 1), rson = new Int32Array(N + 257), dad = new Int32Array(N + 1);
    let match_position = 0, match_length = 0;
    const h = new Huff();
    let putbuf = 0, putlen = 0;

    const putcode = (l: number, c: number) => {
      putbuf = (putbuf | (c >>> putlen)) & 0xffff;
      if ((putlen += l) >= 8) {
        out.push((putbuf >>> 8) & 0xff);
        if ((putlen -= 8) >= 8) {
          out.push(putbuf & 0xff);
          putlen -= 8;
          putbuf = (c << (l - putlen)) & 0xffff;
        } else {
          putbuf = (putbuf << 8) & 0xffff;
        }
      }
    };

    const insertNode = (r: number) => {
      let cmp = 1;
      let p = N + 1 + text_buf[r];
      rson[r] = lson[r] = NIL;
      match_length = 0;
      for (;;) {
        if (cmp >= 0) {
          if (rson[p] !== NIL) p = rson[p];
          else { rson[p] = r; dad[r] = p; return; }
        } else {
          if (lson[p] !== NIL) p = lson[p];
          else { lson[p] = r; dad[r] = p; return; }
        }
        let i: number;
        for (i = 1; i < F; i++) if ((cmp = text_buf[r + i] - text_buf[p + i]) !== 0) break;
        if (i > THRESHOLD) {
          if (i > match_length) {
            match_position = ((r - p) & (N - 1)) - 1;
            if ((match_length = i) >= F) break;
          }
          if (i === match_length) {
            const c = ((r - p) & (N - 1)) - 1;
            if (c < match_position) match_position = c;
          }
        }
      }
      dad[r] = dad[p]; lson[r] = lson[p]; rson[r] = rson[p];
      dad[lson[p]] = r; dad[rson[p]] = r;
      if (rson[dad[p]] === p) rson[dad[p]] = r; else lson[dad[p]] = r;
      dad[p] = NIL;
    };

    const deleteNode = (p: number) => {
      let q: number;
      if (dad[p] === NIL) return;
      if (rson[p] === NIL) q = lson[p];
      else if (lson[p] === NIL) q = rson[p];
      else {
        q = lson[p];
        if (rson[q] !== NIL) {
          do { q = rson[q]; } while (rson[q] !== NIL);
          rson[dad[q]] = lson[q]; dad[lson[q]] = dad[q];
          lson[q] = lson[p]; dad[lson[p]] = q;
        }
        rson[q] = rson[p]; dad[rson[p]] = q;
      }
      dad[q] = dad[p];
      if (rson[dad[p]] === p) rson[dad[p]] = q; else lson[dad[p]] = q;
      dad[p] = NIL;
    };

    const encodeChar = (c: number) => {
      let i = 0, j = 0, k = h.prnt[c + T];
      do {
        i >>>= 1;
        if (k & 1) i += 0x8000;
        j++;
      } while ((k = h.prnt[k]) !== R);
      putcode(j, i);
      h.update(c);
    };

    const encodePosition = (c: number) => {
      const i = c >>> 6;
      putcode(p_len[i], p_code[i] << 8);
      putcode(6, (c & 0x3f) << 10);
    };

    h.start();
    for (let i = N + 1; i <= N + 256; i++) rson[i] = NIL;
    for (let i = 0; i < N; i++) dad[i] = NIL;

    let inPos = 0;
    const getc = () => (inPos < input.length ? input[inPos++] : -1);
    let s = 0, r = N - F;
    for (let i = s; i < r; i++) text_buf[i] = 0x20;
    let len: number, c: number;
    for (len = 0; len < F && (c = getc()) !== -1; len++) text_buf[r + len] = c;
    for (let i = 1; i <= F; i++) insertNode(r - i);
    insertNode(r);
    do {
      if (match_length > len) match_length = len;
      if (match_length <= THRESHOLD) {
        match_length = 1;
        encodeChar(text_buf[r]);
      } else {
        encodeChar(255 - THRESHOLD + match_length);
        encodePosition(match_position);
      }
      const last_match_length = match_length;
      let i: number;
      for (i = 0; i < last_match_length && (c = getc()) !== -1; i++) {
        deleteNode(s);
        text_buf[s] = c;
        if (s < F - 1) text_buf[s + N] = c;
        s = (s + 1) & (N - 1);
        r = (r + 1) & (N - 1);
        insertNode(r);
      }
      while (i++ < last_match_length) {
        deleteNode(s);
        s = (s + 1) & (N - 1);
        r = (r + 1) & (N - 1);
        if (--len) insertNode(r);
      }
    } while (len > 0);
    if (putlen) out.push((putbuf >>> 8) & 0xff);
  }

  const body = Buffer.from(out);
  if (version === 0) return body;
  const crc = crc16(body);
  return Buffer.concat([Buffer.from([crc & 0xff, crc >>> 8]), body]);
}

/** The compressed data is damaged. */
export class LzhufError extends Error {}

/** Decompress. Throws LzhufError on CRC mismatch (version 1) or truncated data. */
export function lzhufDecode(input: Uint8Array, version: 0 | 1 = 1): Buffer {
  let pos = 0;
  if (version === 1) {
    if (input.length < 6) throw new LzhufError('compressed data too short');
    const want = input[0] | (input[1] << 8);
    const got = crc16(input.subarray(2));
    if (want !== got) throw new LzhufError(`CRC mismatch (got ${got.toString(16)}, want ${want.toString(16)})`);
    pos = 2;
  }
  if (input.length < pos + 4) throw new LzhufError('compressed data too short');
  const textsize = (input[pos] | (input[pos + 1] << 8) | (input[pos + 2] << 16) | (input[pos + 3] << 24)) >>> 0;
  pos += 4;
  if (textsize > 16 * 1024 * 1024) throw new LzhufError('declared size too large');
  const out = Buffer.alloc(textsize);
  if (textsize === 0) return out;

  const h = new Huff();
  h.start();
  let getbuf = 0, getlen = 0;
  const getc = () => (pos < input.length ? input[pos++] : 0);
  /** The next bit. */
  const getBit = () => {
    while (getlen <= 8) { getbuf = (getbuf | (getc() << (8 - getlen))) & 0xffff; getlen += 8; }
    const i = getbuf;
    getbuf = (getbuf << 1) & 0xffff;
    getlen--;
    return (i & 0x8000) ? 1 : 0;
  };
  /** The next 8 bits. */
  const getByte = () => {
    while (getlen <= 8) { getbuf = (getbuf | (getc() << (8 - getlen))) & 0xffff; getlen += 8; }
    const i = getbuf;
    getbuf = (getbuf << 8) & 0xffff;
    getlen -= 8;
    return (i >>> 8) & 0xff;
  };
  /** The next character, or a length. */
  const decodeChar = () => {
    let c = h.son[R];
    while (c < T) { c += getBit(); c = h.son[c]; }
    c -= T;
    h.update(c);
    return c;
  };
  /** How far back the text to repeat is. */
  const decodePosition = () => {
    let i = getByte();
    const c = d_code[i] << 6;
    let j = d_len[i] - 2;
    while (j--) i = (i << 1) + getBit();
    return c | (i & 0x3f);
  };

  const text_buf = new Uint8Array(N + F - 1);
  for (let i = 0; i < N - F; i++) text_buf[i] = 0x20;
  let r = N - F, count = 0;
  while (count < textsize) {
    if (pos > input.length + 4) throw new LzhufError('truncated compressed data');
    const c = decodeChar();
    if (c < 256) {
      out[count++] = c;
      text_buf[r++] = c; r &= N - 1;
    } else {
      const i = (r - decodePosition() - 1) & (N - 1);
      const j = c - 255 + THRESHOLD;
      for (let k = 0; k < j && count < textsize; k++) {
        const b = text_buf[(i + k) & (N - 1)];
        out[count++] = b;
        text_buf[r++] = b; r &= N - 1;
      }
    }
  }
  return out;
}
