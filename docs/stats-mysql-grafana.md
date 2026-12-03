# Stats, the MySQL archive and Grafana

All four apps (DXCluster-NG, URONode-NG, FBB-NG, Chat-NG) have a **Stats** page in their web console: Day, Week,
Month, Year and All years, in UTC, for every signed-in user. "Logins by user" is shown to the sysop only.

Out of the box each app keeps its history in its own SQLite file:

| App | Where | How long |
|---|---|---|
| DXCluster-NG | `dxcluster.db` (spots, connects) | spots for Settings → Spots → keep days (60) |
| URONode-NG | `stats.db` in the data folder | about a year (400 days) |
| FBB-NG | the `stat_events` table in `fbb.db` | about a year (400 days) |
| Chat-NG | `stats.db` in the data folder | about a year (400 days) |

Nothing has to be set up for that. The **MySQL archive** is optional: it copies the history to MySQL or MariaDB,
where nothing is ever deleted, so the Stats page can show years, and Grafana (or anything else) can read it.

## 1. Make a database and an account

On the MySQL / MariaDB server, as root. One database per app is simplest (several stations can share one: every row
carries the app's callsign). Replace `192.168.1.20` with the address the packet apps connect **from**, and choose
your own passwords.

```sql
-- URONode-NG
CREATE DATABASE IF NOT EXISTS uronode CHARACTER SET utf8mb4 COLLATE utf8mb4_general_ci;
CREATE USER IF NOT EXISTS 'uronode_ng'@'192.168.1.20' IDENTIFIED BY 'choose-a-password';
GRANT SELECT, INSERT, UPDATE, DELETE, CREATE, INDEX, ALTER ON uronode.* TO 'uronode_ng'@'192.168.1.20';

-- FBB-NG
CREATE DATABASE IF NOT EXISTS fbb CHARACTER SET utf8mb4 COLLATE utf8mb4_general_ci;
CREATE USER IF NOT EXISTS 'fbb_ng'@'192.168.1.20' IDENTIFIED BY 'choose-a-password';
GRANT SELECT, INSERT, UPDATE, DELETE, CREATE, INDEX, ALTER ON fbb.* TO 'fbb_ng'@'192.168.1.20';

-- Chat-NG
CREATE DATABASE IF NOT EXISTS chat CHARACTER SET utf8mb4 COLLATE utf8mb4_general_ci;
CREATE USER IF NOT EXISTS 'chat_ng'@'192.168.1.20' IDENTIFIED BY 'choose-a-password';
GRANT SELECT, INSERT, UPDATE, DELETE, CREATE, INDEX, ALTER ON chat.* TO 'chat_ng'@'192.168.1.20';

-- DXCluster-NG
CREATE DATABASE IF NOT EXISTS dxcluster CHARACTER SET utf8mb4 COLLATE utf8mb4_general_ci;
CREATE USER IF NOT EXISTS 'dxcluster_ng'@'192.168.1.20' IDENTIFIED BY 'choose-a-password';
GRANT SELECT, INSERT, UPDATE, DELETE, CREATE, INDEX, ALTER ON dxcluster.* TO 'dxcluster_ng'@'192.168.1.20';
```

The server must accept connections from that address (MariaDB on Debian listens on 127.0.0.1 only until
`bind-address` in `/etc/mysql/mariadb.conf.d/50-server.cnf` is changed), and port 3306 must be open between them.
The apps make their tables themselves (schema below); you don't have to.

## 2. Switch it on in each app

Web console → **Settings → MySQL archive**:

1. Fill in Server, Port (3306), Database, User and Password.
2. **Test connection**: it connects, creates the table if it is missing, and says how many rows are there.
3. Tick **Copy … to MySQL / MariaDB** and **Save**. No restart is needed.

The card then shows how far the copy is ("N rows in MySQL, all copied"). Everything the app still has in SQLite
is sent first, then new rows every 15 seconds. If MySQL is down, rows wait in SQLite and go when it is back (SQLite
never deletes rows that were not copied yet). While the archive is on and connected, the Stats page reads from MySQL.

The same settings are in each app's JSON file under `"mysql"` (stop the app before editing the file by hand):

```json
"mysql": { "enabled": true, "host": "192.168.1.5", "port": 3306, "user": "uronode_ng", "password": "…", "database": "uronode" }
```

The password is never sent back to the browser: the Settings page shows dots, and saving the dots keeps it.

## 3. Grafana (optional)

1. Give Grafana's MySQL account read access (replace the address with the Grafana server's):

   ```sql
   GRANT SELECT ON uronode.*   TO 'grafana_ro'@'192.168.1.30';
   GRANT SELECT ON fbb.*       TO 'grafana_ro'@'192.168.1.30';
   GRANT SELECT ON chat.*      TO 'grafana_ro'@'192.168.1.30';
   GRANT SELECT ON dxcluster.* TO 'grafana_ro'@'192.168.1.30';
   ```

2. In Grafana add a **MySQL** data source with that account (Connections → Data sources), session timezone
   `+00:00` (the tables are in UTC). Note its **UID**.
3. Make the dashboard: `python3 grafana/mkpacket.py na7kr-packet.json`. At the top of the script, `DS` is the
   data source UID and `DXC, NODE, BBS, CHAT` are the database names; change them if yours differ.
4. Dashboards → New → Import → upload `na7kr-packet.json` (or put it in a file-provisioned dashboards folder).

The dashboard "NA7KR Packet" has a row per app: totals for the chosen time range, bar charts over time, and top lists.

## Schema

### URONode-NG, FBB-NG and Chat-NG: `events`

One row per thing that happened. The same table in all three (code: `packages/common/src/stats.ts`).

```sql
CREATE TABLE IF NOT EXISTS events (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  node VARCHAR(16) NOT NULL COMMENT 'the app''s callsign',
  src_id BIGINT UNSIGNED NOT NULL,           -- the row's id in the app's SQLite
  ts DATETIME NOT NULL COMMENT 'UTC',
  type VARCHAR(12) NOT NULL,
  `call` VARCHAR(20) NOT NULL DEFAULT '',
  a VARCHAR(40) NOT NULL DEFAULT '',
  b VARCHAR(40) NOT NULL DEFAULT '',
  c VARCHAR(80) NOT NULL DEFAULT '' COMMENT 'free text, e.g. a message subject',
  d VARCHAR(40) NOT NULL DEFAULT '' COMMENT 'e.g. who a message is to',
  n INT NOT NULL DEFAULT 1,
  m INT NOT NULL DEFAULT 0,
  secs INT UNSIGNED NULL,                    -- how long a session lasted (NULL while it is still on)
  UNIQUE KEY node_src (node, src_id, ts),
  KEY node_type_ts (node, type, ts)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
```

Column `c` came in suite 0.1.17 and `d` in 0.1.18; an older table gets them added by the app when it connects (its account has ALTER).

What `type`, `call`, `a`, `b`, `c`, `d`, `n` and `m` mean in each app (`c` and `d` are empty unless the table says otherwise):

| App | type | call | a | b | n / m | secs |
|---|---|---|---|---|---|---|
| URONode-NG | `login` | user (no SSID) | how: `telnet`, `web`, `NET/ROM`, `RF`, `AXUDP`, `VARA`, `ARDOP`, `Pactor` | port name (radio / AXUDP logins) | 1 / 0 | yes |
| | `circuit` | user | the other node | `in` / `out` | 1 / 0 | yes |
| | `frames` | | port name | port kind | frames in / out (one row per port every 15 min) | |
| | `heard` | station heard (no SSID) | port name | | frames heard (every 15 min) | |
| | `nodes` | NET/ROM partner (`''` = the whole table) | its port(s) | | nodes it gives a route to / nodes it is the best route to (whole table: nodes known), a sample every 15 min: average with `AVG(n)` | |
| FBB-NG | `login` | user | `telnet`, `RF`, `web` | radio port (`radio:0`) | 1 / 0 | yes |
| | `msg_in` | from | `P` personal, `B` bulletin, `T` NTS traffic | partner BBS it came from (empty = written here); `c` = subject, `d` = who it is to (a call, or a bulletin's category: `ALL`, `DX`, `7PLUS` …) | 1 / 0 | |
| | `msg_out` | to | `P` / `B` / `T` | partner it was forwarded to | 1 / 0 | |
| | `fwd` | partner BBS | `in` (they called) / `out` (we called) | `ok` / `failed` | messages received / sent | |
| Chat-NG | `login` | user | `telnet` / `web` | | 1 / 0 | yes |
| | `msg` | who said it | the chat node they are on | topic | 1 / 0 | |
| | `link` | the other chat node | `in` / `out` | its alias | 1 / 0 | yes |

FBB-NG logins are users only; partner BBSs calling in are `fwd` rows. A web console sign-in is one `web` login.

Example: logins per day on the node, by how they came in:

```sql
SELECT DATE(ts) day, a how, COUNT(*) logins
FROM uronode.events WHERE type = 'login' AND ts >= NOW() - INTERVAL 30 DAY
GROUP BY day, how ORDER BY day;
```

### DXCluster-NG: `spots` and `connects`

```sql
CREATE TABLE IF NOT EXISTS spots (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  node VARCHAR(16) NOT NULL,
  src_id BIGINT UNSIGNED NOT NULL,
  ts DATETIME NOT NULL COMMENT 'UTC',
  freq DOUBLE NOT NULL COMMENT 'kHz',
  `call` VARCHAR(20) NOT NULL,
  comment VARCHAR(80) NOT NULL DEFAULT '',
  spotter VARCHAR(20) NOT NULL,
  origin VARCHAR(16) NOT NULL DEFAULT '',
  band VARCHAR(8) NOT NULL DEFAULT '',
  mode VARCHAR(8) NOT NULL DEFAULT '',
  dxcc VARCHAR(10) NOT NULL DEFAULT '' COMMENT 'cty.dat primary prefix',
  country VARCHAR(48) NOT NULL DEFAULT '',
  UNIQUE KEY node_src (node, src_id, ts),
  KEY node_ts (node, ts),
  KEY call_ts (`call`, ts)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS connects (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  node VARCHAR(16) NOT NULL,
  src_id BIGINT UNSIGNED NOT NULL,
  `call` VARCHAR(20) NOT NULL,
  kind VARCHAR(8) NOT NULL COMMENT 'telnet, ax25, web, node',
  addr VARCHAR(64) NOT NULL DEFAULT '',
  t_in DATETIME NOT NULL COMMENT 'UTC',
  t_out DATETIME NULL,
  secs INT UNSIGNED NULL,
  UNIQUE KEY node_src (node, src_id, t_in),
  KEY node_t (node, t_in)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
```

`connects` rows with `kind = 'node'` are links to other cluster nodes, not user logins.
