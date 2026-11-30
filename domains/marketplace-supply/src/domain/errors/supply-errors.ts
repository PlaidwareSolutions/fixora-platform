import { defineError } from '@fixora/platform-errors';

const OWNER = 'FIX-SUP-001';

/**
 * The stable errors of the Marketplace Supply repositories (FIX-SUP-001 decision D-21). Messages are
 * fixed text and no error carries `details` that could hold an id, a licence or a name. A stale save
 * is `VERSION_CONFLICT` of `@fixora/platform-database` (409, `details.current_version`), not a domain
 * code. FIX-SUP-002 lists these in the API contract.
 */

export const SUPPLY_CONTRACTOR_NOT_FOUND = defineError({
  code: 'SUPPLY_CONTRACTOR_NOT_FOUND',
  category: 'NOT_FOUND',
  status: 404,
  retryable: false,
  message: 'The contractor was not found.',
  owner: OWNER,
});

export const SUPPLY_TECHNICIAN_NOT_FOUND = defineError({
  code: 'SUPPLY_TECHNICIAN_NOT_FOUND',
  category: 'NOT_FOUND',
  status: 404,
  retryable: false,
  message: 'The technician was not found.',
  owner: OWNER,
});

export const SUPPLY_CREDENTIAL_NOT_FOUND = defineError({
  code: 'SUPPLY_CREDENTIAL_NOT_FOUND',
  category: 'NOT_FOUND',
  status: 404,
  retryable: false,
  message: 'The credential was not found.',
  owner: OWNER,
});

export const SUPPLY_EVIDENCE_NOT_FOUND = defineError({
  code: 'SUPPLY_EVIDENCE_NOT_FOUND',
  category: 'NOT_FOUND',
  status: 404,
  retryable: false,
  message: 'The evidence object was not found.',
  owner: OWNER,
});

/** Only an active object still waiting for its upload can be confirmed. */
export const SUPPLY_EVIDENCE_NOT_PENDING = defineError({
  code: 'SUPPLY_EVIDENCE_NOT_PENDING',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'The evidence object is not waiting for an upload.',
  owner: OWNER,
});

/**
 * A write met a record that already holds the place it names: a code already used, a user already a
 * technician of the contractor, a zone already listed, or an id a retried create already holds. The
 * caller re-reads and decides; nothing was written.
 */
export const SUPPLY_WRITE_CONFLICT = defineError({
  code: 'SUPPLY_WRITE_CONFLICT',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'The supply record conflicts with one that already exists.',
  owner: OWNER,
});

/**
 * PostgreSQL refused a supply write that no repository outcome expects: a CHECK, NOT NULL, unique or
 * foreign key, or a guard trigger. The FIX-DATA-003 error stays on `cause` with its constraint name
 * for server-side diagnosis; the unit of work rolls back.
 */
export const SUPPLY_WRITE_REJECTED = defineError({
  code: 'SUPPLY_WRITE_REJECTED',
  category: 'INTERNAL',
  status: 500,
  retryable: false,
  message: 'A supply record could not be written.',
  owner: OWNER,
});

export const SUPPLY_ERRORS = Object.freeze([
  SUPPLY_CONTRACTOR_NOT_FOUND,
  SUPPLY_TECHNICIAN_NOT_FOUND,
  SUPPLY_CREDENTIAL_NOT_FOUND,
  SUPPLY_EVIDENCE_NOT_FOUND,
  SUPPLY_EVIDENCE_NOT_PENDING,
  SUPPLY_WRITE_CONFLICT,
  SUPPLY_WRITE_REJECTED,
]);

const TRANSITION_OWNER = 'FIX-SUP-003';

/**
 * The stable refusals of the FIX-SUP-003 operations (decision D-13). Messages are fixed text; the
 * only `details` are closed vocabulary values and codes (a state, an operation name, a reason code),
 * never an id, a licence, a policy number or a name. Each refusal writes nothing.
 */

/** A (state, operation) pair that is not in the transition table, or a terminal state left. */
export const SUPPLY_INVALID_STATE_TRANSITION = defineError({
  code: 'SUPPLY_INVALID_STATE_TRANSITION',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'The operation is not allowed in the current state.',
  owner: TRANSITION_OWNER,
  description: 'details.from and details.operation name the state and the operation.',
});

/** An operation id was already used for a different operation on the aggregate. */
export const SUPPLY_IDEMPOTENCY_MISMATCH = defineError({
  code: 'SUPPLY_IDEMPOTENCY_MISMATCH',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'The operation id was used for a different operation.',
  owner: TRANSITION_OWNER,
});

/** G-2: the step's gate answered no. `details.reason_codes` holds the policy's codes. */
export const SUPPLY_STEP_GATE_NOT_SATISFIED = defineError({
  code: 'SUPPLY_STEP_GATE_NOT_SATISFIED',
  category: 'POLICY',
  status: 422,
  retryable: false,
  message: 'The requirements of this onboarding step are not met.',
  owner: TRANSITION_OWNER,
});

/** G-2: no clear answer, which fails closed to a person (specification section 17). */
export const SUPPLY_STEP_GATE_UNDETERMINED = defineError({
  code: 'SUPPLY_STEP_GATE_UNDETERMINED',
  category: 'POLICY',
  status: 422,
  retryable: false,
  message: 'This onboarding step could not be decided and needs review.',
  owner: TRANSITION_OWNER,
  description: 'details.ops_review is true: the command layer routes the case to a person.',
});

/** G-3, invariant 4: the decider acts for the subject's contractor, or is the technician. */
export const SUPPLY_SELF_APPROVAL_REFUSED = defineError({
  code: 'SUPPLY_SELF_APPROVAL_REFUSED',
  category: 'POLICY',
  status: 403,
  retryable: false,
  message: 'This decision must be made by someone independent of the contractor.',
  owner: TRANSITION_OWNER,
});

/** G-3: the decider's scope could not be read, so independence cannot be shown. */
export const SUPPLY_DECIDER_SCOPE_UNKNOWN = defineError({
  code: 'SUPPLY_DECIDER_SCOPE_UNKNOWN',
  category: 'POLICY',
  status: 403,
  retryable: false,
  message: 'The independence of this decision could not be confirmed.',
  owner: TRANSITION_OWNER,
});

/** G-4: `details.reason_codes` holds the closed eligibility reasons. */
export const SUPPLY_NOT_ELIGIBLE = defineError({
  code: 'SUPPLY_NOT_ELIGIBLE',
  category: 'POLICY',
  status: 422,
  retryable: false,
  message: 'The technician does not meet the eligibility requirements.',
  owner: TRANSITION_OWNER,
});

/** G-5: no expiry, or one already past (OD-SUP-003-03). */
export const SUPPLY_CREDENTIAL_EXPIRY_INVALID = defineError({
  code: 'SUPPLY_CREDENTIAL_EXPIRY_INVALID',
  category: 'VALIDATION',
  status: 422,
  retryable: false,
  message: 'A verified credential needs an expiry date in the future.',
  owner: TRANSITION_OWNER,
});

/** G-5: no active evidence object with a verified upload. */
export const SUPPLY_CREDENTIAL_EVIDENCE_MISSING = defineError({
  code: 'SUPPLY_CREDENTIAL_EVIDENCE_MISSING',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'The credential has no confirmed evidence to verify.',
  owner: TRANSITION_OWNER,
});

/** G-7: the expiry time has not passed. */
export const SUPPLY_CREDENTIAL_NOT_EXPIRED = defineError({
  code: 'SUPPLY_CREDENTIAL_NOT_EXPIRED',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'The credential has not reached its expiry time.',
  owner: TRANSITION_OWNER,
});

export const SUPPLY_TRANSITION_ERRORS = Object.freeze([
  SUPPLY_INVALID_STATE_TRANSITION,
  SUPPLY_IDEMPOTENCY_MISMATCH,
  SUPPLY_STEP_GATE_NOT_SATISFIED,
  SUPPLY_STEP_GATE_UNDETERMINED,
  SUPPLY_SELF_APPROVAL_REFUSED,
  SUPPLY_DECIDER_SCOPE_UNKNOWN,
  SUPPLY_NOT_ELIGIBLE,
  SUPPLY_CREDENTIAL_EXPIRY_INVALID,
  SUPPLY_CREDENTIAL_EVIDENCE_MISSING,
  SUPPLY_CREDENTIAL_NOT_EXPIRED,
]);

const APPLICATION_OWNER = 'FIX-SUP-002';

/**
 * The stable refusals of the FIX-SUP-002 command and query layer (decision D-17). Messages are fixed
 * text; the only `details` are closed values (a field name, a state, a reason code), never an id, a
 * licence, a policy number, a name or a link. Each refusal writes nothing.
 */

/** A body, id or field that is malformed. `details.fields` names the fields, sorted. */
export const SUPPLY_REQUEST_INVALID = defineError({
  code: 'SUPPLY_REQUEST_INVALID',
  category: 'VALIDATION',
  status: 400,
  retryable: false,
  message: 'The request is not valid.',
  owner: APPLICATION_OWNER,
  description: 'details.fields lists the offending fields.',
});

/** A skill, trade or service region the request names does not exist. Checked before any write. */
export const SUPPLY_REFERENCE_UNKNOWN = defineError({
  code: 'SUPPLY_REFERENCE_UNKNOWN',
  category: 'VALIDATION',
  status: 422,
  retryable: false,
  message: 'The request names a skill, trade or region that does not exist.',
  owner: APPLICATION_OWNER,
  description: 'details.fields lists the offending fields.',
});

/** A self route was called by someone other than the technician, or the caller cannot decide this. */
export const SUPPLY_ACTOR_NOT_PERMITTED = defineError({
  code: 'SUPPLY_ACTOR_NOT_PERMITTED',
  category: 'AUTH',
  status: 403,
  retryable: false,
  message: 'This action is not permitted for the caller.',
  owner: APPLICATION_OWNER,
});

/** Only an invited technician with no person attached can have its profile started. */
export const SUPPLY_PROFILE_NOT_CLAIMABLE = defineError({
  code: 'SUPPLY_PROFILE_NOT_CLAIMABLE',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'This technician invitation cannot be used to start a profile.',
  owner: APPLICATION_OWNER,
});

/** Skills cannot change once the technician is in review or later (decision D-14). */
export const SUPPLY_SKILLS_LOCKED = defineError({
  code: 'SUPPLY_SKILLS_LOCKED',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'The skills of a technician cannot change once the profile is in review.',
  owner: APPLICATION_OWNER,
});

/** Activation needs an approved service profile (business plan section 8.8). */
export const SUPPLY_SERVICE_PROFILE_NOT_APPROVED = defineError({
  code: 'SUPPLY_SERVICE_PROFILE_NOT_APPROVED',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'The service profile of the technician is not approved.',
  owner: APPLICATION_OWNER,
});

/** No object store is composed in this deployment: no evidence can be requested or confirmed. */
export const SUPPLY_STORAGE_UNAVAILABLE = defineError({
  code: 'SUPPLY_STORAGE_UNAVAILABLE',
  category: 'PROVIDER',
  status: 503,
  retryable: true,
  message: 'Document storage is not available.',
  owner: APPLICATION_OWNER,
});

/** OD-SUP-002-01: the evidence file types and size limits are not set, so no upload is issued. */
export const SUPPLY_EVIDENCE_LIMITS_NOT_SET = defineError({
  code: 'SUPPLY_EVIDENCE_LIMITS_NOT_SET',
  category: 'POLICY',
  status: 422,
  retryable: false,
  message: 'The limits for credential documents are not set.',
  owner: APPLICATION_OWNER,
});

export const SUPPLY_EVIDENCE_LIMIT_EXCEEDED = defineError({
  code: 'SUPPLY_EVIDENCE_LIMIT_EXCEEDED',
  category: 'VALIDATION',
  status: 422,
  retryable: false,
  message: 'The document is not an allowed type or is too large.',
  owner: APPLICATION_OWNER,
});

/** The object is not in storage yet (or the store could not say, which is a provider failure). */
export const SUPPLY_EVIDENCE_NOT_UPLOADED = defineError({
  code: 'SUPPLY_EVIDENCE_NOT_UPLOADED',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'The document has not been uploaded.',
  owner: APPLICATION_OWNER,
});

/** Too many upload slots of one credential are waiting for their upload (an implementation bound). */
export const SUPPLY_EVIDENCE_SLOTS_FULL = defineError({
  code: 'SUPPLY_EVIDENCE_SLOTS_FULL',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'This credential already has too many documents waiting to be uploaded.',
  owner: APPLICATION_OWNER,
});

/** The stored object differs from what was announced; the row is rejected. */
export const SUPPLY_EVIDENCE_MISMATCH = defineError({
  code: 'SUPPLY_EVIDENCE_MISMATCH',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'The uploaded document does not match what was announced.',
  owner: APPLICATION_OWNER,
});

/** A credential has one holder: a technician of the contractor, or the contractor itself. */
export const SUPPLY_CREDENTIAL_HOLDER_INVALID = defineError({
  code: 'SUPPLY_CREDENTIAL_HOLDER_INVALID',
  category: 'VALIDATION',
  status: 422,
  retryable: false,
  message: 'This kind of credential cannot be held this way.',
  owner: APPLICATION_OWNER,
});

/**
 * FIX-SUP-004 M-1: the credential code is a caller-supplied, pattern-checked string that leaves Supply
 * in events, so it must not be the licence or policy number typed into the code field.
 */
export const SUPPLY_CREDENTIAL_CODE_IS_NUMBER = defineError({
  code: 'SUPPLY_CREDENTIAL_CODE_IS_NUMBER',
  category: 'VALIDATION',
  status: 422,
  retryable: false,
  message: 'The credential code must be a code, not the licence or policy number.',
  owner: APPLICATION_OWNER,
});

/** OD-W3-04: no background-check provider is chosen, so no outcome can be read. */
export const SUPPLY_BACKGROUND_CHECK_UNAVAILABLE = defineError({
  code: 'SUPPLY_BACKGROUND_CHECK_UNAVAILABLE',
  category: 'INTEGRATION',
  status: 503,
  retryable: false,
  message: 'The background check could not be read.',
  owner: APPLICATION_OWNER,
});

/** OD-W3-01: no agreement version is active (counsel has not answered), so nothing can be accepted. */
export const SUPPLY_AGREEMENT_NOT_AVAILABLE = defineError({
  code: 'SUPPLY_AGREEMENT_NOT_AVAILABLE',
  category: 'POLICY',
  status: 422,
  retryable: false,
  message: 'The contractor agreement is not available yet.',
  owner: APPLICATION_OWNER,
});

/** The version the caller was shown is no longer the active one; it must read the agreement again. */
export const SUPPLY_AGREEMENT_VERSION_STALE = defineError({
  code: 'SUPPLY_AGREEMENT_VERSION_STALE',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'The agreement has changed. Read it again before accepting.',
  owner: APPLICATION_OWNER,
});

/**
 * FIX-SUP-007 (OD-W8-23 A): the request adds a retired trade or skill to a record (a new choice). A
 * retired code the record already holds may stay on a replace; only an addition is refused.
 */
export const SUPPLY_REFERENCE_RETIRED = defineError({
  code: 'SUPPLY_REFERENCE_RETIRED',
  category: 'VALIDATION',
  status: 422,
  retryable: false,
  message: 'The request names a trade or skill that is retired and cannot be chosen again.',
  owner: APPLICATION_OWNER,
  description: 'details.fields lists the offending fields.',
});

/**
 * FIX-SUP-007 (plan D-3): a credential's evidence is read by a reviewer only while a decision on it is
 * open (`SUBMITTED` or `VERIFYING`).
 */
export const SUPPLY_CREDENTIAL_NOT_UNDER_REVIEW = defineError({
  code: 'SUPPLY_CREDENTIAL_NOT_UNDER_REVIEW',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'The credential is not under review.',
  owner: APPLICATION_OWNER,
});

export const SUPPLY_APPLICATION_ERRORS = Object.freeze([
  SUPPLY_REQUEST_INVALID,
  SUPPLY_REFERENCE_UNKNOWN,
  SUPPLY_ACTOR_NOT_PERMITTED,
  SUPPLY_PROFILE_NOT_CLAIMABLE,
  SUPPLY_SKILLS_LOCKED,
  SUPPLY_SERVICE_PROFILE_NOT_APPROVED,
  SUPPLY_STORAGE_UNAVAILABLE,
  SUPPLY_EVIDENCE_LIMITS_NOT_SET,
  SUPPLY_EVIDENCE_LIMIT_EXCEEDED,
  SUPPLY_EVIDENCE_NOT_UPLOADED,
  SUPPLY_EVIDENCE_SLOTS_FULL,
  SUPPLY_EVIDENCE_MISMATCH,
  SUPPLY_CREDENTIAL_HOLDER_INVALID,
  SUPPLY_CREDENTIAL_CODE_IS_NUMBER,
  SUPPLY_BACKGROUND_CHECK_UNAVAILABLE,
  SUPPLY_AGREEMENT_NOT_AVAILABLE,
  SUPPLY_AGREEMENT_VERSION_STALE,
  SUPPLY_REFERENCE_RETIRED,
  SUPPLY_CREDENTIAL_NOT_UNDER_REVIEW,
]);
