# DigiStation technical guide

What each part of the code does, where it is, and what else a change can break. Written for whoever changes the code
(a person or Claude). How to *use* DigiStation is in the [README](../README.md); known faults that wait for a fix are in
[BUGS-FOR-CLAUDE.md](BUGS-FOR-CLAUDE.md).

**Before a change:** find the file in [Every file](#every-file), look at *Used by* and *Tests*, then read
[If you change this, check that](#if-you-change-this-check-that) and the [safety rules](#safety-rules).

Written for version 0.1.52. *Used by* was read from the `import` lines, so it does not show links through IPC, events or
a file that is started as a process or worker. To check a file again: `git grep "/name'" -- src`.

## Contents

1. [The processes](#the-processes)
2. [Source folders and the build](#source-folders-and-the-build)
3. [How the screens talk to the main process](#how-the-screens-talk-to-the-main-process)
4. [How the main jobs work](#how-the-main-jobs-work)
5. [Settings and files on disk](#settings-and-files-on-disk)
6. [Safety rules](#safety-rules)
7. [If you change this, check that](#if-you-change-this-check-that)
8. [Tests](#tests)
9. [Every file](#every-file)
10. [Comments and banners](#comments-and-banners)

## The processes

DigiStation is an Electron app. All state is in the main process; the windows only show it and send commands.

| Process | Code | Job |
|---|---|---|
| Main | `src/main/main.ts`, `core.ts` and what they use | Sessions, modems, radio, logging, settings, web server |
| Main window | `src/renderer/app.ts` | All screens |
| Hidden audio window | `src/renderer/audio.ts` | All sound in and out, and the USB alarm light: the main process has no audio API |
| DX cluster windows | `src/renderer/cluster.ts`, or a DXCluster-NG's own web page | One window for each cluster connection |
| Hidden phone window | `src/renderer/remotelink.ts` | WebRTC connections to phones |
| Mode scanner | `src/main/scanworker.ts` | A process of its own, so a scan does not hold up audio |
| County list | `src/main/countyworker.ts` | A thread that reads the FCC's list |
| Outside programs | `jt9` and WSJT-X's encoders, `rigctld`, the FreeDV, RADE and M17 tools | Started when needed |
| Introduction server | `remote-server/` | Runs on the internet, not in the app: brings a phone and a station together |

## Source folders and the build

| Folder | Compiled to | Module kind |
|---|---|---|
| `src/main`, `src/preload`, `src/test` | `dist/` | CommonJS (`tsconfig.main.json`) |
| `src/renderer` | `dist/web/renderer/` | ES modules (`tsconfig.renderer.json`) |
| `src/shared` | both of the above | Both, so it must not use Node or browser APIs |
| `src/renderer/app.ts` and `web-api.ts` | `dist/web/remote/app.js`, one file | AMD (`tsconfig.remote.json`), sent to phones |

- `npm run build` empties `dist`, runs `scripts/copy-common.js`, the three compilers, then `scripts/copy-static.js`.
- `src/main/common/` is a **copy** of `packages/common/src/sevenplus.ts` and `lzhuf.ts`, made at each build and not in git.
  Change them in `packages/common`; FBB-NG uses them too.
- DigiStation is not an npm workspace of the suite: it has its own `package-lock.json`.
- The installers hold `dist` without `dist/test`, plus `package.json`, `LICENSE` and `CREDITS.md`.

## How the screens talk to the main process

`PacketApi` in `src/shared/types.ts` lists everything a screen can ask. The same screens run in three places:

```
desktop window ── preload.ts ── IPC ── main.ts ───────────────┐
browser ───────── web-api.ts ── WebSocket ── web.ts ──────────┼── core.ts ── engines
phone ─────────── web-api.ts ── WebRTC ── remotelink.ts ── remote.ts (checks) ── web.ts's calls
```

**A new API method** goes in, in this order:

1. `PacketApi` in `shared/types.ts`
2. a method of `Core` in `core.ts`
3. `ipcMain.handle` in `main.ts` and the call in `preload/preload.ts`
4. `renderer/web-api.ts` and the `switch` in `web.ts` (check each argument there: it comes from the network)
5. `remote.ts`, only if phones may use it. What is on none of its lists is refused.

**Events** go the other way. `core.ts` sends these eight to every screen: `session`, `sessions`, `transfer`, `mail`, `ft8`,
`rtty`, `freedv`, `radio`. A new event must be passed on in `main.ts`, in `web.ts` (the list in its constructor) and, for
phones, in `remote.ts`. `settings`, `restore-window`, `ft8-by-hand` and `speech` stay inside the main process.

## How the main jobs work

### A packet session

1. The user opens a connection; `core.ts` makes a `Session` (`session.ts`).
2. The session makes the transport for its kind: telnet, AGW or serial (`transports.ts`), KISS (`kiss.ts` with `ax25.ts`,
   on a TNC or our own modem in `soundmodem.ts`), ARDOP or VARA (`hflinks.ts`), JS8Call (`js8api.ts`), APRS (`aprs.ts`).
3. Data goes through YAPP (`yapp.ts`) if a transfer runs, else through `collector.ts`, which takes 7PLUS parts out.
4. What is left is turned into letters with the connection's character set (`shared/codepage.ts`: Latin-1, CP437, CP850, UTF-8),
   then shown, logged and looked through for a login prompt. What is typed goes out in the same character set.
   Send 7PLUS (`send7plus`) goes the other way: the chosen parts (`shared/partlist.ts`), waiting for `continueSending` after
   every `pauseEvery` parts. The `paused` event shows and hides the bar with Continue; no other file can go meanwhile.
5. The mini BBS (`minibbs.ts`) can borrow the session to send, list, download and delete mail; typing is refused meanwhile.

Every transport has the same few methods and events, so the rest does not know which one it has.

### Receiving sound

`audio.ts` captures the input → IPC → `core.audioIn()` → FT8 (`ft8.ts`), the keyboard modes (`rttyengine.ts`), digital
voice (`freedv.ts`) and, at its own rate, the packet modem. The modems get 12 kHz. FT8, the keyboard modes and digital
voice stop each other, because they share one sound card and radio.

### FT8 and the other WSJT-X modes

`ft8.ts` cuts the audio into UTC periods, writes a WAV and runs WSJT-X's `jt9` on it (WSPR has its own decoder program).
`core.ts` adds country, state, county and worked-before to each decode. `ft8tx.ts` runs the QSO: it picks the next
message, has `txmodes.ts` make the audio, keys the radio and plays it at the right moment. `foxhound.ts` holds the
DXpedition rules. What modes exist, their periods and frequencies is one table in `shared/modes.ts`.

**A clear transmit frequency** (`clearspot.ts`): for each period we did not send in, `ft8.ts` emits `heard` with the sound.
`core.ts` hands it, and later the decodes, to `HeardPeriods`, which forgets everything when dial, mode, period or submode
change. `levelsOf()` turns the sound into dB over the noise near it, with the parts outside the radio's filter marked as
never clear. `pickSpot()` weighs up to four heard periods of each slot, newer ones more, and wants our own slot clear, and
the other one too if possible. `Ft8Tx.clearSpot()` asks it (command `{ a: 'clearSpot' }`) and refuses in a QSO, on the air
and as a Hound; with the option `ft8.auto.clearSpot`, `enable()` calls it when a CQ starts. The result is in
`Ft8TxState.clearSpot`, for the waterfall. The widths in `signalShape()` must follow `txmodes.ts`.

### The waterfall

`spectrumRow()` in `ft8.ts` makes a row for both engines: 1093 FFT bins of 2.93 Hz, a byte each, (dB over the row's noise floor
+ 20) × 4. It goes to the screens as a `spectrum` event in base64, about 5 a second; remote access may leave rows out. The scale is
in `shared/waterfall.ts`, with all the sums: which frequency is where, gain and zero, flattening, palettes, and reading WSJT-X's
files. `renderer/waterfall.ts` draws, for the FT8 and the keyboard screen. It keeps the rows, not only the picture, so that any
change (palette, range, size, another screen) draws the past again in the screen's own pixels. **Everything over the waterfall
goes through its `place(element, hz, width)`**, which moves or hides it when the range changes; do not work out a `left` yourself.
The decoders do not use these rows.

### Keyboard modes

`rttyengine.ts` runs all of them. Each modem file has a modulator (text to audio) and a demodulator (audio to text), and
knows nothing of radio or screen. While sending, the engine makes only about 0.8 s of audio ahead, so Stop acts soon.
**A new mode** needs its modem file, its place in `rttyengine.ts`, its limits in `core.rttySet`, its settings in
`shared/types.ts` (with its place in `MODE_FAMILIES`), its width in `signal.ts`, its row in `rttyview.ts`, its entry in
`shared/bandplan.ts`, and `KEYBOARD_KEYS` in `remote.ts` if a phone may set it.

### The radio

`rig.ts` gives every kind of radio control the same interface (`Rig`). `core.openRig()` opens the one that is set and wraps
its `ptt`, so the SWR meter (`swr.ts`) follows every keying. `core.closeRig()` unkeys first, then closes.
`swr.ts` and `catshare.ts` also give every ALC reading ('alc'), from which `autoalc.ts` sets the transmit level. The level is in
the audio window's gain for sound that is played whole (FT8, Tune), and in the samples for the keyboard modes and voice. A radio lost while
keyed sets `unkeyDue`: `reopenLater()` opens it again until it takes the unkeying. Without a keying it does so only for the
HRD bridge, while a mode is running.

- **Moving the dial**: every change made by DigiStation goes through `movedTo()` or sets `sentTo`. For `DIAL_SETTLE_MS` after it
  the poll ignores any other answer, because radios give the old frequency for a moment. Later on the radio is right.
- **Split** (`splitPlan()` in `ft8tx.ts`): the tone goes to 1500 Hz and the VFO is moved by the difference. `apply` tells whether
  the radio did it; if not, the user's own tone must be sent. `splitBack()` puts it back, also after a lost radio is open again.
- **Radio sharing** (`catshare.ts`): DigiStation owns the CAT port and lets Ham Radio Deluxe in over TCP.
- **HRD bridge** (`hamlibbridge.ts`): the same idea when Hamlib's `rigctld` owns the port. A missing answer means a new
  connection to `rigctld` (`rcRenew`), because a late one would be taken for the next command's.

### Mail, spots and logging

- **Mail**: `minibbs.ts` talks to the BBS, `maillist.ts` reads its answers and decides what is wanted, `mailfile.ts` keeps it all
  in one SQLite file (`node:sqlite`). FBB-NG sends compressed (`lzhuf.ts`). One run does: Outbox, kills, listing, download.
  - **Tables**: `messages` (all folders; `was` is the folder it was deleted from, `state` is for the Outbox), `copies` (which number a
    message has on which BBS; `kill` = to be killed there; `msg` NULL = deleted here for good, so not fetched again), `bbs` (each
    BBS's list, rules and ticks as JSON) and `meta` (which old files were copied in).
  - **Character set**: a downloaded message is kept as its bytes came, one character per byte. The Mail window turns them into
    letters when it shows the message (`guessCharset()`, or what the user chose there); never store the result. Drafts and the
    Outbox hold real letters. Subjects are not converted.
  - **Deleting**: from the Inbox sets `kill`. The next connect sends `K n` for each, also without "On connect". `kill` is
    cleared only when `killAnswer()` understood the BBS's answer, so a node prompt or a lost link loses nothing. Bulletins, sent
    mail and other people's mail are never killed. If a number belongs to another message now (the BBS counts from 1 again),
    `merge()` forgets the old copy.
  - **Sending**: `SP call`, title, text, `/EX`. States: `queued` → `sending` → folder Sent, or `failed` (the BBS said no), or
    `unsure` (the link or the app ended after the text went out, or `sendAnswer()` did not understand). Only `queued` goes out by itself.
    **Keep it so: it is what stops a message from being sent twice.** `wireLines()` puts a dot before a line that would end the message.
  - **On connect**: unset means yes, but only if the greeting has a BBS's SID (`isBbsGreeting()`): a node or shell gets no `L`.
  - **The same message twice** (two connections to one BBS, or sent here and then listed) is found by its BID, or by address and
    subject, and stored once.
  - **A damaged file** is renamed, never overwritten, and the daily `.bak` takes its place. A file another program holds is left alone.
- **DX cluster**: `clusterwin.ts` opens the window; `nativecluster.ts` holds the link and watch list; `dxc/` reads spots
  and looks up countries. A click on a spot goes through `tune.ts` to the radio.
- **Logging**: `core.ts` writes the ADIF log, then sends the contact on: HRD Logbook over UDP (`adif.ts`), World Radio League
  (`wrl.ts`), other programs (`wsjtxudp.ts`). `b4index.ts` keeps worked-before from this log, LoTW and HRD.

### Remote access

A phone and the station both connect to the introduction server, which passes on their connection details. After that they
talk directly. `remoteauth.ts` checks password, device pass or code at the station. `remote.ts` checks **every** request:

| List in `remote.ts` | Who may |
|---|---|
| `LOOK_ONLY` | Every phone that is let in |
| `CONTROL` | The one phone in control, while the station is not transmitting |
| `STOP` | The phone in control, always |
| Transmitting | The phone in control, if Settings allows it |

## Settings and files on disk

`settings.json` is in Electron's user-data folder. `settings.ts` is the only file that reads or writes it. A new setting
needs its type in `shared/types.ts` and a default in `settings.ts` (or it is optional). A new secret also has to be in `openSecrets` and
`sealSecrets` there: Electron's calls for them must be waited for, so they are decrypted at the start and encrypted before a save. Secrets are stored encrypted where the
system offers it (`secretsEncrypted`; not on Linux without a keyring, and the screens then say so with `keptHow`), and are never sent to a window. Window places and imported palettes are written by their own calls
(`setWindowBounds`, `setPalettes`); `saveSettings` keeps the stored ones, because a screen's copy may be old. How the waterfall is
shown is not in this file: each device keeps it (`localStorage`, `digistation-waterfall-ft8` and `-keyboard`). `web-settings-guard.ts` keeps the web interface from changing paths and
certificates.

In the Settings window (`settingsview.ts`) an option is one `row` in a `section` of its page: name, control, short help. Put it
in `more` if few people need it, in `when` if it only matters with another one on; the search finds it by itself. Read it back in
the `submit` handler, add it to the list in `scripts/settings-test.js`, and describe it in the README's page of that name.

The data folder (Documents/DigiStation unless changed; `dirs` in `settings.ts`):

| Folder | Holds | Written by |
|---|---|---|
| `Logs` | Session logs, `digistation.adi`, `remote.log` | `session.ts`, `core.ts`, `remote.ts` |
| `Mail` | `DigiStation-Mail.db` (all mail) and its daily copy `.bak`; JSON and text files are from before 0.1.48 and only read | `mailfile.ts` |
| `7plus/incoming`, `7plus/outgoing` | 7PLUS parts and reports | `collector.ts`, `core.ts` |
| `Downloads` | Finished files | `collector.ts`, `yapp.ts` |
| `FT8` | Saved recordings | `ft8.ts` |
| `SSTV`, `WEFAX`, `Scan clips` | Pictures and recordings | `core.ts`, `scanclip.ts` |
| `Data` | Country file, LoTW users, county list | `datafiles.ts` |

## Safety rules

These keep a transmitter from staying on, or a stranger from using it. Do not weaken them.

1. **Unkey first, then close.** `closeRig()` and `ft8Stop()` rely on that order.
2. **Closing DigiStation must unkey.** `main.ts` waits up to 3 s for radio sharing to unkey, and ends the app after 8 s at most.
3. **HRD lost while it transmits**: `catshare.ts` (radio sharing) and `hamlibbridge.ts` (Hamlib) put the radio back to
   receive (`toReceive`). **The radio itself lost while keyed**: `core.reopenLater()` connects again and unkeys it.
4. **A phone lost while it transmits**: `remote.ts` stops after 2 s without a sign of life (`TX_LOST_MS`).
5. **SWR over the stop limit** halts every mode (`swr.ts`, and its handler in `core.ts`). Only Tune's carrier is let
   through with a warning (`setTuning`); it must always be switched back when Tune ends. So nothing may transmit on top of
   that carrier: `endTune()` in `core.ts` ends it first, and `carrier()` holds FT8's calls. Halt TX and Stop TX end it too.
6. **FT8's two limits** (`limitReached()` in `ft8tx.ts`) end calling: by hand after a number of calls without an answer (10 by
   default), Auto and the WSPR beacon after a time (60 minutes). Only an answer starts Auto's time again, never another station to call.
7. **Auto ALC** (`autoalc.ts`) only sets the level. It never keys the radio, acts only while DigiStation itself transmits, does
   nothing without a fresh reading, and without having seen the ALC lift goes up by 3 dB at most.
8. **What a phone may do is a list of what is allowed**, never of what is forbidden.
9. **Text from the air, a cluster or a BBS** goes on the screen as text, never as HTML (`h()` in `ui.ts` and `cluster.ts`).
10. **File names from outside** (YAPP, 7PLUS, uploads, picture ids) must not lead out of their folder.
11. **Passwords and keys** do not go into logs, events or a window.

## If you change this, check that

| You change | It can break | Run at least |
|---|---|---|
| `shared/types.ts` | Everything; a changed setting also needs old `settings.json` files to load | the whole `npm test` |
| `core.ts` | Every screen, the web interface and phones | the whole `npm test`, `scripts/smoke.js` |
| `rig.ts`, or PTT in `core.ts` | Every mode that transmits, tuning from spots, the HRD bridge, the SWR meter | `ft8tx`, `split`, `webfixes`, `tune`, `tunecarrier`, `catshare`, `swr`, `hamlibbridge`, `scripts/band-test.js`, `scripts/usb-mode-test.js` |
| `catshare.ts`, `hamlibbridge.ts` | HRD, and unkeying the radio | `catshare`, `hamlibbridge`, `scripts/radio-share-test.js`, `scripts/tune-lost-test.js` |
| `swr.ts` | The high-SWR stop, the alarm and Auto ALC's readings | `swr`, `alarm`, `scripts/swr-alarm-test.js`, `scripts/auto-alc-test.js` |
| `autoalc.ts`, or how `core.ts` plays, streams or sets the level | The transmit level in every mode: it must be applied live, and once | `autoalc`, `scripts/auto-alc-test.js` |
| `rttyengine.ts` | All keyboard modes, pictures, RSID | every modem's test, `scripts/rtty-test.js` and one more mode |
| `mfskcore.ts` | THOR, MFSK and PSK | `thor`, `mfsk`, `psk` |
| `rsid.ts` | Finding the mode; SSTV and the scanner use it too | `rsid`, `sstv`, `scanner` |
| Any modem | The scanner reads several modems' tables | the modem's test and `scanner` |
| `ft8.ts`, `txmodes.ts`, `shared/modes.ts` | All WSJT-X modes, the frequency lists, finding a clear spot | `ft8`, `modes`, `txmodes`, `ft8tx`, `bandplan`, `clearspot` |
| `ft8tx.ts` | The QSO sequence, Fox and Hound, transmitting from a phone | `ft8tx`, `split`, `foxhound`, `remotetx`, `clearspot` |
| `clearspot.ts` | The Find clear button, and where a CQ starts with that option on | `clearspot`, `scripts/clear-spot-test.js` |
| `transports.ts` | Every kind of connection; radio sharing loads the serial port from it | `hflinks`, `js8api`, `catshare`, `scripts/smoke.js` |
| `ax25.ts` | Packet, APRS, the sound card modem, the scanner's packet detector | `ax25`, `ax25-retries`, `aprs`, `fec`, `soundmodem`, `scanner` |
| `soundmodem.ts` | Packet and APRS; its `Decimator` also feeds FT8 and the keyboard modes | `soundmodem`, `fec`, `aprs` |
| `collector.ts`, `sevenplus.ts` | 7PLUS from the terminal **and** from mail | `sevenplus`, `mail`, `scripts/compat-7plus.sh` |
| `mailfile.ts`, `maillist.ts`, `minibbs.ts`, `mailtext.ts` | The user's only copy of the mail; what is downloaded, **sent**, and **killed on the BBS** | `mail`, `mailfile`, `scripts/mail-test.js` |
| `codepage.ts` | Text shown and sent in the terminal and in mail | `codepage`, `sessiontext`, `mail`, `mailfile`, `scripts/codepage-test.js` |
| `session.ts` | Terminal, login, YAPP and the mini BBS | `sessiontext`, `codepage`, `sendparts`, `mail`, `yapp`, `scripts/smoke.js` |
| `adif.ts` | The log, HRD, World Radio League, UDP, worked before | `adif`, `reporting`, `wrl`, `lotwlog` |
| `country.ts`, `dxc/` | Flags, wanted countries, cluster filters | `country`, `dxc`, `countryfilter`, `county` |
| `web.ts` | The browser **and** phones, which use its calls | `remote`, `webfixes`, `scripts/web-layout-test.js` |
| `remote.ts`, `remoteauth.ts`, `remotelink.ts` | Who may do what from away. `remote-server/phone.html` speaks the same messages, and phones may still have the old page | `remote`, `remoteauth`, `remotetx`, `scripts/remote-*-test.js` |
| `remote-server/` | Stations of every version that are connected to it | `scripts/remote-server-test.js` and the other `remote-*` ones |
| A preload file | Its window: `audio.ts` and `cluster.ts` each keep their own copy of the types | start that window |
| `settingsview.ts`, `setRow` and the others in `ui.ts` | Every option; texts all over the app say "Settings → page" | `scripts/settings-test.js`, `scripts/web-layout-test.js`; a renamed page or option: search `src`, `remote-server`, `scripts` and the README for it |
| `styles.css` | Light and dark theme are switched by replacing its `@media (prefers-color-scheme: …)` text | `webfixes`, `scripts/web-layout-test.js` |
| `shared/waterfall.ts`, `renderer/waterfall.ts`, `spectrumRow()` | Both waterfalls: clicks, markers, station and scanner names must agree on the frequency | `waterfall`, `ft8`, `scripts/waterfall-test.js` |
| `shared/bandplan.ts` | The frequency bar and the range check on every mode screen | `bandplan`, `scripts/freqbar-test.js`, `scripts/band-test.js` |

## Tests

- `npm test` builds, then runs `src/test/*.test.ts` with Node's own test runner. No radio or sound card is needed. Some
  tests are left out when WSJT-X, the voice programs or a built FBB-NG are not there.
- One test file: `npm run build`, then `node --test dist/test/psk.test.js`.
- `scripts/*-test.js` start the real app with made-up sound, radio and servers. Run them with
  `npx electron scripts/<name>.js`, or `node` where the file's banner says so. They are not part of `npm test`.

## Every file

*Used by* names files in `src/main` unless it says otherwise; names ending in `view`, `app`, `freqbar`, `txbar` and `ui`
are screens in `src/renderer`.

### Main process – Start and settings

| File | What it does | Used by | Tests |
|---|---|---|---|
| [main/main.ts](../src/main/main.ts) | Starts the Electron app: windows, menus, IPC handlers and the hidden audio window. | – | – |
| [main/core.ts](../src/main/core.ts) | The heart of the main process: owns every engine and is the one API behind window, web and phone. | `main`, `remote`, `web` | `remotetx.test`, `tunecarrier.test` |
| [main/settings.ts](../src/main/settings.ts) | Reads, checks and writes settings.json, with the defaults and the encrypted secrets. | `clusterwin`, `core`, `main`, `nativecluster`, `remote`, `session`, `web` | `remotetx.test`, `web-signin.test`, `tunecarrier.test` |
| [main/paths.ts](../src/main/paths.ts) | Which files a window or a browser may name. | `main`, `web` | `paths.test` |
| [main/settings-load.ts](../src/main/settings-load.ts) | Parses settings.json over the defaults and says whether it was damaged. | `settings` | `settings-load.test` |
| [main/safefile.ts](../src/main/safefile.ts) | Saves a file in one step, also when a virus scanner holds it. | `nativecluster`, `remoteauth`, `settings` | `safefile.test` |
| [main/migrate.ts](../src/main/migrate.ts) | Takes over the settings of the program's former name. | `core`, `main` | – |
| [main/update.ts](../src/main/update.ts) | Looks whether a newer version is out, and only says so. | `core`, `main`, `web` | – |
| [main/links.ts](../src/main/links.ts) | Opens web links, also on a computer with no browser. | `clusterwin`, `main` | – |
| [main/textmenu.ts](../src/main/textmenu.ts) | The right-click menu for text: Cut, Copy, Paste and Select all. | `main` | – |
| [main/clock.ts](../src/main/clock.ts) | Checks the computer's clock over NTP and sets up the system's time service. | `core` | `clock.test` |
| [main/datafiles.ts](../src/main/datafiles.ts) | Downloads and checks the country file, the LoTW user list and the county list. | `core` | `datafiles.test` |

### Main process – Packet and terminal

| File | What it does | Used by | Tests |
|---|---|---|---|
| [main/session.ts](../src/main/session.ts) | One terminal tab: connection, login, text, 7PLUS, YAPP and log file. | `core`, `minibbs` | `codepage.test`, `mail.test`, `sendparts.test`, `sessiontext.test` |
| [main/transports.ts](../src/main/transports.ts) | The connections themselves: telnet, AGW and serial TNC. | `catshare`, `core`, `hflinks`, `js8api`, `kiss`, `session` | – |
| [main/kiss.ts](../src/main/kiss.ts) | KISS connections, with one port shared by the sessions that use it. | `core`, `session` | `aprs.test`, `soundmodem.test` |
| [main/ax25.ts](../src/main/ax25.ts) | AX.25 frames, the connected-mode link and KISS framing. | `aprs`, `kiss`, `scandetect` | `aprs.test`, `ax25-retries.test`, `ax25.test`, `fec.test`, `scanner.test`, `soundmodem.test` |
| [main/soundmodem.ts](../src/main/soundmodem.ts) | A packet modem on the sound card: 1200, 300 and 9600 baud. | `core`, `kiss` | `aprs.test`, `fec.test`, `soundmodem.test` |
| [main/fec.ts](../src/main/fec.ts) | Error correction for packet frames: FX.25 and IL2P. | `soundmodem` | `fec.test` |
| [main/hflinks.ts](../src/main/hflinks.ts) | ARDOP and VARA connections. | `session` | `hflinks.test` |
| [main/js8api.ts](../src/main/js8api.ts) | JS8 messages through JS8Call. | `session` | `js8api.test` |
| [main/aprs.ts](../src/main/aprs.ts) | APRS: decodes packets, and sends messages and beacons. | `kiss` | `aprs.test` |
| [main/yapp.ts](../src/main/yapp.ts) | YAPP file transfer, both ways. | `session` | `yapp-repeat.test`, `yapp-size.test`, `yapp.test` |
| [main/collector.ts](../src/main/collector.ts) | Picks 7PLUS parts out of a connection's text. | `core`, `minibbs`, `session` | `mail.test`, `sevenplus.test` |
| [main/sevenplus.ts](../src/main/sevenplus.ts) | 7PLUS files: joining parts, error reports and corrections. | `collector`, `core`, `session` | `mail.test`, `sevenplus.test` |
| [main/pack7plus.ts](../src/main/pack7plus.ts) | Zips a file that is too big for 7PLUS, and splits the zip when it still is. | `core` | `pack7plus.test` |
| [main/codec7plus.ts](../src/main/codec7plus.ts) | Hands on the shared 7PLUS codec (packages/common). | `sevenplus` | – |
| [main/lzhuf.ts](../src/main/lzhuf.ts) | Hands on the shared LZHUF compression (packages/common). | `minibbs` | `mail.test` |

### Main process – Mail

| File | What it does | Used by | Tests |
|---|---|---|---|
| [main/minibbs.ts](../src/main/minibbs.ts) | Sends, lists, downloads and deletes mail on a connected BBS. | `core` | `mail.test` |
| [main/maillist.ts](../src/main/maillist.ts) | Reads the BBS's answers and lists, and decides what is downloaded. | `core`, `minibbs` | `mail.test` |
| [main/mailfile.ts](../src/main/mailfile.ts) | The mail file: every folder, message and BBS list in one SQLite file. | `core`, `minibbs` | `mailfile.test`, `mail.test` |

### Main process – DX cluster

| File | What it does | Used by | Tests |
|---|---|---|---|
| [main/clusterwin.ts](../src/main/clusterwin.ts) | The DX cluster windows. | `main`, `nativecluster` | – |
| [main/nativecluster.ts](../src/main/nativecluster.ts) | The telnet link, spots and watch list behind DigiStation's own cluster window. | `main` | – |
| [main/tune.ts](../src/main/tune.ts) | Works out the dial and mode for a spot. | `core` | `tune.test` |
| [main/country.ts](../src/main/country.ts) | Finds the country and flag of a call. | `b4index`, `core` | `country.test`, `county.test`, `datafiles.test`, `hrdlog.test` |
| [main/dxc/bands.ts](../src/main/dxc/bands.ts) | The bands and their mode segments, to label spots. | `dxc/mode`, `dxc/spots` | – |
| [main/dxc/flags.ts](../src/main/dxc/flags.ts) | Which flag belongs to which country. | `country`, `dxc/spots` | – |
| [main/dxc/mode.ts](../src/main/dxc/mode.ts) | The mode of a spot. | `dxc/spots` | – |
| [main/dxc/prefix.ts](../src/main/dxc/prefix.ts) | Looks up a call in cty.dat. | `country`, `datafiles`, `dxc/spots` | – |
| [main/dxc/spots.ts](../src/main/dxc/spots.ts) | Reads spots out of a cluster's text and matches the watch list. | `country`, `datafiles`, `nativecluster` | `countryfilter.test`, `dxc.test` |

### Main process – FT8 and WSJT-X modes

| File | What it does | Used by | Tests |
|---|---|---|---|
| [main/ft8.ts](../src/main/ft8.ts) | Receives the WSJT-X modes: cuts audio into periods and runs WSJT-X's decoder. | `clearspot`, `core`, `rttyengine`, `scanclip` | `clearspot.test`, `foxhound.test`, `ft8.test`, `ft8tx.test`, `modes.test`, `txmodes.test` |
| [main/ft8tx.ts](../src/main/ft8tx.ts) | Transmits them: messages, QSO sequence, timing and keying. | `core`, `jtty` | `clearspot.test`, `foxhound.test`, `ft8tx.test`, `remotetx.test`, `scanner.test`, `split.test` |
| [main/clearspot.ts](../src/main/clearspot.ts) | Finds a clear spot in the passband to transmit on. | `core`, `ft8tx` | `clearspot.test` |
| [main/txmodes.ts](../src/main/txmodes.ts) | Makes the transmit audio for the WSJT-X modes. | `clearspot`, `ft8tx` | `scanner.test`, `txmodes.test` |
| [main/foxhound.ts](../src/main/foxhound.ts) | FT8 DXpedition mode (Fox and Hound). | `ft8tx` | `clearspot.test`, `foxhound.test` |
| [main/wspr.ts](../src/main/wspr.ts) | Encodes WSPR. | `txmodes` | `modes.test` |
| [main/ldpc174.ts](../src/main/ldpc174.ts) | The LDPC table FT8 and FT4 need. | `txmodes` | – |

### Main process – Logging and reporting

| File | What it does | Used by | Tests |
|---|---|---|---|
| [main/adif.ts](../src/main/adif.ts) | Writes contacts as ADIF and sends them to a logbook. | `core`, `lotwlog`, `pskreporter`, `wrl`, `wsjtxudp` | `adif.test`, `reporting.test` |
| [main/wrl.ts](../src/main/wrl.ts) | Logs contacts to World Radio League. | `core` | `wrl.test` |
| [main/hrdlog.ts](../src/main/hrdlog.ts) | Reads HRD Logbook's database (read only). | `core` | `hrdlog.test` |
| [main/lotwlog.ts](../src/main/lotwlog.ts) | Downloads the user's own LoTW log. | `b4index`, `core`, `hrdlog` | `county.test`, `lotwlog.test` |
| [main/b4index.ts](../src/main/b4index.ts) | Looks up fast what was worked before and confirmed. | `core` | `county.test`, `hrdlog.test` |
| [main/county.ts](../src/main/county.ts) | Finds the US county of a call. | `b4index`, `country`, `countyworker`, `datafiles` | `county.test` |
| [main/countyworker.ts](../src/main/countyworker.ts) | Makes the county list in a thread of its own. | – | – |
| [main/pskreporter.ts](../src/main/pskreporter.ts) | Sends the stations heard to PSK Reporter. | `core`, `country` | `foxhound.test`, `reporting.test` |
| [main/wsjtxudp.ts](../src/main/wsjtxudp.ts) | Talks with other programs over WSJT-X's UDP protocol. | `core` | `reporting.test` |

### Main process – Keyboard modes

| File | What it does | Used by | Tests |
|---|---|---|---|
| [main/rttyengine.ts](../src/main/rttyengine.ts) | Runs every keyboard mode: receive, transmit, waterfall and keying. | `core`, `signal` | `bandplan.test`, `cw.test`, `dominoex.test`, `fsq.test`, `hell.test`, `ifkp.test` and 12 more |
| [main/rtty.ts](../src/main/rtty.ts) | RTTY modem. | `core`, `rttyengine` | `rtty.test`, `scanner.test` |
| [main/psk.ts](../src/main/psk.ts) | PSK modem, all its variants. | `core`, `rttyengine`, `scanner`, `signal` | `psk.test`, `scanner.test` |
| [main/olivia.ts](../src/main/olivia.ts) | Olivia and Contestia modem. | `core`, `rttyengine`, `scanner`, `signal` | `olivia.test`, `scanner.test` |
| [main/jtty.ts](../src/main/jtty.ts) | JTTY modem. | `rttyengine` | `jtty.test` |
| [main/cw.ts](../src/main/cw.ts) | CW modem. | `core`, `rttyengine` | `cw.test`, `scanner.test` |
| [main/thor.ts](../src/main/thor.ts) | THOR modem. | `core`, `rttyengine`, `scanner` | `scanner.test`, `thor.test` |
| [main/dominoex.ts](../src/main/dominoex.ts) | DominoEX modem. | `core`, `rttyengine`, `scanner` | `dominoex.test`, `scanner.test` |
| [main/mfsk.ts](../src/main/mfsk.ts) | MFSK modem. | `core`, `rttyengine`, `scanner` | `mfsk.test`, `scanner.test` |
| [main/mfskcore.ts](../src/main/mfskcore.ts) | What THOR, MFSK and others share: varicode, error correction, interleaver. | `mfsk`, `psk`, `thor` | `mfsk.test`, `psk.test`, `thor.test` |
| [main/mt63.ts](../src/main/mt63.ts) | MT63 modem. | `core`, `rttyengine`, `scanner`, `signal` | `mt63.test`, `scanner.test` |
| [main/throb.ts](../src/main/throb.ts) | Throb and ThrobX modem. | `core`, `rttyengine`, `scanner` | `throb.test` |
| [main/fsq.ts](../src/main/fsq.ts) | FSQ modem. | `core`, `rttyengine`, `scanner` | `fsq.test`, `scanner.test` |
| [main/ifkp.ts](../src/main/ifkp.ts) | IFKP modem. | `core`, `rttyengine`, `scanner` | `ifkp.test`, `scanner.test` |
| [main/hell.ts](../src/main/hell.ts) | Feld Hell modem and its variants. | `core`, `rttyengine`, `scanhell`, `scanner` | `hell.test`, `scanner.test` |
| [main/navtex.ts](../src/main/navtex.ts) | NAVTEX and SITOR-B receiver. | `core`, `rttyengine`, `scandetect` | `navtex.test`, `scanner.test` |
| [main/wefax.ts](../src/main/wefax.ts) | Weather fax receiver. | `core`, `rttyengine`, `scanclip`, `scanner` | `scanner.test`, `wefax.test` |
| [main/sstv.ts](../src/main/sstv.ts) | SSTV modem. | `core`, `rttyengine`, `scanner` | `scanner.test`, `sstv.test` |
| [main/sstvfiles.ts](../src/main/sstvfiles.ts) | The saved SSTV pictures: names and list. | `core` | `sstvfiles.test` |
| [main/signal.ts](../src/main/signal.ts) | Where the keyboard screen's signal lies in the audio. | `core` | `bandplan.test` |
| [main/rsid.ts](../src/main/rsid.ts) | RSID: names the mode at the start of a transmission. | `rttyengine`, `scanner`, `sstv` | `rsid.test` |

### Main process – Mode scanner

| File | What it does | Used by | Tests |
|---|---|---|---|
| [main/scanner.ts](../src/main/scanner.ts) | Names signals by their shape. | `main`, `rttyengine`, `scanworker` | `scanner.test` |
| [main/scandetect.ts](../src/main/scandetect.ts) | Exact detectors for packet, FT8 and FT4. | `fec`, `scanner`, `soundmodem` | `scanner.test`, `soundmodem.test` |
| [main/scanhell.ts](../src/main/scanhell.ts) | Tells the Hell modes apart by their letters. | `scanner` | `scanner.test` |
| [main/scanworker.ts](../src/main/scanworker.ts) | Runs the scanner in a process of its own. | – | – |
| [main/scanclip.ts](../src/main/scanclip.ts) | Saves and lists recordings of signals. | `core` | `scanclip.test` |
| [main/scanai.ts](../src/main/scanai.ts) | Asks an AI what a recording is, when the user clicks Ask. | `core`, `scanclaude` | `scanclip.test` |
| [main/scanclaude.ts](../src/main/scanclaude.ts) | Sends that question to Claude. | `core` | `scanclip.test` |

### Main process – Digital voice

| File | What it does | Used by | Tests |
|---|---|---|---|
| [main/freedv.ts](../src/main/freedv.ts) | FreeDV, RADE and M17 through outside programs. | `core` | `freedv.test` |

### Main process – Radio

| File | What it does | Used by | Tests |
|---|---|---|---|
| [main/rig.ts](../src/main/rig.ts) | Radio control: Ham Radio Deluxe, Hamlib, radio sharing or VOX. | `core`, `ft8tx`, `hamlibbridge`, `tune` | `catshare.test`, `ft8tx.test`, `split.test`, `tune.test`, `webfixes.test` |
| [main/catshare.ts](../src/main/catshare.ts) | Radio sharing: DigiStation and Ham Radio Deluxe on one CAT port. | `core` | `catshare.test` |
| [main/hamlibbridge.ts](../src/main/hamlibbridge.ts) | Lets Ham Radio Deluxe reach a radio that Hamlib controls. | `core` | `hamlibbridge.test` |
| [main/swr.ts](../src/main/swr.ts) | Reads the SWR and stops transmitting when it is too high. | `core` | `swr.test`, `tunecarrier.test` |
| [main/autoalc.ts](../src/main/autoalc.ts) | Auto ALC: sets the transmit level so that the radio's ALC barely lifts. | `core` | `autoalc.test` |
| [main/alarm.ts](../src/main/alarm.ts) | The SWR alarm: sound and light. | `core` | `alarm.test` |

### Main process – Web and remote access

| File | What it does | Used by | Tests |
|---|---|---|---|
| [main/web.ts](../src/main/web.ts) | The web interface: sign-in, pages, files and the API over a WebSocket. | `main`, `remote` | `web-signin.test`, `apinames.test` |
| [main/web-settings-guard.ts](../src/main/web-settings-guard.ts) | Says which changes of the web interface's settings may not come from the web. | `web` | `web-settings-guard.test` |
| [main/http-cookie.ts](../src/main/http-cookie.ts) | Reads a cookie. | `web` | `http-cookie.test` |
| [main/remote.ts](../src/main/remote.ts) | Remote access: phones, what they may do, and stopping when one is lost. | `main` | `remote.test`, `remotetx.test` |
| [main/remoteauth.ts](../src/main/remoteauth.ts) | Who may connect from away: password, devices and codes. | `remote`, `settings` | `remoteauth.test` |

### Preload – Bridge between windows and main process

| File | What it does |
|---|---|
| [src/preload/preload.ts](../src/preload/preload.ts) | Gives the main window its API (window.packet). |
| [src/preload/audio-preload.ts](../src/preload/audio-preload.ts) | Gives the hidden audio window its API. |
| [src/preload/cluster-preload.ts](../src/preload/cluster-preload.ts) | Gives a DXCluster-NG page the one thing it may do: tune the radio. |
| [src/preload/cluster-native-preload.ts](../src/preload/cluster-native-preload.ts) | Gives DigiStation's own cluster window its API. |
| [src/preload/remote-preload.ts](../src/preload/remote-preload.ts) | Gives the window with the phone connections its API. |

### User interface – Main window

| File | What it does | Used by | Tests |
|---|---|---|---|
| [renderer/index.html](../src/renderer/index.html) | The main window's page, also used by the web interface. | – | – |
| [renderer/styles.css](../src/renderer/styles.css) | The look of every screen, light and dark. | – | – |
| [renderer/app.ts](../src/renderer/app.ts) | The main window: sidebar, terminals and dialogs. | – | – |
| [renderer/settingsview.ts](../src/renderer/settingsview.ts) | The Settings window. | `app` | – |
| [renderer/ui.ts](../src/renderer/ui.ts) | Small helpers to build the screens. | `app`, `freedvview`, `freqbar`, `ft8view`, `mailview`, `remoteview`, `rttyview`, `settingsview`, `txbar`, `autoalcbox`, `waterfall` | – |
| [renderer/web-api.ts](../src/renderer/web-api.ts) | The same API as the preload's, for a browser or phone. | – | – |
| [renderer/sw.js](../src/renderer/sw.js) | Service worker for the web interface as a phone app. | – | – |

### User interface – Mode screens

| File | What it does | Used by | Tests |
|---|---|---|---|
| [renderer/ft8view.ts](../src/renderer/ft8view.ts) | The FT8 screen, for all WSJT-X modes. | `app` | – |
| [renderer/rttyview.ts](../src/renderer/rttyview.ts) | The keyboard screen, for all keyboard modes. | `app` | – |
| [renderer/waterfall.ts](../src/renderer/waterfall.ts) | The waterfall, for the FT8 and the keyboard screens. | `ft8view`, `rttyview` | – |
| [renderer/freedvview.ts](../src/renderer/freedvview.ts) | The digital voice screen. | `app` | – |
| [renderer/freqbar.ts](../src/renderer/freqbar.ts) | The frequency bar on every mode screen. | `freedvview`, `ft8view`, `rttyview` | – |
| [renderer/autoalcbox.ts](../src/renderer/autoalcbox.ts) | The Auto ALC switch beside the TX level. | `txbar` | – |
| [renderer/txbar.ts](../src/renderer/txbar.ts) | TX level, SWR and ALC meters and the Tune button of every mode screen. | `app`, `freedvview`, `ft8view`, `rttyview` | `tunecarrier.test` |

### User interface – Mail

| File | What it does | Used by | Tests |
|---|---|---|---|
| [renderer/mailview.ts](../src/renderer/mailview.ts) | The Mail window. | `app` | – |
| [renderer/copytext.ts](../src/renderer/copytext.ts) | Marking and pasting text: Ctrl+A in a text box, and pasting in a terminal. | `app`, `cluster`, `mailview` | – |

### User interface – DX cluster

| File | What it does |
|---|---|
| [src/renderer/cluster.html](../src/renderer/cluster.html) | The cluster window's page. |
| [src/renderer/cluster.css](../src/renderer/cluster.css) | The cluster window's look. |
| [src/renderer/cluster.ts](../src/renderer/cluster.ts) | The cluster window: spots, watch list and terminal. |

### User interface – Sound

| File | What it does |
|---|---|
| [src/renderer/audio.html](../src/renderer/audio.html) | The hidden audio window's page. |
| [src/renderer/audio.ts](../src/renderer/audio.ts) | All sound in and out, and the alarm light. |
| [src/renderer/capture.worklet.js](../src/renderer/capture.worklet.js) | Collects received audio into pieces. |

### User interface – Remote access

| File | What it does | Used by | Tests |
|---|---|---|---|
| [renderer/remoteview.ts](../src/renderer/remoteview.ts) | The remote access part of Settings. | `app`, `settingsview` | – |
| [renderer/remote-link.html](../src/renderer/remote-link.html) | The page of the hidden window that holds the phone connections. | – | – |
| [renderer/remotelink.ts](../src/renderer/remotelink.ts) | The direct connections to phones. | – | – |

### Shared – Used by main process and user interface

| File | What it does | Used by | Tests |
|---|---|---|---|
| [shared/types.ts](../src/shared/types.ts) | The types of settings, events and the API. | almost every file | almost every test |
| [shared/textboxes.ts](../src/shared/textboxes.ts) | Which boxes hold text to read and copy, for the keys and for the right-click menu. | `textmenu`, `copytext` | – |
| [shared/mailrows.ts](../src/shared/mailrows.ts) | Which messages the BBS list in the Mail window shows: gone ones are left out. | `mailview` | `mail.test` |
| [shared/fit7plus.ts](../src/shared/fit7plus.ts) | Whether a file fits in 7PLUS, and how much there is to send. | `pack7plus`, `app` | `pack7plus.test` |
| [shared/partlist.ts](../src/shared/partlist.ts) | Which parts of a 7PLUS file to send, as the user types them: "1-2, 5". | `session`, `app` | `sendparts.test` |
| [shared/mailtext.ts](../src/shared/mailtext.ts) | What a mail text and address need before they are shown, answered or sent. | `mailfile`, `maillist`, `minibbs`, `mailview` | `codepage.test`, `mailfile.test` |
| [shared/codepage.ts](../src/shared/codepage.ts) | The character sets a BBS may use, and finding a message's own. | `session`, `mailtext`, `types`, `app`, `mailview` | `codepage.test` |
| [shared/modes.ts](../src/shared/modes.ts) | What each WSJT-X mode needs: periods, decoder and frequencies. | `core`, `country`, `ft8`, `ft8tx`, `remote`, `tune`, `ft8view`, `shared/bandplan` | `bandplan.test`, `foxhound.test`, `ft8tx.test`, `modes.test` |
| [shared/bandplan.ts](../src/shared/bandplan.ts) | Band plans, usual frequencies, and whether a signal is in range. | `core`, `signal`, `app`, `freedvview`, `freqbar`, `ft8view`, `rttyview` | `bandplan.test` |
| [shared/bands.ts](../src/shared/bands.ts) | Band names, and reading a frequency that was typed. | `adif`, `freqbar`, `ft8view` | `bandplan.test` |
| [shared/countryfilter.ts](../src/shared/countryfilter.ts) | The country filters of the cluster window. | `cluster` | `countryfilter.test` |
| [shared/scanactions.ts](../src/shared/scanactions.ts) | What to do with a signal the scanner names. | `core`, `rttyview` | `scanactions.test` |
| [shared/waterfall.ts](../src/shared/waterfall.ts) | The waterfall's sums: rows, range, palettes. | `ft8`, `settings`, `waterfall` | `ft8.test`, `waterfall.test` |
| [shared/wsjtxpalettes.ts](../src/shared/wsjtxpalettes.ts) | WSJT-X's waterfall palettes. | `shared/waterfall` | `waterfall.test` |
| [shared/theme.ts](../src/shared/theme.ts) | Light and dark theme. | `remote`, `web` | `webfixes.test` |
| [shared/mulaw.ts](../src/shared/mulaw.ts) | Packs speech for a phone. | `remote` | `remote.test` |
| [shared/qr.ts](../src/shared/qr.ts) | Makes a QR code. | `remoteview` | `remoteauth.test` |
| [shared/blynclight.ts](../src/shared/blynclight.ts) | The Blynclight's USB report. | `alarm`, `main`, `audio` | – |

### Introduction server – Remote access

| File | What it does |
|---|---|
| [remote-server/server.js](../remote-server/server.js) | Brings phones and stations together. |
| [remote-server/stations.js](../remote-server/stations.js) | The list of stations that may use the server. |
| [remote-server/admin.js](../remote-server/admin.js) | Shows and changes that list. |
| [remote-server/admin](../remote-server/admin) | Runs admin.js as the server's own user. |
| [remote-server/phone.html](../remote-server/phone.html) | The page a phone opens to reach a station. |
| [remote-server/screen.html](../remote-server/screen.html) | The empty frame the station's screens are shown in. |

### Scripts – Build

| File | What it does |
|---|---|
| [scripts/copy-common.js](../scripts/copy-common.js) | Copies the shared code of packages/common in before a build. |
| [scripts/copy-static.js](../scripts/copy-static.js) | Copies pages, styles and data into the build. |
| [scripts/check-comments.js](../scripts/check-comments.js) | Checks that every source file has the banner and its code is commented. |
| [scripts/make-icon.js](../scripts/make-icon.js) | Draws the app icon. |
| [scripts/make-counties.js](../scripts/make-counties.js) | Makes the table of ZIP codes and counties. |
| [scripts/voice-bundle.js](../scripts/voice-bundle.js) | Collects the digital voice programs for the Windows installer. |
| [scripts/freedv-tools-windows.ps1](../scripts/freedv-tools-windows.ps1) | Builds the digital voice programs for Windows. |

### Scripts – Demos and stand-ins

| File | What it does |
|---|---|
| [scripts/fake-bbs.js](../scripts/fake-bbs.js) | A pretend BBS, for tests without a radio. |
| [scripts/mail-demo.js](../scripts/mail-demo.js) | Shows the Mail window with sample mail. |
| [scripts/remote-demo.js](../scripts/remote-demo.js) | DigiStation with made-up decodes and a pretend radio. |
| [scripts/guide-shots.js](../scripts/guide-shots.js) | Takes pictures for the user guide. |

### Scripts – Tests in the real app

| File | What it does |
|---|---|
| [scripts/smoke.js](../scripts/smoke.js) | The main path: connect, read and decode 7PLUS. |
| [scripts/compat-7plus.sh](../scripts/compat-7plus.sh) | Compares our 7PLUS repair files with the original program. |
| [scripts/cluster-test.js](../scripts/cluster-test.js) | The DX cluster windows. |
| [scripts/cluster-test-native.js](../scripts/cluster-test-native.js) | DigiStation's own cluster window, for cluster-test.js. |
| [scripts/band-test.js](../scripts/band-test.js) | Choosing a band, with every kind of radio control. |
| [scripts/clear-spot-test.js](../scripts/clear-spot-test.js) | The Find clear button on the FT8 screen. |
| [scripts/country-filter-test.js](../scripts/country-filter-test.js) | The cluster window's country filters. |
| [scripts/freqbar-test.js](../scripts/freqbar-test.js) | The frequency bar. |
| [scripts/link-test.js](../scripts/link-test.js) | Web links on a computer with no browser. |
| [scripts/sidebar-test.js](../scripts/sidebar-test.js) | The sidebar in a short window. |
| [scripts/settings-test.js](../scripts/settings-test.js) | The Settings window: every option can be reached and is saved. |
| [scripts/send-toobig-test.js](../scripts/send-toobig-test.js) | Send 7PLUS with a file that is too big: the warning, more lines per part, the zip and its pieces. |
| [scripts/secrets-test.js](../scripts/secrets-test.js) | Saved passwords with the system's real key store, also those of older versions. |
| [scripts/web-layout-test.js](../scripts/web-layout-test.js) | The web interface's layout. |
| [scripts/waterfall-test.js](../scripts/waterfall-test.js) | The waterfall and its controls. |
| [scripts/copy-delete-test.js](../scripts/copy-delete-test.js) | Marking and copying text with the mouse and the keys, and deleting a long list of bulletins. |
| [scripts/codepage-test.js](../scripts/codepage-test.js) | DOS line drawings in the mail reader and the terminal. |
| [scripts/mail-test.js](../scripts/mail-test.js) | The Mail window: everything offline, and the Outbox, deletes and new mail at the next connect. |
| [scripts/yapp-test.js](../scripts/yapp-test.js) | YAPP against a real BBS. |
| [scripts/radio-share-test.js](../scripts/radio-share-test.js) | Radio sharing and the SWR meter. |
| [scripts/tune-lost-test.js](../scripts/tune-lost-test.js) | The Tune button, and the radio or HRD lost while the radio is keyed. |
| [scripts/usb-mode-test.js](../scripts/usb-mode-test.js) | USB chosen as the radio mode stays USB. |
| [scripts/swr-alarm-test.js](../scripts/swr-alarm-test.js) | The SWR alarm. |
| [scripts/auto-alc-test.js](../scripts/auto-alc-test.js) | Auto ALC, with a pretend radio whose ALC follows the sound that is really sent. |
| [scripts/remote-link-test.js](../scripts/remote-link-test.js) | The direct connection between phone and station. |
| [scripts/remote-screens-test.js](../scripts/remote-screens-test.js) | Remote access from end to end. |
| [scripts/remote-server-test.js](../scripts/remote-server-test.js) | The introduction server. |
| [scripts/remote-slow-test.js](../scripts/remote-slow-test.js) | The phone page with a slow station or no server. |
| [scripts/remote-switch-test.js](../scripts/remote-switch-test.js) | Moving a station between two introduction servers. |
| [scripts/contestia-test.js](../scripts/contestia-test.js) | Contestia on the keyboard screen. |
| [scripts/cw-test.js](../scripts/cw-test.js) | CW on the keyboard screen. |
| [scripts/dominoex-test.js](../scripts/dominoex-test.js) | DominoEX on the keyboard screen. |
| [scripts/fsq-test.js](../scripts/fsq-test.js) | FSQ on the keyboard screen. |
| [scripts/hell-test.js](../scripts/hell-test.js) | The Hell modes on the keyboard screen. |
| [scripts/ifkp-test.js](../scripts/ifkp-test.js) | IFKP on the keyboard screen. |
| [scripts/jtty-test.js](../scripts/jtty-test.js) | JTTY on the keyboard screen. |
| [scripts/mfsk-test.js](../scripts/mfsk-test.js) | MFSK on the keyboard screen. |
| [scripts/mt63-test.js](../scripts/mt63-test.js) | MT63 on the keyboard screen. |
| [scripts/navtex-test.js](../scripts/navtex-test.js) | NAVTEX on the keyboard screen. |
| [scripts/olivia-test.js](../scripts/olivia-test.js) | Olivia on the keyboard screen. |
| [scripts/psk-test.js](../scripts/psk-test.js) | PSK on the keyboard screen. |
| [scripts/rsid-test.js](../scripts/rsid-test.js) | RSID on the keyboard screen. |
| [scripts/rtty-test.js](../scripts/rtty-test.js) | RTTY on the keyboard screen. |
| [scripts/sstv-test.js](../scripts/sstv-test.js) | SSTV on the keyboard screen. |
| [scripts/thor-test.js](../scripts/thor-test.js) | THOR on the keyboard screen. |
| [scripts/throb-test.js](../scripts/throb-test.js) | Throb on the keyboard screen. |
| [scripts/wefax-test.js](../scripts/wefax-test.js) | Weather fax on the keyboard screen. |

The tests are in `src/test`, one file for each subject, with the name of what they test.

## Comments and banners

Every source file starts with the same banner. A new file gets it too:

```
/**
 * File Name example.ts
 * DigiStation
 * Copyright (c) 2026 NA7KR
 *
 * (the GPL text, as in every other file)
 */
/*
 * Part of : Main process – Radio
 * Purpose : One line that says what the file is for.
 *
 * Anything more a reader needs: how it works, protocols, sources.
 */
```

- Shell and PowerShell files use `#`, web pages `<!-- -->` after the doctype. A `#!` line stays first.
- JSON, data and picture files have no banner: the format has no comments.
- `remote-server/phone.html` is filled in by `server.js`, which replaces the first `STUN_PORT` and `ALSO_SERVER` in it.
  Keep those two words out of its banner and comments.
- Every function, class and type has a comment that says what it is for, and what must not be broken.
- When you add, move or remove a file, or change what it does, change its banner and this guide too.
- `node scripts/check-comments.js` finds missing or different banners and missing comments. Run it before each release.
  It cannot tell whether a comment is still *right*: read the comments of the code you changed.
