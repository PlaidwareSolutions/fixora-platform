import { isRecord } from '@fixora/shared-types';

/**
 * Input checks shared by the repositories (the FIX-ECO-001 D-21 pattern; FIX-GROW-001 decision
 * D-21). A malformed value is the caller's `TypeError` before any statement; the message names the
 * operation and the field, never the value, so a user id, a property id or a segment value cannot
 * reach an error or a log. The same rules are named CHECKs of the `_growth-foundation.sql`
 * migration.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const CODE = /^[A-Z][A-Z0-9_]{0,63}$/;
const COMMAND = /^[A-Za-z][A-Za-z0-9]{0,63}$/;
// every C0 and C1 control character
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;

/** The longest display name, in code points: FIX-SVC-001's short-identifier bound. */
export const MAX_NAME_LENGTH = 200;
/** The longest opaque token (a segment value): the bound of `service.completion_evidence.checksum` (0053). */
export const MAX_TOKEN_LENGTH = 256;

const codePoints = (value: string): number => Array.from(value).length;

export const isUuid = (value: unknown): value is string =>
  typeof value === 'string' && UUID.test(value);
/** An opaque upper-case code (a rule, reason or event-type code). */
export const isCode = (value: unknown): value is string =>
  typeof value === 'string' && CODE.test(value);
export const isCommandName = (value: unknown): value is string =>
  typeof value === 'string' && COMMAND.test(value);
export const isVersionNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;
export const isDate = (value: unknown): value is Date =>
  value instanceof Date && !Number.isNaN(value.getTime());

/** One line of 1 to `MAX_NAME_LENGTH` code points with a non-whitespace character and no control character. */
export function isDisplayName(value: unknown): value is string {
  if (typeof value !== 'string' || CONTROL.test(value) || !/\S/u.test(value)) return false;
  const length = codePoints(value);
  return length >= 1 && length <= MAX_NAME_LENGTH;
}

/** An opaque token of 1 to 256 code points with a non-whitespace character and no control character. */
export function isToken(value: unknown): value is string {
  if (typeof value !== 'string' || CONTROL.test(value) || !/\S/u.test(value)) return false;
  const length = codePoints(value);
  return length >= 1 && length <= MAX_TOKEN_LENGTH;
}

export { isRecord };

export function assertThat(
  condition: boolean,
  operation: string,
  field: string,
  rule: string,
): void {
  if (!condition) throw new TypeError(`${operation}: ${field} must be ${rule}`);
}
