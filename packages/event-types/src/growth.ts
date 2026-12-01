/**
 * The registered Growth & Demand Orchestration payloads, version 1 (FIX-GROW-004 Part A, plan
 * section 3). The machine-readable contracts are `contracts/events/growth/*.v1.schema.json`;
 * `@fixora/platform-events` validates a value against them, and these types never make a value
 * trustworthy by themselves. Identifiers, closed codes and instants only: never a contact address,
 * a consent or preference snapshot, a channel, a template, wording, a locale, quiet hours, a
 * frequency figure, a segment value or a display name (Growth specification invariant 1, section 18).
 */

/** OD-W9-04 (i): the one decided campaign type. */
export type CampaignTypeV1 = 'SEASONAL_MAINTENANCE_REMINDER';

export interface CampaignCreatedPayloadV1 {
  readonly campaign_id: string;
  readonly campaign_type: CampaignTypeV1;
  readonly created_at: string;
}

export interface CampaignScheduledPayloadV1 {
  readonly campaign_id: string;
  readonly campaign_type: CampaignTypeV1;
  readonly campaign_version_id: string;
  readonly campaign_run_id: string;
  readonly scheduled_for: string;
  readonly approved_at: string;
}

export interface CampaignRunStartedPayloadV1 {
  readonly campaign_id: string;
  readonly campaign_type: CampaignTypeV1;
  readonly campaign_version_id: string;
  readonly campaign_run_id: string;
  readonly started_at: string;
}

export interface CampaignRecipientEligiblePayloadV1 {
  readonly campaign_recipient_id: string;
  readonly campaign_id: string;
  readonly campaign_run_id: string;
  readonly eligible_at: string;
}

/** The closed reasons a recipient is suppressed (Growth `SUPPRESSION_REASONS`). */
export type CampaignSuppressionReasonV1 =
  | 'ELIGIBILITY_UNKNOWN'
  | 'ELIGIBILITY_SOURCE_NOT_AUTHORITATIVE'
  | 'CONSENT_UNKNOWN'
  | 'CONSENT_SOURCE_NOT_AUTHORITATIVE'
  | 'CONSENT_NOT_GRANTED'
  | 'PREFERENCE_OPTED_OUT'
  | 'SUPPRESSION_LISTED'
  | 'FREQUENCY_POLICY_UNDECIDED'
  | 'FREQUENCY_DECISION_UNKNOWN'
  | 'FREQUENCY_LIMIT_REACHED'
  | 'ERASURE_REQUESTED';

export interface CampaignRecipientSuppressedPayloadV1 {
  readonly campaign_recipient_id: string;
  readonly campaign_id: string;
  readonly campaign_run_id: string;
  readonly reason_code: CampaignSuppressionReasonV1;
  readonly suppressed_at: string;
}

/**
 * The send request Engagement consumes (FIX-ENG-007 plan draft I-1, agreed 2026-12-01): one per
 * recipient, keyed by `campaign_recipient_id`. Engagement picks the template from `campaign_type`.
 */
export interface CampaignSendRequestedPayloadV1 {
  readonly campaign_recipient_id: string;
  readonly campaign_id: string;
  readonly campaign_run_id: string;
  readonly recipient_user_id: string;
  /** A reference Engagement ignores (no notice names a property). */
  readonly property_id: string | null;
  readonly campaign_type: CampaignTypeV1;
  readonly requested_at: string;
}
