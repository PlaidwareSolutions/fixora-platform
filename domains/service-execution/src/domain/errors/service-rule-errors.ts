import { defineError } from '@fixora/platform-errors';

const OWNER = 'FIX-SVC-003';

/**
 * The stable refusals of the Service Execution state machines and invariants (FIX-SVC-003 decision
 * D-13). Messages are fixed text; the only `details` are closed values (an aggregate name, a state,
 * an operation, a precondition name, a record kind, evidence kinds, a flag), never an id or a
 * technician's text. Each refusal writes nothing: the rules are pure functions. A second pending
 * scope change reuses FIX-SVC-001's `SERVICE_SCOPE_CHANGE_PENDING`.
 */

/** A (state, operation) pair that is not in the transition table, or a terminal state left. */
export const SERVICE_INVALID_STATE_TRANSITION = defineError({
  code: 'SERVICE_INVALID_STATE_TRANSITION',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'The operation is not allowed in the current state.',
  owner: OWNER,
  description:
    'details.aggregate, details.from and details.operation name the machine, state and operation.',
});

/** Another record is not in the shape the operation needs. `details.precondition` names which. */
export const SERVICE_PRECONDITION_NOT_MET = defineError({
  code: 'SERVICE_PRECONDITION_NOT_MET',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'A condition the operation depends on is not met.',
  owner: OWNER,
  description: 'details.precondition holds one closed precondition name.',
});

/** A child record may not be written while the work order is in this state (decision D-12). */
export const SERVICE_WRITE_NOT_ALLOWED_IN_STATE = defineError({
  code: 'SERVICE_WRITE_NOT_ALLOWED_IN_STATE',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'This record cannot be written while the work order is in its current state.',
  owner: OWNER,
  description: 'details.record names the record kind and details.state the work-order state.',
});

/** The actor is not the one the operation needs (the work order's technician, or a person). */
export const SERVICE_ACTOR_NOT_PERMITTED = defineError({
  code: 'SERVICE_ACTOR_NOT_PERMITTED',
  category: 'AUTH',
  status: 403,
  retryable: false,
  message: 'This actor may not perform the operation on this work order.',
  owner: OWNER,
});

/**
 * Invariant 4 (decisions D-8 and D-14): the scope version or scope change named is not the current
 * one. A decision on a change the person did not see, a confirmation of an older draft, or a
 * proposal not based on the current authorised scope. Nothing was written; the caller re-reads.
 */
export const SERVICE_SCOPE_VERSION_STALE = defineError({
  code: 'SERVICE_SCOPE_VERSION_STALE',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'The scope has changed since it was read.',
  owner: OWNER,
});

/** Invariant 3: the work named is not under the current customer-approved scope. */
export const SERVICE_SCOPE_APPROVAL_REQUIRED = defineError({
  code: 'SERVICE_SCOPE_APPROVAL_REQUIRED',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'The work is not covered by the current approved scope.',
  owner: OWNER,
});

/**
 * Invariant 5, OD-W5-08: no usable completion configuration was supplied (missing, malformed or
 * empty). Completion is never allowed by default; `details.ops_review` tells the application layer
 * the work order reaches a person (specification section 17).
 */
export const SERVICE_COMPLETION_CONDITIONS_UNCONFIGURED = defineError({
  code: 'SERVICE_COMPLETION_CONDITIONS_UNCONFIGURED',
  category: 'POLICY',
  status: 422,
  retryable: false,
  message: 'Completion conditions are not configured.',
  owner: OWNER,
  description: 'details.ops_review is true: a person resolves the work order.',
});

/** Invariant 5: the configured evidence is not all present. `details.missing_kinds` lists the kinds. */
export const SERVICE_COMPLETION_CONDITIONS_NOT_MET = defineError({
  code: 'SERVICE_COMPLETION_CONDITIONS_NOT_MET',
  category: 'POLICY',
  status: 422,
  retryable: false,
  message: 'The completion conditions are not met.',
  owner: OWNER,
  description: 'details.missing_kinds lists the evidence kinds still short of their minimum.',
});

/**
 * Decision D-6 (FIX-SVC-001 hand-off 1c): the service request already has a work order that is not
 * `CLOSED` or `CANCELLED`. Raised by the rule and for `work_orders_one_open_per_service_request_key`.
 */
export const SERVICE_OPEN_WORK_ORDER_EXISTS = defineError({
  code: 'SERVICE_OPEN_WORK_ORDER_EXISTS',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'The service request already has an open work order.',
  owner: OWNER,
});

export const SERVICE_RULE_ERRORS = Object.freeze([
  SERVICE_INVALID_STATE_TRANSITION,
  SERVICE_PRECONDITION_NOT_MET,
  SERVICE_WRITE_NOT_ALLOWED_IN_STATE,
  SERVICE_ACTOR_NOT_PERMITTED,
  SERVICE_SCOPE_VERSION_STALE,
  SERVICE_SCOPE_APPROVAL_REQUIRED,
  SERVICE_COMPLETION_CONDITIONS_UNCONFIGURED,
  SERVICE_COMPLETION_CONDITIONS_NOT_MET,
  SERVICE_OPEN_WORK_ORDER_EXISTS,
]);
