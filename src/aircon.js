// -----------------------------------------------------------------------------
// One MHI-AC-Ctrl board (one indoor unit) -> one Gladys device: the topics it
// publishes read strictly, and the messages a Gladys command turns into (pure).
//
// Topics and payloads: SW-Configuration.md of MHI-AC-Ctrl (MIT), with the
// defaults of its MHI-AC-Ctrl.h, checked in its source code. Below the prefix:
//   Power On|Off · Mode Auto|Dry|Cool|Fan|Heat (and Off, see below)
//   Tsetpoint 18..30 · Fan 1..4|Auto · Vanes 1..4|Swing|? · VanesLR 1..7|Swing
//   Troom, Tds1820, OpData/OUTDOOR (°C) · Errorcode 0..255
//   connected 1|0 (0 is the Last Will) · Version · cmd_received
// and commands on `set/<topic>`. A payload that is not exactly one of those is
// unknown, never a 0.
//
// A firmware built with POWERON_WHEN_CHANGING_MODE (made for Home Assistant)
// has no `set/Power` at all: `set/Mode Off` turns off, `set/Mode <mode>` turns
// on, and `Mode` is "Off" while the unit is off.
// -----------------------------------------------------------------------------

import {
  DEVICE_FEATURE_CATEGORIES as C,
  DEVICE_FEATURE_TYPES as T,
  DEVICE_FEATURE_UNITS as U,
} from '@gladysassistant/integration-sdk';
import {
  AC_FAN_SPEED,
  AC_MODE,
  AC_SWING,
  DEVICE_TYPE,
  FEATURES,
  LIMITS,
  SETPOINT,
} from './constants.js';
import {
  DEVICE_NAME,
  ERROR_TEXTS,
  FAN_NAMES,
  FEATURE_NAMES,
  MODE_NAMES,
  SWING_H_NAMES,
  SWING_V_NAMES,
  word,
} from './i18n.js';
import { unitId } from './identity.js';

/** [payload, Gladys value], in display order. */
export const MODES = [
  ['Auto', AC_MODE.AUTO],
  ['Cool', AC_MODE.COOLING],
  ['Heat', AC_MODE.HEATING],
  ['Dry', AC_MODE.DRYING],
  ['Fan', AC_MODE.FAN],
];
/** Four speeds, lowest to highest, on the seven of Gladys: the order is kept. */
export const FANS = [
  ['Auto', AC_FAN_SPEED.AUTO],
  ['1', AC_FAN_SPEED.LOW],
  ['2', AC_FAN_SPEED.LOW_MID],
  ['3', AC_FAN_SPEED.MID_HIGH],
  ['4', AC_FAN_SPEED.HIGH],
];
export const VANES = [
  ['Swing', AC_SWING.SWING],
  ['1', AC_SWING.POSITION_1],
  ['2', AC_SWING.POSITION_2],
  ['3', AC_SWING.POSITION_3],
  ['4', AC_SWING.POSITION_4],
];
/** Seven positions: 6 and 7 are 8 and 9 (the 7 of Gladys is "opposite swing"). */
export const VANES_LR = [
  ['Swing', AC_SWING.SWING],
  ['1', AC_SWING.POSITION_1],
  ['2', AC_SWING.POSITION_2],
  ['3', AC_SWING.POSITION_3],
  ['4', AC_SWING.POSITION_4],
  ['5', AC_SWING.POSITION_5],
  ['6', 8],
  ['7', 9],
];
const POWERS = [
  ['On', 1],
  ['Off', 0],
];
const ENUMS = {
  [FEATURES.MODE]: MODES,
  [FEATURES.FAN]: FANS,
  [FEATURES.SWING_V]: VANES,
  [FEATURES.SWING_H]: VANES_LR,
};

/** A plain decimal number between `min` and `max`, else undefined ('' included). */
export function decimal(text, min, max) {
  if (!/^-?\d{1,3}(?:\.\d{1,3})?$/.test(text)) {
    return undefined;
  }
  const n = Number(text);
  return n >= min && n <= max ? n : undefined;
}
const state = (n) => (n === undefined ? undefined : { state: n });
const number = (min, max) => (text) => state(decimal(text, min, max));
const choice = (table) => (text) => state(table.find(([payload]) => payload === text)?.[1]);

/**
 * `Troom` is one byte, (byte - 61) / 4: -15.25 and 48.5 are its 0x00 and 0xff, a
 * value not read rather than a temperature.
 *
 * topic -> { key, parse }. `parse` gives { state } or { code } (the error, put
 * into words when sent), or undefined: unknown.
 */
export const TOPICS = {
  Power: { key: FEATURES.POWER, parse: choice(POWERS) },
  Mode: { key: FEATURES.MODE, parse: choice(MODES) },
  Tsetpoint: { key: FEATURES.SETPOINT, parse: number(10, 35) },
  Fan: { key: FEATURES.FAN, parse: choice(FANS) },
  Vanes: { key: FEATURES.SWING_V, parse: choice(VANES) },
  VanesLR: { key: FEATURES.SWING_H, parse: choice(VANES_LR) },
  Troom: { key: FEATURES.INDOOR, parse: number(-15, 48.25) },
  Errorcode: {
    key: FEATURES.ERROR,
    parse: (text) => {
      const code = /^\d{1,3}$/.test(text) ? Number(text) : undefined;
      return code <= 255 ? { code } : undefined;
    },
  },
  'OpData/OUTDOOR': { key: FEATURES.OUTDOOR, parse: number(-50, 60) },
  Tds1820: { key: FEATURES.PROBE, parse: number(-40, 85) },
};

/** Always published by the firmware; the other features only exist once seen. */
export const CORE_KEYS = [
  FEATURES.POWER,
  FEATURES.MODE,
  FEATURES.SETPOINT,
  FEATURES.FAN,
  FEATURES.SWING_V,
  FEATURES.INDOOR,
  FEATURES.ERROR,
];
export const KEYS = Object.values(FEATURES);
export const MEASUREMENTS = new Set([FEATURES.INDOOR, FEATURES.OUTDOOR, FEATURES.PROBE]);

/** About the board, not the air conditioner: they do not prove the unit is read. */
export const CONNECTED = 'connected';
export const VERSION = 'Version';
export const REPLY = 'cmd_received';
export const REPLIES = { OK: 'o.k.', UNKNOWN: 'unknown command', INVALID: 'invalid parameter' };
const BOARD_TOPICS = [CONNECTED, VERSION, REPLY];
/** Operating data: any of it, live, proves that the board still reads the unit. */
const OPDATA = 'OpData/';

/** What is subscribed to for one board: never `#`, never `set/`. */
export const filtersOf = (base) =>
  [
    ...BOARD_TOPICS,
    ...Object.keys(TOPICS).filter((topic) => !topic.startsWith(OPDATA)),
    `${OPDATA}+`,
  ].map((topic) => `${base}/${topic}`);

/**
 * { base, topic } of a message of one of `bases`, else undefined; `fromUnit`:
 * it comes from the air conditioner itself (the probe is on the board).
 */
export function parseTopic(name, bases) {
  for (const base of bases) {
    if (!name.startsWith(`${base}/`)) {
      continue;
    }
    const topic = name.slice(base.length + 1);
    if (/^OpData\/[^/]+$/.test(topic)) {
      return { base, topic, fromUnit: true };
    }
    if (Object.hasOwn(TOPICS, topic)) {
      return { base, topic, fromUnit: topic !== 'Tds1820' };
    }
    if (BOARD_TOPICS.includes(topic)) {
      return { base, topic, fromUnit: false };
    }
  }
  return undefined;
}

/** "2.8", "2.7R4": short and plain, else undefined. */
export const parseVersion = (text) => (/^[\w.+ -]{1,30}$/.test(text) ? text.trim() : undefined);

// --- The device ----------------------------------------------------------------

const command = (definition) => ({
  read_only: false,
  has_feedback: true,
  keep_history: true,
  ...definition,
});
const temperature = {
  category: C.TEMPERATURE_SENSOR,
  type: T.SENSOR.DECIMAL,
  unit: U.CELSIUS,
  min: -50,
  max: 85,
  read_only: true,
  has_feedback: false,
  keep_history: true,
};
const list = (type, table, names, language) => {
  const values = table.map(([, value]) => value);
  return command({
    category: C.AIR_CONDITIONING,
    type,
    min: Math.min(...values),
    max: Math.max(...values),
    supported_options: table.map(([payload, value], index) => ({
      value,
      label: word(names[payload], language),
      sort_order: index,
    })),
  });
};

const DEFINITIONS = {
  [FEATURES.POWER]: () =>
    command({ category: C.AIR_CONDITIONING, type: T.AIR_CONDITIONING.BINARY, min: 0, max: 1 }),
  [FEATURES.MODE]: (lang) => list(T.AIR_CONDITIONING.MODE, MODES, MODE_NAMES, lang),
  [FEATURES.SETPOINT]: () =>
    command({
      category: C.AIR_CONDITIONING,
      type: T.AIR_CONDITIONING.TARGET_TEMPERATURE,
      unit: U.CELSIUS,
      min: SETPOINT.min,
      max: SETPOINT.max,
    }),
  [FEATURES.FAN]: (lang) => list(T.AIR_CONDITIONING.FAN_SPEED, FANS, FAN_NAMES, lang),
  [FEATURES.SWING_V]: (lang) => list(T.AIR_CONDITIONING.SWING_VERTICAL, VANES, SWING_V_NAMES, lang),
  [FEATURES.SWING_H]: (lang) =>
    list(T.AIR_CONDITIONING.SWING_HORIZONTAL, VANES_LR, SWING_H_NAMES, lang),
  [FEATURES.INDOOR]: () => temperature,
  [FEATURES.OUTDOOR]: () => temperature,
  [FEATURES.PROBE]: () => temperature,
  [FEATURES.ERROR]: () => ({
    category: C.TEXT,
    type: T.TEXT.TEXT,
    min: 0,
    max: 0,
    read_only: true,
    has_feedback: false,
    keep_history: false,
  }),
};

export const idsOf = (gladys, base) => gladys.externalIds(DEVICE_TYPE, unitId(base));

/** The Gladys device of a board; `seen`: the optional features it published. */
export function buildDevice(gladys, { base, seen = new Set(), version }, language) {
  const ids = idsOf(gladys, base);
  return {
    name: word(DEVICE_NAME(base), language).slice(0, 80),
    external_id: ids.device,
    model: 'MHI-AC-Ctrl',
    should_poll: false,
    features: KEYS.filter((key) => CORE_KEYS.includes(key) || seen.has(key)).map((key) => ({
      name: word(FEATURE_NAMES[key], language),
      external_id: ids.feature(key),
      ...DEFINITIONS[key](language),
    })),
    params: [
      { name: 'topic', value: base },
      ...(version ? [{ name: 'firmware', value: version }] : []),
    ],
  };
}

/** What is sent to Gladys for a value read: the error code is put into words. */
export const published = (value, language) =>
  value.code === undefined
    ? value
    : { text: word(value.code === 0 ? ERROR_TEXTS.none : ERROR_TEXTS.code(value.code), language) };

// --- The commands ----------------------------------------------------------------

/** A command value, strictly: a finite number, or a text that is exactly one. */
export function strictNumber(value) {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : undefined;
  }
  return typeof value === 'string' ? decimal(value, -999, 999) : undefined;
}

/**
 * The messages of a command: { value, messages: [[topic, payload]], matches },
 * or { error }. `matches(n)`: whether the state the board publishes back is
 * what was asked.
 *
 * Off is sent both ways (`Power` then `Mode`): each kind of firmware obeys one
 * and answers the other with an error that changes nothing, and no guess about
 * the firmware can then make an "off" fail. `byMode`: known to be built with
 * POWERON_WHEN_CHANGING_MODE, it only turns on by a mode.
 */
export function commandOf(key, raw, { byMode = false, lastMode } = {}) {
  const n = strictNumber(raw);
  if (n === undefined) {
    return { error: 'badValue' };
  }
  const exact = (state) => state === n;
  if (key === FEATURES.POWER) {
    if (n === 0) {
      return {
        value: 0,
        matches: exact,
        messages: [
          ['Power', 'Off'],
          ['Mode', 'Off'],
        ],
      };
    }
    if (n !== 1) {
      return { error: 'badValue' };
    }
    if (!byMode) {
      return { value: 1, matches: exact, messages: [['Power', 'On']] };
    }
    const mode = MODES.find(([, value]) => value === lastMode)?.[0];
    return mode
      ? { value: 1, matches: exact, messages: [['Mode', mode]] }
      : { error: 'chooseMode' };
  }
  if (key === FEATURES.SETPOINT) {
    const rounded = Math.round(n / SETPOINT.step) * SETPOINT.step;
    if (n < SETPOINT.min || n > SETPOINT.max) {
      return { error: 'outOfRange' };
    }
    return {
      value: rounded,
      // The unit works in whole degrees: 20.5 may come back as 21 (documented).
      matches: (state) => state === rounded || state === Math.ceil(rounded),
      messages: [['Tsetpoint', rounded.toFixed(1)]],
    };
  }
  const table = Object.hasOwn(ENUMS, key) ? ENUMS[key] : undefined;
  if (!table) {
    return { error: 'readOnly' };
  }
  const payload = table.find(([, value]) => value === n)?.[0];
  const topic = Object.keys(TOPICS).find((name) => TOPICS[name].key === key);
  return payload === undefined
    ? { error: 'badValue' }
    : { value: n, matches: exact, messages: [[topic, payload]] };
}

/** The payload as a short text, or undefined (too large, not UTF-8). */
const decoder = new TextDecoder('utf-8', { fatal: true });
export function payloadText(payload) {
  if (!payload || payload.length > LIMITS.payloadBytes) {
    return undefined;
  }
  try {
    return decoder.decode(payload).trim();
  } catch {
    return undefined;
  }
}
