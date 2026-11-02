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

import {
  IDENTITY_USER_ERASED,
  IDENTITY_USER_NOT_FOUND,
  IDENTITY_WRITE_REJECTED,
} from '../../domain/errors/identity-errors.js';
import { isUuid } from '../../domain/value-objects/identifiers.js';

/**
 * What every Customer & Identity repository shares (FIX-ID-001, decisions D9 to D11): the
 * `Transaction` check, the uuid check, the translation of a rejected write and the user-row lock of
 * a personal-data write. Repositories name only `identity.*` tables, bind every value and log
 * nothing; the `database.transaction` summary line of FIX-DATA-003 is the record.
 */

/** A refused statement whose FIX-DATA-003 code becomes `IDENTITY_WRITE_REJECTED`. */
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
 * The error a failed write surfaces as. A constraint violation or a refused statement becomes
 * `IDENTITY_WRITE_REJECTED` with the FIX-DATA-003 error as its `cause`, so its constraint name stays
 * available to server-side diagnosis and no raw `DATABASE_*` code of a rejected write leaves the
 * domain (D11). Availability and serialization failures keep their own codes: they concern the whole
 * unit of work, not this write. Anything else, a domain error included, is returned unchanged.
 */
export function translateWriteFailure(error: unknown): unknown {
  if (isAppError(error) && REJECTED_WRITE_CODES.has(error.code)) {
    return new AppError(IDENTITY_WRITE_REJECTED, { cause: error });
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

export const LOCK_USER_FOR_PERSONAL_DATA_SQL =
  'SELECT erased_at IS NOT NULL AS erased FROM identity.users WHERE id = $1 FOR SHARE';

/**
 * The lock of every write that would attach personal data to a user (D10). `FOR SHARE` conflicts
 * with the `FOR UPDATE` of `erasePersonalData`, unlike the `FOR KEY SHARE` a foreign-key check
 * takes, so a writer racing an erase waits, re-reads the committed row under READ COMMITTED and is
 * refused. Writers do not block one another.
 */
export async function lockUserForPersonalData(tx: Transaction, userId: string): Promise<void> {
  const result = await tx.query<{ erased: boolean }>(LOCK_USER_FOR_PERSONAL_DATA_SQL, [userId]);
  const row = result.rows[0];
  if (row === undefined) throw new AppError(IDENTITY_USER_NOT_FOUND);
  if (row.erased) throw new AppError(IDENTITY_USER_ERASED);
}

/** The single row a statement must return, or a programming error. */
export function onlyRow<Row extends QueryRow>(result: QueryResult<Row>, operation: string): Row {
  const row = result.rows[0];
  if (row === undefined || result.rows.length !== 1) {
    throw new Error(`${operation}: the statement did not return exactly one row`);
  }
  return row;
}
