import type {
  CreateContractorRequest,
  CreateEligibilityBlockRequest,
  ExpectedVersionRequest,
  InviteToOrganizationRequest,
  OverrideEligibilityBlockRequest,
  ReasonedVersionRequest,
  RecordBackgroundCheckRequest,
  ReviseSkillsRequest,
  OverrideAvailabilityRequest,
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

/** The most characters of a company's legal name, as Supply counts them (UTF-16 units). */
export const MAX_COMPANY_NAME_LENGTH = 200;

/** The legal name as Supply checks it: 1 to 200 characters once trimmed, no control character. */
export const companyNameValid = (text: string): boolean => {
  const name = text.trim();
  return name !== '' && name.length <= MAX_COMPANY_NAME_LENGTH && !CONTROL.test(name);
};

/** The trimmed name: the server trims too, so the same name typed again is the same request. */
export const companyBody = (name: string): CreateContractorRequest => ({ legal_name: name.trim() });

/**
 * The one partner role a company's first administrator is invited with. Opaque (ADR-0012 R10): sent as
 * the server's catalog names it, never compared against.
 */
export const invitationBody = (invitedEmail: string): InviteToOrganizationRequest => ({
  role_keys: ['contractor_admin'],
  invited_email: invitedEmail.trim(),
});

/**
 * Whether the text can be the invited person's address, by the server's own shape rule (one `@`, a
 * dot in the domain, no space, at most 254 characters). The server decides; this only keeps a slip of
 * the finger from being sent.
 */
export function invitedEmailValid(text: string): boolean {
  const email = text.trim();
  return email.length <= 254 && /^[^\s@]{1,64}@[^\s@.]+(\.[^\s@.]+)+$/.test(email);
}

export const blockBody = (
  subjectType: CreateEligibilityBlockRequest['subject_type'],
  subjectId: string,
  reason: string,
): CreateEligibilityBlockRequest => ({
  subject_type: subjectType,
  subject_id: subjectId,
  reason,
});

/** The complete set of skills the technician holds afterwards, never only the added ones. */
export const skillsBody = (
  expectedVersion: number,
  skillIds: readonly string[],
  reasonCode: string,
): ReviseSkillsRequest => ({
  expected_version: expectedVersion,
  skill_ids: skillIds,
  reason_code: reasonCode,
});

/** The complete list of times the technician holds afterwards. */
export const availabilityBody = (
  expectedVersion: number,
  windows: OverrideAvailabilityRequest['windows'],
  reasonCode: string,
): OverrideAvailabilityRequest => ({
  expected_version: expectedVersion,
  windows,
  reason_code: reasonCode,
});

/** A technician id in the address: a uuid, or nothing is read. */
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
