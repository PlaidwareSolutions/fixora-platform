import { isRecord } from '@fixora/shared-types';

/**
 * Input checks shared by the repositories (the FIX-ECO-001 D-21 and FIX-GROW-001 D-21 pattern;
 * FIX-INT-001 decision D-17). A malformed value is the caller's `TypeError` before any statement;
 * the message names the operation and the field, never the value, so a user id or a case id cannot
 * reach an error or a log. The same rules are named CHECKs of the `_intelligence-foundation.sql`
 * migration. There is no display name or other text field: every text value is a code (OD-W9-14,
 * structured fields only; the FIX-GROW-001 review m-4 lesson).
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const CODE = /^[A-Z][A-Z0-9_]{0,63}$/;
const COMMAND = /^[A-Za-z][A-Za-z0-9]{0,63}$/;
/** PostgreSQL `integer`. */
const MAX_INTEGER = 2_147_483_647;

export const isUuid = (value: unknown): value is string =>
  typeof value === 'string' && UUID.test(value);
/** An opaque upper-case code: a key, a fact or event type, a variant, a stage outcome. */
export const isCode = (value: unknown): value is string =>
  typeof value === 'string' && CODE.test(value);
export const isCommandName = (value: unknown): value is string =>
  typeof value === 'string' && COMMAND.test(value);
export const isVersionNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 1 && value <= MAX_INTEGER;
/** A count: a whole number from 0 that fits PostgreSQL `integer`. */
export const isCount = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= MAX_INTEGER;
export const isDate = (value: unknown): value is Date =>
  value instanceof Date && !Number.isNaN(value.getTime());
/**
 * A model confidence, as Diagnosis & AI records it: a finite number from 0 to 1 with at most four
 * decimal places, which `numeric(5, 4)` stores exactly and a JavaScript number reads back unchanged
 * (review m-2): a finer value is refused, never rounded.
 */
export const isConfidence = (value: unknown): value is number =>
  typeof value === 'number' &&
  Number.isFinite(value) &&
  value >= 0 &&
  value <= 1 &&
  Number(value.toFixed(4)) === value;
export const isPositiveLimit = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 1 && value <= 1000;

export { isRecord };

export function assertThat(
  condition: boolean,
  operation: string,
  field: string,
  rule: string,
): void {
  if (!condition) throw new TypeError(`${operation}: ${field} must be ${rule}`);
}
