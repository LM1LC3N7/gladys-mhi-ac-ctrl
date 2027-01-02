# gladys-mhi-ac-ctrl

[Gladys Assistant](https://gladysassistant.com) external integration for
**Mitsubishi Heavy Industries air conditioners fitted with an
[MHI-AC-Ctrl](https://github.com/absalom-muc/MHI-AC-Ctrl) board** (a free
do-it-yourself ESP8266 project), over the **MQTT broker of the user**: on/off,
mode, setpoint, fan, vanes, temperatures, error code. **Never tested with a real
air conditioner.**

With the official WF-RAC Wi-Fi adapter (Smart M-Air app), use
[gladys-mitsubishi-wfrac](https://github.com/LM1LC3N7/gladys-mitsubishi-wfrac)
instead. The board is not a Mitsubishi Heavy Industries product.

User documentation: [docs/en.md](docs/en.md) · [docs/fr.md](docs/fr.md).

## How it works

```
Gladys ⇄ SDK ⇄ src/handlers.js ⇄ src/app.js (MhiApp)
                                  ├─ src/mqtt.js       mqtt.js over a guarded socket; publishOnce
                                  ├─ src/aircon.js     topics -> features, commands -> messages (pure)
                                  ├─ src/identity.js   device ids, two-byte mark of refused credentials
                                  ├─ src/store.js      /data: salt, mark, pause (no secret)
                                  └─ src/publisher.js  states within 250/min, temperatures 10 s apart
```

- **Devices**: `ext:<selector>:mhi:<12 hex>`, a digest of the topic prefix;
  features `<device>:<key>` (keys in `src/constants.js`, frozen).
- **Freshness**: a retained value is only used after a live value of the same air
  conditioner, then sent dated (no scene).
- **Commands**: behind `allow_commands` (off by default), except off. One QoS 1
  message, never retained nor sent again, after a ping of the broker; a success is
  the new state published back (or the "o.k." of a board already in that state).
  Off is sent as `set/Power` and `set/Mode`, for both kinds of firmware, again when
  the connection or the board comes back within 2 minutes, until the board answers
  that it has it (in memory only). An off that failed is said in the status of the integration.
- **Failures**: refused credentials stop the client until new ones or the
  button; a connection closed twice without an answer waits 15 min, 1 h, 6 h,
  24 h; an unreachable broker is tried every 10 s, then every minute.

## Development

```bash
npm install
npm test                                        # node --test, no network but localhost
npm run lint && npm run format:check
npm run audit                                   # npm audit --omit=dev
npm run cover                                   # cover.png, plain Node
node scripts/mutants.mjs                        # mutation check of the guards
npx github:GladysAssistant/integration-store .  # store admission checks
```

The board of the tests is simulated (`test/helpers/app.js`) behind a fake mqtt.js
client (`test/helpers/fakeMqtt.js`) or a small local broker
(`test/helpers/broker.js`), Gladys is the SDK's fake, the clock is virtual
(`test/helpers/clock.js`) except in `test/realclock.test.js` and
`test/transport.test.js`.

## Releasing

**Actions → Release → Run workflow** (patch / minor / major): bumps the version
in `package.json` and the manifest, rolls `CHANGELOG.md`, tags, builds the
multi-arch image to GHCR and publishes the GitHub Release.

## License

Apache-2.0 (`LICENSE`). See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)
(also shipped in the Docker image).

Mitsubishi Heavy Industries and the names of its products are trademarks of
Mitsubishi Heavy Industries, Ltd. This integration is unofficial and is not
affiliated with, endorsed or sponsored by that company nor by the MHI-AC-Ctrl
project.
