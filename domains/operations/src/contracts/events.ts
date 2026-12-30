/**
 * @fixora/domain-operations - domain event contract (`contracts/events.ts`).
 *
 * The "./events" entry point of the exports map. The canonical events this domain publishes are
 * declared in `manifest.yaml`. Since FIX-OPS-004 Part A1 (plan D-8) the five case events are
 * registered (`contracts/events/operations/*.v1.schema.json`) and written through the outbox in the
 * transaction of their state change. Since Part C (plan D-26 to D-28) the three manual-action events
 * are registered and written the same way; `SLA_AT_RISK` stays pending (G-OPS-004-2).
 *
 * Consumed: the held report of the ADR-0017 account-deletion run consumes `ACCOUNT_ERASURE_REQUESTED`
 * (G-OPS-001-1, reporting half); the case intake consumes the failure signals of plan D-2 (Part A1) and D-21 (Part B),
 * Growth's failed campaign run (FIX-GROW-006) and Trust & Risk's complaint (G-OPS-004-8).
 *
 * Types and constants only: no runtime dependency, no `Transaction`.
 */
export const CONSUMED_EVENT_TYPES = Object.freeze({
  ACCOUNT_ERASURE_REQUESTED: 'fixora.customer_identity.account_erasure_requested',
  MANUAL_DISPATCH_REQUIRED: 'fixora.marketplace_fulfillment.manual_dispatch_required',
  CREDENTIAL_REJECTED: 'fixora.marketplace_supply.credential_rejected',
  CREDENTIAL_EXPIRED: 'fixora.marketplace_supply.credential_expired',
  NOTIFICATION_FAILED: 'fixora.engagement.notification_failed',
  SAFETY_ESCALATED: 'fixora.diagnosis_ai.safety_escalated',
  // FIX-OPS-004 Part B (plan D-21): Commerce's money failures and Trust & Risk's claims
  PAYMENT_CAPTURE_FAILED: 'fixora.commerce.payment_capture_failed',
  PAYOUT_FAILED: 'fixora.commerce.payout_failed',
  CLAIM_OPENED: 'fixora.trust_risk.claim_opened',
  // FIX-GROW-006 (plan D-4): a campaign run a Growth job paused on a terminal failure
  CAMPAIGN_RUN_FAILED: 'fixora.growth.campaign_run_failed',
  // G-OPS-004-8 (plan D-1): a complaint staff recorded
  COMPLAINT_OPENED: 'fixora.trust_risk.complaint_opened',
  // G-OPS-004-9 (plan D-1): an incident staff recorded
  INCIDENT_OPENED: 'fixora.trust_risk.incident_opened',
  // G-FUL-002-1 step 3: started work that stopped before it was completed
  WORK_STOPPED_UNFINISHED: 'fixora.service_execution.work_stopped_unfinished',
  // G-FUL-002-1 step 3: work completed in the instant in which its visit was ended
  WORK_COMPLETED_IN_ENDED_VISIT: 'fixora.service_execution.work_completed_in_ended_visit',
} as const);

/** The identity of a registered event: its catalog constant, type and payload version. */
export interface OperationsEventIdentity {
  readonly constant: string;
  readonly eventType: string;
  readonly version: number;
}

const identity = <C extends string, T extends string>(constant: C, eventType: T) =>
  Object.freeze({ constant, eventType, version: 1 as const });

export const OPS_CASE_CREATED = identity('OPS_CASE_CREATED', 'fixora.operations.ops_case_created');
export const OPS_CASE_ASSIGNED = identity(
  'OPS_CASE_ASSIGNED',
  'fixora.operations.ops_case_assigned',
);
export const OPS_CASE_ESCALATED = identity(
  'OPS_CASE_ESCALATED',
  'fixora.operations.ops_case_escalated',
);
export const OPS_CASE_RESOLVED = identity(
  'OPS_CASE_RESOLVED',
  'fixora.operations.ops_case_resolved',
);
export const OPS_CASE_CLOSED = identity('OPS_CASE_CLOSED', 'fixora.operations.ops_case_closed');
export const MANUAL_ACTION_PROPOSED = identity(
  'MANUAL_ACTION_PROPOSED',
  'fixora.operations.manual_action_proposed',
);
export const MANUAL_ACTION_EXECUTED = identity(
  'MANUAL_ACTION_EXECUTED',
  'fixora.operations.manual_action_executed',
);
export const MANUAL_ACTION_FAILED = identity(
  'MANUAL_ACTION_FAILED',
  'fixora.operations.manual_action_failed',
);

/** The registered Operations events, in catalog order. */
export const OPERATIONS_PUBLISHED_EVENTS: readonly OperationsEventIdentity[] = Object.freeze([
  OPS_CASE_CREATED,
  OPS_CASE_ASSIGNED,
  OPS_CASE_ESCALATED,
  OPS_CASE_RESOLVED,
  OPS_CASE_CLOSED,
  MANUAL_ACTION_PROPOSED,
  MANUAL_ACTION_EXECUTED,
  MANUAL_ACTION_FAILED,
]);

/** The state a case is in after each event (a type, never a value: the case's saved state is sent). */
export type OpsCaseCreatedState = 'OPEN';
export type OpsCaseAssignedState =
  'ASSIGNED' | 'IN_PROGRESS' | 'WAITING_EXTERNAL' | 'WAITING_CUSTOMER' | 'ESCALATED';
export type OpsCaseEscalatedState = 'ESCALATED';
export type OpsCaseResolvedState = 'RESOLVED';
export type OpsCaseClosedState = 'CLOSED';

interface CaseEventBase {
  readonly case_id: string;
  readonly case_kind: string;
  readonly ops_queue_id: string | null;
  readonly case_version: number;
}

export interface OpsCaseCreatedPayload extends CaseEventBase {
  readonly subject_type: string;
  readonly subject_id: string;
  readonly state: OpsCaseCreatedState;
}

export interface OpsCaseAssignedPayload extends CaseEventBase {
  readonly assignment_id: string;
  readonly assignee_user_id: string;
  readonly previous_assignment_id: string | null;
  readonly state: OpsCaseAssignedState;
}

export interface OpsCaseEscalatedPayload extends CaseEventBase {
  readonly escalation_id: string;
  readonly reason_code: string;
  readonly state: OpsCaseEscalatedState;
}

export interface OpsCaseResolvedPayload extends CaseEventBase {
  readonly state: OpsCaseResolvedState;
}

export interface OpsCaseClosedPayload extends CaseEventBase {
  readonly state: OpsCaseClosedState;
}

/**
 * The manual-action events (FIX-OPS-004 Part C, D-26 to D-28): identifiers, closed codes, the state
 * and the action's version only. Never the recorded input, a note or anything of the target but its
 * type and id.
 */
export type ManualActionProposedState = 'PROPOSED';
export type ManualActionExecutedState = 'SUCCEEDED';
export type ManualActionFailedState = 'FAILED' | 'REJECTED';

interface ManualActionEventBase {
  readonly manual_action_id: string;
  readonly ops_case_id: string | null;
  readonly action_kind: string;
  readonly target_type: string;
  readonly target_id: string;
  readonly action_version: number;
}

export interface ManualActionProposedPayload extends ManualActionEventBase {
  readonly reason_code: string;
  readonly state: ManualActionProposedState;
  /** The served case's version after the proposal claimed it (FIX-OPS-002 D-20). */
  readonly case_version: number;
}

export interface ManualActionExecutedPayload extends ManualActionEventBase {
  readonly state: ManualActionExecutedState;
  readonly execution_operation_id: string;
  readonly outcome_code: string;
}

/** D-27: the owning domain answered a failure (`FAILED`) or refused the call (`REJECTED`). */
export interface ManualActionFailedPayload extends ManualActionEventBase {
  readonly state: ManualActionFailedState;
  readonly execution_operation_id: string;
  readonly outcome_code: string;
}
