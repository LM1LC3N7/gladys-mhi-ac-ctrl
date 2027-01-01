// -----------------------------------------------------------------------------
// The REAL transport (src/mqtt.js: guarded socket, mqtt.js client, MQTT 5
// then 3.1.1) against a real MQTT broker on 127.0.0.1 (test/helpers/broker.js),
// on the real clock, short reconnection period. Every wait is bounded; the
// app, the broker and the servers are closed in t.after.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import net from 'node:net';
import tls from 'node:tls';
import { createFakeGladys } from '@gladysassistant/integration-sdk/testing';
import { MhiApp } from '../src/app.js';
import { registerHandlers } from '../src/handlers.js';
import { MAX_PACKET, connectBroker, guardedStream } from '../src/mqtt.js';
import { broker } from './helpers/broker.js';
import { BASE, F, SELECTOR, createdDevice, memoryLogger, saltedStore } from './helpers/app.js';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(condition, what, ms = 5000) {
  const end = performance.now() + ms;
  while (performance.now() < end) {
    if (condition()) return;
    await sleep(10);
  }
  throw new Error(`never: ${what}`);
}

async function launch(t, { port, config = {}, devices = [] } = {}) {
  const logger = memoryLogger();
  const gladys = createFakeGladys({
    selector: SELECTOR,
    config: { broker_url: `127.0.0.1:${port}`, allow_commands: true, language: 'en', ...config },
    devices,
    logger,
  });
  const store = saltedStore();
  const app = new MhiApp({
    gladys,
    logger,
    store,
    connect: (c, o) => connectBroker(c, { ...o, reconnectPeriod: 200, connectTimeout: 2000 }),
  });
  t.after(() => app.stop());
  registerHandlers(gladys, app, logger);
  await gladys.connect();
  const status = () => gladys.fake.connectionStatus?.message?.en ?? '';
  return { gladys, app, store, logger, status };
}

async function started(t, options) {
  const b = broker(options);
  await b.listen();
  t.after(() => b.close());
  return b;
}

test('transport: MQTT 5 asks for 64 KB at most; a packet announced at 100 MB is cut at once', async (t) => {
  const b = await started(t);
  const device = createdDevice();
  const a = await launch(t, { port: b.port, devices: [device] });
  await waitFor(() => b.subs.length > 0, 'subscribed');
  assert.equal(b.connectLog[0].version, 5);
  assert.equal(b.connectLog[0].maxPacket, MAX_PACKET);
  const [c] = b.conns;
  const first = b.subs.length;
  const name = Buffer.from(`${BASE}/Troom`);
  const length = [];
  for (let x = 100 * 1024 * 1024; x > 0; x = Math.floor(x / 128)) {
    length.push((x % 128) | (x >= 128 ? 128 : 0));
  }
  const t0 = performance.now();
  let closedAfter;
  c.sock.on('close', () => {
    closedAfter = performance.now() - t0;
  });
  c.sock.write(Buffer.concat([Buffer.from([0x30, ...length, 0, name.length]), name]));
  for (let i = 0; i < 50 && closedAfter === undefined; i += 1) {
    c.sock.write(Buffer.alloc(64 * 1024, 0x35));
    await sleep(5);
  }
  await waitFor(() => closedAfter !== undefined, 'the connection cut');
  assert.ok(closedAfter < 1000, `cut after ${Math.round(closedAfter)} ms`);
  // Reconnected, then a normal value is read.
  await waitFor(
    () => b.connects >= 2 && b.conns.size === 1 && b.subs.length > first,
    'reconnected',
  );
  b.publish(`${BASE}/Troom`, '20.50');
  await waitFor(() => a.gladys.fake.lastState(F('indoor-temperature')) === 20.5, 'the value read');
  assert.equal(b.received, 0, 'nothing published');
});

test('transport: no Last Will is left on the broker, which would publish it', async (t) => {
  for (const mode of ['ok', 'v3only']) {
    const b = await started(t, { mode });
    await launch(t, { port: b.port });
    await waitFor(() => b.connects >= 1 && (mode === 'v3only' || b.subs.length > 0), 'connected');
    if (mode === 'v3only') await waitFor(() => b.subs.length > 0, 'subscribed in 3.1.1');
    for (const connect of b.connectLog) {
      assert.equal(connect.will, undefined, `MQTT level ${connect.version}: no will`);
    }
    assert.equal(b.received, 0, 'nothing published');
  }
});

/** A board on the broker of the tests: obeys Power, publishes what changed, retained. */
function board(b) {
  b.onCommand = (name, payload) => {
    if (name === `${BASE}/set/Power`) b.publish(`${BASE}/Power`, payload, { retain: true });
  };
  return () => b.publish(`${BASE}/Power`, 'On', { retain: true });
}
const setPower = (a, value) => {
  const [device] = a.gladys.devices;
  return a.gladys.fake.setValue(
    device,
    device.features.find((f) => f.external_id === F('binary')),
    value,
  );
};

test('transport: a command leaves once, QoS 1, not retained, and is confirmed by the board', async (t) => {
  const b = await started(t);
  const connect = board(b);
  const a = await launch(t, { port: b.port, devices: [createdDevice()] });
  await waitFor(() => b.subs.length > 0, 'subscribed');
  b.puback = 0;
  connect();
  await waitFor(() => a.gladys.fake.lastState(F('binary')) === 1, 'on');
  const ack = await setPower(a, 0);
  assert.equal(ack.success, true, JSON.stringify(ack));
  assert.deepEqual(
    b.commands.map((c) => [c.topic, c.payload, c.qos, c.retain, c.dup]),
    [
      [`${BASE}/set/Power`, 'Off', 1, false, false],
      [`${BASE}/set/Mode`, 'Off', 1, false, false],
    ],
  );
  await waitFor(() => a.gladys.fake.lastState(F('binary')) === 0, 'off');
});

test('transport: nobody listens on set/ (code 16 of MQTT 5): "not applied", at once', async (t) => {
  const b = await started(t);
  const a = await launch(t, { port: b.port, devices: [createdDevice()] });
  await waitFor(() => b.subs.length > 0, 'subscribed');
  b.publish(`${BASE}/Power`, 'On', { retain: true });
  await waitFor(() => a.app.units.get(BASE).proof, 'read');
  const t0 = performance.now();
  const ack = await setPower(a, 0);
  assert.match(JSON.stringify(ack), /does not listen/);
  assert.ok(performance.now() - t0 < 1500);
});

test('transport: an unacknowledged command is NOT sent again after a reconnection', async (t) => {
  const b = await started(t);
  const a = await launch(t, { port: b.port, devices: [createdDevice()] });
  await waitFor(() => b.subs.length > 0, 'subscribed');
  b.publish(`${BASE}/Power`, 'Off', { retain: true });
  await waitFor(() => a.app.units.get(BASE).proof, 'read');
  b.puback = 'none';
  const answer = setPower(a, 1);
  await waitFor(() => b.commands.length === 1, 'sent');
  const first = b.subs.length;
  for (const c of b.conns) c.sock.destroy();
  assert.match(JSON.stringify(await answer), /maybe sent/);
  await waitFor(() => b.subs.length > first, 'reconnected');
  await sleep(500);
  assert.equal(b.commands.length, 1, 'once');
});

test('transport: an off with the broker just gone connects again and leaves', async (t) => {
  const b = await started(t);
  const connect = board(b);
  b.puback = 0;
  const a = await launch(t, { port: b.port, devices: [createdDevice()] });
  await waitFor(() => b.subs.length > 0, 'subscribed');
  connect();
  await waitFor(() => a.app.units.get(BASE).proof, 'read');
  for (const c of b.conns) c.sock.destroy();
  await waitFor(() => !a.app.client?.connected, 'lost');
  const ack = await setPower(a, 0);
  assert.equal(ack.success, true, JSON.stringify(ack));
  assert.equal(b.commands.filter((c) => c.topic.endsWith('/Power')).length, 1);
});

for (const [name, options] of [
  ['MQTT 5 reason 135', { mode: 'refuse', refuseCode: 5 }],
  ['MQTT 5 reason 138 (banned)', { mode: 'refuse', refuseCode: 138 }],
  ['MQTT 3.1.1 return code 5', { mode: 'v3only', auth: { username: 'u', password: 'right' } }],
]) {
  test(`transport: ${name} stops the client, no new try`, async (t) => {
    const b = await started(t, options);
    const a = await launch(t, { port: b.port, config: { username: 'u', password: 'wrong' } });
    await waitFor(() => /refused/.test(a.status()), 'refused');
    const connects = b.connects;
    await sleep(800);
    assert.equal(b.connects, connects, 'no new try');
    assert.equal(a.store.data.refused.length, 2);
  });
}

test('transport: a CONNECT closed once, then accepted: no stop', async (t) => {
  const b = await started(t, { mode: 'closeAfterConnect', times: 1 });
  const a = await launch(t, { port: b.port, config: { username: 'u', password: 'p' } });
  await waitFor(() => b.subs.length > 0, 'subscribed after the second CONNECT');
  assert.equal(a.app.memory.pause.failures, 0);
  assert.doesNotMatch(a.status(), /refused/);
});

test('transport: a CONNECT with credentials closed twice: paused, not said refused', async (t) => {
  const b = await started(t, { mode: 'closeAfterConnect' });
  const a = await launch(t, { port: b.port, config: { username: 'u', password: 'p' } });
  await waitFor(() => /twice without answering/.test(a.status()), 'paused');
  const connects = b.connects;
  await sleep(800);
  assert.equal(b.connects, connects, 'no new try before the pause is over');
  assert.equal(a.store.data.refused, null);
  assert.equal(a.store.data.pause.failures, 1);
});

test('transport: "server unavailable" (136) is tried again, not a stop', async (t) => {
  const b = await started(t, { mode: 'refuse', refuseCode: 136, times: 2 });
  const a = await launch(t, { port: b.port });
  await waitFor(() => b.subs.length > 0, 'subscribed after the refusals');
  assert.equal(a.app.memory.pause.failures, 0);
});

test('transport: a 3.1.1 broker is used in 3.1.1, said in the status', async (t) => {
  const b = await started(t, { mode: 'v3only' });
  const a = await launch(t, { port: b.port });
  await waitFor(() => b.subs.length > 0, 'subscribed');
  assert.deepEqual(
    b.connectLog.map((l) => l.version),
    [5, 4],
  );
  b.publish(`${BASE}/Troom`, '20', { retain: true });
  await waitFor(() => /MQTT 3\.1\.1/.test(a.status()), 'status');
});

test('transport: a connection given up is reset, in TLS too: nothing unsent leaves later', async (t) => {
  const key = readFileSync(new URL('./fixtures/device.key', import.meta.url));
  const cert = readFileSync(new URL('./fixtures/device.crt', import.meta.url));
  for (const secure of [false, true]) {
    let error;
    let accepted = false;
    const onSocket = (s) => {
      accepted = true;
      s.on('error', (err) => {
        error = err;
      });
      s.resume();
    };
    const server = secure ? tls.createServer({ key, cert }, onSocket) : net.createServer(onSocket);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    t.after(() => new Promise((resolve) => server.close(resolve)));
    let opened = false;
    const stream = guardedStream(
      { host: '127.0.0.1', port: server.address().port, tls: secure, verifyCertificate: false },
      {
        onOpen: () => {
          opened = true;
        },
      },
    );
    stream.on('error', () => {});
    t.after(() => stream.destroy());
    await waitFor(() => opened && accepted, 'open');
    stream.write('x');
    // A command is given up long after its write (Node 22 closes plainly when
    // both are made in the same turn: the message has just left anyway).
    await sleep(50);
    stream.destroy();
    await waitFor(() => error, `reset, TLS ${secure}`);
    assert.equal(error.code, 'ECONNRESET');
  }
});

test('transport: a broker frozen: nothing leaves, and nothing arrives when it wakes up', async (t) => {
  const b = await started(t);
  const a = await launch(t, { port: b.port, devices: [createdDevice()] });
  await waitFor(() => b.subs.length > 0, 'subscribed');
  b.publish(`${BASE}/Power`, 'Off', { retain: true });
  await waitFor(() => a.app.units.get(BASE).proof, 'read');
  const [c] = b.conns;
  c.sock.pause();
  const ack = await setPower(a, 1);
  assert.match(JSON.stringify(ack), /does not answer any more: not sent/);
  c.sock.resume();
  await sleep(300);
  assert.deepEqual(b.commands, []);
});

test('transport: TLS with a self-signed certificate: nothing leaves unless allowed', async (t) => {
  const key = readFileSync(new URL('./fixtures/device.key', import.meta.url));
  const cert = readFileSync(new URL('./fixtures/device.crt', import.meta.url));
  let bytes = 0;
  const server = tls.createServer({ key, cert }, (s) => {
    s.on('data', (d) => {
      bytes += d.length;
    });
    s.on('error', () => {});
  });
  server.on('tlsClientError', () => {});
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const { port } = server.address();
  const config = { broker_url: `mqtts://127.0.0.1:${port}`, username: 'u', password: 'PW-1' };
  const a = await launch(t, { port, config });
  await waitFor(() => /unreachable/.test(a.status()), 'refused certificate');
  await sleep(500);
  assert.equal(bytes, 0, 'verified: the password never left');
  a.app.stop();
  const b = await launch(t, { port, config: { ...config, verify_certificate: false } });
  await waitFor(() => bytes > 0, 'not verified (the user chose it): the CONNECT leaves');
  b.app.stop();
});
