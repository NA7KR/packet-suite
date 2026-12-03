# Chat-NG

A packet radio chat server in the style of G8BPQ's BPQ Chat, for Windows and Linux, written in Node.js / TypeScript. It links with LinBPQ / BPQ32 chat servers using their node-to-node protocol, so users on Chat-NG and on BPQ chat nodes talk together.

- **Topics** (`/T name`), private messages (`/S CALL text`), `/U` users, `/P` links, `/K` known nodes, `/HISTORY n`, `/A /E /TIME /SHOWNAMES /KEEPALIVE`: the BPQ Chat command set.
- **Telnet** users (port 3600). Through a packet node on a trusted address (URONode-NG's `CHAT` alias on 127.0.0.1) the callsign is enough; from the internet a password is needed.
- **Web page** (port 8078): chat with topics and a user list, plus links, users, log and settings for the sysop.
- **Links** to other chat servers over telnet: straight to another Chat-NG, to a BPQ node's telnet port (login, then `C <node>` steps and the chat alias), as BPQ's connect script does. A link comes up while someone is on the chat and closes after the last user leaves, one try at a time, two minutes apart after a failure. A node already reached through one link is never linked a second way.
- **Stats page** for every signed-in user: messages (here and from linked nodes), talkers, topics, logins, linked chat nodes and how long they were up, by day, week, month, year or all years (UTC); logins by user for the sysop. Settings → MySQL archive keeps the history in MySQL / MariaDB for years ([set-up, Grafana and schema](../../docs/stats-mysql-grafana.md)).
- **Shared accounts** with FBB-NG, DXCluster-NG and URONode-NG (one password per call; Users → Shared accounts), and the app menu under the name at the top left.
- **Desktop app** (Electron) with a tray icon and "run as a service", like the other three.

## The link protocol

Frames are lines: Ctrl-A, a type letter, then fields separated by spaces.

| Frame | Meaning |
|---|---|
| `^AD<node> <user> <text>` | text for a topic |
| `^AJ<node> <user> <name> <qth>` / `^AL…` | user joined / left |
| `^AI<node> <user> <name> <qth>` | name / QTH changed |
| `^AN<node> <node2> <alias> [version]` / `^AQ<node> <node2>` | node2 reachable / gone |
| `^AS<node> <from> <to> <text>` | private text |
| `^AT<node> <user> <topic>` | topic change |
| `^AK…` `^AP…` `^AR…` | keepalive, poll, poll response |

Set-up: the caller reaches the other chat server, which sends `[BPQChatServer-x]`; the caller sends `*RTL` and gets `OK`, then both send what they know.

## Run

```
npm ci
npm run build
node dist/main.js --data ./data
```

The first start writes `data/chat.json` and `data/INITIAL-SYSOP-PASSWORD.txt`. Set the callsign and alias under Settings.

Linux service: `scripts/chat-ng.service`. Windows: `npm run dist:win` for an installer, or `scripts/install-windows-task.ps1`.

Tests: `npm test` (two linked servers, a fake BPQ chat calling in, and a call out to a fake BPQ node with a login and connect script).
