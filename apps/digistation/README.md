# DigiStation

An all-in-one amateur-radio **digital-mode station** for **Windows and Linux**: packet with **automatic 7PLUS**,
the WSJT-X modes (FT8, FT4, JT65, JT9, JT4, Q65, MSK144, WSPR, plus FST4/FST4W receive) with rig control and
HRD logging, RTTY, PSK31 to PSK1000, QPSK31 to QPSK500, Olivia, Contestia, JTTY, CW, THOR, DominoEX, MT63, Throb, ThrobX, FSQ, IFKP, NAVTEX and SITOR-B (receive), WEFAX (receive), SSTV (48 modes, send and receive), MFSK4 to MFSK128, Feld Hell and its variants,
and an optional **web interface**.

It was called *Packet Terminal* until 2026-11-18. On first start it moves the old settings, the
`Documents/Packet Terminal` folder and `packet-terminal.adi` over to the new name.

## Connections

- **Telnet** to BBSes and nodes (BPQ, JNOS, FBB, LinFBB …), with optional auto-login (password stored encrypted where the system offers it).
- **AGW**: connected sessions through Direwolf, UZ7HO SoundModem, BPQ's AGW port or AGW Packet Engine, digipeaters included.
- **KISS**: the app runs AX.25 itself (connect, windowed I-frames, acks, retries, disconnect) over a serial KISS TNC
  (with optional init commands for TNCs that boot in command mode) or Direwolf/SoundModem's KISS TCP port.
- **DigiStation's own sound card modem** (KISS → *DigiStation's sound card*): packet with no Direwolf or TNC, on the
  sound card and radio set in Settings → Radio (PTT from the radio, or VOX). 1200 Bd Bell 202 AFSK (VHF/UHF FM,
  APRS), 300 Bd AFSK on 1600/1800 Hz (HF, on SSB) or 9600 Bd G3RUH (a radio's 9600 data port; the sound card then
  runs at 48 kHz, and FT8 and the keyboard modes still get 12 kHz). Connections and the monitor work over it as over
  any KISS TNC; it waits for a clear channel before sending. One sound card connection at a time.
  **FX.25 and IL2P** (Reed-Solomon error correction, as Direwolf and UZ7HO SoundModem send them) are always heard;
  *Send as* picks plain AX.25, FX.25 (plain stations still read the frame inside) or IL2P (both ends need it). In
  tests on noisy audio they get frames through where plain AX.25 loses them, most of all at 9600 Bd. Tested against
  itself and the mode scanner's packet decoder, not yet on the air or against Direwolf.
- **APRS** (a connection of its own, over any KISS link, DigiStation's sound card included): what is heard is decoded
  to a line (positions plain, compressed and Mic-E with distance and bearing from you, the symbol, speed and altitude;
  status, objects, items), messages to you are shown and acked, and you can send messages (numbered, sent again until
  acked, up to 5 times), a status, and a position beacon (set a latitude, longitude and an interval of 10 minutes or
  more; no beacon goes out unless you set one). Type `:CALL text` to send a message, `/beacon`, `/status text`,
  `/stations` for who was heard.
- **FreeDV and M17 digital voice** (their own screen): RADE V1 (FreeDV 2.0) and V2, the codec2 modes 700D, 700E, 1600,
  700C, 2400A, 2400B and 800XA, and M17 (VHF/UHF FM, through the radio's 9600 Bd data port). DigiStation runs the codec2
  tools (`freedv_rx`, `freedv_tx`, from github.com/drowe67/codec2), the RADE tools (`rade_rx_iq`, `rade_tx_iq`,
  `lpcnet_demo`, from github.com/freedv/rade_c) and m17-tools (`m17-mod`, `m17-demod`, from
  github.com/M17-Project/m17-tools). **They come with DigiStation for Windows**; on Linux you build them and point it at
  them. `scripts/freedv-tools-windows.ps1` is how the Windows ones are built, with a portable compiler it downloads
  (nothing is installed); they are linked so their audio pipes are binary, which Windows needs. A folder of your own on
  the Voice screen goes before the included ones. Receive plays the voice on a speaker you choose; Talk keys
  the radio and sends your microphone; M17 sends your callsign and shows the caller's. The radio's sound card is the one
  set for the digital modes (48 kHz for M17). Tested with the real tools on Linux and Windows (out and back in for 700D,
  700E, 1600, RADE V1 and V2 and M17, an off-air RADE recording, and on Windows receive and Talk through a virtual audio
  cable); not yet on the air.
- **ARDOP, VARA HF, VARA FM, FreeDATA and Mercury**: connected links to a BBS or node through the modem's host interface, as
  Pat and Winlink Express use it. ARDOP is ardopcf (commands on 8515, data on 8516); VARA is VARA HF or VARA FM
  (8300/8301), and FreeDATA (its socket interface switched on) and Mercury work the same way. Set the station to
  call and the bandwidth; the modem runs the radio. Mail, 7PLUS and YAPP work over them as over any connection.
  Tested against stand-in modems, not yet a real one.
- **JS8** through JS8Call's API (in JS8Call: Settings → Reporting → enable the TCP server API, port 2442, and accept
  TCP requests): a connection tab shows directed messages with SNR and offset (band activity with `/activity on`), and
  what you type goes out as a JS8 message. `/freq 7.078`, `/speed normal|fast|turbo|slow`, `/grid`. JS8Call runs the
  modem and the radio. Tested against a stand-in JS8Call, not yet a real one.
- **Serial TNC** in its own command mode (KPC, PK-232, TNC-2 clones …), with RTS/CTS.
- **Monitor** tab showing everything heard, through an AGW engine or a KISS TNC. A monitor and connected sessions can
  share one KISS TNC.
- Sessions in tabs, command history, per-session logs. Anything typed at a password prompt is hidden on screen and in logs.

## YAPP

Binary file transfer over a connection (WA7MBL YAPP, with YAPP-C checksums and file date): files the BBS sends
(FBB `YD`) are taken into Downloads automatically; **⇡ YAPP** sends one (after FBB `YU`). `src/main/yapp.ts` is the
protocol, driven by the incoming bytes so it works on Telnet, AGW and KISS alike. `npx electron scripts/yapp-test.js`
runs it against a real FBB-NG (see the script for the settings).

## FT8, FT4 and the WSJT-X modes

The **FT8** and **FT4** screens (under *Digital*), and the other WSJT-X modes — **JT65, JT9, JT4, Q65, MSK144, WSPR**
and **FST4/FST4W** (receive) — work through the sound card. **They need WSJT-X installed on the same computer:** its
programs decode the signals and make the messages (`jt9`, `wsprd`, `ft8code` and the like). WSJT-X itself does not have
to run. DigiStation finds them, or you give the path in Settings → FT8 and WSPR. Set the computer's clock first (Settings → Clock): FT8 needs it
within about a second of the stations you work.

**The screen.** Along the top: the **band and mode**, the **T/R period** and **submode** (tone spacing) for the modes
that have them, and an **audio input level** meter — aim for about −30 to −20 dBFS on a quiet band. The **waterfall**
shows the band; click it to set your transmit audio frequency, and your place in the QSO shows in its corner. Each
slot's decodes fill the **decode list**:

- Columns **B** (call), **S** (US state), **C** (county), **Cty** (country) and **P** (WPX prefix): ✓ worked on this
  band and mode (green when confirmed in LoTW), ✗ new.
- The row colour: green = worked and confirmed on this band and mode, yellow = worked but not confirmed, orange = not
  worked, **flashing orange** = something you hunt (set in Settings → Decode list: a new DXCC, US state, US county or
  WPX prefix), red = calling you.
- Worked-before comes from your ADIF log, HRD Logbook and LoTW (Settings → Logging); C, Cty and the LoTW tag need the
  country/LoTW/county downloads (Settings → Decode list).

**The transmit panel** (on the right):

- **TX level** — a logarithmic slider from 0.1 % to 100 %, with the exact percentage beside it, so the low-drive end
  where the data modes live gets a wide, fine sweep. Set it so the **ALC** bar barely lifts. **SWR** and **ALC** bar
  meters sit beside it in a fixed spot so the panel never jumps. (The keyboard and voice screens have the
  same slider, switch and meters in a row of their own; there is one transmit level for all.)
- **Auto ALC** (off at first; on the keyboard and voice screens too) sets the TX level for you while DigiStation transmits, so that the
  ALC barely lifts (1 to 15 %):
  - Too much ALC: the level goes down within a second or two. No ALC at all: it goes up slowly, half a dB at a time.
  - It needs the radio's ALC reading, from the source of the *SWR meter* (Hamlib or radio sharing). Without a reading the
    level is left alone, and DigiStation tells you.
  - A meter that always shows 0 proves nothing, so the level goes up 3 dB at most from where you left it, and back again
    if no ALC was seen. If the power is still too low, raise the slider by hand until the ALC lifts; Auto keeps it there. It
    never goes over 80 % by itself, and not up while the SWR is over 2.
  - Move the slider and you take over at once; Auto goes on from your level with the next transmission.
  - It works in every mode that has a TX level except packet, whose bursts are too short to measure. There is one level for
    all bands: after a change of band Auto finds it again.
  - It never keys the radio. To set it quickly, switch it on and press **Tune**.
- **Enable TX** starts and stops transmitting, **Halt TX** stops at once, **Call CQ** calls CQ, and **Tune** sends a
  steady carrier to set drive or an ATU (see below).
- **Operating as**: Normal, or **Hound**/**Fox** for FT8 DXpedition mode (the Fox is the DXpedition, the Hounds call it).
- **Auto CQ** keeps calling CQ and returns to CQ after each QSO; **Auto Call** answers the best qualifying station when
  you are not in a QSO (what qualifies — a new DXCC, state and so on — is set from the Auto… dialog).
- **DX call / grid / report**, the **message list**, **free text** (up to 13 characters, sent instead of the next
  message), and **TX Hz / Slots** (your transmit audio frequency, and whether you transmit in the even or the odd periods).
- **Find clear** (beside TX Hz, under the transmit buttons) moves your transmit frequency to the widest clear gap between 300 and 2700 Hz, says which
  frequency it chose, and shows it in green on the waterfall for 20 seconds. It looks at the last periods received, up to
  four of each slot: the decodes, and the sound itself, so carriers and signals nobody could decode count as well. The slot
  you transmit in counts most. If you are on a clear spot already, it stays there. It needs at least one period received in
  your own slot: after a long run of calls, stop transmitting for a few periods first. It is switched off during a QSO and
  while transmitting. The Fox stays at 900 Hz or below, WSPR between 1400 and 1600 Hz; a Hound moves by itself and MSK144
  fills the whole passband, so they have no button. With a narrow (CW) filter in the radio it cannot judge the band.
- **⚙ Auto… → Find a clear TX spot before calling CQ** (off at first) does this by itself when a CQ starts, with **Call CQ**
  and with **Auto CQ**. It moves only when somebody is on your spot in your own slot, never in the middle of a QSO.
- A finished QSO pops up a **Log QSO** card (unless *Log completed QSOs without asking* is on in Settings → Logging).

**Transmit mode and Split** (Settings → Radio, with HRD, Hamlib or radio sharing): the radio is put in **Data (DATA-U)**
or **USB** to transmit, and **Split** (None / Fake It / Rig) keeps the transmit tone in the flat part of the passband the
way WSJT-X does — *Fake It* shifts the VFO on transmit and puts it back, *Rig* uses the radio's own VFO-B split, in the same
transmit mode (Hamlib; with other radio control, or a radio without split, it works as *Fake It*). If the radio refuses that
too, DigiStation says so and sends without split, on the frequency you chose.

**WSPR**: Enable TX beacons your call, grid and power (Settings → FT8 and WSPR → *WSPR power*) in a random share of the
2-minute periods (*WSPR transmit %*).

QSOs go to the ADIF log and, when set, to HRD Logbook, World Radio League, PSK Reporter and the WSJT-X UDP server — see
**Logging** and **Reporting**, and the full field-by-field list under **Settings**.

## Tune

The **Tune** button is on the FT8, keyboard and voice screens. It needs radio control (Settings → Radio) and a screen that has
been started, so that the radio is open. **A click puts the radio on the air** with a **steady carrier**, to set drive or tune
an ATU: watch **SWR** and **ALC**, and move the **TX level**, all on the same screen. The button turns red and says **Stop
tune**; click it again to stop. The carrier also **stops on its own after 30 seconds**, and with Halt TX, Stop TX, when you go to
another screen, and when you start to transmit. FT8 calls wait while it is on.

**While tuning, DigiStation's own high-SWR stop is off**, so that you can adjust an ATU: a high SWR only gives a warning.
Use low power, and stop if the SWR stays high. In ordinary transmissions the stop works as set (see *SWR meter*).

## RTTY

The **RTTY** screen (under *Digital*) receives and sends RTTY through the sound card at fldigi's speeds (45, 45.45, 50, 56, 75, 100,
110, 150, 200 and 300 baud) and shifts (23, 85, 160, 170, 182, 200, 240, 350, 425 and 850 Hz, or any custom shift from
20 to 1000 Hz), normal or reverse, waterfall click-to-tune, squelch, type-ahead keyboard sending, F1-F8 macros, and logging (ADIF, HRD
Logbook, World Radio League). `src/main/rtty.ts` is the modem (Baudot, continuous-phase FSK, matched-filter receiver with
start-bit framing); `test-fixtures/minimodem-rtty-45.wav` (made by minimodem 0.24) is decoded in the tests, and
minimodem decodes DigiStation's transmit; fldigi's transmitter, written out from its `rtty.cxx`, sends the same tones and
bit times as ours and decodes at every speed. In the tests (SNR in 3 kHz) 45.45 and 50 baud copy at about -6 dB, 75 and
100 baud at -3 dB. `npx electron scripts/rtty-test.js` drives the real screen end to end.

Like fldigi, the toolbar also sets the character framing: 5 data bits (Baudot, the usual amateur RTTY), or 7 or 8
(plain ASCII: lower case and all, no letters/figures shifts, NUL as the idle); a parity bit after the data for 7 and 8
bits (fldigi's none, even, odd, zero and one, with fldigi's names; a character whose parity bit is wrong is not
printed); and 1, 1.5 or 2 stop bits. Both stations must use the same. fldigi's transmitter at these settings, written
out from `rtty.cxx`, sends the same audio as ours and decodes. `RTTY_BITS`, `RTTY_PARITY` and `RTTY_STOP` run
`scripts/rtty-test.js` at other settings.

## PSK and QPSK

**PSK · QPSK** (under *Digital*) opens the same keyboard screen in PSK: BPSK at 31.25 to 1000 baud (PSK31, PSK63,
PSK125, PSK250, PSK500, PSK1000) and QPSK31, 63, 125, 250 and 500, with Varicode, waterfall click-to-tune with AFC
(±25 Hz), squelch, the same macros and logging (ADIF mode PSK, submode PSK31 … QPSK500). PSK1000 is about 2 kHz wide,
so its frequency is kept between 1100 and 2100 Hz. QPSK puts the bits through fldigi's
rate-1/2 K=5 convolutional code (0x17, 0x19) as 4 phase changes; the receiver has a soft-decision Viterbi decoder
(40 bits deep) and takes its quality from how well the decoded bits, coded again, fit the symbols received.
`src/main/psk.ts` is the modem: raised-cosine reversals on transmit; on receive an NCO mix, decimation, a windowed-sinc
filter, symbol timing from the amplitude dips, differential phase decisions, a squared-phase AFC and a spectral
search that also catches a half-baud false lock. PSK31 copies to about -10 dB SNR in 3 kHz in the tests, QPSK31 fully at -9 dB and partly to -12 dB,
QPSK125 at -3, PSK500 and QPSK500 at +3, PSK1000 at +6;
a test checks QPSK against fldigi's transmitter written out from its source.
`npx electron scripts/psk-test.js` drives the real screen end to end. Not yet checked against fldigi or on the air.

**PSK125R, PSK250R, PSK500R and PSK1000R** are fldigi's robust PSK (as used by PSKmail): BPSK at the same speeds,
with MFSK's Varicode, the K=7 rate-1/2 code (0x6d, 0x4f) and a 2 × 2 × 40 … 160 interleaver, so half the text speed
for copy about 3 dB further into the noise (in the tests PSK125R copies at -6 dB, PSK250R at -3, PSK500R at 0,
PSK1000R at +3) and through short fades (PSK250R through 0.2 s with no signal). As fldigi, a transmission starts
with a preamble through the code and ends with a run of 1s; the text shows a second or so after it is sent, and the
receiver prints nothing for one interleaver's length after a signal appears or after a transmission ends. The
receiver pairs the symbols both ways and prints from the decoder that fits better, as fldigi does. A test checks
that we send what fldigi's transmitter, written out from `psk.cxx`, sends. Logged as ADIF PSK with submode
PSK125R … PSK1000R.

**PSK63RC4 … PSK1000RC2** are fldigi's multi-carrier PSK-R, all twenty of them (PSK63RC4, RC5, RC10, RC20, RC32;
PSK125RC4, RC5, RC10, RC12, RC16; PSK250RC2, RC3, RC5, RC6, RC7; PSK500RC2, RC3, RC4; PSK800RC2; PSK1000RC2): 2 to 32
PSK-R carriers 1.4 baud apart, centred on the frequency, the coded symbols going to the carriers in turn, so the
text goes that many times faster for a stronger signal. In the tests PSK63RC5 and PSK250RC2 copy at 0 dB, PSK125RC4
at +3, PSK500RC4 and PSK1000RC2 at +9, PSK125RC16 and PSK63RC32 at +9 to +12; noise alone prints nothing. The widest
(PSK63RC32, PSK125RC16, PSK500RC4, PSK1000RC2) fill most of a 3 kHz passband, so they tune only a little either side
of 1500 to 1600 Hz. A test checks that we
send what fldigi's transmitter, written out from `psk.cxx`, sends, and that its whole transmission reads back. One
difference: at the end, where fldigi sends a few 0 bits to fill the last group of carriers (which loses the last
character, in fldigi's receiver too), we send 1s. Logged as ADIF PSK with submode PSK63RC4 … PSK1000RC2.

**PSK63F** is fldigi's BPSK63F (MultiPSK's PSK63 with FEC): PSK-R at 62.5 baud with no interleaver, so the text
shows straight away. It copies at -6 dB in the tests.

**PSK125C12, PSK250C6, PSK500C2, PSK500C4, PSK800C2 and PSK1000C2** are fldigi's plain multi-carrier PSK (its
12xPSK125, 6xPSK250, 2x and 4xPSK500, 2xPSK800, 2xPSK1000): 2 to 12 BPSK carriers 1.4 baud apart, as PSK-R's, with
no error correction: PSK's own Varicode bits go to the carriers in turn. Fast (PSK125C12 sends about 1500 bits a
second) but they need a good signal: +9 dB SNR for PSK500C2 and PSK800C2, about +12 for the rest. A test checks that
we send what fldigi's transmitter, written out from `psk.cxx`, sends, and that it reads back; noise alone prints
nothing. Logged as ADIF PSK with submode PSK125C12 … PSK1000C2.

All of these, and DominoEX 44 and 88, switch on fldigi's RSID when that is on.

**8PSK125, 8PSK250, 8PSK500 and 8PSK1000** are fldigi's 8PSK without error correction: eight phases, so three
bits a symbol and three times the text speed of BPSK at the same baud (8PSK125 sends about 60 characters a second),
at the cost of a stronger signal (in the tests 8PSK125 and 8PSK250 copy at +9 dB, 8PSK500 at about +12, 8PSK1000
at +15). The text is MFSK's Varicode. As fldigi, a transmission starts with a run of reversals and ends with a
steady carrier, which turns the receiver off; between the two the receiver prints while the signal stays clean, and
noise alone prints nothing. 15 Hz off tune turns 8PSK125 almost one phase step a symbol, so its AFC pulls in about
±10 Hz and steps back when the preamble shows it is an eighth of a baud off. A test checks that we send what fldigi's
transmitter, written out from `psk.cxx`, sends. Logged as ADIF PSK with submode 8PSK125 … 8PSK1000.

**8PSK125F, 8PSK125FL, 8PSK250F, 8PSK250FL, 8PSK500F, 8PSK1000F and 8PSK1200F** are fldigi's 8PSK with error
correction: a rate-1/2 code (K=16 for F, K=13 for FL and 500F, the K=7 PSK-R code for 1000F and 1200F) and a long
interleaver (about 2 s at 125 baud, 0.15 s at 1200); 500F, 1000F and 1200F are punctured to rate 2/3. So half the
speed of plain 8PSK (two thirds punctured), for copy far further into the noise: in the tests 8PSK125F and 125FL copy at
+3 dB, 250F and 250FL at +6, 500F at +9, 1000F and 1200F at +12 (plain 8PSK125 needs +9, 8PSK1000 +15). The text
shows one interleaver's length after it is sent. As fldigi, a transmission starts with reversals and then a steady
carrier through the code, and ends with a run of NULs; the receiver takes fldigi's soft bits for each symbol and
decodes them as PSK-R, and prints while the signal's SNR (from the steadiness of its envelope) says one is there:
noise alone prints nothing. 8PSK1200F (16000 / 13 baud) is received at fldigi's 16 kHz, resampled from 12. The K=16
decoder is the heaviest thing here: 8PSK250F takes about a third of one CPU core while it listens. A test checks
that we send what fldigi's transmitter, written out from `psk.cxx`, sends, and reads its whole transmission. Logged
as ADIF PSK with submode 8PSK125F … 8PSK1200F.

**OFDM500F, OFDM750F, OFDM2000F, OFDM2000 and OFDM3500** are fldigi's OFDM modes: its 8PSK (500F: 4PSK, fldigi's
xPSK) on 3 to 8 carriers two baud apart, the symbols going to the carriers in turn. 500F (4 carriers at 62.5 baud,
K=15 code), 750F (3 at 125 baud, K=13) and 2000F (8 at 125 baud, punctured K=11) have error correction and long
interleavers; 2000 (4 at 250 baud) and 3500 (7 at 250 baud, 3250 Hz wide) have none. As fldigi, 2000 and 2000F stay
on 1325 Hz and 3500 on 2250 Hz; 500F and 750F tune anywhere. With FEC a transmission starts with five NULs and a new
line through the code (no reversals: the receiver opens on the signal's SNR) and ends with fldigi's run of NULs.
In the tests (SNR in 3 kHz against the peak) 500F copies at +3 dB, 750F at +6, 2000F at +15, 2000 at +21 and 3500
at +24; noise alone prints nothing. They switch on fldigi's RSID (500F, 750F, 2000F, 2000; fldigi has none for
3500). fldigi's pilot is not sent with them. A test checks that we send what fldigi's transmitter, written out from
`psk.cxx`, sends, and reads its whole transmission. Logged as ADIF OFDM (fldigi's export mode) with submode
OFDM500F … OFDM3500.

**Pilot** (in the toolbar for the 8PSK modes, off by default as in fldigi) sends fldigi's pilot tone: a weak
carrier one baud below the signal, 30 dB down, added and the sum divided by 1 + its level as fldigi does. fldigi's
8PSK tunes itself only on that pilot, with its own pilot option on, so turn it on when working fldigi. With it on, we
also tune on the pilot as fldigi does: eleven 1 Hz bins around where it should be, over a second, retuning when the
strongest is the same twice running and well above the rest (so a signal with no pilot, or noise, leaves the tuning
alone). Our 8PSK phase AFC already pulls in without it, so here the pilot mostly helps the other station. It takes
about 3% of the transmit power; in the tests copy is the same with it or without it, and a receiver with the box
off reads a signal that carries it.

## Olivia

**Olivia** (under *Digital*) opens the keyboard screen in Olivia MFSK: 8/250, 8/500, 16/500, 16/1000 or 32/1000
(tones / bandwidth in Hz; pick the same as the other station). Click the middle of the signal on the waterfall,
within about ±6 Hz; the two lines show the band edges. Typing ahead, TX / RX / Esc, the macros, the squelch and
logging (ADIF mode OLIVIA, submode `OLIVIA 16/500`) work as for PSK. Olivia is slow: a block of 4 characters
(16/500) takes 2 seconds, and the first text comes about 4 seconds after the other station starts, because the
receiver waits for three blocks before it trusts a lock.
`src/main/olivia.ts` is the modem: 64-symbol blocks, each character a 64-element Walsh vector scrambled with the
64-bit code and interleaved over the symbols, Gray-coded tones with Hann-shaped, half-overlapping symbols; on receive
a correlation against every tone four times per symbol, soft bits, a fast Hadamard transform, and a search over the
block edges. In the tests 16/500 copies down to about -14 dB SNR in 3 kHz (8/250 a little better). Since 0.1.21 the
block coding is checked against a copy of fldigi's encoder (`src/include/jalocha/pj_mfsk.h`): the tones of every
block are the same. Not yet tried on the air.

## Contestia

**Contestia** (under *Digital*) is Olivia's faster sibling: the same tones and screen, with 32-symbol blocks and
6-bit characters (capitals, figures and a few signs; lower case goes out as capitals), so twice the characters a
second for a little less sensitivity. Speeds 4/125, 4/250, 8/250 (the default), 8/500, 16/500, 16/1000 and 32/1000.
QSOs log as ADIF mode CONTESTI (ADIF has no Contestia submodes, so the speed is not logged). The modem is
`olivia.ts` with fldigi's Contestia constants: its 32-bit scrambling code rotated 5 bits a vector and its character
table, checked against the copy of fldigi's encoder. In the tests 8/250 copies at -12 dB SNR in 3 kHz.

## CW

**CW** (under *Digital*) opens the keyboard screen in Morse: DigiStation keys an audio tone through the sound card
(sent on USB like the other keyboard modes, so the radio puts it at the dial plus the tone; 700 Hz unless you click
elsewhere on the waterfall) at 5 to 40 WPM, picked in the toolbar. Type, or use the F1–F8 macros; prosigns are typed
as `<AR>` `<SK>` `<KN>` `<BT>` `<BK>`. The receiver prints CW at the tone you clicked, follows the other station's
speed on its own (shown beside the tone) and the squelch keeps noise off the screen. QSOs log as mode CW at the dial
plus the tone. `src/main/cw.ts` is the modem: PARIS timing with 5 ms raised-cosine edges; on receive a mix down at
the tone, a third-of-a-dot average, noise and signal levels with 60/40 % thresholds, and dot length following the
sender. Checked against DigiStation's own transmitter only, down to about -6 dB SNR in 3 kHz; not yet on the air.

## THOR

**THOR** (under *Digital*) is fldigi's IFK+ keyboard mode: 18 tones, each symbol a step of 2 to 17 tones from the
last, so the receiver only needs the steps and does not mind drift or tuning a few tones off. The text goes through
MFSK varicode, a K = 7 convolutional code and an interleaver, so it copies through noise and fading. THOR Micro
(2 baud, 36 Hz wide, CR-only framing as fldigi) and THOR4 to THOR22 in the toolbar (THOR16 is the usual one), and the
fast modes THOR 25x4, 50x1, 50x2 and 100 with fldigi's K = 15 code and a 50-deep interleaver (0.9 to 1.8 kHz wide).
QSOs log as ADIF mode THOR with submode THOR16, THOR-M, THOR25X4 and so on. `src/main/thor.ts` and `mfskcore.ts` are written out from fldigi's `thor.cxx`; the
receiver reads a copy of fldigi's transmitter written from that source, and our transmitter sends the same audio.
In the tests THOR16 copies at -11 dB SNR in 3 kHz, THOR22 at -10, THOR8 at -14, THOR Micro at -19, 25x4 at -9,
50x1 and 50x2 at -5, THOR100 at -2. Our transmitter ends with enough NULs to carry the last text through the
receiver's interleaver and decoder. Not yet tried on the air.

## DominoEX

**DominoEX** (under *Digital*) is fldigi's IFK+ mode without error correction: the same 18 tones as THOR, each
symbol a step of 2 to 17 tones, and each character 1 to 3 of those steps in DominoEX's own varicode, so it types
fast and the text comes out at once. DominoEX Micro, 4, 5, 8, 11, 16, 22, 44 and 88 in the toolbar (11 and 16 are the usual
ones; Micro is 2 baud and 36 Hz wide; 44 and 88, fldigi's "experimental" fast speeds, are 43 and 86 baud and
1550 Hz wide, and copy at -6 and -3 dB in the tests). QSOs log as ADIF mode DOMINO with submode DOM11, DOM-M and so on.
`src/main/dominoex.ts` is written out from fldigi's `dominoex.cxx` and `dominovar.cxx`; the receiver reads a copy
of fldigi's transmitter written from that source, and our transmitter sends the same audio (we send 4 idle
characters at the start where fldigi sends one, so the other side has its timing before the text). fldigi's
secondary text and its optional MultiPSK FEC are not supported. In the tests DominoEX 16 copies at -10 dB SNR in
3 kHz, DominoEX 11 at -12, DominoEX 4 at -14. Not yet tried on the air.

## MT63

**MT63** (under *Digital*) is the 64-carrier keyboard mode used on EmComm nets: each character is a 64-bit
Walsh code, one bit per carrier, spread over 32 (short) or 64 (long) symbols, so it copies through fading, noise
and interference. MT63-500, 1000 and 2000 Hz wide, short or long interleave, in the toolbar (MT63-1000 long by
default); as in fldigi the lowest carrier starts at 500 Hz, and changing the width moves it back there. The
text starts printing a few seconds after the other station starts (the interleave). QSOs log as ADIF mode MT63
(ADIF has no MT63 submodes). `src/main/mt63.ts` is written out from fldigi's `mt63base.cxx`, `dsp.cxx`,
`symbol.dat`, `mt63intl.dat` and `mt63.cxx` and runs fldigi's 8 kHz modem, resampled to and from the sound card.
In the tests our transmitter's audio is the same as fldigi's transmitter math worked out directly, MT63-1000
long copies at -5 dB SNR in 3 kHz, MT63-500 at -8, MT63-2000 at -2. 7-bit text only (fldigi's default). Not yet
tried against fldigi itself or on the air.

## Throb

**Throb** and **ThrobX** (under *Digital*) are slow, narrow keyboard modes with no error correction. Each
character is one symbol: a pair of tones, or in Throb a single one, from 9 tones (Throb) or 11 (ThrobX). Throb 1,
2 and 4 and ThrobX 1, 2 and 4 send about 1, 2 or 4 characters a second; Throb 2 is the default. Throb 1 and 2
are 72 Hz wide and Throb 4 144 Hz; ThrobX 1 and 2 are 86 Hz wide and ThrobX 4 172 Hz. Throb sends capitals,
figures and a few signs (? @ - and new line after a shift symbol). ThrobX adds more signs, and the new line
fldigi gave it. Lower case goes as capitals, and anything else as a space, as in fldigi.

The tones are only 8 Hz apart, so click the middle of the signal within a few Hz. The receiver finds the
preamble's centre tone up to 5 Hz off (Throb 2 and ThrobX 2: 2 Hz), then its AFC follows. The toolbar shows the
signal-to-noise as fldigi does and how far the AFC has moved. QSOs log as ADIF mode THRB, submode THROB1 …
THROB4 or THRBX1 … THRBX4. `src/main/throb.ts` is written out from fldigi's `throb.cxx`.

In the tests our transmitter's audio is the same as fldigi's transmitter math worked out directly, and the
receiver reads it. Copy at these SNRs in 3 kHz:
- Throb 1 and ThrobX 1: -15 dB;
- Throb 2 and ThrobX 2: -12 dB;
- Throb 4: -6 dB, ThrobX 4: -5 dB.

Not yet tried against fldigi itself or on the air.

## FSQ

**FSQ** (under *Digital*) is fldigi's FSQ (FSQCALL), a chat mode: 33 tones 8.79 Hz apart (290 Hz wide), each
symbol a step up of one to 32 tones from the last, so the receiver needs no timing and copies through some
fading. FSQ 1.5, 2, 3, 4.5 (fldigi's usual one) and 6 baud; lower case and space take one symbol, capitals and
figures two. Every transmission starts with your call, ':' and a CRC-8 of the call as two hex digits, then the
text, then fldigi's end mark, as fldigi sends in directed mode. The receiver checks the CRC and prints the header
as `K1ABC: `, and the toolbar shows the last station heard and fldigi's signal-to-noise. To direct a message,
type the call first (`allcall` for everyone). fldigi's automatic replies to directed commands (`?`, `*`, `#` …)
and FSQ pictures are not included. FSQ has no AFC: click within about 4 Hz of the middle. QSOs log as ADIF mode
MFSK with submode FSQCALL. `src/main/fsq.ts` is written from fldigi's `fsq.cxx`; our transmitter sends the same
audio as fldigi's, written out from its source. In the tests (SNR in 3 kHz) every speed copies at -10 dB with the
squelch at its default, and FSQ 4.5 at -13 dB with it off; a minute of noise prints nothing.

## IFKP

**IFKP** (under *Digital*) is fldigi's IFKP, a chat mode built like FSQ: 33 tones 11.7 Hz apart (387 Hz wide),
each symbol a step up of one to 32 tones from the last, so the receiver needs no timing. IFKP 0.5, 1.0 (fldigi's
usual one) and 2.0, about 2, 4 and 8 baud; lower case and space take one symbol, capitals and figures two. There
is no header: a transmission is the text between idle symbols. The receiver lists the call after "de " as heard,
as fldigi does, and the toolbar shows it with fldigi's signal-to-noise. IFKP pictures and avatars are not
included. IFKP has no AFC: click within about 4 Hz of the middle. ADIF has no IFKP, so QSOs log as mode MFSK with
submode IFKP (fldigi's name for it), as JTTY does. `src/main/ifkp.ts` is written from fldigi's `ifkp.cxx`; our
transmitter sends the same audio as fldigi's, written out from its source. In the tests (SNR in 3 kHz) IFKP 0.5
and 1.0 copy at -10 dB and IFKP 2.0 at -8 dB with the squelch at its default, IFKP 1.0 at -13 dB with it off, and
a minute of noise prints nothing.

## NAVTEX

**NAVTEX** (under *Digital*) receives NAVTEX and SITOR-B, the maritime safety broadcasts on 518 kHz and 490 kHz
(and 4209.5 kHz): 100 baud, 170 Hz shift, each character sent twice for error correction. It is receive only:
there is no typing, macros or TX on this screen. Put the dial 1 kHz below the station's frequency, USB, so the
signal sits at 1000 Hz, and click between its two tones. *NAVTEX* shows the messages between `ZCZC` and `NNNN`,
with the message header (station, subject, number), for example "KB01 Meteorological warning", in the toolbar
with the signal-to-noise and whether the receiver has locked on; what comes between messages is held until the
next `ZCZC`. *SITOR-B* prints the text as it comes. The squelch does nothing here: the receiver prints only once it
has found the characters and their copies. Logs as ADIF mode TOR with submode NAVTEX or SITORB.
`src/main/navtex.ts` is written from fldigi's `navtex.cxx` (its AFC, station list and message log are not
included). In the tests (SNR in 3 kHz) a message reads whole at -5 dB, and two minutes of noise print nothing.

## WEFAX

**WEFAX** (under *Digital*) receives HF weather fax charts: FM on a 1900 Hz audio carrier, black 1500 Hz and white
2300 Hz, IOC 576 (1809 pixels a line, what almost every station sends) or IOC 288 (904), 120 lines a minute (or 60,
90, 100, 180, 240). It is receive only. Put the dial 1.9 kHz below the station's frequency, USB, and click the
middle of the signal. A picture starts by itself after APT start,
is lined up on the phasing lines, shows on the screen line by line, and ends at APT stop (or after 3000 lines);
each one is saved as a PNG in the data folder's `WEFAX` folder, named by the time, and the toolbar shows the
state, the lines so far and the last file. Logs as ADIF mode FAX. `src/main/wefax.ts` is written from fldigi's
`wefax.cxx` (its AFC, slant correction, colour faxes and manual start are not included). In the tests a chart
comes through lined up to within a pixel at every IOC and speed, and at 5 dB SNR (3 kHz) it still starts and
lines up; two minutes of noise start nothing.

## SSTV

**SSTV** (under *Digital*) receives and sends slow-scan TV pictures. It reads 48 modes:

- Martin 1 to 4, Scottie 1 to 4 and DX;
- Robot 24, 36 and 72, and Robot B&W 8 and 12;
- PD 50, 90, 120, 160, 180, 240 and 290;
- Wraase SC2-60, SC2-120 and SC2-180, and Pasokon P3, P5 and P7;
- MMSSTV's own modes MR73 to MR175, MP73 to MP175 and ML180 to ML320 (their 16-bit VIS code is read too);
- MMSSTV's narrow modes MN73, MN110, MN140, MC110, MC140 and MC180 (1900 to 2300 Hz, with their own 24-bit VIS code);
- AVT 90 (no sync pulses in its lines: where they start is read from the coded header after its VIS code);
- FAX480 (black and white, 512 × 500). Put the radio on USB at the usual SSTV frequency, for example 14.230 MHz; there is nothing to click, because
a picture is read wherever it is in 1200 to 2300 Hz.

- **Starting a picture:** a picture starts by itself on its VIS code, which carries its mode. FAX480 has no VIS
  code; it starts by itself on its start signal, 5 s of 1500 and 2300 Hz in turn. For one whose VIS code was missed, choose its mode in the toolbar and press **Start picture**; the start of each line is then
  found from the sync pulses. AVT 90 has none: started by hand during its header, the header still gives the start;
  started after it, the picture is drawn from where **Start picture** was pressed.
- **While it comes in:** it shows on the screen line by line, and **End picture** ends it early.
- **Slant and tuning:** a sound card running a little fast or slow, and a signal up to 250 Hz off tune, are put
  right as the picture comes in (AVT 90 has no sync pulses to do this from, so its slant is not put right, as in MMSSTV). After a dropout in the audio it finds the lines again, and only the lines next to
  it are spoiled.
- **When it ends:** the picture is drawn once more with the final timing and saved as a PNG in the data folder's
  `SSTV` folder, named by the time, the mode and, when the radio is connected, its dial frequency (for example
  `sstv_20261214_183501_M1_14230kHz.png`). The toolbar shows the lines so far, how many were saved and the last file.
- **Gallery…** shows the pictures received, newest first, with when, the mode and the frequency. Click one for it
  full size, with **Delete** (it asks first); **Open folder** opens the SSTV folder.
- **Heard while on another mode:** with **RxID** on (the default), a VIS code heard on any other mode is shown
  like an RSID, for example "VIS 14:02:11Z: SSTV Martin 1 at 1900 Hz". **RxID + switch** goes straight to SSTV
  and still gets that picture from its start.

The mode timings are MMSSTV's, from its source (FAX480's are QSSTV's); `src/main/sstv.ts` is written here.
In the tests every mode comes back within 3 of 255 per colour of the picture sent, with or without the sound
card 0.2 % fast. A picture 60 Hz off tune comes back as well, one at about 8 dB SNR (3 kHz) is still clear, and
a minute of noise starts nothing (ten minutes in a check while writing). The narrow modes carry the same noise three
times as far into the picture, since they swing 256 Hz from black to white, not 800. AVT 90's header is still read
with most of it lost under noise, and from whichever of its three VIS codes is heard.

**Sending a picture:** choose the mode in the toolbar, press **Picture…** and choose a picture file (PNG, JPEG and so
on). It is fitted to the mode's size, filling it with the middle kept, and shown on the screen. The text in the box
next to it (your call, to start with; empty for none) is written on it, top left. With SSTV started, **Send picture**
keys the radio and sends it: the VIS code (and, for AVT 90, its three VIS codes and its header), then the lines, as
MMSSTV sends them. The radio keys down when it has gone. **Stop sending**, or Esc, stops at once. The screen shows how
far it has got. Nothing is heard while sending, and no TxID is sent (the VIS code says the mode). In the tests a
picture sent by the app reads back as sent, and the screen test sends one through the real app with a fake radio.

## MFSK

**MFSK** (under *Digital*) is fldigi's MFSK4 to MFSK128: tones one baud apart, the same varicode and code as THOR.
MFSK4 and MFSK8 have 32 tones (5 bits a symbol), MFSK31 8 tones (3 bits), the rest 16; MFSK11 and MFSK22 run at
fldigi's 11025 Hz; MFSK64 is 1 kHz wide and MFSK128 2 kHz (interleaver 20 deep). Click the middle of the signal; the
receiver finds the tones itself
within about 3 tones of the click (it snaps to the steady tone a transmission starts with, then follows the
signal). QSOs log as ADIF mode MFSK with submode MFSK16, MFSK64 and so on. `src/main/mfsk.ts` is written out from fldigi's
`mfsk.cxx`; our transmitter's audio matches a copy of fldigi's written from that source, and the receiver reads it.
In the tests MFSK4 copies at -18 dB SNR in 3 kHz, MFSK8 and MFSK11 at -14, MFSK16 at -12, MFSK22, MFSK31 and
MFSK32 at -10, MFSK64 at -6, MFSK128 at -2.
MFSK64L and MFSK128L are fldigi's long-interleave versions of MFSK64 and MFSK128 (interleaver 400 and 800 deep):
the text shows about 20 s after it is sent, and a fade of up to a couple of seconds is put right (in the tests they
come through 2 s with no signal, and copy at -7 and -4 dB). Pictures (fldigi's MFSK image mode) are not
supported. Not yet tried on the air.

## Hell

**Hell** (under *Digital*) paints the text instead of coding it: each character is columns of dots, the
carrier keyed on and off 245 times a second, and the received picture scrolls in a strip above the text, each
column painted twice one above the other (a station whose clock runs a little fast or slow prints sloping, and one
of the two copies stays readable). You read it by eye; nothing is decoded to text. What you type goes out in
fldigi's 7x7 font. `src/main/hell.ts` is written from fldigi's `feld.cxx`.

The list next to the mode picks the variant (both stations must use the same):

| Variant | Columns a second | Keying | Width | Logged as (ADIF) |
|---|---|---|---|---|
| Feld Hell | 17.5 | carrier on and off, edges shaped over 4 ms | about 300 Hz | HELL |
| Slow Hell | 2.1875 | the same, 8 times slower | about 35 Hz | HELL, submode SLOWHELL |
| Feld Hell X5 | 87.5 | on and off, keyed hard | about 1.5 kHz | HELL, submode HELLX5 |
| Feld Hell X9 | 157.5 | on and off, keyed hard | about 2.6 kHz (kept around 1700 Hz) | HELL, submode HELLX9 |
| FSK Hell-245 | 17.5 | two tones 122.5 Hz apart, a dot on the lower one | about 370 Hz | HELL, submode FSKHELL |
| FSK Hell-105 | 17.5 | two tones 55 Hz apart | about 300 Hz | HELL, submode HFSK |
| Hell 80 | 35 | two tones 300 Hz apart | about 790 Hz | HELL, submode HELL80 |

For the FSK modes the frequency shown is the middle between the two tones. In the tests (SNR in 3 kHz), at −3 dB
FSK Hell-105 still gets 95 % of the dots right, Slow Hell 92 %, FSK Hell-245 88 %, Feld Hell 85 %, Hell 80 83 %,
X5 72 % and X9 70 %. Every variant sends the same audio as fldigi's transmitter written out from its source.
`npx electron scripts/hell-test.js` drives the real screen end to end; `HELL_MODE` picks a variant (SLOWHELL takes
about 5 minutes).

## RSID (mode ID)

fldigi's RSID is a short burst of tones (about 1.4 s) that fldigi users can send at the start of a transmission.
It names the mode and sits on the signal's frequency. The keyboard screen listens for it across the whole
passband, whatever mode it is in, and for SSTV's VIS code too. **RxID** in the toolbar sets what happens when one is heard:
- **RxID** (the default): a line under the status says what it is and where, for example
  "RSID 14:02:11Z: Olivia 8/250 at 1505 Hz", with a **Switch** button.
- **RxID + switch**: the screen goes straight to that mode, speed and frequency, even a mode hidden in
  Settings → Modes.
- **RxID off**: it doesn't listen.

It names every mode fldigi has an RSID for, including ones DigiStation doesn't have, such as packet, OFDM
and JT65; those it can only name. It reads RSIDs down to about −12 dB SNR in 3 kHz. On LSB (RTTY's usual
sideband) it reads them upside down, as fldigi does.

**TxID** sends the RSID for the mode and speed in use at the start of each transmission, so fldigi users see
what you are sending. It is off by default, as in fldigi. Some speeds have no RSID (QPSK500, Slow Hell, Hell X5
and X9, MFSK4, and RTTY other than 45.45 and 50 Bd at
170 Hz, 75 Bd at 850 Hz, and fldigi's two ASCII settings); FSQ, JTTY, NAVTEX, WEFAX and SSTV have none.

## Waterfall

The **⚙ Waterfall** button (on a phone just ⚙) in the waterfall's corner shows its controls, on the FT8 screen, in the keyboard modes and in the web interface:

![The waterfall with its controls](docs/waterfall.png)

- **Palette**: the colours. DigiStation's own is the usual one; the 29 of WSJT-X are there too.
- **Load palette…**: a WSJT-X palette file (`.pal`), such as one you made in WSJT-X with Wide Graph → Adjust → Export. It is kept under the
  file's name on the station, for all your devices; **Delete** removes it. Or choose `WSJT-X.ini` (on Windows in
  `%LOCALAPPDATA%\WSJT-X`, on Linux `~/.config/WSJT-X.ini`) to take over palette, gain, zero, averaging, flatten and range from
  WSJT-X's Wide Graph. Nothing else in that file is used.
- **Gain** is the contrast and **Zero** the brightness, −50 to 50, 0 at first.
- **Average**: how many rows make one line, 1 (at first) to 10. More is slower and smoother, shows weak steady signals better and a longer time.
- **Flatten** takes out the slope of the receiver's noise. It is on for FT8 and off for the keyboard modes, because it also thins out
  very wide signals such as MT63.
- **Show**: the range, 0 to 3200 Hz at first and at least 200 Hz wide. **All** shows everything again. A click still sets the frequency
  under the mouse, which is easier to hit in a narrow range. Markers and names outside the range are not shown.
- **Height**, and **Reset** for all of these. Imported palettes stay.

FT8 and the keyboard modes each have their own settings, and every device (the app, a browser, a phone) keeps its own. The lines
across the waterfall are times in UTC; on the FT8 screen they are at the start of a period. From a phone over
remote access, palettes cannot be imported or deleted; everything else works.

## Mode scanner

**Scan** in the keyboard screen's toolbar (off by default) names every signal on the waterfall from its shape,
without a mode ID: it works out how many tones or carriers a signal has, how far apart, how fast it keys and
whether it changes phase or tone, and matches that to the modes DigiStation knows. Every 2 s it looks at the last
6 s of receive audio, in a process of its own, so the receiver doesn't slow down.

Each signal's name is shown over it on the waterfall (a green line when the scanner is sure), and in a list under
the waterfall. Click one in the list to go to that mode, speed and frequency. Some modes sound exactly alike (PSK31
and PSK63F, Olivia 8/250 and Contestia 8/250, DominoEX and THOR at the same speed); then it names them all, for
example "Olivia 8/250 or Contestia 8/250 or MFSK31 (likely Olivia 8/250)". A signal it can't match is shown as
"Unknown" with its width.

For some modes it reads something only that mode sends, and then it is sure:
- **Packet** (AX.25, 1200 Bd on 1200 / 2200 Hz, or 300 Bd HF packet): a frame whose checksum (FCS) is right, named
  with who sent it, for example "Packet 1200 Bd (AX.25 N0CALL-1>APRS)".
- **WEFAX**: the start tones (IOC 576 or 288) and the stop tone, or, in the picture, its line rate ("WEFAX, 120
  lines a minute").
- **SSTV**: the sync at the start of every line, as often as its mode's lines come ("SSTV PD 120"; modes with the
  same line timing, such as Martin 1 and 3, are named together).
- **NAVTEX**: our own receiver locks on to it.
- **Hell**, every kind (Feld Hell, Slow Hell, X5, X9, FSK Hell-245 and -105, Hell 80): its letters. Hell's font draws
  every row twice, so read by our own Hell receiver at the right speed the lit pixels come in pairs down each column;
  at any other speed, or on a signal that isn't Hell, they don't. Down to about 3 dB SNR (X5 and X9, which are
  wide, need more).
- **FT8 and FT4**: a signal that starts or ends on the 15 s (FT8) or 7.5 s (FT4) slots. One that starts off the
  slots is shown as "FT8?", with a hint to check the PC's clock; a short burst of another kind is not taken for FT8.

Otherwise it is a guess, not a decode. In tests with our own transmitters at 6 dB SNR it names RTTY, PSK (one carrier and
fldigi's multi-carrier PSK-R and OFDM), Olivia, Contestia, MFSK, DominoEX, THOR, MT63, Throb, IFKP and FSQ (every
speed; the slowest, IFKP-0.5 and FSQ-1.5 to 3, send too few symbols in 6 s to be sure), CW and NAVTEX. It hasn't been
tried on the air yet.

**Scan modes…** (next to Scan) sets what the scanner does with each mode:
- **Show** (the usual): name it on the waterfall and in the list.
- **Ignore**: leave it out, for example unknown signals or packet on a busy band.
- **Decode**: when the scanner is sure of a signal of this mode, the receiver goes to it (mode, speed and frequency)
  and a line under the toolbar says so. It only does that when the receiver is free: not on a signal that is still
  heard, not sending, and not changed by you in the last 20 seconds. When there are several, the strongest wins.
  Packet, FT8 / FT4 and unknown signals can only be shown or ignored here (the keyboard screen has no receiver for
  them).

**Clip** (next to each signal in the list) saves the last 6 s of just that signal in the data folder's
**Scan clips** folder: a WAV (the signal and 50 Hz either side), a picture of it (frequency across, time down) and
what the scanner measured. **Clips…** lists them. **Ask AI** sends one clip's picture and measurements to the AI
set in **Settings → Mode scanner AI** and shows its answer, which is kept with the clip. Nothing is sent unless
you click Ask. The AI can be:
- **Claude**, through Anthropic's API, with your own API key (the model is claude-opus-5-5 unless you set another).
- **An OpenAI-style chat API**: ChatGPT (https://api.openai.com/v1), Gemini
  (https://generativelanguage.googleapis.com/v1beta/openai), or a model on your own computer (Ollama
  http://localhost:11434/v1, LM Studio http://localhost:1234/v1). Set the model; it has to read pictures.

The key is stored encrypted where the system offers it. The service may charge for each question, on your own account.

## Usual frequencies and your country

Each mode screen has a bar with the mode's usual frequencies. Pick one and the radio goes there at once, in the mode the
screen uses. You can also type a dial frequency in MHz and press Enter, or turn the knob (scroll, drag or arrow keys) by
the step beside it: 10 Hz, 100 Hz or 1 kHz, changed with a click. This needs radio control (Settings → Radio: HRD, Hamlib
or radio sharing); without it, set the dial shown yourself. The bar is locked while you are transmitting. The frequency
shown is the radio's dial, worked out from the audio frequency you use.

Set your country in Settings → General: USA, Canada, Mexico, United Kingdom, Germany or France. The list then has only
what that country allows, and in the bar you see whether the radio is in range now. What is checked is the
signal on the air, all of its width, not the dial: FT8 on 5.357 MHz is fine in the USA, but at 1500 Hz it falls outside the UK's
segment. In the USA, where data, pictures and voice may go also counts.

It is a help, not a licence check: the limits are those of the highest class in each country, power limits are not
checked, and nothing stops you transmitting out of range. EU countries do not share one table (France's 160 m ends at
1850 kHz, Germany's at 2000), so each has its own. `src/shared/bandplan.ts` names the source of each table; another
country is one more entry there. NOAA has proposed closing the US weather-fax stations at the end of 2026, so those may be silent.

## SWR meter

Settings → Radio → **SWR meter** shows the SWR at the top right while the radio transmits. It is read from:

- **Radio control (Hamlib):** the rigctld the radio control uses, if Hamlib can read SWR from your radio.
- **Another rigctld:** a program that answers `l SWR` as rigctld does, at a host and port of its own (default
  `127.0.0.1:4533`). Use this while HRD controls the radio.
- **Radio sharing:** see below. This also shows SWR when HRD or the microphone keyed the radio; the other two only while
  DigiStation transmits.

Above **Warn above SWR** (2.5 at first, 0 for never) the reading turns red and a warning appears once per transmission.
DigiStation goes on transmitting: stopping is up to you. Above **Stop transmitting above SWR** (3 at first, 0 for
never), held for a second, DigiStation halts the transmission itself and puts the radio back to receive. The Tune
window is the exception: there it only warns.

### SWR alarm

Under the SWR meter, **SWR alarm** can also sound an alarm and light a lamp from the warning until the SWR drops below
the limit, the radio is back in receive, or you click the SWR at the top (that silences it until the next
transmission). It does not stop the transmission. Off at first; either or both:

- **Sound on a sound card:** beeps, two-tone or siren, at a volume you set, on the sound card you pick (a speaker you
  hear, not the radio's).
- **Embrava Blynclight on USB:** the colour you pick, steady or flashing; a Blynclight Plus can also play one of its own
  tunes at its own volume. On Linux the light needs a udev rule that lets your user open it (hidraw, vendor `2c0d`).

**Test** in Settings sounds both for 4 seconds with what is on screen, before you save. The light's report layout comes
from the open-source busylight project; tried with a Blynclight Plus on Windows 11.

## Sharing the radio with Ham Radio Deluxe

HRD has no SWR reading to pass on, and a COM port opens only once. With **radio sharing** (Settings → Radio, off by
default) DigiStation opens the CAT port of a Yaesu FTDX10 or FTDX101 and HRD connects to DigiStation:

1. Disconnect HRD from the radio, tick **Share the radio with HRD** and give the CAT port: the **Enhanced** one. The
   Standard one is refused, because RTS can key the radio there. Baud is the radio's CAT RATE (38400).
2. In HRD connect to the radio at `tcp://127.0.0.1:2001` instead of the COM port.

DigiStation's own radio control stays as it is, for example Ham Radio Deluxe on port 7809. Start DigiStation before HRD.

If HRD keyed the radio and then disconnects or says nothing for 15 seconds, the serial link drops and returns, or
DigiStation closes, DigiStation puts the radio back to receive. A transmission keyed at the microphone is left alone.
Ending DigiStation in Task Manager skips this, so set the radio's TX time-out timer too. Only this computer can connect
unless you tick the box for others; there is no password, and whoever connects can key the radio. If you don't always
run HRD, tick **I don't always run HRD** so the transmit screen doesn't warn that HRD is not connected.

The SWR comes from the radio's meter through Hamlib's FTDX10 table and is approximate. Not yet tried on a real radio.
`npx electron scripts/radio-share-test.js` runs it all in the app against a simulated one.

### Serving HRD in Hamlib mode (the HRD bridge)

When DigiStation drives the radio through **Hamlib** (Settings → Radio → Hamlib), rigctld holds the CAT port, so the
radio sharing above cannot also open it. Instead, tick **Serve HRD (and other Yaesu-CAT programs) on a TCP port, through
rigctld** and give a **HRD port** (2001 by default). DigiStation then answers **Yaesu CAT over TCP** on that port and
reaches the radio through rigctld: HRD reads frequency, mode and status and can set frequency and mode, while DigiStation
keeps the serial CAT port. In HRD connect to the radio at `tcp://127.0.0.1:2001` (with your port). Only
programs on this computer can connect. Radio sharing uses port 2001 too: give one of them another port if both are on. Reads
pass straight through rigctld; frequency, mode and PTT writes are translated to rigctld's own commands. It runs while
DigiStation has the radio open (an FT8 or other mode screen started). New in 0.1.44; not yet tried on a real radio.

If HRD has the radio on transmit and disconnects, is replaced by another program or says nothing for 15 seconds, or
DigiStation closes the radio, DigiStation puts the radio back to receive. If the connection to rigctld is lost, it connects
again by itself and puts the radio back to receive first. **Set the radio's TX time-out timer too:** nothing can be sent to
the radio while rigctld is away, or after DigiStation is ended in Task Manager.

`src/main/hamlibbridge.ts` is the bridge, with its own test.

## Choosing the modes in the sidebar

The sidebar lists the modes A to Z. Settings → Modes has two boxes for each mode. Untick the first to hide that mode
from the sidebar and the keyboard screen's mode list; all are shown at first. A hidden mode still works from a macro,
the DX cluster or a saved setting, and the mode in use always stays in the list. Tick **Top** to keep a mode at the
top: those come first, A to Z, then the rest, A to Z, in the sidebar and in the mode list. "Show all" and "Hide all"
set every first box at once.

## Logging

Every QSO goes to `Documents/DigiStation/Logs/digistation.adi`; optionally also to **HRD Logbook** (its QSO
Forwarding, UDP) and **World Radio League** (its Developer API: `api.worldradioleague.com/v1/contacts`, key stored
encrypted where the system offers it).

## DX cluster windows

A **DX cluster** connection opens in a window of its own (for another monitor; it remembers where it was):

- **DXCluster-NG console**: the cluster's own web page, signed in with your call and password.
- **Any cluster (telnet)**: DigiStation's own spot window in the same look, for DXSpider, AR-Cluster, CC Cluster or
  DXCluster-NG, with country and flag (AD1C's `cty.dat`), band and mode, filters, watch list and a terminal.

In both, a spot's frequency tunes the radio (HRD or Hamlib: CW, LSB/USB; FT8/FT4 at the band's usual dial in your *Transmit mode*; PSK and the other keyboard modes in the
radio mode chosen on their screen).
With a DXCluster-NG web address, the telnet window's watch list is kept the same as the one on the cluster, both ways.
`npx electron scripts/cluster-test.js` tests both windows against a real DXCluster-NG (apps/dxcluster-ng in this repo, built)
and a fake rigctld.

## Mail

**✉ Mail** above the connections (or ✉ next to one) opens your mail. It works like Outlook, and needs no connection: reading,
searching, writing, answering and deleting are all done on this computer, and the BBS catches up the next time you connect.

- **Inbox** has the personal mail to you, from all your BBSs. It stays until **you** delete it, also when the BBS has deleted it.
- **Drafts** has what you began to write. Closing the window you write in keeps the message there.
- **Outbox** has what waits to be sent, and what the BBS did not take, with the reason. *Edit* takes a message back.
- **Sent** has your messages once the BBS has confirmed them, and personal mail you sent with another program.
- **Deleted** has what you deleted. *Put back* undoes it. *Delete for good* and *Empty Deleted* can't be undone.
- **Bulletins** has the bulletins you downloaded, and personal mail for other calls you ticked.
- **BBS list** shows what is on the BBS. Tick a message to download it, or make a rule: all bulletins to an address (*TO*), or
  with a word in the *Subject*.

**Sending.** *To* takes a callsign or `CALL@BBS`; several with a comma, up to 20. After **Send…** you choose:
- **Send now** sends it at once. If you are not connected to the BBS, DigiStation connects first, and stays connected.
- **At the next connect** leaves it in the Outbox until you connect the next time.

A message counts as sent only when the BBS says it has it. If the link is lost just then, or the answer is not clear, it stays in
the Outbox as *perhaps sent*: look on the BBS, then choose *Send again* or *It arrived*. DigiStation never sends it twice by itself.
Long lines are split at 79 characters, and letters the BBS's character set does not have become `?`.

**Deleting.** Deleting from the Inbox also deletes the message on the BBS, the next time you connect. Deleting from another folder
only deletes it here. Ctrl or Shift and a click mark several messages, and the Del key deletes them. **Select all** (or Ctrl+A in
the list) marks the whole folder, also what a long list does not show; then press **Delete**. After a
search it marks only what was found. In *Deleted*, **Put back** takes
all the marked ones back.

**Line drawings and accented letters.** Older bulletins often use the DOS code pages 437 or 850, for example for circuit diagrams.
Mail finds the character set by itself. If letters or lines still look wrong, choose another one in the box above the message. For the
terminal, set **Character set** in the connection's settings to CP437 or CP850, then connect again.

**Copying text.** Mark it with the mouse in a terminal, a mail or the BBS list, then Ctrl+C, or right-click and **Copy**. Ctrl+A
after a click in a mail or terminal marks all of that text. Pasting in a terminal puts the text in the line you type in; it is not
sent until you press Enter.

**Send / Receive** sends, deletes and downloads now, and connects first if needed. **On connect** (on unless you switch it off)
does the same each time you connect to that BBS yourself. With it off, only the Outbox and your deletes are done. If you go to the
BBS through a node, press Send / Receive once you are on the BBS. While mail is working you can't type on that connection.

**The mail file.** Everything is in one file, `Mail/DigiStation-Mail.db` in the data folder: copy that file to keep or move your mail,
with DigiStation closed. Once a day DigiStation makes a copy itself (`.bak`). If the file is ever damaged, it is kept under another
name and the copy is used. Mail from before version 0.1.48 is copied in at the first start; the old files stay where they are.

On a phone through *Remote* you can see the lists, but not open, write or delete mail yet. In the web interface all of it works.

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
- **A few parts at a time**, if the BBS does not take them all at once. Both boxes are in the send form, and both are off
  (empty) at first:

  | Box | Turn on | Turn off |
  |---|---|---|
  | *Pause after* | A number, for example `2`: two parts go, then it waits for **Continue**. You can type to the BBS meanwhile | Empty the box, or `0`: no pause |
  | *Send parts* | The parts to send, for example `1-2` or `1,4`; `3-` is part 3 to the last | Empty the box: all parts |

  *Pause after* is remembered with the destination, so look at it before the next file. *Send parts* starts empty each time.
  To send the rest on another day, choose the same file and the same lines per part. **Stop** ends a pause without sending
  the rest, and the terminal says which parts did not go.
- **A file that is too big.** 7PLUS allows 255 parts, so the most one file can have depends on the lines per part: 948,600 bytes with
  60 lines, 8,094,720 with 512. The send form says when a file is over it, and offers:
  - **Use … lines per part**, when more lines are enough. The messages get longer; not every BBS takes long ones.
  - **Zip it, split if needed.** The file is zipped. If the zip is still too big it is cut in files that fit: `photo.zip.001`,
    `photo.zip.002` … *Files to send* sends all of them one after the other, or only one. They stay in `7plus/outgoing`.

  The other station needs all the files in one folder. 7-Zip opens the one that ends in `.001` and takes the rest; without 7-Zip,
  `copy /b photo.zip.001+photo.zip.002 photo.zip` on Windows or `cat photo.zip.* > photo.zip` on Linux makes the zip. Pictures (JPG)
  and videos hardly get smaller in a zip.
- The form also shows how much there is to send and very roughly how long it takes.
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
- Plain HTTP by default (fine on your own LAN or VPN, not on a public Wi-Fi or through a port opened to the internet); give a
  certificate and key for HTTPS.
- In the browser, choosing a file uploads it, and "Show file" downloads it.

## Remote access

Use DigiStation from away, on a phone or in any browser. No VPN, and nothing to change in the router. It is off until you
turn it on.

**At the station, once**
1. Settings → Remote access: tick *Use this DigiStation from away* and Save. The first time, your callsign waits until the
   owner of the introduction server approves it; after that it goes on by itself.
2. Click *Add a phone or computer…* and scan the QR code with the phone's camera. The code works once, for 15 minutes.
3. Tick what phones may do: change the frequency and the mode, and, as a second tick, transmit.
   Without either they only look.

**From away**: open https://remote.na7kr.radio:8443 and tap your station. Tap *Control* to change anything; one device at a
time has it. The station's computer has to be on, with DigiStation running.

**On another computer** sign in with your callsign and the password from the same Settings page. Then somebody has to
allow it: click *Always* at the station, where DigiStation asks, or tap *Allow* on a phone that is connected; or give one of the
backup codes. The password itself is never sent.

**Transmitting** works on the FT8 screen (Enable TX, Call CQ, two taps on a decode to answer it, Log QSO), in the keyboard
modes (typing, TX and RX, the macros), with SSTV pictures from the phone, and in voice. It goes on only while the phone is
there. When nothing is heard from it for 2 seconds, also when it is locked, the station stops transmitting and the phone has
to take control again. *Stop TX* at the top stops at once. The page keeps the phone's screen on while you have control. Tune, Auto,
the TX level, Fox and Hound and Settings stay at the station.

**Voice**: start it on the Voice screen, then tap *Sound* at the top and allow the microphone. You hear what the station
receives, and *Talk* sends your voice from the phone. The FreeDV and M17 tools come with DigiStation for Windows; a Linux
station needs its own.

- **A lost phone**: *Remove* it in Settings → Remote access. It is disconnected at once and can't come back.
- **Five wrong tries** stop new sign-ins for 10 minutes; devices that were let in before still work.
- **"A direct connection is blocked on this network"**: leave *Ask for the microphone* ticked and allow it, or try Wi-Fi or
  another network. The two ends talk directly and nothing is passed on by a server, so a few networks don't work. The
  microphone is turned off again at once, and no sound is sent.
- The introduction server sees your callsign, the two internet addresses and when you connect; not the screens, the
  password or what you do. What happened is in `logs/remote.log` at the station.

## Settings — every page

Open **Settings** (the gear). The pages are in groups on the left; on a phone you pick one from the list at the top.
**Search settings** looks through the names and help of all options, also those folded away or switched off. Options few
people need are folded under **Advanced** and the like, and what depends on a switch shows once it is on. **Save**
writes all pages (a field that needs fixing is brought in sight), **Cancel** none. Passwords and API keys are stored
encrypted where the system offers it. On Linux that needs a keyring (GNOME Keyring or KWallet); without one they are saved as
plain text in `settings.json`, which only your user can read, and the settings say so beside the field. In the web interface Remote access, Web access, the data folder, the paths to jt9
and rigctld and the system time service are managed only from the desktop app on the station.

### Station → General
- **My callsign** — used for AGW and KISS connections, 7PLUS and the digital modes.
- **My grid** — sent with CQ and when calling.
- **Country** — whose band plan applies; the mode screens then offer only the frequencies it allows (see *Usual
  frequencies and your country*).
- **Theme** — Dark, Light or System.
- **Terminal font size** — 10 to 24.
- **Data folder** — where Downloads, 7PLUS parts, mail and logs live (**Change…**, **Open**).
- **Write a log file for every session** — a per-session text log in the data folder.
- **Tell me when a new version is out** — checks packet.na7kr.radio every 6 hours.

### Station → Radio
- **Sound card** — **Radio audio input** and **Radio audio output**: the radio's USB codec or your audio interface;
  transmit audio goes to the output. For all digital modes and for packet through the sound card.
- **Radio control** — how DigiStation reads and sets the radio:
  - **VOX (no CAT)** — the radio keys on the transmit audio; frequency is not read or set.
  - **Radio sharing** — DigiStation talks to a Yaesu radio on its CAT port and lets HRD share it (see *Sharing the radio
    with Ham Radio Deluxe*).
  - **Ham Radio Deluxe** — through HRD Rig Control: **HRD host** and **HRD port** (HRD → Tools → Remote; default 7809).
  - **Hamlib** — through rigctld. Either **Start rigctld for my radio** (**Radio model**, **CAT port**, **Baud**,
    **PTT** = CAT/RTS/DTR, **PTT port** for RTS or DTR, and under Advanced the
    **rigctld program**), or connect to a rigctld already running (**host** and
    **port**, default 4532). **Serve HRD on a TCP port** turns on the HRD bridge (see *Serving HRD in Hamlib mode*).
- **Transmit mode** — Data (DATA-U) or USB, the mode the radio is put in for FT8/FT4 (not for VOX).
- **Split** — None / Fake It / Rig (keeps the transmit tone in the flat part of the passband, like WSJT-X). None at first.
- **Change the radio's frequency when I pick a band**.
- **Radio sharing (Yaesu FTDX10, FTDX101)** — **Share the radio with HRD**: the **CAT port** (the Enhanced one),
  **Baud**, the **Port for HRD** (2001), whether **other computers** may connect, and **I don't always run HRD**.
- **SWR meter** — where to read SWR (Off / Radio control (Hamlib) / Another rigctld, with host and port / Radio
  sharing), **Warn above SWR** and **Stop transmitting above SWR** — see *SWR meter*.
- **SWR alarm** — a sound on a sound card and/or an Embrava Blynclight while the SWR stays high, with **Test**; shown when an SWR source is chosen — see
  *SWR alarm*.

### Station → Clock
Check this computer's clock against an **NTP server** on a schedule (**How often**, every hour at first) and warn on the FT8 screen when it
is a second or more off. **Set the system clock and keep it synced** sets up the operating system's own time service
(Windows Time, or systemd-timesyncd / chrony on Linux) so the clock stays right even with DigiStation closed; the
computer asks for the administrator once. FT8 needs the clock within about a second.

### Digital modes → Modes
Which modes show in the sidebar and the keyboard screen's mode list, and which stay at the **Top** — see *Choosing the
modes in the sidebar*.

### Digital modes → FT8 and WSPR
- **Decode depth** — Fast, Normal or Deep, which is the default (deeper finds weaker signals and costs more CPU).
- **Stop after calls without an answer** — when you call CQ or a station yourself (10 at first); 0 = no limit. An answer
  starts the count again. A Hound also stops after 5 minutes, always.
- **Auto: stop after minutes without an answer** — Auto CQ and Auto Call switch themselves off (60 at first); 0 = no limit.
  The WSPR beacon stops after this time too.
- **WSPR power / WSPR transmit %** — the power reported in your beacon (37 dBm, 5 W, at first), and the share of 2-minute
  periods to beacon in (20 at first).
- **Advanced** — **WSJT-X decoder (jt9)**: path to WSJT-X's `jt9` (`ft8code` must sit beside it); empty = find it. Without
  WSJT-X these modes do not work. **Keep a WAV recording of every slot**: under DigiStation/FT8.

### Digital modes → Decode list
- **Decoded text highlight style** — how CQs and calls to you stand out in the decode list.
- **Colour of ✓ for worked, not confirmed** — the colour of that tick.
- **Show distances in km** — off = miles; shown when a message gives the station's grid.
- **Flash orange for** — which new things flash: a new DXCC country (on at first), US state, US county or WPX prefix.
- **Mark LoTW users**, and **Uploaded in the last (days)** (365 at first, as WSJT-X).
- **Files from the internet** — the country file, LoTW users and US counties: **Download these by themselves** and renew
  monthly (country-files.com, lotw.arrl.org, fcc.gov) or **Download now**. Off = no C, Cty or LoTW tag in the decode
  list. The US county list is ~140 MB of the FCC's public licence list, downloaded the first time you open an FT8 screen
  (DigiStation keeps only each call's county, ~5 MB).

### Digital modes → Mode scanner AI
The AI the mode scanner asks what a saved clip is, only when you click **Ask**: **Off**, **Claude** (Anthropic API), or
an **OpenAI-style chat API** (ChatGPT, Gemini, Ollama, LM Studio) — with the **API address**, **Model** (it must read
pictures) and **API key**. See *Mode scanner*.

### Log and spots → Logging
- **Log completed QSOs without asking** — off = DigiStation asks each time (Auto CQ / Auto Call always log).
- **Clear the DX call and grid after logging**, **Put the dB reports in the comment**.
- **Contest and club stations** — **Operator**: when it isn't the station call; logged as OPERATOR. **Log FT8, FT4 and
  the other WSJT-X modes as RTTY**: some contests want this.
- **Send to a logbook program** — send each logged QSO as ADIF over UDP (HRD Logbook on 2333, N1MM, Log4OM —
  WSJT-X's secondary UDP server): **server name/IP** and **port**. Use only one route into HRD to avoid duplicates.
- **World Radio League** — also log there: an **API key** (Integrations → Developer API) and under Advanced a **logbook
  id**.
- **Worked before: HRD Logbook** — read your HRD logbook every 10 s for worked-before/confirmed: a **SQLite** logbook file
  (found under `%APPDATA%\HRDLLC`) or a **MySQL / MariaDB** server (host, port, database, user, password, table), with
  **Test**. DigiStation only reads it.
- **Worked before: LoTW** — use your LoTW log for worked/confirmed: **user name**, **website password**, and how often to
  check (every 30 minutes at first, 15 at least). The first download is the whole log.

### Log and spots → Reporting
- **PSK Reporter** — send the stations you decode to pskreporter.info (needs your call and grid); under Advanced over
  **TCP**. **Send every station I decode** is its band activity feedback (off = only CQs and gridded messages, as WSJT-X).
- **Other programs (WSJT-X protocol)** — send decodes, status and logged QSOs as WSJT-X does (JTAlert, GridTracker, N1MM):
  **server** (224.0.0.1 for several listeners, or 127.0.0.1), **port** (2237), **multicast TTL**, which outgoing
  **interfaces**, and whether to **accept requests** (reply, halt TX, free text), **notify** on one and **restore** the
  window. Run only one program this way on a port.

### Packet → 7PLUS and YAPP
- **Decode 7PLUS automatically** — pull 7PLUS parts out of the terminal and rebuild the file (see *Auto 7PLUS*).
- **Receive YAPP files automatically** — take files the BBS sends (FBB `YD`) into Downloads.
- **Lines per part** — 138 is the classic ~10 KB default.
- **Text before / after each part** — header and footer around each part (`%O` file name, `%N` part
  file, `%P` part, `%Q` parts, `%C` your call); **Template** fills these for a raw send, a BBS bulletin (`SB … /EX`) or a
  personal message (`SP … /EX`).

### From elsewhere → Web access
Use DigiStation from a browser (phone, tablet, another PC): on/off, **Port** (8073), **listen on all network
interfaces** or this computer only, the **callsign** and **password** to sign in with (stored as a salted hash), and an
optional **HTTPS certificate** and **key**. See *Web interface*.

### From elsewhere → Remote access
Use DigiStation from away through the introduction server (no VPN, nothing to open on the router). See *Remote access*.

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
