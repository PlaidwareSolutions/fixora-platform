import type {
  ExpectedVersionRequest,
  OverrideEligibilityBlockRequest,
  ReasonedVersionRequest,
  RecordBackgroundCheckRequest,
} from '@fixora/api-client';

/**
 * The request bodies of the credential review commands (FIX-OPSW-007 D-5, D-7). Each is exactly the
 * contract's shape. The local checks are the limits the server states (the reason-code pattern of
 * every Supply reason, the override reason's 1 to 1,000 characters with no control character), so a
 * body the server would refuse for its shape is never sent; every other rule is the server's.
 */

/** The pattern of every Supply reason code (`readReasonCode`). */
export const CODE_PATTERN = /^[A-Z][A-Z0-9_]{0,63}$/;
/** The contract's pattern of a background-check provider key (`RecordBackgroundCheckRequest`). */
export const PROVIDER_KEY_PATTERN = /^[a-z][a-z0-9._-]{0,63}$/;
export const MAX_REASON_LENGTH = 1000;
/** The contract's `maxLength` of a provider reference. */
export const MAX_PROVIDER_REFERENCE_LENGTH = 256;

/** Code points, as PostgreSQL's `length()` and the server count them: a surrogate pair is one. */
const codePoints = (text: string): number =>
  text.replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g, '_').length;

/** A C0 or C1 control character (a line break or tab included), as the servers test it. */
const CONTROL = /\p{Cc}/u;

/**
 * The override reason as Trust & Risk checks it (`transitionReason`): non-blank, at most 1,000 code
 * points, no control character, so a line break is refused and the field is one line.
 */
export const reasonTextValid = (text: string): boolean =>
  text.trim() !== '' && codePoints(text) <= MAX_REASON_LENGTH && !CONTROL.test(text);

/** A provider's reference as the server checks it: 1 to 256 characters, no control character. */
export const providerReferenceValid = (text: string): boolean =>
  text.length > 0 && text.length <= MAX_PROVIDER_REFERENCE_LENGTH && !CONTROL.test(text);

export const CLEAR_REASON_CODES = Object.freeze([
  'MANUAL_STAFF_CLEAR',
  'ISSUED_IN_ERROR',
  'CREDENTIAL_RENEWED',
] as const satisfies readonly OverrideEligibilityBlockRequest['clear_reason_code'][]);

export type ClearReasonCode = (typeof CLEAR_REASON_CODES)[number];

export const isClearReason = (value: string): value is ClearReasonCode =>
  (CLEAR_REASON_CODES as readonly string[]).includes(value);

export const versionBody = (expectedVersion: number): ExpectedVersionRequest => ({
  expected_version: expectedVersion,
});

export const reasonedBody = (
  expectedVersion: number,
  reasonCode: string,
): ReasonedVersionRequest => ({ expected_version: expectedVersion, reason_code: reasonCode });

export const backgroundCheckBody = (
  providerKey: string,
  providerReference: string,
): RecordBackgroundCheckRequest => ({
  provider_key: providerKey,
  provider_reference: providerReference,
});

export const overrideBody = (
  clearReasonCode: ClearReasonCode,
  reason: string,
): OverrideEligibilityBlockRequest => ({ clear_reason_code: clearReasonCode, reason });

/** A technician id in the address: a uuid, or nothing is read. */
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
