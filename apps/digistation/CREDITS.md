# Credits

DigiStation is written by NA7KR and released under the GNU General Public License, version 3 or (at your option)
any later version (see `LICENSE`). It builds on the work below.

## Code from other projects

- **WSJT-X** (Joe Taylor K1JT and the WSJT Development Group, GNU GPL version 3): the WSPR encoder (`src/main/wspr.ts`,
  from `lib/wsprd/wsprsim_utils.c`), the FT4 tone and waveform generators (`src/main/txmodes.ts`, from `genft4` and
  `gen_ft4wave`), the LDPC(174,91) generator table (`src/main/ldpc174.ts`) and the CRC-14 follow WSJT-X's sources.
  Decoding runs WSJT-X's own `jt9`, `wsprd` and `ft8code`/`jt65code` programs, which are not included.
  The waterfall palettes (`src/shared/wsjtxpalettes.ts`) are WSJT-X's palette files, unchanged; how a palette file is read and
  the waterfall's gain and zero (`src/shared/waterfall.ts`) follow its `WFPalette.cpp` and `plotter.cpp`.
- **LZHUF compression** (`src/main/lzhuf.ts`, for FBB compressed mail) is adapted from FBB's `lzhuf.c`,
  Copyright (C) 1986-2000 F6FBB - Jean-Paul Roubelat, GNU GPL version 3 or later. `lzhuf.c` was written by
  Haruyasu Yoshizaki (1988), with comments translated by Haruhiko Okumura (1989), and adapted for FBB by
  Jean-Paul Roubelat F6FBB (1990).

- **fldigi** (Dave Freese W1HKJ and the fldigi developers, GNU GPL version 3 or later): DigiStation's THOR, MFSK,
  DominoEX, MT63, Throb, FSQ, IFKP, NAVTEX, WEFAX, Feld Hell and QPSK modems are written out from fldigi's sources so that they work with
  fldigi: `src/main/thor.ts` (`thor.cxx`, also by John Douyere VK2ETA and John Phelps KL4YFD), `mfsk.ts` and
  `mfskcore.ts` (`mfsk.cxx`, `viterbi.cxx`, `interleave.cxx`, MFSK varicode), `dominoex.ts` (`dominoex.cxx`,
  `dominovar.cxx`), `mt63.ts` (`mt63base.cxx`, `dsp.cxx`, `mt63.cxx` and their tables, from Pawel Jalocha SP9VRC's
  MT63 code), `throb.ts` (`throb.cxx`, ThrobX by Joe Veldhuis KD8ATU), `fsq.ts` (`fsq.cxx`, `fsq_varicode.cxx`,
  `crc8.h`; FSQ itself is by Murray Greenman ZL1BPU and Con Wassilieff ZL2AFP), `ifkp.ts` (`ifkp.cxx`,
  `ifkp_varicode.cxx`), `navtex.ts` (`navtex.cxx`, its CCIR 476 tables, FEC and W7AY's automatic threshold
  correction), `wefax.ts` (`wefax.cxx`: its discriminator, APT and phasing detection), `hell.ts` (`feld.cxx`, its
  7x7 font) and the QPSK code in `psk.ts` (`psk.cxx`). Much of this fldigi code was adapted from **gmfsk** by Tomi
  Manninen OH2BNS (GNU GPL). Olivia and Contestia (`olivia.ts`) are our own code; a test checks Contestia against
  fldigi's encoder.
- **Digital voice programs**, included in the Windows version as programs of their own (folder `resources/voice`, with the
  licences): **codec2** 1.2.0 by David Rowe VK5DGR and others (GNU LGPL version 2.1); **rade_c** by Peter B Marks, David Rowe
  and others (BSD 2-Clause), with **Opus** 1.6.1 from Xiph.Org (BSD 3-Clause); **m17-tools** from the M17 Project (GNU GPL
  version 3), with **Boost**.Program_options (Boost Software License). Their sources and the script that builds them are
  with each release, as DigiStation-voice-sources.zip.
- **Hamlib** (the Hamlib project, GNU LGPL version 2.1 or later): the table that turns an FTDX10's SWR meter reading into an SWR
  (`src/main/catshare.ts`) is from `rigs/yaesu/ftdx10.h`.
- **busylight** by Erik O'Shaughnessy (github.com/JnyJny/busylight): the layout of the Embrava Blynclight's USB report
  (`src/shared/blynclight.ts`, the SWR alarm's light) is taken from its description of the protocol; no code is copied.
- **Country file** `cty.dat` by Jim Reisert AD1C (country-files.com), used for the DX cluster window's and decode list's country lookup; DigiStation downloads the latest monthly.
- **LoTW user list** (`lotw-user-activity.csv`) from ARRL's Logbook of The World, downloaded monthly to mark LoTW users, as WSJT-X does.
- **Grid square to US state** `grid.dat` from WSJT-X (by NJ0A, GNU GPL version 3), for the state on FT8 / FT4 / WSPR decodes; one typo fixed (`NY-VY` → `NY-VT`).
- **US counties**: the ZIP code to county table (`src/main/data/counties.dat`) is made from the US Census Bureau's 2020 ZCTA to county file and
  county list; each call's ZIP code comes from the FCC's public amateur licence list, which DigiStation downloads when asked. Both are US
  government data in the public domain.
- **Country flags** in the DX cluster window are from flag-icons by Panayiotis Lipiridis and contributors, MIT licence
  (`src/renderer/flags/LICENSE`).
- **Anthropic TypeScript SDK** (`@anthropic-ai/sdk`, Apache License 2.0) for asking Claude about the mode scanner's clips, with the packages it needs: @opentelemetry/api (Apache 2.0), json-schema-to-ts, ts-algebra, @babel/runtime, standardwebhooks and @stablelib/base64 (MIT) and fast-sha256 (Unlicense).
- The DX cluster window's country, band and mode lookup and its look come from the NA7KR Packet Suite's DXCluster-NG
  (same author, GPL).

## Formats and protocols

- **Olivia MFSK** by Pawel Jalocha SP9VRC (modem design and the draft specification of the Olivia HF transmission
  system). `src/main/olivia.ts` is our own implementation written from that description; it contains no Olivia or fldigi
  source code.
- **7PLUS** file format by Axel Bauda, DG1BBQ. DigiStation's 7PLUS code (`src/main/codec7plus.ts`,
  `src/main/sevenplus.ts`) is our own implementation, written from the format description in
  `docs/7plus-format.md`; it contains no 7PLUS source code.
- **FBB** list and forwarding conventions from F6FBB's FBB BBS.
- **AGWPE** TCP interface (George Rossopoulos SV2AGW), as served by Direwolf, UZ7HO SoundModem and BPQ.
- **KISS** and **AX.25** (TAPR / ARRL).
- **Hamlib** rigctld protocol and **Ham Radio Deluxe** Rig Control's TCP interface (HRD Software LLC); neither is
  included.
- The WSJT-X **logged-QSO UDP message**, as received by HRD Logbook's QSO Forwarding.
