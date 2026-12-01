import {
  DATABASE_CONSTRAINT_VIOLATION,
  DATABASE_STATEMENT_FAILED,
  type QueryParam,
  type QueryResult,
  type QueryRow,
  type Transaction,
  versionedUpdate,
} from '@fixora/platform-database';
import { AppError, type ErrorDefinition, isAppError } from '@fixora/platform-errors';
import { isRecord } from '@fixora/shared-types';

import {
  OPERATIONS_CASE_ALREADY_ASSIGNED,
  OPERATIONS_CASE_NOT_FOUND,
  OPERATIONS_WRITE_CONFLICT,
  OPERATIONS_WRITE_REJECTED,
} from '../../domain/errors/operations-errors.js';

/**
 * What the Operations repositories share (the `sql.ts` pattern of FIX-ENG-001 and FIX-SVC-001):
 * the `Transaction` check, the translation of a rejected write, the compare-and-set save and the
 * bump of the case version a child write is taken under. The repositories name only `operations.*`
 * tables, bind every value and log nothing.
 */

const REJECTED_WRITE_CODES: ReadonlySet<string> = new Set([
  DATABASE_CONSTRAINT_VIOLATION.code,
  DATABASE_STATEMENT_FAILED.code,
]);

/**
 * The unique constraints and guards whose violation is a conflict with an existing record, not an
 * internal fault (decision D-18): an id a retried create already holds, a queue or runbook key
 * already used, an execution operation id already taken, and a step or an end already written. A
 * violation of any other constraint stays a rejected write.
 */
export const CONFLICT_CONSTRAINTS: ReadonlySet<string> = new Set([
  'ops_queues_pkey',
  'ops_queues_queue_key_key',
  'ops_cases_pkey',
  // FIX-OPS-004 D-6, D-7: a second working case of a kind about a subject; a signal recorded twice
  'ops_cases_working_subject_kind_key',
  'ops_case_signals_pkey',
  'ops_case_signals_case_event_key',
  'ops_assignments_pkey',
  'ops_assignments_ended_fixed',
  'ops_escalations_pkey',
  'internal_notes_pkey',
  'manual_actions_pkey',
  'manual_actions_execution_operation_key',
  'manual_actions_steps_fixed',
  'runbook_references_pkey',
  'runbook_references_runbook_key_key',
]);

/** Constraints whose violation has its own typed conflict rather than the generic one. */
const TYPED_CONFLICTS: ReadonlyMap<string, ErrorDefinition> = new Map([
  ['ops_assignments_current_key', OPERATIONS_CASE_ALREADY_ASSIGNED],
]);

/** The constraint PostgreSQL named, read from the cause chain. */
function constraintOf(error: unknown): string | undefined {
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current instanceof Error; depth += 1) {
    const constraint: unknown = (current as { constraint?: unknown }).constraint;
    if (typeof constraint === 'string') return constraint;
    current = current.cause;
  }
  return undefined;
}

export function assertTransaction(tx: unknown, operation: string): asserts tx is Transaction {
  if (!isRecord(tx) || typeof tx.query !== 'function') {
    throw new TypeError(`${operation}: tx must be a Transaction`);
  }
}

/**
 * A violation of one of the constraints a caller can meet by writing a record that already exists
 * becomes `OPERATIONS_WRITE_CONFLICT` (409), or its typed conflict (a second current assignment is
 * `OPERATIONS_CASE_ALREADY_ASSIGNED`); any other constraint violation or refused statement (a guard
 * trigger included) becomes `OPERATIONS_WRITE_REJECTED` (500). The FIX-DATA-003 error stays as
 * `cause`; availability and serialization failures keep their own codes; anything else is returned
 * unchanged.
 */
export function translateWriteFailure(error: unknown): unknown {
  if (isAppError(error) && REJECTED_WRITE_CODES.has(error.code)) {
    const constraint = constraintOf(error);
    const typed = constraint === undefined ? undefined : TYPED_CONFLICTS.get(constraint);
    if (typed !== undefined) return new AppError(typed, { cause: error });
    if (constraint !== undefined && CONFLICT_CONSTRAINTS.has(constraint)) {
      return new AppError(OPERATIONS_WRITE_CONFLICT, { cause: error });
    }
    return new AppError(OPERATIONS_WRITE_REJECTED, { cause: error });
  }
  return error;
}

export async function write<Row extends QueryRow = QueryRow>(
  tx: Transaction,
  sql: string,
  params: readonly QueryParam[],
): Promise<QueryResult<Row>> {
  try {
    return await tx.query<Row>(sql, params);
  } catch (error) {
    throw translateWriteFailure(error);
  }
}

/** The one row an INSERT or UPDATE ... RETURNING wrote. */
export async function writeOne<Row extends QueryRow>(
  tx: Transaction,
  operation: string,
  sql: string,
  params: readonly QueryParam[],
): Promise<Row> {
  const row = (await write<Row>(tx, sql, params)).rows[0];
  if (row === undefined) throw new Error(`${operation}: the written row cannot be read`);
  return row;
}

/**
 * A compare-and-set save: `updateSql` is the aggregate's UPDATE (it sets `version = version + 1`
 * and compares `version = $n`), `currentVersionSql` reads the stored version by id. A missing row
 * is the aggregate's own not-found; a stale caller is `VERSION_CONFLICT` with the current version.
 * Returns the new version.
 */
export async function saveVersioned(
  tx: Transaction,
  input: {
    readonly id: string;
    readonly updateSql: string;
    readonly updateParams: readonly QueryParam[];
    readonly currentVersionSql: string;
    readonly notFound: ErrorDefinition;
  },
): Promise<number> {
  let outcome;
  try {
    outcome = await versionedUpdate(tx, {
      update: { sql: input.updateSql, params: input.updateParams },
      current: { sql: input.currentVersionSql, params: [input.id] },
    });
  } catch (error) {
    throw translateWriteFailure(error);
  }
  if (outcome.outcome === 'not-found') throw new AppError(input.notFound);
  // every update here compares only id and version, so an unapplied one at the same version is a fault
  if (outcome.outcome === 'not-applied')
    throw new Error('saveVersioned: the update was not applied');
  return outcome.version;
}

/**
 * Compares and bumps the version of the case a child write is taken under (the FIX-FUL-001 D-15,
 * FIX-SVC-001 D-7 and FIX-ENG-001 D-1 pattern): two commands that read the same version cannot both
 * write. Returns the new version.
 */
export function bumpCase(
  tx: Transaction,
  caseId: string,
  expectedVersion: number,
): Promise<number> {
  return saveVersioned(tx, {
    id: caseId,
    updateSql: `UPDATE operations.ops_cases SET version = version + 1, updated_at = now()
      WHERE id = $1 AND version = $2 RETURNING version`,
    updateParams: [caseId, expectedVersion],
    currentVersionSql: 'SELECT version FROM operations.ops_cases WHERE id = $1',
    notFound: OPERATIONS_CASE_NOT_FOUND,
  });
}
