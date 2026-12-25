/**
 * What FIX-ENG-004 does not build, each with its recorded reason (plan sections 4 and 5, D-14; the
 * FIX-SVC-004 D-11 pattern). A test holds the jobs to the manifest's `jobs` and the consumers not
 * built to the events the specification and the requirement name, so neither list can drift.
 */

/** The jobs of specification section 16 that run, and those that do not (with why). */
export const ENGAGEMENT_JOBS_BUILT = Object.freeze([
  'SendNotification',
  'RetryDelivery',
  // FIX-ENG-006 plan D-8: the email delivery webhook's handler, in the receipt's transaction
  'ProcessProviderDeliveryWebhook',
  // FIX-HO-014 Part 4 (plan P4-1): run on the sign-off fact by the CUSTOMER_SIGNED_OFF consumer
  'RequestReview',
  // FIX-ENG-007 plan D-11: forwards an unsubscribe link's opt-out to Customer & Identity
  'ForwardMarketingOptOut',
] as const);

export const ENGAGEMENT_JOBS_NOT_BUILT = Object.freeze({
  ConversationRetention:
    'no conversation exists (OD-W7-11 open: no conversation table, command or route)',
} as const);

/** The events Engagement does not consume, and why (AC-5; W7-C10; OD-W7-18 option A). */
export const ENGAGEMENT_CONSUMERS_NOT_BUILT = Object.freeze({
  PAYMENT_CAPTURED:
    'Commerce emits it (FIX-COM-004); not in the OD-W7-18 option A catalogue: no notice exists for it',
  PAYOUT_FAILED:
    'Commerce emits it (FIX-COM-004); not in the OD-W7-18 option A catalogue: no notice exists for it',
  CONSENT_WITHDRAWN:
    'consent is never projected (FIX-ENG-001 D-8): every send reads it live from Customer & Identity, so a withdrawal is reflected at the next recheck; a marketing withdrawal disables preferences through COMMUNICATION_PREFERENCE_CHANGED',
  SCOPE_CHANGE_APPROVED: 'not in the OD-W7-18 option A catalogue: no notice exists for it',
  SCOPE_CHANGE_REJECTED: 'not in the OD-W7-18 option A catalogue: no notice exists for it',
  TRUST_RISK_DELETION_REOPENED:
    'a re-opened account intent reaches Engagement as ACCOUNT_ERASURE_REQUESTED of the next generation, which re-opens the Engagement tombstone',
} as const);
