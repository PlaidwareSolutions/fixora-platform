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
  SERVICE_SCOPE_CHANGE_PENDING,
  SERVICE_WORK_ORDER_NOT_FOUND,
  SERVICE_WRITE_CONFLICT,
  SERVICE_WRITE_REJECTED,
} from '../../domain/errors/service-errors.js';
import { SERVICE_OPEN_WORK_ORDER_EXISTS } from '../../domain/errors/service-rule-errors.js';

/**
 * What the Service Execution repositories share (the `sql.ts` pattern of FIX-SUP-001 and
 * FIX-FUL-001): the `Transaction` check, the translation of a rejected write, the compare-and-set
 * save and the bump of the work-order version a child write is taken under. The repositories name
 * only `service.*` tables, bind every value and log nothing.
 */

const REJECTED_WRITE_CODES: ReadonlySet<string> = new Set([
  DATABASE_CONSTRAINT_VIOLATION.code,
  DATABASE_STATEMENT_FAILED.code,
]);

/**
 * The unique constraints and guards whose violation is a conflict with an existing record, not an
 * internal fault (decision D-19): an id a retried create already holds, a second work order for an
 * assignment, a scope version number already taken, a version confirmed twice, a proposed version
 * already in a change, a row already superseded, a second completion or sign-off, an object key
 * already used, a decided scope change, and evidence upload facts already written. A violation of
 * any other constraint stays a rejected write.
 */
export const CONFLICT_CONSTRAINTS: ReadonlySet<string> = new Set([
  'work_orders_pkey',
  'work_orders_assignment_key',
  'technician_findings_pkey',
  'technician_findings_supersedes_key',
  'scope_versions_pkey',
  'scope_versions_number_key',
  'scope_confirmations_pkey',
  'scope_confirmations_scope_version_key',
  'scope_changes_pkey',
  'scope_changes_proposed_key',
  'scope_changes_decided_fixed',
  'work_tasks_pkey',
  'installed_parts_pkey',
  'installed_parts_supersedes_key',
  'completion_evidence_pkey',
  'completion_evidence_object_key_key',
  'completion_evidence_upload_fixed',
  'completion_evidence_processing_fixed',
  'completion_evidence_deleted_fixed',
  'technician_completions_pkey',
  'technician_completions_work_order_key',
  // the rejection-path migration (FIX-SVC-002 review M3): one choice per rejected change; a choice is fixed, a confirmation once
  'rejection_path_choices_pkey',
  'rejection_path_choices_scope_change_key',
  'rejection_path_choices_fixed',
  'rejection_path_choices_confirmation_fixed',
  'customer_signoffs_pkey',
  'customer_signoffs_work_order_key',
  'service_outcomes_pkey',
  'service_outcomes_supersedes_key',
]);

/** Constraints whose violation has its own typed conflict rather than the generic one. */
const TYPED_CONFLICTS: ReadonlyMap<string, ErrorDefinition> = new Map([
  ['scope_changes_one_pending_per_work_order_key', SERVICE_SCOPE_CHANGE_PENDING],
  // FIX-SVC-003 D-6, migration 0054: one open work order per service request
  ['work_orders_one_open_per_service_request_key', SERVICE_OPEN_WORK_ORDER_EXISTS],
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
 * becomes `SERVICE_WRITE_CONFLICT` (409), or its typed conflict (a second pending scope change is
 * `SERVICE_SCOPE_CHANGE_PENDING`, a second open work order of a request
 * `SERVICE_OPEN_WORK_ORDER_EXISTS`); any other constraint violation or refused statement (a
 * guard trigger included) becomes `SERVICE_WRITE_REJECTED` (500). The FIX-DATA-003 error stays as
 * `cause`; availability and serialization failures keep their own codes; anything else is
 * returned unchanged.
 */
export function translateWriteFailure(error: unknown): unknown {
  if (isAppError(error) && REJECTED_WRITE_CODES.has(error.code)) {
    const constraint = constraintOf(error);
    const typed = constraint === undefined ? undefined : TYPED_CONFLICTS.get(constraint);
    if (typed !== undefined) return new AppError(typed, { cause: error });
    if (constraint !== undefined && CONFLICT_CONSTRAINTS.has(constraint)) {
      return new AppError(SERVICE_WRITE_CONFLICT, { cause: error });
    }
    return new AppError(SERVICE_WRITE_REJECTED, { cause: error });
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

/** The one row an INSERT ... RETURNING wrote. */
export async function insertOne<Row extends QueryRow>(
  tx: Transaction,
  operation: string,
  sql: string,
  params: readonly QueryParam[],
): Promise<Row> {
  const row = (await write<Row>(tx, sql, params)).rows[0];
  if (row === undefined) throw new Error(`${operation}: the inserted row cannot be read`);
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

const BUMP_WORK_ORDER_SQL = `UPDATE service.work_orders SET version = version + 1, updated_at = now()
  WHERE id = $1 AND version = $2 RETURNING version`;
const WORK_ORDER_VERSION_SQL = 'SELECT version FROM service.work_orders WHERE id = $1';

/**
 * Compares and bumps the work-order version a child write is taken under (the FIX-FUL-001 D-15
 * pattern; FIX-SVC-001 decision D-7): two commands that read the same version cannot both append.
 * Returns the new version.
 */
export const bumpWorkOrder = (
  tx: Transaction,
  workOrderId: string,
  expectedVersion: number,
): Promise<number> =>
  saveVersioned(tx, {
    id: workOrderId,
    updateSql: BUMP_WORK_ORDER_SQL,
    updateParams: [workOrderId, expectedVersion],
    currentVersionSql: WORK_ORDER_VERSION_SQL,
    notFound: SERVICE_WORK_ORDER_NOT_FOUND,
  });
