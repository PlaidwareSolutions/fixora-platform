import { defineError } from '@fixora/platform-errors';

const OWNER = 'FIX-ECO-003';

/**
 * The stable refusals of the Ecosystem state machines and invariant rules (FIX-ECO-003 decision
 * D-12). Messages are fixed text; `details` hold closed values only (an aggregate name, a state, an
 * operation, a precondition or reason name), never an id, a URL, a variable name, an external id or
 * a partner's wording. A malformed argument (an aggregate of another delivery, an unknown actor) is
 * the caller's `TypeError`, not one of these. FIX-ECO-002 lists them in the API contract.
 */

/** A (state, operation) pair the transition tables do not hold. `details`: aggregate, from, operation. */
export const ECOSYSTEM_INVALID_STATE_TRANSITION = defineError({
  code: 'ECOSYSTEM_INVALID_STATE_TRANSITION',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'The ecosystem record cannot make this state change from its current state.',
  owner: OWNER,
});

/** The table holds the pair, but the move's evidence is missing. `details.precondition`: one closed name. */
export const ECOSYSTEM_PRECONDITION_NOT_MET = defineError({
  code: 'ECOSYSTEM_PRECONDITION_NOT_MET',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'The state change is not supported by the recorded facts.',
  owner: OWNER,
});

/**
 * Nothing may be delivered: the integration does not deliver (only `ACTIVE` and `DEGRADED` do) or
 * the delivery's entitlement is not current (invariant 6). `details.reason`: one closed name.
 */
export const ECOSYSTEM_DELIVERY_NOT_PERMITTED = defineError({
  code: 'ECOSYSTEM_DELIVERY_NOT_PERMITTED',
  category: 'POLICY',
  status: 422,
  retryable: false,
  message: 'The webhook delivery is not permitted.',
  owner: OWNER,
});

/**
 * A health move (degrade, recover) or a disable asked by automation: only a staff command makes it
 * until a versioned policy value is named (OD-W10-11). `details.reason`: one closed name.
 */
export const ECOSYSTEM_AUTOMATIC_TRANSITION_NOT_PERMITTED = defineError({
  code: 'ECOSYSTEM_AUTOMATIC_TRANSITION_NOT_PERMITTED',
  category: 'POLICY',
  status: 422,
  retryable: false,
  message: 'This integration state change is made only by a staff command.',
  owner: OWNER,
});

/**
 * An inbound partner event is not accepted: the integration does not accept inbound events (a
 * `DISABLED` one never does), or the event carries no partner event id to deduplicate by
 * (invariant 3). `details.reason`: one closed name.
 */
export const ECOSYSTEM_INBOUND_NOT_ACCEPTED = defineError({
  code: 'ECOSYSTEM_INBOUND_NOT_ACCEPTED',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'The inbound partner event is not accepted.',
  owner: OWNER,
});

/** External provenance is incomplete (invariant 2). `details.field`: one closed field name. */
export const ECOSYSTEM_PROVENANCE_INCOMPLETE = defineError({
  code: 'ECOSYSTEM_PROVENANCE_INCOMPLETE',
  category: 'VALIDATION',
  status: 422,
  retryable: false,
  message: 'The external record does not carry its complete provenance.',
  owner: OWNER,
});

export const ECOSYSTEM_RULE_ERRORS = Object.freeze([
  ECOSYSTEM_INVALID_STATE_TRANSITION,
  ECOSYSTEM_PRECONDITION_NOT_MET,
  ECOSYSTEM_DELIVERY_NOT_PERMITTED,
  ECOSYSTEM_AUTOMATIC_TRANSITION_NOT_PERMITTED,
  ECOSYSTEM_INBOUND_NOT_ACCEPTED,
  ECOSYSTEM_PROVENANCE_INCOMPLETE,
]);
