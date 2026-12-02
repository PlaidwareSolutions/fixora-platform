/**
 * The registered Engagement payloads, version 1 (FIX-ENG-004, plan section 3). The machine-readable
 * contracts are `contracts/events/engagement/*.v1.schema.json`; `@fixora/platform-events` validates a
 * value against them, and these types never make a value trustworthy by themselves. Payloads are
 * facts, not rows (Canonical Event Catalog sections 10 and 20): identifiers, closed codes and
 * instants. Never a recipient id, a subject or body, template wording, a provider reference, an
 * address or free text (Engagement specification section 18).
 */

export type NotificationChannelV1 = 'IN_APP' | 'EMAIL';

export interface NotificationCreatedPayloadV1 {
  readonly notification_id: string;
  /** A type of the OD-W7-18 catalogue. */
  readonly notification_type: string;
  readonly channel: NotificationChannelV1;
  /** Both null, or both set: the record the notice is about, by reference. */
  readonly related_record_type: string | null;
  readonly related_record_id: string | null;
  /** The event the notice was created from. */
  readonly source_event_id: string | null;
  readonly template_version_id: string;
  readonly created_at: string;
}

export interface NotificationSentPayloadV1 {
  readonly notification_id: string;
  readonly delivery_attempt_id: string;
  readonly attempt_number: number;
  readonly channel: NotificationChannelV1;
  /** Why delivery was permitted; `NOT_REQUIRED` is never a consent (OD-ENG-002-01). */
  readonly consent_basis: 'RECORDED_CONSENT' | 'NOT_REQUIRED';
  readonly sent_at: string;
}

export interface NotificationDeliveredPayloadV1 {
  readonly notification_id: string;
  readonly delivery_attempt_id: string;
  readonly channel: NotificationChannelV1;
  readonly delivered_at: string;
}

export interface NotificationFailedPayloadV1 {
  readonly notification_id: string;
  /** The failed attempt; `null` on a final move that names none. */
  readonly delivery_attempt_id: string | null;
  readonly channel: NotificationChannelV1;
  /** `true`: the notice ended `FAILED_FINAL` and is escalated for a person. */
  readonly final: boolean;
  readonly outcome_code: 'FAILED_TRANSIENT' | 'FAILED_PERMANENT' | null;
  readonly final_reason:
    | 'FAILURE_PERMANENT'
    | 'RETRY_POLICY_UNCONFIGURED'
    | 'RETRY_BUDGET_EXHAUSTED'
    | 'NOT_ELIGIBLE'
    | null;
  readonly escalate: boolean;
  readonly failed_at: string;
}

/** FIX-ENG-007 D-2: the class of a notice. */
export type NotificationMessageClassV2 = 'TRANSACTIONAL' | 'PROMOTIONAL';

/**
 * FIX-ENG-007 plan D-6 (I-2): version 1 plus the message class and the campaign send settlement,
 * non-null on exactly one event per promotional send (the delivery that settles it). Version 1 is
 * no longer published.
 */
export interface NotificationDeliveredPayloadV2 extends NotificationDeliveredPayloadV1 {
  readonly message_class: NotificationMessageClassV2;
  readonly campaign_recipient_id: string | null;
  readonly campaign_send_outcome: 'DELIVERED' | null;
}

/**
 * FIX-ENG-007 plan D-6, D-8: version 1 plus the message class and the campaign send settlement
 * (`REFUSED` or `FAILED`, non-null on exactly the settling event). `escalate` is `false` on a final
 * failure only for a promotional notice refused by the recheck. Version 1 is no longer published.
 */
export interface NotificationFailedPayloadV2 extends NotificationFailedPayloadV1 {
  readonly message_class: NotificationMessageClassV2;
  readonly campaign_recipient_id: string | null;
  readonly campaign_send_outcome: 'REFUSED' | 'FAILED' | null;
}

export interface SuppressionCreatedPayloadV1 {
  readonly suppression_id: string;
  readonly channel: NotificationChannelV1;
  readonly effective_at: string;
}

export interface ReviewRequestedPayloadV1 {
  readonly review_id: string;
  readonly work_order_id: string;
  readonly requested_at: string;
}

/**
 * FIX-HO-014 Part 4 (plan P4-4): the private feedback was submitted, once. No answer travels: the
 * feedback has no quality effect and nothing is shown to the technician (OD-W7-06 option A; founder
 * round 34, OD-ENG-001-01).
 */
export interface ReviewSubmittedPayloadV1 {
  readonly review_id: string;
  readonly work_order_id: string;
  readonly submitted_at: string;
}

/**
 * FIX-ENG-008 (plan D-8; OD-W9-09 option B): a homeowner's referral, their one share link, was
 * created. The referral's id and the instant only: never a person's id (the envelope's actor is the
 * referrer), the share reference or a referred person.
 */
export interface ReferralCreatedPayloadV1 {
  readonly referral_id: string;
  readonly created_at: string;
}
