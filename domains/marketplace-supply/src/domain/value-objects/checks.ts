import { isRecord } from '@fixora/shared-types';

/**
 * Input checks shared by the repositories (the FIX-DIAG-001 pattern). A malformed value is the
 * caller's `TypeError` before any statement; the message names the operation and the field, never
 * the value, so a licence number, a policy number or a name cannot reach an error or a log.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const TOKEN = /^[a-z][a-z0-9._-]{0,63}$/;
const CODE = /^[A-Z][A-Z0-9_]{0,63}$/;
const COMMAND = /^[A-Za-z][A-Za-z0-9]{0,63}$/;
const CONTENT_TYPE = /^[a-z0-9][a-z0-9!#$&^_.+-]{0,126}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,126}$/;
const BUCKET = /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/;
const JURISDICTION = /^[A-Z]{2}-[A-Z0-9]{1,3}$/;
const ZIP = /^[0-9]{5}$/;

export const isUuid = (value: unknown): value is string =>
  typeof value === 'string' && UUID.test(value);
/** A lower-case token (the opaque background-check provider key). */
export const isToken = (value: unknown): value is string =>
  typeof value === 'string' && TOKEN.test(value);
/** An opaque upper-case code (trade, skill, credential, equipment, preference, training, outcome). */
export const isCode = (value: unknown): value is string =>
  typeof value === 'string' && CODE.test(value);
export const isCommandName = (value: unknown): value is string =>
  typeof value === 'string' && COMMAND.test(value);
export const isContentType = (value: unknown): value is string =>
  typeof value === 'string' && CONTENT_TYPE.test(value);
export const isBucket = (value: unknown): value is string =>
  typeof value === 'string' && BUCKET.test(value);
export const isJurisdiction = (value: unknown): value is string =>
  typeof value === 'string' && JURISDICTION.test(value);
export const isZip = (value: unknown): value is string =>
  typeof value === 'string' && ZIP.test(value);
export const isSizeBytes = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
export const isVersionNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;
export const isDate = (value: unknown): value is Date =>
  value instanceof Date && !Number.isNaN(value.getTime());
export { isRecord };

/** Text of 1 to `max` characters, well-formed UTF-16, holding no control character. */
/** An agreement version label (FIX-CON-002): a short token, never wording. */
export const VERSION_LABEL = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

export function isText(value: unknown, max: number): value is string {
  return (
    typeof value === 'string' &&
    value.length <= max &&
    value.trim() !== '' &&
    value.isWellFormed() &&
    !/\p{Cc}/u.test(value)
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
