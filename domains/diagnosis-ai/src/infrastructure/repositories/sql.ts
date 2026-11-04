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

import { DIAGNOSIS_WRITE_REJECTED } from '../../domain/errors/diagnosis-errors.js';

/**
 * What the Diagnosis & AI repositories share (FIX-DIAG-001 decision D-19, the `sql.ts` pattern of
 * FIX-HOME-001): the `Transaction` check, the translation of a rejected write and small row readers.
 * The repositories name only `diagnosis.*` tables, bind every value and log nothing.
 */

const REJECTED_WRITE_CODES: ReadonlySet<string> = new Set([
  DATABASE_CONSTRAINT_VIOLATION.code,
  DATABASE_STATEMENT_FAILED.code,
]);

export function assertTransaction(tx: unknown, operation: string): asserts tx is Transaction {
  if (!isRecord(tx) || typeof tx.query !== 'function') {
    throw new TypeError(`${operation}: tx must be a Transaction`);
  }
}

/**
 * A constraint violation or a refused statement (a guard trigger included) becomes
 * `DIAGNOSIS_WRITE_REJECTED` with the FIX-DATA-003 error as `cause`; availability and
 * serialization failures keep their own codes; anything else is returned unchanged.
 */
export function translateWriteFailure(error: unknown): unknown {
  if (isAppError(error) && REJECTED_WRITE_CODES.has(error.code)) {
    return new AppError(DIAGNOSIS_WRITE_REJECTED, { cause: error });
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

/** `numeric` arrives as text and `bigint` as text: both become numbers; null stays null. */
export function toNumber(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const parsed = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(parsed)) throw new TypeError('a stored number is not finite');
  return parsed;
}

export function requireNumber(value: unknown): number {
  const parsed = toNumber(value);
  if (parsed === null) throw new TypeError('a stored number is null');
  return parsed;
}

/** Positive limit for a list method. */
export function assertLimit(limit: unknown, operation: string): number {
  if (typeof limit !== 'number' || !Number.isSafeInteger(limit) || limit < 1 || limit > 1000) {
    throw new TypeError(`${operation}: limit must be an integer from 1 to 1000`);
  }
  return limit;
}
