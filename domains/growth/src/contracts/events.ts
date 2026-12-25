/**
 * @fixora/domain-growth - domain event contract (`contracts/events.ts`).
 *
 * The "./events" entry point of the exports map. Since FIX-GROW-004 Part A (plan section 3) the
 * domain publishes six registered events, version 1, written through the transactional outbox in the
 * transaction of their state change; their payloads are typed in `@fixora/event-types`
 * (`growth.ts`) and their contracts are `contracts/events/growth/*.v1.schema.json`. The other four
 * events of specification section 9 stay `pending`, each for the reason `GROWTH_EVENTS_NOT_REGISTERED`
 * names. The event types of the events Growth consumes are declared here too, as the consumers name
 * them.
 */

export interface GrowthEventIdentity {
  readonly constant: string;
  readonly eventType: string;
  readonly version: 1;
}

const identity = (constant: string): GrowthEventIdentity =>
  Object.freeze({
    constant,
    eventType: `fixora.growth.${constant.toLowerCase()}`,
    version: 1 as const,
  });

export const GROWTH_PRODUCER = 'growth';

export const CAMPAIGN_CREATED = identity('CAMPAIGN_CREATED');
export const CAMPAIGN_SCHEDULED = identity('CAMPAIGN_SCHEDULED');
export const CAMPAIGN_RUN_STARTED = identity('CAMPAIGN_RUN_STARTED');
/** FIX-GROW-006: a job paused the open run on a terminal failure; Operations opens a case. */
export const CAMPAIGN_RUN_FAILED = identity('CAMPAIGN_RUN_FAILED');
export const CAMPAIGN_RECIPIENT_ELIGIBLE = identity('CAMPAIGN_RECIPIENT_ELIGIBLE');
export const CAMPAIGN_RECIPIENT_SUPPRESSED = identity('CAMPAIGN_RECIPIENT_SUPPRESSED');
/** The send request Engagement consumes (FIX-ENG-007 plan draft I-1, agreed 2026-12-01). */
export const CAMPAIGN_SEND_REQUESTED = identity('CAMPAIGN_SEND_REQUESTED');

/** The seven registered events, in the specification's order (the run failure after the start). */
export const GROWTH_EVENTS: readonly GrowthEventIdentity[] = Object.freeze([
  CAMPAIGN_CREATED,
  CAMPAIGN_SCHEDULED,
  CAMPAIGN_RUN_STARTED,
  CAMPAIGN_RUN_FAILED,
  CAMPAIGN_RECIPIENT_ELIGIBLE,
  CAMPAIGN_RECIPIENT_SUPPRESSED,
  CAMPAIGN_SEND_REQUESTED,
]);

/**
 * The section 9 events left `pending` by Part A, each with why (plan D-1; pinned by
 * `deferred.test.ts` against the registry).
 */
export const GROWTH_EVENTS_NOT_REGISTERED: Readonly<Record<string, string>> = Object.freeze({
  CAMPAIGN_CONVERTED:
    'OD-W9-10 A (2026-12-24): what followed a reminder is recorded as facts only and no conversion is claimed, so RecordCampaignConversion stays refused and nothing is announced; a decided attribution rule would register it',
  LIFECYCLE_STATE_CHANGED:
    'OD-W9-26 A names the states but no derivation rule is recorded; UpdateLifecycleState is refused (FIX-GROW-002 D-13), so no lifecycle state changes (lead item G-GROW-004-3)',
  OFFER_CREATED: 'OD-W9-08 A (founder round 27): no monetary offer; no Offer is built',
  TECHNICIAN_CAPACITY_OPPORTUNITY_CREATED:
    'OD-W9-04 (i): capacity campaigns are not a decided type and depend on FD-12 (open); CapacityDemandScan is not built',
});

/** The aggregate types the events name. */
export const GROWTH_EVENT_AGGREGATES = Object.freeze({
  campaign: 'Campaign',
  recipient: 'CampaignRecipient',
} as const);

/** The events the consumers read (registered by their producers). */
export const CONSUMED_EVENT_TYPES = Object.freeze({
  CONSENT_WITHDRAWN: 'fixora.customer_identity.consent_withdrawn',
  COMMUNICATION_PREFERENCE_CHANGED: 'fixora.customer_identity.communication_preference_changed',
  USER_DELETION_DUE: 'fixora.customer_identity.user_deletion_due',
  ACCOUNT_ERASURE_REQUESTED: 'fixora.customer_identity.account_erasure_requested',
  TRUST_RISK_DELETION_CLEARED: 'fixora.trust_risk.trust_risk_deletion_cleared',
  TRUST_RISK_DELETION_VETOED: 'fixora.trust_risk.trust_risk_deletion_vetoed',
  // FIX-GROW-004 Part B (FIX-ENG-007 I-2): the settling events of a promotional send
  NOTIFICATION_DELIVERED: 'fixora.engagement.notification_delivered',
  NOTIFICATION_FAILED: 'fixora.engagement.notification_failed',
  // FIX-VS-011 (OD-W9-10 A, plan F-1): what followed a reminder, recorded as facts
  SERVICE_REQUESTED: 'fixora.marketplace_fulfillment.service_requested',
  WORK_COMPLETED: 'fixora.service_execution.work_completed',
} as const);

/**
 * The section 10 consumers not built by Part A, each with why (plan section 2; pinned by
 * `deferred.test.ts` against the manifest's `consumes`).
 */
export const GROWTH_CONSUMERS_NOT_BUILT: Readonly<Record<string, string>> = Object.freeze({
  MAINTENANCE_DUE:
    'OD-W9-07: equipment and service-history signals are gated attributes; the only decided campaign is the region-scoped seasonal reminder, whose audience the job reads (FIX-GROW-004 hand-off H-4)',
  WARRANTY_EXPIRING:
    'OD-W9-07: warranty signals are gated attributes and no campaign type uses them (FIX-GROW-004 hand-off H-4)',
  DIAGNOSTIC_RESULT_READY:
    'OD-W9-07 and OD-W9-22: a diagnosis is sensitive; no decided campaign uses it (FIX-GROW-004 hand-off H-4)',
  TECHNICIAN_AVAILABILITY_CHANGED:
    'OD-W9-04 (i): capacity campaigns are not a decided type and depend on FD-12 (open)',
  REVIEW_SUBMITTED:
    'Engagement left REVIEW_SUBMITTED pending (FIX-ENG-004); no Growth use is decided (lifecycle derivation, lead item G-GROW-004-3)',
});

/** The section 16 jobs not built by Part A, each with why (pinned by `deferred.test.ts`). */
export const GROWTH_JOBS_NOT_BUILT: Readonly<Record<string, string>> = Object.freeze({
  CapacityDemandScan:
    'OD-W9-04 (i): capacity campaigns are not a decided type and depend on FD-12 (open)',
  AttributionProjection:
    'OD-W9-10 A names no window, so nothing is ever recomputed: the two fact consumers (growth.service-requested, growth.work-completed) do this work as events arrive (FIX-VS-011 plan F-7)',
  LifecycleRecalculation:
    'OD-W9-26 A names the states but no derivation rule is recorded (lead item G-GROW-004-3)',
});
