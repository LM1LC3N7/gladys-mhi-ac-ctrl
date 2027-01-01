// A fake mqtt.js client: what the app subscribed to, and the broker side
// (connect, deliver a message, refuse, fail). Every publish is recorded;
// `broker.puback` is the answer to it (a reason code, or 'none').

import { EventEmitter } from 'node:events';

export class FakeMqttClient extends EventEmitter {
  constructor(config, options, broker) {
    super();
    this.broker = broker;
    this.config = config;
    this.options = options;
    this.connected = false;
    this.subscriptions = [];
    this.published = [];
    this.ended = false;
    this.lastId = 0;
    this.stored = [];
    this.removed = [];
  }

  subscribe(topics, options, callback) {
    this.subscriptions.push(...[].concat(topics));
    callback?.(null, []);
  }

  unsubscribe(topics, callback) {
    const gone = new Set([].concat(topics));
    this.subscriptions = this.subscriptions.filter((t) => !gone.has(t));
    this.unsubscribed = (this.unsubscribed ?? 0) + 1;
    callback?.(null);
  }

  /** As mqtt.js: written at once when connected, its acknowledgement later. */
  publish(topic, payload, options) {
    this.published.push({ topic, payload: String(payload), ...options });
    if (!this.connected) {
      this.stored.push(topic);
      return;
    }
    this.lastId += 1;
    const messageId = this.lastId;
    this.emit('packetsend', { cmd: 'publish', topic, messageId });
    if (this.broker.puback !== 'none') {
      queueMicrotask(() =>
        this.emit('packetreceive', { cmd: 'puback', messageId, reasonCode: this.broker.puback }),
      );
    }
    this.broker.onCommand?.(topic, String(payload), this);
  }

  /** `broker.ping`: 'none' for a broker that is frozen. */
  sendPing() {
    this.pings = (this.pings ?? 0) + 1;
    if (this.broker.ping !== 'none') {
      queueMicrotask(() => this.emit('packetreceive', { cmd: 'pingresp' }));
    }
  }

  getLastMessageId() {
    return this.lastId;
  }

  removeOutgoingMessage(id) {
    this.removed.push(id);
  }

  end() {
    this.ended = true;
    this.connected = false;
  }

  // --- The broker side ---
  open() {
    this.connected = true;
    this.emit('packetreceive', { cmd: 'connack' });
    this.emit('connect');
  }

  close() {
    this.connected = false;
    this.emit('close');
  }

  refuse(code = 5) {
    const err = new Error('Connection refused: Not authorized');
    err.code = code;
    this.emit('error', err);
    this.emit('close');
  }

  deliver(topic, payload, { retain = false } = {}) {
    this.emit('message', topic, Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload)), {
      retain,
    });
  }
}

/** A connect function for the app, keeping every client it creates. */
export function fakeConnector() {
  const clients = [];
  /** Shared by every client: the answers of the broker, the board behind it. */
  const broker = { puback: 0, onCommand: undefined };
  return {
    clients,
    broker,
    get last() {
      return clients.at(-1);
    },
    connect: (config, options) => {
      const client = new FakeMqttClient(config, options, broker);
      client.options = { reconnectPeriod: 10_000, ...options };
      options?.onAttempt?.();
      clients.push(client);
      return client;
    },
  };
}
