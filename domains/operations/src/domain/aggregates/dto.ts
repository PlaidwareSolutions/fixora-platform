import type {
  InternalNote,
  ManualAction,
  OpsAssignment,
  OpsCase,
  OpsEscalation,
  OpsQueue,
} from './model.js';

/**
 * The purpose-built answers of the Operations queries and commands (specification section 8;
 * FIX-OPS-002 plan D-15): snake_case, instants as ISO strings, no persistence column the reader does
 * not need (`created_at`, `updated_at` of a row). Staff only: the note text (OD-W8-07 A) appears
 * only in `OpsCaseView`, which only the staff key `ops-case.read` reaches. No SLA target field
 * exists (OD-W8-05 B, age only).
 */

const iso = (value: Date): string => value.toISOString();
const isoOrNull = (value: Date | null): string | null => (value === null ? null : iso(value));

export interface OpsCaseSummary {
  readonly id: string;
  readonly case_kind: string;
  readonly subject_type: string;
  readonly subject_id: string;
  readonly ops_queue_id: string | null;
  readonly state: string;
  readonly state_changed_at: string;
  readonly opened_at: string;
  readonly version: number;
}

export interface OpsAssignmentView {
  readonly id: string;
  readonly assignee_user_id: string;
  readonly assigned_by_user_id: string;
  readonly assigned_at: string;
  readonly ended_at: string | null;
}

export interface OpsEscalationView {
  readonly id: string;
  readonly escalated_by_user_id: string;
  readonly reason_code: string;
  readonly escalated_at: string;
}

export interface OpsNoteView {
  readonly id: string;
  readonly author_user_id: string;
  readonly body_text: string;
  readonly written_at: string;
}

export interface OpsCaseView {
  readonly case: OpsCaseSummary;
  readonly current_assignment: OpsAssignmentView | null;
  readonly assignments: readonly OpsAssignmentView[];
  readonly escalations: readonly OpsEscalationView[];
  readonly notes: readonly OpsNoteView[];
}

export interface OpsQueueView {
  readonly id: string;
  readonly queue_key: string;
  /** Cases of the queue that are not CLOSED. */
  readonly open_case_count: number;
  /** `opened_at` of the oldest of them (OD-W8-05 B: "the oldest per queue"), or null. */
  readonly oldest_opened_at: string | null;
  /** FIX-OPSW-002 D-2: of them, the cases holding the viewer's current assignment. */
  readonly my_case_count: number;
  /** G-OPS-004-10 D-5: of the open cases, those about an incident that nobody has taken. */
  readonly untaken_incident_count: number;
  /** `opened_at` of the newest of those, or null. */
  readonly newest_untaken_incident_opened_at: string | null;
}

export interface OpsQueueCasePage {
  readonly queue: { readonly id: string; readonly queue_key: string };
  readonly cases: readonly OpsCaseSummary[];
  readonly has_more: boolean;
}

/** GetSLAStatus under OD-W8-05 B: age only, from `opened_at`; no target exists. */
export interface OpsCaseSlaStatus {
  readonly case_id: string;
  readonly state: string;
  readonly opened_at: string;
  readonly measured_at: string;
  readonly age_seconds: number;
}

export interface ManualActionView {
  readonly id: string;
  readonly action_kind: string;
  readonly target_type: string;
  readonly target_id: string;
  readonly reason_code: string;
  /** FIX-OPS-006 D-6: what the authorizer approves beyond the record and the reason. */
  readonly recorded_input: Readonly<Record<string, string | number>>;
  readonly state: string;
  readonly proposed_by_user_id: string;
  readonly proposed_at: string;
  readonly authorized_by_user_id: string | null;
  readonly authorized_at: string | null;
  readonly execution_started_at: string | null;
  readonly outcome_code: string | null;
  readonly finished_at: string | null;
  readonly version: number;
}

export interface ManualActionHistory {
  readonly case_id: string;
  readonly manual_actions: readonly ManualActionView[];
}

/** FIX-OPS-004 Part A2 (plan D-17): one timeline entry, identifiers, a type and times only. */
export interface TimelineEntryView {
  readonly entry_id: string;
  readonly event_id: string;
  readonly event_type: string;
  readonly event_version: number;
  readonly producer: string;
  readonly subject_type: string;
  readonly subject_id: string;
  readonly occurred_at: string;
}

/** GetUnifiedTimeline: the case's subject and one page of its entries, oldest first. */
export interface UnifiedTimelinePage {
  readonly case_id: string;
  readonly subject_type: string;
  readonly subject_id: string;
  readonly entries: readonly TimelineEntryView[];
  readonly next_after: string | null;
}

/** What a case command answers: the case after the command and the child it wrote, if any. */
export interface OpsCaseCommandData {
  readonly case: OpsCaseSummary;
  readonly assignment_id?: string;
  readonly escalation_id?: string;
  readonly note_id?: string;
}

export const toCaseSummary = (c: OpsCase): OpsCaseSummary =>
  Object.freeze({
    id: c.id,
    case_kind: c.caseKind,
    subject_type: c.subjectType,
    subject_id: c.subjectId,
    ops_queue_id: c.opsQueueId,
    state: c.state,
    state_changed_at: iso(c.stateChangedAt),
    opened_at: iso(c.openedAt),
    version: c.version,
  });

export const toAssignmentView = (a: OpsAssignment): OpsAssignmentView =>
  Object.freeze({
    id: a.id,
    assignee_user_id: a.assigneeUserId,
    assigned_by_user_id: a.assignedByUserId,
    assigned_at: iso(a.assignedAt),
    ended_at: isoOrNull(a.endedAt),
  });

export const toEscalationView = (e: OpsEscalation): OpsEscalationView =>
  Object.freeze({
    id: e.id,
    escalated_by_user_id: e.escalatedByUserId,
    reason_code: e.reasonCode,
    escalated_at: iso(e.escalatedAt),
  });

export const toNoteView = (n: InternalNote): OpsNoteView =>
  Object.freeze({
    id: n.id,
    author_user_id: n.authorUserId,
    body_text: n.bodyText,
    written_at: iso(n.writtenAt),
  });

export const toQueueRef = (q: OpsQueue): { readonly id: string; readonly queue_key: string } =>
  Object.freeze({ id: q.id, queue_key: q.queueKey });

export const toManualActionView = (m: ManualAction): ManualActionView =>
  Object.freeze({
    id: m.id,
    action_kind: m.actionKind,
    target_type: m.targetType,
    target_id: m.targetId,
    reason_code: m.reasonCode,
    recorded_input: Object.freeze({ ...m.recordedInput }),
    state: m.state,
    proposed_by_user_id: m.proposedByUserId,
    proposed_at: iso(m.proposedAt),
    authorized_by_user_id: m.authorizedByUserId,
    authorized_at: isoOrNull(m.authorizedAt),
    execution_started_at: isoOrNull(m.executionStartedAt),
    outcome_code: m.outcomeCode,
    finished_at: isoOrNull(m.finishedAt),
    version: m.version,
  });
