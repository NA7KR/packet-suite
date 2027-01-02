# Release notes

## 0.1.52 — 2027-01-02

### Added
- **Line drawings and DOS letters (code pages 437 and 850).** Circuit diagrams and boxes in bulletins show as lines instead of
  `ÄÄÄ³`. Mail finds the character set by itself, also for messages you already have, and a box above the message changes it.
- **Character set** of a connection has CP437 and CP850, for the terminal and for what you send.

### Changed
- The character set *Latin-1 / CP437* is now called *Latin-1*: that is what it always was. For a BBS that uses line drawings
  choose CP437 or CP850.

### Known issues
- Subjects are not converted: an accented letter in a subject can still look wrong.

## 0.1.51 — 2026-12-30

### Added
- **Right-click menu** with Cut, Copy, Paste and Select all, wherever there is text: terminals, mail, the keyboard modes, the cluster
  window and every box you type in.
- **Mail: Select all**, a button and Ctrl+A in the list, then **Delete**. That is how to clear a long list of bulletins.
  After a search it marks only what was found.
- **Mail: Put back** for several messages at once.

### Changed
- Deleting the whole Inbox at once asks first, because it is also deleted on the BBS.

### Fixed
- **Mail:** *Empty Deleted* left messages behind when there were more than 2000. The list now says how many there really are.
- **Mail:** after you delete the open message the next one opens, and the Del key goes on with it.
- **Mail:** Ctrl+click and then Shift+click marks what is between the two.
- **BBS list:** marking text in a line you have here opened the message, and new mail coming in took the mark away.
- Ctrl+A in a mail or terminal marked everything in the window; now only that text.
- Ctrl+V after marking text in a terminal did nothing; now the text goes in the line you type in.

## 0.1.50 — 2026-12-29

### Added
- **A file that is too big for 7PLUS** is now said to be so before you press Send, and the form helps: *Use … lines per part* when that is
  enough, or **Zip it, split if needed**. The zip goes in files like `photo.zip.001` and `photo.zip.002`, all of them one after the other
  or one at a time. The other station opens the first with 7-Zip.
- **⇡ Send 7PLUS** shows how much there is to send and very roughly how long it takes.

### Changed
- **Passwords on Linux:** without a keyring (GNOME Keyring or KWallet) DigiStation cannot encrypt passwords and keys. The settings now
  say so beside each field, instead of "Stored encrypted".
- **Web access:** a warning shows when it is open to the whole network without HTTPS.
- Passwords and keys are encrypted with Electron's newer calls. Those you have saved stay as they are. On Linux a
  locked keyring no longer holds up the whole program.
- DigiStation's window can only use files you chose, those in the data folder and those on the 7PLUS list.

### Fixed
- Downloading many compressed messages at once no longer holds up the program and the receive audio while they are saved.
- A saved password that can no longer be read is now named in the program's log.
- **Web page:** the **Tune** button and the transmit level slider did nothing while you moved it; both work now.
- **Web sign-in:** the lock after five wrong passwords now also holds when many are sent at the same moment.
- Small clean-ups in the web interface's sign-in and error pages.

## 0.1.49 — 2026-12-28

### Added
- **Send a 7PLUS file a few parts at a time**, for a BBS that does not take them all at once. Two new boxes in **⇡ Send 7PLUS**,
  both off (empty) at first:
  - **Pause after.** *On:* type a number, for example 2. DigiStation sends two parts and waits until you press **Continue**. You
    can type to the BBS meanwhile. *Off:* empty the box, or 0. It is remembered with the destination.
  - **Send parts.** *On:* type the parts, for example `1-2` today and `3-4` tomorrow. Choose the same file and the same *Lines
    per part* each time. *Off:* empty the box, and all parts go.
- If sending stops, or the link is lost, DigiStation says which parts did not go.

### Fixed
- The bar with **Stop** no longer stays over the terminal after you stop a file.

### Known issues
- Sending a few parts at a time was tested with a small test BBS, not yet with a real BBS or over a radio link. DigiStation waits
  for you to press **Continue**, not for the BBS prompt.
- The new Mail was tested with an FBB-NG BBS, and with stand-ins that answer like BPQ, F6FBB and JNOS, not yet with a real one of
  those. If mail does not come in or go out on your BBS, untick **On connect** and tell us which BBS it is.
- On a phone, through *Use this DigiStation from away*, you can look at the lists of messages, but not open, write or delete mail.
- Choosing FT4 or FT8 right after a band, before the radio has changed, can bring the old band back. Choose the band again.
- With Hamlib, "Radio: rigctld not connected" can stay on a keyboard mode's screen after Start although the radio works. Stop
  and Start clears it.

## 0.1.48 — 2026-12-26

### Added
- **Mail works like Outlook.** Folders on the left (Inbox, Drafts, Outbox, Sent, Deleted, Bulletins), the messages in the
  middle, the message on the right. **✉ Mail** above the connections opens it and shows how many are unread.
  - **Your mail stays.** Personal mail is downloaded into the Inbox and stays there until you delete it, also when the BBS
    has deleted it.
  - **Delete here, and it is deleted on the BBS too** the next time you connect. Until you empty Deleted, *Put back* undoes it.
  - **All of it works with no connection**: read, search, write, answer, forward and delete.
  - **Write a message** and choose: *Send now* (connects by itself if needed) or *At the next connect*. A message goes to Sent only when the BBS has
    confirmed it. If the link is lost at the end, it stays in the Outbox and is never sent twice by itself.
  - **One mail file**, `Mail/DigiStation-Mail.db` in your data folder, like Outlook's PST, with a daily copy beside it. Your
    old mail is copied in at the first start; the old files are not touched.

### Changed
- **On connect** in Mail is now on unless you switch it off: when you connect to a BBS, waiting mail goes out and new mail comes in.
- The Mail window's filters are gone. What is on the BBS, and the rules for downloading bulletins, are in **BBS list**.

### Fixed
- **USB stays USB.** With USB chosen as the radio mode, DigiStation could still put the radio in Data:
  - In RTTY, PSK and the other keyboard modes, a new choice of USB, Data or LSB counted only after Stop and Start. Now the
    radio follows at once. If you are transmitting, that ends first.
  - A DX cluster spot for PSK, Olivia, SSTV and the like always set Data. Now it sets what you chose on the keyboard screen, and
    leaves the radio's mode alone if you chose that. SSTV spots below 10 MHz go to LSB, as on the SSTV screen.
  - An FT8 or FT4 spot away from the usual frequencies set Data, also with *Transmit mode* on USB.
  - A phone or browser opened before you changed *Transmit mode* could set the old one.
- **Saving Settings no longer undoes what you chose on the keyboard and voice screens.** The same happened after adding, changing
  or deleting a connection, and after sending a 7PLUS file.

### Known issues
- The new Mail was tested with an FBB-NG BBS, and with stand-ins that answer like BPQ, F6FBB and JNOS, not yet with a real one of
  those. If mail does not come in or go out on your BBS, untick **On connect** and tell us which BBS it is.
- On a phone, through *Use this DigiStation from away*, you can look at the lists of messages, but not open, write or delete mail.
- Choosing FT4 or FT8 right after a band, before the radio has changed, can bring the old band back. Choose the band again.
- With Hamlib, "Radio: rigctld not connected" can stay on a keyboard mode's screen after Start although the radio works. Stop
  and Start clears it.

## 0.1.47 — 2026-12-24

### Added
- **Received and Sent in the Mail window.** Two new filters beside *Personal*: personal mail to your call, and from your call.

### Fixed
- **Mail deleted on the BBS leaves the list.** It used to stay there, marked "gone". A message you still have a
  downloaded copy of stays until you delete the copy.
- On a phone the last filters in the Mail window were cut off. Now they go on to a second row.

### Known issues
- Choosing FT4 or FT8 right after a band, before the radio has changed, can bring the old band back. Choose the band again.
- With Hamlib, "Radio: rigctld not connected" can stay on a keyboard mode's screen after Start although the radio works. Stop
  and Start clears it.

## 0.1.46 — 2026-12-24

### Added
- **Auto ALC**, a switch beside the TX level on every mode screen, off at first. While DigiStation
  transmits it sets the TX level by itself, so that the radio's ALC barely lifts: down quickly when there is too much, up
  slowly when there is none. It needs an ALC reading, through Hamlib or radio sharing; without one it leaves the level
  alone and says so. Move the slider and you take over until the transmission ends. It never keys the radio, and the SWR
  stop and Tune's 30 seconds work as before. Tested with a simulated radio, not yet on a real one.
- The TX level now also counts at once during an SSTV picture and digital voice, not only from the next transmission.
- **Find a clear spot to transmit on.** The new **Find clear** button beside TX Hz, in FT8 and the other WSJT-X modes,
  looks at what was received in the last periods and moves your transmit frequency to the widest gap. Signals that could
  not be decoded count too, and the periods you transmit in count most, because you never hear those stations while you
  transmit. If your present spot is clear it stays there. The spot is shown in green on the waterfall for a while.
  - **⚙ Auto… → Find a clear TX spot before calling CQ** does the same each time you start a CQ, by hand or with Auto CQ.
    Off unless you turn it on.
  - It never moves during a QSO or while transmitting. As the Fox it stays in the Fox's part of the band, and in WSPR
    inside the WSPR window. A Hound, and MSK144, have no such button. It works from the web interface too.
- **The waterfall can be set as you like it, as in WSJT-X's Wide Graph.** The **⚙ Waterfall** button in its corner opens the controls, on the
  FT8 screen, in the keyboard modes and in the web interface: palette, gain (contrast), zero (brightness), averaging (speed),
  flatten, the range shown, height, and Reset. Changes show at once, also on what was already received. FT8 and the keyboard
  modes each keep their own settings, on each device.
- **30 palettes:** DigiStation's own, still the usual one, and the 29 that come with WSJT-X.
- **Load palette…** takes WSJT-X palettes (`.pal` files, also your own from WSJT-X's Adjust → Export). They are kept by name on the station
  for all your devices, and can be deleted. Choose `WSJT-X.ini` instead, and the settings of its Wide Graph are taken over.

### Changed
- **No more Tune window.** The TX level, Auto ALC, the SWR and ALC meters and Tune are on the screen itself, in the keyboard and
  voice modes too. **Tune now puts the radio on the air at the first click**; click again to stop. Halt TX, Stop TX, going to
  another screen and starting to transmit end the carrier as well, and FT8 calls wait while it is on.
- **TX Hz, Find clear and Slots** are higher up in the FT8 transmit panel, in sight without scrolling.
- **The Settings window is easier to find your way in.** Nothing you set is lost, and every option is still there.
  - The pages are in groups on the left (a list at the top on a phone), instead of eleven tabs in two to four rows.
  - Every option looks the same: its name, a short help, and the control beside it. Options few people need are folded
    away, and what depends on a switch shows once the switch is on.
  - **Search settings** finds an option by its name or its help, also when it is folded away or switched off.
  - Moved: the **sound cards** to Radio, **My grid** to General; "Digital modes" is now **FT8 and WSPR**, and all about the
    decode list, also its highlight style from Reporting, has its own page **Decode list**.
  - A number out of range is shown when you press Save. Before, Save did nothing if it was on a tab not in sight.
- **A better waterfall:** nearly twice the detail, sharp on high-resolution screens, times (UTC) at the start of the periods, a
  closer frequency scale, and FT8's noise is evened out over the band (Flatten). A window that changes size no longer smears
  the picture or loses the past.
- **FT8 and the other weak-signal modes have two limits on calling, instead of the 6-minute watchdog.** Both are in
  Settings → FT8 and WSPR, and 0 means no limit.
  - **When you call CQ or a station yourself**, calling stops after 10 calls without an answer.
  - **Auto CQ and Auto Call** switch themselves off after 60 minutes without an answer. Only an answer starts the time
    again; before, every new station that Auto Call tried did too, so it could go on without end.
- **The WSPR beacon** runs for the Auto time, 60 minutes at first, instead of stopping after 6 minutes.
- A watchdog time you set before is not taken over: look at the two new boxes once.

### Fixed
- **Choosing a band.** The screen could jump back to the old band for a few seconds although the radio had changed, because
  many radios still give their old frequency for a moment. After a change between FT8 and FT4 the frequency box kept the old
  frequency. Both now show where the radio is.
- **Transmit mode USB is kept when you choose a band** or click an FT8 spot. The radio was put in DATA every time.
- Another band or mode is never set in the middle of a transmission: Tune's carrier or the call is ended first.
- **Split.** With **Rig**, VFO B now also gets your transmit mode; it kept its own, which could be CW or LSB. A radio that
  refuses split is now worked with Fake It, or without split; before, the signal went out up to 1300 Hz beside your
  frequency. Halt TX while the split is being set no longer keys the radio for a moment. The dial is put back also when the
  radio was lost during the transmission. Messages are prepared before the period starts, as without split.
- The frequency box and the Slots list are wide enough for what they show.

### Known issues
- Choosing FT4 or FT8 right after a band, before the radio has changed, can bring the old band back. Choose the band again.
- With Hamlib, "Radio: rigctld not connected" can stay on a keyboard mode's screen after Start although the radio works. Stop
  and Start clears it.

## 0.1.45 — 2026-12-23

### Added
- **Personal mail you delete offline is deleted on the BBS too.** Read a downloaded personal message, press Delete, and
  DigiStation kills it on the BBS the next time you connect, whether or not "On connect" is ticked. Until then the list
  shows it as "deleting", with a Keep button if you change your mind. A message stays waiting until the BBS confirms.
  Bulletins and mail to other calls are only deleted on this computer, as before.

### Fixed
- **The radio goes back to receive when HRD is lost in Hamlib mode.** When HRD has the radio on transmit through the HRD
  bridge and then disconnects, is replaced by another program, says nothing for 15 seconds, or DigiStation closes the
  radio, DigiStation puts the radio back to receive.
- **A radio lost while transmitting is unkeyed.** When the connection to HRD or Hamlib breaks during a transmission,
  DigiStation tells you, connects again by itself and puts the radio back to receive.
- **The high-SWR stop works again after the radio was lost during Tune.** It stayed off, and Tune did not start again,
  until DigiStation was restarted.
- **The Tune window.** Its button no longer stays on "Stop tune" after closing the window while tuning. Closing it always
  stops the carrier, at once, even if the sound card hangs. Tune is refused while a keyboard mode or voice is transmitting.
- **The HRD bridge comes back by itself** when the connection to rigctld was lost, and says when it is lost. HRD no longer
  gets an answer meant for another question or another program, and the bridge no longer keeps its port when it is
  stopped while starting.
- **Accented letters and colour codes in the terminal** are no longer broken when they arrive in two pieces.
- **Settings and the mail list are saved also while a virus scanner holds the file.** On Windows that could make saving fail
  with "operation not permitted".
- **The FT8 decode list on a small screen** (600 lines high) has room for more decodes again: the waterfall is lower there.

## 0.1.44 — 2026-12-23

### Added
- **A proper FT8/FT4 transmit panel.** The Transmit panel now carries a fine transmit-level control — a logarithmic slider from 0.1% to 100%, so the low-drive end where the data modes live gets a wide, precise sweep — with the exact percentage shown beside it and **SWR and ALC bar meters** in a fixed spot so the panel never jumps. Set the level so the ALC bar barely lifts. A **Transmit mode** setting (USB or Data) and a **Split** option (None / Fake It / Rig, the way WSJT-X does it) come with it.
- **Serve HRD — and other Yaesu-CAT programs — over TCP while in Hamlib mode.** When DigiStation drives the radio through Hamlib (rigctld), it can now also serve Ham Radio Deluxe, or any program that speaks Yaesu CAT over TCP, on a TCP port (2001 by default), reaching the radio through rigctld. Turn it on in Settings → Radio. HRD reads frequency, mode and status, and can set frequency and mode, while DigiStation keeps the serial CAT port. It runs while DigiStation has the radio open.

### Changed
- **The mode screens match each other.** Every digital-mode screen now has the same type-in frequency box and tuning knob; choosing a frequency tunes the radio on every screen; there is one Tune window shared across the modes, with SWR-aware tuning; and FT8 shows QSO progress.

### Fixed
- **No false "Radio not working" warning when sharing the radio.** The sharing warning no longer fires when the radio is actually reachable, and an "I don't always run HRD" option silences the HRD note for operators who don't keep HRD running.

## 0.1.43 — 2026-12-22

### Fixed
A pass over the code for things that could go wrong and were not handled. Nothing here changes how DigiStation is used; it
just fails less and holds together better.

- **Only one copy of DigiStation runs.** Starting it again when it is already open now brings the open window to the front
  instead of running a second copy.
- **Web/remote access is sturdier.** A malformed request or web-socket message can no longer bring the web server down; a
  dropped connection is cleaned up; and signing out now closes the open connection instead of leaving it running. Saving
  settings from the browser can no longer change the data folder, the paths to helper programs, or the certificate — those
  stay as set on the station.
- **A damaged settings file is no longer overwritten.** If `settings.json` can't be read, DigiStation keeps the bad file
  aside (`.bad-…`), starts from defaults, and says so, so nothing is lost silently. The settings file is now written so only
  its owner can read it.
- **The radio connection recovers better.** A late reply from the radio is no longer mistaken for the answer to the next
  command (the link resynchronises instead), opening the radio twice at once no longer leaves a stray connection, and a
  wrong `rigctld` path now gives a clear message instead of an error.
- **Packet links are steadier.** An AX.25 link whose polls are being answered is no longer dropped as "too many retries",
  and switching the connection (AGW/KISS) while reconnecting is no longer disturbed by the old one closing.
- **File transfer (YAPP) is safer.** A repeated end-of-file is handled cleanly, and a received file now has a size limit so
  automatic receive can't fill the disk.
- **Large logbooks stay smooth.** Building the "worked before" index for a very large logbook no longer makes the rest of
  DigiStation pause on a slower PC.
- **Introduction server:** it survives a damaged `stations.json` (it keeps the last good list and recovers when the file is
  fixed) instead of stopping, and the overall sign-in try limit is now adjustable so a few bad callers can't lock everyone
  out.

## 0.1.42 — 2026-12-22

### Fixed
- **Remote access: FT8 started at the station is the station's again.** After a phone had used the FT8 transmit panel, it
  could still send over an Auto CQ started at the station, and that stopped when the phone gave control back.
- Remote access: after sending text in a keyboard mode, the phone was no longer watched for its FT8. If FT8 then went on by
  itself to answer a station, losing the phone did not stop it.
- Remote access: with the station set to Fox or Hound, a phone could turn on TX. Those stay at the station, as Settings says.
- Remote access: when the station's key can't be read (settings from another computer or user), turning remote access off and
  on again now makes a new one, as the message says. The server may then need the old one removed first.
- Introduction server: a phone that is let in no longer uses up its tries, so coming back often on a poor network doesn't
  lock it out. A station approved or removed just before another one connected is now seen at once.

## 0.1.41 — 2026-12-21

### Added
- **Remote access: transmit in the other modes too.** All keyboard modes that can send (RTTY, PSK, CW, Olivia and the
  rest) with typing and macros, SSTV pictures chosen on the phone, and voice (FreeDV and M17): tap *Sound* to hear the
  station, and *Talk* sends the phone's microphone. The keyboard screens fit a phone now: typing, TX and RX stay in
  sight. It needs the same second tick in Settings as FT8, and stops the same
  way when the phone is gone.
- **FreeDV and M17 work right after installing on Windows**: the programs they need (codec2, rade_c and m17-tools) now
  come with DigiStation, with their licences. No building and no folders to set. The download is about 25 MB larger. A
  folder of your own still goes first. On Linux you build them, as before. Their sources are with the release, as
  DigiStation-voice-sources.zip.
- The phone's screen stays on while it has control, so that it doesn't lock itself in the middle of a transmission.

### Fixed
- **Stop TX in the keyboard modes, SSTV and voice could be missed** when it was pressed while the radio was still being
  keyed or the sound output opened.
- The SWR stop now also ends a transmission in the keyboard modes, SSTV and voice; before, it only unkeyed the radio.
- **DigiStation closes at once.** After closing its window it could stay in the background for up to 8 seconds, and on Linux,
  when the system told it to end, its process stayed. It now also stops transmitting then.

### Known issues
- From a phone, PSK, SSTV and FreeDV voice were tried with one iPhone and one real radio; the other keyboard modes with a
  pretend radio. M17 has not been tried on the air, and no other station has confirmed our FreeDV signal yet.

## 0.1.40 — 2026-12-20

### Added
- **Remote access: your station from anywhere, on a phone or in any browser.** No VPN, and nothing to change in the router.
  Turn it on in Settings → Remote access; it is off until you do. A new callsign waits until the owner of the server has
  approved it.
  - *Add a phone or computer…* shows a QR code to scan. On another computer, sign in with your callsign and a password;
    somebody then has to allow it at the station or on a phone that is already in. Backup codes are for when you have no
    phone with you, and a lost phone can be removed.
  - Phones only look, until you allow more: changing the frequency and the mode, and, as a second choice, transmitting on
    the FT8 screen. One device at a time has control.
  - **Transmitting lasts only while the phone is there.** When nothing is heard from it for 2 seconds, also when it is
    locked, the station goes back to receive, and the phone has to take control again. *Stop TX* stops at once.
  - The phone and the station talk directly; nothing passes through a server after they have found each other. A few
    networks don't allow that, and the page says so.
  - Not from away yet: sound, transmitting in the keyboard modes, pictures and voice, packet connections, Tune, Auto, the
    TX level, Fox and Hound.
- On a touch screen, tap a decode twice to answer it.

### Fixed
- **Halt TX could be missed** when it was pressed just as a transmission was starting (while the message was being made,
  the radio keyed or the sound output opened), and the transmission went on. Now it stops then too, and so does Tune.
- **WSPR never transmitted with its share of periods set to 100 %**, and less often than set with other high values. Now
  100 % is every second period; two in a row are still never sent.

### Known issues
- Remote access was tried with one iPhone and one real radio, in FT8. The other modes of the FT8 screen were tried with a
  pretend radio.

## 0.1.39 — 2026-12-19

### Added
- **My frequencies…** next to the frequency list on the FT8 screen: add your own for the mode, such as a DXpedition's,
  with a name (DX when left empty). They are listed after the standard ones, which are marked STD.

### Changed
- **Dark theme: calls to you, and the station you are working, are red on white** in the FT8 decode list, so they stand
  out. New ones still flash first. The light theme is unchanged, and so is the underline highlight style.
- **FT8 and the other WSJT-X modes have one frequency list.** The one next to the mode is gone; choosing in *Usual
  frequencies* changes the band at once, with or without radio control.

### Fixed
- Options saved on the FT8 screen (Auto, Fox, TX level) could be undone by the next save in Settings.

### Known issues
- Your own frequencies were tried with a simulated radio, not yet with a real one.
- Fox and Hound, working several callers and the TX level during Tune have not been tried on the air yet.

## 0.1.38 — 2026-12-19

### Added
- **Auto works everyone who calls you.** When two or more stations answer, they wait in a list on the transmit panel and
  Auto CQ / Auto Call works them one after the other, then goes back to CQ. Farthest first; ⚙ Auto… changes that to
  strongest or longest waiting first. Click a waiting call to work it next, ✕ drops it.
- **After RR73 or 73 it listens for one period before going on.** A station that repeats its report missed the RR73 and
  gets it again, also later on while the next ones are worked. The QSO is logged once.
- **Fox and Hound (FT8 DXpedition mode)**, after WSJT-X: *Operating as* on the FT8 transmit panel.
  - *Hound*: double-click the Fox. DigiStation calls above 1000 Hz, sends its report on the Fox's frequency, and is done
    at the Fox's RR73. It stops calling after 5 minutes.
  - *Fox*: works up to five Hounds at once, with RR73 to one and a report to the next in the same message. Not within
    3 kHz of the usual FT8 frequencies.
  - SuperFox is not included: it is another kind of signal.
- **Column C (US county) is filled in.** The first time an FT8 screen is opened, DigiStation downloads about 140 MB of the
  FCC's public licence list in the background (the screen shows how far it is) and keeps only each call's county (5 MB, no
  names or addresses). It is renewed every month with the other files. Counties worked come from
  your logs (the county in the log, else that of the licence). *Flash orange: a new US county* is a new choice, off at
  first.
  - It is the county of the licence address, from its ZIP code: a ZIP code that crosses a county line counts for the
    county with most of its land. A portable call, or a grid in another state, shows none.

### Changed
- Turning the downloads off (Settings → Digital modes: country file, LoTW users, US counties) now says what is lost, and
  hides columns C and Cty and the LoTW tag.
- With Auto on, a station you answered that goes quiet is left after the set number of tries (⚙ Auto…, 3), so it
  doesn't hold up the others. Before, only calls to a CQ were counted.
- Without Auto, when several stations answer your CQ, the farthest is worked, not the first one decoded.

### Fixed
- With the US county list, the state of a station on a state line is that of its licence, not always the first state of
  the grid square, and it shows without a grid too.
- **The TX level slider works while transmitting**, also during Tune. Before, a change counted only from the next
  transmission. The slider, the ALC and the Enable TX, Halt TX and Tune buttons are now at the top of the Transmit
  panel, in sight without scrolling.
- **The wrong band is no longer reported** to HRD Alert, JTAlert, PSK Reporter and the log:
  - When the radio doesn't go to the band picked in DigiStation, DigiStation goes back to the band the radio is on.
  - When the radio stops giving its frequency, the FT8 screen says so and nothing is sent to PSK Reporter.
  - Signals heard while the band was being changed are not reported: they could be from either band.
  - The status sent to other programs says when each decode starts and ends, as WSJT-X does. Before, it said *decoding*
    all the time.
  - Empty fields are sent the way WSJT-X sends them. HRD Alert stayed on 20 m whatever the band was; the empty fields
    are the likely cause.
  - DigiStation now gives the name *WSJT-X* to these programs, and fills in every field as WSJT-X does. Some programs
    only know that name.
  - A program started after DigiStation is told the band within 15 seconds. Before, it could wait until something changed.
- Settings → Logging said the HRD Logbook is read every 15 seconds; it is every 10.

### Known issues
- HRD Alert's band was fixed from a recording of both programs. Confirmed since: it shows the right band.
- Fox and Hound, working several callers and the TX level during Tune have not been tried on the air yet.

## 0.1.37 — 2026-12-18

### Added
- **Decode list colours from your logs, on the same band and mode**, for the whole row: green = worked and confirmed,
  yellow = worked but not confirmed, orange = not worked on this band and mode, flashing orange = something you hunt
  (a new DXCC country, US state or WPX prefix: Settings → Digital modes). A call to you still flashes red.
- **Columns B, S, C, Cty and P** in the decode list: the call, US state, county, country and prefix, each with ✓ worked
  (green when confirmed) or ✗ new on this band and mode. They fit on a phone too.
- **HRD Logbook, read live** (Settings → Logging): its SQLite logbook file (HRD's default) or its MySQL / MariaDB
  server, every 10 seconds, so a QSO made minutes ago in HRD already counts. Read only.
- **My LoTW log** (Settings → Logging): your LoTW login, stored encrypted; the first download is the whole log, after
  that only new QSOs and confirmations, every 30 minutes (Settings: 15 at least).
- **Radio control through radio sharing** (Settings → Radio → Radio sharing): DigiStation talks to the radio itself on
  the CAT port radio sharing holds (Yaesu radios), so it needs no other program running. HRD connects to
  DigiStation's port alongside it. Start DigiStation first, then HRD.
- **TX level slider** on the FT8 transmit panel, which takes effect at once. With radio sharing the panel also shows the
  radio's ALC while transmitting, in red with "too high: lower the TX level" when it stays over 30 %.
- With radio sharing on, the FT8 transmit panel says when HRD is not connected to it. When DigiStation reaches the radio
  through HRD, it says in red that the radio will not work until HRD connects.

### Changed
- **High SWR now stops transmitting.** With an SWR meter set up, an SWR over 3 for a second halts TX and puts the radio
  back to receive. Settings → Radio → Stop transmitting above SWR changes the limit; 0 turns it off.
- The decode list's old colours (magenta, violet, amber) and *Dim them instead* are gone: the ones above replace them.

### Fixed
- With HRD control, DigiStation links to HRD again whenever HRD connects to radio sharing. Before, a link made earlier
  went stale: HRD answered OK, but the band, the mode and Tune did nothing.
- Tune radio always changes the frequency, even when the radio won't take the mode; it says so.
- HRD that answers a mode change with nothing: DigiStation checks what mode HRD shows instead of failing.
- Closing DigiStation could leave it running unseen: a browser still connected to the web interface, or a radio port
  that would not close, held it up. Now connections are closed at once, radio sharing gets 3 seconds (after putting
  the radio back to receive), and DigiStation ends after 8 seconds whatever still hangs.

### Known issues
- The county column always shows –: it needs a callbook lookup for the station decoded.
- WRL as a confirmation source is not offered yet: its API documentation needs a login.
- Radio control through radio sharing, the ALC reading and the SWR stop were tested with a simulated radio, not yet on
  the air.

## 0.1.36 — 2026-12-18

### Changed
- **Auto CQ and Auto Call log their QSOs without asking**, even with "Log completed QSOs without asking" off. QSOs
  you make by hand still bring up the Log QSO pop-up (unless that setting is on).

### Known issues
- Tested on the bench, not yet on the air.

## 0.1.35 — 2026-12-18

### Changed
- **Log QSO** is a pop-up now: when a QSO is complete it comes up over the FT8 screen, in any window size, and stays
  until you press **Log QSO** or **Discard**. It doesn't lock the screen, so **Halt TX** still works while it is open.
- A new decode that calls you, or comes from the station you are working, flashes red for a few seconds, then stays red.

### Fixed
- **Enable TX** could not be turned off while **Auto CQ** was ticked: Auto CQ switched it straight back on. Turning
  Enable TX off, or **Halt TX**, now unticks Auto CQ and Auto Call as well.
- **FT8 and the other WSJT-X modes:** your own transmission no longer comes back as a decode (for example
  `CQ <your call>` at -25 dB in your own transmit period). As in WSJT-X, a period you transmitted in is not decoded.

### Known issues
- Not yet tried on the air: the problems were seen live with 0.1.33 on an FTDX10, and the fixes tested on the bench.

## 0.1.34 — 2026-12-17

### Added
- **SWR alarm** (Settings → Radio, under the SWR meter; off at first): while the SWR stays over the warning limit,
  an alarm sound on a sound card you pick (beeps, two-tone or siren, volume) and/or an Embrava Blynclight on USB in the
  colour you pick, steady or flashing, with the Blynclight Plus's own tune if you like. A Test button tries it; clicking
  the SWR at the top silences it until the next transmission. It never stops a transmission. Tried with a Blynclight
  Plus on Windows 11, and a stand-in for rigctld (no radio).

## 0.1.33 — 2026-12-17

### Added
- **SWR meter:** SWR is shown at the top right while transmitting (Settings → Radio), read from the radio control's
  Hamlib rigctld, from another rigctld-style program (so it works with HRD too), or from radio sharing. Above a limit
  you set (2.5 at first) it turns red and warns; it does not stop the transmission.
- **Radio sharing with Ham Radio Deluxe** for the Yaesu FTDX10 and FTDX101 (off by default): DigiStation opens the
  radio's CAT port and HRD connects to DigiStation at `tcp://127.0.0.1:2001`, so HRD keeps control while DigiStation
  reads SWR. If HRD keyed the radio and then disconnects or goes silent for 15 seconds, the serial link drops, or
  DigiStation closes, the radio is put back to receive.

### Fixed
- Closing the window after using a digital mode left DigiStation running unseen. It now stops and quits.

### Known issues
- Both were tested with a simulated radio only, not yet with a real radio or COM port. Compare the SWR with the radio's
  own meter, and set the radio's TX time-out timer: ending DigiStation in Task Manager skips putting it back to receive.

## 0.1.32 — 2026-12-16

### Fixed
- **Tune radio** and tuning from the DX cluster could end 700 or 1400 Hz off: some radios (seen on an FTDX10) move
  their dial when the mode changes. The mode is now set first and the frequency after it, and starting a mode screen
  leaves the dial where it was.
- **Mode scanner:** FT8 and FT4 are now known by their sync tones, so a busy FT8 band is no longer taken for Contestia,
  MFSK or MT63.
- **Web interface:** saving Settings in a browser no longer cuts it off ("Connection to DigiStation lost"), and a new
  password signs out whoever used the old one.
- **Web interface:** it follows the Theme in Settings (it went by the browser's own light or dark). On a phone held
  sideways the connections and modes can be reached again, and the Voice screen's fields fit a phone.
- **FT8 and the other WSJT-X modes:** the **Log QSO** box is now right under the waterfall. It was at the bottom of the
  transmit panel, out of sight unless the window was large. In a small window the messages keep their width.
- **MSK144** on 70 cm is 432.360 MHz, as in WSJT-X.

### Known issues
- **Tune radio** was tried on an FTDX10 through HRD with 0.1.31, where the new order (mode, then frequency) landed
  right every time; this build itself has not been on a real radio yet.
- The mode scanner's FT8 and FT4 were tried with simulated busy bands, not yet on the air.

## 0.1.31 — 2026-12-16

### Added
- **Usual frequencies on every mode screen:** a bar lists where each mode is found, band by band, and **Tune radio**
  puts the radio there in the right mode (with HRD or Hamlib set up; without, it shows what to set by hand). The dial
  follows your own audio frequency, so the signal lands where it should.
- **Country** (Settings → General): USA, Canada, Mexico, United Kingdom, Germany and France. Only the frequencies the
  country allows are offered, and the radio's dial is shown as in or out of range, counting the whole signal and what
  is sent (data, pictures, voice). The limits are those of the highest licence class.

### Fixed
- **JT4, Q65 and FST4** no longer list FT8's frequencies on HF. As in WSJT-X, FST4 has 2200, 630 and 160 m, Q65 6 m and
  up, and JT4 none (it is used from 2.3 GHz up). Switching to a mode not used on HF leaves the radio where it is.
- **SSTV** now puts the radio on LSB below 10 MHz (not on 60 m), where SSTV is sent that way; it was always USB.
- Tuning from the DX cluster no longer moves the radio while a keyboard mode or digital voice is transmitting.

### Known issues
- **Tune radio** has been tried with a stand-in for Hamlib's rigctld, not yet with a real radio or with HRD.
- The limits are a help, not a licence check: power is not checked, lower licence classes have less, and nothing stops
  you transmitting out of range. Mexico's table is from 2021.

## 0.1.30 — 2026-12-15

### Added
- **FreeDV digital voice:** RADE V1/V2 and codec2 700D, 700E, 1600, 700C, 2400A/B and 800XA through the codec2 and
  rade_c command-line tools, with its own speaker and microphone and a Talk button. Works on Windows: a script
  (`scripts/freedv-tools-windows.ps1`) builds the tools there with a portable compiler.
- **M17 digital voice** on the same screen, through m17-tools (`m17-mod`, `m17-demod`) and an FM radio's 9600 Bd data
  port: sends your callsign, shows who is calling; channel access number and an "inverts" option for radios that flip
  the signal.
- **ARDOP, VARA HF/FM, FreeDATA and Mercury:** connected links to a BBS or node through ardopcf's or VARA's host interface
  (FreeDATA and Mercury through their VARA-style ones).
- **JS8 through JS8Call:** a connection to JS8Call's TCP API: directed messages shown, typed lines sent as JS8
  messages, frequency and speed from the box.
- **APRS:** a connection type of its own over any KISS link (DigiStation's sound card too): positions (plain,
  compressed, Mic-E) with distance and bearing, status, objects and items; messages to you acked; messages you send
  are numbered and retried until acked; a position beacon if you set one.
- **DigiStation's own packet modem:** a KISS connection or monitor can use *DigiStation's sound card* instead of
  Direwolf or a TNC: 1200 Bd AFSK (VHF/UHF FM, APRS), 300 Bd AFSK (HF) or 9600 Bd G3RUH, with the sound card and radio
  from Settings. It waits for a clear channel before sending. Not yet tried on the air.
- **FX.25 and IL2P** on that modem: always heard, and *Send as* picks plain AX.25, FX.25 or IL2P. Error correction gets
  frames through noise that plain AX.25 loses.
- **Mode scanner, Hell:** every Hell mode is named, and sure: Slow Hell, Feld Hell X5 and X9, FSK Hell-245 and -105
  and Hell 80 as well as Feld Hell. Hell's letters give it away: its font draws each row twice, so read at the right
  speed by our own Hell receiver the pixels pair up down each column.
- **Mode scanner:** IFKP-0.5 and the slow FSQ speeds (1.5, 2, 3) are named.
- **SSTV gallery:** **Gallery…** in the SSTV toolbar shows the pictures received, newest first, with when, the mode
  and the frequency; click one for it full size, or delete it.

### Fixed
- **Mode scanner:** IFKP was named "SSTV Robot B&W 8" and slow FSQ "WEFAX", both as sure (so a mode set to Decode
  could switch to them): a picture is now only one when the band holds more than one narrow signal. Slow Hell and
  FSK Hell-105 were named FT4 as sure: FT8 and FT4 are now sure only from their time slots.

### Changed
- **SSTV:** a picture's file name now has the radio's dial frequency when the radio is connected
  (`sstv_20261214_183501_M1_14230kHz.png`).

### Known issues
- Not yet tried on the air: DigiStation's own packet modem (1200, 300 and 9600 Bd, FX.25, IL2P), APRS, FreeDV and
  M17. The modem has not been tried against Direwolf or a hardware TNC either.
- JS8Call, ARDOP, VARA, FreeDATA and Mercury have only been tried against stand-ins of their interfaces, not the
  real programs.
- FreeDV and M17 need their tools built (on Windows with `scripts/freedv-tools-windows.ps1`); they are not included.

## 0.1.29 — 2026-12-14

### Added
- **Mode scanner:** **Scan** in the keyboard screen's toolbar (off by default) names every signal on the waterfall
  from its shape (tones, carriers, speed, keying), over it on the waterfall and in a list; click one to go to it.
  Modes that sound alike are named together. It runs in its own process. It hasn't been tried on the air yet.
- **Mode scanner, sure detections:** packet (a frame with a right checksum, and who sent it, at 1200 or 300 Bd),
  WEFAX (start and stop tones, or the picture's line rate), SSTV (its line timing), NAVTEX (our receiver locks on),
  and FT8 / FT4 (on their time slots; off the slots it asks whether the PC's clock is right).
- **Mode scanner, what to do with each mode:** **Scan modes…** sets each mode to Show (the usual), Ignore (left
  out) or Decode (the receiver goes to a signal of that mode the scanner is sure of, but only when it is free: not
  on a signal still heard, not sending, and not changed by you in the last 20 s).
- **Mode scanner clips:** **Clip** saves 6 s of one signal (WAV, a picture of it, what was measured) in the "Scan
  clips" folder; **Clips…** lists them, and **Ask AI** sends one clip's picture and measurements to the AI you set
  in Settings → Mode scanner AI (Claude, or an OpenAI-style API: ChatGPT, Gemini, a local model) and keeps its
  answer. Nothing is sent unless you click Ask; the key is stored encrypted.

### Known issues
- The mode scanner has only been tried with our own transmitters, not on the air. It doesn't yet tell apart Hell's
  faster modes, FSK Hell or Hell 80, and slow FSQ and IFKP-0.5 are hit and miss. Ask AI has only been tried against a
  stand-in server, not a real AI service.

## 0.1.28 — 2026-12-13

### Fixed
- The DominoEX line in the sidebar now reads "Micro, 4 … 88" (it still said 22 after DominoEX 44 and 88 came in).

## 0.1.27 — 2026-12-13

### Added
- **More of fldigi's modes:**
  - **DominoEX 44 and 88**, fldigi's fast speeds (43 and 86 baud, 1550 Hz wide).
  - **PSK63F**, PSK63 with error correction and no interleaver (MultiPSK's PSK63 FEC).
  - **Plain multi-carrier PSK:** PSK125C12, PSK250C6, PSK500C2, PSK500C4, PSK800C2 and PSK1000C2 (fldigi's 12xPSK125 … 2xPSK1000), 2 to 12 BPSK carriers with no error correction.
  - **OFDM:** OFDM-500F, OFDM-750F, OFDM-2000F, OFDM-2000 and OFDM-3500, fldigi's 8PSK (500F: 4PSK) on 3 to 8 carriers two baud apart; 500F, 750F and 2000F with error correction. 2000 and 2000F stay on 1325 Hz and 3500 on 2250 Hz, as in fldigi. In the tests 500F copies at +3 dB SNR, 750F at +6, 2000F at +15; noise alone prints nothing.
  - All of them switch on fldigi's RSID (fldigi has none for OFDM-3500), log as ADIF (DOMINO / PSK / OFDM with that submode), and are in the PSK and DominoEX lists.
- **More SSTV modes (receive), 48 in all:**
  - **MMSSTV's narrow modes:** MN73, MN110, MN140, MC110, MC140 and MC180. They use 1900 to 2300 Hz and have their own 24-bit VIS code.
  - **AVT 90:** it has no sync pulses, so where its lines start is read from the coded header sent after its VIS code. As in MMSSTV, its slant is not put right.
- **SSTV send:**
  - **Picture…** chooses a picture. It is fitted to the mode's size and shown, with your call (or any text) written on it.
  - **Send picture** keys the radio and sends the picture in the mode chosen (any of the 48), VIS code first. **Stop sending** (or Esc) stops it.

### Testing
- **DominoEX 44 and 88:** decode clean, read a copy of fldigi's transmitter written out from `dominoex.cxx`, and ours sends the same audio. They copy at -6 and -3 dB SNR.
- **PSK63F:** goes through every PSK-R test (any timing, anywhere in the passband, fldigi's transmitter written out). It copies at -6 dB.
- **Plain multi-carrier PSK:** decodes clean, any timing, a little off tune. It copies at +9 dB (PSK500C2, PSK800C2) and +12 (the rest). Noise alone and the end print nothing (also checked over 10 × 30 s of noise per mode). It sends what fldigi's transmitter, written out from `psk.cxx`, sends, and reads that back. An engine test sends PSK500C2 end to end.
- **OFDM:** decodes clean, any timing, on fldigi's frequency or elsewhere, 4 Hz off tune. It copies at +3 dB (500F), +6 (750F), +15 (2000F), +21 (2000) and +24 (3500); noise alone prints nothing. It sends what fldigi's transmitter, written out from `psk.cxx`, sends, and reads its whole transmission. An engine test sends OFDM750F end to end, and the real-app test runs OFDM500F and OFDM750F (receive, AFC, send, log).
- **RSID:** the new modes switch.
- **SSTV narrow modes:**
  - Every narrow VIS code is heard as itself and nothing else; one not known is named.
  - They come back 60 Hz off tune (both ways), with the sound card 0.2 % fast or slow, and started by hand.
- **SSTV AVT 90:**
  - It comes back to within 4 of 255 whether the audio starts at its first, second or third VIS code, and with most of the header lost under noise.
  - It is started by hand during the header, and it still comes back weak (about 8 dB SNR).
- **SSTV noise:** ten minutes of noise at three levels starts no picture.
- **SSTV send:**
  - Sent a piece at a time, it is the same audio as all at once.
  - The engine keys up, sends a Robot B&W 8 picture that reads back as sent, and keys down. A wrong-size picture is refused. Stop keys down at once.
  - The screen test chooses a picture, checks the preview, sends it (the fake radio keys up, then down when it has gone), and stops a second one.

## 0.1.26 — 2026-12-12

### Fixed
- **SSTV Robot 36 after a gap in the audio:** the rest of the picture is now on the right lines. Before, after the receiver put the line order right, every line from the gap to the end was drawn two lines out, and the bottom two rows were spoiled. It now steps back the half unit that was lost instead of on, and checks the line order at the sync it found rather than where the old timing put it. A gap of about half a line (70–80 ms), which before lost the signal, is now counted as one jump whichever of a unit's two syncs is found.
- **SSTV: a gap in the audio early in a picture** now spoils only the line or two it falls in. Before, every line before it was redrawn wrong at the end (with MP73, up to 8 lines). When the receiver sees the audio jump, it now keeps the timing it had for the lines before the jump, and the final redraw fits each line only from the sync pulses on its own side. A Robot 36 line-order correction straight after a jump is treated as a correction of that jump.

### Testing
- **SSTV** (`src/test/sstv.test.ts`): a new test sends Robot 36 with one brightness per line and skips 40 to 200 ms of audio (including about half a line): every line outside the unit the gap is in must be its own line. It fails on the old code.
- **SSTV** (`src/test/sstv.test.ts`): the dropout test also skips audio early in the picture (MP73 50 ms, Martin 1 40 ms, PD 120 125 ms), allowing at most two units spoiled. It fails on the old code.
- **SSTV in the real app** (`scripts/sstv-test.js`): Chromium's fake sound card plays the test file by the clock and now and then skips ahead (50 ms once, about 4 s once, with no samples missing). A picture that doesn't match is now checked again on the recording's next loop, and a real fault fails both. The audio received was recorded and decoded offline to show the skips came from the fake sound card and not DigiStation.

## 0.1.25 — 2026-12-12

### Added
- **More SSTV modes**: 41 now, up from 18.
  - **Martin and Scottie:** Martin 3 and 4, and Scottie 3 and 4 (the 128-line versions).
  - **Robot:** Robot 24, and Robot B&W 8 and 12.
  - **Wraase:** SC2-60 and SC2-120.
  - **MMSSTV's own modes:** MR73, MR90, MR115, MR140 and MR175; MP73, MP115, MP140 and MP175; and ML180, ML240, ML280 and ML320. Their 16-bit VIS code (0x23, then the mode) is read, and one not known is named by its two bytes.
  - **FAX480** (black and white, 512 × 500). It has no VIS code, so it starts on its own start signal: 5 s of 1500 and 2300 Hz in turn.
  - Each mode is in the SSTV screen's list for **Start picture** too.
  - All timings are from MMSSTV's source (QSSTV's for FAX480).
  - Not added: AVT, whose lines have no sync pulses and which starts with a coded header, and MMSSTV's narrow modes (MN and MC), which use another band and a 24-bit VIS.

### Fixed
- **The "new version" note no longer covers the 7PLUS buttons** in a short window. The 7PLUS heading and its **Open files…** and **Encode file…** buttons keep their room. The Digital and Connections lists above them scroll instead, and so does 7PLUS's own list of files when it is long. The longer Digital list (18 modes) made this happen at ordinary window heights.
- **Wraase SC2-180's line** is now MMSSTV's 711.0437 ms. It was 0.02 ms short, which slanted the picture a little until the sync fit caught up.
- **A picture cut short by the next VIS** keeps only the lines up to its last sync pulse. Before, the silence between two pictures was saved as extra lines. This was already done when the signal was lost.
- **VIS codes** are read with tighter tones, ±45 Hz for the start and stop bits and ±50 Hz for the data bits. Before, the loose ±60 Hz could read a false 8-bit code from a 16-bit one taken half a bit out of step.

### Testing
- **SSTV** (`src/test/sstv.test.ts`):
  - Every mode, old and new, sent and read back.
  - The new modes with the sound card 0.2 % fast, and MP73 and FAX480 60 Hz off tune.
  - MR73 at about 8 dB SNR.
  - Every 16-bit code read as itself and nothing else, and an unknown one named.
  - Pictures started by hand in Robot 24, MR73, B&W 8 and FAX480.
  - Every line length checked against MMSSTV's, and the screen's mode list checked against the decoder's.
- **Sidebar** (`scripts/sidebar-test.js`, new): with the note showing, at 860, 700 and 600 px high, nothing in the 7PLUS section is under the note and the footer is whole.
- **SSTV in the real app** (`scripts/sstv-test.js`): after the Robot 36 picture, a short MMSSTV MP73 picture comes in on its 16-bit VIS code and is saved as a PNG that matches what was sent.

## 0.1.24 — 2026-12-12

### Added
- **RSID, fldigi's mode ID**, receive and send, on the keyboard screen. This is the first part of the mode scanner on the roadmap.
  - **RxID** in the toolbar listens across the whole passband, whatever the mode. It shows what it heard and where (for example "RSID 14:02:11Z: Olivia 8/250 at 1505 Hz") with a **Switch** button. **RxID + switch** goes straight to that mode, speed and frequency, even a mode hidden in Settings → Modes. **RxID off** doesn't listen.
  - It names every mode fldigi has an RSID for, including ones DigiStation doesn't have, such as packet, SSTV, OFDM and JT65.
  - **TxID** sends the RSID for the mode and speed in use at the start of each transmission (off by default, as in fldigi).
  - Written out from fldigi's source: the same code table and coding, and the same search, allowing one wrong symbol. On LSB (RTTY's usual sideband) RSIDs are read and sent upside down, as fldigi does. In the tests every mode we have is named and found within 6 Hz (fldigi's precision) at 0 dB SNR in 3 kHz, down to about −12 dB, and noise alone or a steady carrier finds nothing. It uses about 5% of a CPU core while listening.
  - Built so more detectors (packet, a signal's shape) can be added the same way; SSTV's VIS code is the second.
- **SSTV receive**, in colour, as a new entry under *Digital*.
  - **Modes:** Martin 1 and 2, Scottie 1, 2 and DX, Robot 36 and 72, PD 50 to PD 290, Wraase SC2-180, and Pasokon P3, P5 and P7.
  - **Starting:** a picture starts on its VIS code, which picks the mode; **Start picture** reads one in the chosen mode when its VIS was missed, with the line start found from the sync pulses. **End picture** ends one early.
  - **Slant and tuning:** the sync pulses are fitted line by line, so a sound card a little fast or slow and a start a few ms out are put right as the picture comes in. A signal up to 250 Hz off tune is put right from the VIS leader. A dropout in the audio (a gap in the sound card's samples) is followed: the timing moves to where the syncs went, and only the lines next to it are spoiled.
  - **Saving:** each picture is drawn again with the final timing and saved as a PNG in the data folder's `SSTV` folder.
  - **On other modes:** a VIS code heard there is shown like an RSID ("VIS 14:02:11Z: SSTV Martin 1 at 1900 Hz"). **RxID + switch** goes to SSTV and still gets that picture from its start. fldigi's RSID for SSTV now goes to the SSTV screen too.
  - Uses well under 1 % of a CPU core. Receive only for now.

### Testing
- **SSTV** (`src/test/sstv.test.ts`): every mode sent and read back within 3 of 255 per colour, also with the sound card 0.2 % fast and 60 Hz off tune; a picture at about 8 dB SNR; a minute of noise starts nothing; pictures started by hand; a picture heard on another mode kept and drawn after a switch; dropouts of 40 and 125 ms and of a whole Robot 36 line spoil only a few lines.
- **SSTV in the real app** (`scripts/sstv-test.js`): the screen is on PSK31 with RxID + switch. A Robot 36 picture with its VIS code comes in; the screen switches to SSTV and draws it from the start. The PNG saved in the data folder matches what was sent (3.9 of 255 off). Start picture and End picture work.
- **RSID in the real app** (`scripts/rsid-test.js`): a recording with fldigi's RSID for Olivia 8/250 and then Olivia 8/250 calling CQ. The screen is on PSK31 with Olivia hidden; it names the RSID, switches to Olivia 8/250 on the signal's frequency, and prints the CQ.

## 0.1.23 — 2026-12-11

### Added
- **Choose the modes you see:** Settings → Modes has two boxes for each mode.
  - Untick the first to hide that mode from the sidebar and the keyboard screen's mode list. All are shown at first, and "Show all" or "Hide all" set them at once. A hidden mode still works from a macro, the DX cluster or a saved setting.
  - Tick **Top** to keep a mode at the top: those come first, A to Z, then the rest A to Z.
  - The sidebar and the mode list are now sorted A to Z.
- **8PSK pilot tone**: a "Pilot" box in the toolbar for the 8PSK modes (off by default, as in fldigi) sends fldigi's pilot, a weak carrier one baud below the signal, 30 dB down. fldigi's 8PSK tunes itself only on that pilot (with its pilot option on), so turn it on when working fldigi.
  - With it on we also tune on the pilot as fldigi does (its strongest 1 Hz bin around where it should be, the same twice running), and only when it stands well clear, so a signal without a pilot, or noise, leaves the tuning alone. Our phase AFC already pulls in without it.
  - It takes about 3% of the transmit power; in the tests copy is the same with or without it, and a receiver with the box off reads a signal that carries it. Not yet tried against fldigi itself or on the air.
- **PSK63RC4 … PSK1000RC2**, fldigi's multi-carrier PSK-R, all twenty, in the PSK speed list: 2 to 32 PSK-R carriers 1.4 baud apart, the coded symbols going to the carriers in turn, so 2 to 32 times the text speed for a stronger signal.
  - In the tests PSK63RC5 and PSK250RC2 copy at 0 dB SNR in 3 kHz, PSK125RC4 at +3, PSK500RC4 and PSK1000RC2 at +9, PSK125RC16 and PSK63RC32 at +9 to +12; noise alone prints nothing.
  - The widest (PSK63RC32, PSK125RC16, PSK500RC4, PSK1000RC2) fill most of a 3 kHz passband, so they tune only a little either side of 1500 to 1600 Hz.
  - Logged as ADIF mode PSK with submode PSK63RC4 … PSK1000RC2. Our transmitter sends what fldigi's sends, written out from its source, and its whole transmission reads back. At the end we send 1s where fldigi sends a few 0 bits to fill the last group of carriers (those lose the last character, in fldigi too). Not yet tried against fldigi itself or on the air.
- **8PSK125, 8PSK250, 8PSK500 and 8PSK1000**, fldigi's 8PSK without error correction, in the PSK speed list: eight phases, three bits a symbol, so three times the text speed of BPSK at the same baud (8PSK125 sends about 60 characters a second).
  - In the tests 8PSK125 and 8PSK250 copy at +9 dB SNR in 3 kHz, 8PSK500 at about +12 and 8PSK1000 at +15; noise alone prints nothing.
  - As in fldigi, a transmission starts with reversals and ends with a steady carrier, which turns the receiver off.
  - Logged as ADIF mode PSK with submode 8PSK125 … 8PSK1000. Our transmitter sends what fldigi's sends, written out from its source. Not yet tried against fldigi itself or on the air.
- **8PSK125F, 8PSK125FL, 8PSK250F, 8PSK250FL, 8PSK500F, 8PSK1000F and 8PSK1200F**, fldigi's 8PSK with error correction, in the PSK speed list: a rate-1/2 code (K=16, K=13, or PSK-R's K=7) and a long interleaver, punctured to 2/3 at 500F and up.
  - In the tests 8PSK125F and 125FL copy at +3 dB SNR in 3 kHz, 250F and 250FL at +6, 500F at +9, 1000F and 1200F at +12; noise alone prints nothing. The text shows one interleaver's length (about 2 s at 125 baud) after it is sent.
  - The receiver uses fldigi's soft bits and prints while the signal's SNR says one is there. 8PSK250F's K=16 decoder takes about a third of a CPU core while listening.
  - Logged as ADIF mode PSK with submode 8PSK125F … 8PSK1200F. Our transmitter sends what fldigi's sends, written out from its source, and its whole transmission reads back. Not yet tried against fldigi itself or on the air.
- **PSK125R, PSK250R, PSK500R and PSK1000R**, fldigi's robust PSK (as used by PSKmail), in the PSK speed list. These are BPSK at the same speeds with MFSK's Varicode, a K=7 error-correcting code and an interleaver: half the text speed, for copy about 3 dB further into the noise and through short fades.
  - In the tests PSK125R copies at −6 dB SNR in 3 kHz (plain PSK125 needs −3), PSK250R at −3, PSK500R at 0 and PSK1000R at +3. PSK250R comes through 0.2 s with no signal, where PSK250 loses text.
  - As in fldigi, a transmission starts with a preamble through the code and ends with a run of 1s. The text shows a second or so after it is sent, and noise alone prints nothing.
  - Logged as ADIF mode PSK with submode PSK125R … PSK1000R. Our transmitter sends what fldigi's sends, written out from its source. Not yet tried against fldigi itself or on the air.
- **MFSK64L and MFSK128L**, fldigi's long-interleave MFSK: the same tones as MFSK64 and MFSK128 with an interleaver 40 times deeper (400 and 800), so a fade or a burst of noise up to a couple of seconds is put right. The text shows about 20 s after it is sent. In the tests both come through 2 s with no signal at all, where MFSK64 and MFSK128 lose part of the text; in steady noise MFSK64L copies at −7 dB SNR in 3 kHz and MFSK128L at −4 (1 to 2 dB better than the short ones). Logged as ADIF mode MFSK with submode MFSK64L or MFSK128L. Our transmitter sends the same audio as fldigi's, written out from its source.
- **RTTY: 7 or 8 data bits, a parity bit and 1, 1.5 or 2 stop bits**, as in fldigi's RTTY settings, in the RTTY toolbar. 5 bits is Baudot as before and stays the default (no parity, 1.5 stop bits); 7 and 8 bits send plain ASCII, lower case and all, with NUL as the idle. The parity bit (even, odd, zero or one, with fldigi's names; 7 and 8 bits only) drops a character whose parity is wrong, so less noise reaches the screen. The status line shows the framing when it is not the usual one. Both stations must use the same. In the tests fldigi's transmitter at these settings, written out from its source, sends the same audio as ours, and its audio decodes.

### Fixed
- **8PSK125F and 8PSK125FL:** a signal about 8 Hz off tune (half a phase step a symbol) no longer prints a few junk characters before the text. The receiver now waits again after its tuning steps back on the preamble. With the pilot tone on, exactly −8 Hz can still print some.
- **MFSK receiver:** after a very long run of bits with no character in it, the next character is no longer read from the middle of a code (it could print a stray space).

### Testing
- **Slow Hell in the real app:** the Hell screen's end-to-end test (`scripts/hell-test.js`) now waits longer for the slower modes, so it runs at Slow Hell too (about 5 minutes): it receives and paints "CQ CQ DE", answers with F2, and logs HELL SLOWHELL. Every Hell variant now has a real-app test.

## 0.1.22 — 2026-12-11

### Added
- **DominoEX** (fldigi's IFK+ mode without error correction) on the keyboard screen, with its own sidebar entry: DominoEX Micro, 4, 5, 8, 11, 16 and 22 in the toolbar (DominoEX 11 by default). The same 18 tones as THOR, where only the step from one tone to the next counts, so drift and tuning a few tones off do not matter; with no error correction the text comes out at once and is faster than THOR at the same speed, but noise garbles it sooner. fldigi's CR STX CR … CR EOT CR framing (Micro: CR only); a transmission prints as a new line and the text. What fldigi sends in its secondary channel while idle is not shown. QSOs log as ADIF mode DOMINO with submode DOM11, DOM-M and so on. Written out from fldigi's source: the receiver reads a copy of fldigi's transmitter and ours sends the same audio. In the tests DominoEX 16 copies at −10 dB SNR in 3 kHz, DominoEX 11 at −12, DominoEX 4 at −14. fldigi's optional MultiPSK FEC is not included. Not yet tried on the air.
- **MT63** on the keyboard screen, with its own sidebar entry: 64 carriers with strong error correction (each character a 64-bit Walsh code spread over 32 or 64 symbols), so it copies through fading, noise and interference; it is used on EmComm nets. MT63-500, 1000 and 2000 Hz wide, short or long interleave, in the toolbar (MT63-1000 long by default). Like fldigi it starts with the lowest carrier at 500 Hz; click the waterfall to move it. The text starts printing some seconds after the other station starts (the interleave: about 3 s at 1000 Hz short, 6 s long), and once something is heard the toolbar shows the signal-to-noise and how far the signal is from where you listen, as fldigi does. QSOs log as ADIF mode MT63. Written out from fldigi's source (fldigi's 8 kHz modem, resampled): in the tests our transmitter's audio is the same as fldigi's transmitter math worked out directly, MT63-1000 long copies at −5 dB SNR in 3 kHz, MT63-500 at −8 dB, MT63-2000 at −2 dB, and noise alone prints nothing. 7-bit text only, as fldigi's default (no 8-bit escape). Not yet tried against fldigi itself or on the air.
- **More speeds for PSK, MFSK and THOR**, all from fldigi's source:
  - PSK500, PSK1000, QPSK125, QPSK250 and QPSK500. The PSK receiver now works at any speed: PSK1000 has 12 samples a symbol, not 24. PSK1000 is about 2 kHz wide, so its frequency is kept between 1100 and 2100 Hz.
  - MFSK4, MFSK8, MFSK11, MFSK22, MFSK31, MFSK64 and MFSK128. MFSK4 and MFSK8 have 32 tones, MFSK31 has 8, MFSK11 and MFSK22 run at fldigi's 11025 Hz, and MFSK128 has a 20-deep interleaver. fldigi's long-interleave MFSK64L and MFSK128L are not included.
  - THOR Micro (2 baud, 36 Hz wide, CR-only framing), and the fast THOR 25x4, 50x1, 50x2 and 100 with fldigi's K = 15 code and a 50-deep interleaver.
  - QSOs log with the ADIF 3.1 submodes (MFSK64, THOR-M, THOR25X4, QPSK500 and so on).
  - In the tests (SNR in 3 kHz):
    - MFSK4 copies at −18 dB, MFSK8 and MFSK11 at −14, MFSK16 at −12, MFSK22, MFSK31 and MFSK32 at −10, MFSK64 at −6, MFSK128 at −2;
    - THOR Micro at −19, 25x4 at −9, 50x1 and 50x2 at −5, THOR100 at −2;
    - QPSK125 at −3, PSK500 and QPSK500 at +3, PSK1000 at +6.
  - Our transmitters send the same audio as fldigi's transmitter written out from its source, now checked for MFSK31, MFSK4, MFSK11, MFSK128, THOR Micro, 25x4 and 100 as well.
- **Throb and ThrobX** on the keyboard screen, with their own sidebar entry: Throb 1, 2 and 4 and ThrobX 1, 2 and 4 (Throb 2 by default), written out from fldigi's `throb.cxx`.
  - Slow, narrow modes with no error correction. Each character is one symbol, a pair of tones (or one, in Throb) from 9 or 11 tones 8 Hz apart (16 Hz for Throb 4 and ThrobX 4).
  - The receiver finds the preamble's centre tone up to 5 Hz off (Throb 2 and ThrobX 2: 2 Hz), then follows with fldigi's AFC.
  - Each character waits two symbols before it prints, so noise and the end of a transmission leave no stray characters.
  - QSOs log as ADIF mode THRB with submodes THROB1 … THROB4 and THRBX1 … THRBX4.
  - In the tests (SNR in 3 kHz), Throb 1 and ThrobX 1 copy at −15 dB, Throb 2 and ThrobX 2 at −12, Throb 4 at −6 and ThrobX 4 at −5. Our transmitter sends the same audio as fldigi's transmitter written out from its source, and the receiver reads it.
- **WEFAX** (receive only), with its own sidebar entry, written from fldigi's `wefax.cxx`.
  - IOC 576 and 288, 60 to 240 lines a minute, 1900 Hz carrier, 800 Hz shift.
  - fldigi's FM discriminator, APT start and stop by counting black-white transitions, and phasing lines to line the picture up; pixels averaged over their samples.
  - The picture shows line by line on the screen, and each one is saved as a PNG in the data folder's WEFAX folder when it ends (APT stop, or 3000 lines).
  - No typing, macros or TX on the WEFAX screen; the engine refuses to transmit WEFAX. Logs as ADIF mode FAX.
  - In the tests a chart comes through lined up to within a pixel at IOC 576 and 288 and 60 to 240 lines a minute, and still starts and lines up at 5 dB SNR (3 kHz); two minutes of noise start nothing.
  - Not included: fldigi's AFC, slant correction, colour faxes and manual start.
- **NAVTEX and SITOR-B** (receive only), with their own sidebar entry, written out from fldigi's `navtex.cxx`.
  - 100 baud, 170 Hz shift, CCIR 476 with its time-diversity error correction; fldigi's receiver (W7AY's automatic threshold correction, early/late bit timing, the search for the characters and their copies, and the same ways of mending a bad character).
  - NAVTEX: the message header (station, subject, number) and the signal-to-noise in the toolbar; what comes between messages is held until the next ZCZC. SITOR-B: the text as it comes.
  - No typing, macros or TX on the NAVTEX screen; the engine refuses to transmit NAVTEX.
  - Logs as ADIF mode TOR with submode NAVTEX or SITORB.
  - In the tests (SNR in 3 kHz) a message reads whole at −5 dB, and two minutes of noise print nothing. fldigi's transmitter, written out in the tests, reads.
  - Not included: fldigi's AFC, station list and message log.
- **IFKP**, with its own sidebar entry: IFKP 0.5, 1.0 (default) and 2.0, written out from fldigi's `ifkp.cxx`.
  - 33 tones, incremental frequency keying like FSQ, and a varicode of one or two symbols a character.
  - The receiver shows the station after "de " as heard, with fldigi's signal-to-noise.
  - QSOs log as ADIF mode MFSK with submode IFKP (ADIF has no IFKP).
  - In the tests (SNR in 3 kHz) IFKP 0.5 and 1.0 copy at −10 dB and IFKP 2.0 at −8 dB with the default squelch, IFKP 1.0 at −13 dB with it off, and a minute of noise prints nothing. Our transmitter sends the same audio as fldigi's transmitter written out from its source.
  - Not included: IFKP pictures and avatars.
- **FSQ** (FSQCALL), with its own sidebar entry: FSQ 1.5, 2, 3, 4.5 (default) and 6 baud, written out from fldigi's `fsq.cxx`.
  - 33 tones, incremental frequency keying (no timing to recover), varicode of one or two symbols a character.
  - Every transmission starts with your call and its CRC-8 and ends with fldigi's end mark (directed form). The receiver checks the CRC, prints `K1ABC: ` before the text, and shows the last station heard and fldigi's signal-to-noise.
  - QSOs log as ADIF mode MFSK with submode FSQCALL.
  - In the tests (SNR in 3 kHz) every speed copies at −10 dB with the default squelch, FSQ 4.5 at −13 dB with it off, and a minute of noise prints nothing. Our transmitter sends the same audio as fldigi's transmitter written out from its source.
  - Not included: fldigi's automatic replies to directed commands, and FSQ pictures.
- **RTTY speeds and shifts:** the RTTY screen now offers all of fldigi's speeds (45, 45.45, 50, 56, 75, 100, 110, 150, 200 and 300 baud) and shifts (23, 85, 160, 170, 182, 200, 240, 350, 425 and 850 Hz), and *Custom…* for any shift from 20 to 1000 Hz.
  - The receiver needed no change: every speed with every shift decodes in the tests. 45.45 and 50 baud copy at about −6 dB SNR (3 kHz), 75 and 100 baud at about −3 dB, and 300 baud with 850 Hz shift cleanly at +6 dB.
  - Our transmitter sends the same tones and bit times as fldigi's transmitter written out from its `rtty.cxx` (fldigi puts mark on the upper tone: our *Reverse*), and fldigi's audio decodes at every speed.
  - Not included: fldigi's 7- and 8-bit ASCII, parity, and 1 or 2 stop bits (we send 1.5 and receive any).
- **Hell variants** on the Hell screen (the sidebar entry is now *Hell*), from fldigi's `feld.cxx`: Slow Hell, Feld Hell X5 and X9, FSK Hell-245, FSK Hell-105 and Hell 80, picked from a list next to the mode (Feld Hell stays the default).
  - Slow Hell is 8 times slower than Feld Hell; X5 and X9 are 5 and 9 times faster, keyed hard (X9 is 2.6 kHz wide, so it sits around 1700 Hz). FSK Hell-245, FSK Hell-105 and Hell 80 send two tones 122.5, 55 or 300 Hz apart, a dot on the lower one.
  - Feld Hell's edges are now shaped over 4 ms, as fldigi does, not over a whole dot.
  - The signal meter now measures how much of the power is inside the receive filter, so noise alone stays low in every variant.
  - QSOs log as ADIF mode HELL; the variants with submodes SLOWHELL, HELLX5, HELLX9, FSKHELL, HFSK and HELL80 (ADIF 3.1).
  - In the tests at −3 dB SNR (3 kHz), 70 % (X9) to 95 % (FSK Hell-105) of the dots come back right. Each variant sends the same audio as fldigi's transmitter written out from its source.
- **Credits:** CREDITS.md now names fldigi and gmfsk for the modems written out from their sources (THOR, MFSK, DominoEX, MT63, Throb, Feld Hell, QPSK).
- **MFSK receiver:**
  - It no longer jumps several tones off early in a transmission. The data had not yet used every tone, so a shifted set of tones could look as strong as the right one. After the opening steady tone, the frequency tracking now only follows drift.
  - It finds that steady tone in weaker signals, and the symbol timing no longer wanders during it.
  - It prints nothing after the end of a transmission (EOT) until the next one starts.
  - As a result MFSK16 copies at −12 dB in the tests, where it needed −10.
- **THOR receiver and transmitter:**
  - Our THOR transmissions end with enough NULs to carry the last text through the other side's interleaver and decoder.
  - The receiver stops printing once the silence after a transmission is longer than its own delay, so made-up characters no longer appear.
- **Shared decoder (MFSK and THOR):** a "don't know" symbol pair is now truly neutral. Before, it leaned slightly toward 1 bits, which made stray characters after a transmission.
- **Tests:** they now add noise from a better random-number generator (the plain one showed up as tones in the narrow MFSK and THOR bins). With it, THOR16's figure is −11 dB, not the −12 quoted for 0.1.21.

## 0.1.21 — 2026-12-10

### Added
- **THOR** (fldigi's IFK+ mode) on the keyboard screen, with its own sidebar entry: THOR4 to THOR22 in the toolbar (THOR16 is the usual one). 18 tones where only the step from one tone to the next counts, so drift and tuning a few tones off do not matter, and error correction (MFSK varicode, a K = 7 code and an interleaver) for noise and fading. fldigi's preamble and CR STX CR … CR EOT CR framing; a transmission prints as a new line and the text. QSOs log as mode THOR with submode THOR16 and so on. Written out from fldigi's source: the receiver reads a copy of fldigi's transmitter and ours sends the same audio. THOR16 copies at −12 dB SNR in 3 kHz in the tests. The fast K = 15 THOR modes are not included.
- **MFSK16 and MFSK32** on the keyboard screen, with their own sidebar entry *MFSK*: 16 tones, the same error correction as THOR. The receiver finds the tones itself within about 3 tones of where you click. QSOs log as mode MFSK with submode MFSK16 or MFSK32. Written out from fldigi's source (our transmitter's audio matches a copy of fldigi's); MFSK16 copies at −10 dB, MFSK32 at −8 dB in the tests. Pictures are not supported.
- **Contestia** on the keyboard screen, with its own sidebar entry: Olivia's faster sibling, twice the characters a second with the same tones, capitals and figures only. Speeds 4/125 to 32/1000 (8/250 by default). QSOs log as mode CONTESTI. Checked against a copy of fldigi's encoder; 8/250 copies at −12 dB in the tests.
- **Feld Hell** on the keyboard screen, with its own sidebar entry: the text is painted, not coded. The received picture scrolls in a strip above the text, each column twice one above the other, and you read it by eye; what you type goes out in fldigi's 7x7 font. QSOs log as mode HELL.

### Fixed
- **Olivia now works with fldigi**: about half of the characters were sent and received wrongly against fldigi, because fldigi's Walsh code has a sign the draft specification does not show. The block coding is now checked against a copy of fldigi's encoder. Olivia between two DigiStations was not affected.

None of the new modes have been tried on the air yet.

## 0.1.20 — 2026-12-10

### Added
- **PSK125, PSK250, QPSK31 and QPSK63** on the PSK keyboard screen, in its mode list beside PSK31 and PSK63; the sidebar entry is now *PSK · QPSK* and opens the speed used last. PSK125 and PSK250 are the faster BPSK speeds (the signal is 250 and 500 Hz wide). QPSK sends the same text with error correction (fldigi's code: 4 phases, a Viterbi decoder on receive), so it copies through noise that garbles PSK at the same speed; the text shows about 1.3 s (QPSK31) behind the signal while the decoder makes up its mind. Its meter and squelch go by how well the decoded text fits the signal. QSOs log as mode PSK with submode PSK125, PSK250, QPSK31 or QPSK63. Checked against a copy of fldigi's QPSK transmitter written from its source and against DigiStation's own transmitter (QPSK31 copies fully at −9 dB SNR in 3 kHz); not yet against fldigi itself or on the air.
- **CW (Morse)** on the keyboard screen, with its own sidebar entry: type or use the F1–F8 macros and DigiStation keys a tone through the sound card (sent on USB, like PSK; 700 Hz unless you click elsewhere on the waterfall), at 5 to 40 WPM picked in the toolbar. Prosigns are typed as `<AR>` `<SK>` `<KN>` `<BT>` `<BK>`. The decoder prints CW at the tone you clicked, follows the other station's speed on its own (shown beside the tone), and the squelch keeps noise off the screen. QSOs are logged as mode CW at the dial plus the tone. Checked against DigiStation's own transmitter only, down to about −6 dB SNR in 3 kHz; not yet on the air.

No other changes from 0.1.19.

## 0.1.19 — 2026-12-08

### Added
- **Country filters in the DX cluster window's Spots view**: *Spotter in* shows only spots posted from the countries you pick (for example only spots from the United States), and *DX in* only spots of stations in the countries you pick (for example only Fiji). Each is a dropdown with a search box (type a country name or a prefix such as `3D2`); tick one or more countries, with the number of spots each has now beside it. The two work together and with the band, mode and call filters; nothing ticked means every country. The countries come from the country file (cty.dat) in use, so the list follows its monthly updates, and the spotter's country is the same one its flag shows. The choice is kept for each cluster connection.

No other changes from 0.1.18.

## 0.1.18 — 2026-12-07

### Changed
- **One US state per station**: a grid square on a state line now shows one state, the main one listed for that square (for example `[OR]` for CN85), instead of every state it touches (`[OR-WA]`).
- **The state and distance show on every line from a station** once it has sent its grid (in a CQ or first call), not only on that line: its reports, RR73 and 73 now show them too.

No other changes from 0.1.17.

## 0.1.17 — 2026-12-07

### Added
- **US state on FT8 / FT4 / WSPR decodes**, as in WSJT-X and WSJT-Z: when a US station's message gives its grid, the Country column adds the state, for example `United States [IL] [1724mi]`. A grid square on a state line shows every state it touches (`[PA-NJ-NY]`). The states come from WSJT-X's grid.dat (by NJ0A), so they match WSJT-X. A KL7 or KP4 call sending a grid in the lower 48 now shows as United States.
- **LoTW users** are marked with a *LoTW* tag in the decode list, as in WSJT-X: calls that uploaded to ARRL's Logbook of The World in the last 365 days (Settings → Digital modes → *Decode list*, days adjustable).
- **Worked before (B4) has its own colour**: a station already in your log on this band is now amber instead of dimmed. Pick the colour in Settings → Digital modes, or tick *Dim them instead* for the old look.
- **The country file and LoTW user list update themselves**: DigiStation downloads AD1C's cty.dat (country-files.com) and ARRL's LoTW user list (lotw.arrl.org) once a month, and Settings → Digital modes has a *Download now* button for each, with the version and date in use. A download that isn't a proper file is refused and the old one kept. Untick the option to stop the monthly downloads.
- **Settings → Clock** (new tab): FT8 needs the computer's clock within about a second. DigiStation asks an NTP server (pool.ntp.org, or one you choose) how far off the clock is, every 15 minutes, hour, 6 hours or day, shows it in green, amber or red, and warns on the FT8 screen when it is a second or more off. **Set the system clock and keep it synced** sets up the computer's own time service with that server and interval, and sets the clock now: Windows Time on Windows (Windows asks for the administrator once), systemd-timesyncd or chrony on Linux (pkexec asks for the password; without pkexec DigiStation shows the commands to run as root). It keeps the clock right even with DigiStation closed. A computer that is a container gets its time from its host, and the tab says so.

### Changed
- The country file that comes with DigiStation is now the 2026-11-30 edition (it was from February 2023).
- Settings tabs now show the headings further down a tab (Digital modes: *Decode list*, *Country file and LoTW user list*); only a tab's first heading, which is the tab's name, is left out.

No other changes from 0.1.16.

## 0.1.16 — 2026-12-07

### Added
- **Country, flag and distance on FT8 / FT4 / WSPR decodes**: a new *Country* column shows the sending station's country (cty.dat, as the DX cluster windows) with its flag. When the message gives the station's grid, the distance from your grid follows, in miles, or km with the new option in Settings → Digital modes.
- **Colours from your log** (as WSJT-X's New DXCC): a country you have never worked is magenta, one not yet worked on this band violet, and a station already worked on this band is dimmed. A call to you keeps its own colour.
- **The web interface installs as a phone app** (PWA). On Android, Chrome's *Install app* or *Add to Home screen*; on iPhone and iPad, Safari → Share → *Add to Home Screen*. DigiStation then has its own icon and opens full screen. No app store is involved, and it updates whenever DigiStation does. When DigiStation can't be reached (computer off, phone away from home without the VPN), the app says so instead of showing the browser's error. Android installs it only over HTTPS (Settings → Web access: certificate and key); the iPhone also adds it over plain HTTP, but the "can't be reached" page needs HTTPS there too.

No other changes from 0.1.15.

## 0.1.15 — 2026-12-07

### Added
- Settings → Reporting → **Enable PSK Reporter band activity feedback** (as in WSJT-Z), on by default: every station decoded is sent to PSK Reporter, as DigiStation already did. Turn it off to send only CQs and messages that carry a grid, as WSJT-X does.

### Fixed
- Decodes the decoder marks as doubtful are no longer sent to PSK Reporter (WSJT-X leaves them out too).

No other changes from 0.1.14.

## 0.1.14 — 2026-12-06

### Added
- Settings → Reporting → **Decoded text highlight style** (as in WSJT-Z): CQs and calls to you can stand out in the decode list by text colour (as before), background, underline or bold.

No other changes from 0.1.13.

## 0.1.13 — 2026-12-06

### Changed
- The 7PLUS send form's example address is now `PIC or W1AW`. 0.1.12 showed a real station's call there.

No other changes from 0.1.12.

## 0.1.12 — 2026-12-06

### New
- **JTTY**, WSJT-X's new keyboard chat mode (from WSJT-X 3.3.0-beta11). A new **JTTY** entry under *Digital* opens
  the keyboard screen in JTTY, or pick **JTTY** from the mode list. Click the middle of the signal on the waterfall
  (the two lines show its edges, 125 Hz apart); the receiver looks 60 Hz either side, and the toolbar shows the
  strength and frequency of the last frame it decoded, for example *last −8 dB at 1520 Hz*.
  - JTTY sends **whole lines**: type a line and press **Enter** (or TX). A line goes out in 1.9-second frames,
    about 5 characters a frame, up to 80 characters; a longer line is split at spaces. RX sends what is typed and
    goes back to receive; the macros work as usual (each macro line is a JTTY line).
  - Only frames that pass their checks (CRC, grammar and a re-encode check) are printed, so there is no squelch, and
    noise prints nothing. It copies down to about −14 dB SNR (2500 Hz), as WSJT-X counts it.
  - Exchange packing: **plain** (default), **Field Day** or **RTTY Roundup**. Both stations should use the same; plain
    text always works, the contest choices send those exchanges in fewer frames.
  - Upper case only, like WSJT-X. Logged as ADIF mode MFSK, submode JTTY (as WSJT-X logs it), on the signal's frequency.
  - The radio goes to USB (or data, or is left alone), as for PSK and Olivia. A cluster spot with mode JTTY tunes to data.
- **Olivia.** A new **Olivia** entry under *Digital* opens the keyboard screen in Olivia MFSK, or pick **Olivia** from
  the mode list at the top of the RTTY / PSK screen. Choose the speed (8/250, 8/500, 16/500, 16/1000 or 32/1000: tones
  and bandwidth in Hz; both stations must use the same), click the middle of the signal on the waterfall (the two
  lines show the band edges; within about ±6 Hz is enough).
  - Type ahead, TX / RX / Esc, the F1–F8 macros, the squelch and the QSO line work as in PSK. Olivia sends lower case as typed.
  - It is slow by design: 16/500 sends 4 characters every 2 seconds, and the first text appears about 4 seconds
    after the other station starts (the receiver waits for three blocks before it trusts a lock).
  - The radio goes to USB (or data, or is left alone) as for PSK; the PSK / Olivia radio-mode choice is shared.
  - Logged as ADIF mode OLIVIA with the speed as submode (for example `OLIVIA 16/500`); World Radio League gets plain OLIVIA.
  - A cluster spot with mode OLIVIA (or PSK63) now tunes the radio to data.

### Changed
- Built on 0.1.11 (Reporting tab, Logging options). The Logging options for the WSJT-X modes leave Olivia and JTTY
  alone, as RTTY and PSK.

### Known issues
- **Neither Olivia nor JTTY has been used on the air yet.**
- **JTTY** was checked against WSJT-X's own JTTY tools, not against the WSJT-X program on the air: WSJT-X 3.3.0-beta11
  decodes DigiStation's recordings and DigiStation decodes WSJT-X's (see below). JTTY is a beta in WSJT-X and may still
  change between betas.
- **Olivia has not been checked against fldigi or any other Olivia program.** The modem is written from the published
  draft specification; the tests show only that DigiStation's transmitter and receiver agree, and that 16/500 copies to
  about −14 dB SNR (3 kHz) with the carrier within ±6 Hz and any start time. If a real Olivia station prints garbage,
  the bit order or a constant differs: `src/main/olivia.ts` is the place to look.
- Not tried against the real World Radio League API with an Olivia or JTTY QSO.
- On a computer with no usable sound card, pressing Start on the RTTY / PSK / Olivia / JTTY screen can freeze the
  window instead of saying so (0.1.10 and 0.1.11 do the same).

### Tested with
- Windows 11: all 161 tests (24 skipped as before), including 47 for JTTY: the specification's test words, text
  packing frame for frame as WSJT-X, the error-correcting code with wrong tones, receiving at −14 dB, 40 Hz off and at
  any start time, noise alone, and a send through the engine that decodes back.
- WSJT-X 3.3.0-beta11's own tools, built from its source: its encoder gives the same tones as DigiStation's for every
  test message; its JTTY decoder (rjtty) reads DigiStation's recordings clean, at −10 dB and at −14 dB; DigiStation reads
  all 45 recordings from its simulator (sjtty) at the same levels.
- The real program on Windows 11 with a recording played into it (no radio): JTTY and Olivia 16/500 each decoded a CQ,
  answered with F2 (PTT on, then off after RX), logged to ADIF, HRD Logbook (test listener) and World Radio League
  (test server), and switched back to RTTY; RTTY and PSK31 still pass the same test.
- Windows 11 Pro test VM: installed with the silent installer over an earlier 0.1.12 test build; the installed
  program shows the Olivia and JTTY screens and, with a JTTY recording as its microphone, decodes the CQ at 1520 Hz.
- Debian 13 test VM: upgraded from 0.1.11 with `apt`; under Xvfb with a JTTY recording as the microphone it
  shows the Olivia and JTTY screens and decodes the CQ. All 161 tests (24 skipped) also pass on Debian 13.

## 0.1.11 — 2026-12-05

### New
- **Settings → Reporting** (as WSJT-X's Reporting tab):
  - **PSK Reporter:** the stations you decode go to pskreporter.info every 5 minutes, as WSJT-X sends
    them (call, frequency, SNR, mode, grid). Over UDP, or over TCP if you tick it. Needs your call and grid.
  - **UDP server (the WSJT-X protocol):** DigiStation sends heartbeat, status, decodes and logged QSOs the
    way WSJT-X does, so JTAlert, GridTracker, HRD Logbook, N1MM and others can work with it. Multicast
    224.0.0.1 or one address, port 2237, outgoing interfaces and TTL.
  - **Accept UDP requests:** a program can answer a station for you (as a double-click), halt or disarm
    transmitting, or set free text. Options to show a note and to bring the window forward when it does.
- **Settings → Logging**, more of WSJT-X's options:
  - **Op call:** the operator when it isn't the station call (club or contest station), logged as OPERATOR.
  - **Log the WSJT-X modes as RTTY** (some contests ask for it).
  - **dB reports in the comment** ("Sent: -10 Rcvd: -12").
  - **Clear the DX call and grid after logging.**
  - "Log completed QSOs without asking" moved here from Digital modes.
  - The HRD Logbook option is the same as WSJT-X's "logged contact ADIF broadcast" and now says so.

### Tested with
- Windows 11: the UDP messages decoded field by field; a Reply from a test client made DigiStation call
  the station, and Halt TX turned transmit off; PSK Reporter packets checked against the templates
  WSJT-X sends, and sent to a local test receiver; the Logging options in the ADIF record; all 96 tests.
- Windows 11 Pro test VM: installed over 0.1.10; starts, shows 0.1.11, Settings has the Reporting tab.
- Debian 13 test VM: heartbeat and status arrive over UDP; a Reply makes DigiStation take the station as DX call.
- Not tried yet: JTAlert, GridTracker or HRD with DigiStation on the air; spots arriving on pskreporter.info.

### Not included
- WSJT-X's "PSK Reporter band activity feedback" and "decoded text highlight style".

## 0.1.10 — 2026-12-04

### Fixed
- **Links on a computer with no web browser** (a bare Linux desktop, an xrdp session) did nothing: the
  *new version is available* note, the link in **About** and links in the cluster windows. DigiStation now opens
  the page in a window of its own when no browser is installed (a desktop that only names a preferred browser
  does not count); downloads from it ask where to save.
  With a browser, links open there as before.

### Tested with
- Windows 11: the new-version note opening the DigiStation page in its own window (no browser), all 91 tests.
- Windows 11 Pro test VM: installed over 0.1.9 with the silent installer; starts, shows 0.1.10, About, Settings and PSK open.
- Debian 13 test VM (under Xvfb): with no browser installed the note opens the DigiStation page in its own window;
  with Chromium installed it opens in Chromium.

## 0.1.9 — 2026-12-03

### New
- **YAPP file transfer** (binary files straight over the connection, no 7PLUS), on Telnet, AGW and KISS connections.
  - **Receiving** is automatic: when the BBS starts sending a file (on FBB: `YD <file>` in the file server),
    DigiStation takes it into **Downloads** and shows how far it has got, with a **Stop** button.
  - **Sending**: start the upload on the BBS first (on FBB: `YU`), then press **⇡ YAPP** and pick the file.
  - YAPP-C is used when the other side offers it: a checksum on every block, and the file keeps its date.
  - Turn automatic receiving off under **Settings → 7PLUS · YAPP**.
  - Tested over Telnet with FBB-NG (download 3 MB in about a second, upload 400 KB, both byte for byte). Not yet
    tried with other BBSes or terminals (BPQ, LinFBB, QtTermTCP …) or over the radio.

## 0.1.8 — 2026-12-03

### New
- **PSK31 and PSK63.** A new **PSK31 · PSK63** entry under *Digital* opens the keyboard screen (the same one RTTY uses)
  in PSK. Pick **RTTY**, **PSK31** or **PSK63** from the list at the top of that screen.
  - Click a signal on the waterfall to tune to it; the **AFC** pulls onto it from up to 25 Hz away and shows how
    far it moved (for example *1508 Hz (AFC +8)*).
  - The meter shows how clean the signal is, and the squelch keeps noise off the screen.
  - Type ahead, TX / RX / Esc and the F1–F8 macros work as in RTTY. PSK sends lower case as typed.
  - The radio goes to USB (or data, or is left alone: your choice) when PSK starts, and back to LSB when you switch
    to RTTY.
  - QSOs log as mode PSK, submode PSK31 or PSK63 (ADIF), to HRD Logbook and World Radio League as with RTTY, with
    the frequency of the signal you were on.
  - PSK31 copies down to about -10 dB signal-to-noise (in 3 kHz), PSK63 to about -8 dB. Checked against
    DigiStation's own transmitter; not yet against fldigi or a radio on the air.

### Changed
- **Settings in tabs**: General, 7PLUS, Digital modes, Radio, Logging and Web access, instead of one long page.
  Settings opens on the tab you used last.

## 0.1.7 — 2026-12-03

### New
- **Version and About.** The version shows under the DigiStation name, next to your callsign. Click it, or the **ⓘ**
  button beside Settings, for **About DigiStation**:
  - the version, your system, and whether a newer version is out, with a link to download it
  - links to the DigiStation page, the user guide and the release notes
  - where your data folder is, with a button to open it
  - the licence (GNU GPL) and credits
- The web interface shows the same version and About.

## 0.1.6 — 2026-12-03

### Changed
- **New look, the same as the NA7KR packet suite.** DigiStation now uses the colours, fonts and rounded corners of the
  FBB-NG, URONode-NG, DXCluster-NG and Chat-NG web consoles, so they look like one family. DigiStation's own colour is
  sky blue. Dark and light both changed; **Settings → Theme** works as before (Dark, Light or System).
- The browser sign-in page (web interface) has the same look.
- The 7PLUS and LZHUF (compressed mail) code is now the same code FBB-NG uses, shared in one place. Nothing changes in
  use: 7PLUS files and compressed mail decode byte for byte the same as in 0.1.5.
- The source moved into the packet suite (one repository with FBB-NG, URONode-NG, DXCluster-NG and Chat-NG).

## 0.1.5 — 2026-12-02

### New
- **RTTY.** A new **RTTY** screen under *Digital*: receive and transmit through the sound card, 45.45, 50, 75 or
  100 baud, 170, 200, 425 or 850 Hz shift, normal or reverse.
  - Click the middle of a signal on the waterfall to put the tones on it; the meter shows how clear it is, and the
    squelch keeps noise off the screen. Double-click a call in the text to put it in the QSO line.
  - Type ahead: **TX** sends what you typed and keeps sending as you type; **RX** goes back to receive after it;
    **Esc** stops at once. What you send shows in the text in another colour as it goes out.
  - Eight macro keys (**F1–F8**: CQ, answer, QSO, 73, contest exchange …) with fields such as `<CALL>`, `<MYCALL>`,
    `<RST>`, `<NAME>`, `<EXCH>`; edit them under **✎ Macros**.
  - The radio is keyed through HRD or Hamlib (or VOX) and set to LSB (or USB / data) when RTTY starts. An RTTY spot
    clicked in a DX cluster window tunes so the station lands on your tones.
  - Copies to about -4 dB signal-to-noise (in 3 kHz); checked against minimodem, which decodes DigiStation's RTTY and
    whose RTTY DigiStation decodes.
- **Log QSOs to World Radio League.** Settings → Logging → *Also log to World Radio League*: paste the API key from
  WRL (Integrations → Developer API) and press **Test**. Each logged QSO (RTTY and the WSJT-X modes) goes to your WRL
  logbook as well as the ADIF file and HRD Logbook. A QSO WRL already has is not logged twice.
- RTTY QSOs go to HRD Logbook (QSO Forwarding) like the others, with name, QTH and notes.

### Fixed
- Settings saved by Notepad (with a byte-order mark) are read instead of being ignored.

## 0.1.4 — 2026-12-01

### New
- **DX cluster windows.** Add a connection of the new type **DX cluster** and it opens in a window of its own: put it on
  another monitor, and it comes back there (same size, maximised or full screen) next time. It closes with DigiStation.
  - **DXCluster-NG console**: the cluster's own web page (NA7KR's at https://dxcluster.na7kr.radio/ and any other
    DXCluster-NG), signed in for you with your call and cluster password. Your watch list is the one on the cluster.
  - **Any cluster (telnet)**: DigiStation's own spot window, made to look the same, for DXSpider, AR-Cluster, CC Cluster
    or DXCluster-NG: live spots with country and flag, band and mode, filters, a watch list, a terminal for cluster
    commands, and posting spots. Watched stations are marked ★ and pop up as a desktop notification.
  - **Click a spot's frequency to tune the radio** (Settings → Radio: HRD or Hamlib) in either window: CW and SSB
    spots tune there in CW, LSB or USB; an FT8 or FT4 spot tunes to that band's usual dial in data mode and switches the
    digital window to it if it is running.
  - **Watch list shared both ways**: give the telnet window a DXCluster-NG web address and your password, and the watch
    list there and here stay the same: add, change or delete on either side. Export, CSV and Import use the same file
    as DXCluster-NG's watch list page.

### Fixed
- Settings showed the wrong version number when run from source; it now always shows DigiStation's own.

## 0.1.3 — 2026-12-01

### New
- **Tells you when a new version is out.** DigiStation looks at packet.na7kr.radio every 6 hours and shows a
  notice in the sidebar with a link to the release notes and downloads. Nothing is downloaded or installed by
  itself. Settings → *Tell me when a new version is out* turns it off.
- **Read your mail offline.** Each connection in the sidebar has a ✉ button that opens its downloaded mail without
  connecting. The reader has **‹ Prev** and **Next ›** (or the ← → keys) to go through every downloaded message in
  the list's order, so you can read them all one after another.

### Changed
- **New 7PLUS code.** DigiStation's 7PLUS is now our own implementation of the format, shared with the NA7KR Packet
  Suite, and contains no 7PLUS source code. Files, error reports and correction files are the same as before, and
  the same as the original 7PLUS 2.25 makes: checked against the original program, and every file already received
  on a test station decodes to the same bytes. Repair of a line with one wrong, missing or extra character is kept.
- 8.3 names of files with spaces or odd characters follow 7PLUS exactly (`My Photo.jpg` → `MY_PHOTO.JPG`).
- DigiStation is now free software under the GNU GPL, version 3 or later. `LICENSE` and `CREDITS.md` are installed
  with it.

## 0.1.2 — 2026-12-01

### New
- Each file in the 7PLUS list has a **✕** to take it off the list. The parts of an unfinished file are moved to
  `7plus/incoming/removed`, not deleted.
- A file still waiting for parts says which ones: *5 of 6 parts, missing 1*. Read those parts on the BBS again.

### Fixed
- A file that was already decoded and then sent again by the BBS (or read twice) no longer starts a new entry stuck
  at *6 of 9*, and no longer saves a second copy as `name (2).jpg`. Delete the file from Downloads if you want it
  decoded again.

## 0.1.1 — 2026-11-23

### New
- **✉ Mail (mini BBS)** on BBS connections: keeps the BBS's message list between sessions and lists only what is
  new. Personal mail for you always downloads; TO and subject rules and single picks download the rest. Compressed
  on FBB-NG BBSs (FBB's LZHUF), plain reading on any other BBS. 7PLUS parts in downloaded mail are decoded into files.
- *On connect*: list and download each time the connection is made.

## 0.1.0 — 2026-11-18

First version under the DigiStation name (it was *Packet Terminal* before; settings and files move over by
themselves on first start).

- Packet sessions over Telnet, AGW (Direwolf, SoundModem, BPQ), KISS (the app's own AX.25) and serial TNCs, plus a
  Monitor tab.
- Automatic 7PLUS: parts collected from the terminal and decoded when complete, error reports and correction files,
  Send 7PLUS.
- The WSJT-X modes: FT8, FT4, JT65, JT9, JT4, Q65, MSK144, WSPR (and FST4/FST4W receive) with a waterfall, rig
  control through HRD, Hamlib or VOX, Auto CQ / Auto Call with WSJT-Z's options, ADIF log and HRD Logbook
  forwarding. Decoding uses WSJT-X's own programs, so WSJT-X must be installed.
- Optional web interface with login, sharing the app's sessions with a browser.

### Known issues
- The digital modes have been tested on the bench, not yet on the air.
- The mail list understands BPQ and F6FBB listings but has only been tried against FBB-NG.
- Windows builds are not code-signed yet, so SmartScreen may warn.
