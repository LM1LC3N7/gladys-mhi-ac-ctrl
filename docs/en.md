# MHI-AC-Ctrl (Mitsubishi Heavy air conditioners)

Shows and controls in Gladys a **Mitsubishi Heavy Industries** air conditioner
in which an **MHI-AC-Ctrl** board is already fitted, over **your own MQTT
broker**.

**Never tested with a real air conditioner**: the integration was written from
the documentation and the source code of the project, and tried with a simulated
board. Your feedback is welcome on the Gladys forum.

## Who is it for?

- **This integration**: you have an
  [MHI-AC-Ctrl](https://github.com/absalom-muc/MHI-AC-Ctrl) board, a free
  do-it-yourself ESP8266 project wired inside the indoor unit.
- **[Mitsubishi Heavy WF-RAC](https://github.com/LM1LC3N7/gladys-mitsubishi-wfrac)**:
  you have the official WF-RAC Wi-Fi adapter (Smart M-Air app).
- Neither of them for a Mitsubishi **Electric** air conditioner: use MELCloud.

The board is **not a Mitsubishi Heavy Industries product**. It is wired inside
the unit: its project warns that opening it should be done by a qualified
professional (risk of water leakage, electric shock or fire). This page gives no
advice on fitting it; see the documentation of the project, and think of the
warranty of your air conditioner.

## What you need

1. **An MQTT broker of your own** (Mosquitto, for example), reachable by the
   board and by Gladys.
2. A working MHI-AC-Ctrl board, with the address of that broker in its firmware
   (`MQTT_SERVER`). The texts of the topics and values must be the original ones
   (`MHI-AC-Ctrl.h` unchanged, and the `set/` and `OpData/` prefixes of `support.h`). The ESPHome port uses other topics: it is not
   supported.

## Settings

- **MQTT broker address**: `192.168.1.20`, or `mqtts://address:8883` in TLS.
- **User name** and **password** of the broker, if it asks for them. The
  password is kept by Gladys in its database, never shown again, sent only to
  your broker.
- **Topic prefixes of the boards**: the `MQTT_PREFIX` of each firmware,
  `MHI-AC-Ctrl` by default. With several air conditioners, separate the prefixes
  with commas (16 at most). Case matters.
- **Allow the commands**: off by default (see below).

Save, then add the air conditioners from the **Discovery** tab. An air
conditioner shows up there as soon as the broker has something from its board.

A device is known by its prefix: changing the prefix makes another device;
changing the broker or its address does not.

## Features

| In Gladys                                    | Topic of the board | Command |
| -------------------------------------------- | ------------------ | ------- |
| On/off                                       | `Power`            | yes     |
| Mode (auto, cooling, heating, dry, fan only) | `Mode`             | yes     |
| Setpoint, 18 to 30 °C                        | `Tsetpoint`        | yes     |
| Fan speed (auto, 4 speeds)                   | `Fan`              | yes     |
| Up/down vanes (4 positions, swing)           | `Vanes`            | yes     |
| Left/right vanes (7 positions, swing)        | `VanesLR`          | yes     |
| Room temperature                             | `Troom`            |         |
| Outdoor temperature                          | `OpData/OUTDOOR`   |         |
| DS18x20 probe of the board                   | `Tds1820`          |         |
| Error code                                   | `Errorcode`        |         |

The left/right vanes, the outdoor temperature and the probe only show up when
the board publishes them (the first ones need the `USE_EXTENDED_FRAME_SIZE`
option of the firmware).

**Error code**: "No error", or the number given by the board. According to the
project, error 1 shows up when the board has not talked to the air conditioner
for 2 minutes (Wi-Fi or broker lost, for example): the air conditioner then turns
itself off, unless the firmware has the `CONTINUE_WITHOUT_MQTT` option. For the other numbers, see the manual of your unit.

## Commands

Without the **Allow the commands** option, Gladys sends nothing, **except off**.

- It is a success when the board publishes the new state. If the air conditioner
  already was in that state, the board publishes nothing: its answer "o.k." is
  then the success. The broker having taken the message is not enough: without
  news from the board after 3.5 seconds, the command is "sent, not confirmed
  yet". The setpoint has no answer: sending the one already set is never
  confirmed.
- The state shown always comes from the board, not from the command.
- A command other than off leaves **once**, and only if the broker answers at that
  moment. It is never sent again by itself. If the broker does not acknowledge
  it, the integration closes the connection so that it does not leave later.
- **Slow broker** (a remote one, for example): past about 1.1 seconds to answer, an
  off works but makes the connection start again, and may be said "not confirmed";
  past 1.5 seconds, everything but off is refused.
- A setpoint outside 18 to 30 °C is refused. The air conditioner only knows
  whole degrees: 20.5 °C becomes 21 °C (except with the `ENHANCED_RESOLUTION`
  option of the firmware, see its documentation).
- **Firmware built with `POWERON_WHEN_CHANGING_MODE`**: choosing a mode **turns
  the air conditioner on**. Gladys then turns it on with the last mode seen; if
  it has seen none since the connection to the broker or to the board came back,
  it asks you to choose a mode. Without that option, changing the mode does not
  turn on.
- **"Turn everything off"**: depending on what exposes it (voice assistant,
  HomeKit...), it may reach the air conditioner, even without the option.

### Off

Off leaves even when the board is said to be offline. If the connection to the
broker is down or dead, the integration connects again and sends it again.

A success is the air conditioner seen off. Without it, off stays in memory for
**2 minutes at most** after you asked for it, and is sent again each time the
connection of Gladys or of the board comes back, until the board answers that it
has it (every quarter of a second for 5 seconds, 120 times at most in all). An off
received twice changes nothing.

In those 2 minutes, it is given up only if:

- you turn the air conditioner on or choose a mode from Gladys, and that command
  left. The setpoint, the fan, the vanes, or a command that was not sent, do not
  cancel it;
- Gladys sees it turned on again with the remote control: off, then on, without the
  board or Gladys having lost the connection in between. If the board was
  disconnected, Gladys can not see it, and may turn the air conditioner off;
- the integration restarts.

After that, it is up to you to try again.

Off does not leave if the broker stays unreachable, if it refused your
credentials or the message, if it closed the connection twice without an answer
(next try later), if the configuration is not read yet or not valid, or if the
prefix is no longer configured.

### What Gladys shows when a command fails

Gladys does not show the reason given by the integration: it is only in the logs
of the integration.

- **Dashboard, Gladys 5.3.4 or later**: "The command sent to ... failed. The
  device may be unreachable", the same text whether the command was not sent, not
  applied, or sent and not confirmed yet. The button goes back to the last known
  state.
- **Dashboard, Gladys 5.1.0 to 5.3.3**: no message, and the button stays on what
  you asked for, even if nothing happened.
- **Scene, voice assistant, HomeKit**: nothing.

So an off that did not succeed is also written at the start of the **status of
the integration** (its page in Gladys): "OFF NOT SENT to..." or "OFF NOT
CONFIRMED...", until the air conditioner is seen off, or obeys an on or a mode sent
from Gladys.

## Current or old values?

The board only publishes a value when it changes, and the broker keeps the last
one without saying how old it is. So Gladys waits for a proof: a new value of
the air conditioner received live (in practice, the room temperature or some
operating data). Until then, after a start, the status says "Waiting for the
next value" and nothing old is shown as current. This may last if the
temperature does not move.

Then the last values of the broker are taken over **without starting a scene**,
since they changed before (except the error code: a text has no date in Gladys,
so a scene may start on it). The optional values (left/right vanes, outdoor
temperature, probe) wait for their next change.

When the board disconnects, the air conditioner is marked unreachable; its last
values stay visible, with their date.

## Known limits

- After an order of the **infrared remote control**, the board no longer knows
  the position of the up/down vanes: Gladys keeps the old one.
- The project reports that the timer of the remote control no longer works once
  a board is wired, and that the ECO, silent and night functions are not
  visible.
- If the board stays connected but no longer reads the air conditioner (cable),
  nothing says so: the values simply stop changing, and the board still answers
  "o.k.". An off may then be said to be done on an air conditioner that is on.
- **Passive mode** of the recent firmwares: the board answers "o.k." but applies no
  command, off included.
- **A command said not to be confirmed may still be applied later.** Closing the
  connection takes back what has not reached the broker. What the broker, or the
  machine it runs on, already received can not be taken back: a broker that
  freezes at that very moment, or a board whose Wi-Fi comes back, may pass it on
  afterwards. Look at the air conditioner before you leave it.
- Without the broker for 2 minutes, the board lets the air conditioner turn itself
  off, except with the `CONTINUE_WITHOUT_MQTT` option of the firmware: it then
  goes on.
- A bridge between two brokers may pass old values off as new ones: connect
  Gladys to the broker the board publishes on.
- With a broker that only speaks MQTT 3.1.1, Gladys can not know that a board is
  not listening: the command is then "sent, not confirmed yet".
- No 3D auto, passive mode, sending of the room temperature, operating data nor
  energy in this version. The energy published by the board starts from zero each
  time the unit is turned on.

## Troubleshooting

- **"Nothing received from..."**: check the prefix, case included. A tool such as
  MQTT Explorer shows the topics of the board.
- **"The broker refused the connection"**: Gladys no longer tries. Correct the
  user name and the password, or press **Test the connection**.
- **"The broker refused the message"**: the MQTT user must be allowed to write on
  `<prefix>/set/Power`, `set/Mode`, `set/Tsetpoint`, `set/Fan`, `set/Vanes` and
  `set/VanesLR`. Gladys writes on no other topic.
- The **Test the connection** button listens for a few seconds and says what each
  board sends. It publishes nothing.

## Security

The MHI-AC-Ctrl firmware does not support TLS: between the board and the broker,
everything is in clear. Anyone who can write on your broker can control the air
conditioner: protect it with a password and keep it on a trusted network.

## Credits and trademarks

The topics and their values come from the
[MHI-AC-Ctrl](https://github.com/absalom-muc/MHI-AC-Ctrl) project by absalom-muc
(MIT licence). See `THIRD_PARTY_NOTICES.md`.

Mitsubishi Heavy Industries and the names of its products are trademarks of
Mitsubishi Heavy Industries, Ltd. Unofficial integration, not affiliated with,
endorsed or sponsored by that company nor by the MHI-AC-Ctrl project.
