import type { Transaction } from '@fixora/platform-database';
import type { Outbox, OutboxEventInput } from '@fixora/platform-outbox';
import { isRecord } from '@fixora/shared-types';

import type {
  CompletionEvidenceRepository,
  ScopeChangeRepository,
  WorkOrderRepository,
} from '../../domain/aggregates/model.js';
import { countsAsEvidence } from '../../domain/state-machines/completion.js';
import type { TransitionRecord } from '../../domain/state-machines/common.js';
import type { TransitionContext, TransitionSink } from '../ports/transition-sink.js';
import {
  type EventContext,
  completionEvidenceAttachedEvent,
  customerSignedOffEvent,
  partInstalledEvent,
  scopeChangeDecidedEvent,
  scopeChangeRequestedEvent,
  scopeConfirmedEvent,
  serviceOutcomeRecordedEvent,
  technicianFindingRecordedEvent,
  workCompletedEvent,
  workOrderAcceptedEvent,
  workOrderCancelledEvent,
  workOrderClosedEvent,
  workOrderCreatedEvent,
  workStartedEvent,
  workCompletedInEndedVisitEvent,
  workStoppedUnfinishedEvent,
  workTaskCompletedEvent,
} from './service-events.js';

/**
 * The transactional outbox writer of FIX-SVC-004 (plan decisions D-1, D-2, D-4): it replaces the
 * pending sink of FIX-SVC-002 (D-20). For every `TransitionRecord` a command hands over, it reads the
 * saved rows inside the caller's transaction (the `service` schema only, through this domain's own
 * repositories) and appends the event the record announces in that same transaction, so a
 * rolled-back command writes no event and a failing append rolls the state change back (a failure
 * here is never caught).
 *
 * The map from `(aggregate, operation)` to an event is the one table below. A record the table calls
 * `NO_EVENT` publishes nothing (specification section 9 names no event for it, and none is invented:
 * outline A-2); a record the table does not list is a `TypeError`, so a new operation cannot be added
 * without deciding its event (`service-events.test.ts`).
 */

export interface SinkReaders {
  readonly workOrders: Pick<
    WorkOrderRepository,
    | 'loadWorkOrder'
    | 'listFindings'
    | 'listScopeConfirmations'
    | 'loadScopeVersion'
    | 'listWorkTasks'
    | 'listInstalledParts'
    | 'loadTechnicianCompletion'
    | 'loadCustomerSignoff'
    | 'listServiceOutcomes'
  >;
  readonly scopeChanges: Pick<ScopeChangeRepository, 'loadScopeChange'>;
  readonly evidence: Pick<CompletionEvidenceRepository, 'loadEvidence' | 'listEvidence'>;
}

export const NO_EVENT = 'NO_EVENT';

/** Every transition record the operations and commands produce, and the event it announces (or none). */
export const EVENT_OF_RECORD: Readonly<Record<string, string>> = Object.freeze({
  'WorkOrder:createWorkOrder': 'WORK_ORDER_CREATED',
  'WorkOrder:acceptWorkOrder': 'WORK_ORDER_ACCEPTED',
  'WorkOrder:beginTechnicianReview': NO_EVENT,
  'WorkOrder:confirmScope': 'SCOPE_CONFIRMED',
  // the visit facts are Marketplace Fulfillment's events (TECHNICIAN_EN_ROUTE, TECHNICIAN_ARRIVED)
  'WorkOrder:recordVisitScheduled': NO_EVENT,
  'WorkOrder:recordTechnicianEnRoute': NO_EVENT,
  'WorkOrder:recordTechnicianArrived': NO_EVENT,
  'WorkOrder:startWork': 'WORK_STARTED',
  'WorkOrder:completeWork': 'WORK_COMPLETED',
  'WorkOrder:openCustomerReview': NO_EVENT,
  'WorkOrder:closeWorkOrder': 'WORK_ORDER_CLOSED',
  // the scope change's own records announce the request and the decision
  'WorkOrder:requestScopeChange': NO_EVENT,
  'WorkOrder:approveScopeChange': NO_EVENT,
  'WorkOrder:rejectScopeChange': NO_EVENT,
  'WorkOrder:resumeApprovedWork': NO_EVENT,
  // section 9 names no event for the resume (A-2)
  'WorkOrder:resumeAfterRejection': NO_EVENT,
  // G-COM-004-1 step 1 (owner decision 2026-12-24): every row into CANCELLED announces it; the
  // staff close takes any of the three, so the cause is on the record, never read from this key
  'WorkOrder:cancelAfterRejection': 'WORK_ORDER_CANCELLED',
  'WorkOrder:supersedeWorkOrder': 'WORK_ORDER_CANCELLED',
  'WorkOrder:cancelAfterAssignmentEnded': 'WORK_ORDER_CANCELLED',
  // G-FUL-002-1 step 3: no state moves; the work order's started work is over, unfinished
  'WorkOrder:noticeStoppedWork': 'WORK_STOPPED_UNFINISHED',
  // ... or is over, completed in the instant in which the visit was ended
  'WorkOrder:noticeCompletedWork': 'WORK_COMPLETED_IN_ENDED_VISIT',
  'TechnicianFinding:recordTechnicianFinding': 'TECHNICIAN_FINDING_RECORDED',
  'ScopeVersion:confirmScope': NO_EVENT,
  'ScopeVersion:requestScopeChange': NO_EVENT,
  'ScopeChange:requestScopeChange': 'SCOPE_CHANGE_REQUESTED',
  'ScopeChange:approveScopeChange': 'SCOPE_CHANGE_APPROVED',
  'ScopeChange:rejectScopeChange': 'SCOPE_CHANGE_REJECTED',
  'WorkTask:recordWorkTask': 'WORK_TASK_COMPLETED',
  'InstalledPart:recordInstalledPart': 'PART_INSTALLED',
  'CompletionEvidence:requestCompletionEvidenceUpload': NO_EVENT,
  'CompletionEvidence:rejectEvidenceUpload': NO_EVENT,
  'CompletionEvidence:confirmEvidenceUpload': 'COMPLETION_EVIDENCE_ATTACHED',
  'CustomerSignoff:recordCustomerSignoff': 'CUSTOMER_SIGNED_OFF',
  'ServiceOutcome:recordServiceOutcome': 'SERVICE_OUTCOME_RECORDED',
  'RejectionPathChoice:recordRejectionPathChoice': NO_EVENT,
});

const missing = (record: TransitionRecord, what: string): TypeError =>
  new TypeError(`${record.aggregate}:${record.operation}: the ${what} is not in the transaction`);

function workOrderIdOf(record: TransitionRecord): string {
  if (record.workOrderId === undefined) throw missing(record, 'work order id of the child record');
  return record.workOrderId;
}

/** A child row of the work order the record names, by the record's own id. */
async function childOf<Row extends { readonly id: string }>(
  record: TransitionRecord,
  list: (workOrderId: string) => Promise<readonly Row[]>,
  what: string,
): Promise<Row> {
  const found = (await list(workOrderIdOf(record))).find((row) => row.id === record.aggregateId);
  if (found === undefined) throw missing(record, what);
  return found;
}

async function eventOf(
  readers: SinkReaders,
  tx: Transaction,
  record: TransitionRecord,
  context: EventContext,
): Promise<OutboxEventInput | undefined> {
  const key = `${record.aggregate}:${record.operation}`;
  const announced = EVENT_OF_RECORD[key];
  if (announced === undefined) {
    throw new TypeError(`the transition ${key} has no entry in the event table (FIX-SVC-004 D-2)`);
  }
  // G-COM-004-1 step 1, D-3: a cancellation is never silent, whatever operation made it
  if (
    record.aggregate === 'WorkOrder' &&
    record.to === 'CANCELLED' &&
    announced !== 'WORK_ORDER_CANCELLED'
  ) {
    throw new TypeError(`the transition ${key} enters CANCELLED and announces ${announced}`);
  }
  if (announced === NO_EVENT) return undefined;
  const { workOrders } = readers;

  switch (announced) {
    case 'TECHNICIAN_FINDING_RECORDED':
      return technicianFindingRecordedEvent(
        context,
        await childOf(record, (id) => workOrders.listFindings(tx, id), 'finding'),
      );
    case 'WORK_TASK_COMPLETED':
      return workTaskCompletedEvent(
        context,
        await childOf(record, (id) => workOrders.listWorkTasks(tx, id), 'work task'),
      );
    case 'PART_INSTALLED': {
      // FIX-SVC-008 D-3: version 2 names the work order's request, read as saved
      const part = await childOf(
        record,
        (id) => workOrders.listInstalledParts(tx, id),
        'installed part',
      );
      const workOrder = await workOrders.loadWorkOrder(tx, part.workOrderId);
      if (workOrder === undefined) throw missing(record, 'work order of the installed part');
      return partInstalledEvent(context, part, workOrder);
    }
    case 'SERVICE_OUTCOME_RECORDED':
      return serviceOutcomeRecordedEvent(
        context,
        await childOf(record, (id) => workOrders.listServiceOutcomes(tx, id), 'service outcome'),
      );
    case 'CUSTOMER_SIGNED_OFF': {
      const signoff = await workOrders.loadCustomerSignoff(tx, workOrderIdOf(record));
      if (signoff?.id !== record.aggregateId) throw missing(record, 'customer sign-off');
      return customerSignedOffEvent(context, signoff);
    }
    case 'SCOPE_CHANGE_REQUESTED':
    case 'SCOPE_CHANGE_APPROVED':
    case 'SCOPE_CHANGE_REJECTED': {
      const change = await readers.scopeChanges.loadScopeChange(tx, record.aggregateId);
      if (change === undefined) throw missing(record, 'scope change');
      if (announced === 'SCOPE_CHANGE_REQUESTED') return scopeChangeRequestedEvent(context, change);
      if (announced === 'SCOPE_CHANGE_REJECTED') return scopeChangeDecidedEvent(context, change);
      // FIX-SVC-006: version 2 carries the approved version's price total, read as saved
      const proposed = await workOrders.loadScopeVersion(tx, change.proposedScopeVersionId);
      if (proposed === undefined) throw missing(record, 'proposed scope version');
      return scopeChangeDecidedEvent(context, change, proposed);
    }
    case 'COMPLETION_EVIDENCE_ATTACHED': {
      const evidence = await readers.evidence.loadEvidence(tx, record.aggregateId);
      if (evidence === undefined) throw missing(record, 'evidence');
      return completionEvidenceAttachedEvent(context, evidence);
    }
    default:
      break;
  }

  const workOrder = await workOrders.loadWorkOrder(tx, record.aggregateId);
  if (workOrder === undefined) throw missing(record, 'work order');
  switch (announced) {
    case 'WORK_ORDER_CREATED':
      return workOrderCreatedEvent(context, workOrder);
    case 'WORK_ORDER_ACCEPTED':
      return workOrderAcceptedEvent(context, workOrder);
    case 'WORK_STARTED':
      return workStartedEvent(context, workOrder);
    case 'WORK_ORDER_CLOSED':
      return workOrderClosedEvent(context, workOrder);
    case 'WORK_ORDER_CANCELLED':
      return workOrderCancelledEvent(context, workOrder, record.cancellationCause);
    case 'WORK_STOPPED_UNFINISHED':
      return workStoppedUnfinishedEvent(context, workOrder, record.assignmentEndedAt);
    case 'WORK_COMPLETED_IN_ENDED_VISIT':
      return workCompletedInEndedVisitEvent(context, workOrder, record.assignmentEndedAt);
    case 'SCOPE_CONFIRMED': {
      const confirmation = (await workOrders.listScopeConfirmations(tx, workOrder.id)).at(-1);
      if (confirmation === undefined) throw missing(record, 'scope confirmation');
      const version = await workOrders.loadScopeVersion(tx, confirmation.scopeVersionId);
      if (version === undefined) throw missing(record, 'scope version');
      return scopeConfirmedEvent(context, workOrder, confirmation, version);
    }
    case 'WORK_COMPLETED': {
      const completion = await workOrders.loadTechnicianCompletion(tx, workOrder.id);
      if (completion === undefined) throw missing(record, 'technician completion');
      const evidenceIds = (await readers.evidence.listEvidence(tx, workOrder.id))
        .filter(countsAsEvidence)
        .map((e) => e.id);
      return workCompletedEvent(context, workOrder, completion, evidenceIds);
    }
    default:
      throw new TypeError(`${key}: no builder for ${announced}`);
  }
}

export function createOutboxTransitionSink(options: {
  readonly outbox: Outbox;
  readonly readers: SinkReaders;
}): TransitionSink {
  const { outbox, readers } = options;
  if (!isRecord(outbox) || typeof outbox.append !== 'function') {
    throw new TypeError('createOutboxTransitionSink: outbox must provide append');
  }
  return Object.freeze({
    kind: 'OUTBOX' as const,
    async record(
      tx: Transaction,
      records: readonly TransitionRecord[],
      context: TransitionContext,
    ): Promise<void> {
      for (const record of records) {
        const event = await eventOf(readers, tx, record, { actor: context.actor });
        // never caught: a failing append rolls the state change back (AC-01 atomicity)
        if (event !== undefined) await outbox.append(tx, event);
      }
    },
  });
}
