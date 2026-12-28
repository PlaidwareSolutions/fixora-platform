import { type MoneyWire, toWire } from '@fixora/money';
import type { OutboxEventInput } from '@fixora/platform-outbox';

import {
  COMPLETION_EVIDENCE_ATTACHED,
  CUSTOMER_SIGNED_OFF,
  PART_INSTALLED,
  SCOPE_CHANGE_APPROVED,
  SCOPE_CHANGE_REJECTED,
  SCOPE_CHANGE_REQUESTED,
  SCOPE_CONFIRMED,
  SERVICE_AGGREGATES,
  SERVICE_OUTCOME_RECORDED,
  SERVICE_PRODUCER,
  type ServiceEventIdentity,
  TECHNICIAN_FINDING_RECORDED,
  WORK_COMPLETED,
  WORK_ORDER_ACCEPTED,
  WORK_ORDER_CANCELLED,
  WORK_ORDER_CLOSED,
  WORK_ORDER_CREATED,
  WORK_STARTED,
  WORK_COMPLETED_IN_ENDED_VISIT,
  WORK_STOPPED_UNFINISHED,
  WORK_TASK_COMPLETED,
} from '../../contracts/events.js';
import type {
  CompletionEvidence,
  CustomerSignoff,
  InstalledPart,
  ScopeChange,
  ScopeConfirmation,
  ScopeVersion,
  ServiceOutcome,
  TechnicianCompletion,
  TechnicianFinding,
  WorkOrder,
  WorkTask,
} from '../../domain/aggregates/model.js';
import {
  CANCELLATION_CAUSES,
  type CancellationCause,
} from '../../domain/value-objects/vocabulary.js';
import {
  isStartedAndUnfinished,
  isWorkCompleted,
} from '../../domain/state-machines/transitions.js';
import type { TransitionContext } from '../ports/transition-sink.js';

/**
 * The outbox inputs of the eighteen Service Execution events (FIX-SVC-004 plan sections 3 and 4, D-1
 * to D-3), built from the rows as the repositories saved them, inside the transaction of the state
 * change. Pure: no clock, no I/O. The outbox mints `event_id` and `recorded_at`, takes the
 * correlation (and, inside a consumer, the causation) from the unit of work and validates the whole
 * envelope against the registered schema before any statement (FIX-EVT-002). Payloads carry
 * identifiers, closed codes, counts and instants: never a work description, a finding text, a part
 * description, a summary, a bucket or object key, a price line or an address. A make, model or
 * serial number is carried by `PART_INSTALLED` version 2 only (FIX-SVC-008 D-3, `CONFIDENTIAL`). The one amount is the approved price total on `SCOPE_CONFIRMED` and
 * `SCOPE_CHANGE_APPROVED` version 2 (FIX-SVC-006, correction W6-C4). A builder refuses a row that does not show the fact its event announces (a `TypeError`,
 * so the command fails closed and rolls back).
 */

export interface EventContext {
  readonly actor: TransitionContext['actor'];
}

function envelope(
  context: EventContext,
  identity: ServiceEventIdentity,
  aggregate: { readonly type: string; readonly id: string },
  occurredAt: Date,
  payload: Readonly<Record<string, unknown>>,
): OutboxEventInput {
  return Object.freeze({
    event_type: identity.eventType,
    event_version: identity.version,
    producer: SERVICE_PRODUCER,
    aggregate_type: aggregate.type,
    aggregate_id: aggregate.id,
    occurred_at: occurredAt,
    actor_type: context.actor.type,
    actor_id: context.actor.id,
    market_id: null,
    causation_id: null,
    payload: Object.freeze(payload),
  });
}

const iso = (value: Date): string => value.toISOString();

/**
 * FIX-SVC-006 (founder round 18, correction W6-C4): the total of a version's technician-confirmed
 * price as the ADR-0018 M-7 wire object (M-8: converted only through `toWire`), `null` for a version
 * recorded without a price. The total only: the lines never leave the domain in an event.
 */
const approvedTotal = (version: ScopeVersion): MoneyWire | null =>
  version.price === null ? null : toWire(version.price.total);

function refuse(identity: ServiceEventIdentity, what: string): never {
  throw new TypeError(`${identity.constant}: ${what}`);
}

const WORK_ORDER = SERVICE_AGGREGATES.workOrder;

export function workOrderCreatedEvent(context: EventContext, saved: WorkOrder): OutboxEventInput {
  if (saved.state !== 'CREATED') refuse(WORK_ORDER_CREATED, `the work order is ${saved.state}`);
  return envelope(
    context,
    WORK_ORDER_CREATED,
    { type: WORK_ORDER, id: saved.id },
    saved.createdAt,
    {
      work_order_id: saved.id,
      service_request_id: saved.serviceRequestId,
      assignment_id: saved.assignmentId,
      technician_id: saved.technicianId,
      state: 'CREATED',
      created_at: iso(saved.createdAt),
    },
  );
}

/** The work order as saved after the move (the same command may have moved it on: the instant is its). */
export function workOrderAcceptedEvent(context: EventContext, saved: WorkOrder): OutboxEventInput {
  return envelope(
    context,
    WORK_ORDER_ACCEPTED,
    { type: WORK_ORDER, id: saved.id },
    saved.stateChangedAt,
    {
      work_order_id: saved.id,
      service_request_id: saved.serviceRequestId,
      technician_id: saved.technicianId,
      accepted_at: iso(saved.stateChangedAt),
    },
  );
}

export function technicianFindingRecordedEvent(
  context: EventContext,
  finding: TechnicianFinding,
): OutboxEventInput {
  return envelope(
    context,
    TECHNICIAN_FINDING_RECORDED,
    { type: SERVICE_AGGREGATES.technicianFinding, id: finding.id },
    finding.createdAt,
    {
      finding_id: finding.id,
      work_order_id: finding.workOrderId,
      technician_id: finding.technicianId,
      source_type: finding.sourceType,
      observed_at: iso(finding.observedAt),
      supersedes_finding_id: finding.supersedesFindingId,
    },
  );
}

/** The confirmation `confirmScope` wrote and the immutable version it names (invariant 2). */
export function scopeConfirmedEvent(
  context: EventContext,
  saved: WorkOrder,
  confirmation: ScopeConfirmation,
  version: ScopeVersion,
): OutboxEventInput {
  if (
    confirmation.workOrderId !== saved.id ||
    version.id !== confirmation.scopeVersionId ||
    version.workOrderId !== saved.id
  ) {
    refuse(SCOPE_CONFIRMED, 'the confirmation is not of this work order');
  }
  return envelope(
    context,
    SCOPE_CONFIRMED,
    { type: WORK_ORDER, id: saved.id },
    confirmation.confirmedAt,
    {
      work_order_id: saved.id,
      service_request_id: saved.serviceRequestId,
      scope_version_id: version.id,
      previous_scope_version_id: version.basedOnScopeVersionId,
      version_number: version.versionNumber,
      confirmed_by_technician_id: confirmation.confirmedByTechnicianId,
      confirmed_at: iso(confirmation.confirmedAt),
      // FIX-SVC-006 (W6-C4): version 2 carries the price total as stored, never the lines
      approved_total: approvedTotal(version),
    },
  );
}

export function scopeChangeRequestedEvent(
  context: EventContext,
  change: ScopeChange,
): OutboxEventInput {
  if (change.status !== 'PENDING') refuse(SCOPE_CHANGE_REQUESTED, `the change is ${change.status}`);
  return envelope(
    context,
    SCOPE_CHANGE_REQUESTED,
    { type: SERVICE_AGGREGATES.scopeChange, id: change.id },
    change.requestedAt,
    {
      scope_change_id: change.id,
      work_order_id: change.workOrderId,
      base_scope_version_id: change.baseScopeVersionId,
      proposed_scope_version_id: change.proposedScopeVersionId,
      requested_by_technician_id: change.requestedByTechnicianId,
      requested_at: iso(change.requestedAt),
    },
  );
}

/**
 * `SCOPE_CHANGE_APPROVED` (version 2, with the approved version's price total: FIX-SVC-006) or
 * `SCOPE_CHANGE_REJECTED` (version 1, no amount) (Catalog section 17: the approval actor). An
 * approval needs the proposed version the change names, as saved: the approval approves its price.
 */
export function scopeChangeDecidedEvent(
  context: EventContext,
  change: ScopeChange,
  proposed?: ScopeVersion,
): OutboxEventInput {
  const identity = change.status === 'APPROVED' ? SCOPE_CHANGE_APPROVED : SCOPE_CHANGE_REJECTED;
  if (change.status === 'PENDING') refuse(identity, 'the change is not decided');
  if (change.decidedAt === null || change.decidedByUserId === null) {
    refuse(identity, 'the decision is not on the saved row');
  }
  const base = {
    scope_change_id: change.id,
    work_order_id: change.workOrderId,
    base_scope_version_id: change.baseScopeVersionId,
    proposed_scope_version_id: change.proposedScopeVersionId,
    decided_by_user_id: change.decidedByUserId,
    decided_at: iso(change.decidedAt),
  };
  if (change.status === 'APPROVED') {
    if (
      proposed?.id !== change.proposedScopeVersionId ||
      proposed.workOrderId !== change.workOrderId
    ) {
      refuse(identity, 'the approved version is not the one the change proposes');
    }
    return envelope(
      context,
      identity,
      { type: SERVICE_AGGREGATES.scopeChange, id: change.id },
      change.decidedAt,
      { ...base, approved_total: approvedTotal(proposed) },
    );
  }
  return envelope(
    context,
    identity,
    { type: SERVICE_AGGREGATES.scopeChange, id: change.id },
    change.decidedAt,
    base,
  );
}

export function workStartedEvent(context: EventContext, saved: WorkOrder): OutboxEventInput {
  return envelope(context, WORK_STARTED, { type: WORK_ORDER, id: saved.id }, saved.stateChangedAt, {
    work_order_id: saved.id,
    service_request_id: saved.serviceRequestId,
    technician_id: saved.technicianId,
    started_at: iso(saved.stateChangedAt),
  });
}

export function workTaskCompletedEvent(context: EventContext, task: WorkTask): OutboxEventInput {
  return envelope(
    context,
    WORK_TASK_COMPLETED,
    { type: SERVICE_AGGREGATES.workTask, id: task.id },
    task.completedAt,
    {
      work_task_id: task.id,
      work_order_id: task.workOrderId,
      scope_version_id: task.scopeVersionId,
      technician_id: task.performedByTechnicianId,
      completed_at: iso(task.completedAt),
    },
  );
}

/**
 * Invariant 6's feed to Home Intelligence, version 2 (FIX-SVC-008 D-3; reverses FIX-SVC-004 D-3 for
 * this version): references and a count, plus the work order's request, the equipment the part was
 * fitted to and the make, model and serial number as stored (`CONFIDENTIAL`), so Home learns the
 * technician-confirmed equipment facts from the payload (ADR-0011 R2). Built from the saved part
 * and its work order; a part of another work order is refused.
 */
export function partInstalledEvent(
  context: EventContext,
  part: InstalledPart,
  workOrder: WorkOrder,
): OutboxEventInput {
  if (workOrder.id !== part.workOrderId)
    refuse(PART_INSTALLED, 'the part is not of this work order');
  return envelope(
    context,
    PART_INSTALLED,
    { type: SERVICE_AGGREGATES.installedPart, id: part.id },
    part.installedAt,
    {
      installed_part_id: part.id,
      work_order_id: part.workOrderId,
      work_task_id: part.workTaskId,
      quantity: part.quantity,
      technician_id: part.installedByTechnicianId,
      installed_at: iso(part.installedAt),
      supersedes_installed_part_id: part.supersedesInstalledPartId,
      service_request_id: workOrder.serviceRequestId,
      equipment_id: part.equipmentId,
      manufacturer: part.manufacturer,
      model_number: part.modelNumber,
      serial_number: part.serialNumber,
    },
  );
}

export function completionEvidenceAttachedEvent(
  context: EventContext,
  evidence: CompletionEvidence,
): OutboxEventInput {
  if (evidence.processingStatus !== 'UPLOADED' || evidence.verifiedAt === null) {
    refuse(COMPLETION_EVIDENCE_ATTACHED, 'the evidence is not verified');
  }
  return envelope(
    context,
    COMPLETION_EVIDENCE_ATTACHED,
    { type: SERVICE_AGGREGATES.completionEvidence, id: evidence.id },
    evidence.verifiedAt,
    {
      evidence_id: evidence.id,
      work_order_id: evidence.workOrderId,
      evidence_kind: evidence.evidenceKind,
      content_type: evidence.contentType,
      size_bytes: evidence.sizeBytes,
      verified_at: iso(evidence.verifiedAt),
    },
  );
}

/** The fact Fulfillment ends the assignment from (D-10): the work order's assignment and technician. */
export function workCompletedEvent(
  context: EventContext,
  saved: WorkOrder,
  completion: TechnicianCompletion,
  evidenceIds: readonly string[],
): OutboxEventInput {
  if (saved.state !== 'COMPLETED') refuse(WORK_COMPLETED, `the work order is ${saved.state}`);
  if (completion.workOrderId !== saved.id) refuse(WORK_COMPLETED, 'the completion is not its own');
  return envelope(
    context,
    WORK_COMPLETED,
    { type: WORK_ORDER, id: saved.id },
    completion.completedAt,
    {
      work_order_id: saved.id,
      service_request_id: saved.serviceRequestId,
      assignment_id: saved.assignmentId,
      technician_id: saved.technicianId,
      technician_completion_id: completion.id,
      policy_decision_id: completion.policyDecisionId,
      evidence_ids: [...evidenceIds],
      completed_at: iso(completion.completedAt),
    },
  );
}

export function customerSignedOffEvent(
  context: EventContext,
  signoff: CustomerSignoff,
): OutboxEventInput {
  return envelope(
    context,
    CUSTOMER_SIGNED_OFF,
    { type: SERVICE_AGGREGATES.customerSignoff, id: signoff.id },
    signoff.signedOffAt,
    {
      customer_signoff_id: signoff.id,
      work_order_id: signoff.workOrderId,
      technician_completion_id: signoff.technicianCompletionId,
      signed_off_by_user_id: signoff.signedOffByUserId,
      recorded_for_homeowner: signoff.recordedByUserId !== null,
      signed_off_at: iso(signoff.signedOffAt),
    },
  );
}

export function serviceOutcomeRecordedEvent(
  context: EventContext,
  outcome: ServiceOutcome,
): OutboxEventInput {
  return envelope(
    context,
    SERVICE_OUTCOME_RECORDED,
    { type: SERVICE_AGGREGATES.serviceOutcome, id: outcome.id },
    outcome.recordedAt,
    {
      service_outcome_id: outcome.id,
      work_order_id: outcome.workOrderId,
      outcome_code: outcome.outcomeCode,
      supersedes_outcome_id: outcome.supersedesOutcomeId,
      recorded_at: iso(outcome.recordedAt),
    },
  );
}

export function workOrderClosedEvent(context: EventContext, saved: WorkOrder): OutboxEventInput {
  if (saved.state !== 'CLOSED') refuse(WORK_ORDER_CLOSED, `the work order is ${saved.state}`);
  return envelope(
    context,
    WORK_ORDER_CLOSED,
    { type: WORK_ORDER, id: saved.id },
    saved.stateChangedAt,
    {
      work_order_id: saved.id,
      service_request_id: saved.serviceRequestId,
      state: 'CLOSED',
      closed_at: iso(saved.stateChangedAt),
    },
  );
}

/**
 * G-COM-004-1 step 1 (owner decision 2026-12-24, item 3): the work order was cancelled, with the
 * cause its rule stated on the transition record. Never the staff reason, which stays in the audit
 * row. A record without a cause is refused, so the cancellation rolls back (D-3).
 */
export function workOrderCancelledEvent(
  context: EventContext,
  saved: WorkOrder,
  cause: CancellationCause | undefined,
): OutboxEventInput {
  if (saved.state !== 'CANCELLED') refuse(WORK_ORDER_CANCELLED, `the work order is ${saved.state}`);
  if (cause === undefined || !CANCELLATION_CAUSES.includes(cause)) {
    refuse(WORK_ORDER_CANCELLED, 'the transition record states no known cause');
  }
  return envelope(
    context,
    WORK_ORDER_CANCELLED,
    { type: WORK_ORDER, id: saved.id },
    saved.stateChangedAt,
    {
      work_order_id: saved.id,
      service_request_id: saved.serviceRequestId,
      state: 'CANCELLED',
      cause,
      cancelled_at: iso(saved.stateChangedAt),
    },
  );
}

/**
 * G-FUL-002-1 step 3: the work had started and its assignment ended before the work was completed.
 * Refused for a work order whose work never started, or was completed. Never why the visit ended.
 */
export function workStoppedUnfinishedEvent(
  context: EventContext,
  saved: WorkOrder,
  assignmentEndedAt: Date | undefined,
): OutboxEventInput {
  if (!isStartedAndUnfinished(saved)) {
    refuse(WORK_STOPPED_UNFINISHED, `the work order is ${saved.state}, work ${saved.workStart}`);
  }
  return endedVisitEvent(context, WORK_STOPPED_UNFINISHED, saved, assignmentEndedAt);
}

/**
 * G-FUL-002-1 step 3 (D-9): the work was completed in the instant in which its visit was ended, so the
 * request went back to dispatch, or was closed, although the work is done. Refused for any other work.
 */
export function workCompletedInEndedVisitEvent(
  context: EventContext,
  saved: WorkOrder,
  assignmentEndedAt: Date | undefined,
): OutboxEventInput {
  if (!isWorkCompleted(saved)) {
    refuse(WORK_COMPLETED_IN_ENDED_VISIT, `the work order is ${saved.state}`);
  }
  return endedVisitEvent(context, WORK_COMPLETED_IN_ENDED_VISIT, saved, assignmentEndedAt);
}

function endedVisitEvent(
  context: EventContext,
  identity: typeof WORK_STOPPED_UNFINISHED,
  saved: WorkOrder,
  assignmentEndedAt: Date | undefined,
): OutboxEventInput {
  if (assignmentEndedAt === undefined) {
    refuse(identity, 'the record does not say when the assignment ended');
  }
  return envelope(context, identity, { type: WORK_ORDER, id: saved.id }, assignmentEndedAt, {
    work_order_id: saved.id,
    service_request_id: saved.serviceRequestId,
    assignment_ended_at: iso(assignmentEndedAt),
  });
}
