import { AppError, type ErrorDefinition, defineError } from '@fixora/platform-errors';

import type { QueryParam } from './transaction/params.js';
import type { Transaction } from './transaction/transaction.js';

const OWNER = 'FIX-API-004';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * The optimistic-concurrency standard (FIX-API-004; API & Contract Specification section 9; Data
 * Architecture section 6). A record that needs it carries `version integer NOT NULL DEFAULT 1 CHECK
 * (version >= 1)`, incremented by exactly one on every successful update and never set by a client;
 * a command carries the version it read as `expected_version`, and a stale command is refused with a
 * stable conflict code, never applied over the newer state.
 */

/** A command's expected version is stale: the record changed since the client read it. */
export const VERSION_CONFLICT = defineError({
  code: 'VERSION_CONFLICT',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'The record changed since it was read; read it again and retry.',
  owner: OWNER,
  description: 'details.current_version names the version the record has now.',
});

/** A versioned command arrived without `expected_version`. */
export const EXPECTED_VERSION_REQUIRED = defineError({
  code: 'EXPECTED_VERSION_REQUIRED',
  category: 'VALIDATION',
  status: 400,
  retryable: false,
  message: 'This operation requires expected_version.',
  owner: OWNER,
});

/** The largest version the `integer` column holds (PostgreSQL's 32-bit integer). */
export const MAX_VERSION = 2_147_483_647;

/** `expected_version` is not an integer from 1 to `MAX_VERSION`. */
export const EXPECTED_VERSION_INVALID = defineError({
  code: 'EXPECTED_VERSION_INVALID',
  category: 'VALIDATION',
  status: 400,
  retryable: false,
  message: 'expected_version must be an integer from 1 to 2147483647.',
  owner: OWNER,
});

/** Every error definition of the concurrency standard. */
export const CONCURRENCY_ERRORS = Object.freeze([
  VERSION_CONFLICT,
  EXPECTED_VERSION_REQUIRED,
  EXPECTED_VERSION_INVALID,
] as const);

function isVersion(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= MAX_VERSION;
}

/**
 * Reads a command's `expected_version`: required, an integer from 1 to `MAX_VERSION`, so a value the
 * column cannot hold is the client's 400, never a statement failure.
 */
export function readExpectedVersion(value: unknown): number {
  if (value === undefined || value === null) throw new AppError(EXPECTED_VERSION_REQUIRED);
  if (!isVersion(value)) {
    throw new AppError(EXPECTED_VERSION_INVALID);
  }
  return value;
}

export interface Statement {
  readonly sql: string;
  readonly params?: readonly QueryParam[];
}

export interface VersionedUpdateInput {
  /**
   * The domain's own update: it must set `version = version + 1`, compare `version = $n` (the
   * expected version) in its `WHERE` clause and `RETURNING version`. Checked before it runs.
   */
  readonly update: Statement;
  /** The domain's read of the record's current version (`SELECT version ...`); no row means not found. */
  readonly current: Statement;
  /** The conflict to raise instead of `VERSION_CONFLICT`, for a domain-specific code (`SCOPE_VERSION_CONFLICT`). */
  readonly conflict?: ErrorDefinition;
}

/**
 * `not-applied`: the record is at the expected version, so the version was not stale, but another
 * condition of the domain's update (a status or tenant filter) matched no row; the domain answers
 * with its own code, never a version conflict the client could not resolve by re-reading.
 */
export type VersionedUpdateOutcome =
  | { readonly outcome: 'updated'; readonly version: number }
  | { readonly outcome: 'not-found' }
  | { readonly outcome: 'not-applied'; readonly version: number };

const SET_INCREMENT = /\bset\b[\s\S]*\bversion\s*=\s*version\s*\+\s*1\b/i;
const WHERE_VERSION = /\bwhere\b[\s\S]*?\bversion\s*=\s*\$(\d+)/i;
const WHERE_OR = /\bwhere\b[\s\S]*\bor\b/i;
const RETURNING_VERSION = /\breturning\b[\s\S]*\bversion\b/i;

/**
 * The static guard of a versioned update (FIX-API-004, decision D3; AC-03): the statement is an
 * `UPDATE` that increments the version, compares it with a parameter and returns it, and its `WHERE`
 * clause has no `OR`, which could let a row match without the version comparison. A statement
 * failing any of these could overwrite newer state silently, so it is refused before it runs.
 * Textual: it proves the clauses are present, not that they mean what they say (a comparison placed
 * only inside a subquery, or negated with `NOT`, passes); the owning domain's review of its SQL
 * remains required.
 */
export function versionedUpdateProblems(sql: string): string[] {
  const problems: string[] = [];
  if (!/^\s*update\b/i.test(sql)) problems.push('the statement is not an UPDATE');
  if (!SET_INCREMENT.test(sql)) problems.push('it does not set version = version + 1');
  if (!WHERE_VERSION.test(sql)) problems.push('its WHERE clause does not compare version = $n');
  if (WHERE_OR.test(sql)) problems.push('its WHERE clause uses OR');
  if (!RETURNING_VERSION.test(sql)) problems.push('it does not RETURNING version');
  return problems;
}

function isTransaction(value: unknown): value is Transaction {
  return isRecord(value) && typeof value.query === 'function';
}

function isStatement(value: unknown): value is Statement {
  return (
    isRecord(value) &&
    typeof value.sql === 'string' &&
    (value.params === undefined || Array.isArray(value.params))
  );
}

function readVersion(row: unknown): number {
  const version: unknown = isRecord(row) ? row.version : undefined;
  const parsed = typeof version === 'string' ? Number(version) : version;
  if (!isVersion(parsed)) {
    throw new TypeError(
      'versionedUpdate: the statement must return version as an integer from 1 to MAX_VERSION',
    );
  }
  return parsed;
}

/** The expected version the update compares with: the parameter its `version = $n` names. */
function expectedVersionOf(update: Statement): number | undefined {
  const index = Number(WHERE_VERSION.exec(update.sql)?.[1]);
  const value: unknown = update.params?.[index - 1];
  const parsed =
    typeof value === 'bigint' || (typeof value === 'string' && value.trim() !== '')
      ? Number(value)
      : value;
  return isVersion(parsed) ? parsed : undefined;
}

/**
 * Applies a versioned update in the caller's transaction (FIX-API-004, decision D3). One row updated
 * returns the new version. No row: the domain's `current` read decides whether the record is absent
 * (`not-found`, answered with the domain's own code), still at the expected version (`not-applied`:
 * another condition of the update refused it, answered with the domain's own code) or was changed
 * since it was read, which raises `VERSION_CONFLICT` (or the given `conflict`) with
 * `details.current_version`; nothing was written (AC-01). Programming errors, the guard included,
 * are `TypeError`s before any statement.
 */
export async function versionedUpdate(
  tx: Transaction,
  input: VersionedUpdateInput,
): Promise<VersionedUpdateOutcome> {
  if (!isTransaction(tx)) throw new TypeError('versionedUpdate: tx must be a Transaction');
  if (!isRecord(input) || !isStatement(input.update) || !isStatement(input.current)) {
    throw new TypeError(
      'versionedUpdate: input.update and input.current must be { sql, params? } statements',
    );
  }
  const problems = versionedUpdateProblems(input.update.sql);
  if (problems.length > 0) {
    throw new TypeError(`versionedUpdate: refused, ${problems.join('; ')}`);
  }
  const conflict = input.conflict ?? VERSION_CONFLICT;
  if (!isRecord(conflict) || conflict.status !== 409 || conflict.category !== 'CONFLICT') {
    throw new TypeError(
      'versionedUpdate: input.conflict must be a CONFLICT definition with status 409',
    );
  }
  const updated = await tx.query(input.update.sql, input.update.params ?? []);
  if (updated.rowCount === 1) {
    return Object.freeze({ outcome: 'updated', version: readVersion(updated.rows[0]) });
  }
  if (updated.rowCount !== 0) {
    throw new Error(
      `versionedUpdate: the update affected ${String(updated.rowCount)} rows, not 0 or 1`,
    );
  }
  const current = await tx.query(input.current.sql, input.current.params ?? []);
  const row = current.rows[0];
  if (row === undefined) return Object.freeze({ outcome: 'not-found' });
  const version = readVersion(row);
  if (version === expectedVersionOf(input.update)) {
    return Object.freeze({ outcome: 'not-applied', version });
  }
  throw new AppError(conflict, { details: { current_version: version } });
}
