import { defineError } from '@fixora/platform-errors';

const OWNER = 'FIX-FUL-003';

/**
 * The stable refusals of the Marketplace Fulfillment state machines and invariants (FIX-FUL-003
 * decision D-12). Messages are fixed text; the only `details` are closed values (an aggregate name, a
 * state, an operation, a precondition name, a block or reason code), never an id, a position or a
 * postal code. Each refusal writes nothing: the rules are pure functions.
 */

/** A (state, operation) pair that is not in the transition table, or a terminal state left. */
export const FULFILLMENT_INVALID_STATE_TRANSITION = defineError({
  code: 'FULFILLMENT_INVALID_STATE_TRANSITION',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'The operation is not allowed in the current state.',
  owner: OWNER,
  description:
    'details.aggregate, details.from and details.operation name the machine, state and operation.',
});

/** Another aggregate is not in the shape the operation needs. `details.precondition` names which. */
export const FULFILLMENT_PRECONDITION_NOT_MET = defineError({
  code: 'FULFILLMENT_PRECONDITION_NOT_MET',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'A condition the operation depends on is not met.',
  owner: OWNER,
  description: 'details.precondition holds one closed precondition name.',
});

/** Invariant 1: the technician was admitted, but the admission has been withdrawn. */
export const FULFILLMENT_ADMISSION_WITHDRAWN = defineError({
  code: 'FULFILLMENT_ADMISSION_WITHDRAWN',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'The technician is no longer admitted to this request.',
  owner: OWNER,
});

/** Invariants 1, 4 and 6: a hard eligibility block. `details.reason_codes` holds the block codes. */
export const FULFILLMENT_NOT_ELIGIBLE = defineError({
  code: 'FULFILLMENT_NOT_ELIGIBLE',
  category: 'POLICY',
  status: 422,
  retryable: false,
  message: 'The technician is not eligible for this request.',
  owner: OWNER,
});

/**
 * No usable eligibility answer (missing, malformed, for another technician, contradictory or
 * undetermined). Never relaxed silently (specification section 17): `details.ops_review` tells the
 * application layer to open an Operations case.
 */
export const FULFILLMENT_ELIGIBILITY_UNDETERMINED = defineError({
  code: 'FULFILLMENT_ELIGIBILITY_UNDETERMINED',
  category: 'POLICY',
  status: 422,
  retryable: false,
  message: 'Eligibility could not be determined.',
  owner: OWNER,
});

/** Invariant 6: no source authorises a policy override path yet, so none can be used. */
export const FULFILLMENT_OVERRIDE_NOT_AUTHORIZED = defineError({
  code: 'FULFILLMENT_OVERRIDE_NOT_AUTHORIZED',
  category: 'POLICY',
  status: 422,
  retryable: false,
  message: 'A policy override cannot be used for this dispatch.',
  owner: OWNER,
});

/** An assignment rests on an ACCEPTED offer (FIX-FUL-001 review note n-1). */
export const FULFILLMENT_OFFER_NOT_ACCEPTED = defineError({
  code: 'FULFILLMENT_OFFER_NOT_ACCEPTED',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'The assignment needs an accepted offer.',
  owner: OWNER,
});

/** Invariant 2: the request already has its one active assignment. */
export const FULFILLMENT_ACTIVE_ASSIGNMENT_EXISTS = defineError({
  code: 'FULFILLMENT_ACTIVE_ASSIGNMENT_EXISTS',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'The request already has an active assignment.',
  owner: OWNER,
});

/**
 * Invariant 3: the request already has an ACCEPTED offer, so no second offer can be made, sent or
 * accepted on it. A late acceptance by another technician is refused with this code.
 */
export const FULFILLMENT_OFFER_ALREADY_ACCEPTED = defineError({
  code: 'FULFILLMENT_OFFER_ALREADY_ACCEPTED',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'The request already has an accepted offer.',
  owner: OWNER,
});

export const FULFILLMENT_OFFER_EXPIRED = defineError({
  code: 'FULFILLMENT_OFFER_EXPIRED',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'The offer has expired.',
  owner: OWNER,
});

export const FULFILLMENT_OFFER_NOT_EXPIRED = defineError({
  code: 'FULFILLMENT_OFFER_NOT_EXPIRED',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'The offer has not reached its expiry time.',
  owner: OWNER,
});

/**
 * The technician already holds an open offer on this request. `details.other_admission` is true when
 * that offer rests on another admission (for example one since withdrawn): it must be closed
 * (withdrawn) before a new offer can be made; the open-offer index is not weakened.
 */
export const FULFILLMENT_OPEN_OFFER_EXISTS = defineError({
  code: 'FULFILLMENT_OPEN_OFFER_EXISTS',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'The technician already has an open offer for this request.',
  owner: OWNER,
});

/** The caller is not the technician the offer or appointment belongs to. */
export const FULFILLMENT_ACTOR_NOT_PERMITTED = defineError({
  code: 'FULFILLMENT_ACTOR_NOT_PERMITTED',
  category: 'AUTH',
  status: 403,
  retryable: false,
  message: 'This action is not permitted for the caller.',
  owner: OWNER,
});

export const FULFILLMENT_RULE_ERRORS = Object.freeze([
  FULFILLMENT_INVALID_STATE_TRANSITION,
  FULFILLMENT_PRECONDITION_NOT_MET,
  FULFILLMENT_ADMISSION_WITHDRAWN,
  FULFILLMENT_NOT_ELIGIBLE,
  FULFILLMENT_ELIGIBILITY_UNDETERMINED,
  FULFILLMENT_OVERRIDE_NOT_AUTHORIZED,
  FULFILLMENT_OFFER_NOT_ACCEPTED,
  FULFILLMENT_ACTIVE_ASSIGNMENT_EXISTS,
  FULFILLMENT_OFFER_ALREADY_ACCEPTED,
  FULFILLMENT_OFFER_EXPIRED,
  FULFILLMENT_OFFER_NOT_EXPIRED,
  FULFILLMENT_OPEN_OFFER_EXISTS,
  FULFILLMENT_ACTOR_NOT_PERMITTED,
]);
