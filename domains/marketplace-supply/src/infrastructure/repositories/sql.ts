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

import { SUPPLY_WRITE_CONFLICT, SUPPLY_WRITE_REJECTED } from '../../domain/errors/supply-errors.js';

/**
 * What the Marketplace Supply repositories share (the `sql.ts` pattern of FIX-HOME-001 and
 * FIX-DIAG-001): the `Transaction` check, the translation of a rejected write and the list limit.
 * The repositories name only `supply.*` tables, bind every value and log nothing.
 */

const REJECTED_WRITE_CODES: ReadonlySet<string> = new Set([
  DATABASE_CONSTRAINT_VIOLATION.code,
  DATABASE_STATEMENT_FAILED.code,
]);

/**
 * The unique constraints and indexes whose violation is a conflict with an existing record, not an
 * internal fault. (A violation of any other unique constraint stays a rejected write.)
 */
const CONFLICT_CONSTRAINTS: ReadonlySet<string> = new Set([
  'trades_trade_code_key',
  'skills_trade_skill_key',
  'technicians_contractor_user_key',
  'service_zones_identity_key',
  'contractors_pkey',
  'technicians_pkey',
  'credentials_pkey',
  'evidence_objects_pkey',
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
 * exists becomes `SUPPLY_WRITE_CONFLICT` (409); any other constraint violation or refused statement
 * (a guard trigger included) becomes `SUPPLY_WRITE_REJECTED` (500). The FIX-DATA-003 error stays as
 * `cause`; availability and serialization failures keep their own codes; anything else is returned
 * unchanged.
 */
export function translateWriteFailure(error: unknown): unknown {
  if (isAppError(error) && REJECTED_WRITE_CODES.has(error.code)) {
    const constraint = constraintOf(error);
    if (constraint !== undefined && CONFLICT_CONSTRAINTS.has(constraint)) {
      return new AppError(SUPPLY_WRITE_CONFLICT, { cause: error });
    }
    return new AppError(SUPPLY_WRITE_REJECTED, { cause: error });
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

/** Positive limit for a list method. */
export function assertLimit(limit: unknown, operation: string): number {
  if (typeof limit !== 'number' || !Number.isSafeInteger(limit) || limit < 1 || limit > 1000) {
    throw new TypeError(`${operation}: limit must be an integer from 1 to 1000`);
  }
  return limit;
}
