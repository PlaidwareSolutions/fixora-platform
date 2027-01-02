import { defineError } from '@fixora/platform-errors';

const FOUNDATION = 'FIX-RISK-001';
const LIFECYCLE = 'FIX-RISK-003';
const APPLICATION = 'FIX-RISK-002';
const AUTHORING = 'FIX-RISK-005';
const ELIGIBILITY = 'FIX-RISK-010';
const OVERRIDE = 'FIX-RISK-012';
const INCIDENT = 'FIX-RISK-007';
const COMPLAINT = 'FIX-RISK-008';
const CLAIM = 'FIX-RISK-009';
const STAFF_ROUTES = 'FIX-RISK-014';

/**
 * The stable errors of the Trust & Risk domain. FIX-RISK-001 (decisions D3 and D11) defined the
 * foundation's two codes; FIX-RISK-003 (decision D3) defines the lifecycle, invariant and not-found
 * codes; FIX-RISK-002 (decision D18) defines the evaluation codes; each definition keeps its own
 * `owner`; FIX-RISK-005 (decisions D7, D8) defines the two authoring-route codes. A stale save stays
 * the platform `VERSION_CONFLICT` of FIX-API-004. Every code but `RISK_INPUT_SOURCE_UNAVAILABLE` is
 * non-retryable and every message is fixed text.
 * No definition here is raised with `details` naming a scope value, a parameter value, a reason, a
 * subject, an evaluation context or any caller-supplied name: details carry only codes from closed
 * sets, names of parameters declared in a policy's code definition, counts and `v<n>` labels.
 */

/**
 * ADR-0010 PE-2: a version scope with a missing ancestor, a malformed ISO 3166 code, a malformed
 * Market or Service Region identifier, any trade node, or a level that does not exist. Raised by
 * `PolicyScope.create` before any write.
 */
export const POLICY_SCOPE_INVALID = defineError({
  code: 'POLICY_SCOPE_INVALID',
  category: 'VALIDATION',
  status: 400,
  retryable: false,
  message: 'The policy scope is not valid.',
  owner: FOUNDATION,
  description:
    'details.reason is one of missing-ancestor, malformed-country, malformed-state, state-outside-country, malformed-identifier, trade-not-supported, unknown-level or unknown-node (FIX-RISK-005: the authoring route found no Market or Service Region of that identifier and level in Home Intelligence); no input value is echoed.',
});

/**
 * PostgreSQL refused a Trust & Risk write that no repository outcome expects: a `CHECK`, `NOT
 * NULL`, foreign key or unique constraint the repository does not handle with `ON CONFLICT`, or one
 * of the `risk` guard triggers (immutability, no delete, append-only, the lifecycle guards of
 * `0013`). The FIX-DATA-003 error stays on `cause` with its constraint name for server-side
 * diagnosis; no raw `DATABASE_*` code of a rejected write leaves the domain, and the unit of work
 * rolls back. The exclusive-activation refusal is `POLICY_SCOPE_CONFLICT` instead (FIX-RISK-003
 * D9). Serialization and availability failures are not rejections and pass through unchanged.
 */
export const RISK_WRITE_REJECTED = defineError({
  code: 'RISK_WRITE_REJECTED',
  category: 'INTERNAL',
  status: 500,
  retryable: false,
  message: 'A trust and risk record could not be written.',
  owner: FOUNDATION,
});

/**
 * ADR-0010 PE-12: the operation is not a transition from the version's state (for example
 * `RETIRED -> ACTIVE`, `ACTIVE -> APPROVED` or `DRAFT -> ACTIVE`). Raised before any write.
 */
export const POLICY_VERSION_TRANSITION_INVALID = defineError({
  code: 'POLICY_VERSION_TRANSITION_INVALID',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'The policy version cannot make this change from its current state.',
  owner: LIFECYCLE,
  description:
    'details.from is the PE-12 state of the version and details.operation one of create, edit, validate, approve, activate, retire or abandon.',
});

/** ADR-0010 PE-13: the content of a version is fixed once it leaves `DRAFT`; a change needs a new version. */
export const POLICY_VERSION_IMMUTABLE = defineError({
  code: 'POLICY_VERSION_IMMUTABLE',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'The policy version can no longer be edited; create a new version instead.',
  owner: LIFECYCLE,
  description: 'Raised with no details.',
});

/** ADR-0010 PE-15: the version's values do not match its policy's code definition. */
export const POLICY_VERSION_VALUES_INVALID = defineError({
  code: 'POLICY_VERSION_VALUES_INVALID',
  category: 'VALIDATION',
  status: 422,
  retryable: false,
  message: 'The policy version values do not match the policy definition.',
  owner: LIFECYCLE,
  description:
    'details.reason is one of missing-parameter, extra-parameter, wrong-kind, other-policy or value-not-allowed; details.parameters lists declared parameter names only; an undeclared parameter is reported only in details.extraCount, never by name; no value is echoed.',
});

/** ADR-0010 PE-19 with founder decision OD-0010-1: a version's creator may not approve it. */
export const POLICY_APPROVAL_SEPARATION_REQUIRED = defineError({
  code: 'POLICY_APPROVAL_SEPARATION_REQUIRED',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'A policy version must be approved by someone other than its creator.',
  owner: LIFECYCLE,
  description:
    'details.reason is self-approval-environment (Staging or Production) or self-approval-not-sole-holder (Development, where the approver is not the sole holder of the approve permission).',
});

/** ADR-0010 PE-16: the effective window is back-dated or does not end after it starts. */
export const POLICY_EFFECTIVE_WINDOW_INVALID = defineError({
  code: 'POLICY_EFFECTIVE_WINDOW_INVALID',
  category: 'VALIDATION',
  status: 422,
  retryable: false,
  message: 'The effective window of the policy version is not valid.',
  owner: LIFECYCLE,
  description: 'details.reason is back-dated or end-not-after-start; no instant is echoed.',
});

/**
 * ADR-0010 PE-7(a) and (b): the change would leave two `ACTIVE` versions that both apply in an
 * overlapping window with no rule to choose between them. Raised by the domain check, and by
 * `PolicyVersionRepository.save` when the exclusive-activation guard refuses the write (the
 * PostgreSQL error kept on `cause`).
 */
export const POLICY_SCOPE_CONFLICT = defineError({
  code: 'POLICY_SCOPE_CONFLICT',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message:
    'The change conflicts with another active policy version for an overlapping scope and time.',
  owner: LIFECYCLE,
  description:
    'details.rule is exclusive-scope, predecessor-starts-later or incomparable-scopes; details.versions, when present, lists the v<n> labels of the versions in conflict (absent when the database guard refused the write, which names none).',
});

/** A transition that requires a reason was given none, or one outside the bounds. */
export const RISK_TRANSITION_REASON_REQUIRED = defineError({
  code: 'RISK_TRANSITION_REASON_REQUIRED',
  category: 'VALIDATION',
  status: 400,
  retryable: false,
  message: 'A reason is required for this change.',
  owner: LIFECYCLE,
  description:
    'details.reason is missing, too-long or control-character, or fixed-reason-required when the operation accepts only one fixed reason code from this actor (a system actor retiring a version: EFFECTIVE_WINDOW_CLOSED); the given text is never echoed.',
});

/**
 * ADR-0012: the actor may not perform this operation (a system actor only where the operation
 * lists it: retire, and `EvaluatePolicy`). PE-19: a `user` other than the creator may not edit a draft or roll back a version
 * that was never approved.
 */
export const RISK_ACTOR_NOT_PERMITTED = defineError({
  code: 'RISK_ACTOR_NOT_PERMITTED',
  category: 'AUTH',
  status: 403,
  retryable: false,
  message: 'This actor may not make this change.',
  owner: LIFECYCLE,
  description:
    'details.operation is the lifecycle operation, or evaluate for a system actor EvaluatePolicy does not list, and details.actorType is user or system (user: edit, or create by rollback of a never-approved version, by someone other than its creator); the actor id is never echoed.',
});

/** No policy of that name is declared in code (ADR-0010 PE-17). */
export const POLICY_NOT_DECLARED = defineError({
  code: 'POLICY_NOT_DECLARED',
  category: 'NOT_FOUND',
  status: 404,
  retryable: false,
  message: 'The policy was not found.',
  owner: LIFECYCLE,
});

/** The policy is declared in code but has no registered definition row. */
export const POLICY_DEFINITION_NOT_FOUND = defineError({
  code: 'POLICY_DEFINITION_NOT_FOUND',
  category: 'NOT_FOUND',
  status: 404,
  retryable: false,
  message: 'The policy definition was not found.',
  owner: LIFECYCLE,
});

/** No policy version has the given id or label. */
export const POLICY_VERSION_NOT_FOUND = defineError({
  code: 'POLICY_VERSION_NOT_FOUND',
  category: 'NOT_FOUND',
  status: 404,
  retryable: false,
  message: 'The policy version was not found.',
  owner: LIFECYCLE,
});

/** No policy decision has the given id (raised by FIX-RISK-002's `GetPolicyDecision`). */
export const POLICY_DECISION_NOT_FOUND = defineError({
  code: 'POLICY_DECISION_NOT_FOUND',
  category: 'NOT_FOUND',
  status: 404,
  retryable: false,
  message: 'The policy decision was not found.',
  owner: LIFECYCLE,
});

/** No retention hold has the given id. */
export const RETENTION_HOLD_NOT_FOUND = defineError({
  code: 'RETENTION_HOLD_NOT_FOUND',
  category: 'NOT_FOUND',
  status: 404,
  retryable: false,
  message: 'The retention hold was not found.',
  owner: LIFECYCLE,
});

/**
 * The person or home a new hold names is not known to its owning domain (FIX-RISK-005, amendment of
 * 2027-01-02): refused with nothing written. A failed read is `RISK_INPUT_SOURCE_UNAVAILABLE`.
 */
export const RETENTION_HOLD_SUBJECT_UNKNOWN = defineError({
  code: 'RETENTION_HOLD_SUBJECT_UNKNOWN',
  category: 'VALIDATION',
  status: 422,
  retryable: false,
  message: 'No person or home has this id. Check the id and the kind, then try again.',
  owner: AUTHORING,
});

/** The hold is `RELEASED`, which is terminal: it is never released again or reopened. */
export const RETENTION_HOLD_TRANSITION_INVALID = defineError({
  code: 'RETENTION_HOLD_TRANSITION_INVALID',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'The retention hold cannot make this change from its current state.',
  owner: LIFECYCLE,
  description: 'details.from is the hold state and details.operation is release.',
});

/**
 * ADR-0010 PE-25: the evaluation context does not match the closed policy-context schema of the
 * declared policy. Raised by `EvaluatePolicy` before the source is asked or anything is written.
 */
export const POLICY_CONTEXT_INVALID = defineError({
  code: 'POLICY_CONTEXT_INVALID',
  category: 'VALIDATION',
  status: 422,
  retryable: false,
  message: 'The policy evaluation input is not valid.',
  owner: APPLICATION,
  description:
    'details.violation is one of not-object, unknown-property, missing-property, wrong-type, not-in-enum, malformed-identifier, malformed-date or out-of-bounds; no property name or value is echoed.',
});

/**
 * ADR-0011 S3: an `EvaluatePolicy` operation identifier already holds a decision for another
 * policy, subject, scope or context. The stored decision is never returned for a different request.
 */
export const POLICY_DECISION_OPERATION_MISMATCH = defineError({
  code: 'POLICY_DECISION_OPERATION_MISMATCH',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'The operation identifier was already used for a different policy evaluation.',
  owner: APPLICATION,
  description: 'Raised with no details.',
});

/**
 * FIX-RISK-005 decision D7: an authoring request whose body, path or query parameters do not have
 * the closed shape of its route (an unknown key, a wrong type, a malformed identifier or instant).
 * Raised by the request readers of the composition-root entry before any command runs.
 */
export const RISK_REQUEST_INVALID = defineError({
  code: 'RISK_REQUEST_INVALID',
  category: 'VALIDATION',
  status: 400,
  retryable: false,
  message: 'The request is not valid.',
  owner: AUTHORING,
  description:
    'details.fields lists the request field names at fault (body for an unknown key or a body that is not an object); no value or client-sent key is echoed.',
});

/**
 * FIX-RISK-005 decision D8 (ADR-0011 S4, S6): a fact an authoring route reads from another domain
 * as command input could not be read, so the command did not run and nothing was written: the
 * scope's geography path from Home Intelligence, or the approver's sole-holder fact from Customer &
 * Identity. Retryable.
 */
export const RISK_INPUT_SOURCE_UNAVAILABLE = defineError({
  code: 'RISK_INPUT_SOURCE_UNAVAILABLE',
  category: 'INTERNAL',
  status: 503,
  retryable: true,
  message: 'A fact the change depends on could not be read; try again later.',
  owner: AUTHORING,
  description:
    'details.source is geography, sole-holder, work-order, reason-list (FIX-RISK-007), category-list (FIX-RISK-008) or claim-outcomes (FIX-RISK-009).',
});

/** No eligibility block has the given id (FIX-RISK-010 decision D-3). */
export const ELIGIBILITY_BLOCK_NOT_FOUND = defineError({
  code: 'ELIGIBILITY_BLOCK_NOT_FOUND',
  category: 'NOT_FOUND',
  status: 404,
  retryable: false,
  message: 'The eligibility block was not found.',
  owner: ELIGIBILITY,
});

/**
 * The block is not `ACTIVE`, so it cannot be cleared again by another operation (FIX-RISK-010
 * decision D-3): `CLEARED` and `EXPIRED` are terminal. A repeat with the same clear operation id is a
 * replay, not this error.
 */
export const ELIGIBILITY_BLOCK_TRANSITION_INVALID = defineError({
  code: 'ELIGIBILITY_BLOCK_TRANSITION_INVALID',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'The eligibility block cannot make this change from its current state.',
  owner: ELIGIBILITY,
  description: 'details.from is the block status and details.operation is clear.',
});

/**
 * The technician or contractor a staff block names is not known to Marketplace Supply (FIX-RISK-014
 * decision D-4): the create route reads the subject from Supply's facade before the command, and an
 * unknown subject is refused with nothing written. A failed read is `RISK_INPUT_SOURCE_UNAVAILABLE`.
 */
export const ELIGIBILITY_BLOCK_SUBJECT_UNKNOWN = defineError({
  code: 'ELIGIBILITY_BLOCK_SUBJECT_UNKNOWN',
  category: 'VALIDATION',
  status: 422,
  retryable: false,
  message: 'The technician or contractor was not found.',
  owner: STAFF_ROUTES,
});

/**
 * The subject already has an ACTIVE manual staff block (FIX-RISK-014 review item 2, lead-adopted):
 * one person's block on a technician or contractor stands until it is cleared through the override,
 * so a second is refused with nothing written. The database enforces it (the partial unique index
 * `eligibility_blocks_active_manual_key`); a retry of the same request is a replay, not this error.
 */
export const ELIGIBILITY_BLOCK_ALREADY_ACTIVE = defineError({
  code: 'ELIGIBILITY_BLOCK_ALREADY_ACTIVE',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'The technician or contractor already has an active staff block.',
  owner: STAFF_ROUTES,
});

/**
 * The clear reason does not fit the block's reason (FIX-RISK-012 decision D-3, closing FIX-RISK-010
 * N-2): `CREDENTIAL_RENEWED` clears only a credential block. `details` holds the two closed codes.
 */
export const ELIGIBILITY_BLOCK_CLEAR_REASON_MISMATCH = defineError({
  code: 'ELIGIBILITY_BLOCK_CLEAR_REASON_MISMATCH',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'The clear reason does not fit the reason the eligibility block was recorded for.',
  owner: OVERRIDE,
  description:
    'details.block_reason_code and details.clear_reason_code are members of the closed sets; nothing was written.',
});

/**
 * The person acting is the contractor concerned, belongs to it, or is the technician concerned
 * (FIX-RISK-012 decision D-7; invariant 4): never a contractor for themselves, whatever their role is
 * called.
 */
export const OVERRIDE_CONTRACTOR_PERSON_REFUSED = defineError({
  code: 'OVERRIDE_CONTRACTOR_PERSON_REFUSED',
  category: 'POLICY',
  status: 403,
  retryable: false,
  message: 'This override must be made by someone independent of the contractor concerned.',
  owner: OVERRIDE,
});

/**
 * The independence of the override could not be shown (FIX-RISK-012 decision D-7): the scope was
 * missing, unreadable, incomplete or for another subject. Fails closed; a person reviews it.
 */
export const OVERRIDE_SCOPE_UNKNOWN = defineError({
  code: 'OVERRIDE_SCOPE_UNKNOWN',
  category: 'POLICY',
  status: 403,
  retryable: false,
  message: 'The independence of this override could not be confirmed.',
  owner: OVERRIDE,
});

/**
 * A reinstatement needs a suspended technician (OD-SUP-003-02; FIX-RISK-012 decision D-8).
 * `details.technician_status` is the closed status given.
 */
export const OVERRIDE_REINSTATEMENT_STATE_INVALID = defineError({
  code: 'OVERRIDE_REINSTATEMENT_STATE_INVALID',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'Only a suspended technician can be reinstated.',
  owner: OVERRIDE,
});

/**
 * An inactive or rejected technician is not reinstated: they start a new onboarding (OD-SUP-003-02;
 * FIX-RISK-012 decision D-8).
 */
export const OVERRIDE_NEW_ONBOARDING_REQUIRED = defineError({
  code: 'OVERRIDE_NEW_ONBOARDING_REQUIRED',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'This technician cannot be reinstated and must start a new onboarding.',
  owner: OVERRIDE,
});

/**
 * The eligibility check that must precede a reinstatement did not pass (OD-SUP-003-02; FIX-RISK-012
 * decision D-8). Any answer but `ELIGIBLE`, including an unknown one, is this refusal.
 */
export const OVERRIDE_ELIGIBILITY_CHECK_FAILED = defineError({
  code: 'OVERRIDE_ELIGIBILITY_CHECK_FAILED',
  category: 'POLICY',
  status: 422,
  retryable: false,
  message: 'The technician must pass the eligibility check before they can be reinstated.',
  owner: OVERRIDE,
});

/**
 * No approved incident reason list is in force (FIX-RISK-007 decision D-3; OD-W5-14: "a closed reason
 * list the founder and counsel approve before use"): no ACTIVE version of
 * `trust-risk.incident-reasons`, a version that still names a governed placeholder, an ambiguous
 * resolution, or a list the policy refuses (empty, or an entry outside the token grammar). Nothing
 * was written. Until the list is approved every request is refused.
 */
export const INCIDENT_REASONS_NOT_APPROVED = defineError({
  code: 'INCIDENT_REASONS_NOT_APPROVED',
  category: 'POLICY',
  status: 422,
  retryable: false,
  message: 'No approved incident reason list is in force, so no incident can be opened yet.',
  owner: INCIDENT,
});

/** The reason code is not on the approved list in force (FIX-RISK-007 decision D-3). */
export const INCIDENT_REASON_NOT_LISTED = defineError({
  code: 'INCIDENT_REASON_NOT_LISTED',
  category: 'VALIDATION',
  status: 422,
  retryable: false,
  message: 'The reason is not on the approved incident reason list.',
  owner: INCIDENT,
  description:
    'details.policy_version is the v<n> label of the list in force; nothing was written.',
});

/** The incident is stated to have occurred after the moment it is opened (FIX-RISK-007 D-5). */
export const INCIDENT_OCCURRED_AT_INVALID = defineError({
  code: 'INCIDENT_OCCURRED_AT_INVALID',
  category: 'VALIDATION',
  status: 422,
  retryable: false,
  message: 'An incident cannot be recorded as occurring in the future.',
  owner: INCIDENT,
});

/** The work order the incident names does not exist in Service Execution (FIX-RISK-007 D-7). */
export const INCIDENT_WORK_ORDER_UNKNOWN = defineError({
  code: 'INCIDENT_WORK_ORDER_UNKNOWN',
  category: 'VALIDATION',
  status: 422,
  retryable: false,
  message: 'The work order was not found.',
  owner: INCIDENT,
});

/** No incident has the given id (FIX-RISK-007 decision D-9). */
export const INCIDENT_NOT_FOUND = defineError({
  code: 'INCIDENT_NOT_FOUND',
  category: 'NOT_FOUND',
  status: 404,
  retryable: false,
  message: 'The incident was not found.',
  owner: INCIDENT,
});

/**
 * No approved complaint category list is in force (FIX-RISK-008 decision D-4; OD-W6-15: categories
 * are the founder and counsel's, none is invented): no ACTIVE version of
 * `trust-risk.complaint-categories`, a version that still names a governed placeholder, an ambiguous
 * resolution, or a list the policy refuses (empty, or an entry outside the token grammar). Nothing
 * was written. Until a list is approved every open is refused.
 */
export const COMPLAINT_CATEGORIES_NOT_APPROVED = defineError({
  code: 'COMPLAINT_CATEGORIES_NOT_APPROVED',
  category: 'POLICY',
  status: 422,
  retryable: false,
  message: 'No approved complaint category list is in force, so no complaint can be opened yet.',
  owner: COMPLAINT,
});

/** The category code is not on the approved list in force (FIX-RISK-008 decision D-4). */
export const COMPLAINT_CATEGORY_NOT_LISTED = defineError({
  code: 'COMPLAINT_CATEGORY_NOT_LISTED',
  category: 'VALIDATION',
  status: 422,
  retryable: false,
  message: 'The category is not on the approved complaint category list.',
  owner: COMPLAINT,
  description:
    'details.policy_version is the v<n> label of the list in force; nothing was written.',
});

/** No claim has the given id (FIX-RISK-009 decision D-9). */
export const CLAIM_NOT_FOUND = defineError({
  code: 'CLAIM_NOT_FOUND',
  category: 'NOT_FOUND',
  status: 404,
  retryable: false,
  message: 'The claim was not found.',
  owner: CLAIM,
});

/** The work order a claim names does not exist in Service Execution (FIX-RISK-009 D-6). */
export const CLAIM_WORK_ORDER_UNKNOWN = defineError({
  code: 'CLAIM_WORK_ORDER_UNKNOWN',
  category: 'VALIDATION',
  status: 422,
  retryable: false,
  message: 'The work order was not found.',
  owner: CLAIM,
});

/** The incident a claim names does not exist (FIX-RISK-009 D-6). */
export const CLAIM_INCIDENT_UNKNOWN = defineError({
  code: 'CLAIM_INCIDENT_UNKNOWN',
  category: 'VALIDATION',
  status: 422,
  retryable: false,
  message: 'The incident was not found.',
  owner: CLAIM,
});

/** The incident a claim names concerns another work order (FIX-RISK-009 D-6). */
export const CLAIM_INCIDENT_MISMATCH = defineError({
  code: 'CLAIM_INCIDENT_MISMATCH',
  category: 'VALIDATION',
  status: 422,
  retryable: false,
  message: 'The incident concerns another work order.',
  owner: CLAIM,
});

/** The work order or incident named as evidence does not exist (FIX-RISK-009 D-6). */
export const CLAIM_EVIDENCE_REFERENCE_UNKNOWN = defineError({
  code: 'CLAIM_EVIDENCE_REFERENCE_UNKNOWN',
  category: 'VALIDATION',
  status: 422,
  retryable: false,
  message: 'The evidence reference was not found.',
  owner: CLAIM,
  description: 'details.kind is WORK_ORDER or INCIDENT; nothing was written.',
});

/** The claim already holds this evidence reference (FIX-RISK-009 D-7). */
export const CLAIM_EVIDENCE_ALREADY_RECORDED = defineError({
  code: 'CLAIM_EVIDENCE_ALREADY_RECORDED',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'The claim already holds this evidence reference.',
  owner: CLAIM,
});

/** The claim cannot make this change from its current state (FIX-RISK-009 D-2). */
export const CLAIM_TRANSITION_INVALID = defineError({
  code: 'CLAIM_TRANSITION_INVALID',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'The claim cannot make this change from its current state.',
  owner: CLAIM,
  description:
    'details.from is the claim status and details.operation is record-evidence, submit-review, decide, start-remediation or close.',
});

/** The person who opened the claim may not decide it (FIX-RISK-009 D-5; role separation). */
export const CLAIM_DECISION_SEPARATION_REQUIRED = defineError({
  code: 'CLAIM_DECISION_SEPARATION_REQUIRED',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'A claim must be decided by someone other than the person who opened it.',
  owner: CLAIM,
});

/**
 * Founder round 25 (OD-RISK-009-04 option A): in Production a claim opened in error is withdrawn by
 * a person different from the one who opened it; in Development and Staging one person may do both.
 */
export const CLAIM_WITHDRAWAL_SEPARATION_REQUIRED = defineError({
  code: 'CLAIM_WITHDRAWAL_SEPARATION_REQUIRED',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'A claim must be withdrawn by someone other than the person who opened it.',
  owner: CLAIM,
});

/** No approved claim outcome list is in force (FIX-RISK-009 decision D-3; OD-W6-16). */
export const CLAIM_OUTCOMES_NOT_APPROVED = defineError({
  code: 'CLAIM_OUTCOMES_NOT_APPROVED',
  category: 'POLICY',
  status: 422,
  retryable: false,
  message: 'No approved claim outcome list is in force, so no claim can be decided yet.',
  owner: CLAIM,
});

/** The outcome code is not on the approved list in force (FIX-RISK-009 decision D-3). */
export const CLAIM_OUTCOME_NOT_LISTED = defineError({
  code: 'CLAIM_OUTCOME_NOT_LISTED',
  category: 'VALIDATION',
  status: 422,
  retryable: false,
  message: 'The outcome is not on the approved claim outcome list.',
  owner: CLAIM,
  description:
    'details.policy_version is the v<n> label of the list in force; nothing was written.',
});

/** The work order the complaint names does not exist in Service Execution (FIX-RISK-008 D-10). */
export const COMPLAINT_WORK_ORDER_UNKNOWN = defineError({
  code: 'COMPLAINT_WORK_ORDER_UNKNOWN',
  category: 'VALIDATION',
  status: 422,
  retryable: false,
  message: 'The work order was not found.',
  owner: COMPLAINT,
});

/** No complaint has the given id (FIX-RISK-008 decisions D-8 and D-12). */
export const COMPLAINT_NOT_FOUND = defineError({
  code: 'COMPLAINT_NOT_FOUND',
  category: 'NOT_FOUND',
  status: 404,
  retryable: false,
  message: 'The complaint was not found.',
  owner: COMPLAINT,
});

/**
 * The step is not the next one from the complaint's state (FIX-RISK-008 decisions D-5 and D-8):
 * section 5's machine moves one step forward and never back, and `CLOSED` is terminal. A repeat with
 * the same operation id is a replay, not this error.
 */
export const COMPLAINT_TRANSITION_INVALID = defineError({
  code: 'COMPLAINT_TRANSITION_INVALID',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'The complaint cannot make this change from its current state.',
  owner: COMPLAINT,
  description:
    'details.from is the complaint status and details.operation is triage, investigate, propose-resolution, resolve or close; nothing was written.',
});

/**
 * A policy version holding a test value (a value or a list entry beginning `TEST_`, or since
 * G-SVC-006-1 the mark `placeholder: true`) may be approved
 * in Development and Staging only (founder round 25, 2026-11-28: the TEST lists of OD-W5-14,
 * OD-W6-15 and OD-W6-16; FIX-RISK-009 plan section 12, R25-6). In Production, and in an unset or
 * unknown environment, the approval is refused before any write. No value is echoed.
 */
export const POLICY_TEST_VALUES_NOT_PERMITTED = defineError({
  code: 'POLICY_TEST_VALUES_NOT_PERMITTED',
  category: 'VALIDATION',
  status: 422,
  retryable: false,
  message:
    'A policy version with test or placeholder values may be approved in Development and Staging only.',
  owner: CLAIM,
  description: 'Raised with no details; no value is echoed.',
});

/** Every error definition of this domain, for a bootstrap's or tool's catalog composition. */
export const RISK_ERRORS = Object.freeze([
  POLICY_SCOPE_INVALID,
  RISK_WRITE_REJECTED,
  POLICY_VERSION_TRANSITION_INVALID,
  POLICY_VERSION_IMMUTABLE,
  POLICY_VERSION_VALUES_INVALID,
  POLICY_APPROVAL_SEPARATION_REQUIRED,
  POLICY_EFFECTIVE_WINDOW_INVALID,
  POLICY_SCOPE_CONFLICT,
  RISK_TRANSITION_REASON_REQUIRED,
  RISK_ACTOR_NOT_PERMITTED,
  POLICY_NOT_DECLARED,
  POLICY_DEFINITION_NOT_FOUND,
  POLICY_VERSION_NOT_FOUND,
  POLICY_DECISION_NOT_FOUND,
  RETENTION_HOLD_NOT_FOUND,
  RETENTION_HOLD_TRANSITION_INVALID,
  POLICY_CONTEXT_INVALID,
  POLICY_DECISION_OPERATION_MISMATCH,
  RISK_REQUEST_INVALID,
  RISK_INPUT_SOURCE_UNAVAILABLE,
  RETENTION_HOLD_SUBJECT_UNKNOWN,
  ELIGIBILITY_BLOCK_NOT_FOUND,
  ELIGIBILITY_BLOCK_TRANSITION_INVALID,
  ELIGIBILITY_BLOCK_SUBJECT_UNKNOWN,
  ELIGIBILITY_BLOCK_ALREADY_ACTIVE,
  ELIGIBILITY_BLOCK_CLEAR_REASON_MISMATCH,
  OVERRIDE_CONTRACTOR_PERSON_REFUSED,
  OVERRIDE_SCOPE_UNKNOWN,
  OVERRIDE_REINSTATEMENT_STATE_INVALID,
  OVERRIDE_NEW_ONBOARDING_REQUIRED,
  OVERRIDE_ELIGIBILITY_CHECK_FAILED,
  INCIDENT_REASONS_NOT_APPROVED,
  INCIDENT_REASON_NOT_LISTED,
  INCIDENT_OCCURRED_AT_INVALID,
  INCIDENT_WORK_ORDER_UNKNOWN,
  INCIDENT_NOT_FOUND,
  COMPLAINT_CATEGORIES_NOT_APPROVED,
  COMPLAINT_CATEGORY_NOT_LISTED,
  COMPLAINT_WORK_ORDER_UNKNOWN,
  COMPLAINT_NOT_FOUND,
  COMPLAINT_TRANSITION_INVALID,
  CLAIM_NOT_FOUND,
  CLAIM_WORK_ORDER_UNKNOWN,
  CLAIM_INCIDENT_UNKNOWN,
  CLAIM_INCIDENT_MISMATCH,
  CLAIM_EVIDENCE_REFERENCE_UNKNOWN,
  CLAIM_EVIDENCE_ALREADY_RECORDED,
  CLAIM_TRANSITION_INVALID,
  CLAIM_DECISION_SEPARATION_REQUIRED,
  CLAIM_OUTCOMES_NOT_APPROVED,
  CLAIM_OUTCOME_NOT_LISTED,
  POLICY_TEST_VALUES_NOT_PERMITTED,
  CLAIM_WITHDRAWAL_SEPARATION_REQUIRED,
] as const);
