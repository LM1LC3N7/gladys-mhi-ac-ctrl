# Third-party notices

This integration is licensed under the Apache License 2.0 (see `LICENSE`).

## MHI-AC-Ctrl (not included)

<https://github.com/absalom-muc/MHI-AC-Ctrl>, the firmware of the board. No part
of it runs here: the integration reads and writes, as any MQTT client does, the
topics a board publishes on the broker of the user. Their names, values and
meanings come from its documentation (`SW-Configuration.md`) and were checked in
its source code; the board simulated in the tests behaves like it. Its licence:

```
MIT License

Copyright (c) 2019 absalom-muc

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Runtime dependencies (npm)

Installed by `npm ci` into the image, not modified, each under its own
licence file in `node_modules`:

- `@gladysassistant/integration-sdk` (Apache-2.0), the Gladys SDK;
- `mqtt` (mqtt.js, MIT, <https://github.com/mqttjs/MQTT.js>), the MQTT client,
  and its dependencies (MIT, ISC, BSD and Apache-2.0 licences, listed by
  `npm ls --omit=dev --all`).

## Gladys-testkit (tests only)

`test/helpers/clock.js` is a copy of `src/clock.mjs` of gladys-testkit
(Apache-2.0, the same author as this integration), and
`test/fixtures/device.crt` / `test/fixtures/device.key` (a self-signed test
certificate and its key, for the TLS test of `test/transport.test.js`) are
copies of its `certs/device.crt` / `certs/device.key`. None of them is part of
the image.

## Trademarks

Mitsubishi Heavy Industries and the names of its products are trademarks of
Mitsubishi Heavy Industries, Ltd. No logo of that company is used. This
integration is unofficial and is not affiliated with, endorsed or sponsored by
that company nor by the MHI-AC-Ctrl project.
