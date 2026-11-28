import type { Transaction } from '@fixora/platform-database';

import type {
  NeedsPersonRecordListDto,
  RefusedCompletionListDto,
} from '../../domain/aggregates/exception-records.js';
import { isUuid } from '../../domain/value-objects/checks.js';
import { type ServiceRuntime, requestInvalid } from '../commands/runtime.js';
import { LIST_LIMIT } from './queries.js';

/**
 * FIX-SVC-007 D-8 (OD-W5-02 option B): the two staff lists of the records a person must look at.
 * Staff only (the route's `work-order.staff-read` under the staff session rules); each page is one
 * read of `LIST_LIMIT + 1` rows, oldest first, keyset on `(recorded_at, id)`, and one audit row
 * written in the same transaction (the OD-SVC-003-02 D-9 precedent). Service Execution's own facts
 * only: no other domain is read and no personal detail is returned (OD-W8-06 A).
 */

/** The list actions of the audit trail. */
export const EXCEPTION_LIST_ACTIONS = Object.freeze({
  needsPerson: 'work-order.needs-person.list',
  refusedCompletion: 'work-order.refused-completion.list',
} as const);

function readPage(viewerUserId: string, after: string | undefined, name: string): void {
  if (after !== undefined && !isUuid(after)) throw requestInvalid(['after']);
  if (!isUuid(viewerUserId)) throw new TypeError(`${name}: viewer must be a uuid`);
}

export async function listNeedsPersonRecords(
  runtime: ServiceRuntime,
  tx: Transaction,
  viewerUserId: string,
  after?: string,
): Promise<NeedsPersonRecordListDto> {
  readPage(viewerUserId, after, 'listNeedsPersonRecords');
  const rows = await runtime.exceptions.listNeedsPerson(tx, LIST_LIMIT + 1, after);
  const page = rows.slice(0, LIST_LIMIT);
  await runtime.audit(tx, {
    actor: { type: 'user', id: viewerUserId },
    action: EXCEPTION_LIST_ACTIONS.needsPerson,
    after: { rows: page.length, after: after ?? null },
  });
  return Object.freeze({
    records: Object.freeze(
      page.map(({ record, workOrderState }) =>
        Object.freeze({
          record_id: record.id,
          kind: record.kind,
          reason_code: record.reasonCode,
          assignment_id: record.assignmentId,
          work_order_id: record.workOrderId,
          work_order_state: workOrderState,
          source_event_id: record.sourceEventId,
          recorded_at: record.recordedAt.toISOString(),
        }),
      ),
    ),
    next_after: rows.length > LIST_LIMIT ? (page.at(-1)?.record.id ?? null) : null,
  });
}

export async function listRefusedCompletions(
  runtime: ServiceRuntime,
  tx: Transaction,
  viewerUserId: string,
  after?: string,
): Promise<RefusedCompletionListDto> {
  readPage(viewerUserId, after, 'listRefusedCompletions');
  const rows = await runtime.exceptions.listRefusedCompletions(tx, LIST_LIMIT + 1, after);
  const page = rows.slice(0, LIST_LIMIT);
  await runtime.audit(tx, {
    actor: { type: 'user', id: viewerUserId },
    action: EXCEPTION_LIST_ACTIONS.refusedCompletion,
    after: { rows: page.length, after: after ?? null },
  });
  return Object.freeze({
    refused_completions: Object.freeze(
      page.map(({ record, workOrderState }) =>
        Object.freeze({
          record_id: record.id,
          work_order_id: record.workOrderId,
          service_request_id: record.serviceRequestId,
          technician_id: record.technicianId,
          work_order_version: record.workOrderVersion,
          work_order_state: workOrderState,
          refusal_code: record.refusalCode,
          basis: record.basis,
          policy_decision_id: record.policyDecisionId,
          attempted_at: record.attemptedAt.toISOString(),
          recorded_at: record.recordedAt.toISOString(),
        }),
      ),
    ),
    next_after: rows.length > LIST_LIMIT ? (page.at(-1)?.record.id ?? null) : null,
  });
}
