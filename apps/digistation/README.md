# DigiStation

An all-in-one amateur-radio **digital-mode station** for **Windows and Linux**: packet with **automatic 7PLUS**,
the WSJT-X modes (FT8, FT4, JT65, JT9, JT4, Q65, MSK144, WSPR, plus FST4/FST4W receive) with rig control and
HRD logging, RTTY, PSK31 to PSK250, QPSK31, QPSK63, Olivia, JTTY and CW, and an optional **web interface**. More modes
(Contestia, MFSK, THOR, Hell) are planned.

It was called *Packet Terminal* until 2026-11-18. On first start it moves the old settings, the
`Documents/Packet Terminal` folder and `packet-terminal.adi` over to the new name.

## Connections

- **Telnet** to BBSes and nodes (BPQ, JNOS, FBB, LinFBB …), with optional auto-login (password stored encrypted).
- **AGW**: connected sessions through Direwolf, UZ7HO SoundModem, BPQ's AGW port or AGW Packet Engine, digipeaters included.
- **KISS**: the app runs AX.25 itself (connect, windowed I-frames, acks, retries, disconnect) over a serial KISS TNC
  (with optional init commands for TNCs that boot in command mode) or Direwolf/SoundModem's KISS TCP port.
- **Serial TNC** in its own command mode (KPC, PK-232, TNC-2 clones …), with RTS/CTS.
- **Monitor** tab showing everything heard, through an AGW engine or a KISS TNC. A monitor and connected sessions can
  share one KISS TNC.
- Sessions in tabs, command history, per-session logs. Anything typed at a password prompt is hidden on screen and in logs.

## YAPP

Binary file transfer over a connection (WA7MBL YAPP, with YAPP-C checksums and file date): files the BBS sends
(FBB `YD`) are taken into Downloads automatically; **⇡ YAPP** sends one (after FBB `YU`). `src/main/yapp.ts` is the
protocol, driven by the incoming bytes so it works on Telnet, AGW and KISS alike. `npx electron scripts/yapp-test.js`
runs it against a real FBB-NG (see the script for the settings).

## RTTY

The **RTTY** screen (under *Digital*) receives and sends RTTY through the sound card: 45.45-100 baud, 170-850 Hz shift,
normal or reverse, waterfall click-to-tune, squelch, type-ahead keyboard sending, F1-F8 macros, and logging (ADIF, HRD
Logbook, World Radio League). `src/main/rtty.ts` is the modem (Baudot, continuous-phase FSK, matched-filter receiver with
start-bit framing); `test-fixtures/minimodem-rtty-45.wav` (made by minimodem 0.24) is decoded in the tests, and
minimodem decodes DigiStation's transmit. `npx electron scripts/rtty-test.js` drives the real screen end to end.

## PSK and QPSK

**PSK · QPSK** (under *Digital*) opens the same keyboard screen in PSK: BPSK at 31.25, 62.5, 125 or 250 baud
(PSK31, PSK63, PSK125, PSK250) and QPSK31 / QPSK63, with Varicode, waterfall click-to-tune with AFC (±25 Hz),
squelch, the same macros and logging (ADIF mode PSK, submode PSK31 … QPSK63). QPSK puts the bits through fldigi's
rate-1/2 K=5 convolutional code (0x17, 0x19) as 4 phase changes; the receiver has a soft-decision Viterbi decoder
(40 bits deep) and takes its quality from how well the decoded bits, coded again, fit the symbols received.
`src/main/psk.ts` is the modem: raised-cosine reversals on transmit; on receive an NCO mix, decimation, a windowed-sinc
filter, symbol timing from the amplitude dips, differential phase decisions, a squared-phase AFC and a spectral
search that also catches a half-baud false lock. PSK31 copies to about -10 dB SNR in 3 kHz in the tests, QPSK31 fully at -9 dB and partly to -12 dB;
a test checks QPSK against fldigi's transmitter written out from its source.
`npx electron scripts/psk-test.js` drives the real screen end to end. Not yet checked against fldigi or on the air.

## Olivia

**Olivia** (under *Digital*) opens the keyboard screen in Olivia MFSK: 8/250, 8/500, 16/500, 16/1000 or 32/1000
(tones / bandwidth in Hz; pick the same as the other station). Click the middle of the signal on the waterfall,
within about ±6 Hz; the two lines show the band edges. Typing ahead, TX / RX / Esc, the macros, the squelch and
logging (ADIF mode OLIVIA, submode `OLIVIA 16/500`) work as for PSK. Olivia is slow: a block of 4 characters
(16/500) takes 2 seconds, and the first text comes about 4 seconds after the other station starts, because the
receiver waits for three blocks before it trusts a lock.
`src/main/olivia.ts` is the modem, written from the published draft specification: 64-symbol blocks, each
character a 64-element Walsh vector scrambled with the 64-bit code and interleaved over the symbols, Gray-coded
tones with Hann-shaped, half-overlapping symbols; on receive a correlation against every tone four times per symbol,
soft bits, a fast Hadamard transform, and a search over the block edges. In the tests 16/500 copies down to about
-14 dB SNR in 3 kHz (8/250 a little better). **Not yet checked against fldigi or any other Olivia program, or on the
air**: the bit orders and constants follow the draft, and the tests only show that this transmitter and receiver
agree with each other. If a real Olivia station prints garbage, that is the first thing to look at.

## CW

**CW** (under *Digital*) opens the keyboard screen in Morse: DigiStation keys an audio tone through the sound card
(sent on USB like the other keyboard modes, so the radio puts it at the dial plus the tone; 700 Hz unless you click
elsewhere on the waterfall) at 5 to 40 WPM, picked in the toolbar. Type, or use the F1–F8 macros; prosigns are typed
as `<AR>` `<SK>` `<KN>` `<BT>` `<BK>`. The receiver prints CW at the tone you clicked, follows the other station's
speed on its own (shown beside the tone) and the squelch keeps noise off the screen. QSOs log as mode CW at the dial
plus the tone. `src/main/cw.ts` is the modem: PARIS timing with 5 ms raised-cosine edges; on receive a mix down at
the tone, a third-of-a-dot average, noise and signal levels with 60/40 % thresholds, and dot length following the
sender. Checked against DigiStation's own transmitter only, down to about -6 dB SNR in 3 kHz; not yet on the air.

## Logging

Every QSO goes to `Documents/DigiStation/Logs/digistation.adi`; optionally also to **HRD Logbook** (its QSO
Forwarding, UDP) and **World Radio League** (its Developer API: `api.worldradioleague.com/v1/contacts`, key stored
encrypted).

## DX cluster windows

A **DX cluster** connection opens in a window of its own (for another monitor; it remembers where it was):

- **DXCluster-NG console**: the cluster's own web page, signed in with your call and password.
- **Any cluster (telnet)**: DigiStation's own spot window in the same look, for DXSpider, AR-Cluster, CC Cluster or
  DXCluster-NG, with country and flag (AD1C's `cty.dat`), band and mode, filters, watch list and a terminal.

In both, a spot's frequency tunes the radio (HRD or Hamlib: CW, LSB/USB, data for FT8/FT4 at the band's usual dial).
With a DXCluster-NG web address, the telnet window's watch list is kept the same as the one on the cluster, both ways.
`npx electron scripts/cluster-test.js` tests both windows against a real DXCluster-NG (apps/dxcluster-ng in this repo, built)
and a fake rigctld.

## Auto 7PLUS

Read a message that carries a 7PLUS file and the terminal doesn't fill with code lines: each part is pulled out of the
stream and stored, and the file is decoded into `Downloads` as soon as the last part arrives. Parts can come in any
order, over different sessions, or across restarts; two files with the same 7PLUS name are kept apart.

- A line with one wrong, missing or extra character is repaired on the spot (as 7PLUS's own rebuild does).
- Re-reading a damaged part merges the good lines of every copy.
- Still missing lines? The transfer card offers **Send report…**, which sends the 7PLUS error report (`.err`) to the
  sender. Their correction file (`.cor`) is applied automatically when it arrives.
- Someone sent you an `.err` for your file? **Open files…** makes the `.cor` from your original and offers to send it.
- **⇡ Send 7PLUS** opens a send form: file, bulletin (`SB PIC @ WW`) or personal (`SP W1AW`), title, part size,
  with recent destinations one click away.
- BBS paging prompts in the middle of a part stay visible, so you can answer them.

The 7PLUS format is by Axel Bauda, DG1BBQ. DigiStation's codec (`src/main/codec7plus.ts`, shared with the NA7KR
Packet Suite's FBB-NG) is our own implementation, written from the format description in `docs/7plus-format.md`;
it contains no 7PLUS source code. The repair of single-character damage is our own too: every one-character change
is tried and kept only when exactly one passes both of the line's checks. `scripts/compat-7plus.sh` checks it
against a build of the original program: encoded parts are identical, error reports identical, correction files
byte-identical, and each side's correction repairs files in the other.

## Web interface

Settings → Web access: turn it on, choose a port (default 8073), a callsign and password. It then serves the same
screens to any browser (phones included), sharing the sessions open in the app, with their recent output.

- Needs a password; stored as a salted scrypt hash. Wrong passwords are slowed down and locked out after 5 tries.
- Listens on this computer only unless "all network interfaces" is ticked. Cross-site requests are refused.
- Plain HTTP by default (fine on your LAN or VPN); give a certificate and key for HTTPS.
- In the browser, choosing a file uploads it, and "Show file" downloads it.

## Run it from VS Code

1. Install Node.js 20+ and open this folder in VS Code.
2. `npm install`, then `npx electron node_modules/electron/install.js` if npm skipped Electron's download.
3. **Run and Debug → "Run DigiStation"** (F5). "App + Fake BBS" also starts a local test BBS:
   telnet `127.0.0.1:2323`, AGW `127.0.0.1:18000`, KISS `127.0.0.1:18001` (station N0BBS-1). `R 1` serves a 4-part
   7PLUS file, `R 2` a damaged one to try error reports on.

```
npm test                         # 7PLUS codec, stream, store, AX.25 and KISS tests
npx electron scripts/smoke.js    # drives the real app (and its web interface) against the fake BBS
scripts/compat-7plus.sh /path/to/7plus   # Linux: compare with the original 7PLUS
```

## Build installers

| Target | Command | Output in `release/` |
|---|---|---|
| Windows | `npm run dist:win` | NSIS installer + portable `.exe` |
| Linux | `npm run dist:linux` (on Linux) | AppImage, `.deb`, `.tar.gz` |

For serial ports on Linux, add yourself to the `dialout` group: `sudo usermod -aG dialout $USER`.

## Where things go

Settings live in the app's user-data folder. Downloads, 7PLUS parts and logs go to `Documents/DigiStation` by
default (changeable in Settings).

## Licence

DigiStation is free software under the GNU General Public License, version 3 or (at your option) any later version:
see `LICENSE`. Code and formats it builds on are listed in `CREDITS.md`.
