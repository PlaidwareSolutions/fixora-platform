import { randomUUID } from 'node:crypto';

import type { QueryParam, QueryRow, Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';

import type {
  EndOpsAssignment,
  InternalNote,
  NewOpsAssignment,
  OpsAssignment,
  OpsCase,
  OpsCaseRepository,
  OpsCaseSignal,
  OpsCaseSignalEffect,
  OpsEscalation,
} from '../../domain/aggregates/model.js';
import {
  OPERATIONS_ASSIGNMENT_NOT_FOUND,
  OPERATIONS_CASE_ALREADY_ASSIGNED,
  OPERATIONS_CASE_NOT_FOUND,
} from '../../domain/errors/operations-errors.js';
import {
  assertThat,
  isCode,
  isDate,
  isNoteText,
  isRecord,
  isUuid,
  isVersionNumber,
} from '../../domain/value-objects/checks.js';
import { INCIDENT_SUBJECT } from '../../domain/value-objects/catalogue.js';
import { type OpsCaseState, isOpsCaseState } from '../../domain/value-objects/vocabulary.js';
import { assertTransaction, bumpCase, saveVersioned, writeOne } from './sql.js';

/**
 * The OpsCase repository (FIX-OPS-001 decisions D-1, D-4 to D-7, D-16): the case and its
 * assignments, escalations and internal notes. The case is saved by compare-and-set; every child
 * write compares and bumps the case version first, so it lands only under the version the command
 * read. A case holds at most one current assignment. Escalations and notes are append only; a note
 * is RESTRICTED and is never logged (D-7, D-19). Which moves are legal is FIX-OPS-003's.
 */

const CASE_COLUMNS = `id, case_kind, subject_type, subject_id, ops_queue_id, state, state_changed_at,
  opened_at, version, created_at, updated_at`;
const CASE_COLUMNS_OF_C = CASE_COLUMNS.split(/,\s*/u)
  .map((column) => `c.${column}`)
  .join(', ');
const ASSIGNMENT_COLUMNS = `id, ops_case_id, assignee_user_id, assigned_by_user_id, assigned_at,
  ended_at, created_at`;
const ESCALATION_COLUMNS = `id, ops_case_id, escalated_by_user_id, reason_code, escalated_at,
  created_at`;
const NOTE_COLUMNS = 'id, ops_case_id, author_user_id, body_text, written_at, created_at';
const SIGNAL_COLUMNS = `id, ops_case_id, event_id, event_type, effect, occurred_at, received_at,
  created_at`;
const EVENT_TYPE = /^fixora\.[a-z_]+\.[a-z_]+$/;
const SIGNAL_EFFECTS: readonly OpsCaseSignalEffect[] = Object.freeze(['OPENED', 'LINKED']);

interface CaseRow extends QueryRow {
  readonly id: string;
  readonly case_kind: string;
  readonly subject_type: string;
  readonly subject_id: string;
  readonly ops_queue_id: string | null;
  readonly state: OpsCaseState;
  readonly state_changed_at: Date;
  readonly opened_at: Date;
  readonly version: number;
  readonly created_at: Date;
  readonly updated_at: Date;
}

interface AssignmentRow extends QueryRow {
  readonly id: string;
  readonly ops_case_id: string;
  readonly assignee_user_id: string;
  readonly assigned_by_user_id: string;
  readonly assigned_at: Date;
  readonly ended_at: Date | null;
  readonly created_at: Date;
}

interface EscalationRow extends QueryRow {
  readonly id: string;
  readonly ops_case_id: string;
  readonly escalated_by_user_id: string;
  readonly reason_code: string;
  readonly escalated_at: Date;
  readonly created_at: Date;
}

interface NoteRow extends QueryRow {
  readonly id: string;
  readonly ops_case_id: string;
  readonly author_user_id: string;
  readonly body_text: string;
  readonly written_at: Date;
  readonly created_at: Date;
}

interface SignalRow extends QueryRow {
  readonly id: string;
  readonly ops_case_id: string;
  readonly event_id: string;
  readonly event_type: string;
  readonly effect: OpsCaseSignalEffect;
  readonly occurred_at: Date;
  readonly received_at: Date;
  readonly created_at: Date;
}

const toSignal = (row: SignalRow): OpsCaseSignal =>
  Object.freeze({
    id: row.id,
    opsCaseId: row.ops_case_id,
    eventId: row.event_id,
    eventType: row.event_type,
    effect: row.effect,
    occurredAt: row.occurred_at,
    receivedAt: row.received_at,
    createdAt: row.created_at,
  });

const toCase = (row: CaseRow): OpsCase =>
  Object.freeze({
    id: row.id,
    caseKind: row.case_kind,
    subjectType: row.subject_type,
    subjectId: row.subject_id,
    opsQueueId: row.ops_queue_id,
    state: row.state,
    stateChangedAt: row.state_changed_at,
    openedAt: row.opened_at,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });

const toAssignment = (row: AssignmentRow): OpsAssignment =>
  Object.freeze({
    id: row.id,
    opsCaseId: row.ops_case_id,
    assigneeUserId: row.assignee_user_id,
    assignedByUserId: row.assigned_by_user_id,
    assignedAt: row.assigned_at,
    endedAt: row.ended_at,
    createdAt: row.created_at,
  });

const toEscalation = (row: EscalationRow): OpsEscalation =>
  Object.freeze({
    id: row.id,
    opsCaseId: row.ops_case_id,
    escalatedByUserId: row.escalated_by_user_id,
    reasonCode: row.reason_code,
    escalatedAt: row.escalated_at,
    createdAt: row.created_at,
  });

const toNote = (row: NoteRow): InternalNote =>
  Object.freeze({
    id: row.id,
    opsCaseId: row.ops_case_id,
    authorUserId: row.author_user_id,
    bodyText: row.body_text,
    writtenAt: row.written_at,
    createdAt: row.created_at,
  });

/** One more than the largest page a query asks for (FIX-OPS-002 D-2: 100, plus one to see `has_more`). */
const MAX_PAGE = 101;
const LOCK_SUBJECT_SQL = 'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))';

interface CountRow extends QueryRow {
  readonly ops_queue_id: string;
  readonly open_case_count: number;
  readonly oldest_opened_at: Date;
  readonly my_case_count: number;
  readonly untaken_incident_count: number;
  readonly newest_untaken_incident_opened_at: Date | null;
}

/** FIX-OPSW-002 D-1, D-2: the current assignment of case `c` (alias `a`), for EXISTS. */
const HAS_CURRENT_ASSIGNMENT_SQL = `SELECT 1 FROM operations.ops_assignments a
  WHERE a.ops_case_id = c.id AND a.ended_at IS NULL`;

/** G-OPS-004-10 D-1: case `c` is about an incident and still open (neither resolved nor closed). */
const IS_OPEN_INCIDENT_SQL = `(c.subject_type = '${INCIDENT_SUBJECT}'
  AND c.state NOT IN ('RESOLVED', 'CLOSED'))`;
/** Of them, the ones nobody holds (D-5). */
const IS_UNTAKEN_INCIDENT_SQL = `${IS_OPEN_INCIDENT_SQL}
  AND NOT EXISTS (${HAS_CURRENT_ASSIGNMENT_SQL})`;

const SELECT_CASE_SQL = `SELECT ${CASE_COLUMNS} FROM operations.ops_cases WHERE id = $1`;
const SAVE_CASE_SQL = `UPDATE operations.ops_cases SET
  state_changed_at = CASE WHEN state IS DISTINCT FROM $2 THEN now() ELSE state_changed_at END,
  state = $2, ops_queue_id = $3, updated_at = now(), version = version + 1
  WHERE id = $1 AND version = $4 RETURNING version`;
const SELECT_CASE_VERSION_SQL = 'SELECT version FROM operations.ops_cases WHERE id = $1';
const CURRENT_ASSIGNMENT_SQL = `SELECT ${ASSIGNMENT_COLUMNS} FROM operations.ops_assignments
  WHERE ops_case_id = $1 AND ended_at IS NULL`;
const INSERT_ASSIGNMENT_SQL = `INSERT INTO operations.ops_assignments
  (id, ops_case_id, assignee_user_id, assigned_by_user_id, assigned_at)
  VALUES ($1, $2, $3, $4, $5) RETURNING ${ASSIGNMENT_COLUMNS}`;
const END_ASSIGNMENT_SQL = `UPDATE operations.ops_assignments SET ended_at = $3
  WHERE id = $1 AND ops_case_id = $2 AND ended_at IS NULL RETURNING ${ASSIGNMENT_COLUMNS}`;

function assertCaseWrite(
  operation: string,
  caseId: unknown,
  expectedVersion: unknown,
  input: unknown,
): void {
  assertThat(isUuid(caseId), operation, 'caseId', 'a lowercase uuid');
  assertThat(isVersionNumber(expectedVersion), operation, 'expectedVersion', 'a positive integer');
  assertThat(isRecord(input), operation, 'input', 'an object');
}

function assertNewAssignment(operation: string, input: NewOpsAssignment): string {
  assertThat(isRecord(input), operation, 'next', 'an object');
  const id = input.id ?? randomUUID();
  assertThat(isUuid(id), operation, 'id', 'a lowercase uuid');
  assertThat(isUuid(input.assigneeUserId), operation, 'assigneeUserId', 'a lowercase uuid');
  assertThat(isUuid(input.assignedByUserId), operation, 'assignedByUserId', 'a lowercase uuid');
  assertThat(isDate(input.assignedAt), operation, 'assignedAt', 'a valid Date');
  return id;
}

function assertEnd(operation: string, input: EndOpsAssignment): void {
  assertThat(isRecord(input), operation, 'end', 'an object');
  assertThat(isUuid(input.assignmentId), operation, 'assignmentId', 'a lowercase uuid');
  assertThat(isDate(input.endedAt), operation, 'endedAt', 'a valid Date');
}

async function currentAssignmentRow(
  tx: Transaction,
  caseId: string,
): Promise<AssignmentRow | undefined> {
  return (await tx.query<AssignmentRow>(CURRENT_ASSIGNMENT_SQL, [caseId])).rows[0];
}

/**
 * The assignment named must be the case's current one; checked before the case version is touched,
 * so a wrong id is `OPERATIONS_ASSIGNMENT_NOT_FOUND` and never a version conflict (the FIX-ENG-001
 * review m7 lesson).
 */
async function assertCurrent(tx: Transaction, caseId: string, assignmentId: string): Promise<void> {
  const current = await currentAssignmentRow(tx, caseId);
  if (current?.id !== assignmentId) throw new AppError(OPERATIONS_ASSIGNMENT_NOT_FOUND);
}

async function endCurrent(
  tx: Transaction,
  operation: string,
  caseId: string,
  input: EndOpsAssignment,
): Promise<OpsAssignment> {
  const row = await writeOne<AssignmentRow>(tx, operation, END_ASSIGNMENT_SQL, [
    input.assignmentId,
    caseId,
    input.endedAt,
  ]);
  return toAssignment(row);
}

async function insertAssignment(
  tx: Transaction,
  operation: string,
  caseId: string,
  id: string,
  input: NewOpsAssignment,
): Promise<OpsAssignment> {
  const row = await writeOne<AssignmentRow>(tx, operation, INSERT_ASSIGNMENT_SQL, [
    id,
    caseId,
    input.assigneeUserId,
    input.assignedByUserId,
    input.assignedAt,
  ]);
  return toAssignment(row);
}

export function createOpsCaseRepository(): OpsCaseRepository {
  return Object.freeze<OpsCaseRepository>({
    async createCase(tx: Transaction, input) {
      const operation = 'createCase';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      const id = input.id ?? randomUUID();
      const opsQueueId = input.opsQueueId ?? null;
      assertThat(isUuid(id), operation, 'id', 'a lowercase uuid');
      assertThat(isCode(input.caseKind), operation, 'caseKind', 'an upper-case code');
      assertThat(isCode(input.subjectType), operation, 'subjectType', 'an upper-case code');
      assertThat(isUuid(input.subjectId), operation, 'subjectId', 'a lowercase uuid');
      assertThat(
        opsQueueId === null || isUuid(opsQueueId),
        operation,
        'opsQueueId',
        'a lowercase uuid or null',
      );
      assertThat(isDate(input.openedAt), operation, 'openedAt', 'a valid Date');
      const row = await writeOne<CaseRow>(
        tx,
        operation,
        `INSERT INTO operations.ops_cases (id, case_kind, subject_type, subject_id, ops_queue_id,
           opened_at) VALUES ($1, $2, $3, $4, $5, $6) RETURNING ${CASE_COLUMNS}`,
        [id, input.caseKind, input.subjectType, input.subjectId, opsQueueId, input.openedAt],
      );
      return toCase(row);
    },

    async loadCase(tx: Transaction, id) {
      assertTransaction(tx, 'loadCase');
      assertThat(isUuid(id), 'loadCase', 'id', 'a lowercase uuid');
      const row = (await tx.query<CaseRow>(SELECT_CASE_SQL, [id])).rows[0];
      return row === undefined ? undefined : toCase(row);
    },

    async listCasesBySubject(tx: Transaction, subjectType, subjectId) {
      const operation = 'listCasesBySubject';
      assertTransaction(tx, operation);
      assertThat(isCode(subjectType), operation, 'subjectType', 'an upper-case code');
      assertThat(isUuid(subjectId), operation, 'subjectId', 'a lowercase uuid');
      const { rows } = await tx.query<CaseRow>(
        `SELECT ${CASE_COLUMNS} FROM operations.ops_cases
         WHERE subject_type = $1 AND subject_id = $2 ORDER BY opened_at, id`,
        [subjectType, subjectId],
      );
      return Object.freeze(rows.map(toCase));
    },

    async saveCase(tx: Transaction, change) {
      const operation = 'saveCase';
      assertTransaction(tx, operation);
      assertThat(isRecord(change), operation, 'change', 'an object');
      assertThat(isUuid(change.id), operation, 'id', 'a lowercase uuid');
      assertThat(isOpsCaseState(change.state), operation, 'state', 'a case state');
      assertThat(
        change.opsQueueId === null || isUuid(change.opsQueueId),
        operation,
        'opsQueueId',
        'a lowercase uuid or null',
      );
      assertThat(isVersionNumber(change.version), operation, 'version', 'a positive integer');
      await saveVersioned(tx, {
        id: change.id,
        updateSql: SAVE_CASE_SQL,
        updateParams: [change.id, change.state, change.opsQueueId, change.version],
        currentVersionSql: SELECT_CASE_VERSION_SQL,
        notFound: OPERATIONS_CASE_NOT_FOUND,
      });
      const row = (await tx.query<CaseRow>(SELECT_CASE_SQL, [change.id])).rows[0];
      if (row === undefined) throw new Error(`${operation}: the saved row cannot be read`);
      return toCase(row);
    },

    async startAssignment(tx: Transaction, caseId, expectedVersion, input) {
      const operation = 'startAssignment';
      assertTransaction(tx, operation);
      assertCaseWrite(operation, caseId, expectedVersion, input);
      const id = assertNewAssignment(operation, input);
      // refused before the case version is touched; the unique index is the last line
      if ((await currentAssignmentRow(tx, caseId)) !== undefined) {
        throw new AppError(OPERATIONS_CASE_ALREADY_ASSIGNED);
      }
      const caseVersion = await bumpCase(tx, caseId, expectedVersion);
      const record = await insertAssignment(tx, operation, caseId, id, input);
      return Object.freeze({ record, caseVersion });
    },

    async endAssignment(tx: Transaction, caseId, expectedVersion, input) {
      const operation = 'endAssignment';
      assertTransaction(tx, operation);
      assertCaseWrite(operation, caseId, expectedVersion, input);
      assertEnd(operation, input);
      await assertCurrent(tx, caseId, input.assignmentId);
      const caseVersion = await bumpCase(tx, caseId, expectedVersion);
      const record = await endCurrent(tx, operation, caseId, input);
      return Object.freeze({ record, caseVersion });
    },

    async reassign(tx: Transaction, caseId, expectedVersion, input) {
      const operation = 'reassign';
      assertTransaction(tx, operation);
      assertCaseWrite(operation, caseId, expectedVersion, input);
      assertEnd(operation, input.end);
      const id = assertNewAssignment(operation, input.next);
      await assertCurrent(tx, caseId, input.end.assignmentId);
      const caseVersion = await bumpCase(tx, caseId, expectedVersion);
      const ended = await endCurrent(tx, operation, caseId, input.end);
      const started = await insertAssignment(tx, operation, caseId, id, input.next);
      return Object.freeze({ ended, started, caseVersion });
    },

    async currentAssignment(tx: Transaction, caseId) {
      assertTransaction(tx, 'currentAssignment');
      assertThat(isUuid(caseId), 'currentAssignment', 'caseId', 'a lowercase uuid');
      const row = await currentAssignmentRow(tx, caseId);
      return row === undefined ? undefined : toAssignment(row);
    },

    async listAssignments(tx: Transaction, caseId) {
      assertTransaction(tx, 'listAssignments');
      assertThat(isUuid(caseId), 'listAssignments', 'caseId', 'a lowercase uuid');
      const { rows } = await tx.query<AssignmentRow>(
        `SELECT ${ASSIGNMENT_COLUMNS} FROM operations.ops_assignments
         WHERE ops_case_id = $1 ORDER BY assigned_at, created_at, id`,
        [caseId],
      );
      return Object.freeze(rows.map(toAssignment));
    },

    async recordEscalation(tx: Transaction, caseId, expectedVersion, input) {
      const operation = 'recordEscalation';
      assertTransaction(tx, operation);
      assertCaseWrite(operation, caseId, expectedVersion, input);
      const id = input.id ?? randomUUID();
      assertThat(isUuid(id), operation, 'id', 'a lowercase uuid');
      assertThat(
        isUuid(input.escalatedByUserId),
        operation,
        'escalatedByUserId',
        'a lowercase uuid',
      );
      assertThat(isCode(input.reasonCode), operation, 'reasonCode', 'an upper-case code');
      assertThat(isDate(input.escalatedAt), operation, 'escalatedAt', 'a valid Date');
      const caseVersion = await bumpCase(tx, caseId, expectedVersion);
      const row = await writeOne<EscalationRow>(
        tx,
        operation,
        `INSERT INTO operations.ops_escalations (id, ops_case_id, escalated_by_user_id, reason_code,
           escalated_at) VALUES ($1, $2, $3, $4, $5) RETURNING ${ESCALATION_COLUMNS}`,
        [id, caseId, input.escalatedByUserId, input.reasonCode, input.escalatedAt],
      );
      return Object.freeze({ record: toEscalation(row), caseVersion });
    },

    async listEscalations(tx: Transaction, caseId) {
      assertTransaction(tx, 'listEscalations');
      assertThat(isUuid(caseId), 'listEscalations', 'caseId', 'a lowercase uuid');
      const { rows } = await tx.query<EscalationRow>(
        `SELECT ${ESCALATION_COLUMNS} FROM operations.ops_escalations
         WHERE ops_case_id = $1 ORDER BY escalated_at, created_at, id`,
        [caseId],
      );
      return Object.freeze(rows.map(toEscalation));
    },

    async addNote(tx: Transaction, caseId, expectedVersion, input) {
      const operation = 'addNote';
      assertTransaction(tx, operation);
      assertCaseWrite(operation, caseId, expectedVersion, input);
      const id = input.id ?? randomUUID();
      assertThat(isUuid(id), operation, 'id', 'a lowercase uuid');
      assertThat(isUuid(input.authorUserId), operation, 'authorUserId', 'a lowercase uuid');
      assertThat(isNoteText(input.bodyText), operation, 'bodyText', 'note text');
      assertThat(isDate(input.writtenAt), operation, 'writtenAt', 'a valid Date');
      const caseVersion = await bumpCase(tx, caseId, expectedVersion);
      const row = await writeOne<NoteRow>(
        tx,
        operation,
        `INSERT INTO operations.internal_notes (id, ops_case_id, author_user_id, body_text,
           written_at) VALUES ($1, $2, $3, $4, $5) RETURNING ${NOTE_COLUMNS}`,
        [id, caseId, input.authorUserId, input.bodyText, input.writtenAt],
      );
      return Object.freeze({ record: toNote(row), caseVersion });
    },

    async listNotes(tx: Transaction, caseId) {
      assertTransaction(tx, 'listNotes');
      assertThat(isUuid(caseId), 'listNotes', 'caseId', 'a lowercase uuid');
      const { rows } = await tx.query<NoteRow>(
        `SELECT ${NOTE_COLUMNS} FROM operations.internal_notes
         WHERE ops_case_id = $1 ORDER BY written_at, created_at, id`,
        [caseId],
      );
      return Object.freeze(rows.map(toNote));
    },

    async findWorkingCase(tx: Transaction, caseKind, subjectType, subjectId) {
      const operation = 'findWorkingCase';
      assertTransaction(tx, operation);
      assertThat(isCode(caseKind), operation, 'caseKind', 'an upper-case code');
      assertThat(isCode(subjectType), operation, 'subjectType', 'an upper-case code');
      assertThat(isUuid(subjectId), operation, 'subjectId', 'a lowercase uuid');
      const row = (
        await tx.query<CaseRow>(
          `SELECT ${CASE_COLUMNS} FROM operations.ops_cases
           WHERE case_kind = $1 AND subject_type = $2 AND subject_id = $3
             AND state NOT IN ('RESOLVED', 'CLOSED')`,
          [caseKind, subjectType, subjectId],
        )
      ).rows[0];
      return row === undefined ? undefined : toCase(row);
    },

    async recordSignal(tx: Transaction, caseId, expectedVersion, input) {
      const operation = 'recordSignal';
      assertTransaction(tx, operation);
      assertCaseWrite(operation, caseId, expectedVersion, input);
      const id = input.id ?? randomUUID();
      assertThat(isUuid(id), operation, 'id', 'a lowercase uuid');
      assertThat(isUuid(input.eventId), operation, 'eventId', 'a lowercase uuid');
      assertThat(
        typeof input.eventType === 'string' &&
          input.eventType.length <= 128 &&
          EVENT_TYPE.test(input.eventType),
        operation,
        'eventType',
        'a machine event type',
      );
      assertThat(SIGNAL_EFFECTS.includes(input.effect), operation, 'effect', 'OPENED or LINKED');
      assertThat(isDate(input.occurredAt), operation, 'occurredAt', 'a valid Date');
      assertThat(isDate(input.receivedAt), operation, 'receivedAt', 'a valid Date');
      const caseVersion = await bumpCase(tx, caseId, expectedVersion);
      const row = await writeOne<SignalRow>(
        tx,
        operation,
        `INSERT INTO operations.ops_case_signals (id, ops_case_id, event_id, event_type, effect,
           occurred_at, received_at) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING ${SIGNAL_COLUMNS}`,
        [
          id,
          caseId,
          input.eventId,
          input.eventType,
          input.effect,
          input.occurredAt,
          input.receivedAt,
        ],
      );
      return Object.freeze({ record: toSignal(row), caseVersion });
    },

    async hasSignal(tx: Transaction, eventId, caseKind, subjectType, subjectId) {
      const operation = 'hasSignal';
      assertTransaction(tx, operation);
      assertThat(isUuid(eventId), operation, 'eventId', 'a lowercase uuid');
      assertThat(isCode(caseKind), operation, 'caseKind', 'an upper-case code');
      assertThat(isCode(subjectType), operation, 'subjectType', 'an upper-case code');
      assertThat(isUuid(subjectId), operation, 'subjectId', 'a lowercase uuid');
      const { rows } = await tx.query(
        `SELECT 1 FROM operations.ops_case_signals s
         JOIN operations.ops_cases c ON c.id = s.ops_case_id
         WHERE s.event_id = $1 AND c.case_kind = $2 AND c.subject_type = $3 AND c.subject_id = $4
         LIMIT 1`,
        [eventId, caseKind, subjectType, subjectId],
      );
      return rows.length > 0;
    },

    async listSignals(tx: Transaction, caseId) {
      assertTransaction(tx, 'listSignals');
      assertThat(isUuid(caseId), 'listSignals', 'caseId', 'a lowercase uuid');
      const { rows } = await tx.query<SignalRow>(
        `SELECT ${SIGNAL_COLUMNS} FROM operations.ops_case_signals
         WHERE ops_case_id = $1 ORDER BY received_at, created_at, id`,
        [caseId],
      );
      return Object.freeze(rows.map(toSignal));
    },

    async lockCaseSubject(tx: Transaction, caseKind, subjectType, subjectId) {
      const operation = 'lockCaseSubject';
      assertTransaction(tx, operation);
      assertThat(isCode(caseKind), operation, 'caseKind', 'an upper-case code');
      assertThat(isCode(subjectType), operation, 'subjectType', 'an upper-case code');
      assertThat(isUuid(subjectId), operation, 'subjectId', 'a lowercase uuid');
      await tx.query(LOCK_SUBJECT_SQL, [
        `operations.ops_cases:${caseKind}:${subjectType}:${subjectId}`,
      ]);
    },

    async listOpenCasesForQueue(tx: Transaction, queueId, limit, filter = {}) {
      const operation = 'listOpenCasesForQueue';
      assertTransaction(tx, operation);
      assertThat(isUuid(queueId), operation, 'queueId', 'a lowercase uuid');
      assertThat(
        Number.isSafeInteger(limit) && limit >= 1 && limit <= MAX_PAGE,
        operation,
        'limit',
        `an integer from 1 to ${String(MAX_PAGE)}`,
      );
      const params: QueryParam[] = [queueId, limit];
      const where = [`c.ops_queue_id = $1`, `c.state <> 'CLOSED'`];
      if (filter.state !== undefined) {
        assertThat(
          isOpsCaseState(filter.state) && filter.state !== 'CLOSED',
          operation,
          'filter.state',
          'a case state other than CLOSED',
        );
        params.push(filter.state);
        where.push(`c.state = $${String(params.length)}`);
      }
      if (filter.assignee === 'NONE') {
        where.push(`NOT EXISTS (${HAS_CURRENT_ASSIGNMENT_SQL})`);
      } else if (filter.assignee !== undefined) {
        assertThat(
          isUuid(filter.assignee.userId),
          operation,
          'filter.assignee',
          'a lowercase uuid',
        );
        params.push(filter.assignee.userId);
        where.push(
          `EXISTS (${HAS_CURRENT_ASSIGNMENT_SQL} AND a.assignee_user_id = $${String(params.length)})`,
        );
      }
      // G-OPS-004-10 D-2 to D-4: open incident cases nobody holds, then the held ones, then all others;
      // the oldest incident first in each group, whatever the order asked of the others. Before LIMIT,
      // so an untaken incident can wait only behind older untaken incidents
      const rank = `CASE WHEN ${IS_UNTAKEN_INCIDENT_SQL} THEN 0
        WHEN ${IS_OPEN_INCIDENT_SQL} THEN 1 ELSE 2 END`;
      const order =
        filter.newestFirst === true
          ? `${rank}, CASE WHEN ${IS_OPEN_INCIDENT_SQL} THEN c.opened_at END,
             CASE WHEN ${IS_OPEN_INCIDENT_SQL} THEN c.id END, c.opened_at DESC, c.id DESC`
          : `${rank}, c.opened_at, c.id`;
      const { rows } = await tx.query<CaseRow>(
        `SELECT ${CASE_COLUMNS_OF_C} FROM operations.ops_cases c
         WHERE ${where.join(' AND ')} ORDER BY ${order} LIMIT $2`,
        params,
      );
      return Object.freeze(rows.map(toCase));
    },

    async openCaseCountsByQueue(tx: Transaction, userId) {
      const operation = 'openCaseCountsByQueue';
      assertTransaction(tx, operation);
      if (userId !== undefined) assertThat(isUuid(userId), operation, 'userId', 'a lowercase uuid');
      const { rows } = await tx.query<CountRow>(
        `SELECT c.ops_queue_id, count(*)::integer AS open_case_count,
                min(c.opened_at) AS oldest_opened_at,
                (count(*) FILTER (WHERE EXISTS (${HAS_CURRENT_ASSIGNMENT_SQL}
                  AND a.assignee_user_id = $1::uuid)))::integer AS my_case_count,
                (count(*) FILTER (WHERE ${IS_UNTAKEN_INCIDENT_SQL}))::integer
                  AS untaken_incident_count,
                max(c.opened_at) FILTER (WHERE ${IS_UNTAKEN_INCIDENT_SQL})
                  AS newest_untaken_incident_opened_at
         FROM operations.ops_cases c WHERE c.ops_queue_id IS NOT NULL AND c.state <> 'CLOSED'
         GROUP BY c.ops_queue_id ORDER BY c.ops_queue_id`,
        [userId ?? null],
      );
      return Object.freeze(
        rows.map((row) =>
          Object.freeze({
            opsQueueId: row.ops_queue_id,
            openCaseCount: row.open_case_count,
            oldestOpenedAt: row.oldest_opened_at,
            myCaseCount: row.my_case_count,
            untakenIncidentCount: row.untaken_incident_count,
            newestUntakenIncidentOpenedAt: row.newest_untaken_incident_opened_at,
          }),
        ),
      );
    },
  });
}

export const opsCaseRepository: OpsCaseRepository = createOpsCaseRepository();
