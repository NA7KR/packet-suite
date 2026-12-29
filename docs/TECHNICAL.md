# Packet Suite technical guide

What each part of the code does, where it is, and what else a change can break. Written for whoever changes the code
(a person or Claude). How to *use* the apps is in their own READMEs ([FBB-NG](../apps/fbb-ng/README.md),
[URONode-NG](../apps/uronode-ng/README.md), [DXCluster-NG](../apps/dxcluster-ng/README.md),
[Chat-NG](../apps/chat-ng/README.md)). Known faults that wait for a fix are in [BUGS-FOR-CLAUDE.md](BUGS-FOR-CLAUDE.md).
DigiStation has [its own guide](../apps/digistation/docs/TECHNICAL.md).

**Before a change:** find the file in [Every file](#every-file), look at *Used by* and *Tests*, then read
[If you change this, check that](#if-you-change-this-check-that) and the [safety rules](#safety-rules).

Written for version 0.1.36.

## Contents

1. [The programs](#the-programs)
2. [Source folders and the build](#source-folders-and-the-build)
3. [What the four apps have in common](#what-the-four-apps-have-in-common)
4. [How the main jobs work](#how-the-main-jobs-work)
5. [One station: settings, setup and apply](#one-station-settings-setup-and-apply)
6. [Files on disk](#files-on-disk)
7. [Safety rules](#safety-rules)
8. [If you change this, check that](#if-you-change-this-check-that)
9. [Tests](#tests)
10. [Every file](#every-file)
11. [Comments and banners](#comments-and-banners)

## The programs

Each app is a Node.js server of its own. They do not need each other: one can be off, and each has its own settings and
data. On one computer they reach each other over 127.0.0.1.

| Program | Starts at | Default ports | Job |
|---|---|---|---|
| FBB-NG | `apps/fbb-ng/src/main.ts` | telnet 6300, web 8088 | Mailbox (BBS); forwards mail with other BBSs |
| URONode-NG | `apps/uronode-ng/src/main.ts` | telnet 3694, web 8076, AXUDP 10093/udp | Packet node: radio, NET/ROM, and the way in to the others |
| DXCluster-NG | `apps/dxcluster-ng/src/main.ts` | telnet 7300, web 8074 | DX cluster node; links with other cluster nodes |
| Chat-NG | `apps/chat-ng/src/main.ts` | telnet 3600, web 8078 | Chat; links with BPQ chat servers |
| Landing page | `packages/setup/src/portal.ts` | web 8070 | One page that shows which apps run |
| Setup | `packages/setup/src/cli.ts` | – | `packet-suite-setup`: asks the questions once |
| Apply step | `packages/setup/src/apply.ts` | – | Writes the station into the apps' files, as root or SYSTEM |
| Desktop program | `apps/*/src/desktop/main.ts` | – | The same server in an Electron window with a tray icon |

- On Linux each app is a systemd service with its own user; all are in the group `packet`. On Windows each is a scheduled
  task that runs as SYSTEM (`installer/windows/services.ps1`).
- **Stopping.** On Linux systemd sends SIGTERM and waits. Windows has nothing like it, so `services.ps1` first puts a file
  with the app's process number in the folder `stop` of the installation. The app was started with `--stop-dir`, sees the
  file (`packages/common/src/stopfile.ts`) and stops by itself. Force is used only when it still runs after 15 s. Shutting
  Windows down does not go through this.
- **Exit code 75 means "start me again".** The Restart button uses it. The service or the desktop program must do it.

## Source folders and the build

| Folder | Holds |
|---|---|
| `apps/<app>/src` | The server, compiled to `dist/` (CommonJS) |
| `apps/<app>/web` | The web page: plain JavaScript, no build step |
| `packages/common/src` | Code all apps use |
| `packages/common/web` | Web pages all apps use |
| `packages/setup/src` | Setup, apply step and landing page |
| `installer/linux`, `installer/windows` | The two installers |
| `grafana` | Makes the dashboard for the statistics |
| `scripts/radio-pc` | PowerShell for the Windows computer at the radio |

- `npm run build` builds `packages/common` first; the others need its `dist`.
- **Shared web files are copied.** Each app's build copies `accounts.js`, `stats.js`, `stats.css`, `suite-settings.js`,
  `suite-apps.js` and `suite-settings.css` into its `web/` folder (DXCluster-NG has a Stats page of its own and takes no
  `stats.*`). The copies are not in git. Change them in `packages/common/web`, never in an app.
- `apps/*/src/accounts.ts`, `desktop/shell.ts` and FBB-NG's `lzhuf.ts` and `sevenplus/codec.ts` only pass on the shared code.
- `packages/common/src/lzhuf.ts` and `sevenplus.ts` are also copied into DigiStation when that is built. They may use
  nothing but Node.
- The database is `node:sqlite`, which is part of Node; that is why Node 22.13 is the oldest that works.

## What the four apps have in common

They are built alike, so what you learn in one helps in the others:

| File | Job in every app |
|---|---|
| `main.ts` | `boot()` starts everything in order and gives back `stop()`. Tests and the desktop program call it too |
| `config.ts` | All settings with their defaults (`defaultConfig()`), and the JSON file |
| `bus.ts` | The log and the app's events |
| `channel.ts` | One connected station, whatever it came in on: telnet, radio or a browser |
| `transports/` | What makes channels: telnet, AGW and, in the node, the radio ports |
| `web/server.ts` | Sign-in, API and live feed (web socket) |
| `web/app.js` | The pages: one function in `VIEWS` for each |

These files look alike but are **not one file**. A fault in one is probably in the others too, so look there. That goes
most of all for `web/server.ts`, `channel.ts` and `transports/telnet.ts`.

**A new setting** needs its type and default in `config.ts`, and its field in `packages/common/web/suite-apps.js`. If it
belongs to the whole station, it goes in `packages/common/src/suite.ts` instead. Old settings files are filled up with the
defaults when they are read.

**A new API call** goes in `handle()` in `web/server.ts`. The order there is the protection: sign-in, then the check
against other sites, then "must change the password", then what every user may do, then sysop only. Put it in the right
part.

## How the main jobs work

### A user connects to the node

1. A port (`transports/`) gets a frame or a connection. The types are AXUDP, KISS over TCP, 6PACK, VARA, ARDOP and PK-232;
   Mercury and FreeDATA are used through the VARA type.
2. `ax25/stack.ts` gives AX.25 frames to the right place: heard list, APRS, digipeater, NET/ROM, or a link (`ax25/link.ts`).
3. `node.ts` decides what a new connection is for: an application, NET/ROM, Winlink or the node's own prompt.
4. `shell/session.ts` runs the prompt; `shell/commands.ts` holds the commands.
5. An application is a line in the settings such as `telnet 127.0.0.1 6300`. `shell/gateway.ts` joins the two sides and
   sends the user's callsign, so the BBS, cluster or chat asks no password. They only accept that from a trusted host.

### NET/ROM and ROSE

`netrom/netrom.ts` keeps the routes and the circuits. Routes come from NODES broadcasts and INP3, and are kept over a
restart. `rose/rose.ts` does the same job for ROSE and is off by default. Both run on the AX.25 links.

What a port tells its neighbours is set for each port: `nodesBroadcast` (off = nothing) and `nodesOwnOnly` (only this node
and its application calls, for slow radio ports). `broadcast()` puts our own calls first in the list and cuts it there;
`rifTable()` does the same for INP3. A new way to tell neighbours about routes has to look at `nodesOwnOnly` too.

Real BPQ nodes are strict about the order of acknowledgements. A change in `link.ts` or `netrom.ts` that looks right
in our own tests can still stall mail through BPQ, so test with a real LinBPQ.

### One radio for several ports

`radio.ts` lets ports share a radio. The first port that gets a session holds the radio, and the others are kept off it
(`transports/hold.ts`). It also changes channel by the clock. `transports/ptt.ts` keys and tunes the radio through HRD or
`rigctld`.

### A message in the BBS

1. A user types it (`bbs/session.ts`), a partner sends it (`forward/fbb.ts`), or it comes from the web page or an email.
2. `core.ts` takes it in: duplicate check on the BID, message filter (`msgfilter.ts`), then routing. Routing puts the
   message in the queue of each partner that should get it.
3. `forward/forwarder.ts` calls the partners by the clock; `forward/fbb.ts` is the exchange itself (FBB ascii, B, B1 or MBL).
4. `sevenplus/service.ts` puts 7PLUS files together, and `email/gateway.ts` sends personal mail on to email.
5. `housekeeping.ts` kills and removes old mail each day, and sends the white pages update. WP messages themselves are killed as soon as they are read here and every partner has taken or refused them (`Bbs.wpDone`).

### A spot in the cluster

1. It comes from a user (`user/commands.ts`), a link (`links.ts`) or the skimmers (`rbn.ts`).
2. `node.ts` drops a duplicate, stores it and gives it to every user whose filter lets it through (`filter.ts`), to the
   watch lists (`watch.ts`) and to the other links.
3. Skimmer spots only go to our own users who asked for them, never to other nodes.

**A link** starts with a handshake: the called side says PC18; the caller answers with its nodes and users and PC20; the
called side sends its own and PC22. Then both are up. Partners that know PC92 get that; older ones get PC16, 17, 19 and 21.
Pings (PC51) find a dead link.

### A line in the chat

`chat.ts` gives it to everybody in the same topic and to every link. The words on a link are BPQ's: byte 1, a letter, then
the fields. Links come up when someone joins and close 20 seconds after the last user leaves. `link.ts` makes the
connection, also through a BPQ or packet node.

### Sign-in

- **Web:** callsign and password. The session is a cookie and lasts 12 hours after the last request.
- **Telnet:** depends on the app's settings.
- **Radio and NET/ROM:** the callsign only, as usual in packet radio.
- **Shared accounts** (`packages/common/src/accounts.ts`): one small database with one password per callsign for all apps.
  The menu at the top left gives a one-time pass for another app, valid for one minute.
- **Wrong passwords and secrets** (`packages/common/src/access.ts`): `LoginLimit` locks an address out for 10 minutes after five
  wrong passwords, on telnet and on the web page. Count a try with `fail()` **before** `signIn()` or `checkPassword()`: they do their
  work beside the program, so tries sent together must count too. `coverSecrets()` covers passwords in the settings before they go to a browser, and
  `uncoverSecrets()` puts them back when the page saves. A new secret in the settings must be covered there.
- **Stored passwords** are `scrypt$salt$hash$N,r,p`. Without the last part it is from 0.1.35 or before, and means 16384,8,1. To make
  them stronger raise `COST` in `access.ts`: each password is stored again at the next sign-in, which signs that user out of
  their other browsers. **Versions up to 0.1.35 cannot read a password with another cost**, so all apps must be updated together.
- **A web sign-in** is checked against the user at each request (`stillGood()` in every `web/server.ts`), and live
  connections every 5 seconds: a lock-out, a new password or a lost sysop right works at once.

### Statistics

FBB-NG, URONode-NG and Chat-NG note events with `StatLog` (`packages/common/src/stats.ts`) in SQLite, kept for 400 days.
`StatsArchive` copies them to MySQL when that is switched on. `StatsEngine` counts them for the Stats page, from MySQL if it
answers. DXCluster-NG has its own version (`archive.ts`, `stats.ts`), because its spots have their own table. Tables and
columns are in [stats-mysql-grafana.md](stats-mysql-grafana.md); `grafana/mkpacket.py` reads them too.

## One station: settings, setup and apply

How it looks and why is in [suite-settings.md](suite-settings.md). In short:

```
Settings screen ── suitehub.ts ── setup.json + apply.request ── apply.ts (root / SYSTEM) ── each app's own file ── restart
```

- `suite.ts` knows which setting of which app belongs to the station.
- The apply step writes **only what changed** since the last time (`applied` in `setup.json`). What a sysop changed by hand
  in an app stays.
- An app asks another app through `/api/suite/to/<app>/…`. It proves itself with the suite key, and only from 127.0.0.1.

## Files on disk

Data folders: `/var/lib/<app>` on Linux, `C:\ProgramData\PacketSuite\<app>` on Windows.

| File | App | Holds |
|---|---|---|
| `fbb.json`, `uronode.json`, `dxcluster.json`, `chat.json` | each | All settings, passwords of partners included |
| `fbb.db` | FBB-NG | Messages, users, white pages, queue, statistics |
| `dxcluster.db`, `cty.dat` | DXCluster-NG | Users, spots, mail, logins; the country file |
| `users.json`, `history.json` | Chat-NG | Users; what was said |
| `users.json`, `lastlog.json`, `heard.json`, `netrom-routes.json` | URONode-NG | Users; last logins; stations heard; NET/ROM routes |
| `stats.db` | URONode-NG, Chat-NG | Statistics |
| `aprs-positions.json` | URONode-NG | Stations on the APRS map |
| `logs/` | each | The log |
| `INITIAL-SYSOP-PASSWORD.txt` | each | The first password of the sysop |
| `.desktop-session` | each | Signs the desktop window in |
| `packet-suite/setup.json`, `suite.key`, `apply.request`, `apply-result.json` | station | See above |
| `packet-accounts/accounts.db` | station | The shared accounts |

- A settings file is written to a second file and then renamed. Keep it so: a power cut must not leave half a file.
- **Old data must still load.** A new column is added when the database is opened (see the constructor of `Store`).
  A renamed setting needs code that reads the old name.

## Safety rules

These keep a transmitter from staying on, a stranger out, or mail from getting lost. Do not weaken them.

1. **A keyed radio is always unkeyed.** `ptt.ts` remembers a "PTT on" (`mustUnkey`) until a "PTT off" is confirmed. After a lost
   connection that is the first command sent. `main.ts` waits for `radiosReleased()` before the node ends. The keyed radios are
   also in `radio-keyed.json` in the data folder, so after a crash the next start sends "PTT off" first.
2. **A cut-off unkeys the radio** when "PTT off" does not come: 60 seconds unless set otherwise (`pttMaxSec` in `vara.ts`).
3. **Two ports never use one radio at the same time.** Every new kind of port must obey `hold()` and `release()`.
4. **The radio does not change frequency under a session** or while a station is calling (`radio.ts`).
5. **The callsign alone is only trusted** from radio, NET/ROM and the trusted hosts in the settings.
6. **`X-Forwarded-For` counts only from a trusted proxy**, and only its last entry.
7. **Text from outside goes on a page as text**, never as HTML: use `h()` in `app.js`.
8. **File names from outside** (files area, YAPP, 7PLUS, web) must not lead out of their folder.
9. **A line has a maximum length** in every `channel.ts`, so nobody can fill the memory.
10. **A message is marked "sent" only when the partner has it:** after `FF`, `FQ` or its own proposals, never after an error.
11. **Passwords and keys** do not go into the log or into statistics.
12. **Whoever you link with must not suffer.** Mail, spots and chat go out to other people's systems at once. Try a change
    in forwarding or links between two of our own test stations first.
13. **Force comes last.** Whatever stops an app must ask it first and give it 15 s, or the radio may stay keyed. The folder
    `stop` must be one that only an administrator can write to: never in `C:\ProgramData`, and never an open port instead.

## If you change this, check that

The names in the last column are test files; run the whole `npm test` before a pull request anyway.

| You change | It can break | Run at least |
|---|---|---|
| `packages/common/src/*` | All four apps; `lzhuf.ts` and `sevenplus.ts` DigiStation too | the whole `npm test`, and `npm run digistation:test` |
| `packages/common/src/accounts.ts` | Signing in, everywhere | URONode-NG `accounts`, FBB-NG `lockout`, Chat-NG `suite` |
| `packages/common/src/access.ts` | Every sign-in, web and telnet; stored passwords; saving the settings | common `access`; `signin` and `loginburst` in all apps |
| `packages/common/src/suite.ts`, `suitehub.ts`, `packages/setup` | Settings, upgrades of stations that already run | setup `setup` and `suite`, Chat-NG `suite`; then an update on a test computer |
| `packages/common/src/stats.ts` | Three Stats pages, the MySQL tables, Grafana | `stats` in all apps, then look at the dashboard |
| `packages/common/web/*` | The same page in all four apps | open it in each app, in light and dark |
| Any `web/server.ts` | Who can reach what; the other three have the same code | `web`, `badheaders`, `terminal` |
| Any `web/index.html` menu | The menus must stay alike | setup `menus` |
| Any `channel.ts` or `transports/telnet.ts` | Every kind of connection | `linelimit`, and `network`, `forward` or `chat` |
| Any `config.ts` | Old settings files; the Settings screen; setup | the app's tests, setup `setup` |
| Node: `ax25/*` | Every radio link, NET/ROM, APRS, ROSE | `ax25`, `network`, `aprs`, `rose`, `sixpack`; a real LinBPQ |
| Node: `netrom/netrom.ts` | Mail and users through other nodes | `network`, `inp3`, `routesave`; a real LinBPQ |
| Node: `ptt.ts`, `radio.ts`, `hold.ts` | Keying the transmitter | `ptt`, `pttlost`, `keyedstop`, `radio`, `vara`, `ardop` |
| Node: `vara.ts` | VARA, Mercury and FreeDATA | `vara`, `freedata`, `ptt` |
| Node: `shell/gateway.ts` | The way to the BBS, cluster and chat, for files too | `rawbridge`, `network`, FBB-NG `rc` |
| Node: `winlink/*` | Winlink mail over radio | `winlink` |
| BBS: `forward/*`, `core.ts` | **Mail of other people.** Lost or doubled mail is hard to put right | `forward`, `rc`, `ssid`, `lzhuf` |
| BBS: `db.ts` | A database that is years old must still open | the whole FBB-NG test, then a copy of a real `fbb.db` |
| BBS: `housekeeping.ts`, `msgfilter.ts` | What gets killed | `age`, `addons` |
| Cluster: `links.ts`, `protocol.ts` | The whole cluster network hears our mistakes | `network`, `units` |
| Cluster: `user/session.ts` prompt, `filter.ts`, the form of a spot | Logging programs read these lines by position | `units`, `network`, and a logging program |
| Cluster: spots on the web page | DigiStation shows this page and tunes from it | open it in DigiStation |
| Chat: `chat.ts`, `link.ts` | BPQ chat servers | `chat`; a real LinBPQ chat |
| `packages/common/src/stopfile.ts`, `installer/windows/services.ps1` | A radio left on transmit when the suite is stopped or updated | URONode-NG `keyedstop`, **on Windows** (most of it is skipped on Linux) |
| `installer/*` | Every new station and every update | a fresh install **and** an update, on Windows and Linux |

## Tests

- `npm test` builds everything, then runs each workspace's `src/test/*.test.ts` with Node's own test runner. No radio is needed.
- One app: `npm test -w fbb-ng`. One file, after a build: `node --test --test-force-exit apps/fbb-ng/dist/test/forward.test.js`.
- To save time, build `packages/common` first and run the workspaces side by side, **but not Chat-NG with URONode-NG**:
  Chat-NG's `suite` test starts the built URONode-NG, and fails while that is being rebuilt. Run Chat-NG last.
- `.github/workflows/test.yml` does the same on Linux and Windows for each pull request.
- The tests start whole servers with their own data folders. Ports come from `testPorts()` (`packages/common/src/test/ports.ts`),
  ten in a row for each caller; never write a port number in a test. Stand-ins play VARA, ARDOP, a PK-232, HRD, a mail
  server and a BPQ chat. They cannot show how the real ones behave.

## Every file

Made from the banners and the `import` lines. *Used by* and *Tests* name files in the same app, or `app file` for another
one. They do not show a file that is started as a program or loaded by a web page.

### FBB-NG

| File | Part | What it does | Used by | Tests |
|---|---|---|---|---|
| [scripts/fbb-ng.service](../apps/fbb-ng/scripts/fbb-ng.service) | Installing | Runs the BBS all the time on Linux. | – | – |
| [scripts/install-windows-task.ps1](../apps/fbb-ng/scripts/install-windows-task.ps1) | Installing | Runs the BBS all the time on Windows, without the desktop app. | – | – |
| [scripts/make-icon.js](../apps/fbb-ng/scripts/make-icon.js) | Scripts | Draws the app's icon without any picture program. | – | – |
| [src/accounts.ts](../apps/fbb-ng/src/accounts.ts) | Shared code | The suite's shared accounts; the code is in packages/common/src/accounts.ts. | `db`, `main`, `server` | `lockout` |
| [src/bbs/access.ts](../apps/fbb-ng/src/bbs/access.ts) | BBS session | Who may connect: the connection filter, its password question, and an external C_FILTER program. | `session`, `config` | `addons` |
| [src/bbs/format.ts](../apps/fbb-ng/src/bbs/format.ts) | BBS session | How message lists, message headers and dates look to a user. | `session` | – |
| [src/bbs/help.ts](../apps/fbb-ng/src/bbs/help.ts) | BBS session | The help texts. A new command needs a line here. | `session` | – |
| [src/bbs/session.ts](../apps/fbb-ng/src/bbs/session.ts) | BBS session | One connection from the greeting to the hang-up, with every command. | `main`, `server` | `rc` |
| [src/bbs/yapp.ts](../apps/fbb-ng/src/bbs/yapp.ts) | BBS session | YAPP file transfer to and from a user. | `session` | `yapp` |
| [src/bus.ts](../apps/fbb-ng/src/bus.ts) | Base | The app's events and its log. | `session`, `channel`, `core`, `gateway`, `fbb`, `forwarder`, `housekeeping`, `main`, `satellites`, `service`, `stats`, `agw`, `telnet`, `server` | `forward`, `stats` |
| [src/channel.ts](../apps/fbb-ng/src/channel.ts) | Links | One connected station, whatever link it came in on. | `session`, `yapp`, `core`, `fbb`, `forwarder`, `agw`, `telnet`, `server` | `linelimit`, `yapp` |
| [src/config.ts](../apps/fbb-ng/src/config.ts) | Program core | Every setting of the BBS with its default value, and the file they are kept in. | `core`, `fbb`, `forwarder`, `main`, `agw`, `server` | `addons`, `age`, `badheaders`, `email`, `forward`, `lockout`, `rc`, `sevenplus`, `ssid`, `stats`, `web` |
| [src/core.ts](../apps/fbb-ng/src/core.ts) | Program core | The BBS itself: who is connected, taking in a message, and deciding where it goes. | `session`, `gateway`, `fbb`, `forwarder`, `housekeeping`, `main`, `satellites`, `service`, `stats`, `server` | `forward` |
| [src/db.ts](../apps/fbb-ng/src/db.ts) | Program core | The database: messages, users, white pages, the forwarding queue and what was heard. | `format`, `session`, `core`, `gateway`, `fbb`, `main`, `satellites`, `service`, `stats`, `server` | `email`, `stats`, `web` |
| [src/desktop/main.ts](../apps/fbb-ng/src/desktop/main.ts) | Desktop program | Starts this app as a desktop program: its name, settings file, ports and boot function. | – | – |
| [src/desktop/shell.ts](../apps/fbb-ng/src/desktop/shell.ts) | Desktop program | The Electron window around the web page; the code is in packages/common/src/shell.ts. | `main` | – |
| [src/email/gateway.ts](../apps/fbb-ng/src/email/gateway.ts) | Email gateway | Personal mail to a user's email, and their answers back. | `config`, `core`, `main` | – |
| [src/email/imap.ts](../apps/fbb-ng/src/email/imap.ts) | Email gateway | Reads the mailbox. Only the few IMAP commands the gateway needs. | `gateway` | – |
| [src/email/mime.ts](../apps/fbb-ng/src/email/mime.ts) | Email gateway | Takes an email apart: headers, text and the new part of a reply. | `gateway` | `email` |
| [src/email/smtp.ts](../apps/fbb-ng/src/email/smtp.ts) | Email gateway | Sends one email through the computer's own mail server. | `gateway` | – |
| [src/forward/fbb.ts](../apps/fbb-ng/src/forward/fbb.ts) | Forwarding | What two BBSs say to each other while they exchange mail. | `session`, `forwarder` | `forward` |
| [src/forward/forwarder.ts](../apps/fbb-ng/src/forward/forwarder.ts) | Forwarding | Calls the partner BBSs, by the clock or when asked. | `main`, `server` | `forward` |
| [src/housekeeping.ts](../apps/fbb-ng/src/housekeeping.ts) | Program core | The daily clean-up, and the daily white pages update. | `main`, `server` | `age`, `forward` |
| [src/lzhuf.ts](../apps/fbb-ng/src/lzhuf.ts) | Forwarding | LZHUF compression; the code is in packages/common/src/lzhuf.ts. | `fbb` | `forward`, `lzhuf`, `rc` |
| [src/main.ts](../apps/fbb-ng/src/main.ts) | Program core | Starts the BBS and stops it again. | `main` | `addons`, `badheaders`, `email`, `forward`, `lockout`, `rc`, `sevenplus`, `ssid`, `stats`, `web` |
| [src/msgfilter.ts](../apps/fbb-ng/src/msgfilter.ts) | Program core | Rules that hold, archive or kill a new message. | `config`, `core`, `housekeeping` | `addons`, `age` |
| [src/satellites.ts](../apps/fbb-ng/src/satellites.ts) | Program core | Satellite elements, passes, and the REQKEP mail server. | `session`, `config`, `core`, `main`, `server` | `addons` |
| [src/sevenplus/codec.ts](../apps/fbb-ng/src/sevenplus/codec.ts) | 7PLUS | The 7PLUS decoder and encoder; the code is in packages/common/src/sevenplus.ts. | `service` | `sevenplus` |
| [src/sevenplus/service.ts](../apps/fbb-ng/src/sevenplus/service.ts) | 7PLUS | Puts files together from 7PLUS messages, and answers the mail servers. | `core`, `main` | – |
| [src/stats.ts](../apps/fbb-ng/src/stats.ts) | Program core | What the BBS counts for its Stats page. | `core`, `main`, `server` | – |
| [src/test/addons.test.ts](../apps/fbb-ng/src/test/addons.test.ts) | Tests | Connection filter, message filter and satellites. | – | – |
| [src/test/age.test.ts](../apps/fbb-ng/src/test/age.test.ts) | Tests | How old a message is, for the filter and the clean-up. | – | – |
| [src/test/badheaders.test.ts](../apps/fbb-ng/src/test/badheaders.test.ts) | Tests | Damaged request headers do not break the web server. | – | – |
| [src/test/signin.test.ts](../apps/fbb-ng/src/test/signin.test.ts) | Tests | Who gets in, how long, and what the settings page may show. | – | – |
| [src/test/faults.test.ts](../apps/fbb-ng/src/test/faults.test.ts) | Tests | Faults that were found by reading the code: each has a test here that failed before. | – | – |
| [src/test/email.test.ts](../apps/fbb-ng/src/test/email.test.ts) | Tests | The email gateway against a stand-in mail server. | – | – |
| [src/test/forward.test.ts](../apps/fbb-ng/src/test/forward.test.ts) | Tests | Two whole BBSs that forward to each other, and a telnet user. | – | – |
| [src/test/linelimit.test.ts](../apps/fbb-ng/src/test/linelimit.test.ts) | Tests | A line that never ends does not fill the memory. | – | – |
| [src/test/lockout.test.ts](../apps/fbb-ng/src/test/lockout.test.ts) | Tests | A sysop and a BBS with the same callsign. | – | – |
| [src/test/loginburst.test.ts](../apps/fbb-ng/src/test/loginburst.test.ts) | Tests | Wrong passwords sent at the same moment count one by one. | – | – |
| [src/test/lzhuf.test.ts](../apps/fbb-ng/src/test/lzhuf.test.ts) | Tests | Compression against files made by the real FBB. | – | – |
| [src/test/rc.test.ts](../apps/fbb-ng/src/test/rc.test.ts) | Tests | Reading compressed, and BBSs that come in through a node. | – | – |
| [src/test/sevenplus.test.ts](../apps/fbb-ng/src/test/sevenplus.test.ts) | Tests | 7PLUS against files made by the real program, the collector and the mail servers. | – | – |
| [src/test/ssid.test.ts](../apps/fbb-ng/src/test/ssid.test.ts) | Tests | A BBS whose call on the air has an SSID. | – | – |
| [src/test/stats.test.ts](../apps/fbb-ng/src/test/stats.test.ts) | Tests | The Stats page. | – | – |
| [src/test/web.test.ts](../apps/fbb-ng/src/test/web.test.ts) | Tests | What users and the sysop can reach on the web page. | – | – |
| [src/test/yapp.test.ts](../apps/fbb-ng/src/test/yapp.test.ts) | Tests | YAPP file transfer, also over a slow link. | – | – |
| [src/transports/agw.ts](../apps/fbb-ng/src/transports/agw.ts) | Links | AX.25 radio connections through an AGWPE engine (Direwolf, SoundModem, BPQ). | `core`, `main` | – |
| [src/transports/telnet.ts](../apps/fbb-ng/src/transports/telnet.ts) | Links | Telnet in (users, other systems) and out (partners). | `forwarder`, `main` | `linelimit` |
| [src/web/server.ts](../apps/fbb-ng/src/web/server.ts) | Web console | The BBS's web server: sign-in, the API and the live feed. | `main` | – |
| [web/app.js](../apps/fbb-ng/web/app.js) | Web console | The BBS's web pages, one function in VIEWS for each. | – | – |
| [web/index.html](../apps/fbb-ng/web/index.html) | Web console | The page the BBS's web console runs in: sign-in, menu and an empty view. | – | – |
| [web/styles.css](../apps/fbb-ng/web/styles.css) | Web console | The look of the BBS's web console, dark and light. | – | – |

### URONode-NG

| File | Part | What it does | Used by | Tests |
|---|---|---|---|---|
| [scripts/install-windows-task.ps1](../apps/uronode-ng/scripts/install-windows-task.ps1) | Installing | Runs the node all the time on Windows, without the desktop app. | – | – |
| [scripts/make-icon.js](../apps/uronode-ng/scripts/make-icon.js) | Scripts | Draws the app's icon without any picture program. | – | – |
| [scripts/uronode-ng.service](../apps/uronode-ng/scripts/uronode-ng.service) | Installing | Runs the node all the time on Linux. | – | – |
| [src/accounts.ts](../apps/uronode-ng/src/accounts.ts) | Shared code | The suite's shared accounts; the code is in packages/common/src/accounts.ts. | `main`, `store`, `server` | `accounts` |
| [src/aprs/aprs.ts](../apps/uronode-ng/src/aprs/aprs.ts) | APRS | Digipeater, iGate, beacons and the list of positions. | `node` | `aprs` |
| [src/aprs/packet.ts](../apps/uronode-ng/src/aprs/packet.ts) | APRS | Reads and builds APRS packets. | `aprs` | `aprs` |
| [src/ax25/frame.ts](../apps/uronode-ng/src/ax25/frame.ts) | AX.25 | AX.25 frames: take apart, put together, and check. | `aprs`, `packet`, `link`, `stack`, `channels`, `netrom`, `node`, `rose`, `commands`, `gateway`, `session`, `axudp`, `server` | `aprs`, `ax25`, `network` |
| [src/ax25/link.ts](../apps/uronode-ng/src/ax25/link.ts) | AX.25 | One AX.25 connection: numbering, acknowledging, sending again. | `stack`, `channels`, `netrom`, `node`, `rose` | `ax25`, `rose` |
| [src/ax25/stack.ts](../apps/uronode-ng/src/ax25/stack.ts) | AX.25 | Takes frames from every port and gives them to the right link, digipeater or service. | `aprs`, `netrom`, `node`, `rose` | `aprs`, `ax25`, `radio` |
| [src/bus.ts](../apps/uronode-ng/src/bus.ts) | Base | The app's events and its log. | `aprs`, `stack`, `channel`, `main`, `netrom`, `node`, `radio`, `rose`, `commands`, `gateway`, `session`, `stats`, `ardop`, `axudp`, `kiss`, `pk232`, `ptt`, `sixpack`, `telnet`, `vara`, `server` | `network` |
| [src/channel.ts](../apps/uronode-ng/src/channel.ts) | Links | One connected station, whatever link it came in on. | `channels`, `node`, `commands`, `gateway`, `session`, `ardop`, `pk232`, `telnet`, `vara`, `server`, `cms` | `inp3`, `linelimit`, `network`, `rawbridge`, `rose`, `winlink` |
| [src/channels.ts](../apps/uronode-ng/src/channels.ts) | Links | Radio links, NET/ROM circuits and ROSE calls as channels for the sessions. | `node`, `gateway` | `network`, `sixpack`, `winlink` |
| [src/config.ts](../apps/uronode-ng/src/config.ts) | Settings | The node's settings: what there is, the defaults, and the file. | `aprs`, `main`, `netrom`, `node`, `radio`, `rose`, `commands`, `session`, `axudp`, `kiss`, `port`, `sixpack`, `vara`, `server`, `gateway` | `aprs`, `ardop`, `ax25`, `badheaders`, `freedata`, `inp3`, `network`, `pk232`, `ptt`, `pttlost`, `radio`, `rose`, `routesave`, `sixpack`, `stats`, `telnet`, `vara`, `winlink` |
| [src/desktop/main.ts](../apps/uronode-ng/src/desktop/main.ts) | Desktop program | Starts this app as a desktop program: its name, settings file, ports and boot function. | – | – |
| [src/desktop/shell.ts](../apps/uronode-ng/src/desktop/shell.ts) | Desktop program | The Electron window around the web page; the code is in packages/common/src/shell.ts. | `main` | – |
| [src/main.ts](../apps/uronode-ng/src/main.ts) | Start-up | Starts the node, or sets a password from the command line. | `main` | `ardop`, `badheaders`, `freedata`, `inp3`, `network`, `pk232`, `pttlost`, `rose`, `sixpack`, `stats`, `telnet`, `vara`, `winlink` |
| [src/netrom/netrom.ts](../apps/uronode-ng/src/netrom/netrom.ts) | NET/ROM | Routing between nodes: NODES and INP3, packets passed on, and circuits. | `channels`, `node`, `stats` | `inp3`, `linklog`, `network`, `routesave` |
| [src/node.ts](../apps/uronode-ng/src/node.ts) | Node | The node itself: starts everything and decides what a new connection is for. | `main`, `commands`, `gateway`, `session`, `stats`, `server` | – |
| [src/radio.ts](../apps/uronode-ng/src/radio.ts) | Radio sharing | Lets several ports take turns on one radio, and tunes it on a schedule. | `node` | `radio` |
| [src/rose/packet.ts](../apps/uronode-ng/src/rose/packet.ts) | ROSE | Builds and reads ROSE packets. | `rose`, `commands` | `rose` |
| [src/rose/rose.ts](../apps/uronode-ng/src/rose/rose.ts) | ROSE | The ROSE network layer: neighbours, routes and calls. | `channels`, `node` | `rose` |
| [src/shell/commands.ts](../apps/uronode-ng/src/shell/commands.ts) | User commands | The commands a user can type at the node. | `session` | – |
| [src/shell/gateway.ts](../apps/uronode-ng/src/shell/gateway.ts) | Outgoing connections | Connects a user onward and passes the traffic both ways. | `node`, `commands`, `gateway` | `network`, `rawbridge` |
| [src/shell/help.ts](../apps/uronode-ng/src/shell/help.ts) | User commands | The help texts. | `commands` | – |
| [src/shell/session.ts](../apps/uronode-ng/src/shell/session.ts) | User sessions | Login, greeting and prompt of one user. | `main`, `node`, `commands`, `server` | – |
| [src/stats.ts](../apps/uronode-ng/src/stats.ts) | Statistics | Records what the node does and answers the Stats page. | `main`, `node`, `server` | – |
| [src/store.ts](../apps/uronode-ng/src/store.ts) | Data | Users, last logins and stations heard, in small JSON files. | `stack`, `main`, `node`, `session`, `server` | `accounts`, `aprs`, `ardop`, `ax25`, `pk232`, `radio`, `stats`, `telnet`, `vara` |
| [src/test/accounts.test.ts](../apps/uronode-ng/src/test/accounts.test.ts) | Tests | Shared accounts as the node uses them. | – | – |
| [src/test/aprs.test.ts](../apps/uronode-ng/src/test/aprs.test.ts) | Tests | APRS: positions, digipeater rules, iGate. | – | – |
| [src/test/ardop.test.ts](../apps/uronode-ng/src/test/ardop.test.ts) | Tests | The ARDOP port against a stand-in ardopcf. | – | – |
| [src/test/ax25.test.ts](../apps/uronode-ng/src/test/ax25.test.ts) | Tests | AX.25 frames, and links that lose frames. | – | – |
| [src/test/badheaders.test.ts](../apps/uronode-ng/src/test/badheaders.test.ts) | Tests | Damaged request headers do not break the web server. | – | – |
| [src/test/signin.test.ts](../apps/uronode-ng/src/test/signin.test.ts) | Tests | Who gets in, how long, and what the settings page may show. | – | – |
| [src/test/faults.test.ts](../apps/uronode-ng/src/test/faults.test.ts) | Tests | Faults that were found by reading the code: each has a test here that failed before. | – | – |
| [src/test/freedata.test.ts](../apps/uronode-ng/src/test/freedata.test.ts) | Tests | The FreeDATA port against a stand-in modem. | – | – |
| [src/test/inp3.test.ts](../apps/uronode-ng/src/test/inp3.test.ts) | Tests | INP3: link times and routes by time. | – | – |
| [src/test/keyedstop.test.ts](../apps/uronode-ng/src/test/keyedstop.test.ts) | Tests | The radio goes back to receive when the node is stopped on Windows, and at the next start after a crash. | – | – |
| [src/test/linelimit.test.ts](../apps/uronode-ng/src/test/linelimit.test.ts) | Tests | A line that never ends does not fill the memory. | – | – |
| [src/test/linklog.test.ts](../apps/uronode-ng/src/test/linklog.test.ts) | Tests | Which link closes are worth a line in the log. | – | – |
| [src/test/loginburst.test.ts](../apps/uronode-ng/src/test/loginburst.test.ts) | Tests | Wrong passwords sent at the same moment count one by one. | – | – |
| [src/test/network.test.ts](../apps/uronode-ng/src/test/network.test.ts) | Tests | Two whole nodes linked by AXUDP: NODES, users, NET/ROM, applications. | – | – |
| [src/test/pk232.test.ts](../apps/uronode-ng/src/test/pk232.test.ts) | Tests | The Pactor port against a stand-in PK-232. | – | – |
| [src/test/ptt.test.ts](../apps/uronode-ng/src/test/ptt.test.ts) | Tests | Keying the radio through HRD and rigctld, with the safety cut-off. | – | – |
| [src/test/pttlost.test.ts](../apps/uronode-ng/src/test/pttlost.test.ts) | Tests | The radio goes back to receive when HRD or rigctld is lost while it transmits. | – | – |
| [src/test/radio.test.ts](../apps/uronode-ng/src/test/radio.test.ts) | Tests | Sharing one HF radio, its schedule and its tuning. | – | – |
| [src/test/rawbridge.test.ts](../apps/uronode-ng/src/test/rawbridge.test.ts) | Tests | The bridge for programs passes every byte unchanged. | – | – |
| [src/test/rigs.ts](../apps/uronode-ng/src/test/rigs.ts) | Tests | Stand-ins for a rig control program and for VARA, and the settings of a node that uses them. | – | `keyedstop`, `pttlost` |
| [src/test/rose.test.ts](../apps/uronode-ng/src/test/rose.test.ts) | Tests | ROSE packets, and calls between two nodes. | – | – |
| [src/test/routesave.test.ts](../apps/uronode-ng/src/test/routesave.test.ts) | Tests | The NET/ROM table survives a restart. | – | – |
| [src/test/sixpack.test.ts](../apps/uronode-ng/src/test/sixpack.test.ts) | Tests | 6PACK packing, and two nodes over a stand-in radio. | – | – |
| [src/test/stats.test.ts](../apps/uronode-ng/src/test/stats.test.ts) | Tests | The Stats page. | – | – |
| [src/test/telnet.test.ts](../apps/uronode-ng/src/test/telnet.test.ts) | Tests | Who gets in over telnet, and with what rights. | – | – |
| [src/test/vara.test.ts](../apps/uronode-ng/src/test/vara.test.ts) | Tests | The VARA port against a stand-in VARA. | – | – |
| [src/test/winlink.test.ts](../apps/uronode-ng/src/test/winlink.test.ts) | Tests | The Winlink gateway against a stand-in Winlink server. | – | – |
| [src/transports/ardop.ts](../apps/uronode-ng/src/transports/ardop.ts) | Ports | ARDOP (ardopcf) as a node port. | `node` | – |
| [src/transports/axudp.ts](../apps/uronode-ng/src/transports/axudp.ts) | Ports | AX.25 over the internet: AXUDP to other nodes. | `node`, `server` | – |
| [src/transports/hold.ts](../apps/uronode-ng/src/transports/hold.ts) | Ports | Why a port on a shared radio may not send now. | `radio`, `port`, `vara` | `radio` |
| [src/transports/kiss.ts](../apps/uronode-ng/src/transports/kiss.ts) | Ports | A port on a KISS modem or TNC over TCP. | `node` | `ax25` |
| [src/transports/pk232.ts](../apps/uronode-ng/src/transports/pk232.ts) | Ports | A PK-232 as a Pactor port. | `node` | `pk232` |
| [src/transports/port.ts](../apps/uronode-ng/src/transports/port.ts) | Ports | What every radio and network port has in common. | `aprs`, `link`, `stack`, `netrom`, `node`, `axudp`, `kiss`, `sixpack`, `vara` | `aprs`, `ax25`, `radio` |
| [src/transports/ptt.ts](../apps/uronode-ng/src/transports/ptt.ts) | Rig control | Keys and tunes a radio through HRD Rig Control or Hamlib rigctld. | `main`, `radio`, `vara` | `ptt`, `pttlost` |
| [src/transports/sixpack.ts](../apps/uronode-ng/src/transports/sixpack.ts) | Ports | A 6PACK TNC as an AX.25 port. | `node` | `sixpack` |
| [src/transports/telnet.ts](../apps/uronode-ng/src/transports/telnet.ts) | Links | Telnet in (users, other systems) and out (partners). | `main`, `gateway` | `linelimit` |
| [src/transports/vara.ts](../apps/uronode-ng/src/transports/vara.ts) | Ports | VARA, Mercury, Data2G and FreeDATA as a node port; the base of the ARDOP and Pactor ports. | `node`, `ardop`, `pk232` | `ptt` |
| [src/web/server.ts](../apps/uronode-ng/src/web/server.ts) | Web console | The node's web server: sign-in, the API and the live feed. | `main` | – |
| [src/winlink/cms.ts](../apps/uronode-ng/src/winlink/cms.ts) | Winlink | Connects to a Winlink server and logs the gateway in. | `gateway` | `winlink` |
| [src/winlink/gateway.ts](../apps/uronode-ng/src/winlink/gateway.ts) | Winlink | The RMS gateway: passes a station on to Winlink. | `node` | `winlink` |
| [web/app.js](../apps/uronode-ng/web/app.js) | Web console | The node's web pages, one function in VIEWS for each. | – | – |
| [web/index.html](../apps/uronode-ng/web/index.html) | Web console | The page the node's web console runs in: sign-in, menu and an empty view. | – | – |
| [web/styles.css](../apps/uronode-ng/web/styles.css) | Web console | The look of the node's web console, dark and light. | – | – |

### DXCluster-NG

| File | Part | What it does | Used by | Tests |
|---|---|---|---|---|
| [scripts/dxcluster-ng.service](../apps/dxcluster-ng/scripts/dxcluster-ng.service) | Installing | Runs the DX cluster all the time on Linux. | – | – |
| [scripts/install-windows-task.ps1](../apps/dxcluster-ng/scripts/install-windows-task.ps1) | Installing | Runs the DX cluster all the time on Windows, without the desktop app. | – | – |
| [scripts/make-icon.js](../apps/dxcluster-ng/scripts/make-icon.js) | Scripts | Draws the app's icon without any picture program. | – | – |
| [src/accounts.ts](../apps/dxcluster-ng/src/accounts.ts) | Shared code | The suite's shared accounts; the code is in packages/common/src/accounts.ts. | `db`, `main`, `server` | – |
| [src/archive.ts](../apps/dxcluster-ng/src/archive.ts) | Program core | Copies spots and logins to MySQL, where they are kept for years. | `main`, `stats`, `server` | – |
| [src/bands.ts](../apps/dxcluster-ng/src/bands.ts) | Spots | The band plan: which band and which part of it a frequency is in. | `db`, `filter`, `mode`, `rbn`, `commands`, `watch`, `server` | `units` |
| [src/bus.ts](../apps/dxcluster-ng/src/bus.ts) | Base | The app's events and its log. | `archive`, `channel`, `ctyupdate`, `links`, `main`, `node`, `rbn`, `agw`, `telnet`, `commands`, `session`, `watch`, `server` | – |
| [src/channel.ts](../apps/dxcluster-ng/src/channel.ts) | Links | One connected station, whatever link it came in on. | `links`, `main`, `node`, `agw`, `telnet`, `session`, `server` | `linelimit` |
| [src/config.ts](../apps/dxcluster-ng/src/config.ts) | Program core | Every setting of the cluster with its default value, and the file they are kept in. | `archive`, `links`, `main`, `node`, `agw`, `server` | `alerts`, `badheaders`, `countries`, `ctyupdate`, `network`, `stats`, `web` |
| [src/countries.ts](../apps/dxcluster-ng/src/countries.ts) | Spots | The country filters of the web page and the API. | `server` | `countries` |
| [src/ctyupdate.ts](../apps/dxcluster-ng/src/ctyupdate.ts) | Spots | Keeps the country file (cty.dat) up to date. | `main`, `server` | – |
| [src/db.ts](../apps/dxcluster-ng/src/db.ts) | Program core | The database: users, spots, WWV, announcements, mail, watch lists and logins. | `links`, `main`, `node`, `commands`, `session`, `watch`, `server` | `alerts`, `stats`, `web` |
| [src/desktop/main.ts](../apps/dxcluster-ng/src/desktop/main.ts) | Desktop program | Starts this app as a desktop program: its name, settings file, ports and boot function. | – | – |
| [src/desktop/shell.ts](../apps/dxcluster-ng/src/desktop/shell.ts) | Desktop program | The Electron window around the web page; the code is in packages/common/src/shell.ts. | `main` | – |
| [src/filter.ts](../apps/dxcluster-ng/src/filter.ts) | Spots | The user's filters: what they accept and reject. | `node`, `commands`, `session` | `countries`, `units` |
| [src/flags.ts](../apps/dxcluster-ng/src/flags.ts) | Spots | Which flag belongs to which country. | `countries`, `server` | `countries`, `units` |
| [src/links.ts](../apps/dxcluster-ng/src/links.ts) | Node network | One link to a partner node: the handshake, and every PC line in and out. | `main`, `node`, `session` | – |
| [src/main.ts](../apps/dxcluster-ng/src/main.ts) | Program core | Starts the cluster and stops it again. | `main` | `alerts`, `badheaders`, `countries`, `ctyupdate`, `network`, `stats`, `web` |
| [src/mode.ts](../apps/dxcluster-ng/src/mode.ts) | Spots | Which mode a spot is in. | `db`, `watch`, `server` | `alerts` |
| [src/node.ts](../apps/dxcluster-ng/src/node.ts) | Program core | The cluster itself: who is here, which nodes there are, and passing traffic on. | `archive`, `ctyupdate`, `links`, `main`, `rbn`, `stats`, `session`, `watch`, `server` | – |
| [src/notify.ts](../apps/dxcluster-ng/src/notify.ts) | Alerts | Sends an alert by email or to a phone or another program. | `db`, `watch`, `server` | – |
| [src/prefix.ts](../apps/dxcluster-ng/src/prefix.ts) | Spots | Which country a call is in, from cty.dat. | `archive`, `countries`, `ctyupdate`, `db`, `filter`, `main`, `node`, `stats`, `commands`, `watch`, `server` | `alerts`, `countries`, `ctyupdate`, `units` |
| [src/protocol.ts](../apps/dxcluster-ng/src/protocol.ts) | Node network | Makes and reads the PC lines nodes say to each other. | `links`, `main`, `node`, `commands`, `session`, `server` | `units` |
| [src/rbn.ts](../apps/dxcluster-ng/src/rbn.ts) | Spots | Spots from the Reverse Beacon Network, for the users who want them. | `main`, `server` | – |
| [src/stats.ts](../apps/dxcluster-ng/src/stats.ts) | Web console | Counts spots and logins for the Stats page. | `main`, `server` | `stats` |
| [src/test/alerts.test.ts](../apps/dxcluster-ng/src/test/alerts.test.ts) | Tests | Watch lists and the alerts they send. | – | – |
| [src/test/badheaders.test.ts](../apps/dxcluster-ng/src/test/badheaders.test.ts) | Tests | Damaged request headers do not break the web server. | – | – |
| [src/test/signin.test.ts](../apps/dxcluster-ng/src/test/signin.test.ts) | Tests | Who gets in, how long, and what the settings page may show. | – | – |
| [src/test/faults.test.ts](../apps/dxcluster-ng/src/test/faults.test.ts) | Tests | Faults that were found by reading the code: each has a test here that failed before. | – | – |
| [src/test/countries.test.ts](../apps/dxcluster-ng/src/test/countries.test.ts) | Tests | The country filters. | – | – |
| [src/test/ctyupdate.test.ts](../apps/dxcluster-ng/src/test/ctyupdate.test.ts) | Tests | Updating the country file. | – | – |
| [src/test/linelimit.test.ts](../apps/dxcluster-ng/src/test/linelimit.test.ts) | Tests | A line that never ends does not fill the memory. | – | – |
| [src/test/loginburst.test.ts](../apps/dxcluster-ng/src/test/loginburst.test.ts) | Tests | Wrong passwords sent at the same moment count one by one. | – | – |
| [src/test/network.test.ts](../apps/dxcluster-ng/src/test/network.test.ts) | Tests | Two whole nodes linked over telnet, with a user on each. | – | – |
| [src/test/stats.test.ts](../apps/dxcluster-ng/src/test/stats.test.ts) | Tests | The Stats page. | – | – |
| [src/test/units.test.ts](../apps/dxcluster-ng/src/test/units.test.ts) | Tests | The small parts: countries, filters, bands, PC lines, dates, locators and commands. | – | – |
| [src/test/web.test.ts](../apps/dxcluster-ng/src/test/web.test.ts) | Tests | What users and the sysop can reach on the web page. | – | – |
| [src/transports/agw.ts](../apps/dxcluster-ng/src/transports/agw.ts) | Links | AX.25 radio connections through an AGWPE engine (Direwolf, SoundModem, BPQ). | `main` | – |
| [src/transports/telnet.ts](../apps/dxcluster-ng/src/transports/telnet.ts) | Links | Telnet in (users, other systems) and out (partners). | `main` | `linelimit` |
| [src/user/commands.ts](../apps/dxcluster-ng/src/user/commands.ts) | User session | Every command a user can type. | `session` | `units` |
| [src/user/help.ts](../apps/dxcluster-ng/src/user/help.ts) | User session | The help texts. A new command needs one here. | `commands` | – |
| [src/user/session.ts](../apps/dxcluster-ng/src/user/session.ts) | User session | One connection: login, greeting and the prompt. | `main`, `commands`, `server` | – |
| [src/util.ts](../apps/dxcluster-ng/src/util.ts) | Program core | Dates, callsigns, locators, distances and the sun. | `links`, `node`, `protocol`, `commands`, `session`, `watch` | `units` |
| [src/watch.ts](../apps/dxcluster-ng/src/watch.ts) | Alerts | The watch lists: which spots a user wants to be told about. | `main`, `server` | `alerts` |
| [src/web/server.ts](../apps/dxcluster-ng/src/web/server.ts) | Web console | The cluster's web server: sign-in, the API and the live feed. | `main` | – |
| [web/app.js](../apps/dxcluster-ng/web/app.js) | Web console | The cluster's web pages, one function in VIEWS for each. | – | – |
| [web/index.html](../apps/dxcluster-ng/web/index.html) | Web console | The page the cluster's web console runs in: sign-in, menu and an empty view. | – | – |
| [web/styles.css](../apps/dxcluster-ng/web/styles.css) | Web console | The look of the cluster's web console, dark and light. | – | – |

### Chat-NG

| File | Part | What it does | Used by | Tests |
|---|---|---|---|---|
| [scripts/chat-ng.service](../apps/chat-ng/scripts/chat-ng.service) | Installing | Runs the chat server all the time on Linux. | – | – |
| [scripts/install-windows-task.ps1](../apps/chat-ng/scripts/install-windows-task.ps1) | Installing | Runs the chat server all the time on Windows, without the desktop app. | – | – |
| [scripts/make-icon.js](../apps/chat-ng/scripts/make-icon.js) | Scripts | Draws the app's icon without any picture program. | – | – |
| [src/accounts.ts](../apps/chat-ng/src/accounts.ts) | Shared code | The suite's shared accounts; the code is in packages/common/src/accounts.ts. | `main`, `store`, `server` | – |
| [src/bus.ts](../apps/chat-ng/src/bus.ts) | Base | The app's events and its log. | `channel`, `chat`, `link`, `main`, `session`, `stats`, `telnet`, `server` | – |
| [src/channel.ts](../apps/chat-ng/src/channel.ts) | Links | One connected station, whatever link it came in on. | `link`, `session`, `telnet`, `server` | `linelimit` |
| [src/chat.ts](../apps/chat-ng/src/chat.ts) | Program core | The chat itself: who is on, topics, and what chat servers say to each other. | `commands`, `link`, `main`, `session`, `stats`, `server` | `stats` |
| [src/commands.ts](../apps/chat-ng/src/commands.ts) | User session | Every command a user can type. | `session`, `server` | – |
| [src/config.ts](../apps/chat-ng/src/config.ts) | Program core | Every setting of the chat server with its default value, and the file they are kept in. | `chat`, `commands`, `link`, `main`, `server` | `badheaders`, `chat`, `stats`, `suite`, `terminal` |
| [src/desktop/main.ts](../apps/chat-ng/src/desktop/main.ts) | Desktop program | Starts this app as a desktop program: its name, settings file, ports and boot function. | – | – |
| [src/desktop/shell.ts](../apps/chat-ng/src/desktop/shell.ts) | Desktop program | The Electron window around the web page; the code is in packages/common/src/shell.ts. | `main` | – |
| [src/link.ts](../apps/chat-ng/src/link.ts) | Links | Calls other chat servers, and answers when they call. | `chat`, `main`, `session` | – |
| [src/main.ts](../apps/chat-ng/src/main.ts) | Program core | Starts the chat server and stops it again. | `main` | `badheaders`, `chat`, `stats`, `suite`, `terminal` |
| [src/session.ts](../apps/chat-ng/src/session.ts) | User session | One telnet connection: login, then chatting. | `main`, `server` | – |
| [src/stats.ts](../apps/chat-ng/src/stats.ts) | Program core | What the chat server counts for its Stats page. | `chat`, `main`, `server` | – |
| [src/store.ts](../apps/chat-ng/src/store.ts) | Program core | The users and the last hours of chat, in two JSON files. | `chat`, `main`, `session`, `server` | `stats`, `suite`, `terminal` |
| [src/test/badheaders.test.ts](../apps/chat-ng/src/test/badheaders.test.ts) | Tests | Damaged request headers do not break the web server. | – | – |
| [src/test/signin.test.ts](../apps/chat-ng/src/test/signin.test.ts) | Tests | Who gets in, how long, and what the settings page may show. | – | – |
| [src/test/chat.test.ts](../apps/chat-ng/src/test/chat.test.ts) | Tests | Two whole chat servers that are linked, and a stand-in BPQ chat server. | – | – |
| [src/test/linelimit.test.ts](../apps/chat-ng/src/test/linelimit.test.ts) | Tests | A line that never ends does not fill the memory. | – | – |
| [src/test/loginburst.test.ts](../apps/chat-ng/src/test/loginburst.test.ts) | Tests | Wrong passwords sent at the same moment count one by one. | – | – |
| [src/test/stats.test.ts](../apps/chat-ng/src/test/stats.test.ts) | Tests | The Stats page. | – | – |
| [src/test/suite.test.ts](../apps/chat-ng/src/test/suite.test.ts) | Tests | The Settings screen: one app reaching another with the suite key. | – | – |
| [src/test/terminal.test.ts](../apps/chat-ng/src/test/terminal.test.ts) | Tests | The Terminal page. | – | – |
| [src/transports/telnet.ts](../apps/chat-ng/src/transports/telnet.ts) | Links | Telnet in (users, other systems) and out (partners). | `link`, `main` | `linelimit` |
| [src/web/server.ts](../apps/chat-ng/src/web/server.ts) | Web console | The chat's web server: sign-in, the API and the live chat. | `main` | – |
| [web/app.js](../apps/chat-ng/web/app.js) | Web console | The chat's web pages, one function in VIEWS for each. | – | – |
| [web/index.html](../apps/chat-ng/web/index.html) | Web console | The page the chat's web console runs in: sign-in, menu and an empty view. | – | – |
| [web/styles.css](../apps/chat-ng/web/styles.css) | Web console | The look of the chat's web console, dark and light. | – | – |

### Shared code

| File | Part | What it does | Used by | Tests |
|---|---|---|---|---|
| [src/access.ts](../packages/common/src/access.ts) | Shared code | Passwords, the lock-out after wrong ones, and keeping secrets out of the browser. | `accounts`, `setup cli`, the sign-in code of all apps | `access`; `signin`, `loginburst` in all apps |
| [src/accounts.ts](../packages/common/src/accounts.ts) | Shared code | One password per callsign for all the apps, in one small database. | `chat-ng accounts`, `dxcluster-ng accounts`, `fbb-ng accounts`, `uronode-ng accounts`, `setup cli` | `setup setup` |
| [src/lzhuf.ts](../packages/common/src/lzhuf.ts) | Shared code | LZHUF compression. FBB-NG and DigiStation both use this copy. | `fbb-ng lzhuf` | – |
| [src/sevenplus.ts](../packages/common/src/sevenplus.ts) | Shared code | 7PLUS files. FBB-NG and DigiStation both use this copy. | `fbb-ng codec` | – |
| [src/shell.ts](../packages/common/src/shell.ts) | Shared code | The desktop app: window, tray icon, and running as a service. | `chat-ng shell`, `dxcluster-ng shell`, `fbb-ng shell`, `uronode-ng shell` | – |
| [src/stats.ts](../packages/common/src/stats.ts) | Shared code | Notes what happens, copies it to MySQL, and counts it for the Stats pages. | `chat-ng config`, `chat-ng stats`, `fbb-ng config`, `fbb-ng stats`, `uronode-ng config`, `uronode-ng stats` | `uronode-ng stats` |
| [src/stopfile.ts](../packages/common/src/stopfile.ts) | Shared code | Asks an app on Windows to stop by itself, before force is used. | `shell`, `chat-ng main`, `dxcluster-ng main`, `fbb-ng main`, `uronode-ng main` | `uronode-ng keyedstop` |
| [src/suite.ts](../packages/common/src/suite.ts) | Shared code | What the apps of a station have in common, and how it gets into each app's settings file. | `accounts`, `suitehub`, `setup apply`, `setup configs` | – |
| [src/suitehub.ts](../packages/common/src/suitehub.ts) | Shared code | The server side of the Settings screen, and how the apps on one computer reach each other. | `chat-ng server`, `dxcluster-ng server`, `fbb-ng server`, `uronode-ng server` | – |
| [src/test/access.test.ts](../packages/common/src/test/access.test.ts) | Tests | Passwords, the lock-out, and the ports for tests. | – | – |
| [src/test/ports.ts](../packages/common/src/test/ports.ts) | Tests | Gives every test ports that no other test uses. | the tests of all apps | `access` |
| [web/accounts.js](../packages/common/web/accounts.js) | Shared web pages | The shared accounts card, and the menu to the other apps. | – | – |
| [web/stats.css](../packages/common/web/stats.css) | Shared web pages | The look of the Stats pages. | – | – |
| [web/stats.js](../packages/common/web/stats.js) | Shared web pages | The parts the Stats pages are made of: charts, tables and the buttons for the range. | – | – |
| [web/suite-apps.js](../packages/common/web/suite-apps.js) | Shared web pages | The settings of each app on the Settings screen. A new setting of an app needs a field here. | – | – |
| [web/suite-settings.css](../packages/common/web/suite-settings.css) | Shared web pages | The look of the Settings screen. | – | – |
| [web/suite-settings.js](../packages/common/web/suite-settings.js) | Shared web pages | The Settings screen for the whole station. | – | – |

### Setup and landing page

| File | Part | What it does | Used by | Tests |
|---|---|---|---|---|
| [src/apply.ts](../packages/setup/src/apply.ts) | Setup | Writes the station into the apps' settings files, and starts and stops the apps. Runs as root or SYSTEM. | `cli` | `suite` |
| [src/cli.ts](../packages/setup/src/cli.ts) | Setup | packet-suite-setup: the questions, and the first settings of every app. | – | – |
| [src/configs.ts](../packages/setup/src/configs.ts) | Setup | Passes on suite.ts from packages/common, where the settings are made. | `cli`, `portal` | `setup`, `suite` |
| [src/portal.ts](../packages/setup/src/portal.ts) | Setup | The landing page of the station on port 8070. | – | `setup` |
| [src/test/menus.test.ts](../packages/setup/src/test/menus.test.ts) | Tests | The side menus of the four web consoles. | – | – |
| [src/test/setup.test.ts](../packages/setup/src/test/setup.test.ts) | Tests | The settings that setup makes, and the program itself. | – | – |
| [src/test/suite.test.ts](../packages/setup/src/test/suite.test.ts) | Tests | The station: writing only what changed, and upgrades. | – | – |

### Installers, statistics and scripts

| File | Part | What it does | Used by | Tests |
|---|---|---|---|---|
| [grafana/mkpacket.py](../grafana/mkpacket.py) | Statistics | Makes the Grafana dashboard for the statistics in MySQL. | – | – |
| [installer/linux/build-deb.sh](../installer/linux/build-deb.sh) | Installing | Makes the Linux package. | – | – |
| [installer/linux/postinst](../installer/linux/postinst) | Installing | What the Linux package does after its files are there. | – | – |
| [installer/linux/postrm](../installer/linux/postrm) | Installing | What the Linux package does after its files are gone. | – | – |
| [installer/linux/prerm](../installer/linux/prerm) | Installing | What the Linux package does before its files go. | – | – |
| [installer/windows/build-win.js](../installer/windows/build-win.js) | Installing | Makes the Windows installer. | – | – |
| [installer/windows/packet-suite-setup.cmd](../installer/windows/packet-suite-setup.cmd) | Installing | Starts the setup on Windows as administrator. | – | – |
| [installer/windows/packet-suite.nsi](../installer/windows/packet-suite.nsi) | Installing | The Windows installer itself. | – | – |
| [installer/windows/services.ps1](../installer/windows/services.ps1) | Installing | The tasks and firewall rules on Windows. | – | – |
| [scripts/check-comments.js](../scripts/check-comments.js) | Scripts – Checks | Checks that every source file of the suite has the banner and its code is commented. | – | – |
| [scripts/radio-pc/Check-Radio-PC.ps1](../scripts/radio-pc/Check-Radio-PC.ps1) | Radio PC | Finds out why the node cannot reach the radio programs. Changes nothing. | – | – |
| [scripts/radio-pc/Setup-Radio-PC-for-ARDOP.ps1](../scripts/radio-pc/Setup-Radio-PC-for-ARDOP.ps1) | Radio PC | Installs ARDOP for the node. | – | – |
| [scripts/radio-pc/Setup-Radio-PC-for-Direwolf.ps1](../scripts/radio-pc/Setup-Radio-PC-for-Direwolf.ps1) | Radio PC | Installs Direwolf for the node, for packet with a sound card. | – | – |
| [scripts/radio-pc/Setup-Radio-PC-for-Mercury.ps1](../scripts/radio-pc/Setup-Radio-PC-for-Mercury.ps1) | Radio PC | Installs Mercury for the node. | – | – |
| [scripts/radio-pc/Setup-Radio-PC-for-PK232.ps1](../scripts/radio-pc/Setup-Radio-PC-for-PK232.ps1) | Radio PC | Passes a PK-232 on its COM port to the node. | – | – |
| [scripts/radio-pc/Setup-Radio-PC-for-node.ps1](../scripts/radio-pc/Setup-Radio-PC-for-node.ps1) | Radio PC | Opens VARA and the keying of the radio to the node, and to nobody else. | – | – |

## Comments and banners

Every source file starts with the same banner. A new file gets it too:

```
/**
 * File Name example.ts
 * NA7KR Packet Suite - FBB-NG
 * Copyright (c) 2026 NA7KR
 *
 * (the GPL text, as in every other file)
 */
/*
 * Part of : Forwarding
 * Purpose : One line that says what the file is for.
 *
 * Anything more a reader needs: how it works, protocols, sources.
 */
```

- The second line is fixed for each folder; `PARTS` in `scripts/check-comments.js` has the list.
- Shell, PowerShell, Python and service files use `#`, web pages `<!-- -->` after the doctype. A `#!` line stays first.
- JSON, data and picture files have no banner: the format has no comments.
- Every class, type and method has a comment that says what it is for, and what must not be broken.
- When you add, move or remove a file, or change what it does, change its banner and this guide too.
- `node scripts/check-comments.js` finds missing or different banners and missing comments. Run it before each release.
  It cannot tell whether a comment is still *right*: read the comments of the code you changed.
