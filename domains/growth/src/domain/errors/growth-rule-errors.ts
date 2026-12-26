import { defineError } from '@fixora/platform-errors';

const OWNER = 'FIX-GROW-003';

/**
 * The stable refusals of the Growth state machines and invariant rules (FIX-GROW-003 decision
 * D-13). Messages are fixed text; `details` hold closed values only (an aggregate name, a state, an
 * operation, a precondition, reason or field name), never a user id, a property id, a segment value
 * or an approver. A malformed argument (a run of another campaign, a non-uuid approver) is the
 * caller's `TypeError`, not one of these. Invariant 4 reuses FIX-GROW-001's
 * `GROWTH_CAMPAIGN_VERSION_IMMUTABLE`. FIX-GROW-002 lists them in the API contract.
 */

/** A (state, operation) pair the transition tables do not hold. `details`: aggregate, from, operation. */
export const GROWTH_INVALID_STATE_TRANSITION = defineError({
  code: 'GROWTH_INVALID_STATE_TRANSITION',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'The growth record cannot make this state change from its current state.',
  owner: OWNER,
});

/** The table holds the pair, but the move's evidence is missing. `details.precondition`: one closed name. */
export const GROWTH_PRECONDITION_NOT_MET = defineError({
  code: 'GROWTH_PRECONDITION_NOT_MET',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'The state change is not supported by the recorded facts.',
  owner: OWNER,
});

/**
 * OD-W9-04 (i), founder round 27: the seasonal maintenance reminder, scheduled by staff, is the only
 * campaign type; every other type or demand source is refused ("campaign type undecided").
 */
export const GROWTH_CAMPAIGN_TYPE_UNDECIDED = defineError({
  code: 'GROWTH_CAMPAIGN_TYPE_UNDECIDED',
  category: 'POLICY',
  status: 422,
  retryable: false,
  message: 'This campaign type has not been decided.',
  owner: OWNER,
});

/** OD-W9-07: a segment attribute outside the closed allowlist. */
export const GROWTH_SEGMENT_ATTRIBUTE_NOT_ALLOWED = defineError({
  code: 'GROWTH_SEGMENT_ATTRIBUTE_NOT_ALLOWED',
  category: 'VALIDATION',
  status: 422,
  retryable: false,
  message: 'The segment uses an attribute outside the allowlist.',
  owner: OWNER,
});

/**
 * OD-W9-07 and OD-W9-22: equipment type and past service are on the allowlist but refused until
 * counsel answers the purpose-limitation question.
 */
export const GROWTH_SEGMENT_ATTRIBUTE_GATED = defineError({
  code: 'GROWTH_SEGMENT_ATTRIBUTE_GATED',
  category: 'POLICY',
  status: 422,
  retryable: false,
  message: 'The segment uses an attribute that is not permitted until the legal review is done.',
  owner: OWNER,
});

/**
 * OD-W9-06 (founder round 27, a second person; the ADR-0010 PE-19 shape, ADR-0012 R12): the
 * approver of a campaign send drafted the version it approves. Every environment (the stricter
 * reading the register records).
 */
export const GROWTH_APPROVER_IS_DRAFTER = defineError({
  code: 'GROWTH_APPROVER_IS_DRAFTER',
  category: 'POLICY',
  status: 422,
  retryable: false,
  message: 'A campaign is approved by a staff member other than the one who drafted it.',
  owner: OWNER,
});

/** Invariant 6 (outline A-9; FD-12 open): a capacity-driven campaign while economics rules are undecided. */
export const GROWTH_CAPACITY_CAMPAIGN_NOT_PERMITTED = defineError({
  code: 'GROWTH_CAPACITY_CAMPAIGN_NOT_PERMITTED',
  category: 'POLICY',
  status: 422,
  retryable: false,
  message: 'A capacity-driven campaign is not permitted while its economics rules are undecided.',
  owner: OWNER,
});

/**
 * No send request may be made now: the campaign is not `RUNNING` (a `PAUSED` campaign requests
 * nothing more) or the recipient's run is not open. `details.reason`: one closed name.
 */
export const GROWTH_SEND_NOT_PERMITTED = defineError({
  code: 'GROWTH_SEND_NOT_PERMITTED',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'No campaign send may be requested now.',
  owner: OWNER,
});

/** OD-W9-10 A (facts only): no conversion is claimed until an attribution rule and window are named. */
export const GROWTH_ATTRIBUTION_RULE_UNDECIDED = defineError({
  code: 'GROWTH_ATTRIBUTION_RULE_UNDECIDED',
  category: 'POLICY',
  status: 422,
  retryable: false,
  message: 'No conversion is recorded until the attribution rule is decided.',
  owner: OWNER,
});

/**
 * Invariant 1: Growth decides who, why and when; Engagement decides how. A Growth send request
 * carries a delivery detail (a channel, an address, content). `details.field`: the key path.
 */
export const GROWTH_DELIVERY_NOT_OWNED = defineError({
  code: 'GROWTH_DELIVERY_NOT_OWNED',
  category: 'VALIDATION',
  status: 422,
  retryable: false,
  message: 'A growth send request does not carry delivery details.',
  owner: OWNER,
});

export const GROWTH_RULE_ERRORS = Object.freeze([
  GROWTH_INVALID_STATE_TRANSITION,
  GROWTH_PRECONDITION_NOT_MET,
  GROWTH_CAMPAIGN_TYPE_UNDECIDED,
  GROWTH_SEGMENT_ATTRIBUTE_NOT_ALLOWED,
  GROWTH_SEGMENT_ATTRIBUTE_GATED,
  GROWTH_APPROVER_IS_DRAFTER,
  GROWTH_CAPACITY_CAMPAIGN_NOT_PERMITTED,
  GROWTH_SEND_NOT_PERMITTED,
  GROWTH_ATTRIBUTION_RULE_UNDECIDED,
  GROWTH_DELIVERY_NOT_OWNED,
]);
