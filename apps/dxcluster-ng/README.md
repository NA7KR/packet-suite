# DXCluster-NG

A DX cluster node for **Windows and Linux**, written in Node.js/TypeScript with no Perl and no native modules.
It works like DXSpider: users telnet in and get the same commands, filters and output, and the node links
with DXSpider, AR-Cluster and CC Cluster nodes over the PC protocol. A **web sysop console** on its own port
replaces DXSpider's console.pl.

## What is the same as DXSpider

| DXSpider | DXCluster-NG |
|---|---|
| Node links | PC18/PC20/PC22 handshake in both directions. **PC92/PC93** routing with nodes that say `pc9x`, and **PC16/PC17/PC19/PC21** with older ones. PC11/PC61 spots, PC12 and PC93 announcements, PC10 and PC93 talk, PC23 WWV, PC73 WCY, PC41 user info, PC51 pings with link drop after missed pings, PC39. Hop counts and duplicate checks stop loops. |
| Ports | Telnet (7300), and AX.25 radio through the AGWPE API (Direwolf, SoundModem, BPQ's AGW port). Outbound links go over telnet or AGW, with optional connect scripts. |
| User commands | `DX`, `ANNOUNCE [FULL\|SYSOP]`, `WX`, `TALK`, `WWV`, `WCY`, `WHO`, `LINKS`, `PING`, `UPTIME`, `BYE`, `ECHO`, `BLANK`, `HELP`, `APROPOS` |
| SHOW/ | `DX` (count, range, call/prefix/wildcards, `ON` band/mode, `BY`, `INFO`, `ORIGIN`, `DAY`, `DXCC`, `FILTER`), `MYDX`, `ANNOUNCE`, `WWV`, `WCY`, `USERS`, `CONFIGURATION` (`SH/C`), `CLUSTER`, `ROUTE`, `NODE`, `VERSION`, `DATE`/`TIME`, `PREFIX`, `DXCC`, `HEADING`, `QRA`, `STATION`, `SUN`, `MOTD`, `FILTER`, `BANDS`, `DXSTATS`, `HFSTATS`, `BUDDY`, `RBN`, sysop: `LOG`, `LOCKOUT`, `REGISTERED`, `CONNECT`, `ISOLATE` |
| SET/ UNSET/ | `NAME QTH QRA LOCATION HOMENODE EMAIL ADDRESS PAGE PASSWORD BUDDY` and the switches `DX ANNOUNCE ANNTALK TALK WWV WCY WX BEEP HERE ECHO PROMPT LOGININFO DXCQ DXITU DXGRID SKIMMER VE7CC`. Sysop: `PRIVILEGE LOCKOUT REGISTER PASSWORD <call> SPIDER ARCLUSTER CLX CCLUSTER NODE USER ISOLATE` |
| Filters | `ACCEPT/` `REJECT/` `CLEAR/` for `SPOTS ANNOUNCE WWV WCY`, slots 0–9, `input` filters for what a partner node sends (`reject/spots <node> input …`), sysop filters for other calls. Words: `on` (band, band/mode, region, kHz range), `call`, `by`, `origin`, `info`, `call_dxcc`/`by_dxcc`, `call_itu`/`by_itu`, `call_zone`/`by_zone`, `call_cont`/`by_cont`, `wx`, with `and or not ( )` |
| Mail | `SEND` (`SP`, `SB`), `READ`, `REPLY`, `DIRECTORY` (`L`, `LL`, `LM`), `KILL`, a "new mail" notice at login |
| Sysop | `CONNECT`, `DISCONNECT`, `SHUTDOWN`, `PC` (raw sentence), `LOAD/CTY`, `DELETE/USER` |
| Abbreviations | Every part of a command can be shortened (`sh/dx`, `acc/spot`), and DXSpider's aliases work (`a`, `b`, `d`, `l`, `r`, `s`, `t`, `w`, `sh/c`, `set/nobeep`, `sh/mydx` …). |
| Output | `DX de` lines, `SH/DX` lines, the prompt (`CALL de NODE date time dxspider >`), and announce, talk, WWV and WCY lines have the same layout as DXSpider's, so logging programs and skimmer clients parse them. |
| Data | Countries, zones and positions from AD1C's `cty.dat` (the same file DXSpider uses), with exact-call overrides. Band plan from DXSpider's `bands.pl`. |
| RBN | Reverse Beacon Network CW/RTTY and FT8/FT4 skimmer spots for users who `SET/SKIMMER`, at most one per call per band every 10 minutes. They are never passed to other nodes. |

## Tested against real DXSpider

On 2026-11-20 it was linked with DXSpider 1.57 (mojo, build 687) in both directions, DXSpider calling us and us calling DXSpider.
The link uses PC92 routing, and pings are answered. Spots, ANNOUNCE FULL, TALK and WWV pass both ways, SH/C on each node shows
the other node's users, and logouts are seen. DXSpider logged no protocol errors.
Three things DXSpider does that its users will notice:
- It holds new user spots for about 30 seconds before passing them on.
- It accepts only one WWV per hour.
- It drops PC61 spots carrying a private IP, so we send those as PC11.

On 2026-11-21 three nodes were linked in a chain both ways (DXSpider in the middle, then DXCluster-NG in the middle) and
in a triangle. Every spot, announcement and talk line reached every user exactly once, with no loops, and every node's SH/C
listed every user. DXSpider holds its outgoing user logins and logouts for 60 seconds and sends them as a batch, so SH/C
on the far side lags by up to a minute.

**Linking a DXSpider node:** when DXSpider first hears about a node through another node's routing, it creates that node's
record **locked out**. If that node later tries to link directly, DXSpider refuses it at once. On the DXSpider side, use
`set/spider <call>` and `unset/lockout <call>`.

## Live on the network

The live node NA7KR-2 links with AR-Cluster 6.6.247 W7JD-2 (k7ek.freeddns.org, node port 7300). The link uses PC92 routing,
and spots and routing from the worldwide network arrive.
W7JD-1 (CC Cluster 3.397, port 9000) logs NA7KR-2 in as a user, not a node, until its sysop sets it up as a node partner.

## What is new

- **Web console** (default http://127.0.0.1:8074/): a dashboard, live spots with band filters, country lookup, a spot form, and a
  **Console** page that is a real cluster session, so every telnet command works there. It also has network and partner
  links (connect, disconnect, edit), a user editor, WWV/WCY and announcements, a live PC-protocol monitor, the log,
  and every setting. It comes in light and dark themes and works on a phone.
- **SQLite storage** in one file (`dxcluster.db`) for users, spots, WWV/WCY, announcements, mail and filters,
  instead of DXSpider's users.v3j, spot day files and msg folder.
- **Stats page** (spots, countries, bands, modes, logins by day, week, month, year or all years) and an optional
  **MySQL archive** that keeps spots and logins for years and feeds Grafana: see
  [docs/stats-mysql-grafana.md](../../docs/stats-mysql-grafana.md) for set-up and the table schema.
- **One settings file**, `dxcluster.json`, instead of DXVars.pm, Listeners.pm and connect scripts.
- **Passwords** are stored as scrypt hashes. As on DXSpider, nobody is asked for one at login (logging programs only send the call);
  privileged users start at privilege 0 and type `SYSOP` and their password to get their privilege. Settings → Telnet
  "Users must have a password" asks everyone who has one at login instead.

## Not done yet

- PC28–PC33 mail forwarding between nodes: mail stays on this node. PC44–PC48 remote databases, `RCMD`,
  and chat groups (`JOIN`, `CHAT`) are not done either.
- PC92 routing learned from new-style nodes is not translated into PC16/PC19 for old-style links. Old links see this
  node's own users and direct links only.
- Not yet linked to a CC Cluster node or used on RF. AR-Cluster: see above.

## Desktop mode or service

The same program runs either way, and you can switch at any time. Both use the same data folder.

- **Desktop:** install `DXCluster-NG-Setup-<version>.exe` (built by `npm run dist:win`; `npm run dist:linux` builds an AppImage and a .deb),
  or run `npm run desktop` from source. DXCluster-NG opens in its own window, already signed in as the sysop, with a tray icon.
  The tray menu has **Open console**, **Start/Stop**, **Keep running in the tray when the window is closed**, and **Start when I log in**.
- **Service:** tick **Run as a Windows service** in the tray menu. Windows asks for administrator rights once. The program then runs
  as a scheduled task at boot and keeps running when you log off, and the window just attaches to it. Untick it to bring
  the program back into the app. On Linux the menu gives you the systemd commands to copy.
- **Headless servers:** `node dist/main.js --data DIR` as before (`scripts/dxcluster-ng.service`, `scripts/install-windows-task.ps1`).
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

On first start it writes `data/dxcluster.json` and `data/INITIAL-SYSOP-PASSWORD.txt`. Open http://127.0.0.1:8074/,
sign in with the sysop call and that password, set the node call (e.g. `NA7KR-2`), sysop call, QTH and locator
under **Settings**, then use **Restart node**.

### Keep it running all the time

- **Windows**: `scripts\install-windows-task.ps1`, run from an elevated PowerShell, installs a scheduled task that starts the node at
  boot, before anyone logs in. It restarts the node after a crash or a web-console restart.
- **Linux**: `scripts/dxcluster-ng.service` is a systemd unit with `Restart=always`.

### Linking with another node

1. Under **Network → Add partner node**, enter its call, software and, if this node calls it, the host and port.
2. On the partner, set this node up as a node. On DXSpider that's `set/spider NA7KR-2`, plus a connect script if it calls you.
3. An outbound partner is connected 3 s after start and again whenever the link drops (Settings → Links).

### Other commands

```bash
node dist/main.js --data ./data --passwd NA7KR newpassword --sysop   # set a password (and privilege 9)
npm test                                                               # unit tests + two linked nodes
```

## Files

| | |
|---|---|
| `src/node.ts` | users, routing table, spots, announce, talk, WWV/WCY |
| `src/links.ts` | one node link: handshake, PC sentences in and out, pings |
| `src/protocol.ts` | PC sentence formats |
| `src/user/session.ts`, `src/user/commands.ts` | login and the commands |
| `src/filter.ts` | filter language |
| `src/prefix.ts`, `src/bands.ts` | cty.dat lookup, band plan |
| `src/rbn.ts` | Reverse Beacon Network feed |
| `src/web/server.ts`, `web/` | web console |

`data-default/cty.dat` is AD1C's country file (country-files.com), as shipped with DXSpider. Load a newer one under Settings.
