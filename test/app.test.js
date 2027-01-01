// -----------------------------------------------------------------------------
// The whole app: SDK fake Gladys, fake broker, simulated board, virtual clock,
// and the wiring of index.js (src/handlers.js). Reading, freshness, broker
// failures, /data. The commands are in test/commands.test.js.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ACTIONS, TIMINGS } from '../src/constants.js';
import { credentialsKey, normalizeConfig } from '../src/config.js';
import { refusedMark } from '../src/identity.js';
import { memoryStore } from '../src/store.js';
import {
  BASE,
  CONFIG,
  DEVICE,
  F,
  MINUTE,
  PASSWORD,
  SALT,
  SECOND,
  VALUES,
  createdDevice,
  deliver,
  saltedStore,
  sentCommands,
  settle,
  setup,
  statesOf,
  statusText,
  until,
  within,
} from './helpers/app.js';

const HOUR = 60 * MINUTE;
const START = Date.parse('2026-03-01T12:00:00Z');
const discovered = (gladys) => gladys.fake.discoveredDevices ?? [];
const badge = (gladys, id = DEVICE()) =>
  gladys.fake.transports.findLast((t) => t.device_external_id === id)?.transport;
const mark = (config) => refusedMark(SALT, credentialsKey(normalizeConfig(config)));
const last = (gladys, key, base) => gladys.fake.lastState(F(key, base));
const press = (gladys) => gladys.fake.action(ACTIONS.TEST);
const answerOf = (ack) => JSON.stringify(ack);

// --- Discovery and values ------------------------------------------------------------------

test('discovery: one device per board heard, optional features once seen', async () => {
  const config = { ...CONFIG, topics: `${BASE}, Bedroom` };
  const { gladys, mqtt, clock } = await setup({ config, devices: [] });
  deliver(mqtt.last, VALUES, { retain: true });
  await clock.advance(3 * SECOND);
  const [device, ...others] = discovered(gladys);
  assert.equal(others.length, 0, 'the bedroom was not heard');
  assert.equal(device.external_id, DEVICE());
  assert.equal(device.name, `AC ${BASE}`);
  const keys = () => discovered(gladys)[0].features.map((f) => f.external_id.split(':').at(-1));
  assert.deepEqual(keys(), [
    'binary',
    'mode',
    'target-temperature',
    'fan-speed',
    'swing-vertical',
    'indoor-temperature',
    'outdoor-temperature',
    'error-code',
  ]);
  deliver(mqtt.last, { VanesLR: '4', Tds1820: '21.5' });
  await clock.advance(3 * SECOND);
  assert.ok(keys().includes('swing-horizontal') && keys().includes('probe-temperature'));
});

test('live values are sent at once, each in its Gladys value', async () => {
  const device = createdDevice({ seen: ['outdoor-temperature'] });
  const { gladys, mqtt, clock } = await setup({ devices: [device] });
  deliver(mqtt.last);
  await clock.advance(2 * SECOND);
  const values = {
    binary: 1,
    mode: 2,
    'target-temperature': 21,
    'fan-speed': 2,
    'swing-vertical': 4,
    'indoor-temperature': 20.25,
    'outdoor-temperature': 4.5,
  };
  for (const [key, value] of Object.entries(values)) {
    assert.equal(last(gladys, key), value, key);
    assert.equal(statesOf(gladys, F(key)).at(-1).created_at, undefined, 'live: not dated');
  }
  assert.equal(statesOf(gladys, F('error-code')).at(-1).text, 'No error');
  deliver(mqtt.last, { Errorcode: '5' });
  await clock.advance(2 * SECOND);
  assert.equal(statesOf(gladys, F('error-code')).at(-1).text, 'Error 5');
  assert.equal(badge(gladys), 'local');
  assert.match(statusText(gladys), /^Connected: 1 of 1/);
});

test('retained values alone are never shown as current, even with a retained "connected"', async () => {
  const { gladys, mqtt, clock } = await setup();
  deliver(mqtt.last, VALUES, { retain: true });
  await clock.advance(HOUR);
  assert.equal(gladys.fake.states.length, 0);
  assert.equal(gladys.fake.connectionStatus.connected, false);
  assert.match(statusText(gladys), /no current value yet.*Waiting for the next value of: MHI/);
  assert.notEqual(badge(gladys), 'local');
});

test('one live value of the unit proves the retained ones: sent dated, 3 s later', async () => {
  const device = createdDevice({
    seen: ['outdoor-temperature', 'probe-temperature'],
    values: { 'fan-speed': { value: 2, at: '2026-02-28T10:00:00Z' } },
  });
  const { gladys, mqtt, clock } = await setup({ devices: [device] });
  deliver(mqtt.last, { ...VALUES, Tds1820: '19' }, { retain: true });
  await clock.advance(MINUTE);
  deliver(mqtt.last, { Troom: '20.50' });
  await clock.advance(SECOND);
  assert.equal(last(gladys, 'indoor-temperature'), 20.5);
  assert.equal(last(gladys, 'binary'), undefined, 'not yet');
  await clock.advance(4 * SECOND);
  assert.equal(last(gladys, 'binary'), 1);
  assert.equal(last(gladys, 'target-temperature'), 21);
  const [power] = statesOf(gladys, F('binary'));
  const at = Date.parse(power.created_at);
  assert.ok(at >= START + MINUTE && at <= START + MINUTE + 5 * SECOND, 'dated: no scene');
  assert.equal(statesOf(gladys, F('fan-speed')).length, 0, 'already what Gladys has');
  assert.equal(last(gladys, 'indoor-temperature'), 20.5, 'the live one was kept');
  // Maybe the leftover of an older firmware.
  assert.equal(statesOf(gladys, F('outdoor-temperature')).length, 0);
  assert.equal(statesOf(gladys, F('probe-temperature')).length, 0);
});

test('a live value of the board only (probe, reply, version) proves nothing', async () => {
  const { gladys, mqtt, clock } = await setup();
  deliver(mqtt.last, VALUES, { retain: true });
  deliver(mqtt.last, { Tds1820: '21', cmd_received: 'o.k.', Version: '2.8' });
  await clock.advance(MINUTE);
  assert.equal(last(gladys, 'binary'), undefined);
  assert.equal(gladys.fake.connectionStatus.connected, false);
});

test('a board connecting: its fresh values win over the retained ones', async () => {
  const { gladys, mqtt, clock } = await setup();
  deliver(mqtt.last, VALUES, { retain: true });
  deliver(mqtt.last, { connected: '1' });
  deliver(mqtt.last, { Power: 'Off' });
  await clock.advance(10 * SECOND);
  assert.equal(last(gladys, 'binary'), 0);
  assert.equal(last(gladys, 'mode'), undefined, 'the old mode is no longer known');
  deliver(mqtt.last, { Mode: 'Cool' });
  await clock.advance(2 * SECOND);
  assert.equal(last(gladys, 'mode'), 1);
});

test('the Last Will: offline at once, old values not adopted later', async () => {
  const { gladys, mqtt, clock } = await setup();
  deliver(mqtt.last, VALUES, { retain: true });
  deliver(mqtt.last, { Troom: '20.50' });
  await clock.advance(SECOND);
  deliver(mqtt.last, { connected: '0' });
  await clock.advance(10 * SECOND);
  assert.equal(badge(gladys), 'unreachable');
  assert.equal(gladys.fake.connectionStatus.connected, false);
  assert.match(statusText(gladys), /Board offline: MHI-AC-Ctrl/);
  assert.equal(last(gladys, 'binary'), undefined, 'the adoption was cancelled');
  deliver(mqtt.last, VALUES);
  await clock.advance(2 * SECOND);
  assert.equal(badge(gladys), 'local');
  assert.equal(last(gladys, 'binary'), 1);
});

test('broker lost: everything unknown again until a new live value', async () => {
  const { gladys, mqtt, clock } = await setup();
  deliver(mqtt.last);
  await clock.advance(2 * SECOND);
  mqtt.last.close();
  await settle();
  assert.equal(badge(gladys), 'unreachable');
  assert.match(statusText(gladys), /lost/);
  const count = gladys.fake.states.length;
  mqtt.last.open();
  deliver(mqtt.last, { ...VALUES, Power: 'Off' }, { retain: true });
  await clock.advance(MINUTE);
  assert.equal(gladys.fake.states.length, count);
  assert.equal(badge(gladys), 'unreachable', 'retained again: no proof');
});

test('a retained message never replaces a live value', async () => {
  const { gladys, mqtt, clock } = await setup();
  deliver(mqtt.last, { Power: 'Off' });
  deliver(mqtt.last, { Power: 'On' }, { retain: true });
  await clock.advance(5 * SECOND);
  assert.equal(last(gladys, 'binary'), 0);
});

test('an unknown value is not sent: "?" of the vanes, an emptied or odd topic', async () => {
  const { gladys, mqtt, clock } = await setup();
  deliver(mqtt.last);
  await clock.advance(2 * SECOND);
  const count = gladys.fake.states.length;
  deliver(mqtt.last, { Vanes: '?', Power: '', Mode: 'Turbo', Fan: '5?', Troom: 'nan' });
  deliver(mqtt.last, { Tsetpoint: 'x'.repeat(3000), Errorcode: '-1' });
  await clock.advance(MINUTE);
  assert.equal(gladys.fake.states.length, count);
  // Nor to a device created afterwards.
  const device = gladys.devices[0];
  await gladys.fake.deviceCreated(device);
  await clock.advance(2 * SECOND);
  assert.equal(statesOf(gladys, F('swing-vertical')).length, 1);
});

test('a device created later gets the current values, dated; unproven ones no', async () => {
  const { gladys, mqtt, clock } = await setup({ devices: [] });
  deliver(mqtt.last, VALUES, { retain: true });
  await clock.advance(MINUTE);
  await gladys.fake.deviceCreated(createdDevice());
  await clock.advance(2 * SECOND);
  assert.equal(gladys.fake.states.length, 0);
  deliver(mqtt.last, { Troom: '20.75' });
  await clock.advance(5 * SECOND);
  assert.equal(last(gladys, 'binary'), 1);
  await gladys.fake.deviceDeleted(createdDevice());
  await gladys.fake.deviceCreated(createdDevice());
  await clock.advance(2 * SECOND);
  const powers = statesOf(gladys, F('binary'));
  assert.ok(powers.length >= 1 && powers.every((s) => s.created_at));
});

test('two boards: each its device, one offline does not touch the other', async () => {
  const config = { ...CONFIG, topics: 'A,B' };
  const devices = [createdDevice({ base: 'A' }), createdDevice({ base: 'B' })];
  const { gladys, mqtt, clock } = await setup({ config, devices });
  deliver(mqtt.last, VALUES, { base: 'A' });
  deliver(mqtt.last, { ...VALUES, Power: 'Off' }, { base: 'B' });
  await clock.advance(2 * SECOND);
  assert.equal(last(gladys, 'binary', 'A'), 1);
  assert.equal(last(gladys, 'binary', 'B'), 0);
  deliver(mqtt.last, { connected: '0' }, { base: 'B' });
  await clock.advance(2 * SECOND);
  assert.equal(badge(gladys, DEVICE('A')), 'local');
  assert.equal(badge(gladys, DEVICE('B')), 'unreachable');
  assert.match(statusText(gladys), /1 of 2.*Board offline: B\./);
});

test('nothing on the prefix: said after 30 s, with what to check', async () => {
  const { gladys, clock } = await setup();
  assert.doesNotMatch(statusText(gladys), /Nothing received/);
  await clock.advance(31 * SECOND);
  assert.match(statusText(gladys), /Nothing received from: MHI-AC-Ctrl.*case matters/);
});

test('nothing is published on the broker without a command, whatever happens', async () => {
  const { gladys, mqtt, clock, app } = await setup();
  deliver(mqtt.last, VALUES, { retain: true });
  deliver(mqtt.last);
  await clock.advance(MINUTE);
  await gladys.fake.scanRequest?.();
  await gladys.fake.configUpdated({ ...CONFIG, language: 'fr' });
  const pressed = press(gladys);
  await settle();
  await clock.advance(12 * SECOND);
  await within(pressed);
  mqtt.clients[0].close();
  mqtt.clients[0].open();
  deliver(mqtt.clients[0], { connected: '0' });
  deliver(mqtt.clients[0]);
  await app.gladysConnected();
  await gladys.fake.configUpdated({ ...CONFIG, topics: 'Other' });
  await clock.advance(HOUR);
  assert.deepEqual(sentCommands(mqtt), []);
});

test('a topic erased from the broker (an empty live message) proves nothing', async () => {
  for (const retain of [false, true]) {
    const { gladys, mqtt, clock, app } = await setup();
    deliver(mqtt.last, { ...VALUES, connected: '0' }, { retain: true });
    deliver(mqtt.last, { Troom: '', Power: '', connected: '' }, { retain });
    await clock.advance(MINUTE);
    assert.equal(gladys.fake.states.length, 0);
    assert.equal(gladys.fake.connectionStatus.connected, false);
    assert.equal(badge(gladys), 'unreachable');
    assert.equal(app.units.get(BASE).announced, false);
  }
  // Nor is the unit heard at all by such a message.
  const { mqtt, app } = await setup();
  deliver(mqtt.last, { Power: '' }, { retain: true });
  assert.equal(app.units.get(BASE).heard, false);
});

test('Gladys down, then the board gone: its waiting values are given up', async () => {
  const { gladys, mqtt, clock } = await setup();
  deliver(mqtt.last);
  await clock.advance(2 * SECOND);
  const publish = gladys.publishChangedStates;
  gladys.publishChangedStates = () => Promise.reject(new Error('503'));
  deliver(mqtt.last, { Power: 'Off' });
  await clock.advance(20 * SECOND);
  deliver(mqtt.last, { connected: '0' });
  gladys.publishChangedStates = publish;
  const count = gladys.fake.states.length;
  await clock.advance(3 * HOUR);
  assert.equal(gladys.fake.states.length, count);
  // What Gladys has is then unknown: the value is sent again once proven.
  deliver(mqtt.last, { ...VALUES, Power: 'Off', Troom: '20.25' }, { retain: true });
  deliver(mqtt.last, { Troom: '20.50' });
  await clock.advance(5 * SECOND);
  assert.equal(last(gladys, 'binary'), 0);
});

test('Gladys down for hours, the board still there: late values carry their date', async () => {
  const { gladys, mqtt, clock } = await setup();
  const publish = gladys.publishChangedStates;
  gladys.publishChangedStates = () => Promise.reject(new Error('503'));
  const read = clock.now();
  deliver(mqtt.last, { Power: 'Off' });
  await clock.advance(3 * HOUR);
  gladys.publishChangedStates = publish;
  deliver(mqtt.last, { Mode: 'Cool' });
  await clock.advance(MINUTE);
  const [power] = statesOf(gladys, F('binary'));
  assert.ok(Math.abs(Date.parse(power.created_at) - read) < SECOND, power.created_at);
  assert.equal(statesOf(gladys, F('mode'))[0].created_at, undefined, 'this one is new');
});

test('values waiting when the configuration changes do not reach Gladys', async () => {
  const { gladys, mqtt, clock } = await setup();
  deliver(mqtt.last, { Power: 'On' });
  await gladys.fake.configUpdated({ ...CONFIG, broker_url: '192.168.1.21' });
  await clock.advance(MINUTE);
  assert.equal(gladys.fake.states.length, 0);
});

// --- The broker ----------------------------------------------------------------------------

test('refused credentials: stopped for good, marked in /data, never sent again', async () => {
  const { gladys, mqtt, clock, store } = await setup({ open: false });
  mqtt.last.refuse(5);
  await settle();
  assert.match(statusText(gladys), /refused the connection \(not authorized\): stopped/);
  assert.ok(mqtt.last.ended);
  assert.deepEqual(store.data.refused, mark(CONFIG));
  await clock.advance(72 * HOUR);
  assert.equal(mqtt.clients.length, 1);
  // Saved again unchanged, and a restart of the container: still stopped.
  await gladys.fake.configUpdated(CONFIG);
  const again = await setup({ open: false, store });
  await again.clock.advance(HOUR);
  assert.equal(mqtt.clients.length + again.mqtt.clients.length, 1);
  assert.match(statusText(again.gladys), /^Stopped/);
});

test('new credentials are always tried, even with the mark of the refused ones', async () => {
  const other = { ...CONFIG, password: 'another' };
  const store = saltedStore({ refused: mark(CONFIG) });
  const { gladys, mqtt, app } = await setup({ open: false, store });
  assert.equal(mqtt.clients.length, 0);
  // The same two bytes for the new ones (a collision): compared exactly in memory.
  app.memory.refused = mark(other);
  await gladys.fake.configUpdated(other);
  await until(() => mqtt.clients.length === 1, 'the new credentials tried');
  mqtt.last.open();
  await settle();
  assert.equal(store.data.refused, null, 'erased as soon as credentials are accepted');
});

test('a restart with other credentials than the refused ones connects', async () => {
  const store = saltedStore({ refused: mark({ ...CONFIG, password: 'old' }) });
  const { mqtt } = await setup({ store });
  assert.equal(mqtt.clients.length, 1);
  assert.equal(store.data.refused, null);
});

test('closed without an answer twice: spaced tries, kept across a restart', async () => {
  const { gladys, mqtt, clock, store } = await setup({ open: false });
  const drop = () => {
    mqtt.last.options.onAttempt();
    mqtt.last.options.onOpen();
    mqtt.last.close();
  };
  drop();
  await settle();
  assert.match(statusText(gladys), /unreachable/);
  drop();
  await settle();
  assert.match(statusText(gladys), /closed the connection twice.*15 min/);
  assert.equal(store.data.refused, null, 'not a refusal');
  await clock.advance(14 * MINUTE);
  assert.equal(mqtt.clients.length, 1);
  const again = await setup({ open: false, store, clock });
  assert.equal(again.mqtt.clients.length, 0, 'the pause outlives the container');
  await clock.advance(2 * MINUTE);
  assert.equal(mqtt.clients.length, 2);
  drop();
  drop();
  await settle();
  assert.match(statusText(gladys), /1 h/, 'the second wait');
  await clock.advance(61 * MINUTE);
  mqtt.last.open();
  await settle();
  assert.deepEqual(store.data.pause, { failures: 0, until: 0 });
});

test('unreachable broker: the client keeps trying, slower after three failures', async () => {
  const { gladys, mqtt } = await setup({ open: false });
  const client = mqtt.last;
  client.options.reconnectPeriod = TIMINGS.reconnectPeriod;
  for (let i = 0; i < 3; i += 1) {
    client.emit('error', Object.assign(new Error('x'), { code: 'ECONNREFUSED' }));
    client.close();
  }
  assert.equal(client.options.reconnectPeriod, TIMINGS.reconnectSlow);
  assert.match(statusText(gladys), /unreachable \(ECONNREFUSED\)/);
  client.open();
  assert.equal(client.options.reconnectPeriod, TIMINGS.reconnectPeriod);
  assert.equal(client.ended, false);
});

test('MQTT 5 not supported: 3.1.1, said in the status', async () => {
  const { gladys, mqtt, clock } = await setup({ open: false });
  mqtt.last.refuse(132);
  await settle();
  assert.equal(mqtt.last.options.protocolVersion, 4);
  mqtt.last.open();
  deliver(mqtt.last, { Power: 'On' });
  await clock.advance(SECOND);
  assert.match(statusText(gladys), /MQTT 3\.1\.1/);
});

// --- /data ------------------------------------------------------------------------------

test('/data unreadable: the units are read all the same, the file never written over', async () => {
  const store = saltedStore();
  const load = store.load;
  let reads = 0;
  store.load = async () => {
    reads += 1;
    throw Object.assign(new Error('EIO'), { code: 'EIO' });
  };
  const { gladys, mqtt, clock, app } = await setup({ store });
  deliver(mqtt.last);
  await clock.advance(MINUTE);
  assert.equal(last(gladys, 'binary'), 1);
  assert.ok(reads >= 5 && reads <= 8, `${reads} reads in a minute`);
  mqtt.last.refuse(5);
  await settle();
  assert.equal(store.saves, 0);
  store.load = load;
  await clock.advance(11 * SECOND);
  assert.equal(app.memory.salt, SALT);
  assert.deepEqual(store.data.refused, mark(CONFIG), 'the refusal is marked as soon as possible');
});

test('/data slow: waited for 5 s at most, one read at a time, stop() waits for nothing', async () => {
  const store = saltedStore();
  let reads = 0;
  let answer;
  store.load = () => {
    reads += 1;
    return new Promise((resolve) => {
      answer = resolve;
    });
  };
  const { mqtt, clock, app } = await setup({ store, wait: false });
  await clock.advance(6 * SECOND);
  assert.equal(mqtt.clients.length, 1, 'connected without it');
  await clock.advance(2 * MINUTE);
  assert.equal(reads, 1);
  answer({ salt: SALT });
  await clock.advance(SECOND);
  assert.equal(app.memory.salt, SALT);
  store.save = () => new Promise(() => {});
  mqtt.last.refuse(5);
  await settle();
  assert.equal(app.stop(), undefined);
  await clock.advance(6 * SECOND);
  assert.equal(clock.pending, 0);
});

test('a failed save is tried again every minute', async () => {
  const { mqtt, clock, store } = await setup({ open: false });
  store.failing = true;
  mqtt.last.refuse(5);
  await settle();
  assert.equal(store.data.refused, undefined);
  store.failing = false;
  await clock.advance(MINUTE + SECOND);
  assert.deepEqual(store.data.refused, mark(CONFIG));
});

test('stop() leaves no timer, even with /data unreadable', async () => {
  const store = memoryStore();
  store.load = async () => {
    throw new Error('EACCES');
  };
  const { mqtt, clock, app } = await setup({ store });
  deliver(mqtt.last);
  app.stop();
  await clock.advance(6 * SECOND);
  assert.equal(clock.pending, 0);
});

// --- Gladys -------------------------------------------------------------------------------

test('getConfig failing on "connected": tried again until it answers', async () => {
  let fail = false;
  let calls = 0;
  // The first read is the SDK's own (it must succeed, else the SDK closes).
  const { gladys, mqtt, clock } = await setup({
    getConfig: (original) => {
      fail = calls === 0 ? false : fail;
      calls += 1;
      const answer = fail ? Promise.reject(new Error('503')) : original();
      fail = calls === 1 ? true : fail;
      return answer;
    },
  });
  assert.match(statusText(gladys), /could not be read from Gladys/);
  await clock.advance(10 * MINUTE);
  assert.equal(mqtt.clients.length, 0);
  fail = false;
  await clock.advance(5 * MINUTE + SECOND);
  assert.equal(mqtt.clients.length, 1);
});

test('a reconnection to Gladys: the same client, everything said again, no old value', async () => {
  const { gladys, mqtt, clock, app } = await setup();
  deliver(mqtt.last);
  await clock.advance(2 * SECOND);
  const states = gladys.fake.states.length;
  const badges = gladys.fake.transports.length;
  let said = 0;
  const original = gladys.setConnectionStatus.bind(gladys);
  gladys.setConnectionStatus = (...args) => {
    said += 1;
    return original(...args);
  };
  await app.gladysConnected();
  await clock.advance(5 * SECOND);
  assert.equal(mqtt.clients.length, 1);
  assert.equal(gladys.fake.states.length, states);
  assert.ok(gladys.fake.transports.length > badges);
  assert.ok(said >= 1, 'the status again');
  assert.match(statusText(gladys), /^Connected/);
});

test('a created feature is never lost when its topic is not seen', async () => {
  const device = createdDevice({ seen: ['swing-horizontal', 'outdoor-temperature'] });
  const { gladys, mqtt, clock } = await setup({ devices: [device] });
  deliver(mqtt.last, { Power: 'On' });
  await clock.advance(3 * SECOND);
  const [published] = discovered(gladys);
  assert.equal(published.features.length, device.features.length);
  const kept = published.features.find((f) => f.external_id === F('swing-horizontal'));
  assert.equal(kept.supported_options.length, 8);
});

test('the language and the option apply without a reconnection; a prefix reconnects', async () => {
  const { gladys, mqtt, clock, app } = await setup();
  deliver(mqtt.last);
  await clock.advance(3 * SECOND);
  await gladys.fake.configUpdated({ ...CONFIG, language: 'fr', allow_commands: false });
  assert.equal(discovered(gladys)[0].name, `Clim ${BASE}`);
  assert.equal(app.config.allowCommands, false);
  assert.equal(mqtt.clients.length, 1);
  await gladys.fake.configUpdated({ ...CONFIG, topics: 'Other' });
  await settle();
  assert.equal(mqtt.clients.length, 2);
  assert.ok(mqtt.clients[0].ended);
});

test('a prefix taken out of the configuration: its device is said unreachable', async () => {
  const { gladys, mqtt, clock } = await setup();
  deliver(mqtt.last);
  await clock.advance(2 * SECOND);
  await gladys.fake.configUpdated({ ...CONFIG, topics: 'Other' });
  await settle();
  mqtt.last.open();
  await clock.advance(SECOND);
  assert.equal(badge(gladys), 'unreachable');
});

// --- The button ------------------------------------------------------------------------------

test('button: what each board sends, without publishing', async () => {
  const config = { ...CONFIG, topics: 'A,B,C,D' };
  const { gladys, mqtt, clock } = await setup({ config });
  const result = press(gladys);
  await settle();
  const probe = mqtt.last;
  probe.open();
  deliver(probe, VALUES, { base: 'A', retain: true });
  deliver(probe, { Troom: '20' }, { base: 'A' });
  deliver(probe, VALUES, { base: 'B', retain: true });
  deliver(probe, { connected: '0' }, { base: 'C', retain: true });
  await clock.advance(6 * SECOND);
  const text = answerOf(await within(result));
  assert.match(text, /A: sending; B: board said to be connected.*; C: board offline; D: nothing/);
  assert.ok(probe.ended);
  assert.deepEqual(sentCommands(mqtt), []);
});

test('button: a connection closed without a word is answered at once, sent once', async () => {
  const { gladys, mqtt } = await setup();
  const result = press(gladys);
  await settle();
  mqtt.last.close();
  assert.match(answerOf(await within(result)), /closed the connection/);
  assert.ok(mqtt.last.ended);
  assert.match(answerOf(await within(press(gladys))), /Wait a few seconds/);
  assert.equal(mqtt.clients.length, 2);
});

test('button: after a refusal, a success lifts the stop; another refusal keeps it', async () => {
  const { gladys, mqtt, clock, store } = await setup({ open: false });
  mqtt.last.refuse(135);
  await settle();
  let result = press(gladys);
  await settle();
  mqtt.last.refuse(135);
  assert.match(answerOf(await within(result)), /refused the connection: not authorized/);
  assert.ok(store.data.refused);
  await clock.advance(11 * SECOND);
  result = press(gladys);
  await settle();
  mqtt.last.open();
  await clock.advance(11 * SECOND);
  await within(result);
  assert.equal(store.data.refused, null);
  assert.equal(mqtt.clients.length, 4, 'main, two tests, then main again');
});

test('button: a clear refusal ends the pause: the main connection does not send them again', async () => {
  const until15 = Date.parse('2026-03-01T12:10:00Z');
  const store = saltedStore({ pause: { failures: 1, until: until15 } });
  const { gladys, mqtt, clock } = await setup({ store, open: false });
  assert.equal(mqtt.clients.length, 0);
  const result = press(gladys);
  await settle();
  mqtt.last.refuse(5);
  await within(result);
  await clock.advance(HOUR);
  assert.equal(mqtt.clients.length, 1);
  assert.match(statusText(gladys), /stopped/);
});

test('button: a refusal never stops a client that is connected', async () => {
  const { gladys, mqtt, store } = await setup();
  const [main] = mqtt.clients;
  const result = press(gladys);
  await settle();
  mqtt.last.refuse(5);
  assert.match(answerOf(await within(result)), /refused the connection/);
  assert.equal(main.ended, false);
  assert.equal(store.data.refused, undefined);
});

test('button: other credentials refused do not stop the ones in use', async () => {
  let other = false;
  const { gladys, mqtt, store } = await setup({
    open: false,
    getConfig: async (original) => ({
      ...(await original()),
      ...(other ? { password: 'another-one' } : {}),
    }),
  });
  const [main] = mqtt.clients;
  other = true;
  const result = press(gladys);
  await settle();
  mqtt.last.refuse(5);
  await within(result);
  assert.equal(main.ended, false);
  assert.equal(store.data.refused, undefined);
});

test('new credentials end the pause of the unanswered ones', async () => {
  const until15 = Date.parse('2026-03-01T12:10:00Z');
  const store = saltedStore({ pause: { failures: 1, until: until15 } });
  const { gladys, mqtt } = await setup({ store, open: false });
  assert.equal(mqtt.clients.length, 0);
  await gladys.fake.configUpdated({ ...CONFIG, password: 'another-one' });
  await settle();
  assert.equal(mqtt.clients.length, 1);
  assert.deepEqual(store.data.pause, { failures: 0, until: 0 });
});

// --- Guards ----------------------------------------------------------------------------------

test('no password in the logs, /data, statuses', async () => {
  const { gladys, mqtt, clock, store, logger } = await setup();
  const statuses = [];
  const original = gladys.setConnectionStatus.bind(gladys);
  gladys.setConnectionStatus = (connected, message) => {
    statuses.push(message);
    return original(connected, message);
  };
  deliver(mqtt.last);
  await clock.advance(MINUTE);
  mqtt.last.close();
  mqtt.last.open();
  mqtt.last.emit('error', new Error(`connect mqtt://gladys:${PASSWORD}@h`));
  mqtt.last.refuse(5);
  await settle();
  const all = JSON.stringify([logger.lines, statuses, store.data]);
  assert.ok(logger.lines.length > 2 && statuses.length > 2);
  assert.ok(!all.includes(PASSWORD));
  assert.deepEqual(Object.keys(store.data).sort(), ['pause', 'refused', 'salt']);
});
