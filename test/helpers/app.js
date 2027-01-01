// The app against the SDK's fake Gladys, a fake broker, a simulated board and
// a virtual clock.

import { createFakeGladys } from '@gladysassistant/integration-sdk/testing';
import { MhiApp } from '../../src/app.js';
import { buildDevice, commandOf } from '../../src/aircon.js';
import { registerHandlers } from '../../src/handlers.js';
import { unitId } from '../../src/identity.js';
import { memoryStore } from '../../src/store.js';
import { testClock, settle } from './clock.js';
import { fakeConnector } from './fakeMqtt.js';

export { commandOf, settle };

export const SELECTOR = 'test-integration';
export const SECOND = 1000;
export const MINUTE = 60 * SECOND;
export const PASSWORD = 'S3cr3t-Pa55word!';
export const CONFIG = {
  broker_url: '192.168.1.20',
  username: 'gladys',
  password: PASSWORD,
  allow_commands: true,
  language: 'en',
};
export const SALT = '00112233445566778899aabbccddeeff';
export const BASE = 'MHI-AC-Ctrl';
export const DEVICE = (base = BASE) => `ext:${SELECTOR}:mhi:${unitId(base)}`;
export const F = (key, base = BASE) => `${DEVICE(base)}:${key}`;
export const saltedStore = (more = {}, options) => memoryStore({ salt: SALT, ...more }, options);

/** What the firmware publishes when it connects, in its order. */
export const VALUES = {
  connected: '1',
  Version: '2.8',
  RSSI: '-61',
  Power: 'On',
  Mode: 'Heat',
  Fan: '2',
  Vanes: '3',
  Troom: '20.25',
  Tsetpoint: '21.0',
  Errorcode: '0',
  'OpData/OUTDOOR': '4.50',
};

/** Does an MQTT topic match a filter with `+` levels? */
export const matches = (filter, topic) => {
  const f = filter.split('/');
  const t = topic.split('/');
  return f.length === t.length && f.every((level, i) => level === '+' || level === t[i]);
};

/** Delivers values as a broker would: only what the client subscribed to. */
export function deliver(client, values = VALUES, { base = BASE, retain = false } = {}) {
  for (const [name, payload] of Object.entries(values)) {
    const topic = `${base}/${name}`;
    if (client.subscriptions.some((filter) => matches(filter, topic))) {
      client.deliver(topic, payload, { retain });
    }
  }
}

/**
 * The firmware behind the fake broker, as MHI-AC-Ctrl.ino does: a value is
 * published when it changes, `cmd_received` after each command (but a valid
 * setpoint). `modePower`: built with POWERON_WHEN_CHANGING_MODE. `board.mute`:
 * nothing comes back; `board.slow`: only the replies do, not the new states.
 */
export function simulateBoard(mqtt, { base = BASE, modePower = false, state = {} } = {}) {
  const now = { Power: 'On', Mode: 'Heat', Tsetpoint: '21.0', Fan: '2', Vanes: '3', ...state };
  const board = { state: now, mute: false, slow: false };
  const change = (client, name, value) => {
    if (now[name] !== value) {
      now[name] = value;
      if (!board.mute && !board.slow) client.deliver(`${base}/${name}`, value);
    }
  };
  const allowed = {
    Power: ['On', 'Off'],
    Mode: ['Auto', 'Dry', 'Cool', 'Fan', 'Heat'],
    Fan: ['1', '2', '3', '4', 'Auto'],
    Vanes: ['1', '2', '3', '4', 'Swing'],
  };
  mqtt.broker.onCommand = (topic, payload, client) => {
    if (!topic.startsWith(`${base}/set/`)) return;
    const name = topic.slice(base.length + 5);
    queueMicrotask(() => {
      const reply = (text) => !board.mute && client.deliver(`${base}/cmd_received`, text);
      if (name === 'Tsetpoint') {
        const t = Number(payload);
        // The unit works in whole degrees, rounded up.
        if (t >= 18 && t <= 30) change(client, name, Math.ceil(t).toFixed(1));
        else reply('invalid parameter');
      } else if (!allowed[name] || (name === 'Power' && modePower)) {
        reply('unknown command');
      } else if (name === 'Mode' && modePower && payload === 'Off') {
        reply('o.k.');
        change(client, 'Power', 'Off');
        change(client, 'Mode', 'Off');
      } else if (!allowed[name].includes(payload)) {
        reply('invalid parameter');
      } else {
        reply('o.k.');
        if (name === 'Mode' && modePower) change(client, 'Power', 'On');
        change(client, name, payload);
      }
    });
  };
  return board;
}

export function memoryLogger() {
  const lines = [];
  const log =
    (level) =>
    (...args) =>
      lines.push(
        `${level} ${args.map((a) => (a instanceof Error ? a.message : String(a))).join(' ')}`,
      );
  return {
    lines,
    debug: log('debug'),
    info: log('info'),
    warn: log('warn'),
    error: log('error'),
    child() {
      return this;
    },
  };
}

/** A created device, as Gladys keeps it: `values` per feature key: { value, at }. */
export function createdDevice({ base = BASE, seen = [], values = {}, language = 'en' } = {}) {
  const gladys = createFakeGladys({ selector: SELECTOR });
  const device = buildDevice(gladys, { base, seen: new Set(seen) }, language);
  for (const feature of device.features) {
    const entry = values[feature.external_id.split(':').at(-1)];
    if (entry) {
      feature[typeof entry.value === 'string' ? 'last_value_string' : 'last_value'] = entry.value;
      feature.last_value_changed = entry.at;
    }
  }
  return device;
}

export async function setup({
  config = CONFIG,
  devices = [createdDevice()],
  store = saltedStore(),
  clock = testClock({ start: Date.parse('2026-03-01T12:00:00Z') }),
  open = true,
  getConfig,
  wait = true,
} = {}) {
  const logger = memoryLogger();
  const gladys = createFakeGladys({ selector: SELECTOR, config, devices, logger });
  if (getConfig) {
    const original = gladys.getConfig.bind(gladys);
    gladys.getConfig = () => getConfig(original);
  }
  const mqtt = fakeConnector();
  const app = new MhiApp({
    gladys,
    logger,
    connect: mqtt.connect,
    now: clock.now,
    monotonic: clock.monotonic,
    timers: clock.timers,
    store,
  });
  registerHandlers(gladys, app, logger);
  // `wait: false`: /data does not answer, only the virtual clock frees the start.
  const connected = gladys.connect();
  if (wait) {
    await connected;
  }
  await settle();
  if (open && mqtt.last) {
    mqtt.last.open();
    await settle();
  }
  return { gladys, app, mqtt, clock, store, logger };
}

/** A command of Gladys: its ack, and how long it took on the virtual clock. */
export async function command(context, key, value, { base = BASE, advance = true } = {}) {
  const { gladys, clock } = context;
  const device = gladys.devices.find((d) => d.external_id === DEVICE(base));
  const feature = device.features.find((f) => f.external_id === F(key, base));
  const start = clock.elapsed;
  let ack;
  const done = gladys.fake.setValue(device, feature, value).then((a) => {
    ack = { ...a, after: clock.elapsed - start };
  });
  await settle();
  for (let i = 0; advance && !ack && i < 60; i += 1) {
    await clock.advance(100);
  }
  if (advance) {
    await within(done);
    return ack;
  }
  return {
    /** Bounded from when it is awaited. */
    get done() {
      return within(done);
    },
    get: () => ack,
  };
}

/** The command of `key`, called with no turn of the event loop before it. */
export const callNow = ({ app, gladys }, key, value, { base = BASE } = {}) => {
  const device = gladys.devices.find((d) => d.external_id === DEVICE(base));
  return app.setValue(
    device,
    device.features.find((f) => f.external_id === F(key, base)),
    value,
  );
};

/** Lets the event loop turn until `condition()` holds (bounded: throws after 200 turns). */
export async function until(condition, what = 'condition') {
  for (let i = 0; i < 200; i += 1) {
    if (condition()) {
      return;
    }
    await settle(1);
  }
  throw new Error(`never: ${what}`);
}

/** A promise bounded in real time: a test fails, it never hangs. */
export function within(promise, ms = 5000) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`no answer within ${ms} ms`)), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

/** The states Gladys received for a feature. */
export const statesOf = (gladys, id) =>
  gladys.fake.states.filter((s) => s.device_feature_external_id === id);

/** The last status message (English). */
export const statusText = (gladys) => gladys.fake.connectionStatus?.message?.en ?? '';
/** Every command published, as "topic payload" below the prefix. */
export const sentCommands = (mqtt) =>
  mqtt.clients.flatMap((c) => c.published.map((p) => `${p.topic} ${p.payload}`));
