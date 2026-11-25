/**
 * What FIX-ENG-004 does not build, each with its recorded reason (plan sections 4 and 5, D-14; the
 * FIX-SVC-004 D-11 pattern). A test holds the jobs to the manifest's `jobs` and the consumers not
 * built to the events the specification and the requirement name, so neither list can drift.
 */

/** The jobs of specification section 16 that run, and those that do not (with why). */
export const ENGAGEMENT_JOBS_BUILT = Object.freeze(['SendNotification', 'RetryDelivery'] as const);

export const ENGAGEMENT_JOBS_NOT_BUILT = Object.freeze({
  ProcessProviderDeliveryWebhook:
    'no external channel exists: the provider adapters and their delivery webhooks are FIX-ENG-006 (OD-W7-15)',
  RequestReview:
    'when feedback is asked and after which fact (completion or sign-off) is undecided, and the form does not exist (OD-ENG-001-01: nothing is shown to anyone); RequestReview stays callable, nothing calls it',
  ConversationRetention:
    'no conversation exists (OD-W7-11 open: no conversation table, command or route)',
} as const);

/** The events Engagement does not consume, and why (AC-5; W7-C10; OD-W7-18 option A). */
export const ENGAGEMENT_CONSUMERS_NOT_BUILT = Object.freeze({
  PAYMENT_CAPTURED:
    'Commerce has no producer yet (W7-C10): handed to the Commerce events requirement',
  PAYOUT_FAILED: 'Commerce has no producer yet (W7-C10): handed to the Commerce events requirement',
  CAMPAIGN_SEND_REQUESTED: 'Growth has no producer before Wave 9',
  CONSENT_WITHDRAWN:
    'consent is never projected (FIX-ENG-001 D-8): every send reads it live from Customer & Identity, so a withdrawal is reflected at the next recheck; a marketing withdrawal disables preferences through COMMUNICATION_PREFERENCE_CHANGED',
  SCOPE_CHANGE_APPROVED: 'not in the OD-W7-18 option A catalogue: no notice exists for it',
  SCOPE_CHANGE_REJECTED: 'not in the OD-W7-18 option A catalogue: no notice exists for it',
  CUSTOMER_SIGNED_OFF: 'not in the OD-W7-18 option A catalogue: no notice exists for it',
  TRUST_RISK_DELETION_REOPENED:
    'a re-opened account intent reaches Engagement as ACCOUNT_ERASURE_REQUESTED of the next generation, which re-opens the Engagement tombstone',
} as const);
