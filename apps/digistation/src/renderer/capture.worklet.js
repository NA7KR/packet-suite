/**
 * File Name capture.worklet.js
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
 * Part of : User interface – Sound
 * Purpose : Collects received audio into pieces.
 *
 * AudioWorklet: collects mono samples (the context runs at 12 kHz) into 100 ms chunks.
 */
/** Collects samples and hands them on in pieces. */
class Capture extends AudioWorkletProcessor {
  /** Collects 1200 samples at a time. */
  constructor() {
    super();
    this.buf = new Float32Array(1200);
    this.n = 0;
  }

  /** Called by the browser with each small block of audio. */
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (ch) {
      for (let i = 0; i < ch.length; i++) {
        this.buf[this.n++] = ch[i];
        if (this.n === this.buf.length) {
          this.port.postMessage(this.buf);
          this.buf = new Float32Array(1200);
          this.n = 0;
        }
      }
    }
    return true;
  }
}

registerProcessor('capture', Capture);
