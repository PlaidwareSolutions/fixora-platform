import { isRecord } from '@fixora/shared-types';

/**
 * Input checks shared by the repositories (the FIX-SVC-001 D-22 pattern; FIX-ENG-001 decision
 * D-21). A malformed value is the caller's `TypeError` before any statement; the message names the
 * operation and the field, never the value, so an identifier, a provider reference or template
 * wording cannot reach an error or a log. The same bounds are named CHECKs of migration `0059`.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const CODE = /^[A-Z][A-Z0-9_]{0,63}$/;
const COMMAND = /^[A-Za-z][A-Za-z0-9]{0,63}$/;
/** Customer & Identity's key format for a topic (migration 0006), at most 64 characters. */
const TOPIC = /^[a-z][a-z0-9]*(_[a-z0-9]+)*$/;
// control characters other than tab, line feed and carriage return
// eslint-disable-next-line no-control-regex
const FORBIDDEN_CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
// every control character: a one-line value
// eslint-disable-next-line no-control-regex
const ANY_CONTROL = /[\u0000-\u001f\u007f]/;
// every C0 and C1 control character: an opaque external token
// eslint-disable-next-line no-control-regex
const TOKEN_FORBIDDEN = /[\u0000-\u001f\u007f-\u009f]/;

/**
 * The longest template body, in code points: a storage bound, not a product rule, equal to the
 * largest free-text bound already in the repository (the Diagnosis human-review `notes`,
 * `maxLength: 4000`, and FIX-SVC-001 D-22).
 */
export const MAX_TEXT_LENGTH = 4000;
/** The longest one-line template subject, in code points: FIX-SVC-001's short-identifier bound. */
export const MAX_LINE_LENGTH = 200;
/**
 * The longest provider reference, in code points: the bound of the opaque external token
 * `service.completion_evidence.checksum` (migration 0053).
 */
export const MAX_PROVIDER_REFERENCE_LENGTH = 256;
/** The longest topic key: Customer & Identity's key bound (migration 0006). */
export const MAX_TOPIC_LENGTH = 64;

const codePoints = (value: string): number => Array.from(value).length;

export const isUuid = (value: unknown): value is string =>
  typeof value === 'string' && UUID.test(value);
/** An opaque upper-case code (notification type, template key, record type, outcome, reason). */
export const isCode = (value: unknown): value is string =>
  typeof value === 'string' && CODE.test(value);
export const isCommandName = (value: unknown): value is string =>
  typeof value === 'string' && COMMAND.test(value);
export const isTopic = (value: unknown): value is string =>
  typeof value === 'string' && value.length <= MAX_TOPIC_LENGTH && TOPIC.test(value);
export const isVersionNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;
export const isDate = (value: unknown): value is Date =>
  value instanceof Date && !Number.isNaN(value.getTime());
export const isBoolean = (value: unknown): value is boolean => typeof value === 'boolean';

/**
 * Text of 1 to `MAX_TEXT_LENGTH` code points with at least one non-whitespace character and no
 * control character but tab, line feed and carriage return (the `~ '\S'` rule of migrations 0006,
 * 0010 and 0053).
 */
export function isText(value: unknown): value is string {
  if (typeof value !== 'string' || FORBIDDEN_CONTROL.test(value) || !/\S/u.test(value))
    return false;
  const length = codePoints(value);
  return length >= 1 && length <= MAX_TEXT_LENGTH;
}

/** One line of 1 to `MAX_LINE_LENGTH` code points with a non-whitespace character and no control character. */
export function isLine(value: unknown): value is string {
  if (typeof value !== 'string' || ANY_CONTROL.test(value) || !/\S/u.test(value)) return false;
  const length = codePoints(value);
  return length >= 1 && length <= MAX_LINE_LENGTH;
}

/** An opaque provider token of 1 to 256 code points with a non-whitespace character and no control character. */
export function isProviderReference(value: unknown): value is string {
  if (typeof value !== 'string' || TOKEN_FORBIDDEN.test(value) || !/\S/u.test(value)) return false;
  const length = codePoints(value);
  return length >= 1 && length <= MAX_PROVIDER_REFERENCE_LENGTH;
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
