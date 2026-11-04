import { isRecord } from '@fixora/shared-types';

/**
 * Input checks shared by the repositories (FIX-DIAG-001 decision D-19). A malformed value is the
 * caller's `TypeError` before any statement; the message names the operation and the field, never
 * the value, so media, transcript and answer text cannot reach an error or a log.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const TOKEN = /^[a-z][a-z0-9._-]{0,63}$/;
const CODE = /^[A-Z][A-Z0-9_]{0,63}$/;
const COMMAND = /^[A-Z][A-Za-z0-9]{0,63}$/;
const CHECKSUM = /^[0-9a-f]{64}$/;
const CONTENT_TYPE = /^[a-z0-9][a-z0-9!#$&^_.+-]{0,126}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,126}$/;
const BUCKET = /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/;

export const isUuid = (value: unknown): value is string =>
  typeof value === 'string' && UUID.test(value);
/** A lower-case token (provider, model, prompt, rule and question keys). */
export const isToken = (value: unknown): value is string =>
  typeof value === 'string' && TOKEN.test(value);
/** An opaque upper-case code (hypothesis, finding and recommendation codes). */
export const isCode = (value: unknown): value is string =>
  typeof value === 'string' && CODE.test(value);
export const isCommandName = (value: unknown): value is string =>
  typeof value === 'string' && COMMAND.test(value);
export const isChecksum = (value: unknown): value is string =>
  typeof value === 'string' && CHECKSUM.test(value);
export const isContentType = (value: unknown): value is string =>
  typeof value === 'string' && CONTENT_TYPE.test(value);
export const isBucket = (value: unknown): value is string =>
  typeof value === 'string' && BUCKET.test(value);
export const isPositiveInt = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 1 && value <= 2_147_483_647;
export const isSizeBytes = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
/** A confidence on the 0..1 scale. */
export const isConfidence = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1;
export const isDate = (value: unknown): value is Date =>
  value instanceof Date && !Number.isNaN(value.getTime());
export { isRecord };

/** Text of 1 to `max` characters, well-formed UTF-16, holding no NUL. */
export function isText(value: unknown, max: number): value is string {
  return (
    typeof value === 'string' &&
    value.length >= 1 &&
    value.length <= max &&
    value.isWellFormed() &&
    !value.includes('\u0000')
  );
}

export function assertThat(
  condition: boolean,
  operation: string,
  field: string,
  rule: string,
): void {
  if (!condition) throw new TypeError(`${operation}: ${field} must be ${rule}`);
}
