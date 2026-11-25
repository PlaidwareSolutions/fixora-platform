import { defineError } from '@fixora/platform-errors';

const OWNER = 'FIX-COM-003';

/**
 * The stable refusals of the Commerce state machines and invariants (FIX-COM-003 decision D-15).
 * Messages are fixed text; the only `details` are closed values (a machine, a state, an operation, a
 * precondition, a rule, an outcome, eligibility reasons, a flag), never an id, an amount or a
 * provider reference. Each refusal writes nothing: the rules are pure functions.
 */

/** A (state, operation) pair that is not in the transition table, or a terminal state left. */
export const COMMERCE_INVALID_STATE_TRANSITION = defineError({
  code: 'COMMERCE_INVALID_STATE_TRANSITION',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'The operation is not allowed in the current state.',
  owner: OWNER,
  description:
    'details.aggregate, details.from and details.operation name the machine, state and operation.',
});

/** An operation that moves no state (a raised hold, a refund request) outside its states. */
export const COMMERCE_OPERATION_NOT_ALLOWED_IN_STATE = defineError({
  code: 'COMMERCE_OPERATION_NOT_ALLOWED_IN_STATE',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'This operation cannot run while the record is in its current state.',
  owner: OWNER,
  description: 'details.operation names the operation and details.state the current state.',
});

/** Another record is not in the shape the operation needs. `details.precondition` names which. */
export const COMMERCE_PRECONDITION_NOT_MET = defineError({
  code: 'COMMERCE_PRECONDITION_NOT_MET',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'A condition the operation depends on is not met.',
  owner: OWNER,
  description: 'details.precondition holds one closed precondition name.',
});

/** The actor is not the one the operation needs (the payer, or a person rather than a job). */
export const COMMERCE_ACTOR_NOT_PERMITTED = defineError({
  code: 'COMMERCE_ACTOR_NOT_PERMITTED',
  category: 'AUTH',
  status: 403,
  retryable: false,
  message: 'This actor may not perform the operation.',
  owner: OWNER,
});

/** Invariant 6: the move needs a provider-backed fact or a reconciliation, and none was given. */
export const COMMERCE_PROVIDER_FACT_REQUIRED = defineError({
  code: 'COMMERCE_PROVIDER_FACT_REQUIRED',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'This change needs a provider-backed fact or a reconciliation.',
  owner: OWNER,
});

/**
 * Specification section 17: the provider's outcome does not establish the move (unknown, or the
 * opposite of what the move records). Nothing moved; the record stays pending and the caller opens
 * a reconciliation item. Never retried as if it had succeeded.
 */
export const COMMERCE_PROVIDER_OUTCOME_NOT_ESTABLISHED = defineError({
  code: 'COMMERCE_PROVIDER_OUTCOME_NOT_ESTABLISHED',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'The provider outcome does not establish this change.',
  owner: OWNER,
  description:
    'details.required and details.outcome name the outcomes; details.reconciliation_required is true.',
});

/** An amount the rule does not allow. `details.rule` names which (a closed list). */
export const COMMERCE_AMOUNT_NOT_ALLOWED = defineError({
  code: 'COMMERCE_AMOUNT_NOT_ALLOWED',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'The amount is not allowed for this operation.',
  owner: OWNER,
  description: 'details.rule holds one closed amount rule name.',
});

/** Invariant 5: a payout eligibility input is unknown or adverse. `details.reasons` lists which. */
export const COMMERCE_PAYOUT_NOT_ELIGIBLE = defineError({
  code: 'COMMERCE_PAYOUT_NOT_ELIGIBLE',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'The payout is not eligible.',
  owner: OWNER,
  description: 'details.reasons lists closed eligibility reasons in a fixed order.',
});

/** Decision D-13: the work order already has a payment that has not failed authorization. */
export const COMMERCE_LIVE_PAYMENT_EXISTS = defineError({
  code: 'COMMERCE_LIVE_PAYMENT_EXISTS',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'The work order already has a live payment.',
  owner: OWNER,
});

export const COMMERCE_RULE_ERRORS = Object.freeze([
  COMMERCE_INVALID_STATE_TRANSITION,
  COMMERCE_OPERATION_NOT_ALLOWED_IN_STATE,
  COMMERCE_PRECONDITION_NOT_MET,
  COMMERCE_ACTOR_NOT_PERMITTED,
  COMMERCE_PROVIDER_FACT_REQUIRED,
  COMMERCE_PROVIDER_OUTCOME_NOT_ESTABLISHED,
  COMMERCE_AMOUNT_NOT_ALLOWED,
  COMMERCE_PAYOUT_NOT_ELIGIBLE,
  COMMERCE_LIVE_PAYMENT_EXISTS,
]);
