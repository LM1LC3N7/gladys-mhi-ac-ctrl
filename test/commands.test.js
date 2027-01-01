// -----------------------------------------------------------------------------
// The commands, against a simulated board (test/helpers/app.js simulateBoard):
// what leaves, once, and what is answered to Gladys.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LIMITS, TIMINGS } from '../src/constants.js';
import {
  CONFIG,
  F,
  MINUTE,
  SECOND,
  VALUES,
  callNow,
  command,
  createdDevice,
  deliver,
  saltedStore,
  sentCommands,
  settle,
  setup,
  simulateBoard,
  statesOf,
  statusText,
  within,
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

test('no state published back: "sent, not confirmed yet", in time, and never sent again', async () => {
  const c = await running();
  c.board.mute = true;
  for (const [key, value] of [
    ['mode', 1],
    ['fan-speed', 5],
  ]) {
    const ack = await command(c, key, value);
    assert.equal(ack.success, false);
    assert.match(reason(ack), /Sent, not confirmed yet/);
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

test('already in the state asked: the "o.k." of the board is a success, not the broker alone', async () => {
  const c = await running({ board: { state: { Power: 'Off' } } });
  assert.equal((await command(c, 'mode', 2)).success, true);
  assert.equal((await command(c, 'binary', 0)).success, true);
  assert.deepEqual(sentCommands(c.mqtt), [`${SET}/Mode Heat`, ...OFF]);
  // A board without Wi-Fi, its Last Will not out yet: the broker takes the
  // message, the board never sees it. A setpoint is never answered.
  c.board.mute = true;
  for (const [key, value] of [
    ['mode', 2],
    ['target-temperature', 21],
    ['binary', 0],
  ]) {
    const ack = await command(c, key, value);
    assert.equal(ack.success, false, key);
    assert.match(reason(ack), /Sent, not confirmed yet/);
  }
});

test('the reply to an earlier message is not the one of this command', async () => {
  const c = await running({ board: { state: { Power: 'Off' } } });
  // The "invalid parameter" of `Mode Off` arrives after the off succeeded.
  const late = [];
  c.mqtt.broker.onCommand = (topic, payload, client) =>
    topic.endsWith('/Power')
      ? queueMicrotask(() => client.deliver('MHI-AC-Ctrl/cmd_received', 'o.k.'))
      : late.push(() => client.deliver('MHI-AC-Ctrl/cmd_received', 'invalid parameter'));
  assert.equal((await command(c, 'binary', 0)).success, true);
  const pending = await command(c, 'fan-speed', 5, { advance: false });
  late[0]();
  await c.clock.advance(4 * SECOND);
  await pending.done;
  assert.match(reason(pending.get()), /not confirmed yet/);
});

test('a retained reply is no reply', async () => {
  const c = await running();
  c.board.mute = true;
  const pending = await command(c, 'mode', 2, { advance: false });
  deliver(c.mqtt.last, { cmd_received: 'o.k.' }, { retain: true });
  await c.clock.advance(4 * SECOND);
  await pending.done;
  assert.equal(pending.get().success, false);
});

test('off with the real replies ("o.k." then an error): "not confirmed yet", then seen off', async () => {
  const c = await running();
  c.board.slow = true;
  const ack = await command(c, 'binary', 0);
  assert.match(reason(ack), /not confirmed yet/);
  assert.doesNotMatch(reason(ack), /invalid parameter|comes back/);
  assert.match(statusText(c.gladys), /^OFF NOT CONFIRMED: MHI-AC-Ctrl.*Connected: 1 of 1/);
  deliver(c.mqtt.last, { Power: 'Off' });
  await settle();
  assert.match(statusText(c.gladys), /^Connected: 1 of 1/);
});

test('"already so" is not trusted just after an unconfirmed opposite command', async () => {
  const c = await running({ board: { state: { Power: 'Off' } } });
  c.board.mute = true;
  assert.equal((await command(c, 'binary', 1)).success, false);
  const ack = await command(c, 'binary', 0);
  assert.equal(ack.success, false, 'the unit may be starting');
  assert.match(reason(ack), /not confirmed yet/);
});

test('...nor after an unconfirmed mode, which turns some firmwares on', async () => {
  const c = await running({ board: { modePower: true, state: { Power: 'Off', Mode: 'Off' } } });
  c.board.slow = true;
  assert.equal((await command(c, 'mode', 2)).success, false);
  assert.equal((await command(c, 'binary', 0)).success, false, 'the unit may be starting');
});

test('"already so" needs a current value: a retained one proves nothing', async () => {
  const c = await setup();
  const board = simulateBoard(c.mqtt);
  board.mute = true;
  deliver(c.mqtt.last, VALUES, { retain: true });
  await c.clock.advance(5 * SECOND);
  board.mute = false;
  const ack = await command(c, 'mode', 2);
  assert.equal(ack.success, false);
  assert.match(reason(ack), /not confirmed yet/);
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
  assert.match(reason(pending.get()), /did not acknowledge/);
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
  assert.match(reason(pending.get()), /maybe sent, not confirmed/);
  assert.deepEqual(c.mqtt.last.removed, [1]);
  c.mqtt.last.open();
  await c.clock.advance(MINUTE);
  assert.equal(sentCommands(c.mqtt).length, 1);
});

test('no acknowledgement in time: the connection is dropped, another one made, nothing sent again', async () => {
  const c = await running();
  const [first] = c.mqtt.clients;
  c.mqtt.broker.puback = 'none';
  c.board.mute = true;
  const ack = await command(c, 'mode', 1);
  assert.match(reason(ack), /did not acknowledge.*not confirmed.*closed/);
  assert.deepEqual(first.removed, [1]);
  assert.ok(first.ended);
  assert.equal(c.mqtt.clients.length, 2);
  assert.match(statusText(c.gladys), /lost/);
  c.mqtt.last.open();
  await c.clock.advance(MINUTE);
  assert.equal(sentCommands(c.mqtt).length, 1);
});

test('a broker that does not answer a ping: the command does not leave at all', async () => {
  const c = await running();
  const [first] = c.mqtt.clients;
  c.mqtt.broker.ping = 'none';
  const ack = await command(c, 'binary', 1);
  assert.match(reason(ack), /does not answer any more: not sent/);
  assert.ok(ack.after <= TIMINGS.brokerAnswer + 100, `${ack.after} ms`);
  assert.ok(first.ended, 'another connection');
  assert.equal(c.mqtt.clients.length, 2);
  assert.deepEqual(sentCommands(c.mqtt), []);
});

test('an off asked for while an older command waits for the ping: the older one never leaves', async () => {
  const c = await running();
  const on = callNow(c, 'mode', 1).catch((err) => err.message);
  const off = callNow(c, 'binary', 0);
  assert.match(await within(on), /newer command: not sent/);
  await within(off);
  assert.deepEqual(sentCommands(c.mqtt), OFF);
});

test('the option turned off while a command waits for the ping: not sent', async () => {
  const c = await running();
  const on = callNow(c, 'mode', 1).catch((err) => err.message);
  c.app.config = { ...c.app.config, allowCommands: false };
  assert.match(await within(on), /disabled/);
  assert.deepEqual(sentCommands(c.mqtt), []);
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

/** The broker refuses the connection: each new client fails at once until `up()`. */
function brokerDown(c) {
  const connect = c.app.connect;
  const from = c.mqtt.clients.length;
  c.app.connect = (...args) => {
    const client = connect(...args);
    queueMicrotask(() => {
      if (!client.ended) {
        client.emit('error', Object.assign(new Error('x'), { code: 'ECONNREFUSED' }));
        client.close();
      }
    });
    return client;
  };
  c.mqtt.last.close();
  return {
    tries: () => c.mqtt.clients.length - from,
    /** From now on, a new connection is accepted at once. */
    up: () => {
      c.app.connect = (...args) => {
        const client = connect(...args);
        queueMicrotask(() => !client.ended && client.open());
        return client;
      };
    },
  };
}

test('off, the broker back 1 s after the click: tried again every 250 ms, it leaves', async () => {
  const c = await running();
  const broker = brokerDown(c);
  await settle();
  const pending = await command(c, 'binary', 0, { advance: false });
  await c.clock.advance(SECOND);
  assert.ok(broker.tries() >= 4 && broker.tries() <= 6, `${broker.tries()} tries in 1 s`);
  broker.up();
  await c.clock.advance(300);
  await pending.done;
  assert.equal(pending.get().success, true, reason(pending.get()));
  assert.deepEqual(sentCommands(c.mqtt), OFF);
  assert.match(statusText(c.gladys), /^(?!OFF)/);
});

test('off: its quick failed tries do not slow down the usual pace afterwards', async () => {
  const c = await running();
  const broker = brokerDown(c);
  await settle();
  await command(c, 'binary', 0);
  assert.ok(broker.tries() > 3);
  assert.equal(c.mqtt.last.options.reconnectPeriod, TIMINGS.reconnectPeriod);
  assert.equal(c.app.failedAttempts, 0);
});

test('off connected at 2.4 s: its answer is still waited for until 3.5 s', async () => {
  const c = await running();
  c.board.slow = true;
  c.mqtt.last.close();
  const pending = await command(c, 'binary', 0, { advance: false });
  await c.clock.advance(900);
  await c.clock.advance(1500);
  c.mqtt.last.open();
  await c.clock.advance(1000);
  assert.equal(pending.get(), undefined, 'not answered at 3.4 s');
  deliver(c.mqtt.last, { Power: 'Off' });
  await pending.done;
  assert.equal(pending.get().success, true);
});

test('off on a dead connection: after 1 s, published again on a new one', async () => {
  const c = await running();
  const [dead] = c.mqtt.clients;
  const obey = c.mqtt.broker.onCommand;
  c.mqtt.broker.puback = 'none';
  c.mqtt.broker.onCommand = undefined;
  const pending = await command(c, 'binary', 0, { advance: false });
  await c.clock.advance(1100);
  assert.ok(dead.ended);
  assert.equal(c.mqtt.clients.length, 2);
  c.mqtt.broker.puback = 0;
  c.mqtt.broker.onCommand = obey;
  c.mqtt.last.open();
  await pending.done;
  assert.equal(pending.get().success, true, reason(pending.get()));
  assert.deepEqual(sentCommands(c.mqtt), [...OFF, ...OFF]);
});

test('off, the connection lost while sending: published again at once', async () => {
  const c = await running();
  c.mqtt.broker.puback = 'none';
  c.board.mute = true;
  const pending = await command(c, 'binary', 0, { advance: false });
  c.mqtt.last.close();
  await settle();
  c.mqtt.broker.puback = 0;
  c.board.mute = false;
  // The state the unit had is published again: the first off never arrived.
  c.board.state.Power = 'On';
  c.mqtt.last.open();
  await pending.done;
  assert.equal(pending.get().success, true, reason(pending.get()));
});

test('a broker that closes at each off: three publications, then the kept one', async () => {
  const c = await running();
  c.mqtt.broker.puback = 'none';
  c.mqtt.broker.onCommand = (topic, payload, client) =>
    topic.endsWith('/Mode') && queueMicrotask(() => client.close());
  const connect = c.app.connect;
  c.app.connect = (...args) => {
    const client = connect(...args);
    queueMicrotask(() => !client.ended && client.open());
    return client;
  };
  const pending = await command(c, 'binary', 0, { advance: false });
  await c.clock.advance(4 * SECOND);
  await pending.done;
  assert.equal(pending.get().success, false);
  assert.equal(c.mqtt.clients.filter((client) => client.published.length > 0).length, 4);
  await c.clock.advance(MINUTE);
  assert.equal(sentCommands(c.mqtt).length, 8);
});

test('off while a connection attempt is stuck: replaced after 1 s, once', async () => {
  const c = await running();
  c.mqtt.last.close();
  await settle();
  const pending = await command(c, 'binary', 0, { advance: false });
  const stuck = c.mqtt.last;
  assert.equal(c.mqtt.clients.length, 2);
  await c.clock.advance(900);
  assert.equal(stuck.ended, false);
  await c.clock.advance(200);
  assert.ok(stuck.ended);
  assert.equal(c.mqtt.clients.length, 3);
  await c.clock.advance(1200);
  assert.equal(c.mqtt.clients.length, 3, 'a slow broker is given the time it needs');
  c.mqtt.last.open();
  await pending.done;
  assert.equal(pending.get().success, true);
});

test('broker still down: off is not sent, said in the status, then leaves ONCE when it is back', async () => {
  const c = await running();
  const broker = brokerDown(c);
  await settle();
  const ack = await command(c, 'binary', 0);
  assert.match(reason(ack), /not reached: not sent.*once more if the connection comes back/);
  assert.ok(ack.after <= TIMINGS.commandAnswerBy + 100, `${ack.after} ms`);
  assert.match(statusText(c.gladys), /^OFF NOT SENT to: MHI-AC-Ctrl. One new try.*2 min/);
  assert.match(c.gladys.fake.connectionStatus.message.fr, /^ARRÊT NON ENVOYÉ à : MHI-AC-Ctrl/);
  await c.clock.advance(MINUTE);
  c.board.mute = true;
  broker.up();
  await c.clock.advance(3 * SECOND);
  assert.deepEqual(sentCommands(c.mqtt), OFF);
  await c.clock.advance(4 * SECOND);
  assert.match(statusText(c.gladys), /^OFF NOT CONFIRMED: MHI-AC-Ctrl/);
  // Another loss of the connection: not sent a second time.
  c.mqtt.last.close();
  c.mqtt.last.open();
  await c.clock.advance(10 * SECOND);
  assert.deepEqual(sentCommands(c.mqtt), OFF);
  deliver(c.mqtt.last, { Power: 'Off' });
  await settle();
  assert.doesNotMatch(statusText(c.gladys), /OFF/);
});

test('a kept off is given up after 2 minutes; the status still says it', async () => {
  const c = await running();
  const broker = brokerDown(c);
  await settle();
  await command(c, 'binary', 0);
  await c.clock.advance(2 * MINUTE);
  assert.match(statusText(c.gladys), /^OFF NOT SENT to: MHI-AC-Ctrl. Turn it off again/);
  broker.up();
  // The fake client does not connect again by itself, as mqtt.js does.
  c.mqtt.last.open();
  await c.clock.advance(5 * MINUTE);
  assert.ok(c.mqtt.last.connected);
  assert.deepEqual(sentCommands(c.mqtt), []);
  // The next command that succeeds erases it.
  deliver(c.mqtt.last, { ...VALUES, Power: 'On' });
  assert.equal((await command(c, 'fan-speed', 5)).success, true);
  assert.doesNotMatch(statusText(c.gladys), /OFF/);
});

test('a kept off is cancelled by any newer command, even one that does not leave', async () => {
  for (const [key, value] of [
    ['binary', 1],
    ['target-temperature', 23],
  ]) {
    const c = await running();
    const broker = brokerDown(c);
    await settle();
    await command(c, 'binary', 0);
    assert.match(reason(await command(c, key, value)), /not reached: not sent/);
    broker.up();
    c.mqtt.last.open();
    await c.clock.advance(MINUTE);
    assert.ok(c.mqtt.last.connected);
    assert.deepEqual(sentCommands(c.mqtt), [], key);
  }
});

test('a kept off is cancelled by a live Power, not by a retained one', async () => {
  for (const [retain, sent] of [
    [false, [...OFF]],
    [true, [...OFF, ...OFF]],
  ]) {
    const c = await running();
    c.board.mute = true;
    const ack = await command(c, 'binary', 0);
    assert.match(reason(ack), /not confirmed yet.*once more/);
    deliver(c.mqtt.last, { Power: 'On' }, { retain });
    c.mqtt.last.close();
    c.mqtt.last.open();
    await c.clock.advance(MINUTE);
    assert.deepEqual(sentCommands(c.mqtt), sent, `retained: ${retain}`);
  }
});

test('a kept off lives in memory only: nothing in /data, nothing after a restart', async () => {
  const c = await running();
  brokerDown(c);
  await settle();
  await command(c, 'binary', 0);
  assert.deepEqual(
    Object.keys(c.store.data).filter((key) => !['salt', 'refused', 'pause'].includes(key)),
    [],
  );
  c.app.stop();
  await c.clock.advance(6 * SECOND);
  assert.equal(c.clock.pending, 0, 'no timer left');
  const again = await setup({ store: c.store });
  deliver(again.mqtt.last, VALUES, { retain: true });
  deliver(again.mqtt.last, { connected: '1' });
  await again.clock.advance(3 * MINUTE);
  assert.deepEqual(sentCommands(again.mqtt), []);
  assert.doesNotMatch(statusText(again.gladys), /OFF/);
});

test('off taken by nobody: sent when the board connects, until it has subscribed', async () => {
  const c = await running();
  c.mqtt.broker.puback = 16;
  const obey = c.mqtt.broker.onCommand;
  c.mqtt.broker.onCommand = undefined;
  const ack = await command(c, 'binary', 0);
  assert.match(reason(ack), /does not listen.*once more/);
  await c.clock.advance(30 * SECOND);
  assert.equal(sentCommands(c.mqtt).length, 2, 'nothing while the board is away');
  deliver(c.mqtt.last, { connected: '1' });
  await c.clock.advance(120);
  c.mqtt.broker.puback = 0;
  c.mqtt.broker.onCommand = obey;
  await c.clock.advance(100);
  assert.equal(c.board.state.Power, 'Off');
  assert.doesNotMatch(statusText(c.gladys), /OFF/);
  const count = sentCommands(c.mqtt).length;
  assert.ok(count <= 10, `${count} messages`);
  await c.clock.advance(MINUTE);
  deliver(c.mqtt.last, { connected: '1' });
  await c.clock.advance(MINUTE);
  assert.equal(sentCommands(c.mqtt).length, count);
});

test('a board that connects but never subscribes: a bounded number of tries', async () => {
  const c = await running();
  c.mqtt.broker.puback = 16;
  c.mqtt.broker.onCommand = undefined;
  await command(c, 'binary', 0);
  deliver(c.mqtt.last, { connected: '1' });
  await c.clock.advance(MINUTE);
  assert.equal(sentCommands(c.mqtt).length, 2 * (1 + 1 + LIMITS.offBoardTries));
});

test('the broker starts again and the board is back after this integration: off succeeds', async () => {
  const c = await running();
  const obey = c.mqtt.broker.onCommand;
  c.mqtt.broker.puback = 16;
  c.mqtt.broker.onCommand = undefined;
  c.mqtt.last.close();
  const pending = await command(c, 'binary', 0, { advance: false });
  c.mqtt.last.open();
  await c.clock.advance(SECOND);
  assert.equal(pending.get(), undefined, 'the board may still come back');
  c.mqtt.broker.puback = 0;
  c.mqtt.broker.onCommand = obey;
  deliver(c.mqtt.last, { connected: '1' });
  await pending.done;
  assert.equal(pending.get().success, true, reason(pending.get()));
});

test('off refused by the broker (rights, credentials): said, not kept', async () => {
  const c = await running();
  c.mqtt.broker.onCommand = undefined;
  c.mqtt.broker.puback = 135;
  const ack = await command(c, 'binary', 0);
  assert.match(reason(ack), /code 135.*not applied/);
  assert.doesNotMatch(reason(ack), /once more/);
  assert.match(statusText(c.gladys), /^OFF NOT SENT.*Turn it off again/);
  c.mqtt.last.close();
  c.mqtt.last.open();
  await c.clock.advance(MINUTE);
  assert.equal(sentCommands(c.mqtt).length, 2);
});

test('the broker or the prefix changed while an off waits: it follows, or says why', async () => {
  for (const [config, expected] of [
    [{ ...CONFIG, broker_url: '192.168.1.21' }, true],
    [{ ...CONFIG, topics: 'Other' }, /no longer in the configuration/],
  ]) {
    const c = await running();
    c.mqtt.last.close();
    const pending = await command(c, 'binary', 0, { advance: false });
    await c.gladys.fake.configUpdated(config);
    await settle();
    c.mqtt.last.open();
    await c.clock.advance(4 * SECOND);
    await pending.done;
    if (expected === true) {
      assert.equal(pending.get().success, true, reason(pending.get()));
      assert.equal(c.mqtt.last.config.host, '192.168.1.21');
      assert.deepEqual(sentCommands(c.mqtt), OFF);
    } else {
      assert.match(reason(pending.get()), expected);
      assert.deepEqual(sentCommands(c.mqtt), []);
      assert.doesNotMatch(statusText(c.gladys), /OFF/);
    }
  }
});

test('with credentials, a broker that closes without a word: few tries, no pause', async () => {
  const c = await running();
  const connect = c.app.connect;
  c.app.connect = (...args) => {
    const client = connect(...args);
    queueMicrotask(() => {
      client.options.onOpen();
      client.close();
    });
    return client;
  };
  c.mqtt.last.close();
  const before = c.mqtt.clients.length;
  await command(c, 'binary', 0);
  const tries = c.mqtt.clients.length - before;
  assert.ok(tries >= 2 && tries <= 4, `${tries} tries`);
  assert.equal(c.store.data.pause?.failures ?? 0, 0);
});

test('the configuration not read yet: off says so, not "not complete"', async () => {
  let calls = 0;
  const c = await setup({
    getConfig: (original) => {
      calls += 1;
      return calls === 1 ? original() : Promise.reject(new Error('503'));
    },
  });
  assert.match(
    reason(await command(c, 'binary', 0)),
    /pas encore été lue dans Gladys : non envoyée/,
  );
});

test('a firmware that turns on by the mode, "on" right after an off: by the mode', async () => {
  const c = await running({ board: { modePower: true } });
  // `Power` Off is published before `Mode` Off: the "on" leaves in between.
  const obey = c.mqtt.broker.onCommand;
  c.mqtt.broker.onCommand = (topic, payload, client) => {
    const original = client.deliver.bind(client);
    obey(topic, payload, {
      deliver: (name, value) =>
        !(name.endsWith('/Mode') && value === 'Off') && original(name, value),
    });
  };
  assert.equal((await command(c, 'binary', 0)).success, true);
  assert.equal((await command(c, 'binary', 1)).success, true);
  assert.deepEqual(sentCommands(c.mqtt), [...OFF, `${SET}/Mode Heat`]);
});

test('the last mode is forgotten with the connection: "on" never starts an old one', async () => {
  const c = await running({ board: { modePower: true } });
  c.mqtt.last.close();
  await c.clock.advance(MINUTE);
  c.mqtt.last.open();
  deliver(c.mqtt.last, { Power: 'Off', Mode: 'Off' }, { retain: true });
  deliver(c.mqtt.last, { Troom: '20.50' });
  await c.clock.advance(5 * SECOND);
  assert.match(reason(await command(c, 'binary', 1)), /choose a mode. Not sent/);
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
  const ack = await command(c, 'binary', 0);
  assert.match(reason(ack), /refused the credentials.*not sent/);
  assert.ok(ack.after < SECOND, 'nothing to wait for');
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
  // The first connection takes the off without a word, then the on arrives.
  c.mqtt.broker.puback = 'none';
  c.board.mute = true;
  const off = await command(c, 'binary', 0, { advance: false });
  const on = await command(c, 'binary', 1, { advance: false });
  await off.done;
  assert.match(reason(off.get()), /replaced by a newer command/);
  await c.clock.advance(4 * SECOND);
  await on.done;
  c.mqtt.last.open();
  await c.clock.advance(MINUTE);
  assert.deepEqual(sentCommands(c.mqtt), [...OFF, `${SET}/Power On`]);
});

test('...and to a newer mode: not published again on the next connection', async () => {
  const c = await running();
  c.mqtt.broker.puback = 'none';
  c.board.mute = true;
  const off = await command(c, 'binary', 0, { advance: false });
  await command(c, 'mode', 1, { advance: false });
  await c.clock.advance(1100);
  c.mqtt.last.open();
  await off.done;
  assert.match(reason(off.get()), /replaced by a newer command/);
  await c.clock.advance(MINUTE);
  assert.deepEqual(sentCommands(c.mqtt), [...OFF, `${SET}/Mode Cool`]);
});

test('the states of a command reach Gladys undated: scenes see them', async () => {
  const c = await running();
  await command(c, 'binary', 0);
  await c.clock.advance(2 * SECOND);
  const state = statesOf(c.gladys, F('binary')).at(-1);
  assert.equal(state.state, 0);
  assert.equal(state.created_at, undefined);
});

test('the last mode may come from a retained value, once proven', async () => {
  const c = await setup();
  c.board = simulateBoard(c.mqtt, { modePower: true });
  deliver(c.mqtt.last, VALUES, { retain: true });
  deliver(c.mqtt.last, { Troom: '20.50' });
  await c.clock.advance(5 * SECOND);
  assert.equal((await command(c, 'binary', 0)).success, true);
  assert.equal((await command(c, 'binary', 1)).success, true);
  assert.equal(sentCommands(c.mqtt).at(-1), `${SET}/Mode Heat`);
});

test('the connection dropped for one command: the others are answered at once', async () => {
  const c = await running();
  c.mqtt.broker.puback = 'none';
  c.board.mute = true;
  const first = await command(c, 'mode', 1, { advance: false });
  await c.clock.advance(1000);
  const second = await command(c, 'fan-speed', 5, { advance: false });
  await c.clock.advance(2600);
  await first.done;
  await settle();
  assert.match(reason(first.get()), /did not acknowledge/);
  assert.match(reason(second.get()), /maybe sent, not confirmed/);
});

test('an off answered by the board, or cancelled in time, is not sent at the next connection', async () => {
  for (const act of ['answered', 'power']) {
    const c = await running();
    c.board.slow = true;
    if (act === 'power') c.board.mute = true;
    const pending = await command(c, 'binary', 0, { advance: false });
    if (act === 'power') deliver(c.mqtt.last, { Power: 'On' });
    await c.clock.advance(4 * SECOND);
    await pending.done;
    assert.doesNotMatch(reason(pending.get()), /once more/);
    c.mqtt.last.close();
    c.mqtt.last.open();
    await c.clock.advance(MINUTE);
    assert.deepEqual(sentCommands(c.mqtt), OFF, act);
  }
});
