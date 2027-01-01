// -----------------------------------------------------------------------------
// The id of a device and the mark of refused credentials.
//
// The firmware publishes no serial number: an air conditioner is known by the
// topic prefix of its board, unique on a broker by construction (two boards
// sharing one would mix their values). The id is a digest of it, because a
// prefix may hold characters an external id can not. Frozen forever: another
// prefix is another device; another broker or address is not.
// -----------------------------------------------------------------------------

import { createHash, createHmac } from 'node:crypto';

/** The platform id of the board publishing under `base` ("MHI-AC-Ctrl"). */
export const unitId = (base) =>
  createHash('sha256').update(`mhi-ac-ctrl\n${base}`).digest('hex').slice(0, 12);

const digest = (salt, label, text) =>
  createHmac('sha256', Buffer.from(salt, 'hex')).update(`${label}\n${text}`).digest();

/**
 * The mark of refused credentials: two bytes of independent digests. Too
 * short to find the password again (a dictionary leaves one word in 65536),
 * enough to recognize the same ones after a restart.
 */
export const refusedMark = (salt, credentials) => [
  digest(salt, 'refused-1', credentials)[0],
  digest(salt, 'refused-2', credentials)[0],
];

export const sameMark = (a, b) => Boolean(a && b) && a[0] === b[0] && a[1] === b[1];
