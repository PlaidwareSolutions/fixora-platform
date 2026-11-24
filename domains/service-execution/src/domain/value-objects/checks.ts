import { isRecord } from '@fixora/shared-types';

/**
 * Input checks shared by the repositories (the FIX-SUP-001 and FIX-FUL-001 pattern; FIX-SVC-001
 * decision D-22). A malformed value is the caller's `TypeError` before any statement; the message
 * names the operation and the field, never the value, so an identifier or a technician's text
 * cannot reach an error or a log. The same bounds are named CHECKs of migration `0053`.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const CODE = /^[A-Z][A-Z0-9_]{0,63}$/;
const COMMAND = /^[A-Za-z][A-Za-z0-9]{0,63}$/;
const BUCKET = /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/;
const CONTENT_TYPE = /^[a-z0-9][a-z0-9!#$&^_.+-]{0,126}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,126}$/;
// control characters other than tab, line feed and carriage return
// eslint-disable-next-line no-control-regex
const FORBIDDEN_CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
// eslint-disable-next-line no-control-regex
const CHECKSUM_FORBIDDEN = /[\u0000-\u001f\u007f-\u009f]/;

/**
 * The longest free text a row holds (finding, scope, task, part, outcome summary), in code points:
 * a storage bound, not a product rule, equal to the largest free-text bound already in the API
 * contract (the Diagnosis human-review `notes`, `maxLength: 4000`).
 */
export const MAX_TEXT_LENGTH = 4000;
/** The longest short identifier (manufacturer, model number, serial number), in code points. */
export const MAX_IDENTIFIER_LENGTH = 200;

export const isUuid = (value: unknown): value is string =>
  typeof value === 'string' && UUID.test(value);
/** An opaque upper-case code (outcome). */
export const isCode = (value: unknown): value is string =>
  typeof value === 'string' && CODE.test(value);
export const isCommandName = (value: unknown): value is string =>
  typeof value === 'string' && COMMAND.test(value);
export const isVersionNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;
export const isPositiveInteger = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;
export const isDate = (value: unknown): value is Date =>
  value instanceof Date && !Number.isNaN(value.getTime());
export const isBucket = (value: unknown): value is string =>
  typeof value === 'string' && BUCKET.test(value);
export const isContentType = (value: unknown): value is string =>
  typeof value === 'string' && CONTENT_TYPE.test(value);
export const isChecksum = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length >= 1 &&
  value.length <= 256 &&
  !CHECKSUM_FORBIDDEN.test(value);

/**
 * Text of 1 to `max` code points with at least one non-whitespace character and no control
 * character but tab, line feed and carriage return (the `~ '\S'` rule of migrations 0006 and 0010).
 */
export function isText(value: unknown, max: number = MAX_TEXT_LENGTH): value is string {
  if (typeof value !== 'string' || FORBIDDEN_CONTROL.test(value) || !/\S/u.test(value))
    return false;
  // code points, as PostgreSQL's char_length counts them
  const length = Array.from(value).length;
  return length >= 1 && length <= max;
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
