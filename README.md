# Packet Terminal

A modern packet-radio terminal for **Windows and Linux** with **automatic 7PLUS**.

- **Telnet** to BBSes and nodes (BPQ, JNOS, FBB, LinFBB …), with optional auto-login (password stored encrypted).
- **AGW** connected sessions through Direwolf, UZ7HO SoundModem, BPQ's AGW port or AGW Packet Engine, digipeaters included.
- **Serial TNC** in terminal/command mode (KPC, PK-232, TNC-2 clones …), with RTS/CTS.
- **Monitor** tab that shows everything heard on the AGW engine's radio ports.
- Several sessions at once in tabs, command history, per-session log files.

## Auto 7PLUS

Read a message that carries a 7PLUS file and the terminal doesn't fill with code lines: each part
is pulled out of the stream, saved to `7plus/incoming` (same names 7plus.exe uses, `name.p01` …),
and the file is decoded into `Downloads` as soon as the last part arrives. Parts can come in any
order, over different sessions, or across restarts. A bad line is reported with its part number
so you can read that part again; the better copy is kept.

- **⇡ Send 7PLUS** encodes a file and sends it on the current session. Text before/after each
  part (e.g. `SB 7PLUS @ WW` … `/EX`) is set in Settings, with `%O %N %P %Q %C` placeholders.
- **Decode files…** decodes `.7pl`/`.pNN` files (or whole captured logs) from disk.
- **Encode file…** writes `.7pl`/`.pNN` files to `7plus/outgoing`.

The codec is a TypeScript port of 7PLUS 2.25 (DG1BBQ). Its output matches the original
byte for byte (the tests check this against files the original produced). Correction files
(`.err`/`.cor`) are not handled yet.

## Run it from VS Code

1. Install Node.js 20+ and open this folder in VS Code.
2. `npm install`, then `npx electron node_modules/electron/install.js` if npm skipped Electron's download.
3. **Run and Debug → "Run Packet Terminal"** (F5). "App + Fake BBS" also starts a local test BBS
   (telnet `127.0.0.1:2323`, AGW `127.0.0.1:18000`) that serves a 4-part 7PLUS file with `R 1`.

```
npm test             # 7PLUS codec + stream tests
npx electron scripts/smoke.js   # drives the real app against the fake BBS
```

## Build installers

| Target | Command | Output in `release/` |
|---|---|---|
| Windows | `npm run dist:win` | NSIS installer + portable `.exe` |
| Linux | `npm run dist:linux` (run on Linux) | AppImage, `.deb`, `.tar.gz` |

Linux packages are best built on a Linux machine (or WSL). For serial ports on Linux, add yourself
to the `dialout` group: `sudo usermod -aG dialout $USER`.

## Where things go

Settings live in the app's user-data folder. Downloads, 7PLUS parts and logs go to
`Documents/Packet Terminal` by default (changeable in Settings).
