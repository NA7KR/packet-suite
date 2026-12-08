# One Settings screen for the whole suite

The four apps (FBB-NG, URONode-NG, DXCluster-NG, Chat-NG) each had their own Settings page, and the shared
things (call, SSIDs, aliases, ports, locator …) were only set once by `packet-suite-setup`, then had to be kept
in step by hand in four places. Now every console's **Settings** page is the same screen for the whole station.

## What the sysop sees

**Settings** (same place in every console's side menu) has tabs:

| Tab | What is on it |
|---|---|
| **Station** | Callsign, name, QTH, locator, postcode, BBS address (hierarchy), host name, web consoles on the LAN or this computer only, one password for all apps, update check. **Apps on this station**: one row per app with an **on/off switch**, SSID (→ the call it answers on), NET/ROM alias, telnet port, web port, running or not, and a link to its console. |
| **BBS · Chat · Cluster · Node** (A–Z, as the side menus) | That app's own settings: every card its old Settings page had, in the same order. At the top, its line from the Station table (call, alias, ports: edit them here or there, they are one value). **Connections** card: how the node and this app reach each other (below). Links to the app's other setup pages (BBS Forwarding, Node Ports, Cluster and Chat Links), which stay where they are. |

- The screen opens on the tab of the console you are in. One **Save** button saves everything changed on all tabs.
- An app that is **off** has a greyed tab ("off: switch it on under Station") and no Save for its settings; it
  disappears from the app switcher (top left), the landing page and the node's connections.
- Settings that belong to the station (the call, SSIDs, aliases, ports, QTH, locator, sysop, web LAN/local,
  shared accounts file) are shown once, on Station / the app's own line, and no longer as separate fields in each
  app's cards, so they cannot disagree.
- **Raw JSON** per app (as before) and **Restart** per app are in each tab's header.

### Connections, shown on both sides

When the node connects users to an app on the same computer, the one setting shows in two places:

- **Node tab → Connections**: one row per app (BBS, Chat, Cluster): on/off, the app's NET/ROM call and alias
  (`SALBBS:N0ABC-1`), the node command users type (`BBS`, at least 3 letters), the app's telnet port, and whether
  the app lets the node log users in by callsign (trusted host 127.0.0.1).
- **BBS / Chat / Cluster tab → Connections**: the same row for that app ("Reached from the node as …").

It is one value in the screen, so changing it on either tab changes the other at once, and Save writes both
apps' files: the node's `applications` and `aliases` entries for that app, and the app's `telnet.trustedHosts`.
Applications and aliases the sysop added that point anywhere else are left alone.

## Turning apps on and off

The switch on Station writes the station file; then the **apply** step (below) starts and enables the app
(`systemctl enable --now`, or registers its Windows scheduled task and firewall rules), or stops and disables it.
Its data and settings stay, so switching it back on brings it back as it was. At least one app stays on. If you
switch off the app whose console you are in, Save asks first; use another app's console afterwards.

## How it works

- **One station file**: `<data root>/packet-suite/setup.json` (`/var/lib/packet-suite`, or
  `C:\ProgramData\PacketSuite\packet-suite`) — the file `packet-suite-setup` already writes, with two new parts:
  `connect` (the connections above) and `applied` (what was last written into the apps' files).
  Each app keeps its own settings file (`fbb.json`, `uronode.json`, `dxcluster.json`, `chat.json`), so each app
  still runs on its own and nothing in an app's start-up changed.
- **Same screen in every console**: the screen is `packages/common/web/suite-settings.js` (+ `.css`) and
  `suite-apps.js` (the four apps' cards: the old Settings pages, moved out of each `app.js`), copied into every
  app's web folder at build like `accounts.js` and `stats.js`.
- **Reaching the other apps**: every app's web server answers `/api/suite` (station + all apps) and forwards
  `/api/suite/to/<app>/…` to that app's own `/api/…` on this computer, so a tab's Save, Test and Check-now buttons
  use the app's own API, which saves and applies as before. The apps trust each other on 127.0.0.1 with a
  **suite key** (`packet-suite/suite.key`, readable by group `packet` on Linux, SYSTEM on Windows), sent in a
  header; only a signed-in sysop's request is forwarded, and the target logs it under the sysop's call.
- **Apply** (`packages/setup/dist/apply.js`, root on Linux / SYSTEM on Windows) reads the station file and:
  1. writes into each app's file **only the station values that changed** since the last apply (backup of each
     file first, `.bak-<time>`), so a value a sysop had made different in one app (e.g. a longer QTH in the BBS) is
     never overwritten unless it is changed on the Station tab;
  2. starts/enables apps switched on, stops/disables apps switched off;
  3. restarts the apps whose files it changed; writes `apply-result.json`, which the screen shows.
  On Linux the consoles (not root) ask for it by writing `apply.request`; a systemd path unit
  (`packet-suite-apply.path`) runs it. On Windows the console runs the SYSTEM scheduled task
  `\PacketSuite\packet-suite-apply` (its own process, so stopping the app that asked does not stop it), which
  calls `services.ps1 sync`.
- **Landing page / switcher** list only the apps that are on.

## Upgrades from 0.1.24 and older

- Stations set up with `packet-suite-setup` already have `setup.json`; on upgrade the installer runs
  `apply.js --migrate`, which **backs up** `setup.json` and all four app files into
  `packet-suite/backup-<time>/`, fills in `connect` from the node's current applications/aliases, and records
  `applied` = what the files hold now. Nothing in the apps' files changes until the sysop saves.
- Stations without `setup.json` (set up by hand) get one made from their four files the same way (call from the
  node's call, SSIDs from each app's call, ports, QTH/locator from the node or BBS, apps = the files present).
- `packet-suite-setup` keeps working as before (it still writes everything it asks); it now keeps the node's own
  applications/aliases and other trusted hosts instead of replacing the lists.

## Not changed

- Each app's other setup pages (Forwarding partners, node Ports, cluster/chat Links, Users) stay on their own
  pages; Settings links to them.
- DigiStation (apps/digistation) is not part of this.
