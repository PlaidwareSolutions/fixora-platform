import { defineError } from '@fixora/platform-errors';

const OWNER = 'FIX-ENG-002';

/**
 * The stable errors of the Engagement application layer (FIX-ENG-002 plan section 5). Messages are
 * fixed text; the only `details` are the names of refused request fields. FIX-ENG-001's seven and
 * FIX-ENG-003's five stay; a stale write is the platform's `VERSION_CONFLICT`.
 */

/** A request field is missing or malformed (`details.fields`, sorted). */
export const ENGAGEMENT_REQUEST_INVALID = defineError({
  code: 'ENGAGEMENT_REQUEST_INVALID',
  category: 'VALIDATION',
  status: 400,
  retryable: false,
  message: 'The request is invalid.',
  owner: OWNER,
  description: 'details.fields names the refused request fields.',
});

/** An operation id already recorded for another command on the same aggregate. */
export const ENGAGEMENT_IDEMPOTENCY_MISMATCH = defineError({
  code: 'ENGAGEMENT_IDEMPOTENCY_MISMATCH',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'The operation id was already used for another command.',
  owner: OWNER,
});

/**
 * ADR-0011 S6: a Customer & Identity read the decision needs failed, timed out or could not be
 * made. Nothing was written and nothing was sent; the caller may retry.
 */
export const ENGAGEMENT_PORT_UNAVAILABLE = defineError({
  code: 'ENGAGEMENT_PORT_UNAVAILABLE',
  category: 'INTERNAL',
  status: 503,
  retryable: true,
  message: 'A fact the decision needs is unavailable; nothing was sent.',
  owner: OWNER,
});

/**
 * The one non-participant answer (plan D-11): an unknown notice, another person's, one not in the
 * caller's inbox, a review asked of someone else. It never leaves a route: the route answers exactly
 * as the Authorizer's `AUTH_FORBIDDEN`.
 */
export const ENGAGEMENT_ACTOR_NOT_PERMITTED = defineError({
  code: 'ENGAGEMENT_ACTOR_NOT_PERMITTED',
  category: 'AUTH',
  status: 403,
  retryable: false,
  message: 'The action is not permitted.',
  owner: OWNER,
});

/** The catalogue's template has no version on the channel: no notice can name one (invariant 4). */
export const ENGAGEMENT_TEMPLATE_NOT_CONFIGURED = defineError({
  code: 'ENGAGEMENT_TEMPLATE_NOT_CONFIGURED',
  category: 'POLICY',
  status: 422,
  retryable: false,
  message: 'No template version exists for this notification on this channel.',
  owner: OWNER,
});

/**
 * FIX-ENG-006 plan D-8: a verified email delivery fact names a provider message id no attempt holds
 * yet (the webhook overtook the hand-off's record of it, or the message is not Fixora's). Nothing
 * was recorded and the receipt rolled back, so the provider delivers it again; never acknowledged
 * as applied, so a delivery fact is not lost.
 */
export const ENGAGEMENT_DELIVERY_FACT_UNMATCHED = defineError({
  code: 'ENGAGEMENT_DELIVERY_FACT_UNMATCHED',
  category: 'CONFLICT',
  status: 409,
  retryable: true,
  message: 'The delivery fact names no known message yet.',
  owner: 'FIX-ENG-006',
});

/**
 * FIX-ENG-007 plan D-10: the one answer to every refused unsubscribe link (malformed, forged,
 * expired, another purpose, an unknown or transactional notice, an erased person, issued before a
 * later opt-in). Fixed message, no details: nothing tells whether a person or a notice exists.
 */
export const ENGAGEMENT_UNSUBSCRIBE_LINK_INVALID = defineError({
  code: 'ENGAGEMENT_UNSUBSCRIBE_LINK_INVALID',
  category: 'VALIDATION',
  status: 400,
  retryable: false,
  message: 'This unsubscribe link is not valid.',
  owner: 'FIX-ENG-007',
});

/**
 * FIX-ENG-008 plan D-5: the acting person has no referral yet (`GetReferral`, `MarkReferralShared`
 * before `CreateReferral`). It speaks of the caller's own record only: no route takes another
 * person's referral, so it can never tell whether someone else has one.
 */
export const ENGAGEMENT_REFERRAL_NOT_FOUND = defineError({
  code: 'ENGAGEMENT_REFERRAL_NOT_FOUND',
  category: 'NOT_FOUND',
  status: 404,
  retryable: false,
  message: 'You have no referral link yet.',
  owner: 'FIX-ENG-008',
});

/** FIX-VS-010 plan section 12: the delivery drill is off here, or this environment never has it. */
export const ENGAGEMENT_DELIVERY_DRILL_OFF = defineError({
  code: 'ENGAGEMENT_DELIVERY_DRILL_OFF',
  category: 'NOT_FOUND',
  status: 404,
  retryable: false,
  message: 'The delivery drill is not available here.',
  owner: 'FIX-VS-010',
});

/**
 * FIX-VS-010 plan section 12: no waiting notice matches. It is not there yet, or it was already
 * sent. Nothing was changed; the operator's script asks again.
 */
export const ENGAGEMENT_DELIVERY_DRILL_NOT_READY = defineError({
  code: 'ENGAGEMENT_DELIVERY_DRILL_NOT_READY',
  category: 'CONFLICT',
  status: 409,
  retryable: true,
  message: 'No waiting message matches. It is not there yet, or it was already sent.',
  owner: 'FIX-VS-010',
});

/** FIX-VS-010 plan section 12: a rule of the drill refused the call and nothing was changed. */
export const ENGAGEMENT_DELIVERY_DRILL_REFUSED = defineError({
  code: 'ENGAGEMENT_DELIVERY_DRILL_REFUSED',
  category: 'POLICY',
  status: 422,
  retryable: false,
  message: 'The delivery drill refused this message. Nothing was changed.',
  owner: 'FIX-VS-010',
  description: 'details.reason is the closed code of the rule that refused.',
});

export const ENGAGEMENT_APPLICATION_ERRORS = Object.freeze([
  ENGAGEMENT_REQUEST_INVALID,
  ENGAGEMENT_IDEMPOTENCY_MISMATCH,
  ENGAGEMENT_PORT_UNAVAILABLE,
  ENGAGEMENT_ACTOR_NOT_PERMITTED,
  ENGAGEMENT_TEMPLATE_NOT_CONFIGURED,
  ENGAGEMENT_DELIVERY_FACT_UNMATCHED,
  ENGAGEMENT_UNSUBSCRIBE_LINK_INVALID,
  ENGAGEMENT_REFERRAL_NOT_FOUND,
  ENGAGEMENT_DELIVERY_DRILL_OFF,
  ENGAGEMENT_DELIVERY_DRILL_NOT_READY,
  ENGAGEMENT_DELIVERY_DRILL_REFUSED,
]);
