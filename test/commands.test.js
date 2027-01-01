// -----------------------------------------------------------------------------
// The commands, against a simulated board (test/helpers/app.js simulateBoard):
// what leaves, once, and what is answered to Gladys.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TIMINGS } from '../src/constants.js';
import {
  CONFIG,
  F,
  MINUTE,
  SECOND,
  VALUES,
  command,
  createdDevice,
  deliver,
  saltedStore,
  sentCommands,
  settle,
  setup,
  simulateBoard,
  statesOf,
} from './helpers/app.js';

const SET = 'MHI-AC-Ctrl/set';
const OFF = [`${SET}/Power Off`, `${SET}/Mode Off`];
const reason = (ack) => JSON.stringify(ack.error ?? ack);
const READ_ONLY = { ...CONFIG, allow_commands: false };

/** An app whose board is read, and the simulated board behind the broker. */
async function running({ config, board = {}, ...more } = {}) {
  const context = await setup({ ...(config ? { config } : {}), ...more });
  context.board = simulateBoard(context.mqtt, board);
  deliver(context.mqtt.last, { ...VALUES, ...board.state });
  await context.clock.advance(5 * SECOND);
  return context;
}

test('each command: one message, not retained, confirmed by the state published back', async () => {
  const c = await running();
  for (const [key, value, message, shown] of [
    ['mode', 1, 'Mode Cool', 1],
    ['target-temperature', 23, 'Tsetpoint 23.0', 23],
    ['target-temperature', 24.5, 'Tsetpoint 24.5', 25],
    ['fan-speed', 5, 'Fan 4', 5],
    ['swing-vertical', 1, 'Vanes Swing', 1],
  ]) {
    const before = c.mqtt.last.published.length;
    const ack = await command(c, key, value);
    assert.equal(ack.success, true, `${key}: ${reason(ack)}`);
    const sent = c.mqtt.last.published.slice(before);
    assert.equal(sent.length, 1);
    assert.equal(`${sent[0].topic} ${sent[0].payload}`, `${SET}/${message}`);
    assert.equal(sent[0].qos, 1);
    assert.equal(sent[0].retain, false);
    await c.clock.advance(2 * SECOND);
    assert.equal(c.gladys.fake.lastState(F(key)), shown, 'the state comes from the board');
  }
});

test('on, then off: off goes both ways', async () => {
  const c = await running({ board: { state: { Power: 'Off' } } });
  assert.equal((await command(c, 'binary', 1)).success, true);
  assert.equal((await command(c, 'binary', 0)).success, true);
  assert.deepEqual(sentCommands(c.mqtt), [`${SET}/Power On`, ...OFF]);
  assert.equal(c.board.state.Power, 'Off');
});

test('a firmware that turns on by the mode: off works, on asks for the last mode', async () => {
  const c = await running({ board: { modePower: true } });
  assert.equal((await command(c, 'binary', 0)).success, true);
  assert.equal(c.board.state.Power, 'Off');
  assert.equal((await command(c, 'binary', 1)).success, true);
  assert.equal(c.board.state.Mode, 'Heat');
  assert.deepEqual(sentCommands(c.mqtt), [...OFF, `${SET}/Mode Heat`]);
});

test('...and with no mode known, on is refused, off is not', async () => {
  const c = await running({ board: { modePower: true, state: { Power: 'Off', Mode: 'Off' } } });
  const ack = await command(c, 'binary', 1);
  assert.match(reason(ack), /choose a mode. Not sent/);
  assert.deepEqual(sentCommands(c.mqtt), []);
  assert.equal((await command(c, 'binary', 0)).success, true, 'already off, sent all the same');
  assert.deepEqual(sentCommands(c.mqtt), OFF);
});

test('without the option: everything refused and unsent, except off', async () => {
  const c = await running({ config: READ_ONLY });
  for (const [key, value] of [
    ['binary', 1],
    ['mode', 2],
    ['target-temperature', 20],
    ['fan-speed', 0],
    ['swing-vertical', 1],
    ['binary', null],
    ['binary', false],
  ]) {
    const ack = await command(c, key, value);
    assert.equal(ack.success, false);
    assert.match(reason(ack), /Allow the commands.*Not sent/);
  }
  assert.deepEqual(sentCommands(c.mqtt), []);
  assert.equal((await command(c, 'binary', 0)).success, true);
  assert.deepEqual(sentCommands(c.mqtt), OFF);
});

test('the option turned off applies at once', async () => {
  const c = await running();
  const saved = c.gladys.fake.configUpdated(READ_ONLY);
  const ack = await command(c, 'mode', 1);
  await saved;
  assert.equal(ack.success, false);
  assert.deepEqual(sentCommands(c.mqtt), []);
});

test('a setpoint outside 18 to 30 °C never leaves', async () => {
  const c = await running();
  for (const value of [17, 17.9, 30.1, 35, 0, -3, NaN, '', 'x']) {
    const ack = await command(c, 'target-temperature', value);
    assert.equal(ack.success, false, String(value));
    assert.match(reason(ack), /not sent/i);
  }
  assert.deepEqual(sentCommands(c.mqtt), []);
});

test('no state published back: "sent, without confirmation", in time, and never sent again', async () => {
  const c = await running();
  c.board.mute = true;
  for (const [key, value] of [
    ['mode', 1],
    ['binary', 0],
  ]) {
    const ack = await command(c, key, value);
    assert.equal(ack.success, false);
    assert.match(reason(ack), /Sent, without confirmation/);
    assert.ok(ack.after <= TIMINGS.commandAnswerBy + 200, `${ack.after} ms`);
  }
  const sent = sentCommands(c.mqtt);
  c.mqtt.last.close();
  c.mqtt.last.open();
  deliver(c.mqtt.last, VALUES, { retain: true });
  deliver(c.mqtt.last);
  await c.clock.advance(10 * MINUTE);
  assert.deepEqual(sentCommands(c.mqtt), sent);
  assert.equal(c.gladys.fake.lastState(F('mode')), 2, 'what the board says, not what was asked');
});

test('a value equal to the one before the command is no confirmation', async () => {
  const c = await running();
  c.board.mute = true;
  const pending = await command(c, 'mode', 1, { advance: false });
  deliver(c.mqtt.last, { Mode: 'Heat' });
  deliver(c.mqtt.last, { Mode: 'Cool' }, { retain: true });
  await settle();
  assert.equal(pending.get(), undefined);
  deliver(c.mqtt.last, { Mode: 'Cool' });
  await pending.done;
  assert.equal(pending.get().success, true);
});

test('already in the state asked: sent, and the broker having it is enough', async () => {
  const c = await running();
  const ack = await command(c, 'mode', 2);
  assert.equal(ack.success, true);
  assert.deepEqual(sentCommands(c.mqtt), [`${SET}/Mode Heat`]);
});

test('"already so" is not trusted just after an unconfirmed opposite command', async () => {
  const c = await running({ board: { state: { Power: 'Off' } } });
  c.board.mute = true;
  assert.equal((await command(c, 'binary', 1)).success, false);
  const ack = await command(c, 'binary', 0);
  assert.equal(ack.success, false, 'the unit may be starting');
  assert.match(reason(ack), /without confirmation/);
  await c.clock.advance(TIMINGS.commandEcho);
});

test('"already so" needs a current value: a retained one proves nothing', async () => {
  const c = await setup();
  const board = simulateBoard(c.mqtt);
  board.mute = true;
  deliver(c.mqtt.last, VALUES, { retain: true });
  await c.clock.advance(5 * SECOND);
  const ack = await command(c, 'mode', 2);
  assert.equal(ack.success, false);
  assert.match(reason(ack), /without confirmation/);
});

test('the acknowledgement of another message is not the one of this command', async () => {
  const c = await running();
  c.mqtt.broker.puback = 'none';
  c.board.mute = true;
  const pending = await command(c, 'mode', 2, { advance: false });
  c.mqtt.last.emit('packetreceive', { cmd: 'puback', messageId: 999, reasonCode: 0 });
  await settle();
  assert.equal(pending.get(), undefined);
  await c.clock.advance(4 * SECOND);
  await pending.done;
  assert.equal(pending.get().success, false);
});

test('the board answers "invalid parameter": said', async () => {
  const c = await running();
  c.mqtt.broker.onCommand = (topic, payload, client) =>
    queueMicrotask(() => client.deliver('MHI-AC-Ctrl/cmd_received', 'invalid parameter'));
  const ack = await command(c, 'fan-speed', 5);
  assert.match(reason(ack), /board answered .{1,2}invalid parameter/);
});

test('nobody listens (MQTT 5 code 16), or the broker refuses the topic: not applied, at once', async () => {
  const c = await running();
  c.mqtt.broker.onCommand = undefined;
  c.mqtt.broker.puback = 16;
  for (const value of [1, 0]) {
    const ack = await command(c, 'binary', value);
    assert.equal(ack.success, false);
    assert.match(reason(ack), /does not listen.*not applied/);
    assert.ok(ack.after < SECOND);
  }
  c.mqtt.broker.puback = 135;
  assert.match(reason(await command(c, 'mode', 2)), /code 135.*not applied/);
});

test('a board offline or never heard: nothing leaves, but off does', async () => {
  const c = await running();
  deliver(c.mqtt.last, { connected: '0' });
  assert.match(reason(await command(c, 'mode', 1)), /offline: not sent/);
  assert.deepEqual(sentCommands(c.mqtt), []);
  // The Last Will may be late: the off leaves, and the board answers.
  assert.equal((await command(c, 'binary', 0)).success, true);
  const d = await setup();
  assert.match(reason(await command(d, 'mode', 1)), /Nothing received.*not sent/);
  await command(d, 'binary', 0);
  assert.deepEqual(sentCommands(d.mqtt), OFF);
});

test('the connection lost during a command: said, taken out of mqtt.js, never sent again', async () => {
  const c = await running();
  c.mqtt.broker.puback = 'none';
  c.board.mute = true;
  const pending = await command(c, 'mode', 1, { advance: false });
  c.mqtt.last.close();
  await pending.done;
  assert.match(reason(pending.get()), /maybe sent, without confirmation/);
  assert.deepEqual(c.mqtt.last.removed, [1]);
  c.mqtt.last.open();
  await c.clock.advance(MINUTE);
  assert.equal(sentCommands(c.mqtt).length, 1);
});

test('no acknowledgement in time: taken out of mqtt.js too', async () => {
  const c = await running();
  c.mqtt.broker.puback = 'none';
  c.board.mute = true;
  await command(c, 'mode', 1);
  assert.deepEqual(c.mqtt.last.removed, [1]);
});

test('broker down: on is refused at once and not kept; off connects now and leaves', async () => {
  const c = await running();
  c.mqtt.last.close();
  await settle();
  const on = await command(c, 'binary', 1);
  assert.match(reason(on), /not reached: not sent/);
  assert.ok(on.after < SECOND);
  const pending = await command(c, 'binary', 0, { advance: false });
  assert.equal(c.mqtt.clients.length, 2, 'a connection now, not at the next planned try');
  await c.clock.advance(SECOND);
  c.mqtt.last.open();
  await pending.done;
  assert.equal(pending.get().success, true);
  assert.deepEqual(sentCommands(c.mqtt), OFF);
  const [client] = c.mqtt.clients.slice(-1);
  assert.ok(client.subscriptions.length > 0, 'subscribed before the off left');
});

test('broker still down: off says "not sent" within 3.5 s, and does not leave later', async () => {
  const c = await running();
  c.mqtt.last.close();
  await settle();
  const ack = await command(c, 'binary', 0);
  assert.match(reason(ack), /not reached: not sent/);
  assert.ok(ack.after <= TIMINGS.commandAnswerBy);
  c.mqtt.last.open();
  await c.clock.advance(MINUTE);
  assert.deepEqual(sentCommands(c.mqtt), []);
});

test('off during the pause of unanswered connections: one try, then the pause again', async () => {
  const until10 = Date.parse('2026-03-01T12:10:00Z');
  const store = saltedStore({ pause: { failures: 1, until: until10 } });
  const c = await setup({ store, open: false });
  assert.equal(c.mqtt.clients.length, 0);
  const pending = await command(c, 'binary', 0, { advance: false });
  assert.equal(c.mqtt.clients.length, 1);
  c.mqtt.last.options.onOpen();
  c.mqtt.last.close();
  await c.clock.advance(4 * SECOND);
  await pending.done;
  assert.match(reason(pending.get()), /not sent/);
  assert.equal(store.data.pause.failures, 2);
  await c.clock.advance(50 * MINUTE);
  assert.equal(c.mqtt.clients.length, 1);
});

test('refused credentials: off does not send them again, and says why', async () => {
  const c = await setup({ open: false });
  c.mqtt.last.refuse(5);
  await settle();
  assert.match(reason(await command(c, 'binary', 0)), /refused the credentials.*not sent/);
  assert.equal(c.mqtt.clients.length, 1);
});

test('off does not wait for a slow /data', async () => {
  const store = saltedStore();
  store.load = () => new Promise(() => {});
  const c = await setup({ store, wait: false });
  assert.equal(c.mqtt.clients.length, 0);
  simulateBoard(c.mqtt);
  const pending = await command(c, 'binary', 0, { advance: false });
  assert.equal(c.mqtt.clients.length, 1);
  c.mqtt.last.open();
  await pending.done;
  assert.equal(pending.get().success, true);
  await c.clock.advance(MINUTE);
  assert.equal(c.mqtt.clients.length, 1, 'the start then keeps this connection');
});

test('a scene with every setting on five units: all set', async () => {
  const bases = ['A', 'B', 'C', 'D', 'E'];
  const devices = bases.map((base) => createdDevice({ base }));
  const c = await setup({ config: { ...CONFIG, topics: bases.join() }, devices });
  const handlers = bases.map((base) => {
    simulateBoard(c.mqtt, { base });
    return c.mqtt.broker.onCommand;
  });
  c.mqtt.broker.onCommand = (...args) => handlers.forEach((handle) => handle(...args));
  for (const base of bases) deliver(c.mqtt.last, VALUES, { base });
  await c.clock.advance(5 * SECOND);
  const acks = await Promise.all(
    bases.flatMap((base) =>
      [
        ['mode', 1],
        ['target-temperature', 25],
        ['fan-speed', 0],
      ].map(async ([key, value]) => {
        const pending = await command(c, key, value, { base, advance: false });
        await pending.done;
        return pending.get();
      }),
    ),
  );
  assert.equal(acks.length, 15);
  assert.ok(acks.every((ack) => ack.success));
});

test('a newer command of the same setting: the older one says it was replaced', async () => {
  const c = await running();
  c.board.mute = true;
  const older = await command(c, 'target-temperature', 25, { advance: false });
  c.board.mute = false;
  const newer = await command(c, 'target-temperature', 26);
  await older.done;
  assert.match(reason(older.get()), /replaced by a newer/);
  assert.equal(newer.success, true);
});

test('a prefix no longer configured, or a read-only feature: not sent', async () => {
  const c = await running();
  assert.match(reason(await command(c, 'indoor-temperature', 20)), /read only/);
  await c.gladys.fake.configUpdated({ ...CONFIG, topics: 'Other' });
  await settle();
  c.mqtt.last.open();
  assert.match(reason(await command(c, 'binary', 0)), /no longer in the configuration/);
  assert.deepEqual(sentCommands(c.mqtt), []);
});

test('an off waiting for the broker gives way to a newer on that left', async () => {
  const c = await running();
  c.mqtt.last.close();
  await settle();
  const off = await command(c, 'binary', 0, { advance: false });
  const unit = c.app.units.get('MHI-AC-Ctrl');
  unit.sent.set('binary', { value: 1, at: c.clock.monotonic(), confirmed: false });
  c.mqtt.last.open();
  await off.done;
  assert.match(reason(off.get()), /newer command: not sent/);
  assert.deepEqual(sentCommands(c.mqtt), []);
});

test('the states of a command reach Gladys undated: scenes see them', async () => {
  const c = await running();
  await command(c, 'binary', 0);
  await c.clock.advance(2 * SECOND);
  const state = statesOf(c.gladys, F('binary')).at(-1);
  assert.equal(state.state, 0);
  assert.equal(state.created_at, undefined);
});
