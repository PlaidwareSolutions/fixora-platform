import type { Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';

import {
  type ManualActionHistory,
  type ManualActionView,
  type OpsCaseSlaStatus,
  type OpsCaseView,
  type OpsQueueCasePage,
  type OpsQueueView,
  type UnifiedTimelinePage,
  toAssignmentView,
  toCaseSummary,
  toEscalationView,
  toManualActionView,
  toNoteView,
  toQueueRef,
} from '../../domain/aggregates/dto.js';
import type {
  OpsCase,
  QueueCaseFilter,
  TimelineRepository,
} from '../../domain/aggregates/model.js';
import { OPERATIONS_QUEUE_NOT_FOUND } from '../../domain/errors/operations-application-errors.js';
import {
  OPERATIONS_CASE_NOT_FOUND,
  OPERATIONS_MANUAL_ACTION_NOT_FOUND,
} from '../../domain/errors/operations-errors.js';
import { isUuid } from '../../domain/value-objects/checks.js';
import { OPS_CASE_STATES } from '../../domain/value-objects/vocabulary.js';
import { type OperationsRuntime, type UserActor, requestInvalid } from '../commands/runtime.js';

/**
 * The queries of FIX-OPS-002 Part 1 (specification section 8; plan D-2, D-15). Each answers a
 * purpose-built DTO, never a repository record, and runs in the transaction its caller opened. The
 * route authorised the key first. `GetOpsCase` returns RESTRICTED note text (OD-W8-07 A: staff only)
 * and so records who read the case, in the same transaction (specification section 18: "audit
 * access ... for sensitive queues"); the row names the case and how many notes were shown, never
 * their text.
 */

/** The largest page of a queue's cases (D-2): an engineering bound, not a product rule. */
export const QUEUE_PAGE_LIMIT = 100;
export const QUEUE_PAGE_DEFAULT = 50;

async function caseOf(runtime: OperationsRuntime, tx: Transaction, caseId: unknown) {
  if (!isUuid(caseId)) throw requestInvalid(['case_id']);
  const found = await runtime.cases.loadCase(tx, caseId);
  if (found === undefined) throw new AppError(OPERATIONS_CASE_NOT_FOUND);
  return found;
}

/**
 * ListOpsQueues: every queue with its count of cases not CLOSED and the oldest `opened_at`.
 * FIX-OPSW-002 D-2: and how many of them hold the viewer's current assignment. G-OPS-004-10 D-5: and
 * how many are about an incident nobody has taken, with the newest one's `opened_at`.
 */
export async function listOpsQueues(
  runtime: OperationsRuntime,
  tx: Transaction,
  viewer: UserActor,
): Promise<{ readonly queues: readonly OpsQueueView[] }> {
  const queues = await runtime.queues.listQueues(tx);
  const counts = new Map(
    (await runtime.cases.openCaseCountsByQueue(tx, viewer.userId)).map((c) => [c.opsQueueId, c]),
  );
  return Object.freeze({
    queues: Object.freeze(
      queues.map((q) => {
        const count = counts.get(q.id);
        return Object.freeze({
          id: q.id,
          queue_key: q.queueKey,
          open_case_count: count?.openCaseCount ?? 0,
          oldest_opened_at: count === undefined ? null : count.oldestOpenedAt.toISOString(),
          my_case_count: count?.myCaseCount ?? 0,
          untaken_incident_count: count?.untakenIncidentCount ?? 0,
          newest_untaken_incident_opened_at:
            count?.newestUntakenIncidentOpenedAt?.toISOString() ?? null,
        });
      }),
    ),
  });
}

/** FIX-OPSW-002 D-1: the values a queue page's filter takes, as the route reads them. */
export const QUEUE_CASE_STATE_FILTERS: readonly string[] = Object.freeze(
  OPS_CASE_STATES.filter((state) => state !== 'CLOSED'),
);
export const QUEUE_CASE_ASSIGNEE_FILTERS = Object.freeze(['me', 'unassigned'] as const);
export const QUEUE_CASE_ORDERS = Object.freeze(['oldest', 'newest'] as const);

/** FIX-OPSW-002 D-1: a queue page's options; each is optional. */
export interface QueueCaseOptions {
  readonly limit?: number;
  readonly state?: string;
  readonly assignee?: string;
  readonly order?: string;
}

/**
 * ListOpsQueues, one queue's page: its cases not CLOSED, oldest first. FIX-OPSW-002 D-1: narrowed
 * to one state, to the viewer's current assignment (`me`, from the authenticated actor and never
 * from the request) or to cases with none (`unassigned`), and newest first on `order=newest`.
 * G-OPS-004-10 D-2, D-3: open incident cases come before all others in either order, untaken ones first.
 */
export async function listOpsQueueCases(
  runtime: OperationsRuntime,
  tx: Transaction,
  viewer: UserActor,
  queueId: unknown,
  options: QueueCaseOptions = {},
): Promise<OpsQueueCasePage> {
  const { limit = QUEUE_PAGE_DEFAULT, state, assignee, order } = options;
  const invalid: string[] = [];
  if (!isUuid(queueId)) invalid.push('queue_id');
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > QUEUE_PAGE_LIMIT) invalid.push('limit');
  if (state !== undefined && !QUEUE_CASE_STATE_FILTERS.includes(state)) invalid.push('state');
  if (
    assignee !== undefined &&
    !(QUEUE_CASE_ASSIGNEE_FILTERS as readonly string[]).includes(assignee)
  )
    invalid.push('assignee');
  if (order !== undefined && !(QUEUE_CASE_ORDERS as readonly string[]).includes(order))
    invalid.push('order');
  if (invalid.length > 0) throw requestInvalid(invalid);
  const queue = await runtime.queues.loadQueue(tx, queueId as string);
  if (queue === undefined) throw new AppError(OPERATIONS_QUEUE_NOT_FOUND);
  const filter: QueueCaseFilter = Object.freeze({
    ...(state === undefined ? {} : { state }),
    ...(assignee === 'me' ? { assignee: Object.freeze({ userId: viewer.userId }) } : {}),
    ...(assignee === 'unassigned' ? { assignee: 'NONE' as const } : {}),
    ...(order === 'newest' ? { newestFirst: true } : {}),
  });
  const rows = await runtime.cases.listOpenCasesForQueue(tx, queue.id, limit + 1, filter);
  return Object.freeze({
    queue: toQueueRef(queue),
    cases: Object.freeze(rows.slice(0, limit).map(toCaseSummary)),
    has_more: rows.length > limit,
  });
}

/** GetOpsCase: the case, its assignments, escalations and notes; the read is audited. */
export async function getOpsCase(
  runtime: OperationsRuntime,
  tx: Transaction,
  viewer: UserActor,
  caseId: unknown,
): Promise<OpsCaseView> {
  const found: OpsCase = await caseOf(runtime, tx, caseId);
  const [assignments, escalations, notes] = [
    await runtime.cases.listAssignments(tx, found.id),
    await runtime.cases.listEscalations(tx, found.id),
    await runtime.cases.listNotes(tx, found.id),
  ];
  const current = assignments.find((a) => a.endedAt === null);
  await runtime.audit(tx, {
    actor: { type: 'user', id: viewer.userId },
    action: 'operations.case.viewed',
    resource: { type: 'ops_case', id: found.id },
    after: { version: found.version, note_count: notes.length },
  });
  return Object.freeze({
    case: toCaseSummary(found),
    current_assignment: current === undefined ? null : toAssignmentView(current),
    assignments: Object.freeze(assignments.map(toAssignmentView)),
    escalations: Object.freeze(escalations.map(toEscalationView)),
    notes: Object.freeze(notes.map(toNoteView)),
  });
}

/** GetSLAStatus under OD-W8-05 B: the case's age from `opened_at`; no target exists. */
export async function getOpsCaseSlaStatus(
  runtime: OperationsRuntime,
  tx: Transaction,
  caseId: unknown,
): Promise<OpsCaseSlaStatus> {
  const found = await caseOf(runtime, tx, caseId);
  const now = runtime.clock();
  return Object.freeze({
    case_id: found.id,
    state: found.state,
    opened_at: found.openedAt.toISOString(),
    measured_at: now.toISOString(),
    age_seconds: Math.max(0, Math.floor((now.getTime() - found.openedAt.getTime()) / 1000)),
  });
}

/** GetManualActionHistory: the case's manual actions, oldest first (empty until Part 2). */
export async function getManualActionHistory(
  runtime: OperationsRuntime,
  tx: Transaction,
  caseId: unknown,
): Promise<ManualActionHistory> {
  const found = await caseOf(runtime, tx, caseId);
  const actions = await runtime.actions.listActionsForCase(tx, found.id);
  return Object.freeze({
    case_id: found.id,
    manual_actions: Object.freeze(actions.map(toManualActionView)),
  });
}

/**
 * FIX-OPS-002 Part 2 (plan D-26): one manual action, for the execute route's check of the kind's
 * owning permission before any transaction opens. Not a section 8 query and not a route of its own.
 */
export async function getManualAction(
  runtime: OperationsRuntime,
  tx: Transaction,
  actionId: unknown,
): Promise<ManualActionView> {
  if (!isUuid(actionId)) throw requestInvalid(['manual_action_id']);
  const found = await runtime.actions.loadAction(tx, actionId);
  if (found === undefined) throw new AppError(OPERATIONS_MANUAL_ACTION_NOT_FOUND);
  return toManualActionView(found);
}

/** The largest timeline page (plan D-17): an engineering bound, not a product rule. */
export const TIMELINE_PAGE_LIMIT = 50;

export interface TimelineOptions {
  /** The `next_after` of the previous page (an entry id). */
  readonly after?: string;
  readonly limit?: number;
}

/**
 * GetUnifiedTimeline (FIX-OPS-004 Part A2, plan D-17; OD-W8-18 C): the case's subject and one page of
 * the projection's entries about it, oldest first by (`occurred_at`, entry id). A projection, never
 * authority (invariant 4): it decides nothing and offers nothing. Identifiers, types and times only
 * (OD-W8-06 placeholder), so the read is not audited, as `GetManualActionHistory` is not.
 */
export async function getUnifiedTimeline(
  runtime: OperationsRuntime,
  timeline: TimelineRepository,
  tx: Transaction,
  caseId: unknown,
  options: TimelineOptions = {},
): Promise<UnifiedTimelinePage> {
  const { after, limit = TIMELINE_PAGE_LIMIT } = options;
  const invalid: string[] = [];
  if (!isUuid(caseId)) invalid.push('case_id');
  if (after !== undefined && !isUuid(after)) invalid.push('after');
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > TIMELINE_PAGE_LIMIT)
    invalid.push('limit');
  if (invalid.length > 0) throw requestInvalid(invalid);
  const found = await caseOf(runtime, tx, caseId);
  const page = await timeline.listForSubject(tx, found.subjectType, found.subjectId, {
    ...(after === undefined ? {} : { after }),
    limit,
  });
  return Object.freeze({
    case_id: found.id,
    subject_type: found.subjectType,
    subject_id: found.subjectId,
    entries: Object.freeze(
      page.entries.map((e) =>
        Object.freeze({
          entry_id: e.id,
          event_id: e.eventId,
          event_type: e.eventType,
          event_version: e.eventVersion,
          producer: e.producer,
          subject_type: e.subjectType,
          subject_id: e.subjectId,
          occurred_at: e.occurredAt.toISOString(),
        }),
      ),
    ),
    next_after: page.nextAfter,
  });
}
