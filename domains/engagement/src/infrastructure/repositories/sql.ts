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
  ENGAGEMENT_REVIEW_ALREADY_REQUESTED,
  ENGAGEMENT_WRITE_CONFLICT,
  ENGAGEMENT_WRITE_REJECTED,
} from '../../domain/errors/engagement-errors.js';

/**
 * What the Engagement repositories share (the `sql.ts` pattern of FIX-SVC-001 and FIX-FUL-001):
 * the `Transaction` check, the translation of a rejected write, the compare-and-set save and the
 * bump of a root version a child write is taken under. The repositories name only `engagement.*`
 * tables, bind every value and log nothing.
 */

const REJECTED_WRITE_CODES: ReadonlySet<string> = new Set([
  DATABASE_CONSTRAINT_VIOLATION.code,
  DATABASE_STATEMENT_FAILED.code,
]);

/**
 * The unique constraints and guards whose violation is a conflict with an existing record, not an
 * internal fault (decision D-18): an id a retried create already holds, a template key already
 * used on the channel, a version number or attempt number already taken, a notice already created
 * for the event, recipient, type and channel, a result or a submission already written, and a
 * projected change that is not newer. A violation of any other constraint stays a rejected write.
 */
export const CONFLICT_CONSTRAINTS: ReadonlySet<string> = new Set([
  'message_templates_pkey',
  'message_templates_key_channel_key',
  'template_versions_pkey',
  'template_versions_number_key',
  'notifications_pkey',
  'notifications_source_event_key',
  // FIX-ENG-002 D-9: a read mark already written
  'notifications_read_fixed',
  'delivery_attempts_pkey',
  'delivery_attempts_number_key',
  'delivery_attempts_result_fixed',
  'preference_projections_source_order',
  'suppressions_pkey',
  'reviews_pkey',
  'reviews_submitted_fixed',
  // FIX-HO-014 P4-2: answers already written with the submission
  'reviews_answers_fixed',
]);

/** Constraints whose violation has its own typed conflict rather than the generic one. */
const TYPED_CONFLICTS: ReadonlyMap<string, ErrorDefinition> = new Map([
  ['reviews_work_order_key', ENGAGEMENT_REVIEW_ALREADY_REQUESTED],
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
 * becomes `ENGAGEMENT_WRITE_CONFLICT` (409), or its typed conflict (a second feedback request for a
 * job is `ENGAGEMENT_REVIEW_ALREADY_REQUESTED`); any other constraint violation or refused statement
 * (a guard trigger included) becomes `ENGAGEMENT_WRITE_REJECTED` (500). The FIX-DATA-003 error stays
 * as `cause`; availability and serialization failures keep their own codes; anything else is
 * returned unchanged.
 */
export function translateWriteFailure(error: unknown): unknown {
  if (isAppError(error) && REJECTED_WRITE_CODES.has(error.code)) {
    const constraint = constraintOf(error);
    const typed = constraint === undefined ? undefined : TYPED_CONFLICTS.get(constraint);
    if (typed !== undefined) return new AppError(typed, { cause: error });
    if (constraint !== undefined && CONFLICT_CONSTRAINTS.has(constraint)) {
      return new AppError(ENGAGEMENT_WRITE_CONFLICT, { cause: error });
    }
    return new AppError(ENGAGEMENT_WRITE_REJECTED, { cause: error });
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

/**
 * Compares and bumps the version of the root a child write is taken under (the FIX-FUL-001 D-15
 * and FIX-SVC-001 D-7 pattern): two commands that read the same version cannot both write. The
 * root is `engagement.message_templates` or `engagement.notifications`. Returns the new version.
 */
export function bumpRoot(
  tx: Transaction,
  root: 'message_templates' | 'notifications',
  id: string,
  expectedVersion: number,
  notFound: ErrorDefinition,
): Promise<number> {
  const updateSql =
    root === 'message_templates'
      ? `UPDATE engagement.message_templates SET version = version + 1, updated_at = now()
         WHERE id = $1 AND version = $2 RETURNING version`
      : `UPDATE engagement.notifications SET version = version + 1, updated_at = now()
         WHERE id = $1 AND version = $2 RETURNING version`;
  const currentVersionSql =
    root === 'message_templates'
      ? 'SELECT version FROM engagement.message_templates WHERE id = $1'
      : 'SELECT version FROM engagement.notifications WHERE id = $1';
  return saveVersioned(tx, {
    id,
    updateSql,
    updateParams: [id, expectedVersion],
    currentVersionSql,
    notFound,
  });
}
