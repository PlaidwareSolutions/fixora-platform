import { isRecord } from '@fixora/shared-types';

/**
 * Input checks shared by the repositories (the FIX-ENG-001 D-21 pattern; FIX-ECO-001 decisions D-7,
 * D-8, D-21). A malformed value is the caller's `TypeError` before any statement; the message names
 * the operation and the field, never the value, so a variable name, a URL or an external id cannot
 * reach an error or a log. The same rules are named CHECKs of the `_ecosystem-foundation.sql`
 * migration.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const CODE = /^[A-Z][A-Z0-9_]{0,63}$/;
const COMMAND = /^[A-Za-z][A-Za-z0-9]{0,63}$/;
/** The webhook provider-label format (`platform/webhooks/src/verifier.ts`). */
const LABEL = /^[a-z0-9][a-z0-9-]*$/;
/** Decision D-7 (G-ECO-001-1): a Railway variable name with a prefix no platform variable carries. */
const VARIABLE_NAME = /^INTEGRATION_SECRET_[A-Z0-9]+(_[A-Z0-9]+)*$/;
/** Decision D-8: https, a host with no user information, optional :443, a path, no query or fragment. */
const URL_SHAPE = /^https:\/\/[A-Za-z0-9.-]+(:443)?(\/[A-Za-z0-9._~!$&'()*+,;=:@%/-]*)?$/;
// every C0 and C1 control character
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;

/** The longest label (partner key, adapter key, external source, sync key): the provider-label bound. */
export const MAX_LABEL_LENGTH = 64;
/** The longest display name, in code points: FIX-SVC-001's short-identifier bound. */
export const MAX_NAME_LENGTH = 200;
/** The longest opaque external token: the bound of `service.completion_evidence.checksum` (0053). */
export const MAX_TOKEN_LENGTH = 256;
/**
 * The longest credential variable name: 64 characters, so after the 19-character prefix a full
 * 256-bit secret written as hex (64) or base32 (52) cannot fit in the name (FIX-ECO-001 D-7, review
 * D5). Residual risk: a shorter upper-case secret could still be typed as a name; the name is
 * CONFIDENTIAL and never logged, and FIX-ECO-002 resolves it only as a variable name.
 */
export const MAX_VARIABLE_NAME_LENGTH = 64;
/** The shortest and longest stored endpoint URL: engineering storage bounds, not product rules. */
export const MIN_URL_LENGTH = 12;
export const MAX_URL_LENGTH = 2048;

const codePoints = (value: string): number => Array.from(value).length;

export const isUuid = (value: unknown): value is string =>
  typeof value === 'string' && UUID.test(value);
/** An opaque upper-case code (a reason code). */
export const isCode = (value: unknown): value is string =>
  typeof value === 'string' && CODE.test(value);
export const isCommandName = (value: unknown): value is string =>
  typeof value === 'string' && COMMAND.test(value);
export const isLabel = (value: unknown): value is string =>
  typeof value === 'string' && value.length <= MAX_LABEL_LENGTH && LABEL.test(value);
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

/** An opaque external token of 1 to 256 code points with a non-whitespace character and no control character. */
export function isExternalToken(value: unknown): value is string {
  if (typeof value !== 'string' || CONTROL.test(value) || !/\S/u.test(value)) return false;
  const length = codePoints(value);
  return length >= 1 && length <= MAX_TOKEN_LENGTH;
}

/** The name of a Railway variable holding an integration secret, never the secret (invariant 5). */
export const isVariableName = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= MAX_VARIABLE_NAME_LENGTH &&
  VARIABLE_NAME.test(value);

/** A stored endpoint address: the storage rule only; the destination guard is FIX-ECO-006's. */
export const isEndpointUrl = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length >= MIN_URL_LENGTH &&
  value.length <= MAX_URL_LENGTH &&
  URL_SHAPE.test(value);

export { isRecord };

export function assertThat(
  condition: boolean,
  operation: string,
  field: string,
  rule: string,
): void {
  if (!condition) throw new TypeError(`${operation}: ${field} must be ${rule}`);
}
