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
- Code 16 ("no matching subscribers") of a real broker: checked with the broker
  of the tests only. A broker that never sends it gives "sent, without
  confirmation".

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
- **Off is not kept nor sent again later** (an exception to the general rule on
  protective commands; the brief of lot 34 says that an uncertain command is
  never sent again by itself). The board gives no date of its changes: an off
  leaving minutes later could stop a heating turned on again meanwhile with the
  remote control. Instead, an off reconnects to the broker at once and says
  clearly when it did not leave. To be confirmed by the reviewer.
- **QoS 1**: the acknowledgement tells "the broker has it" from "lost", and MQTT 5
  says that nobody listens. mqtt.js would send an unacknowledged message again
  after a reconnection: it is taken out of its store (src/mqtt.js publishOnce,
  test/transport.test.js).
- **A success is the state published back.** When the unit already is in the state
  asked, the firmware publishes nothing: the acknowledgement of the broker is then
  enough, unless an opposite command left less than 15 s before unconfirmed.
- **`cmd_received` is not a success**: it says that the board understood, not that
  the unit obeyed (and a valid setpoint has no reply). Only its errors are used,
  in the message.
- **Setpoint**: refused outside 18 to 30 °C (the limits of the firmware), rounded
  to 0.5 °C.
- **Fan**: four speeds on LOW, LOW_MID, MID_HIGH, HIGH, which keeps their order.
  **Left/right vanes**: positions 6 and 7 are the values 8 and 9, since 7 is
  "opposite swing" in Gladys.
- **Unreadable /data stops nothing**: at worst, credentials already refused are
  sent once more after a restart, to the broker of the user.
- **Workflows**: unchanged from the template.

## Ideas

- A scene trigger on the error code (today: a text).
- 3D auto, passive mode, room temperature sent to the board, compressor and run
  hours (`OpData/`). The energy counter restarts from zero at each power on: it
  would need an index rebuilt from it.
