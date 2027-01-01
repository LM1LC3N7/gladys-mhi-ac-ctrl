// -----------------------------------------------------------------------------
// The MQTT connection to the broker of the user (Mosquitto...), where
// the MHI-AC-Ctrl boards publish: the only network access of the integration.
// A command is published by `publishOnce` below, and nothing else publishes.
//
// mqtt.js over a TCP or TLS socket built here, for two reasons:
//   - every packet the broker sends is bounded BEFORE it is buffered: the
//     fixed header announces its length, and a packet over MAX_PACKET cuts
//     the connection at once (a retained message of 120 MB would otherwise
//     be read in full, again on every connection, and kill the container
//     before any command could leave);
//   - MQTT 5 with `maximumPacketSize`: a broker that honours it (as
//     Mosquitto does) drops such a message instead of sending it, so the
//     connection is not even cut. A broker without MQTT 5 is used in 3.1.1
//     (src/app.js says so in the status); the guard still applies.
// The size: a value of the board is a few bytes; 64 KB leaves room for the topic and the headers.
// A connection dropped from here is RESET, not closed: a plain close still
// hands the kernel's unsent bytes to the broker, so a command already answered
// "not confirmed" would be applied when a cut link comes back.
// The client reconnects by itself while the broker is unreachable; a
// refusal of the credentials stops it (src/app.js, no next try).
// -----------------------------------------------------------------------------

import { randomBytes } from 'node:crypto';
import net, { isIP } from 'node:net';
import { Duplex, Transform } from 'node:stream';
import tls from 'node:tls';
import { MqttClient } from 'mqtt';
import { LIMITS, TIMINGS } from './constants.js';

/** The largest packet accepted from the broker (LIMITS.packetBytes, "64 KB" in the texts). */
export const MAX_PACKET = LIMITS.packetBytes;
export const MAX_PACKET_KB = Math.round(MAX_PACKET / 1024);

/** MQTT 3.1.1 / 5 CONNACK refusals worth a precise message. */
export const REFUSALS = {
  1: 'unacceptable protocol version',
  2: 'identifier rejected',
  3: 'server unavailable',
  4: 'bad user name or password',
  5: 'not authorized',
  128: 'unspecified error',
  132: 'unsupported protocol version',
  133: 'client identifier not valid',
  134: 'bad user name or password',
  135: 'not authorized',
  136: 'server unavailable',
  137: 'server busy',
  138: 'banned',
};

/**
 * Cuts the stream as soon as a packet header announces more than `max`
 * bytes (or is malformed): the rest is never buffered. Packets are tracked
 * across chunks (header bytes, then the body skipped).
 */
export class PacketGuard extends Transform {
  constructor(max = MAX_PACKET) {
    super();
    this.max = max;
    this.skip = 0;
    this.header = [];
  }

  _transform(chunk, _encoding, callback) {
    let i = 0;
    // Where the packet being refused starts in this chunk: the packets before
    // it (a CONNACK in the same chunk...) are still delivered before the cut.
    let start = 0;
    const cut = (message) => {
      if (start > 0) {
        this.push(chunk.subarray(0, start));
      }
      callback(guardError(message));
    };
    while (i < chunk.length) {
      if (this.skip > 0) {
        const n = Math.min(this.skip, chunk.length - i);
        this.skip -= n;
        i += n;
        continue;
      }
      if (this.header.length === 0) {
        start = i;
      }
      this.header.push(chunk[i]);
      i += 1;
      if (this.header.length === 1) {
        continue;
      }
      const last = this.header[this.header.length - 1];
      if (last & 0x80) {
        if (this.header.length >= 5) {
          return cut('malformed packet length');
        }
        continue;
      }
      let length = 0;
      let factor = 1;
      for (let k = 1; k < this.header.length; k += 1) {
        length += (this.header[k] & 0x7f) * factor;
        factor *= 128;
      }
      if (length + this.header.length > this.max) {
        return cut(`a message over ${MAX_PACKET_KB} KB`);
      }
      this.skip = length;
      this.header = [];
    }
    return callback(null, chunk);
  }
}

function guardError(message) {
  const err = new Error(message);
  err.code = 'PACKET_TOO_LARGE';
  return err;
}

/**
 * The socket to the broker, its incoming side behind the guard. `onOpen`
 * is called once the transport is open: TCP connected, or TLS connected and
 * its certificate accepted (only then may the credentials leave).
 */
export function guardedStream(config, { onOpen } = {}) {
  const tcp = net.connect({ host: config.host, port: config.port });
  const socket = config.tls
    ? tls.connect({
        socket: tcp,
        rejectUnauthorized: config.verifyCertificate,
        ...(isIP(config.host) === 0 ? { servername: config.host } : {}),
      })
    : tcp;
  socket.once(config.tls ? 'secureConnect' : 'connect', () => onOpen?.());
  const guard = new PacketGuard();
  socket.pipe(guard);
  const stream = new Duplex({
    read() {
      guard.resume();
    },
    write(chunk, _encoding, callback) {
      socket.write(chunk, callback);
    },
    final(callback) {
      socket.end();
      callback();
    },
    destroy(err, callback) {
      // The TCP socket itself, under TLS too: nothing written and not yet
      // taken by the broker may leave after this.
      if (tcp.connecting) {
        tcp.destroy();
      } else {
        tcp.resetAndDestroy();
      }
      socket.destroy();
      guard.destroy();
      callback(err);
    },
  });
  guard.on('data', (chunk) => {
    if (!stream.push(chunk)) {
      guard.pause();
    }
  });
  guard.on('end', () => stream.push(null));
  guard.on('error', (err) => stream.destroy(err));
  for (const end of new Set([tcp, socket])) {
    end.on('error', (err) => stream.destroy(err));
  }
  socket.on('close', () => stream.destroy());
  return stream;
}

export function connectBroker(
  config,
  {
    protocolVersion = 5,
    reconnectPeriod = TIMINGS.reconnectPeriod,
    connectTimeout = TIMINGS.connectTimeout,
    onAttempt,
    onOpen,
    streamBuilder = () => {
      onAttempt?.();
      return guardedStream(config, { onOpen });
    },
  } = {},
) {
  return new MqttClient(streamBuilder, {
    username: config.username || undefined,
    password: config.password || undefined,
    // A random client id: two instances (a test and a restart) never kick each other out.
    clientId: `gladys_mhi_${randomBytes(4).toString('hex')}`,
    clean: true,
    keepalive: 60,
    connectTimeout,
    reconnectPeriod,
    // A CONNACK refusal (protocol, identifier, server unavailable) is tried
    // again like an unreachable broker; the credentials (4, 5, 134, 135, 138)
    // end the client in src/app.js, without a next try; the protocol
    // version (1, 132) makes src/app.js fall back to 3.1.1.
    reconnectOnConnackError: true,
    protocolVersion,
    ...(protocolVersion === 5 ? { properties: { maximumPacketSize: MAX_PACKET } } : {}),
    resubscribe: false,
    queueQoSZero: false,
  });
}

/**
 * Whether the broker answers now: a PINGREQ, its PINGRESP within `ms`. What was
 * written to a broker that is frozen, or behind a dead link, can not be taken
 * back for sure: the machine of the broker may already hold it.
 */
export function brokerAnswers(client, ms, timers = globalThis) {
  const { promise, resolve } = Promise.withResolvers();
  const onReceive = (packet) => packet?.cmd === 'pingresp' && resolve(true);
  const onClose = () => resolve(false);
  const timer = timers.setTimeout(onClose, ms);
  client.on('packetreceive', onReceive);
  client.on('close', onClose);
  client.sendPing();
  return promise.finally(() => {
    timers.clearTimeout(timer);
    client.removeListener('packetreceive', onReceive);
    client.removeListener('close', onClose);
  });
}

/**
 * One command, published once: QoS 1, so that the broker says it has it (and,
 * in MQTT 5, that nobody listens), never retained (the board would get it
 * again at each of its connections). mqtt.js sends an unacknowledged QoS 1
 * message AGAIN by itself after a reconnection: an old command would leave
 * minutes later. So it is taken out of its store as soon as the connection is
 * lost, or when the caller stops waiting (`cancel`).
 * `done` resolves, and never rejects, with one of:
 *   { code }        the broker answered (0: taken; 16: nobody listens; >= 128: refused);
 *   { lost: true }  the connection closed before its answer: it may have left;
 *   { lost: false } it never left;
 *   { cancelled: true }.
 * `lose`: the caller drops the connection itself (its listeners are gone).
 */
export function publishOnce(client, topic, payload) {
  if (!client.connected) {
    // mqtt.js would queue it, and send it with the next connection.
    return { done: Promise.resolve({ lost: false }), cancel: () => {}, lose: () => {} };
  }
  const { promise, resolve } = Promise.withResolvers();
  let left = false;
  let id;
  let over = false;
  const finish = (result) => {
    if (over) {
      return;
    }
    over = true;
    client.removeListener('packetsend', onSend);
    client.removeListener('packetreceive', onReceive);
    client.removeListener('close', onClose);
    if (result.code === undefined && id !== undefined) {
      client.removeOutgoingMessage(id);
    }
    resolve(result);
  };
  const onSend = (packet) => {
    if (packet?.cmd === 'publish' && packet.topic === topic && !left) {
      left = true;
      id = packet.messageId;
    }
  };
  const onReceive = (packet) => {
    if (packet?.cmd === 'puback' && id !== undefined && packet.messageId === id) {
      finish({ code: packet.reasonCode ?? 0 });
    }
  };
  const onClose = () => finish({ lost: left });
  client.on('packetsend', onSend);
  client.on('packetreceive', onReceive);
  client.on('close', onClose);
  client.publish(topic, payload, { qos: 1, retain: false }, () => {});
  if (!left) {
    // Not written at once (never seen with a connected client): given up.
    id = client.getLastMessageId();
    finish({ lost: false });
  }
  return { done: promise, cancel: () => finish({ cancelled: true }), lose: onClose };
}

/** A readable reason for a connection error (never the password). */
export function errorReason(err) {
  if (!err) {
    return 'unknown error';
  }
  if (err.code !== undefined && REFUSALS[err.code]) {
    return REFUSALS[err.code];
  }
  if (err.code === 'PACKET_TOO_LARGE') {
    return `the broker sent ${err.message}: connection cut`;
  }
  if (typeof err.code === 'string' && /^[A-Z0-9_]{1,40}$/.test(err.code)) {
    return err.code;
  }
  return String(err.message ?? err)
    .replace(/\/\/[^@/\s]*@/g, '//')
    .slice(0, 120);
}

/** The broker refused the credentials (or the client is not allowed). */
export const isRefusal = (err) =>
  err?.code !== undefined && [4, 5, 134, 135, 138].includes(err.code);

/** The broker does not speak MQTT 5 (3.1.1 brokers answer 1, MQTT 5 ones 132). */
export const isProtocolRefusal = (err) => err?.code === 1 || err?.code === 132;
