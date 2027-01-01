// -----------------------------------------------------------------------------
// The integration: one connection to the MQTT broker of the user, where the
// MHI-AC-Ctrl boards publish the state of their air conditioner; each board
// turned into a Gladys device (src/aircon.js), its values sent within the
// Gladys rate limit (src/publisher.js), the commands (setValue), the transport
// badge and the "Test the connection" button. index.js only wires the SDK
// handlers (src/handlers.js).
//
// Freshness. The firmware publishes a value when it changes, always retained,
// and all of them again when it connects. MQTT does not say how old a retained
// value is, and the board may be long gone, so:
//   - a value arriving live (not retained) is sent at once;
//   - a retained value waits for a proof: one live value read from the air
//     conditioner itself since our connection, with the board not said to be
//     gone (`connected` 0, its Last Will). The retained values of the topics
//     the firmware always publishes are then the current ones: they are sent
//     dated (no scene starts on a change that happened unseen);
//   - a board connecting or leaving makes every value read before unknown;
//   - an optional topic (probe, outdoor, left/right vanes) may be the leftover
//     of an older firmware: its retained value is never sent.
//
// Commands (src/aircon.js commandOf):
//   - only from a click or a scene: nothing is published at the start, at a
//     reconnection, by the test button or after a failure;
//   - published once, never again by themselves (src/mqtt.js publishOnce);
//   - a success is the new state published back by the board; otherwise the
//     answer says "not sent", "not applied" or "sent, without confirmation".
//     The state Gladys shows always comes from the board;
//   - "off" needs neither the option, nor a board said to be online, nor
//     /data, and connects to the broker again if needed. It is not kept for
//     later: an "off" leaving minutes after the click could stop a heating
//     turned on again meanwhile (TODO.md "Decisions").
//
// Failures of the broker:
//   - credentials refused: the client stops for good, marked in /data; other
//     credentials or "Test the connection" try again;
//   - broker unreachable: mqtt.js tries again every 10 s, then every minute;
//   - a CONNECT with credentials closed or left unanswered twice in a row: not
//     a clear refusal, tried again after 15 min, 1 h, 6 h then every 24 h.
// An unreadable /data is read again every 10 s, never written over, and stops
// nothing. Clocks: `now` (wall) dates the states and what /data keeps;
// `monotonic` paces everything else.
// -----------------------------------------------------------------------------

import { DEVICE_TRANSPORTS, createLogger } from '@gladysassistant/integration-sdk';
import {
  CONNECTED,
  CORE_KEYS,
  MEASUREMENTS,
  REPLY,
  TOPICS,
  VERSION,
  buildDevice,
  commandOf,
  filtersOf,
  idsOf,
  parseTopic,
  parseVersion,
  payloadText,
  published,
} from './aircon.js';
import { connectionKey, credentialsKey, normalizeConfig } from './config.js';
import { DEVICE_TYPE, FEATURES, SETPOINT, TIMINGS } from './constants.js';
import { ERRORS, T, TEST, age, word } from './i18n.js';
import { refusedMark, sameMark } from './identity.js';
import { connectBroker, errorReason, isProtocolRefusal, isRefusal, publishOnce } from './mqtt.js';
import { StatePublisher } from './publisher.js';
import { fileStore, normalizeMemory, serializeMemory, unansweredWait } from './store.js';

/** Failed connection attempts in a row before the slow pace. */
const RECONNECT_SLOW_AFTER = 3;

export class MhiApp {
  constructor({
    gladys,
    logger = createLogger({ name: 'mhi-ac-ctrl' }),
    connect = connectBroker,
    now = Date.now,
    monotonic = () => performance.now(),
    timers = globalThis,
    store = fileStore(),
  }) {
    this.gladys = gladys;
    this.logger = logger;
    this.connect = connect;
    this.now = now;
    this.monotonic = monotonic;
    this.timers = timers;
    this.store = store;
    this.config = normalizeConfig();
    this.rawConfig = {};
    this.connKey = undefined;
    this.credKey = undefined;
    /** What /data holds (src/store.js), undefined until read. */
    this.memory = undefined;
    this.dirty = false;
    /** The refused credentials, in memory only: exact, where /data has a two-byte mark. */
    this.refusedKey = undefined;
    /** Monotonic time before which no connection is tried (unanswered ones). */
    this.pauseDue = 0;
    this.client = null;
    /** A connection attempt is under way (between its start and its end). */
    this.attempting = false;
    /** Called when the broker is connected and subscribed to: an "off" waiting. */
    this.connectWaiters = new Set();
    this.generation = 0;
    this.started = false;
    this.stopped = false;
    this.protocolVersion = 5;
    this.lastError = undefined;
    this.unanswered = 0;
    this.failedAttempts = 0;
    this.wasConnected = false;
    this.configTries = 0;
    /** base topic -> unit (newUnit) */
    this.units = new Map();
    /** featureId -> { value, at }: the latest value sent to Gladys. */
    this.known = new Map();
    this.created = new Set();
    this.lastStatus = undefined;
    this.lastStatusArgs = undefined;
    this.publishedDevices = undefined;
    /** deviceId -> transport key last published */
    this.transports = new Map();
    this.timersById = {};
    this.warned = new Set();
    this.lastTest = undefined;
    this.publisher = new StatePublisher({ gladys, logger, monotonic, timers });
  }

  newUnit(base) {
    return {
      base,
      ids: idsOf(this.gladys, base),
      /** Something was received from this board since our connection. */
      heard: false,
      /** `connected`: true, false (gone), or undefined. */
      announced: undefined,
      /** A live value of the air conditioner since our connection and the board's. */
      proof: false,
      /** feature key -> { value, at (wall ms), current } */
      values: new Map(),
      /** Optional features ever published (kept: they build the device). */
      seen: new Set(),
      version: undefined,
      /** `Mode` is "Off": a firmware built with POWERON_WHEN_CHANGING_MODE, unit off. */
      modeOff: false,
      /** The last mode read live: what "on" asks such a firmware for. */
      lastMode: undefined,
      /** The commands being waited for: feature key -> waiter. */
      waiting: new Map(),
      /** feature key -> { value, at (monotonic), confirmed }: the last command that left. */
      sent: new Map(),
    };
  }

  // --- Memory (/data) ----------------------------------------------------------

  /** `promise`, or false after TIMINGS.storeTimeout: a slow disk never holds the rest. */
  async bounded(promise) {
    let timer;
    const answer = await Promise.race([
      promise,
      new Promise((resolve) => {
        timer = this.timers.setTimeout(() => resolve(false), TIMINGS.storeTimeout);
      }),
    ]);
    this.timers.clearTimeout(timer);
    return answer;
  }

  /**
   * /data read, one operation at a time, waited for 5 s at most. Until it
   * answers, nothing is written over it and the rest goes on: at worst,
   * credentials already refused are sent once more.
   */
  async openMemory() {
    if (this.memory) {
      return;
    }
    this.reading ??= this.readMemory().finally(() => {
      this.reading = undefined;
    });
    await this.bounded(this.reading);
  }

  async readMemory() {
    let raw;
    try {
      raw = await this.store.load();
    } catch (err) {
      const code = err?.code ?? err?.message;
      this.warnOnce(`data:${code}`, `Reading /data failed: ${code}`);
      if (!this.stopped) {
        this.timers.clearTimeout(this.memoryTimer);
        this.memoryTimer = this.timers.setTimeout(() => {
          this.openMemory().catch(() => {});
        }, TIMINGS.storeRetry);
      }
      return;
    }
    this.memory = normalizeMemory(raw, this.now());
    if (this.refusedKey !== undefined) {
      // Refused while /data did not answer: marked now.
      this.memory.refused = refusedMark(this.memory.salt, this.refusedKey);
      await this.saveMemory();
      return;
    }
    if (this.client?.connected) {
      await this.forgetFailures();
      return;
    }
    const left = this.memory.pause.until - this.now();
    this.pauseDue = left > 0 ? this.monotonic() + left : 0;
  }

  /** Saved now if /data answers, else tried again every minute (`tick`). */
  async saveMemory() {
    if (!this.memory) {
      return;
    }
    this.dirty = true;
    this.saving ??= this.writeMemory().finally(() => {
      this.saving = undefined;
    });
    await this.bounded(this.saving);
  }

  async writeMemory() {
    while (this.dirty) {
      this.dirty = false;
      try {
        await this.store.save(serializeMemory(this.memory));
      } catch (err) {
        this.dirty = true;
        const code = err?.code ?? err?.message;
        this.warnOnce(`save:${code}`, `Saving the state in /data failed: ${code}`);
        return;
      }
    }
  }

  /** The stop and the pause are over: credentials accepted, or new ones. */
  async forgetFailures() {
    this.refusedKey = undefined;
    this.pauseDue = 0;
    if (this.memory && (this.memory.refused || this.memory.pause.failures > 0)) {
      this.memory.refused = null;
      this.memory.pause = { failures: 0, until: 0 };
      await this.saveMemory();
    }
  }

  // --- Timers ------------------------------------------------------------------

  later(name, delay, fn) {
    this.timers.clearTimeout(this.timersById[name]);
    const generation = this.generation;
    this.timersById[name] = this.timers.setTimeout(() => {
      this.timersById[name] = undefined;
      if (generation === this.generation && !this.stopped) {
        Promise.resolve()
          .then(fn)
          .catch((err) => this.logger.error(`${name} failed: ${err.message}`));
      }
    }, delay);
  }

  /** Every timer, but the retry of the configuration read unless `all` (the final stop). */
  clearTimers({ all = true } = {}) {
    const kept = all ? undefined : this.timersById.getConfig;
    for (const [name, id] of Object.entries(this.timersById)) {
      if (name !== 'getConfig' || all) {
        this.timers.clearTimeout(id);
      }
    }
    this.timersById = kept === undefined ? {} : { getConfig: kept };
  }

  // --- Lifecycle -----------------------------------------------------------------

  /**
   * Gladys (re)connected: the configuration read (tried again, spaced,
   * without end, while Gladys does not answer), then the status, the
   * Discovery and the badges again, the MQTT client kept when nothing changed.
   */
  async gladysConnected() {
    if (this.stopped) {
      return;
    }
    this.timers.clearTimeout(this.timersById.getConfig);
    let raw;
    try {
      raw = await this.gladys.getConfig();
    } catch (err) {
      if (this.stopped) {
        return;
      }
      const retry = TIMINGS.configRetry;
      const wait = retry[Math.min(this.configTries, retry.length - 1)];
      this.configTries += 1;
      this.logger.warn(`Reading the configuration failed: ${err.message}`);
      await this.setStatus(false, T.configUnread(age(wait)), { force: true, remember: false });
      // Its own timer, outside the generations: only the final stop cancels
      // it (clearTimers keeps it), a start() meanwhile never does.
      this.timersById.getConfig = this.timers.setTimeout(() => {
        this.timersById.getConfig = undefined;
        this.gladysConnected().catch((e) => this.logger.error(`getConfig: ${e.message}`));
      }, wait);
      return;
    }
    if (this.stopped) {
      return;
    }
    this.configTries = 0;
    await this.refreshDevices();
    const next = normalizeConfig(raw);
    if (this.started && connectionKey(next) === this.connKey) {
      this.rawConfig = raw ?? {};
      this.config = next;
      this.publishedDevices = undefined;
      this.transports.clear();
      // The last status again (it was lost with Gladys), then what is known now.
      if (this.lastStatusArgs) {
        await this.setStatus(...this.lastStatusArgs, { force: true });
      }
      await this.updateStatus();
      await this.rebuild({ force: true });
      return;
    }
    await this.start(raw);
  }

  /** Saved by the user: the options apply at once; a new broker, topic or credentials reconnect. */
  async configUpdated(raw) {
    const next = normalizeConfig(raw);
    if (this.started && connectionKey(next) === this.connKey) {
      this.rawConfig = raw ?? {};
      this.config = next;
      await this.rebuild();
      await this.updateStatus();
      return;
    }
    await this.start(raw);
  }

  isOurs(device) {
    return (
      typeof device?.external_id === 'string' &&
      device.external_id.startsWith(this.gladys.externalId(`${DEVICE_TYPE}:`))
    );
  }

  async start(raw = {}) {
    if (this.stopped) {
      return;
    }
    this.stop({ final: false });
    const generation = this.generation;
    this.started = true;
    this.rawConfig = raw ?? {};
    this.config = normalizeConfig(raw);
    this.connKey = connectionKey(this.config);
    this.wasConnected = false;
    this.protocolVersion = 5;
    this.lastError = undefined;
    this.unanswered = 0;
    this.failedAttempts = 0;
    this.units = new Map(this.config.bases.map((base) => [base, this.newUnit(base)]));
    this.publishedDevices = undefined;
    this.transports.clear();
    // What was still waiting never reached Gladys.
    for (const id of this.publisher.pending.keys()) {
      this.known.delete(id);
    }
    this.publisher.clear();
    this.refreshCreated();
    this.publisher.start();
    this.ticking = this.timers.setInterval(() => this.tick(), TIMINGS.tick);
    const before = this.credKey;
    this.credKey = credentialsKey(this.config);
    if (this.config.problem) {
      await this.setStatus(false, T.problem(this.config.problem));
      return;
    }
    await this.openMemory();
    if (generation !== this.generation) {
      return;
    }
    if (before === undefined) {
      // The first credentials since the start of the container: refused before it?
      if (
        this.memory &&
        sameMark(this.memory.refused, refusedMark(this.memory.salt, this.credKey))
      ) {
        this.refusedKey = this.credKey;
      }
    } else if (this.credKey !== before) {
      await this.forgetFailures();
      if (generation !== this.generation) {
        return;
      }
    }
    if (this.client) {
      // An "off" did not wait for /data: already connecting.
      return;
    }
    if (this.credKey === this.refusedKey) {
      await this.setStatus(false, T.stopped);
      return;
    }
    const wait = this.pauseDue - this.monotonic();
    if (wait > 0 && this.hasCredentials()) {
      this.later('pause', wait, () => this.connectNow());
      await this.setStatus(false, T.unanswered(age(wait)));
      return;
    }
    this.connectNow();
  }

  /** Every minute: a save of /data that failed. */
  tick() {
    if (this.dirty) {
      this.saveMemory().catch(() => {});
    }
  }

  /** A new client. Never waits for Gladys: an "off" may be waiting for it. */
  connectNow() {
    if (this.stopped) {
      return;
    }
    this.endClient();
    this.timers.clearTimeout(this.timersById.pause);
    this.timersById.pause = undefined;
    const generation = this.generation;
    this.setStatus(false, T.connecting);
    // A CONNECT left without CONNACK, armed once the transport opened (only
    // then may the credentials have left), cleared by a CONNACK.
    const UNANSWERED = 'the broker closed the connection without answering';
    let pending;
    let opened = false;
    const hooks = {
      onAttempt: () => {
        this.attempting = true;
        pending = undefined;
        opened = false;
      },
      onOpen: () => {
        opened = true;
        pending = UNANSWERED;
      },
    };
    let client;
    try {
      client = this.connect(this.config, { protocolVersion: this.protocolVersion, ...hooks });
    } catch (err) {
      this.lastError = errorReason(err);
      this.attempting = false;
      this.setStatus(false, T.unreachable(this.lastError, age(TIMINGS.reconnectSlow)));
      this.later('pause', TIMINGS.reconnectSlow, () => this.connectNow());
      return;
    }
    this.client = client;
    // Each message of a command listens until its answer: a scene may send dozens.
    client.setMaxListeners(0);
    const current = () => generation === this.generation && this.client === client;
    // The reconnection pace: 10 s, then 60 s after RECONNECT_SLOW_AFTER failed
    // attempts in a row (a wrong address, a broker down for the night).
    let fastPeriod = client.options?.reconnectPeriod;
    this.retryPeriod = fastPeriod ?? TIMINGS.reconnectPeriod;
    client.on('packetreceive', (packet) => {
      if (packet?.cmd === 'connack') {
        pending = undefined;
      }
    });
    client.on('connect', () => {
      if (current()) {
        this.attempting = false;
        this.unanswered = 0;
        this.lastError = undefined;
        this.failedAttempts = 0;
        if (client.options && fastPeriod !== undefined) {
          client.options.reconnectPeriod = fastPeriod;
        }
        this.onConnect().catch((err) => this.logger.error(`After connection: ${err.message}`));
      }
    });
    client.on('message', (topic, payload, packet) => {
      if (current()) {
        try {
          this.onMessage(topic, payload, packet);
        } catch (err) {
          // One odd message never stops the others.
          this.warnOnce(`message:${err.message}`, `A message was ignored: ${err.message}`);
        }
      }
    });
    client.on('error', (err) => {
      if (!current()) {
        return;
      }
      let reason = errorReason(err);
      if (err?.message === 'connack timeout' && !opened) {
        reason = 'no answer from the broker at the network level';
      }
      this.lastError = reason;
      if (isRefusal(err)) {
        this.onRefused(reason).catch((e) => this.logger.error(`After a refusal: ${e.message}`));
        return;
      }
      if (isProtocolRefusal(err) && this.protocolVersion === 5) {
        this.onProtocolRefused().catch((e) => this.logger.error(`MQTT 3.1.1: ${e.message}`));
        return;
      }
      if (err?.message === 'connack timeout' && pending) {
        pending = 'no answer from the broker to the connection';
      }
      this.warnOnce(`broker:${reason}`, `MQTT broker: ${reason}`);
      this.setStatus(false, T.unreachable(reason, age(this.retryPeriod)));
    });
    client.on('close', () => {
      if (!current()) {
        return;
      }
      this.attempting = false;
      if (!this.wasConnected) {
        this.failedAttempts += 1;
        if (this.failedAttempts >= RECONNECT_SLOW_AFTER && client.options) {
          fastPeriod ??= client.options.reconnectPeriod;
          client.options.reconnectPeriod = TIMINGS.reconnectSlow;
          this.retryPeriod = TIMINGS.reconnectSlow;
        }
      }
      if (pending) {
        const reason = pending;
        pending = undefined;
        this.onUnanswered(reason).catch((e) => this.logger.error(`Unanswered: ${e.message}`));
        return;
      }
      if (this.wasConnected) {
        this.wasConnected = false;
        this.timers.clearTimeout(this.timersById.noData);
        this.timersById.noData = undefined;
        // What happens to the air conditioners is no longer known.
        for (const unit of this.units.values()) {
          unit.heard = false;
          unit.announced = undefined;
          this.forgetValues(unit);
        }
        this.publishAllTransports().catch(() => {});
        this.setStatus(
          false,
          this.lastError ? T.unreachable(this.lastError, age(this.retryPeriod)) : T.lost,
        );
      }
    });
  }

  /**
   * A CONNECT closed or left unanswered. With credentials, twice in a row:
   * maybe a refusal by a broker that does not say so (or a proxy in front of
   * a stopped one), so the next tries are spaced, and that is persisted.
   */
  async onUnanswered(reason) {
    this.lastError = reason;
    this.unanswered += 1;
    this.warnOnce(`broker:${reason}`, `MQTT broker: ${reason}`);
    if (!this.hasCredentials() || this.unanswered < 2) {
      await this.setStatus(false, T.unreachable(reason, age(this.retryPeriod)));
      return;
    }
    this.unanswered = 0;
    this.endClient();
    const failures = (this.memory?.pause.failures ?? 0) + 1;
    const wait = unansweredWait(failures);
    if (this.memory) {
      this.memory.pause = { failures, until: this.now() + wait };
    }
    this.pauseDue = this.monotonic() + wait;
    this.later('pause', wait, () => this.connectNow());
    await Promise.all([this.setStatus(false, T.unanswered(age(wait))), this.saveMemory()]);
  }

  hasCredentials() {
    return Boolean(this.config.username || this.config.password);
  }

  /** The broker does not speak MQTT 5: 3.1.1, with the size guard of src/mqtt.js only. */
  async onProtocolRefused() {
    this.logger.warn('The MQTT broker does not support MQTT 5: using MQTT 3.1.1');
    this.endClient();
    this.protocolVersion = 4;
    this.connectNow();
  }

  /** The broker refused the credentials: stopped, they are not sent again by themselves. */
  async onRefused(reason) {
    this.logger.warn(`MQTT broker refused the connection: ${reason}`);
    this.endClient();
    this.timers.clearTimeout(this.timersById.pause);
    this.refusedKey = this.credKey;
    this.pauseDue = 0;
    if (this.memory) {
      this.memory.refused = refusedMark(this.memory.salt, this.credKey);
      this.memory.pause = { failures: 0, until: 0 };
    }
    await Promise.all([this.setStatus(false, T.refused(reason)), this.saveMemory()]);
  }

  endClient() {
    this.attempting = false;
    if (this.client) {
      // The commands still waiting for the broker learn it first (publishOnce).
      for (const unit of this.units.values()) {
        for (const waiter of unit.waiting.values()) {
          waiter.lost();
        }
      }
      this.client.removeAllListeners?.();
      this.client.on?.('error', () => {});
      this.client.end(true);
      this.client = null;
    }
  }

  /** `final`: the container stops (handleShutdown); otherwise a restart follows. */
  stop({ final = true } = {}) {
    this.generation += 1;
    this.clearTimers({ all: final });
    this.timers.clearInterval(this.ticking);
    this.publisher.stop();
    this.endClient();
    if (final) {
      this.stopped = true;
      this.timers.clearTimeout(this.memoryTimer);
    }
  }

  /** `remember: false`: a passing status, not the one sent again after a reconnection. */
  async setStatus(connected, message, { force = false, remember = true } = {}) {
    const key = JSON.stringify([connected, message ?? null]);
    if (!force && key === this.lastStatus) {
      return;
    }
    this.lastStatus = key;
    if (remember) {
      this.lastStatusArgs = [connected, message];
    }
    await this.gladys
      .setConnectionStatus(connected, message)
      .catch((err) => this.logger.warn(`setConnectionStatus failed: ${err.message}`));
  }

  warnOnce(key, message) {
    if (this.warned.size < 200 && !this.warned.has(key)) {
      this.warned.add(key);
      this.logger.warn(message);
    }
  }

  /** Synchronous up to the end of the subscription: an "off" may be waiting for it. */
  async onConnect() {
    const generation = this.generation;
    this.logger.info(
      `Connected to the MQTT broker ${this.config.brokerUrl} (MQTT ${this.protocolVersion === 5 ? '5' : '3.1.1'})`,
    );
    this.wasConnected = true;
    // A clean session: subscribe again; the broker sends the retained values.
    this.client.subscribe(this.config.bases.flatMap(filtersOf), { qos: 0 }, (err) => {
      if (err) {
        this.warnOnce(
          `subscribe:${err.code}`,
          `Subscription failed (${err.code ?? 'refused by the broker'})`,
        );
      }
    });
    for (const resolve of this.connectWaiters) {
      resolve(true);
    }
    this.connectWaiters.clear();
    this.later('noData', TIMINGS.noDataAfter, () => this.updateStatus());
    await this.updateStatus();
    await this.forgetFailures();
    if (generation === this.generation) {
      await this.publishAllTransports();
    }
  }

  /** The status from what is known now: "connected" needs a current value. */
  async updateStatus() {
    if (this.config.problem) {
      return this.setStatus(false, T.problem(this.config.problem));
    }
    if (!this.client?.connected) {
      return undefined;
    }
    const units = [...this.units.values()];
    const names = (keep) => units.filter(keep).map((unit) => unit.base);
    const online = units.filter((unit) => unit.proof).length;
    const waiting = this.timersById.noData !== undefined;
    return this.setStatus(
      online > 0,
      T.state({
        online,
        total: units.length,
        gone: names((u) => u.announced === false),
        quiet: names((u) => u.heard && !u.proof && u.announced !== false),
        unheard: names((u) => !u.heard),
        waiting,
        protocol3: this.protocolVersion !== 5,
      }),
    );
  }

  /** The status and the badges, once the burst of values of a board is over. */
  refreshSoon() {
    this.later('refresh', TIMINGS.flushInterval, async () => {
      await this.updateStatus();
      await this.publishAllTransports();
    });
  }

  // --- Messages --------------------------------------------------------------------

  onMessage(name, payload, packet) {
    const info = parseTopic(name, this.config.bases);
    const unit = info && this.units.get(info.base);
    if (!unit) {
      return;
    }
    const text = payloadText(payload);
    if (text === undefined) {
      this.warnOnce(`payload:${info.topic}`, `A value of ${info.topic} was ignored (size, text)`);
      return;
    }
    const live = packet?.retain !== true;
    if (text === '' && !live) {
      return;
    }
    if (!unit.heard) {
      unit.heard = true;
      this.scheduleRebuild();
    }
    if (info.topic === CONNECTED) {
      this.onAnnounced(unit, text, live);
      return;
    }
    if (info.topic === VERSION) {
      const version = parseVersion(text);
      if (version !== undefined && version !== unit.version) {
        unit.version = version;
        this.scheduleRebuild();
      }
      return;
    }
    if (info.topic === REPLY) {
      if (live) {
        for (const waiter of unit.waiting.values()) {
          waiter.replied(text);
        }
      }
      return;
    }
    if (live && info.fromUnit) {
      this.prove(unit);
    }
    const entry = Object.hasOwn(TOPICS, info.topic) ? TOPICS[info.topic] : undefined;
    if (!entry) {
      return;
    }
    if (entry.key === FEATURES.MODE) {
      unit.modeOff = text === 'Off';
    }
    this.record(unit, entry.key, entry.parse(text), live);
  }

  /**
   * `connected`: 0 is the Last Will, 1 is sent by the board when it connects,
   * followed by all its values. Live, either one ends what was known before. A
   * retained 1 proves nothing (a broker restarted keeps it).
   */
  onAnnounced(unit, text, live) {
    if (text !== '0' && text !== '1') {
      return;
    }
    if (live || text === '0') {
      this.forgetValues(unit);
    }
    unit.announced = text === '1';
    this.refreshSoon();
  }

  /** What was read is no longer known to be current (the board left, or starts again). */
  forgetValues(unit) {
    unit.proof = false;
    unit.values.clear();
    this.timers.clearTimeout(this.timersById[`adopt:${unit.base}`]);
    this.timersById[`adopt:${unit.base}`] = undefined;
  }

  prove(unit) {
    unit.announced = true;
    if (unit.proof) {
      return;
    }
    unit.proof = true;
    this.later(`adopt:${unit.base}`, TIMINGS.adoptAfter, () => this.adopt(unit));
    this.refreshSoon();
  }

  /** The air conditioner is read: the retained values of the permanent topics are current. */
  adopt(unit) {
    for (const [key, entry] of unit.values) {
      if (!entry.current && CORE_KEYS.includes(key)) {
        entry.current = true;
        entry.at = this.now();
        if (key === FEATURES.MODE) {
          unit.lastMode = entry.value.state;
        }
        this.send(unit, key, entry, { dated: true });
      }
    }
  }

  /** A value read; `undefined`: unknown (Gladys keeps the last one it had). */
  record(unit, key, value, live) {
    if (!CORE_KEYS.includes(key) && !unit.seen.has(key) && value !== undefined) {
      unit.seen.add(key);
      this.scheduleRebuild();
    }
    if (!live) {
      // Never over a value read live since our connection.
      if (value !== undefined && !unit.values.get(key)?.current) {
        unit.values.set(key, { value, at: this.now(), current: false });
      }
      return;
    }
    if (value === undefined) {
      unit.values.delete(key);
      return;
    }
    const entry = { value, at: this.now(), current: true };
    unit.values.set(key, entry);
    if (key === FEATURES.MODE) {
      unit.lastMode = value.state;
    }
    this.send(unit, key, entry);
    unit.waiting.get(key)?.seen(value.state);
  }

  /** To Gladys, when the feature exists there. `dated`: shown, but starts no scene. */
  send(unit, key, entry, { dated = false } = {}) {
    const id = unit.ids.feature(key);
    if (!this.created.has(id)) {
      return;
    }
    const value = published(entry.value, this.config.language);
    if (dated) {
      const known = this.knownOf(id);
      if (known && known.value.state === value.state && known.value.text === value.text) {
        return;
      }
      const created_at = new Date(Math.min(entry.at, this.now())).toISOString();
      this.publisher.push(id, { ...value, created_at });
    } else {
      this.publisher.push(id, value, { throttle: MEASUREMENTS.has(key) });
    }
    this.known.set(id, { value, at: entry.at });
  }

  /** What Gladys has of a feature: the last value sent, else the one of its device. */
  knownOf(id) {
    const sent = this.known.get(id);
    if (sent) {
      return sent;
    }
    const feature = this.gladysFeatures?.get(id);
    if (!feature) {
      return undefined;
    }
    const changed = Date.parse(feature.last_value_changed ?? '');
    const at = Number.isFinite(changed) ? changed : undefined;
    if (feature.category === 'text') {
      return typeof feature.last_value_string === 'string'
        ? { value: { text: feature.last_value_string }, at }
        : undefined;
    }
    return typeof feature.last_value === 'number' && Number.isFinite(feature.last_value)
      ? { value: { state: feature.last_value }, at }
      : undefined;
  }

  // --- Devices -----------------------------------------------------------------------

  /** The devices of Gladys, read again (their features and last values). */
  async refreshDevices() {
    await this.gladys.getDevices?.().catch(() => undefined);
    this.refreshCreated();
  }

  refreshCreated() {
    this.gladysFeatures = new Map();
    for (const device of this.gladys.devices ?? []) {
      for (const feature of device.features ?? []) {
        if (typeof feature.external_id === 'string') {
          this.gladysFeatures.set(feature.external_id, feature);
        }
      }
    }
    this.created = new Set(this.gladysFeatures.keys());
  }

  scheduleRebuild() {
    this.later('rebuild', TIMINGS.discoveryDebounce, () => this.rebuild());
  }

  /** The boards heard as Gladys devices (Discovery), then the status and the badges. */
  async rebuild({ force = false } = {}) {
    const devices = [...this.units.values()]
      .filter((unit) => unit.heard)
      .map((unit) => buildDevice(this.gladys, unit, this.config.language));
    const list = this.keepCreatedFeatures(devices);
    const json = JSON.stringify(list);
    if (force || json !== this.publishedDevices) {
      this.publishedDevices = json;
      await this.gladys
        .publishDiscoveredDevices(list)
        .catch((err) => this.logger.warn(`Publishing the devices failed: ${err.message}`));
    }
    await this.updateStatus();
    await this.publishAllTransports();
  }

  /**
   * A device the user created never loses a feature (the core would show
   * "Update" and drop its history): the features of the created device that
   * the new build lacks are kept as they are.
   */
  keepCreatedFeatures(devices) {
    const created = new Map((this.gladys.devices ?? []).map((d) => [d.external_id, d]));
    return devices.map((device) => {
      const old = created.get(device.external_id);
      if (!old) {
        return device;
      }
      const ids = new Set(device.features.map((f) => f.external_id));
      const kept = (old.features ?? [])
        .filter((f) => typeof f.external_id === 'string' && !ids.has(f.external_id))
        .map((f) => {
          const copy = {};
          for (const key of [
            'name',
            'external_id',
            'category',
            'type',
            'unit',
            'min',
            'max',
            'read_only',
            'has_feedback',
            'keep_history',
            'supported_options',
          ]) {
            if (f[key] !== undefined && f[key] !== null) {
              copy[key] = f[key];
            }
          }
          return copy;
        });
      return kept.length === 0 ? device : { ...device, features: [...device.features, ...kept] };
    });
  }

  /** The user created (or updated) a device: its current values are sent, dated. */
  async deviceCreated(device) {
    this.refreshCreated();
    this.transports.delete(device?.external_id);
    const unit = [...this.units.values()].find((u) => u.ids.device === device?.external_id);
    for (const [key, entry] of unit?.values ?? []) {
      if (entry.current) {
        this.known.delete(unit.ids.feature(key));
        this.send(unit, key, entry, { dated: true });
      }
    }
    await this.publishAllTransports().catch(() => {});
  }

  async deviceDeleted(device) {
    this.refreshCreated();
    if (typeof device?.external_id === 'string') {
      this.transports.delete(device.external_id);
      this.publisher.forget(device.external_id);
      for (const id of this.known.keys()) {
        if (id.startsWith(`${device.external_id}:`)) {
          this.known.delete(id);
        }
      }
    }
  }

  /** Gladys asks for the devices: the list now. */
  async scan() {
    await this.rebuild({ force: true });
  }

  // --- Transport badge -------------------------------------------------------------------

  /**
   * Local once proven, unreachable once known to be (the board gone, the
   * broker lost, its topic no longer configured); in between, the badge stays
   * as it was.
   */
  async publishAllTransports() {
    const units = new Map([...this.units.values()].map((unit) => [unit.ids.device, unit]));
    const entries = [];
    for (const device of this.gladys.devices ?? []) {
      const id = device.external_id;
      if (!this.isOurs(device)) {
        continue;
      }
      const unit = units.get(id);
      let transport = DEVICE_TRANSPORTS.UNREACHABLE;
      if (this.client?.connected && unit && unit.announced !== false) {
        transport = unit.proof ? DEVICE_TRANSPORTS.LOCAL : undefined;
      }
      if (transport !== undefined && this.transports.get(id) !== transport) {
        this.transports.set(id, transport);
        entries.push({ external_id: id, transport });
      }
    }
    for (let i = 0; i < entries.length; i += 100) {
      await this.gladys
        .publishTransports(entries.slice(i, i + 100))
        .catch((err) => this.logger.warn(`Transport badges failed: ${err.message}`));
    }
  }

  // --- Commands ----------------------------------------------------------------------------

  error(text) {
    return new Error(word(text, this.config.language));
  }

  /**
   * A command of Gladys. Resolves when the board published the state asked
   * for; otherwise rejects with what is known, within TIMINGS.commandAnswerBy.
   */
  async setValue(_device, feature, raw) {
    const received = this.monotonic();
    const id = feature?.external_id;
    const key = typeof id === 'string' ? id.slice(id.lastIndexOf(':') + 1) : undefined;
    const find = () => [...this.units.values()].find((u) => key && u.ids.feature(key) === id);
    let unit = find();
    const off = key === FEATURES.POWER && (raw === 0 || raw === '0');
    if (!off && !this.config.allowCommands) {
      throw this.error(ERRORS.disabled);
    }
    if (!unit) {
      throw this.error(this.config.problem ? ERRORS.notConfigured : ERRORS.unknownUnit);
    }
    const command = commandOf(key, raw, unit);
    if (command.error) {
      throw this.error(
        command.error === 'outOfRange'
          ? ERRORS.outOfRange(SETPOINT.min, SETPOINT.max)
          : ERRORS[command.error],
      );
    }
    if (off && !this.client?.connected) {
      const sent = unit.sent.get(key);
      await this.reconnectFor(received + TIMINGS.commandConnectBy);
      if (unit.sent.get(key) !== sent) {
        // A newer command of this on/off left meanwhile.
        throw this.error(ERRORS.replacedUnsent);
      }
      // The configuration may have been saved meanwhile.
      unit = find();
      if (!unit) {
        throw this.error(ERRORS.unknownUnit);
      }
    }
    if (!this.client?.connected) {
      throw this.error(
        this.credKey !== undefined && this.credKey === this.refusedKey
          ? ERRORS.refusedByBroker
          : ERRORS.noBroker,
      );
    }
    if (!off && (!unit.heard || unit.announced === false)) {
      throw this.error(unit.heard ? ERRORS.boardGone : ERRORS.boardUnheard);
    }
    await this.transmit(unit, key, command, received + TIMINGS.commandAnswerBy);
  }

  /**
   * The broker connected before `deadline` (monotonic), for an "off": a try
   * under way is waited for, a planned one (reconnection, pause) is made now.
   * Credentials already refused are never sent again.
   */
  async reconnectFor(deadline) {
    if (this.config.problem || this.stopped || this.credKey === this.refusedKey) {
      return;
    }
    const { promise, resolve } = Promise.withResolvers();
    this.connectWaiters.add(resolve);
    const timer = this.timers.setTimeout(() => resolve(false), deadline - this.monotonic());
    if (!this.attempting) {
      if (this.pauseDue > this.monotonic()) {
        // In the pause after two unanswered connections: one try, then the pause again.
        this.unanswered = 1;
      }
      this.connectNow();
    }
    await promise;
    this.timers.clearTimeout(timer);
    this.connectWaiters.delete(resolve);
  }

  /** The messages of a command, published at once, then what the board makes of them. */
  async transmit(unit, key, command, deadline) {
    const at = this.monotonic();
    // Whether a command sent just before may still change what is read now.
    const unsettled = [key, ...(key === FEATURES.POWER ? [FEATURES.MODE] : [])].some((other) => {
      const last = unit.sent.get(other);
      return (
        last &&
        !last.confirmed &&
        (other !== key || last.value !== command.value) &&
        at - last.at < TIMINGS.commandEcho
      );
    });
    const before = unit.values.get(key);
    const already = Boolean(before?.current && command.matches(before.value.state) && !unsettled);
    const record = { value: command.value, at, confirmed: false };
    unit.sent.set(key, record);
    unit.waiting.get(key)?.replaced();

    const { promise, resolve } = Promise.withResolvers();
    let reply;
    const waiter = {
      seen: (state) => command.matches(state) && resolve('seen'),
      replied: (text) => {
        reply = text;
      },
      replaced: () => resolve('replaced'),
      lost: () => resolve('lost'),
    };
    unit.waiting.set(key, waiter);
    const timer = this.timers.setTimeout(() => resolve('timeout'), deadline - at);
    const sends = command.messages.map(([topic, payload]) =>
      publishOnce(this.client, `${unit.base}/set/${topic}`, payload),
    );
    const answers = [];
    for (const send of sends) {
      send.done.then((answer) => {
        answers.push(answer);
        if (already && answer.code === 0) {
          resolve('seen');
        } else if (answers.length === sends.length && !answers.some((a) => a.code === 0)) {
          // None was taken: nothing to wait for.
          resolve('untaken');
        }
      });
    }
    const outcome = await promise;
    this.timers.clearTimeout(timer);
    if (unit.waiting.get(key) === waiter) {
      unit.waiting.delete(key);
    }
    for (const send of sends) {
      send.cancel();
    }
    if (outcome === 'seen') {
      record.confirmed = true;
      return;
    }
    throw this.error(this.failure(outcome, answers, reply));
  }

  failure(outcome, answers, reply) {
    if (outcome === 'replaced') {
      return ERRORS.replaced;
    }
    if (outcome === 'untaken') {
      if (answers.some((a) => a.lost)) {
        return ERRORS.lost;
      }
      if (answers.some((a) => a.code === 16)) {
        return ERRORS.nobody;
      }
      const denied = answers.find((a) => a.code >= 128);
      return denied ? ERRORS.denied(denied.code) : ERRORS.noBroker;
    }
    if (outcome === 'lost') {
      return ERRORS.lost;
    }
    if (reply === 'unknown command' || reply === 'invalid parameter') {
      return ERRORS.boardReply(reply);
    }
    return ERRORS.unconfirmed;
  }

  // --- The "Test the connection" button ---------------------------------------------------

  async testConnection() {
    // The cooldown first: a burst of clicks never reaches the broker either.
    const mono = this.monotonic();
    if (this.lastTest !== undefined && mono - this.lastTest < TIMINGS.testCooldown) {
      return TEST.tooSoon;
    }
    this.lastTest = mono;
    // The saved configuration as it is now (never an older copy).
    const raw = await this.gladys.getConfig().catch(() => this.rawConfig ?? {});
    const config = normalizeConfig(raw);
    if (config.problem) {
      return T.problem(config.problem);
    }
    const answer = await this.probe(config);
    const stopped = this.refusedKey !== undefined || this.pauseDue > this.monotonic();
    if (answer.reached && (stopped || this.memory?.pause.failures > 0)) {
      // The credentials work again: the integration reconnects.
      await this.forgetFailures();
      await this.start(raw);
    } else if (
      answer.refused &&
      !this.client?.connected &&
      credentialsKey(config) === this.credKey
    ) {
      // A clear refusal: the main connection does not send them once more.
      await this.onRefused(answer.refused);
    }
    return answer.text;
  }

  /** A second, short connection, which only listens: { text, reached, refused }. */
  probe(config) {
    const { promise, resolve } = Promise.withResolvers();
    let probe;
    let timer;
    let done = false;
    let protocolVersion = this.protocolVersion;
    /** base topic -> what was heard: 'live' | 'announced' | 'gone' | 'heard' */
    const seen = new Map();
    const drop = () => {
      probe?.removeAllListeners?.();
      probe?.on?.('error', () => {});
      probe?.end(true);
    };
    const finish = (result) => {
      if (!done) {
        done = true;
        this.timers.clearTimeout(timer);
        drop();
        resolve(result);
      }
    };
    const listened = () =>
      finish({ text: TEST.ok(config.bases.map((base) => [base, seen.get(base)])), reached: true });
    const open = () => {
      try {
        probe = this.connect(config, { protocolVersion });
      } catch (err) {
        finish({ text: TEST.failed(errorReason(err)) });
        return;
      }
      probe.on('error', (err) => {
        if (isProtocolRefusal(err) && protocolVersion === 5) {
          protocolVersion = 4;
          drop();
          open();
          return;
        }
        const reason = errorReason(err);
        finish(
          isRefusal(err)
            ? { text: TEST.refused(reason), refused: reason }
            : { text: TEST.failed(reason) },
        );
      });
      // Closed without a word: answered now, the credentials are not sent a second time.
      probe.on('close', () => finish({ text: TEST.failed('the broker closed the connection') }));
      probe.on('message', (name, payload, packet) => {
        const info = parseTopic(name, config.bases);
        const text = payloadText(payload);
        if (!info || !text) {
          return;
        }
        const was = seen.get(info.base);
        if (info.fromUnit && packet?.retain !== true) {
          seen.set(info.base, 'live');
        } else if (info.topic === CONNECTED) {
          seen.set(info.base, text === '0' ? 'gone' : was === 'live' ? was : 'announced');
        } else {
          seen.set(info.base, was ?? 'heard');
        }
        if (config.bases.every((base) => ['live', 'gone'].includes(seen.get(base)))) {
          listened();
        }
      });
      probe.on('connect', () => {
        this.timers.clearTimeout(timer);
        timer = this.timers.setTimeout(listened, TIMINGS.testListen);
        probe.subscribe(config.bases.flatMap(filtersOf), { qos: 0 });
      });
    };
    timer = this.timers.setTimeout(
      () => finish({ text: TEST.failed('timeout') }),
      TIMINGS.connectTimeout + 1000,
    );
    open();
    return promise;
  }
}
