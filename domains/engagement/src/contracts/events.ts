/**
 * @fixora/domain-engagement - domain event contract (`contracts/events.ts`).
 *
 * The "./events" entry point of the exports map. Since FIX-ENG-004 (plan section 3) the domain
 * publishes registered events (eight since FIX-ENG-008 added `REFERRAL_CREATED`), written through
 * the transactional outbox in the transaction of their state change; their payloads are typed in
 * `@fixora/event-types` (`engagement.ts`) and their contracts are
 * `contracts/events/engagement/*.schema.json`. The other three events of specification section 9
 * stay `pending`: `MESSAGE_SENT`, `MESSAGE_DELIVERED` (OD-W7-11) and `REFERRAL_QUALIFIED` (nothing
 * qualifies until the owner names what does, OD-W9-09 option B). The event types of the events Engagement consumes are
 * declared here too, as the consumers name them.
 */

export interface EngagementEventIdentity {
  readonly constant: string;
  readonly eventType: string;
  readonly version: 1 | 2;
}

const identity = (constant: string, version: 1 | 2 = 1): EngagementEventIdentity =>
  Object.freeze({
    constant,
    eventType: `fixora.engagement.${constant.toLowerCase()}`,
    version,
  });

export const ENGAGEMENT_PRODUCER = 'engagement';

export const NOTIFICATION_CREATED = identity('NOTIFICATION_CREATED');
export const NOTIFICATION_SENT = identity('NOTIFICATION_SENT');
// FIX-ENG-007 plan D-6: version 2 (the message class and the campaign send settlement) is the
// version published; version 1 stays registered for the events already delivered
export const NOTIFICATION_DELIVERED = identity('NOTIFICATION_DELIVERED', 2);
export const NOTIFICATION_FAILED = identity('NOTIFICATION_FAILED', 2);
export const SUPPRESSION_CREATED = identity('SUPPRESSION_CREATED');
export const REVIEW_REQUESTED = identity('REVIEW_REQUESTED');
// FIX-HO-014 Part 4 (plan P4-4): registered with the founder's form (OD-ENG-001-01, round 34)
export const REVIEW_SUBMITTED = identity('REVIEW_SUBMITTED');

// FIX-ENG-008 plan D-8: the share link's creation. `REFERRAL_QUALIFIED` stays pending: nothing
// qualifies until the owner names what does (OD-W9-09 option B), so it has no contract yet
export const REFERRAL_CREATED = identity('REFERRAL_CREATED');

/** The eight registered events, in the specification's order. */
export const ENGAGEMENT_EVENTS: readonly EngagementEventIdentity[] = Object.freeze([
  NOTIFICATION_CREATED,
  NOTIFICATION_SENT,
  NOTIFICATION_DELIVERED,
  NOTIFICATION_FAILED,
  REVIEW_REQUESTED,
  REVIEW_SUBMITTED,
  SUPPRESSION_CREATED,
  REFERRAL_CREATED,
]);

/** The aggregate types the events name. */
export const ENGAGEMENT_EVENT_AGGREGATES = Object.freeze({
  notification: 'Notification',
  suppression: 'Suppression',
  review: 'Review',
  referral: 'Referral',
} as const);

/** The events the consumers read (registered by their producers). */
export const CONSUMED_EVENT_TYPES = Object.freeze({
  DIAGNOSTIC_RESULT_READY: 'fixora.diagnosis_ai.diagnostic_result_ready',
  TECHNICIAN_ASSIGNED: 'fixora.marketplace_fulfillment.technician_assigned',
  // G-FUL-002-1, Q7a: staff closed a job before its work started
  REQUEST_CLOSED_BEFORE_WORK: 'fixora.marketplace_fulfillment.request_closed_before_work',
  // G-ID-009-4, part 2: a question to the homeowner waits on the page of the request
  HOMEOWNER_QUESTION_ASKED: 'fixora.marketplace_fulfillment.homeowner_question_asked',
  // FIX-CON-013 Part 3: somebody asked for a company's payment setup or a new address of it
  PAYEE_SETUP_REQUESTED: 'fixora.commerce.payee_setup_requested',
  APPOINTMENT_SCHEDULED: 'fixora.marketplace_fulfillment.appointment_scheduled',
  SCOPE_CHANGE_REQUESTED: 'fixora.service_execution.scope_change_requested',
  WORK_COMPLETED: 'fixora.service_execution.work_completed',
  // FIX-HO-014 Part 4 (plan P4-1): the feedback request after sign-off
  CUSTOMER_SIGNED_OFF: 'fixora.service_execution.customer_signed_off',
  PRIVACY_EXPORT_READY: 'fixora.customer_identity.privacy_export_ready',
  PRIVACY_EXPORT_REQUESTED: 'fixora.customer_identity.privacy_export_requested',
  COMMUNICATION_PREFERENCE_CHANGED: 'fixora.customer_identity.communication_preference_changed',
  USER_DELETION_DUE: 'fixora.customer_identity.user_deletion_due',
  ACCOUNT_ERASURE_REQUESTED: 'fixora.customer_identity.account_erasure_requested',
  TRUST_RISK_DELETION_CLEARED: 'fixora.trust_risk.trust_risk_deletion_cleared',
  TRUST_RISK_DELETION_VETOED: 'fixora.trust_risk.trust_risk_deletion_vetoed',
  // FIX-ENG-007 plan D-3: Growth's send request (FIX-GROW-004 Part A), one per campaign recipient
  CAMPAIGN_SEND_REQUESTED: 'fixora.growth.campaign_send_requested',
  // FIX-ENG-008 Part B (plan D-7): a sign-up, which may carry a referral reference (version 2)
  USER_REGISTERED: 'fixora.customer_identity.user_registered',
} as const);
