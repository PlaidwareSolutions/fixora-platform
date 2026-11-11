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

import { FULFILLMENT_APPOINTMENT_OVERLAP } from '../../domain/errors/fulfillment-application-errors.js';
import {
  FULFILLMENT_WRITE_CONFLICT,
  FULFILLMENT_WRITE_REJECTED,
} from '../../domain/errors/fulfillment-errors.js';

/**
 * What the Marketplace Fulfillment repositories share (the `sql.ts` pattern of FIX-SUP-001): the
 * `Transaction` check, the translation of a rejected write, the compare-and-set save and the list
 * limit. The repositories name only `fulfillment.*` tables, bind every value and log nothing.
 */

const REJECTED_WRITE_CODES: ReadonlySet<string> = new Set([
  DATABASE_CONSTRAINT_VIOLATION.code,
  DATABASE_STATEMENT_FAILED.code,
]);

/**
 * The unique constraints and indexes whose violation is a conflict with an existing record, not an
 * internal fault: a second active assignment (invariant 2), a technician already admitted, a second
 * open offer, a second assignment for one offer (invariant 3), an attempt number already used, and
 * an id a retried create already holds. A violation of any other constraint stays a rejected write.
 */
export const CONFLICT_CONSTRAINTS: ReadonlySet<string> = new Set([
  'service_requests_pkey',
  'match_candidates_pkey',
  'match_candidates_one_active_admission_key',
  'match_candidates_withdrawn_fixed',
  'job_offers_pkey',
  'job_offers_one_open_per_technician_key',
  'assignments_pkey',
  'assignments_one_active_per_request_key',
  'assignments_job_offer_key',
  'appointments_pkey',
  'dispatch_attempts_pkey',
  'dispatch_attempts_request_number_key',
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
 * A violation of one of the unique constraints a caller can meet by writing a record that already
 * exists becomes `FULFILLMENT_WRITE_CONFLICT` (409); any other constraint violation or refused
 * statement (a guard trigger included) becomes `FULFILLMENT_WRITE_REJECTED` (500). The FIX-DATA-003
 * error stays as `cause`; availability and serialization failures keep their own codes; anything
 * else is returned unchanged.
 */
export function translateWriteFailure(error: unknown): unknown {
  if (isAppError(error) && REJECTED_WRITE_CODES.has(error.code)) {
    const constraint = constraintOf(error);
    // the technician calendar's exclusion constraint (0046): a second live appointment at that time
    if (constraint === 'appointments_technician_no_overlap') {
      return new AppError(FULFILLMENT_APPOINTMENT_OVERLAP, { cause: error });
    }
    if (constraint !== undefined && CONFLICT_CONSTRAINTS.has(constraint)) {
      return new AppError(FULFILLMENT_WRITE_CONFLICT, { cause: error });
    }
    return new AppError(FULFILLMENT_WRITE_REJECTED, { cause: error });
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

/**
 * A compare-and-set save: `updateSql` is the aggregate's UPDATE (it sets `version = version + 1`
 * and compares `version = $n`), `currentVersionSql` reads the stored version by id. A missing row
 * is the aggregate's own not-found; a stale caller is `VERSION_CONFLICT` with the current version.
 * The caller re-reads the saved row.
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
): Promise<void> {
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
}

/** Positive limit for a list method. */
export function assertLimit(limit: unknown, operation: string): number {
  if (typeof limit !== 'number' || !Number.isSafeInteger(limit) || limit < 1 || limit > 1000) {
    throw new TypeError(`${operation}: limit must be an integer from 1 to 1000`);
  }
  return limit;
}
