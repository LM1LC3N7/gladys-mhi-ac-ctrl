// -----------------------------------------------------------------------------
// Keys shared with the manifest (frozen: users store them in their scenes and
// configuration) and the tuning of the integration.
// -----------------------------------------------------------------------------

export const SECOND = 1000;
export const MINUTE = 60 * SECOND;
export const HOUR = 60 * MINUTE;

/** Manifest `actions` keys. */
export const ACTIONS = {
  TEST: 'test_connection',
};

/** The `type` part of the external ids: ext:<selector>:mhi:<id> (forever). */
export const DEVICE_TYPE = 'mhi';

/** The feature keys (the last part of the external ids): frozen. */
export const FEATURES = {
  POWER: 'binary',
  MODE: 'mode',
  SETPOINT: 'target-temperature',
  FAN: 'fan-speed',
  SWING_V: 'swing-vertical',
  SWING_H: 'swing-horizontal',
  INDOOR: 'indoor-temperature',
  OUTDOOR: 'outdoor-temperature',
  PROBE: 'probe-temperature',
  ERROR: 'error-code',
};

/** Gladys core values (server/utils/constants.js; the SDK does not export them). */
export const AC_MODE = { AUTO: 0, COOLING: 1, HEATING: 2, DRYING: 3, FAN: 4 };
export const AC_FAN_SPEED = { AUTO: 0, LOW: 1, LOW_MID: 2, MID: 3, MID_HIGH: 4, HIGH: 5 };
export const AC_SWING = {
  SWING: 1,
  POSITION_1: 2,
  POSITION_2: 3,
  POSITION_3: 4,
  POSITION_4: 5,
  POSITION_5: 6,
};

/** The setpoints the firmware takes (SW-Configuration.md, "Tsetpoint"), in °C. */
export const SETPOINT = { min: 18, max: 30, step: 0.5 };

export const LIMITS = {
  /** Gladys accepts 300 states per minute: a margin for the other paths. */
  statesPerMinute: 250,
  /** The largest MQTT packet accepted from the broker (the values of the board are a few bytes). */
  packetBytes: 64 * 1024,
  /** A payload read as a value: the firmware never sends more than 50 characters. */
  payloadBytes: 128,
  /** Air conditioners followed at once. */
  units: 16,
  /**
   * Publications of an "off" without a proof of the board: in one series (5 s: a
   * board subscribes at most a few hundred ms after it says it connects)...
   */
  offSeries: 20,
  /**
   * ...and in all: six series. A board or a broker that came back more often than
   * that within two minutes, and never answered, will not obey the next one.
   */
  offSends: 120,
  /** One topic prefix (the firmware has 100 characters for a whole topic). */
  prefix: 90,
};

export const TIMINGS = {
  /** Broker connection timeout. */
  connectTimeout: 10 * SECOND,
  /** Delay between two reconnection attempts to an unreachable broker. */
  reconnectPeriod: 10 * SECOND,
  /** ...and this often after a few failed attempts in a row. */
  reconnectSlow: MINUTE,
  /** The pending states are sent at this pace. */
  flushInterval: SECOND,
  /** A measurement (temperatures) is sent at most this often per feature. */
  measurementInterval: 10 * SECOND,
  /** A value sent to Gladys later than this carries the date it was read. */
  lateState: MINUTE,
  /** An unchanged value published again by the board is re-sent after this long. */
  stateHeartbeat: 30 * MINUTE,
  /** A new air conditioner or feature is published to Discovery after this pause. */
  discoveryDebounce: 2 * SECOND,
  /** Nothing from a board this long after the subscription: the status says so. */
  noDataAfter: 30 * SECOND,
  /** A save of /data that failed is tried again this often. */
  tick: MINUTE,
  /** /data may take this long to answer; past it, tried again after `storeRetry`. */
  storeTimeout: 5 * SECOND,
  storeRetry: 10 * SECOND,
  /**
   * The retained values of an air conditioner are taken as current this long
   * after its first live value: the board sends everything again when it
   * connects, and those fresh values must win.
   */
  adoptAfter: 3 * SECOND,
  /**
   * A command is answered by then (Gladys waits 5 s).
   */
  commandAnswerBy: 3_500,
  /**
   * "Off" on a dead connection. Without an acknowledgement after `offAck`, the
   * connection is dropped, once, and the off published again on a new one. An attempt to connect still without an answer after
   * `offAttempt` is replaced, once; a failed one is made again after
   * `offRetry` (`offRetryUnanswered` when the broker closed it without a word).
   */
  offAck: SECOND,
  offAttempt: SECOND,
  offRetry: 250,
  offRetryUnanswered: SECOND,
  /**
   * An off without a proof of the board stays open this long after it was asked
   * for, in memory only; once its command is answered, a broker that is down is
   * tried this often.
   */
  offKeep: 2 * MINUTE,
  offKeptRetry: 2 * SECOND,
  /** An open off is published again this often (LIMITS.offSeries). */
  offAgain: 250,
  /** The board answers a message (`cmd_received`) within this. */
  replyWithin: 5 * SECOND,
  /** Before any command but "off": the broker must answer a ping within this. */
  brokerAnswer: 1_500,
  /** A command not seen applied may still show up: no "already so" meanwhile. */
  commandEcho: 15 * SECOND,
  /** How long the connection test listens. */
  testListen: 5 * SECOND,
  /** Two connection tests at least this far apart. */
  testCooldown: 10 * SECOND,
  /**
   * A broker closing (or leaving unanswered) the connection twice in a row
   * once it received the credentials, without refusing them: the next tries
   * (the last one repeats). A clear refusal has no next try at all.
   */
  unansweredRetry: [15 * MINUTE, HOUR, 6 * HOUR, 24 * HOUR],
  /** The configuration could not be read from Gladys: next tries (the last one repeats). */
  configRetry: [5 * SECOND, 15 * SECOND, MINUTE, 5 * MINUTE],
};
