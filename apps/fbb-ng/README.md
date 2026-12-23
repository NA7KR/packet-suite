# FBB-NG

A modern rebuild of F6FBB's FBB packet radio BBS. It runs on **Windows and Linux** (Node.js, no native modules)
and replaces the old fbbW window with a **web sysop console** you can open from any browser.

It speaks the same protocols as FBB, so it forwards with FBB, LinFBB, BPQ/LinBPQ, JNOS and other BBSs.

## What is the same as FBB

| FBB feature | FBB-NG |
|---|---|
| User commands | `L LL LM LN LB LP LT LS L< L> L@ LC LY LF LK LH`, `R RM RN V`, `S SP SB ST SR SC`, `K KM`, `N NH NQ NZ NL`, `I IH IZ IN`, `J JK JB JA JH`, `O OP OH`, `X`, `T`, `C` (conference), `B`, `H`/`?` |
| Message types | P private, B bulletin, T NTS; status N Y F $ K H |
| Forwarding | FBB protocol with **B1F compressed** (LZHUF + CRC16, resume offsets), B0 compressed, ascii FBB, and MBL/RLI fallback. Proposals in blocks of up to 5, `FS +-=RH!offset`, `FF`/`FQ`. |
| Routing | hierarchical addresses (`CALL.#AREA.ST.CTRY.CONT`), wildcard routes per partner, bulletin flooding by area, R: line loop protection, BID/MID duplicate check |
| White pages | from users' N commands, WP update messages and bulletins (`On yymmdd CALL/U @ BBS zip …`) and R: lines, where what a user entered is never replaced by a guess; daily WP updates to partners; a WP message is killed once it is read and every partner has taken or refused it |
| File server | `F`, `W`/`DIR`, `CD`, `D` text download, `U` text upload, **YAPP** `YD`/`YU` (YAPP-C checksums) |
| Mail servers | **REQDIR** (file list by mail), **REQFIL** (file by mail; binary files are sent as 7PLUS), **7PLSRV**/7PSERV (any file as 7PLUS, error report in, correction file out) |
| 7PLUS (7pfbb) | every 7PLUS part, correction file and error report in incoming mail is collected; files are decoded into `/public/7plus`; missing or damaged lines are requested from the sender with an error report after 24 h |
| Sysop | `SYS` challenge on RF, sysop chat (`T` pages you, answer from the console), `HOLD REL UK FWD EU EPUR DISC` |
| Housekeeping | EPURMESS: bulletin lifetimes per category, private mail ageing, purge of killed mail, BID ageing |
| Ports | telnet, and AX.25 radio through the AGWPE API (Direwolf, SoundModem, QtSoundModem, AGW Packet Engine, BPQ's AGW port) with digipeaters and connect scripts |

The LZHUF codec is byte-identical to the original `LZHUF_1` (checked against F6FBB's reference files in `test-fixtures/`).

## Tested with real LinFBB

On 2026-11-21 FBB-NG forwarded private mail both ways with LinFBB 7.0.11 (the real F6FBB BBS, built from its SourceForge source)
over telnet, in B1F compressed mode: FBB-NG to LinFBB, and LinFBB proposing two messages (one imported, one typed by a user) that FBB-NG
received with their MIDs, text and R: lines intact. Notes for linking with a LinFBB system:

- LinFBB's telnet prompt `Callsign : ` has no line end. Give the partner a connect script
  `[{"expect":"callsign"},{"send":"<our call>"}]` (plus a password step if their passwd.sys needs one).
- LinFBB asks first-time callers for name/QTH/ZIP unless `askinfo = NO` is set in its fbb.conf, or our call is already known there as a BBS.
- FBB names a BBS by its call **without** SSID, so two BBSs that share a base call cannot forward to each other.

## What is new

- Web console: live dashboard, channel monitor with sysop chat, message browser and editor, forwarding queue per partner,
  user editor, white pages, file manager, AGW traffic monitor, log, and all settings, in light or dark theme, on a phone too.
- SQLite database (one file) instead of DIRMES.SYS / INF.SYS / WP.SYS and mail folders.
- Stats page for every signed-in user: messages in (personal, bulletins, NTS) and forwarded out, forwarding sessions per
  partner, logins, by day, week, month, year or all years (UTC); logins by user for the sysop. Settings → MySQL archive
  copies the history to MySQL / MariaDB, kept for years, as in DXCluster-NG (set-up, Grafana and schema:
  [docs/stats-mysql-grafana.md](../../docs/stats-mysql-grafana.md)).
- Telnet logins use hashed passwords; new telnet users choose a password at first login (can be switched off).
- One `fbb.json` instead of INIT.SRV, FORWARD.SYS, BBS.SYS, PORT.SYS…

## Desktop mode or service

The same program runs either way, and you can switch at any time. Both use the same data folder.

- **Desktop:** install `FBB-NG-Setup-<version>.exe` (built by `npm run dist:win`; `npm run dist:linux` builds an AppImage and a .deb),
  or run `npm run desktop` from source. FBB-NG opens in its own window, already signed in as the sysop, with a tray icon.
  The tray menu has **Open console**, **Start/Stop**, **Keep running in the tray when the window is closed**, and **Start when I log in**.
- **Service:** tick **Run as a Windows service** in the tray menu. Windows asks for administrator rights once. The program then runs
  as a scheduled task at boot and keeps running when you log off, and the window just attaches to it. Untick it to bring
  the program back into the app. On Linux the menu gives you the systemd commands to copy.
- **Headless servers:** `node dist/main.js --data DIR` as before (`scripts/fbb-ng.service`, `scripts/install-windows-task.ps1`).
  When building on a server, set `ELECTRON_SKIP_BINARY_DOWNLOAD=1` before `npm ci`; the desktop parts aren't needed there.

The desktop window signs in with a token the program writes to `<data>/.desktop-session` at start. Anyone who can read the data
folder can already read the database.

## Install

Needs Node.js 22.13 or newer (24 LTS recommended).

```bash
npm ci
npm run build
node dist/main.js --data ./data
```

On first start it writes `data/fbb.json` and `data/INITIAL-SYSOP-PASSWORD.txt`. Open http://127.0.0.1:8088/,
sign in with your sysop call and that password, set your call and address under **Settings**, then restart.

Run the tests (protocol, LZHUF reference vectors, and two BBSs forwarding to each other in every protocol):

```bash
npm test
```

### Linux service

See `scripts/fbb-ng.service` (systemd). Point an AGW engine entry at Direwolf (`AGWPORT 8000` in `direwolf.conf`).

### Windows

```powershell
powershell -ExecutionPolicy Bypass -File scripts\install-windows-task.ps1 -DataDir C:\FBB-NG\data
```

Runs at startup as SYSTEM. Use SoundModem, QtSoundModem or Direwolf for Windows as the AGW engine.

### Reset a password

```bash
node dist/main.js --data ./data --passwd N0CALL newpassword --sysop
```

## 7PLUS and the mail servers

FBB-NG has its own 7PLUS v2.2 codec (a port of DG1BBQ's 7PLUS). Its output is identical to 7PLUS v2.25
and it reads 7PLUS's parts, error reports (`.err`) and correction files (`.cor`); see `test-fixtures/7plus`.

- **Collection:** parts found in any message (bulletin or mail, from users or partners) go to
  `files/public/7plus/parts`. When every line is there the file is written to `files/public/7plus`.
- **Missing parts and damaged lines:** when nothing new has arrived for 24 hours, the sender gets a private message
  at their BBS (from the R: lines) with a 7PLUS error report. When their correction file (or the missing part)
  arrives, the file is decoded. Up to 2 requests per file; unfinished files are dropped after 30 days.
- **Error reports for files we have:** a 7PLUS error report mailed to this BBS (or to 7PLSRV) for a file on the
  file server is answered with a correction file.
- **Servers:** users send `SP REQDIR @ BBS` with a folder as the title, `SP REQFIL @ BBS` or `SP 7PLSRV @ BBS`
  with a file as the title (`/public/7plus/name.zip`). Add `@ BBS` to the title to send the answer elsewhere.

The **7PLUS** page in the console lists the files being collected, and has *Request now* and *Forget* buttons.
Settings: *7PLUS collection* and *Mail servers*.

## Forwarding partners

Add them under **Forwarding**. For each partner:

- **Connect via** telnet (host, port, and the password you have on their system) or an AGW radio port (target call-SSID, digipeaters).
- **Connect script** for node hops, e.g. `send C NODE`, `expect Connected`, `send C BBS-1`.
- **Private routes**: patterns on the @BBS address: `K7*`, `*.#WOR.*`, `OR`, `USA`.
- **Bulletin areas**: `WW USA NOAM ALLUS #WOR`.
- **Protocol**: Auto picks B1 > B > ascii FBB > MBL from both SIDs.

Partners that call you must be listed too (that is what makes them a BBS here rather than a user).

## Layout

```
src/lzhuf.ts            LZHUF compression (FBB B/B1)
src/sevenplus/          7PLUS codec, collector, REQDIR/REQFIL/7PLSRV
src/forward/fbb.ts      FBB forward protocol, MBL sender
src/forward/forwarder.ts outgoing connections and schedule
src/bbs/session.ts      user command interpreter
src/bbs/yapp.ts         YAPP file transfer
src/transports/         telnet server/client, AGWPE engine
src/core.ts             posting, routing, white pages
src/db.ts               SQLite store
src/web/server.ts       console API + WebSocket
web/                    console UI (plain HTML/CSS/JS)
```
