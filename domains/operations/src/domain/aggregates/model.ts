import type { Transaction } from '@fixora/platform-database';

import type { ManualActionState, OpsCaseState } from '../value-objects/vocabulary.js';

/**
 * The aggregates and repository interfaces of Operations (FIX-OPS-001 decisions D-1 to D-16).
 * Domain-private: `contracts/public.ts` exports vocabularies only. Every repository method takes the
 * caller's `Transaction` and opens none; a call outside one is a `TypeError`. The repositories write
 * no audit row and no event, evaluate no policy, check no permission and decide no state move:
 * commands do (FIX-OPS-002, FIX-OPS-003, FIX-OPS-004). A root save is a compare-and-set on
 * `version`, and EVERY child write of a case (an assignment, its end, an escalation, a note) compares
 * and bumps the case's version in the same transaction, so it is written only under the version the
 * command read (the FIX-SVC-001 review M2 lesson). An unknown root is its own not-found error.
 *
 * Ids of other domains (subjects, targets, staff users) are opaque lower-case uuids: no repository
 * reads another schema, and no record copies another domain's state (invariant 1).
 */

// OpsCase aggregate: the root with its assignments, escalations and notes (decisions D-4 to D-7) --

export interface OpsCase {
  readonly id: string;
  readonly caseKind: string;
  readonly subjectType: string;
  readonly subjectId: string;
  readonly opsQueueId: string | null;
  readonly state: OpsCaseState;
  readonly stateChangedAt: Date;
  readonly openedAt: Date;
  readonly version: number;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface NewOpsCase {
  readonly id?: string;
  /** An opaque code; the kinds are FIX-OPS-002 and FIX-OPS-004's (OD-W8-14, OD-W8-15). */
  readonly caseKind: string;
  /** The kind of record of another domain the case is about: an opaque code. */
  readonly subjectType: string;
  readonly subjectId: string;
  readonly opsQueueId?: string | null;
  readonly openedAt: Date;
}

/** What a case save may move: the state and the queue, under the version read. */
export interface OpsCaseChange {
  readonly id: string;
  readonly version: number;
  readonly state: OpsCaseState;
  readonly opsQueueId: string | null;
}

export interface OpsAssignment {
  readonly id: string;
  readonly opsCaseId: string;
  readonly assigneeUserId: string;
  readonly assignedByUserId: string;
  readonly assignedAt: Date;
  readonly endedAt: Date | null;
  readonly createdAt: Date;
}

export interface NewOpsAssignment {
  readonly id?: string;
  readonly assigneeUserId: string;
  /** Equal to the assignee when a person takes the case (OD-W8-15). */
  readonly assignedByUserId: string;
  readonly assignedAt: Date;
}

export interface EndOpsAssignment {
  readonly assignmentId: string;
  readonly endedAt: Date;
}

export interface OpsEscalation {
  readonly id: string;
  readonly opsCaseId: string;
  readonly escalatedByUserId: string;
  readonly reasonCode: string;
  readonly escalatedAt: Date;
  readonly createdAt: Date;
}

export interface NewOpsEscalation {
  readonly id?: string;
  readonly escalatedByUserId: string;
  /** An opaque code; no list is seeded (FIX-OPS-002). */
  readonly reasonCode: string;
  readonly escalatedAt: Date;
}

/** RESTRICTED (OD-W8-07 A): staff only, never shown to customers, never logged. */
export interface InternalNote {
  readonly id: string;
  readonly opsCaseId: string;
  readonly authorUserId: string;
  readonly bodyText: string;
  readonly writtenAt: Date;
  readonly createdAt: Date;
}

export interface NewInternalNote {
  readonly id?: string;
  readonly authorUserId: string;
  readonly bodyText: string;
  readonly writtenAt: Date;
}

/**
 * A failure signal a case received (FIX-OPS-004 D-6): the event by id and type, whether it opened the
 * case or reached a case already working, and when. Append only.
 */
export type OpsCaseSignalEffect = 'OPENED' | 'LINKED';

export interface OpsCaseSignal {
  readonly id: string;
  readonly opsCaseId: string;
  readonly eventId: string;
  readonly eventType: string;
  readonly effect: OpsCaseSignalEffect;
  readonly occurredAt: Date;
  readonly receivedAt: Date;
  readonly createdAt: Date;
}

export interface NewOpsCaseSignal {
  readonly id?: string;
  readonly eventId: string;
  readonly eventType: string;
  readonly effect: OpsCaseSignalEffect;
  readonly occurredAt: Date;
  readonly receivedAt: Date;
}

/** A child written under the case's version: the record and the case's new version. */
export interface CaseChildWrite<T> {
  readonly record: T;
  readonly caseVersion: number;
}

export interface Reassignment {
  readonly ended: OpsAssignment;
  readonly started: OpsAssignment;
  readonly caseVersion: number;
}

export interface OpsCaseRepository {
  createCase(tx: Transaction, input: NewOpsCase): Promise<OpsCase>;
  loadCase(tx: Transaction, id: string): Promise<OpsCase | undefined>;
  /** The cases about one subject, oldest first (the lookup a consumer makes before it creates). */
  listCasesBySubject(
    tx: Transaction,
    subjectType: string,
    subjectId: string,
  ): Promise<readonly OpsCase[]>;
  saveCase(tx: Transaction, change: OpsCaseChange): Promise<OpsCase>;
  /** Refused with `OPERATIONS_CASE_ALREADY_ASSIGNED` while the case has a current assignment. */
  startAssignment(
    tx: Transaction,
    caseId: string,
    expectedVersion: number,
    input: NewOpsAssignment,
  ): Promise<CaseChildWrite<OpsAssignment>>;
  /** Ends the case's current assignment; any other id is `OPERATIONS_ASSIGNMENT_NOT_FOUND`. */
  endAssignment(
    tx: Transaction,
    caseId: string,
    expectedVersion: number,
    input: EndOpsAssignment,
  ): Promise<CaseChildWrite<OpsAssignment>>;
  /** Ends the current assignment and starts the next under one case version. */
  reassign(
    tx: Transaction,
    caseId: string,
    expectedVersion: number,
    input: { readonly end: EndOpsAssignment; readonly next: NewOpsAssignment },
  ): Promise<Reassignment>;
  currentAssignment(tx: Transaction, caseId: string): Promise<OpsAssignment | undefined>;
  listAssignments(tx: Transaction, caseId: string): Promise<readonly OpsAssignment[]>;
  recordEscalation(
    tx: Transaction,
    caseId: string,
    expectedVersion: number,
    input: NewOpsEscalation,
  ): Promise<CaseChildWrite<OpsEscalation>>;
  listEscalations(tx: Transaction, caseId: string): Promise<readonly OpsEscalation[]>;
  addNote(
    tx: Transaction,
    caseId: string,
    expectedVersion: number,
    input: NewInternalNote,
  ): Promise<CaseChildWrite<InternalNote>>;
  listNotes(tx: Transaction, caseId: string): Promise<readonly InternalNote[]>;
  /**
   * FIX-OPS-002 D-5: serializes the creates of one (kind, subject type, subject id) until the
   * caller's transaction ends (a transaction-scoped advisory lock), so the one-case-per-subject
   * check cannot race. Reads and writes no row.
   */
  lockCaseSubject(
    tx: Transaction,
    caseKind: string,
    subjectType: string,
    subjectId: string,
  ): Promise<void>;
  /**
   * FIX-OPS-004 D-5, D-7: the working case (any state but RESOLVED and CLOSED) of a kind about a
   * subject, or undefined. Call it under `lockCaseSubject`.
   */
  findWorkingCase(
    tx: Transaction,
    caseKind: string,
    subjectType: string,
    subjectId: string,
  ): Promise<OpsCase | undefined>;
  /** FIX-OPS-004 D-6: records a signal on the case, comparing and bumping its version. */
  recordSignal(
    tx: Transaction,
    caseId: string,
    expectedVersion: number,
    input: NewOpsCaseSignal,
  ): Promise<CaseChildWrite<OpsCaseSignal>>;
  /** FIX-OPS-004 D-9: whether an event was already recorded on a case of the kind about the subject. */
  hasSignal(
    tx: Transaction,
    eventId: string,
    caseKind: string,
    subjectType: string,
    subjectId: string,
  ): Promise<boolean>;
  listSignals(tx: Transaction, caseId: string): Promise<readonly OpsCaseSignal[]>;
  /**
   * FIX-OPS-002 D-2: a queue's cases that are not CLOSED, oldest first, at most `limit`; open incident
   * cases before all others (G-OPS-004-10 D-2).
   * FIX-OPSW-002 D-1: narrowed by `filter` (one state, a current assignee or none, newest first).
   */
  listOpenCasesForQueue(
    tx: Transaction,
    queueId: string,
    limit: number,
    filter?: QueueCaseFilter,
  ): Promise<readonly OpsCase[]>;
  /**
   * FIX-OPS-002 D-2: per queue holding any, the count and oldest `opened_at` of cases not CLOSED.
   * FIX-OPSW-002 D-2: with `userId`, also how many of them hold that user's current assignment.
   */
  openCaseCountsByQueue(tx: Transaction, userId?: string): Promise<readonly QueueOpenCases[]>;
}

/** FIX-OPSW-002 D-1: the server-side filter of a queue's page. Every field is optional. */
export interface QueueCaseFilter {
  /** One state other than CLOSED. */
  readonly state?: string;
  /** `{ userId }`: that user's current assignment; `'NONE'`: no current assignment. */
  readonly assignee?: { readonly userId: string } | 'NONE';
  readonly newestFirst?: boolean;
}

export interface QueueOpenCases {
  readonly opsQueueId: string;
  readonly openCaseCount: number;
  readonly oldestOpenedAt: Date;
  /** FIX-OPSW-002 D-2: 0 when no `userId` was given. */
  readonly myCaseCount: number;
  /** G-OPS-004-10 D-5: open incident cases with no current assignment, and the newest of them. */
  readonly untakenIncidentCount: number;
  readonly newestUntakenIncidentOpenedAt: Date | null;
}

// ManualAction aggregate (decision D-8) ----------------------------------------------------------

/**
 * The recorded input of a manual action (FIX-OPS-006 D-1, D-2): a closed, kind-specific object of
 * identifiers and versions, checked against the kind's declaration at the proposal and never
 * changed after it.
 */
export type RecordedInput = Readonly<Record<string, string | number>>;

export interface ManualAction {
  readonly id: string;
  readonly opsCaseId: string | null;
  readonly actionKind: string;
  readonly targetType: string;
  readonly targetId: string;
  readonly reasonCode: string;
  /** FIX-OPS-006 D-1: what the owning command is sent beyond the record and the reason; `{}` for none. */
  readonly recordedInput: RecordedInput;
  readonly proposedByUserId: string;
  readonly proposedAt: Date;
  readonly state: ManualActionState;
  readonly stateChangedAt: Date;
  readonly authorizedByUserId: string | null;
  readonly authorizedAt: Date | null;
  readonly executionOperationId: string | null;
  readonly executionStartedAt: Date | null;
  readonly outcomeCode: string | null;
  readonly finishedAt: Date | null;
  readonly version: number;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface NewManualAction {
  readonly id?: string;
  readonly opsCaseId?: string | null;
  /** An opaque code; the closed list is FIX-OPS-002's (OD-W8-17). */
  readonly actionKind: string;
  readonly targetType: string;
  readonly targetId: string;
  /** The recorded reason (invariant 3; OD-W8-04, OD-W8-17). */
  readonly reasonCode: string;
  /** FIX-OPS-006 D-1: the kind's checked input; left out, `{}`. */
  readonly recordedInput?: RecordedInput;
  readonly proposedByUserId: string;
  readonly proposedAt: Date;
}

/**
 * A manual-action save: the state and every later step as the command decided them, under the
 * version read. A step already written cannot be changed or cleared (the schema refuses it).
 */
export interface ManualActionChange {
  readonly id: string;
  readonly version: number;
  readonly state: ManualActionState;
  readonly authorizedByUserId: string | null;
  readonly authorizedAt: Date | null;
  readonly executionOperationId: string | null;
  readonly executionStartedAt: Date | null;
  readonly outcomeCode: string | null;
  readonly finishedAt: Date | null;
}

export interface ManualActionRepository {
  proposeAction(tx: Transaction, input: NewManualAction): Promise<ManualAction>;
  loadAction(tx: Transaction, id: string): Promise<ManualAction | undefined>;
  findActionByExecutionOperation(
    tx: Transaction,
    executionOperationId: string,
  ): Promise<ManualAction | undefined>;
  listActionsForCase(tx: Transaction, caseId: string): Promise<readonly ManualAction[]>;
  listActionsForTarget(
    tx: Transaction,
    targetType: string,
    targetId: string,
  ): Promise<readonly ManualAction[]>;
  saveAction(tx: Transaction, change: ManualActionChange): Promise<ManualAction>;
}

// OpsQueue (decision D-10), RunbookReference (D-11), SLA (D-9) -----------------------------------

export interface OpsQueue {
  readonly id: string;
  readonly queueKey: string;
  readonly createdAt: Date;
}

export interface OpsQueueRepository {
  createQueue(
    tx: Transaction,
    input: { readonly id?: string; readonly queueKey: string },
  ): Promise<OpsQueue>;
  loadQueue(tx: Transaction, id: string): Promise<OpsQueue | undefined>;
  findQueueByKey(tx: Transaction, queueKey: string): Promise<OpsQueue | undefined>;
  listQueues(tx: Transaction): Promise<readonly OpsQueue[]>;
}

export interface RunbookReference {
  readonly id: string;
  readonly runbookKey: string;
  readonly documentPath: string;
  readonly opsQueueId: string | null;
  readonly version: number;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface NewRunbookReference {
  readonly id?: string;
  readonly runbookKey: string;
  /** `docs/runbooks/<kebab-name>.md`: a runbook in the repository, never a link. */
  readonly documentPath: string;
  readonly opsQueueId?: string | null;
}

export interface RunbookReferenceChange {
  readonly id: string;
  readonly version: number;
  readonly documentPath: string;
  readonly opsQueueId: string | null;
}

export interface RunbookReferenceRepository {
  createRunbookReference(tx: Transaction, input: NewRunbookReference): Promise<RunbookReference>;
  loadRunbookReference(tx: Transaction, id: string): Promise<RunbookReference | undefined>;
  findRunbookReferenceByKey(
    tx: Transaction,
    runbookKey: string,
  ): Promise<RunbookReference | undefined>;
  listRunbookReferencesForQueue(
    tx: Transaction,
    queueId: string,
  ): Promise<readonly RunbookReference[]>;
  saveRunbookReference(tx: Transaction, change: RunbookReferenceChange): Promise<RunbookReference>;
}

/** No SLA target exists (OD-W8-05 B): the table refuses every row, so no write exists here. */
export interface Sla {
  readonly id: string;
  readonly opsQueueId: string;
  readonly createdAt: Date;
}

export interface SlaRepository {
  /** Always empty while OD-W8-05's placeholder stands. */
  listSlasForQueue(tx: Transaction, queueId: string): Promise<readonly Sla[]>;
}

// FIX-OPS-004 Part A2 (plan D-15, D-17): the unified timeline projection --------------------------

/** One timeline entry: an event of another domain that names a case subject. Never authority. */
export interface TimelineEntry {
  readonly id: string;
  readonly eventId: string;
  readonly eventType: string;
  readonly eventVersion: number;
  readonly producer: string;
  readonly subjectType: string;
  readonly subjectId: string;
  readonly occurredAt: Date;
  readonly recordedAt: Date;
}

export interface TimelineEntryInput {
  readonly eventId: string;
  readonly eventType: string;
  readonly eventVersion: number;
  readonly producer: string;
  readonly subjectType: string;
  readonly subjectId: string;
  readonly occurredAt: Date;
}

export interface TimelinePage {
  readonly entries: readonly TimelineEntry[];
  /** The last entry's id when more entries follow, else null. */
  readonly nextAfter: string | null;
}

export interface TimelineRepository {
  /** Writes each entry once; an entry already recorded (a redelivery) adds nothing. Returns the count written. */
  recordEntries(tx: Transaction, entries: readonly TimelineEntryInput[]): Promise<number>;
  /** One subject's entries, oldest first by (occurred_at, id), after the entry `after` names. */
  listForSubject(
    tx: Transaction,
    subjectType: string,
    subjectId: string,
    options: { readonly after?: string; readonly limit: number },
  ): Promise<TimelinePage>;
}
