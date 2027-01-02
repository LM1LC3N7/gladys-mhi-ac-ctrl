# CLAUDE.md

Project rules for coding assistants (Claude Code reads this file) and for human
contributors.

## What this is

A Gladys Assistant **external integration** for Mitsubishi Heavy Industries air
conditioners fitted with an MHI-AC-Ctrl board: a Node.js service (Node 22+, ESM,
no build step) that runs in its own sandboxed Docker container, reads and writes
the MQTT topics of the board on the broker of the user (`mqtt`), and talks to
Gladys through
[`@gladysassistant/integration-sdk`](https://github.com/GladysAssistant/integration-sdk-js).
It started from the official JavaScript template. Decisions: `TODO.md`.

## Commands

```bash
npm install
npm test                                  # node --test, the built-in runner (memcap on this VM)
node --test test/unit.test.js             # one file
node --test --test-name-pattern "setpoint"   # tests whose name matches
npm run lint                              # ESLint
npm run format:check                      # Prettier, as the CI runs it
npm run format                            # Prettier, fix in place
npx github:GladysAssistant/integration-store .   # store admission checks
```

The CI (`.github/workflows/ci.yml`) runs `format:check`, `lint` and `test` on
Node 22 and 24, and builds the Docker image: run the three commands before
pushing.

## Architecture

```
index.js                          SDK wiring only (src/handlers.js, handlers before connect())
src/handlers.js                   the SDK handlers -> MhiApp (also used by the tests)
src/app.js                        broker connection, freshness, commands, Discovery, status, test button
src/aircon.js                     topics -> features, strict parsers, commandOf, buildDevice (pure)
src/mqtt.js                       mqtt.js over a guarded socket (PacketGuard), publishOnce
src/publisher.js                  states within 250/min, temperatures 10 s apart (monotonic clock)
src/identity.js                   device id from the topic prefix, mark of refused credentials
src/store.js                      /data/mhi-state.json: salt, mark, pause (no secret)
src/config.js, src/constants.js   configuration (DEFAULT_CONFIG mirrors the manifest), keys, timings
src/i18n.js                       names, statuses, command errors (en/fr)
scripts/mutants.mjs + .json       mutation check of the guards (not in the image, not in CI)
docs/en.md, docs/fr.md            user documentation, re-hosted by Gladys (mandatory)
test/                             node --test, SDK fake Gladys, simulated board, virtual clock
```

## Rules

- **External ids are forever.** Build them with
  `gladys.externalIds(type, platformId)`, `platformId` being the unique id the
  platform gives the device (serial, cloud id, MAC), never a label. Gladys keys
  devices, their history, scenes and dashboards on them: changing one creates a
  new device and orphans the old one. The same goes for every key users store:
  manifest `config_schema`, `actions`, widget and scene keys, feature keys.
- **The container rootfs is read-only.** Write only under `/data`, the one
  writable volume. Never log tokens, passwords or API keys.
- **Versions belong to the Release workflow** (Actions → Release). Never edit
  `version` in `package.json` or in the manifest, nor the `docker_image` tag,
  by hand — except on the README's hand-pushed tag path, which bumps all three
  together before tagging. `test/manifest.test.js` checks they agree.
- **Changelog.** Every user-visible change adds a line under `## [Unreleased]`
  in `CHANGELOG.md` (`### Added`, `Changed`, `Fixed`, `Removed`, `Security`).
  Never write a version heading: the Release workflow moves the section, and it
  becomes the notes of the GitHub Release.
- **Manifest.** Texts are multi-language objects `{ "en": ..., "fr": ... }`:
  `label`, `description` and `placeholder` alike, never a plain string. The
  catalog `description` holds 10 to 100 characters per language. A field the
  older cores do not know needs a higher `gladys_version` minimum
  (`categories`: 4.86.0; `widgets`, `scene_triggers`, `scene_actions`,
  `type: "provider"`: 5.1.0). `test/manifest.test.js` ties the manifest to the
  code (defaults, action, scene and widget handlers): change both sides
  together.
- **User-facing text** is bilingual (English and French): action messages,
  manifest texts, and `docs/en.md` / `docs/fr.md`, kept in sync.
- **Commands.** `publishOnce` (src/mqtt.js) is the only thing that publishes, and
  only `setValue` calls it: nothing at the start, at a reconnection nor from the
  test button, except an open off (below). QoS 1, not retained, never sent again
  (mqtt.js would: the message is taken out of its store; the system would: the
  connection is reset). Broker pinged first. The acknowledgement of the broker is
  never a success. The setpoint stays within 18 to 30 °C.
- **Off is never blocked**: no option, no online board, no /data needed; sent
  both as `set/Power` and `set/Mode`, again at each return of our connection or of the
  board until the board proves it has it, 2 minutes at most, in memory (never /data).
  Only an on or a mode that left, or a live off then on, cancels it. Nothing older
  leaves after it. A failed one is said in the status. Update the list of its refusals in the
  docs if one is added.
- **Freshness.** A retained value has no known age: only a live value read from
  the air conditioner makes the retained core ones current, sent dated. An
  optional topic is only ever sent live.
- **/data.** Unreadable, it is never written over nor taken for empty, and stops
  nothing.
- **Style.** Prettier formats, ESLint catches mistakes. Comments explain why,
  in English. Tests never touch the network.
