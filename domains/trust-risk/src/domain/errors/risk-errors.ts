import { defineError } from '@fixora/platform-errors';

const FOUNDATION = 'FIX-RISK-001';
const LIFECYCLE = 'FIX-RISK-003';
const APPLICATION = 'FIX-RISK-002';
const AUTHORING = 'FIX-RISK-005';
const ELIGIBILITY = 'FIX-RISK-010';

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
    'details.reason is one of missing-parameter, extra-parameter, wrong-kind or other-policy; details.parameters lists declared parameter names only; an undeclared parameter is reported only in details.extraCount, never by name; no value is echoed.',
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
  description: 'details.source is geography or sole-holder.',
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
  ELIGIBILITY_BLOCK_NOT_FOUND,
  ELIGIBILITY_BLOCK_TRANSITION_INVALID,
] as const);
