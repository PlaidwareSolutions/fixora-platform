import { createHash } from 'node:crypto';

import { isUuid } from './checks.js';

/** A name-based (version 5 layout) uuid: an ordinary uuid that is a pure function of `name`. */
export function uuidFromName(name: string): string {
  const bytes = createHash('sha256').update(name).digest().subarray(0, 16);
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x50;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

/**
 * The operation id of one step that follows another under a base id (FIX-DIAG-007 D-1, D-9): the
 * orchestrator derives every step of a delivery from the event id, and a command that runs two
 * transitions derives the second from the request's id. A function of the two, never random, so a
 * retry carries the ids of the first run and a different base or step gives a different id.
 */
export function stepOperationId(base: string, step: string): string {
  if (!isUuid(base)) throw new TypeError('stepOperationId: base must be a lowercase uuid');
  if (!/^[a-z][a-z0-9-]{0,63}$/.test(step)) throw new TypeError('stepOperationId: unknown step');
  return uuidFromName(`fixora.diagnosis.step:${base}:${step}`);
}
