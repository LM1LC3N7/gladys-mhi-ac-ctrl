# TODO and decisions

Handoff document: what is done, what was decided, what comes next.

## Done

- [x] Milestone 1 (2027-01-01): boards over MQTT, freshness, commands,
      Discovery, badges, test button, docs, tests, mutants.

## Not verified

- **No real board nor air conditioner**: everything comes from
  `SW-Configuration.md`, `Troubleshooting.md` and the source code of MHI-AC-Ctrl
  (master, and the published v2.8). In particular, how long a unit takes to
  publish a new state after a command (3.5 s are left to it), and what
  `Tsetpoint` shows after a half degree (x.5 or the next whole one: both are
  taken as a confirmation).
- The order of the vanes (which of 1 to 4 is the highest) is not documented by
  the project: the labels are plain "Position n".
- Brokers other than Mosquitto. With a real Mosquitto 2.1.4 and a simulated board,
  checked on 2027-01-01: code 16 ("no matching subscribers"), code 135 (rights),
  a broker restarted, frozen or behind a cut link, a dead connection. A broker
  that never sends code 16 gives "sent, not confirmed yet".
- `Troom` at -15.25 and 48.5 °C (its byte at 0x00 and 0xff) is taken as "not read";
  the documentation gives 0 to 35 °C, but no real board confirmed it.
- An off whose answer is late: the 2 minutes, the series and the rule on a live
  `Power On` were checked with a real Mosquitto and boards simulated after the
  firmware (`connected` 1, subscription, then every value), not with a real board.
- Left open: while an off is open, a broker whose machine dies without closing the
  connection is only noticed by the MQTT keepalive (up to 90 s), then the off is sent.

## Decisions

- **Version 0.1.0** set by hand before the first release; SDK 0.16.1;
  `gladys_version >= 5.1.0`, category `climate`. Keywords (not in the manifest):
  mitsubishi heavy, MHI, SRK, air conditioner, climatiseur, ESP8266, MQTT.
- **No logo**: the terms of mhi.com (§ 2) forbid using its marks "without MHI's
  approval"; the MHI-AC-Ctrl project has none. Neutral drawing on the cover, and
  a trademark notice in the docs, README and notices. The sales terms of the air
  conditioners were not found (lot 34 check); the firmware is MIT.
- **Original topics only.** The firmware lets its texts be changed
  (`MHI-AC-Ctrl.h`); only its prefix is a setting here. The ESPHome port
  publishes other topics: not supported.
- **Identity = the topic prefix** (digest, no salt): the firmware gives no serial
  number. So /data is not needed to read or control anything.
- **Freshness.** The firmware publishes on change, retained, everything again
  when it connects, with a Last Will. A retained `connected` 1 is not a proof (a
  broker restarted keeps it). One live value of the air conditioner (not of the
  board: probe, version, reply) makes the retained permanent topics current, sent
  dated after 3 s (the time for a connecting board to send its own). Optional
  topics may be leftovers of an older firmware: live only. The cost: after a
  restart, the status waits for the next change.
- **Commands behind `allow_commands`** (off by default), on/off as
  `air-conditioning/binary`, as gladys-mitsubishi-wfrac and MELCloud: "turn
  everything off" reaches the unit, accepted for an air conditioner and
  documented. **Off needs no option** (rule: turning off is never blocked); this
  differs from gladys-mitsubishi-wfrac.
- **Off is sent as `set/Power Off` and `set/Mode Off`.** A firmware built with
  `POWERON_WHEN_CHANGING_MODE` has no `set/Power`, the other one no `Mode Off`;
  each answers the wrong one with an error and changes nothing. No guess on the
  firmware can then make an off fail.
- **Off: open until the board proves it has it**, 2 minutes at most after it was
  asked for, in memory only (never in /data, never after a restart). The proof: a live
  `Power Off`, or its "o.k." (`cmd_received`); never the acknowledgement of the broker,
  which also answers 0 in MQTT 3.1.1, or for another subscriber of `#`, when the board
  hears nothing.
  - Sent in series (every 250 ms, 5 s) when asked for, when our connection comes back
    and on a live `connected` 1: the board says so before it subscribes. 120 sends at
    most: six full series; more returns than that without an answer is a board that will
    not answer.
  - "o.k." is taken with the error that goes with it (each off is two messages):
    after lost messages, a lone "o.k." may answer another command.
  - Cancelled only by an on or a mode of Gladys that left (not refused, not code 16),
    or by a live `Power On` that follows a live off on the same connection of the board:
    the `Power On` of a board that connects is a picture, not a gesture. The cost: a unit
    turned off and on with the remote control while its board is away is turned off.
  - Closed at once when the broker refuses the message (rights).
- **The failed off is in the status**: Gladys shows no text of the module for a
  command (`DeviceCommandError.jsx` since 5.3.4, nothing before nor in scenes).
- **Other commands: a ping first, the connection reset after.** A reset
  (`resetAndDestroy`) takes back what has not reached the machine of the broker, but
  a frozen Mosquitto still reads what its system had received, reset or not (checked
  with 2.1.4). So the broker must answer a ping just before. What is left: a broker
  that freezes between the two, and one that passes the message on late to a board
  whose Wi-Fi comes back. Said in the docs.
- **QoS 1**: the acknowledgement tells "the broker has it" from "lost", and MQTT 5
  says that nobody listens. mqtt.js would send an unacknowledged message again
  after a reconnection: it is taken out of its store (src/mqtt.js publishOnce,
  test/transport.test.js).
- **A success is the state published back.** When the unit already is in the state
  asked, the firmware publishes nothing: its "o.k." (`cmd_received`) is then needed,
  unless an opposite command left less than 15 s before unconfirmed. The
  acknowledgement of the broker alone is no success (a board without Wi-Fi). A valid
  setpoint has no reply: sending the current one again is "not confirmed yet" (kept
  as it is, see Ideas).
- **Replies are matched in order**: `cmd_received` does not name the command. An off
  gets "o.k." then an error, or an error then "o.k.": this also tells which kind of
  firmware it is.
- **Setpoint**: refused outside 18 to 30 °C (the limits of the firmware), rounded
  to 0.5 °C.
- **Fan**: four speeds on LOW, LOW_MID, MID_HIGH, HIGH, which keeps their order.
  **Left/right vanes**: positions 6 and 7 are the values 8 and 9, since 7 is
  "opposite swing" in Gladys.
- **Unreadable /data stops nothing**: at worst, credentials already refused are
  sent once more after a restart, to the broker of the user.
- **Workflows**: unchanged from the template.

## Ideas

- A proof for a setpoint already set: follow it with an invalid one (`set/Tsetpoint`
  = 0), which the firmware answers with "invalid parameter" without changing anything.
  Read in the code, never tried on a board: not done.
- A scene trigger on the error code (today: a text).
- 3D auto, passive mode, room temperature sent to the board, compressor and run
  hours (`OpData/`). The energy counter restarts from zero at each power on: it
  would need an index rebuilt from it.

## Next patch

Next patch (mhi-ac-ctrl-r3): the OFF NOT CONFIRMED notice stays after a wanted restart, clear it on an on confirmed late and on a restart seen live (m1); refused credentials: the text must not promise to send again (m2); tests for !off.open, waiters.size > 0 and last.left (m3)
