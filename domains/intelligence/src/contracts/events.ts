/**
 * @fixora/domain-intelligence - domain event contract (`contracts/events.ts`).
 *
 * The "./events" entry point of the exports map. Since FIX-INT-004 (plan sections 3 and 4) the
 * domain publishes two registered events, version 1, written through the transactional outbox in
 * the transaction of their state change; their payloads are typed in `@fixora/event-types`
 * (`intelligence.ts`) and their contracts are `contracts/events/intelligence/*.v1.schema.json`. The
 * other five events of specification section 9 stay `pending`, each for the reason
 * `INTELLIGENCE_EVENTS_NOT_REGISTERED` names. The events Intelligence consumes are declared here
 * too, as the consumers name them.
 */

export interface IntelligenceEventIdentity {
  readonly constant: string;
  readonly eventType: string;
  readonly version: 1;
}

const identity = (constant: string): IntelligenceEventIdentity =>
  Object.freeze({
    constant,
    eventType: `fixora.intelligence.${constant.toLowerCase()}`,
    version: 1 as const,
  });

export const INTELLIGENCE_PRODUCER = 'intelligence';

export const MODEL_EVALUATION_RECORDED = identity('MODEL_EVALUATION_RECORDED');
export const PROJECTION_REBUILT = identity('PROJECTION_REBUILT');

/** The two registered events, in the specification's order. */
export const INTELLIGENCE_EVENTS: readonly IntelligenceEventIdentity[] = Object.freeze([
  MODEL_EVALUATION_RECORDED,
  PROJECTION_REBUILT,
]);

/** The aggregate types the events name. */
export const INTELLIGENCE_EVENT_AGGREGATES = Object.freeze({
  evaluation: 'ModelEvaluation',
  projection: 'EventProjection',
} as const);

/**
 * The section 9 events left `pending` by FIX-INT-004, each with why (plan section 2; pinned by
 * `deferred.test.ts` against the registry).
 */
export const INTELLIGENCE_EVENTS_NOT_REGISTERED: Readonly<Record<string, string>> = Object.freeze({
  EXPERIMENT_STARTED:
    'OD-W9-11 A (founder round 27): no experiment can run (INTELLIGENCE_EXPERIMENT_GATED), so none starts',
  EXPERIMENT_ASSIGNED:
    'OD-W9-11 A (founder round 27): no experiment is RUNNING, so no subject is assigned',
  EXPERIMENT_COMPLETED: 'OD-W9-11 A (founder round 27): no experiment runs, so none completes',
  DEMAND_FORECAST_GENERATED: 'OD-W9-16 A (founder round 27): no forecast is built',
  SUPPLY_FORECAST_GENERATED: 'OD-W9-16 A (founder round 27): no forecast is built',
});

/**
 * The one projection (plan D-1): one fact per consumed event of the metric list, its fact type the
 * event constant.
 */
export const OPERATIONAL_EVENT_COUNTS = 'OPERATIONAL_EVENT_COUNTS';

/**
 * The eight event types the metric list counts (FIX-INT-002 D-3), by constant: what
 * `ProjectCanonicalEvents` consumes and the rebuild replays. `projected-events.test.ts` holds the
 * list to `METRIC_CATALOG`.
 */
export const PROJECTED_EVENT_TYPES: Readonly<Record<string, string>> = Object.freeze({
  SAFETY_ESCALATED: 'fixora.diagnosis_ai.safety_escalated',
  HUMAN_REVIEW_REQUESTED: 'fixora.diagnosis_ai.human_review_requested',
  AI_ANALYSIS_COMPLETED: 'fixora.diagnosis_ai.ai_analysis_completed',
  DIAGNOSTIC_RESULT_READY: 'fixora.diagnosis_ai.diagnostic_result_ready',
  MANUAL_DISPATCH_REQUIRED: 'fixora.marketplace_fulfillment.manual_dispatch_required',
  JOB_ACCEPTED: 'fixora.marketplace_fulfillment.job_accepted',
  JOB_OFFERED: 'fixora.marketplace_fulfillment.job_offered',
  SERVICE_REQUESTED: 'fixora.marketplace_fulfillment.service_requested',
});

/** The fact type (the event constant) of a projected event type, or `undefined`. */
export function factTypeOf(eventType: string): string | undefined {
  return Object.keys(PROJECTED_EVENT_TYPES).find((k) => PROJECTED_EVENT_TYPES[k] === eventType);
}

/** The events the evaluation, withdrawal and erasure consumers read (registered by their producers). */
export const CONSUMED_EVENT_TYPES = Object.freeze({
  DIAGNOSTIC_CASE_CREATED: 'fixora.diagnosis_ai.diagnostic_case_created',
  AI_ANALYSIS_COMPLETED: 'fixora.diagnosis_ai.ai_analysis_completed',
  HUMAN_REVIEW_COMPLETED: 'fixora.diagnosis_ai.human_review_completed',
  SERVICE_REQUESTED: 'fixora.marketplace_fulfillment.service_requested',
  WORK_ORDER_CREATED: 'fixora.service_execution.work_order_created',
  TECHNICIAN_FINDING_RECORDED: 'fixora.service_execution.technician_finding_recorded',
  SERVICE_OUTCOME_RECORDED: 'fixora.service_execution.service_outcome_recorded',
  CONSENT_WITHDRAWN: 'fixora.customer_identity.consent_withdrawn',
  USER_DELETION_DUE: 'fixora.customer_identity.user_deletion_due',
  ACCOUNT_ERASURE_REQUESTED: 'fixora.customer_identity.account_erasure_requested',
  TRUST_RISK_DELETION_CLEARED: 'fixora.trust_risk.trust_risk_deletion_cleared',
  TRUST_RISK_DELETION_VETOED: 'fixora.trust_risk.trust_risk_deletion_vetoed',
} as const);

/**
 * The section 10 producers whose events are not consumed, each with why (plan section 2; pinned by
 * `deferred.test.ts` against the manifest's `consumes`).
 */
export const INTELLIGENCE_CONSUMERS_NOT_BUILT: Readonly<Record<string, string>> = Object.freeze({
  growth:
    'OD-W9-13 A: no metric of the reviewed list counts a campaign event (lead item G-INT-004-4)',
  commerce:
    'OD-W9-13 A: no metric of the reviewed list counts a payment event; no provider is composed (OD-W6-17) (G-INT-004-4)',
  engagement:
    'OD-W9-13 A: no metric of the reviewed list counts a notification event (G-INT-004-4)',
  'marketplace-supply': 'OD-W9-13 A: no metric of the reviewed list counts a supply event',
  'home-intelligence': 'OD-W9-13 A: no metric of the reviewed list counts a home event',
  operations: 'OD-W9-13 A: no metric of the reviewed list counts an operations event',
  ecosystem: 'OD-W9-13 A: no metric of the reviewed list counts an ecosystem event',
});

/** The section 16 jobs not built, each with why (pinned by `deferred.test.ts`). */
export const INTELLIGENCE_JOBS_NOT_BUILT: Readonly<Record<string, string>> = Object.freeze({
  AssignExperiment: 'OD-W9-11 A (founder round 27): no experiment can run',
  GenerateForecasts: 'OD-W9-16 A (founder round 27): no forecast is built',
});
