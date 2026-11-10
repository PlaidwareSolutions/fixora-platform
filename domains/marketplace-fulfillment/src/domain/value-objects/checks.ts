import { isRecord } from '@fixora/shared-types';

/**
 * Input checks shared by the repositories (the FIX-SUP-001 pattern). A malformed value is the
 * caller's `TypeError` before any statement; the message names the operation and the field, never
 * the value, so an identifier or a position cannot reach an error or a log.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const CODE = /^[A-Z][A-Z0-9_]{0,63}$/;
const COMMAND = /^[A-Za-z][A-Za-z0-9]{0,63}$/;
const ZIP = /^[0-9]{5}$/;

export const isUuid = (value: unknown): value is string =>
  typeof value === 'string' && UUID.test(value);
/** An opaque upper-case code (trade, outcome, decision, reason, ETA source). */
export const isCode = (value: unknown): value is string =>
  typeof value === 'string' && CODE.test(value);
export const isCommandName = (value: unknown): value is string =>
  typeof value === 'string' && COMMAND.test(value);
export const isZip = (value: unknown): value is string =>
  typeof value === 'string' && ZIP.test(value);
export const isVersionNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;
export const isPositiveInteger = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;
export const isDate = (value: unknown): value is Date =>
  value instanceof Date && !Number.isNaN(value.getTime());
export const isLatitude = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= -90 && value <= 90;
export const isLongitude = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= -180 && value <= 180;
export { isRecord };

export function assertThat(
  condition: boolean,
  operation: string,
  field: string,
  rule: string,
): void {
  if (!condition) throw new TypeError(`${operation}: ${field} must be ${rule}`);
}
