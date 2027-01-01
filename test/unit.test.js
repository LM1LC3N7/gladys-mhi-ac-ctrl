// -----------------------------------------------------------------------------
// The pure parts: configuration, topics and payloads, commands, ids and marks,
// the MQTT size guard, the publisher budget, the /data memory.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fsPromises from 'node:fs/promises';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  FANS,
  MODES,
  TOPICS,
  VANES,
  VANES_LR,
  commandOf,
  filtersOf,
  parseTopic,
  parseVersion,
  payloadText,
} from '../src/aircon.js';
import { normalizeConfig, parseBases, parseBrokerUrl } from '../src/config.js';
import { FEATURES, LIMITS, TIMINGS } from '../src/constants.js';
import { age } from '../src/i18n.js';
import { refusedMark, sameMark, unitId } from '../src/identity.js';
import { MAX_PACKET, PacketGuard, errorReason, isRefusal, publishOnce } from '../src/mqtt.js';
import { StatePublisher } from '../src/publisher.js';
import { fileStore, normalizeMemory, serializeMemory, unansweredWait } from '../src/store.js';
import { SALT } from './helpers/app.js';
import { testClock } from './helpers/clock.js';
import { fakeConnector } from './helpers/fakeMqtt.js';

test('broker address: completed, bounded, never credentials inside', () => {
  assert.deepEqual(parseBrokerUrl('192.168.1.20'), {
    url: 'mqtt://192.168.1.20',
    host: '192.168.1.20',
    port: 1883,
    tls: false,
  });
  assert.equal(parseBrokerUrl('mqtts://broker.lan').port, 8883);
  assert.equal(parseBrokerUrl('mqtt://[fd00::1]:1884').host, 'fd00::1');
  assert.equal(parseBrokerUrl('ssl://b:8884').tls, true);
  for (const [raw, error] of [
    ['', 'empty'],
    [undefined, 'empty'],
    ['http://b', 'invalid'],
    ['ws://b', 'invalid'],
    ['mqtt://b/path', 'invalid'],
    ['mqtt://u:p@b', 'credentials'],
    ['0.0.0.0', 'invalid'],
    ['224.0.0.1', 'invalid'],
    ['255.255.255.255', 'invalid'],
    ['b\r\nc', 'invalid'],
    ['x'.repeat(301), 'invalid'],
  ]) {
    assert.equal(parseBrokerUrl(raw).error, error, String(raw));
  }
});

test('topic prefixes: the ones of the firmware, never a wildcard', () => {
  assert.deepEqual(parseBases('MHI-AC-Ctrl'), { bases: ['MHI-AC-Ctrl'] });
  assert.deepEqual(parseBases(' a/ , Home/AC 1/;a,'), { bases: ['a', 'Home/AC 1'] });
  assert.equal(parseBases(' , /').error, 'no_topic');
  for (const bad of ['a/+', '#', '$SYS', 'a\u0000b', 'x'.repeat(LIMITS.prefix + 1)]) {
    assert.equal(parseBases(bad).error, 'topic', bad.slice(0, 10));
  }
  const many = Array.from({ length: LIMITS.units + 1 }, (_, i) => `ac${i}`).join(',');
  assert.equal(parseBases(many).error, 'too_many');
});

test('configuration: safe defaults, strict booleans, no password without user', () => {
  const c = normalizeConfig({ broker_url: 'b' });
  assert.equal(c.problem, undefined);
  assert.equal(c.allowCommands, false);
  assert.deepEqual(c.bases, ['MHI-AC-Ctrl']);
  assert.equal(c.verifyCertificate, true);
  for (const [raw, allowed] of [
    [1, false],
    ['yes', false],
    [null, false],
    ['true', true],
    [true, true],
  ]) {
    const config = normalizeConfig({ broker_url: 'b', allow_commands: raw });
    assert.equal(config.allowCommands, allowed, String(raw));
  }
  const problem = (more) => normalizeConfig({ broker_url: 'b', ...more }).problem;
  assert.equal(problem({ password: 'p' }), 'password_without_user');
  assert.equal(problem({ username: 'u', password: 'p\n' }), 'control');
  assert.equal(problem({ topics: '' }), 'no_topic');
  assert.equal(normalizeConfig(null).problem, 'empty');
});

test('topics: known ones only, a prefix never taken for another', () => {
  const bases = ['AC', 'AC/Living'];
  assert.deepEqual(parseTopic('AC/Power', bases), { base: 'AC', topic: 'Power', fromUnit: true });
  assert.equal(parseTopic('AC/Living/Power', bases).base, 'AC/Living');
  assert.equal(parseTopic('AC/OpData/COMP', bases).fromUnit, true);
  assert.equal(parseTopic('AC/Tds1820', bases).fromUnit, false, 'a probe of the board');
  assert.equal(parseTopic('AC/connected', bases).fromUnit, false);
  for (const name of ['AC/RSSI', 'AC/set/Power', 'AC/ErrOpData/Mode', 'ACx/Power', 'ac/Power']) {
    assert.equal(parseTopic(name, bases), undefined, name);
  }
  const filters = filtersOf('AC');
  assert.ok(!filters.some((f) => f.includes('#') || f.includes('/set')));
  assert.ok(filters.includes('AC/OpData/+') && filters.includes('AC/connected'));
});

test('payloads: exactly those of the firmware, anything else is unknown, never 0', () => {
  const read = (topic, text) => TOPICS[topic].parse(text);
  assert.deepEqual(read('Power', 'On'), { state: 1 });
  assert.deepEqual(read('Power', 'Off'), { state: 0 });
  for (const bad of ['on', 'ON', '1', '', 'toString']) {
    assert.equal(read('Power', bad), undefined, bad);
  }
  assert.deepEqual(
    ['Auto', 'Cool', 'Heat', 'Dry', 'Fan'].map((m) => read('Mode', m).state),
    [0, 1, 2, 3, 4],
  );
  assert.equal(read('Mode', 'Off'), undefined);
  assert.deepEqual(
    ['1', '2', '3', '4'].map((m) => read('Fan', m).state),
    [1, 2, 4, 5],
    'in order',
  );
  assert.equal(read('Fan', '5?'), undefined);
  assert.equal(read('Vanes', '?'), undefined, 'moved by the remote control');
  assert.deepEqual(read('VanesLR', '7'), { state: 9 });
  assert.deepEqual(read('Troom', '20.25'), { state: 20.25 });
  assert.deepEqual(read('Troom', '0.00'), { state: 0 });
  // Its byte at 0x00 and 0xff: not read, rather than a temperature.
  assert.equal(read('Troom', '-15.25'), undefined);
  assert.equal(read('Troom', '48.50'), undefined);
  assert.deepEqual(read('Troom', '48.25'), { state: 48.25 });
  assert.deepEqual(read('Troom', '-15.00'), { state: -15 });
  assert.deepEqual(
    ['5', '6', '7'].map((n) => read('VanesLR', n).state),
    [6, 8, 9],
  );
  for (const bad of ['', ' ', 'nan', '1e1', '0x10', '20,5', '99', '<=30']) {
    assert.equal(read('Troom', bad), undefined, JSON.stringify(bad));
  }
  assert.equal(read('Tsetpoint', '0.0'), undefined);
  assert.deepEqual(read('Errorcode', '0'), { code: 0 });
  assert.deepEqual(read('Errorcode', '255'), { code: 255 });
  assert.equal(read('Errorcode', '256'), undefined);
  assert.equal(read('Errorcode', '-1'), undefined);
  assert.equal(payloadText(Buffer.alloc(LIMITS.payloadBytes + 1, 0x31)), undefined);
  assert.equal(payloadText(Buffer.from([0xff, 0xfe])), undefined, 'not UTF-8');
  assert.equal(parseVersion('2.7R4'), '2.7R4');
  assert.equal(parseVersion('<b>'), undefined);
});

test('setpoint: 18 to 30 °C whatever arrives, half degrees, read back rounded up', () => {
  const of = (raw) => commandOf(FEATURES.SETPOINT, raw);
  assert.deepEqual(of(21).messages, [['Tsetpoint', '21.0']]);
  assert.deepEqual(of('20.5').messages, [['Tsetpoint', '20.5']]);
  assert.deepEqual(of(20.3).messages, [['Tsetpoint', '20.5']]);
  assert.ok(of(20.5).matches(21) && of(20.5).matches(20.5) && !of(20.5).matches(20));
  assert.ok(!of(21).matches(22));
  for (const raw of [17.9, 17, 0, -5, 30.1, 31, 86, 1e9]) {
    assert.equal(of(raw).error, 'outOfRange', String(raw));
  }
  for (const raw of [NaN, Infinity, null, undefined, '', 'x', true, {}, '2e1']) {
    assert.equal(of(raw).error, 'badValue', String(raw));
  }
  for (let t = 17; t <= 31; t += 0.07) {
    const payload = Number(of(t).messages?.[0][1] ?? 20);
    assert.ok(payload >= 18 && payload <= 30, `${t} -> ${payload}`);
  }
});

test('commands: each value to its payload, off both ways, unknown values refused', () => {
  for (const [key, topic, table] of [
    [FEATURES.MODE, 'Mode', MODES],
    [FEATURES.FAN, 'Fan', FANS],
    [FEATURES.SWING_V, 'Vanes', VANES],
    [FEATURES.SWING_H, 'VanesLR', VANES_LR],
  ]) {
    for (const [payload, value] of table) {
      assert.deepEqual(commandOf(key, value).messages, [[topic, payload]]);
      assert.deepEqual(TOPICS[topic].parse(payload), { state: value }, 'read back the same');
    }
    assert.equal(commandOf(key, 42).error, 'badValue');
    assert.equal(commandOf(key, 1.5).error, 'badValue');
  }
  const off = [
    ['Power', 'Off'],
    ['Mode', 'Off'],
  ];
  assert.deepEqual(commandOf(FEATURES.POWER, 0).messages, off);
  assert.deepEqual(commandOf(FEATURES.POWER, 0, { byMode: true }).messages, off);
  assert.deepEqual(commandOf(FEATURES.POWER, 1).messages, [['Power', 'On']]);
  const byMode = { byMode: true, lastMode: 2 };
  assert.deepEqual(commandOf(FEATURES.POWER, 1, byMode).messages, [['Mode', 'Heat']]);
  assert.equal(commandOf(FEATURES.POWER, 1, { byMode: true }).error, 'chooseMode');
  assert.equal(commandOf(FEATURES.POWER, 2).error, 'badValue');
  for (const key of [FEATURES.INDOOR, FEATURES.ERROR, 'constructor', undefined]) {
    assert.equal(commandOf(key, 1).error, 'readOnly', key);
  }
});

test('ids: stable for a prefix, another prefix is another device', () => {
  assert.equal(unitId('MHI-AC-Ctrl'), unitId('MHI-AC-Ctrl'));
  assert.match(unitId('Home/AC 1'), /^[0-9a-f]{12}$/);
  assert.notEqual(unitId('mhi-ac-ctrl'), unitId('MHI-AC-Ctrl'));
  // Frozen: a change here orphans the devices of every user.
  assert.equal(unitId('MHI-AC-Ctrl'), '735856e9055b');
});

test('refused mark: two bytes, so a brute force is left with many candidates', () => {
  const key = (word) => JSON.stringify(['mqtt://b', 'u', word]);
  const mark = refusedMark(SALT, key('secret'));
  assert.equal(mark.length, 2);
  assert.ok(mark.every((b) => Number.isInteger(b) && b >= 0 && b <= 255));
  assert.ok(sameMark(mark, refusedMark(SALT, key('secret'))));
  assert.ok(!sameMark(null, mark));
  let left = 0;
  for (let i = 0; i < 300_000; i += 1) {
    left += sameMark(mark, refusedMark(SALT, key(`w${i}`))) ? 1 : 0;
  }
  // 300000 / 65536 = 4.6 expected: the file never singles out a password.
  assert.ok(left >= 1 && left <= 20, `${left} candidates left`);
});

test('PacketGuard: a packet announced over the limit cuts before it is read', async () => {
  const guard = new PacketGuard(1024);
  const out = [];
  guard.on('data', (c) => out.push(c));
  const errors = [];
  guard.on('error', (e) => errors.push(e));
  // A small PUBLISH, then a header announcing 2 MB: the small one passes, then the cut.
  const small = Buffer.from([0x30, 0x03, 0x00, 0x01, 0x61]);
  const big = Buffer.from([0x30, 0x80, 0x80, 0x80, 0x01]);
  guard.write(Buffer.concat([small, big]));
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(Buffer.concat(out), small);
  assert.equal(errors[0]?.code, 'PACKET_TOO_LARGE');
  assert.equal(MAX_PACKET, 64 * 1024);
});

test('PacketGuard: split headers and bodies are followed across chunks', async () => {
  const guard = new PacketGuard(1024);
  const out = [];
  guard.on('data', (c) => out.push(c));
  const errors = [];
  guard.on('error', (e) => errors.push(e));
  const body = Buffer.alloc(200, 1);
  const packet = Buffer.concat([Buffer.from([0x30, 0xc8, 0x01]), body]);
  for (let i = 0; i < packet.length; i += 7) {
    guard.write(packet.subarray(i, i + 7));
  }
  guard.write(Buffer.from([0x30, 0xff]));
  guard.write(Buffer.from([0xff, 0xff, 0xff]));
  await new Promise((r) => setImmediate(r));
  assert.equal(Buffer.concat(out).length, packet.length + 2);
  assert.equal(errors[0]?.code, 'PACKET_TOO_LARGE', 'malformed length');
});

test('errors: readable, never a password', () => {
  assert.equal(errorReason({ code: 5 }), 'not authorized');
  assert.equal(errorReason({ code: 'ECONNREFUSED' }), 'ECONNREFUSED');
  assert.equal(
    errorReason(new Error('connect mqtt://user:S3cret@host failed')),
    'connect mqtt://host failed',
  );
  assert.ok(isRefusal({ code: 4 }) && isRefusal({ code: 135 }) && !isRefusal({ code: 3 }));
});

test('publisher: budget per minute and spacing on the monotonic clock', async () => {
  const clock = testClock();
  const sent = [];
  const gladys = {
    publishChangedStates: async (batch) => {
      sent.push(...batch);
      return { count: batch.length };
    },
  };
  const p = new StatePublisher({
    gladys,
    logger: console,
    monotonic: clock.monotonic,
    timers: clock.timers,
    budget: 5,
  });
  p.start();
  for (let i = 0; i < 10; i += 1) {
    p.push(`f${i}`, { state: i });
  }
  await clock.advance(1000);
  assert.equal(sent.length, 5, 'the budget');
  await clock.advance(30_000);
  assert.equal(sent.length, 5, 'still within the minute');
  await clock.advance(31_000);
  assert.equal(sent.length, 10);
  // A measurement: at most one per measurementInterval (once the minute is over).
  await clock.advance(61_000);
  p.push('m', { state: 1 }, { throttle: true });
  await clock.advance(1000);
  p.push('m', { state: 2 }, { throttle: true });
  await clock.advance(1000);
  assert.equal(sent.filter((s) => s.device_feature_external_id === 'm').length, 1);
  await clock.advance(TIMINGS.measurementInterval);
  assert.equal(sent.filter((s) => s.device_feature_external_id === 'm').length, 2);
  p.stop();
  assert.equal(clock.pending, 0);
});

test('publisher: a failed send keeps the values, waits, warns once', async () => {
  const clock = testClock();
  let fail = true;
  const sent = [];
  const warnings = [];
  let calls = 0;
  const gladys = {
    publishChangedStates: async (batch) => {
      calls += 1;
      if (fail) {
        throw new Error('503');
      }
      sent.push(...batch);
      return { count: batch.length };
    },
  };
  const p = new StatePublisher({
    gladys,
    logger: { warn: (m) => warnings.push(m) },
    monotonic: clock.monotonic,
    timers: clock.timers,
    budget: 100,
  });
  p.start();
  p.push('a', { state: 1 });
  p.push('b', { state: 1 });
  await clock.advance(1000);
  p.push('a', { state: 2 });
  // Gladys down for 20 s: tries spaced 5 s, 10 s..., one warning.
  await clock.advance(20_000);
  assert.ok(warnings.length === 1, `${warnings.length} warnings`);
  assert.ok(calls <= 4, `${calls} tries in 21 s: spaced 5 s, 10 s, 20 s`);
  fail = false;
  await clock.advance(30_000);
  assert.deepEqual(
    sent.map((s) => [s.device_feature_external_id, s.state]).sort(),
    [
      ['a', 2],
      ['b', 1],
    ],
    'every value kept, the newer one wins',
  );
  p.stop();
});

test('publisher: a value arriving during a send that fails is not overwritten', async () => {
  const clock = testClock();
  const sent = [];
  const p = new StatePublisher({
    gladys: {
      publishChangedStates: async (batch) => {
        if (sent.length === 0) {
          p.push('a', { state: 2 });
          sent.push('failed');
          throw new Error('503');
        }
        sent.push(batch[0].state);
      },
    },
    logger: { warn: () => {} },
    monotonic: clock.monotonic,
    timers: clock.timers,
  });
  p.start();
  p.push('a', { state: 1 });
  await clock.advance(10_000);
  p.stop();
  assert.deepEqual(sent, ['failed', 2]);
});

test('publisher: a value dropped during a send that fails does not come back', async () => {
  const clock = testClock();
  const sent = [];
  let p;
  let fail = true;
  const gladys = {
    publishChangedStates: async (batch) => {
      if (fail) {
        fail = false;
        assert.equal(p.drop('a'), true, 'being sent: Gladys may not have it');
        throw new Error('503');
      }
      sent.push(...batch.map((s) => s.device_feature_external_id));
    },
  };
  p = new StatePublisher({
    gladys,
    logger: { warn: () => {} },
    monotonic: clock.monotonic,
    timers: clock.timers,
  });
  p.start();
  p.push('a', { state: 1 });
  p.push('b', { state: 1 });
  await clock.advance(20_000);
  p.stop();
  assert.deepEqual(sent, ['b']);
  assert.equal(p.drop('b'), false, 'already there');
});

test('publishOnce: not connected, nothing is left in mqtt.js to leave later', async () => {
  const { connect } = fakeConnector();
  const client = connect({}, {});
  assert.deepEqual(await publishOnce(client, 'AC/set/Power', 'On').done, { lost: false });
  assert.equal(client.published.length, 0);
  // Said to be connected, but not written at once: taken back.
  client.connected = true;
  client.publish = () => {
    client.lastId = 7;
  };
  assert.deepEqual(await publishOnce(client, 'AC/set/Power', 'On').done, { lost: false });
  assert.deepEqual(client.removed, [7]);
});

test('memory: bounded, never a secret, unknown keys dropped, a salt always', () => {
  const now = Date.UTC(2026, 0, 1);
  const empty = normalizeMemory(null, now);
  assert.match(empty.salt, /^[0-9a-f]{32}$/);
  assert.notEqual(normalizeMemory(null, now).salt, empty.salt);
  assert.deepEqual(serializeMemory(empty), {
    salt: empty.salt,
    refused: null,
    pause: { failures: 0, until: 0 },
  });
  const raw = {
    salt: SALT,
    refused: [1, 255],
    pause: { failures: 3, until: now + 365 * 86400_000 },
    password: 'x',
  };
  const m = normalizeMemory(raw, now);
  assert.equal(m.salt, SALT);
  assert.deepEqual(Object.keys(serializeMemory(m)), ['salt', 'refused', 'pause']);
  assert.deepEqual(m.refused, [1, 255]);
  assert.equal(m.pause.until, now + TIMINGS.unansweredRetry.at(-1), 'capped');
  assert.equal(
    normalizeMemory({ ...raw, pause: { failures: 2, until: now - 1 } }, now).pause.until,
    0,
  );
  for (const refused of [[1], [1, 256], [1, '2'], 'ab', [1, 2, 3]]) {
    assert.equal(normalizeMemory({ ...raw, refused }, now).refused, null);
  }
  assert.equal(normalizeMemory({ ...raw, salt: 'short' }, now).refused, null, 'another salt');
  const proto = JSON.parse(`{"__proto__":{"salt":"${SALT}"}}`);
  assert.notEqual(normalizeMemory(proto, now).salt, SALT, 'no prototype pollution');
  assert.equal(unansweredWait(1), 15 * 60_000);
  assert.equal(unansweredWait(99), 24 * 3600_000);
});

test('file store: 0600, atomic, a broken, truncated or huge file is read as nothing', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'mhi-store-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'state.json');
  const store = fileStore(path);
  assert.equal(await store.load(), null);
  await store.save({ salt: SALT });
  assert.deepEqual(await store.load(), { salt: SALT });
  assert.equal((await stat(path)).mode & 0o777, 0o600);
  await writeFile(path, '{"salt":"0011');
  assert.equal(await store.load(), null, 'truncated');
  await writeFile(path, 'x'.repeat(1024 * 1024 + 1));
  let reads = 0;
  const counting = { ...fsPromises, readFile: (...a) => ((reads += 1), readFile(...a)) };
  assert.equal(await fileStore(path, counting).load(), null);
  assert.equal(reads, 0, 'over 1 MB: never read');
  // Two saves at once: the last one wins, whole.
  await Promise.all([store.save({ n: 1 }), store.save({ n: 2 })]);
  assert.deepEqual(await store.load(), { n: 2 });
});

test('file store: unreadable is not empty (EACCES, EIO, EISDIR reject)', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'mhi-store-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'state.json');
  await writeFile(path, '{}');
  for (const code of ['EACCES', 'EIO']) {
    const fail = async () => {
      throw Object.assign(new Error(code), { code });
    };
    await assert.rejects(fileStore(path, { ...fsPromises, stat: fail }).load(), { code });
    await assert.rejects(fileStore(path, { ...fsPromises, readFile: fail }).load(), { code });
  }
  await assert.rejects(fileStore(dir).load(), { code: 'EISDIR' });
});

test('age: seconds, minutes, hours', () => {
  assert.equal(age(5000), '5 s');
  assert.equal(age(15 * 60_000), '15 min');
  assert.equal(age(3600_000), '1 h');
  assert.equal(age(24 * 3600_000), '24 h');
});
