# Bugs for Claude to fix

Faults found while reading the code of the Packet Suite. **None of them is fixed yet**, and none was reproduced: they were
found by reading only. Write a test that shows the fault first, then fix it, then take the entry out (or move it to the
changelog).

Line numbers are those of the commit that added this file. How the parts fit together: [TECHNICAL.md](TECHNICAL.md).
DigiStation has [its own list](../apps/digistation/docs/BUGS-FOR-CLAUDE.md).
**A fault that lets a stranger in does not belong here:** this file is public. Tell NA7KR about it instead.

| # | App | Fault | Weight |
|---|---|---|---|
| 1 | URONode-NG | The radio can stay on transmit when the connection to HRD or `rigctld` is lost | **High: transmitter stays on** |
| 2 | FBB-NG | Mail can be marked "sent" when the partner refused it | **High: mail is lost** |
| 3 | Chat-NG | A dead link stays "up" | Medium |
| 4 | Chat-NG | A partner that calls again is refused | Medium |
| 5 | DXCluster-NG | The hop limit does not stop anything | Medium |
| 6 | FBB-NG | Two partners with the same call share one status | Medium |
| 7 | FBB-NG, DXCluster-NG | After a disconnect that is not confirmed, the station cannot connect again | Medium |
| 8 | URONode-NG | AXUDP does not come back when its UDP port was in use | Medium |
| 9 | URONode-NG | A late answer can be taken for the next command | Low to medium |
| 10 | URONode-NG | A NET/ROM circuit can hang after "choke" | Low to medium |
| 11 | URONode-NG | `C <call>` can go through digipeaters that are not needed | Low to medium |
| 12 | FBB-NG | With MBL forwarding every "NO" counts as delivered | Low to medium |
| 13 | FBB-NG | The rest of a message that is too long is read as commands | Low to medium |
| 14 | FBB-NG, DXCluster-NG | A disconnect can be sent twice | Low |
| 15 | URONode-NG | A reset link may not ask again for a lost frame | Low |
| 16 | URONode-NG | A filter that does nothing | Low |
| 17 | URONode-NG | Timers pile up when APRS-IS reconnects | Low |
| 18 | URONode-NG | 6PACK ports are missing on the APRS page | Low |
| 19 | URONode-NG, DXCluster-NG, Chat-NG | A damaged address gives error 500 instead of 404 | Low |
| 20 | FBB-NG | After a failed download the next try waits hours | Low |
| 21 | FBB-NG | YAPP does not check the size | Low |
| 22 | FBB-NG | A message can get a status that does not exist | Low |
| 23 | DXCluster-NG | "input" filters do nothing | Low |
| 24 | DXCluster-NG | Two links with the same node can run at once | Low |
| 25 | DXCluster-NG | Skimmer spots around midnight get the wrong day, and a dead connection is not noticed | Low |
| 26 | DXCluster-NG | A repeated announcement disappears without a word | Low |

## 1. The radio can stay on transmit when the connection to HRD or `rigctld` is lost

- **Where:** URONode-NG, `src/transports/ptt.ts:167` `set()`, `src/transports/vara.ts:149` `key()`
- **What happens:** While the radio is keyed, the connection to HRD or `rigctld` drops, or "PTT off" fails. `set(false)`
  then returns without doing anything, because it is not connected. `key()` has already noted `keyed = false`, so the 60 s
  cut-off does not try again, and nothing sends "PTT off" after the connection is back.
- **Fix:** Remember in `ptt.ts` that the radio should be off but was not told. Send it as the first thing after connecting
  again, and log it as an error until it is done.
- **Test:** `ptt.test.ts`: key, drop the connection, send PTT off, let it connect again; expect the off command.

## 2. Mail can be marked "sent" when the partner refused it

- **Where:** FBB-NG, `src/forward/fbb.ts:182` `commit()`
- **What happens:** After a block of messages, the next line of the partner runs `commit()`, which marks them all as sent.
  Only then is the line looked at. If it is `*** Erreur checksum` or another `***` line, the partner has thrown the
  messages away, and we never offer them again.
- **Fix:** Do the check for `***` before `commit()`.
- **Test:** `forward.test.ts`: a pretend partner that answers `*** Erreur CRC` after the data; expect the message still in
  the queue.

## 3. A dead link stays "up"

- **Where:** Chat-NG, `src/chat.ts:616` `tick()`
- **What happens:** When a link is quiet for a minute, a poll goes out every 10 s, and each one sets `pollSent` to now. So
  "no answer for 30 s" is never reached. The link stays up until TCP gives up, which can take many minutes, and the users
  behind it stay on the list.
- **Fix:** Only set `pollSent` when no poll is waiting for an answer.
- **Test:** `chat.test.ts`: a partner that stops answering; expect the link closed after about 90 s (with a pretend
  clock).

## 4. A partner that calls again is refused

- **Where:** Chat-NG, `src/link.ts:169` `acceptLink()`, `src/chat.ts:387` `linkUp()`
- **What happens:** If a link broke at the other side, the partner calls again while we still list the old link.
  `nodes.has(call)` is true, so it is refused "to prevent a loop". The code below it that should close the old link and
  keep the new one is never reached. With the fault above, the partner can be locked out for a long time.
- **Fix:** If the node is known through a direct link with the same partner, close the old link first. Refuse only when it
  is known through another partner.
- **Test:** `chat.test.ts`: link up, connect again from the same partner; expect the new link up.

## 5. The hop limit does not stop anything

- **Where:** DXCluster-NG, `src/links.ts:237` `relayed()`, `src/node.ts:289`
- **What happens:** When no hop is left, `relayed()` gives undefined. `sendSpot()` and the others then take it for a line
  of our own and build a new one with the full number of hops. The same happens when a line is changed to the other kind
  (PC61 to PC11, PC93 to PC12). Only the check for duplicates stops a loop.
- **Fix:** Let the callers know the difference between "no raw line" and "do not pass on". Keep the number of hops when a
  line is changed to the other kind.
- **Test:** `network.test.ts`: send PC11 with H1; expect that the other link gets nothing.

## 6. Two partners with the same call share one status

- **Where:** FBB-NG, `src/forward/forwarder.ts:61` `st()`
- **What happens:** The status is kept by the call without SSID. For partners W1AW and W1AW-6 the running mark, the time
  of the last try and the last result are mixed up, so one can keep the other from being called.
- **Fix:** Use the same key as the queue (`partnerKey`).
- **Test:** `forward.test.ts` with two such partners.

## 7. After a disconnect that is not confirmed, the station cannot connect again

- **Where:** FBB-NG, DXCluster-NG, `src/transports/agw.ts:125` `disconnect()`
- **What happens:** When the engine does not confirm a disconnect within 60 s, the channel is closed but stays in `chans`.
  A new connect from the same station is ignored until the engine itself reconnects.
- **Fix:** Take the channel out of `chans` when it closes, whatever the reason.
- **Test:** A pretend AGW engine that never confirms the disconnect.

## 8. AXUDP does not come back when its UDP port was in use

- **Where:** URONode-NG, `src/transports/axudp.ts:63`
- **What happens:** An error at `bind` is logged and the port is marked down. It is not tried again until the node
  restarts.
- **Fix:** Try again after a pause, as the TCP ports do.
- **Test:** Hold the UDP port, start, let go; expect the port up.

## 9. A late answer can be taken for the next command

- **Where:** URONode-NG, `src/transports/ptt.ts:167` `set(true)`
- **What happens:** When "PTT on" gets no answer in time, the connection is kept. The answer that comes late is then taken
  as the answer to the next command. For "PTT off" the connection is dropped, which is right.
- **Fix:** Drop the connection after any command without an answer, as is already done for the frequency. Fix the first
  fault in this list before this one.
- **Test:** `ptt.test.ts`: an answer after 4 s.

## 10. A NET/ROM circuit can hang after "choke"

- **Where:** URONode-NG, `src/netrom/netrom.ts` `NrCircuit`
- **What happens:** The far node says "choke" while we have nothing on its way. If its "go on" gets lost, no timer runs
  here and nothing is ever sent again.
- **Fix:** Ask again after a while when choked, as the NET/ROM description says.
- **Test:** `network.test.ts`: drop the frame that ends the choke.

## 11. `C <call>` can go through digipeaters that are not needed

- **Where:** URONode-NG, `src/shell/commands.ts:187`, `src/ax25/stack.ts:154`
- **What happens:** The heard list stores the path a station asked for, also when we heard it directly. `C <call>` then
  calls it back through those digipeaters.
- **Fix:** Store only the digipeaters that repeated the frame.
- **Test:** `ax25.test.ts`: a frame with a path that was not used yet.

## 12. With MBL forwarding every "NO" counts as delivered

- **Where:** FBB-NG, `src/forward/fbb.ts:410`
- **What happens:** "NO" means that the partner has the message already, but some answer "NO - bad address" too. Both are
  marked as sent.
- **Fix:** Read the reason; keep the message, or hold it, when it is not a duplicate.
- **Test:** `forward.test.ts` with such an answer.

## 13. The rest of a message that is too long is read as commands

- **Where:** FBB-NG, `src/bbs/session.ts:1005`
- **What happens:** When a message is over the limit, the prompt comes back at once while the sender is still sending.
  What follows is taken as commands.
- **Fix:** Read on to the end mark (`/EX` or Ctrl-Z) before the prompt.
- **Test:** A message over the limit with a line that is a command.

## 14. A disconnect can be sent twice

- **Where:** FBB-NG, DXCluster-NG, `src/transports/agw.ts:119` `disconnect()`
- **What happens:** The timer and the wait for the queue can both run `go()`.
- **Fix:** Remember that it has run.

## 15. A reset link may not ask again for a lost frame

- **Where:** URONode-NG, `src/ax25/link.ts:61` `rejSent`
- **What happens:** When a station connects again on a link that is up, `rejSent` keeps its old value, so the first lost
  frame gets no REJ and waits for a timer.
- **Fix:** Clear it with the other values.

## 16. A filter that does nothing

- **Where:** URONode-NG, `src/netrom/netrom.ts:584`
- **What happens:** `entries.filter((_, i) => i >= 0)` keeps everything. Either it was meant to leave out routes that were
  learned on the same port, or it can go.
- **Fix:** Decide which, and do that.

## 17. Timers pile up when APRS-IS reconnects

- **Where:** URONode-NG, `src/aprs/aprs.ts:309`
- **What happens:** Each new connection adds two timers to `timers`; they are only cleared when APRS stops.
- **Fix:** Clear the old ones when the connection closes.

## 18. 6PACK ports are missing on the APRS page

- **Where:** URONode-NG, `web/app.js:479`
- **What happens:** `radioPorts` only has AXUDP and KISS ports.
- **Fix:** Add `sixpack`.

## 19. A damaged address gives error 500 instead of 404

- **Where:** URONode-NG, DXCluster-NG, Chat-NG, `src/web/server.ts` `decodeURIComponent`
- **What happens:** `decodeURIComponent` fails on a loose `%`. In URONode-NG and Chat-NG this happens for any page, in
  DXCluster-NG for `/api/users/…`.
- **Fix:** Catch it and answer 404 or 400.
- **Test:** `badheaders.test.ts`: ask for `/%`.

## 20. After a failed download the next try waits hours

- **Where:** FBB-NG, `src/satellites.ts:242`
- **What happens:** `lastFetch` is set before the download.
- **Fix:** Set it after a good download, and wait half an hour after a bad one.

## 21. YAPP does not check the size

- **Where:** FBB-NG, `src/bbs/yapp.ts:102`, `:62`
- **What happens:** A received file that is shorter than its header says is accepted. A sent header of more than 255 bytes
  gets a wrong length.
- **Fix:** Compare the sizes; shorten the name.
- **Test:** `yapp.test.ts`.

## 22. A message can get a status that does not exist

- **Where:** FBB-NG, `src/web/server.ts:515`
- **What happens:** `PATCH /api/messages/<number>` stores `status` and `type` without checking them.
- **Fix:** Accept only the known letters.
- **Test:** `web.test.ts`.

## 23. "input" filters do nothing

- **Where:** DXCluster-NG, `src/user/commands.ts:725`
- **What happens:** `accept/spots input …` is stored and listed, but never used.
- **Fix:** Use them in `node.ts`, or tell the user that they are not supported.
- **Test:** `units.test.ts`.

## 24. Two links with the same node can run at once

- **Where:** DXCluster-NG, `src/node.ts:157` `linkUp()`
- **What happens:** A second link replaces the first in the list, but the first is not closed and keeps running.
- **Fix:** Close the old one.
- **Test:** `network.test.ts`.

## 25. Skimmer spots around midnight get the wrong day, and a dead connection is not noticed

- **Where:** DXCluster-NG, `src/rbn.ts:92`
- **What happens:** A spot of 2359Z that is handled after 0000Z gets the new date, almost a day in the future. The
  connection has no time limit without data.
- **Fix:** Take a day off when the time is more than an hour ahead. Connect again after some minutes without a line.

## 26. A repeated announcement disappears without a word

- **Where:** DXCluster-NG, `src/node.ts:343` `announce()`
- **What happens:** The same text from the same user within 3 hours is dropped, and the user is not told.
- **Fix:** Tell the user.
