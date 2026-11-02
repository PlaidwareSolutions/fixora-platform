import {
  DATABASE_CONSTRAINT_VIOLATION,
  DATABASE_STATEMENT_FAILED,
  type QueryParam,
  type QueryResult,
  type QueryRow,
  type Transaction,
} from '@fixora/platform-database';
import { AppError, isAppError } from '@fixora/platform-errors';
import { isRecord } from '@fixora/shared-types';

import { HOME_WRITE_REJECTED } from '../../domain/errors/home-errors.js';
import { isUuid } from '../../domain/value-objects/identifiers.js';

/**
 * What the Home Intelligence repository shares (FIX-HOME-001 decision D10, the `sql.ts` pattern of
 * FIX-ID-001): the `Transaction` check, the uuid check and the translation of a rejected write. The
 * repository names only `home.*` tables, binds every value and logs nothing; the
 * `database.transaction` summary line of FIX-DATA-003 is the record.
 */

/** A refused statement whose FIX-DATA-003 code becomes `HOME_WRITE_REJECTED`. */
const REJECTED_WRITE_CODES: ReadonlySet<string> = new Set([
  DATABASE_CONSTRAINT_VIOLATION.code,
  DATABASE_STATEMENT_FAILED.code,
]);

export function assertTransaction(tx: unknown, operation: string): asserts tx is Transaction {
  if (!isRecord(tx) || typeof tx.query !== 'function') {
    throw new TypeError(`${operation}: tx must be a Transaction`);
  }
}

/** A `TypeError` naming the field and the rule, never the value. */
export function assertUuid(value: unknown, operation: string, field: string): string {
  if (!isUuid(value)) throw new TypeError(`${operation}: ${field} must be a lowercase uuid`);
  return value;
}

/**
 * The error a failed write surfaces as. A constraint violation or a refused statement (a guard
 * trigger included) becomes `HOME_WRITE_REJECTED` with the FIX-DATA-003 error as its `cause`, so
 * its constraint name stays available to server-side diagnosis and no raw `DATABASE_*` code of a
 * rejected write leaves the domain. Availability and serialization failures
 * (`DATABASE_UNAVAILABLE`, `DATABASE_COMMIT_UNKNOWN`, `DATABASE_SERIALIZATION_FAILURE`) keep their
 * own codes: they concern the whole unit of work. Anything else, `VERSION_CONFLICT` and domain
 * errors included, is returned unchanged.
 */
export function translateWriteFailure(error: unknown): unknown {
  if (isAppError(error) && REJECTED_WRITE_CODES.has(error.code)) {
    return new AppError(HOME_WRITE_REJECTED, { cause: error });
  }
  return error;
}

/**
 * Runs one write, translated by `translateWriteFailure`. The failed statement has aborted the
 * transaction, so the caller's unit of work rolls back with no partial row.
 */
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
