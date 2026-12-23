#!/usr/bin/env python3
# File Name mkpacket.py
# NA7KR Packet Suite - Grafana
# Copyright (c) 2026 NA7KR
#
# This program is free software: you can redistribute it and/or modify
# it under the terms of the GNU General Public License as published by
# the Free Software Foundation, either version 3 of the License, or
# (at your option) any later version.
#
# This program is distributed in the hope that it will be useful,
# but WITHOUT ANY WARRANTY; without even the implied warranty of
# MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
# GNU General Public License for more details.
#
# You should have received a copy of the GNU General Public License
# along with this program.  If not, see <https://www.gnu.org/licenses/>.
#
# Part of : Statistics
# Purpose : Makes the Grafana dashboard for the statistics in MySQL.
#
# Writes na7kr-packet.json: one dashboard for the four packet apps, read from their MySQL archives
# (Settings -> MySQL archive in each app). Same style as the lab's other generators (~/grafana/mk*.py):
# data source na7kr-logbooks (grafana_ro needs SELECT on the databases below), times in UTC.
#
#   python3 mkpacket.py [out.json]
#
# DXCluster-NG: tables spots / connects (database DXC). URONode-NG, FBB-NG, Chat-NG: table events
# (node, ts, type, call, a, b, n, m, secs) as written by packages/common/src/stats.ts.
import itertools, json, sys

DS = {"type": "mysql", "uid": "na7kr-logbooks"}
DXC, NODE, BBS, CHAT = "dxcluster", "uronode", "fbb", "chat"   # database names
_ids = itertools.count(1)
_y = [0]


def q(sql, ref="A", fmt="time_series"):
    return {"datasource": DS, "refId": ref, "format": fmt, "rawQuery": True, "editorMode": "code", "rawSql": " ".join(sql.split())}


def panel(ptype, title, targets, w=12, h=8, desc="", **extra):
    return {"id": next(_ids), "type": ptype, "title": title, "description": desc, "datasource": DS,
            "gridPos": {"w": w, "h": h, "x": 0, "y": 0}, "targets": targets, **extra}


def row(title):
    return {"id": next(_ids), "type": "row", "title": title, "collapsed": False, "gridPos": {"w": 24, "h": 1, "x": 0, "y": 0}, "panels": []}


def stat(title, sql, desc=""):
    return panel("stat", title, [q(sql, fmt="table")], w=4, h=4, desc=desc,
                 options={"reduceOptions": {"calcs": ["lastNotNull"], "fields": "", "values": False}, "colorMode": "value", "graphMode": "none", "textMode": "value"},
                 fieldConfig={"defaults": {"unit": "short", "decimals": 0, "color": {"mode": "fixed", "fixedColor": "blue"}}, "overrides": []})


def bars(title, targets, desc="", stacked=True):
    return panel("timeseries", title, targets, desc=desc,
                 fieldConfig={"defaults": {"custom": {"drawStyle": "bars", "fillOpacity": 80, "lineWidth": 1, "stacking": {"mode": "normal" if stacked else "none"}},
                                           "unit": "short", "decimals": 0}, "overrides": []},
                 options={"legend": {"displayMode": "list", "placement": "bottom"}, "tooltip": {"mode": "multi"}})


def top(title, sql, desc=""):
    return panel("bargauge", title, [q(sql, fmt="table")], desc=desc,
                 options={"orientation": "horizontal", "displayMode": "basic", "showUnfilled": True,
                          "reduceOptions": {"calcs": [], "fields": "", "values": True}},
                 fieldConfig={"defaults": {"unit": "short", "decimals": 0, "color": {"mode": "fixed", "fixedColor": "orange"}}, "overrides": []})


def series(db, name, where):
    return f"SELECT $__timeGroupAlias(ts, $__interval), COUNT(*) AS `{name}` FROM {db}.events WHERE $__timeFilter(ts) AND {where} GROUP BY 1 ORDER BY 1"


def ev(db, where, sel="COUNT(*)"):
    return f"SELECT COALESCE({sel}, 0) FROM {db}.events WHERE $__timeFilter(ts) AND {where}"


def ranked(db, col, where, n=15, val="COUNT(*)"):
    return f"SELECT {col} AS k, {val} AS v FROM {db}.events WHERE $__timeFilter(ts) AND {where} AND {col} <> '' GROUP BY {col} ORDER BY v DESC LIMIT {n}"


sections = [
    (row("DXCluster-NG"), [
        stat("Spots", f"SELECT COUNT(*) FROM {DXC}.spots WHERE $__timeFilter(ts)"),
        stat("DX stations", f"SELECT COUNT(DISTINCT `call`) FROM {DXC}.spots WHERE $__timeFilter(ts)"),
        stat("Countries", f"SELECT COUNT(DISTINCT dxcc) FROM {DXC}.spots WHERE $__timeFilter(ts) AND dxcc <> ''"),
        stat("Spotters", f"SELECT COUNT(DISTINCT spotter) FROM {DXC}.spots WHERE $__timeFilter(ts)"),
        stat("Logins", f"SELECT COUNT(*) FROM {DXC}.connects WHERE $__timeFilter(t_in) AND kind <> 'node'"),
        stat("Users", f"SELECT COUNT(DISTINCT `call`) FROM {DXC}.connects WHERE $__timeFilter(t_in) AND kind <> 'node'"),
        bars("Spots by band", [q(f"SELECT $__timeGroupAlias(ts, $__interval), band AS metric, COUNT(*) AS value FROM {DXC}.spots "
                                 f"WHERE $__timeFilter(ts) AND band <> '' GROUP BY 1, band ORDER BY 1")]),
        bars("Logins", [q(f"SELECT $__timeGroupAlias(t_in, $__interval), kind AS metric, COUNT(*) AS value FROM {DXC}.connects "
                          f"WHERE $__timeFilter(t_in) AND kind <> 'node' GROUP BY 1, kind ORDER BY 1")]),
        top("Top countries", f"SELECT country AS k, COUNT(*) AS v FROM {DXC}.spots WHERE $__timeFilter(ts) AND country <> '' GROUP BY country ORDER BY v DESC LIMIT 15"),
        top("Top spotters", f"SELECT spotter AS k, COUNT(*) AS v FROM {DXC}.spots WHERE $__timeFilter(ts) GROUP BY spotter ORDER BY v DESC LIMIT 15"),
    ]),
    (row("URONode-NG"), [
        stat("Logins", ev(NODE, "type = 'login'")),
        stat("Users", ev(NODE, "type = 'login'", "COUNT(DISTINCT `call`)")),
        stat("NET/ROM circuits", ev(NODE, "type = 'circuit'")),
        stat("Frames in", ev(NODE, "type = 'frames'", "SUM(n)")),
        stat("Frames out", ev(NODE, "type = 'frames'", "SUM(m)")),
        stat("Stations heard", ev(NODE, "type = 'heard'", "COUNT(DISTINCT `call`)")),
        bars("Logins by how they came in", [q(f"SELECT $__timeGroupAlias(ts, $__interval), a AS metric, COUNT(*) AS value FROM {NODE}.events "
                                               f"WHERE $__timeFilter(ts) AND type = 'login' GROUP BY 1, a ORDER BY 1")]),
        bars("Frames per port (in + out)", [q(f"SELECT $__timeGroupAlias(ts, $__interval), a AS metric, SUM(n + m) AS value FROM {NODE}.events "
                                               f"WHERE $__timeFilter(ts) AND type = 'frames' GROUP BY 1, a ORDER BY 1")]),
        bars("NET/ROM circuits", [q(series(NODE, "circuits", "type = 'circuit'"))]),
        top("NET/ROM circuits by node", ranked(NODE, "a", "type = 'circuit'")),
        top("Most heard (frames)", ranked(NODE, "`call`", "type = 'heard'", val="SUM(n)")),
        top("Logins by port", ranked(NODE, "b", "type = 'login'")),
        bars("Nodes known (NET/ROM table, average)", [q(f"SELECT $__timeGroupAlias(ts, $__interval), AVG(n) AS `nodes` FROM {NODE}.events "
                                                        f"WHERE $__timeFilter(ts) AND type = 'nodes' AND `call` = '' GROUP BY 1 ORDER BY 1")], stacked=False),
        bars("Nodes per NET/ROM partner (average)", [q(f"SELECT $__timeGroupAlias(ts, $__interval), `call` AS metric, AVG(n) AS value FROM {NODE}.events "
                                                       f"WHERE $__timeFilter(ts) AND type = 'nodes' AND `call` <> '' GROUP BY 1, `call` ORDER BY 1")], stacked=False),
    ]),
    (row("FBB-NG"), [
        stat("Messages in", ev(BBS, "type = 'msg_in'")),
        stat("Forwarded out", ev(BBS, "type = 'msg_out'")),
        stat("Personal", ev(BBS, "type = 'msg_in' AND a = 'P'")),
        stat("Bulletins", ev(BBS, "type = 'msg_in' AND a = 'B'")),
        stat("Forwarding sessions", ev(BBS, "type = 'fwd'")),
        stat("Logins", ev(BBS, "type = 'login'")),
        bars("Messages in (P personal, B bulletins, T traffic)", [q(f"SELECT $__timeGroupAlias(ts, $__interval), a AS metric, COUNT(*) AS value FROM {BBS}.events "
                                                                    f"WHERE $__timeFilter(ts) AND type = 'msg_in' GROUP BY 1, a ORDER BY 1")]),
        bars("Forwarded out, by partner", [q(f"SELECT $__timeGroupAlias(ts, $__interval), b AS metric, COUNT(*) AS value FROM {BBS}.events "
                                             f"WHERE $__timeFilter(ts) AND type = 'msg_out' GROUP BY 1, b ORDER BY 1")]),
        bars("Logins", [q(series(BBS, "logins", "type = 'login'"))]),
        top("Forwarding sessions by partner", ranked(BBS, "`call`", "type = 'fwd'")),
        top("Messages from partners", ranked(BBS, "b", "type = 'msg_in'")),
        top("Top writers (here)", ranked(BBS, "`call`", "type = 'msg_in' AND b = ''")),
        top("Top senders (all messages)", ranked(BBS, "`call`", "type = 'msg_in'")),
        top("Bulletins by To (ALL, DX, 7PLUS ...)", ranked(BBS, "d", "type = 'msg_in' AND a = 'B'", n=25)),
        bars("Bulletins by To", [q(f"SELECT $__timeGroupAlias(ts, $__interval), d AS metric, COUNT(*) AS value FROM {BBS}.events "
                                   f"WHERE $__timeFilter(ts) AND type = 'msg_in' AND a = 'B' AND d <> '' GROUP BY 1, d ORDER BY 1")]),
        panel("table", "Subjects", [q(f"SELECT c AS subject, COUNT(*) AS messages, MIN(ts) AS first, MAX(ts) AS last FROM {BBS}.events "
                                      f"WHERE $__timeFilter(ts) AND type = 'msg_in' AND c <> '' GROUP BY c ORDER BY messages DESC, last DESC LIMIT 1000", fmt="table")],
              w=24, h=12, options={"showHeader": True, "cellHeight": "sm"}, fieldConfig={"defaults": {}, "overrides": []}),
    ]),
    (row("Chat-NG"), [
        stat("Messages", ev(CHAT, "type = 'msg'")),
        stat("Talkers", ev(CHAT, "type = 'msg'", "COUNT(DISTINCT `call`)")),
        stat("Logins", ev(CHAT, "type = 'login'")),
        stat("Users", ev(CHAT, "type = 'login'", "COUNT(DISTINCT `call`)")),
        stat("Link sessions", ev(CHAT, "type = 'link'")),
        stat("Chat nodes linked", ev(CHAT, "type = 'link'", "COUNT(DISTINCT `call`)")),
        bars("Messages by chat node", [q(f"SELECT $__timeGroupAlias(ts, $__interval), a AS metric, COUNT(*) AS value FROM {CHAT}.events "
                                         f"WHERE $__timeFilter(ts) AND type = 'msg' GROUP BY 1, a ORDER BY 1")]),
        bars("Logins", [q(series(CHAT, "logins", "type = 'login'"))]),
        top("Top talkers", ranked(CHAT, "`call`", "type = 'msg'")),
        top("Topics", ranked(CHAT, "b", "type = 'msg'")),
    ]),
]

# lay out: stats 6 across, then two panels per line
panels = []
for r, ps in sections:
    r["gridPos"]["y"] = _y[0]; _y[0] += 1; panels.append(r)
    x = 0; line_h = 0
    for p in ps:
        g = p["gridPos"]
        if x + g["w"] > 24: _y[0] += line_h; x = 0; line_h = 0
        g["x"], g["y"] = x, _y[0]; x += g["w"]; line_h = max(line_h, g["h"])
        panels.append(p)
    _y[0] += line_h

dash = {"uid": "na7kr-packet", "title": "NA7KR Packet", "tags": ["mysql", "packet", "na7kr"], "timezone": "utc",
        "time": {"from": "now-7d", "to": "now"}, "refresh": "5m", "schemaVersion": 39, "editable": True, "panels": panels,
        "templating": {"list": []},
        "description": "DXCluster-NG, URONode-NG, FBB-NG and Chat-NG from their MySQL archives (Settings -> MySQL archive in each app)."}
out = sys.argv[1] if len(sys.argv) > 1 else "na7kr-packet.json"
with open(out, "w", newline="\n") as f:
    json.dump(dash, f, indent=1)
print(f"wrote {out}: {len(panels)} panels")
