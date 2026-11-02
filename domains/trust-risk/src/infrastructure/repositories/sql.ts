import {
  DATABASE_CONSTRAINT_VIOLATION,
  DATABASE_STATEMENT_FAILED,
  type QueryParam,
  type QueryResult,
  type QueryRow,
  type Transaction,
} from '@fixora/platform-database';
import { AppError, isAppError } from '@fixora/platform-errors';
import { type SystemActorRegistry, SYSTEM_ACTORS, actorViolation } from '@fixora/platform-events';
import { type JsonValue, isRecord } from '@fixora/shared-types';

import { POLICY_SCOPE_CONFLICT, RISK_WRITE_REJECTED } from '../../domain/errors/risk-errors.js';
import {
  type ActorReference,
  isRiskActorType,
} from '../../domain/value-objects/actor-reference.js';
import { isUuid } from '../../domain/value-objects/identifiers.js';

/**
 * What every Trust & Risk repository shares (FIX-RISK-001, decisions D7 and D11), in the
 * FIX-ID-001 pattern of `customer-identity`: the `Transaction` check, the uuid check, the
 * translation of a rejected write and the exclusive-activation predicate. Repositories name only
 * `risk.*` tables, schema-qualified (the transaction runs with an empty `search_path`), bind every
 * value and log nothing; the `database.transaction` summary line of FIX-DATA-003 is the record.
 */

/** The `risk` guard that keeps one ACTIVE version per policy and exact scope (PE-7(a), D7). */
export const EXCLUSIVE_ACTIVATION_CONSTRAINT = 'policy_versions_exclusive_active';

/** A refused statement whose FIX-DATA-003 code becomes `RISK_WRITE_REJECTED`. */
const REJECTED_WRITE_CODES: ReadonlySet<string> = new Set([
  DATABASE_CONSTRAINT_VIOLATION.code,
  DATABASE_STATEMENT_FAILED.code,
]);

export function assertTransaction(tx: unknown, operation: string): asserts tx is Transaction {
  if (!isRecord(tx) || typeof tx.query !== 'function') {
    throw new TypeError(`${operation}: tx must be a Transaction`);
  }
}

/** A lower-cased uuid; a `TypeError` naming the field and the rule, never the value, otherwise. */
export function assertUuid(value: unknown, operation: string, field: string): string {
  if (!isUuid(value)) throw new TypeError(`${operation}: ${field} must be a uuid`);
  return value.toLowerCase();
}

/** A `Date` that is valid, or `null`; a `TypeError` naming the field otherwise. */
export function assertOptionalDate(value: unknown, operation: string, field: string): Date | null {
  if (value === null) return null;
  return assertDate(value, operation, field);
}

export function assertDate(value: unknown, operation: string, field: string): Date {
  if (!(value instanceof Date) || Number.isNaN(value.getTime())) {
    throw new TypeError(`${operation}: ${field} must be a valid Date`);
  }
  return value;
}

/** What a Trust & Risk repository is built with. */
export interface RiskRepositoryOptions {
  /**
   * The system-actor registry every written actor is checked against (ADR-0012 R3 to R5).
   * Production uses the default, `SYSTEM_ACTORS`; tests pass one holding a registered `system`
   * entry, because the v1 registry holds only `anonymous`.
   */
  readonly systemActors?: SystemActorRegistry;
}

/** The registry a repository built with `options` checks actors against. */
export function systemActorsOf(options: RiskRepositoryOptions | undefined): SystemActorRegistry {
  return options?.systemActors ?? SYSTEM_ACTORS;
}

/**
 * The columns of a stored actor (D10), checked at the write boundary whether or not the caller
 * went through an aggregate factory: `user` or `system`, a uuid, and the pair must satisfy ADR-0012
 * through `actorViolation` against `registry` (a `user` id is never a registry id; a `system` id
 * is a registered non-anonymous entry). The `TypeError` names the field and the violation code,
 * never the value. The database's `*_actor_type_check` stays the final guard on the type.
 */
export function actorColumns(
  value: unknown,
  operation: string,
  field: string,
  registry: SystemActorRegistry,
): readonly [string, string] {
  if (!isRecord(value) || !isRiskActorType(value.type) || !isUuid(value.id)) {
    throw new TypeError(
      `${operation}: ${field} must be an actor { type: user | system, id: uuid }`,
    );
  }
  const violation = actorViolation(value.type, value.id, registry);
  if (violation !== undefined) throw new TypeError(`${operation}: ${field}: ${violation}`);
  return [value.type, value.id.toLowerCase()] as const;
}

/** A stored actor read back: the row was checked when written (ADR-0012 R7), so no registry read. */
export function storedActor(type: string, id: string): ActorReference {
  if (!isRiskActorType(type)) {
    throw new Error('a risk row holds an actor type outside user and system');
  }
  return Object.freeze({ type, id });
}

/**
 * The error a failed write surfaces as. A constraint violation or a refused statement, a `risk`
 * guard trigger included, becomes `RISK_WRITE_REJECTED` with the FIX-DATA-003 error as its `cause`,
 * so its constraint name stays available to server-side diagnosis and to
 * `isExclusiveActivationConflict`, and no raw `DATABASE_*` code of a rejected write leaves the
 * domain (D11). Availability and serialization failures keep their own codes: they concern the
 * whole unit of work, and a serialization failure stays retryable (D7). Anything else, a domain
 * error included, is returned unchanged.
 */
export function translateWriteFailure(error: unknown): unknown {
  if (isAppError(error) && REJECTED_WRITE_CODES.has(error.code)) {
    return new AppError(RISK_WRITE_REJECTED, { cause: error });
  }
  return error;
}

/**
 * A `RISK_WRITE_REJECTED` the repository raises itself for a write a `risk` guard would refuse but
 * that sends no statement the guard sees. Its cause names that guard's constraint, as a refusal by
 * the database would, so callers and `constraintNameOf` read both alike.
 */
export function rejectedWrite(constraint: string): AppError {
  const cause = Object.assign(new Error(`risk: refused by ${constraint}`), { constraint });
  return new AppError(RISK_WRITE_REJECTED, { cause });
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

/** The single row a statement must return, or a programming error. */
export function onlyRow<Row extends QueryRow>(result: QueryResult<Row>, operation: string): Row {
  const row = result.rows[0];
  if (row === undefined || result.rows.length !== 1) {
    throw new Error(`${operation}: the statement did not return exactly one row`);
  }
  return row;
}

/** The constraint PostgreSQL named on the cause chain of `error` (the FIX-DATA-003 driver error). */
export function constraintNameOf(error: unknown): string | undefined {
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current instanceof Error; depth += 1) {
    const constraint: unknown = (current as { constraint?: unknown }).constraint;
    if (typeof constraint === 'string') return constraint;
    current = current.cause;
  }
  return undefined;
}

/** The codes an exclusive-activation refusal can carry on its way out of the repository. */
const EXCLUSIVE_ACTIVATION_CODES: ReadonlySet<string> = new Set([
  POLICY_SCOPE_CONFLICT.code,
  RISK_WRITE_REJECTED.code,
  DATABASE_CONSTRAINT_VIOLATION.code,
]);

/**
 * True when `error` is the refusal of the exclusive-activation guard (PE-7(a), D7): the
 * `POLICY_SCOPE_CONFLICT` that `PolicyVersionRepository.save` raises for it (FIX-RISK-003 D9), or
 * a `RISK_WRITE_REJECTED` or the untranslated `DATABASE_CONSTRAINT_VIOLATION`, whose cause chain
 * names `policy_versions_exclusive_active`. A `POLICY_SCOPE_CONFLICT` raised by the domain check
 * names no constraint and is not this refusal. A concurrent activation under REPEATABLE READ or
 * SERIALIZABLE surfaces first as the retryable `DATABASE_SERIALIZATION_FAILURE` instead, and its
 * retry as this refusal.
 */
export function isExclusiveActivationConflict(error: unknown): boolean {
  return (
    isAppError(error) &&
    EXCLUSIVE_ACTIVATION_CODES.has(error.code) &&
    constraintNameOf(error) === EXCLUSIVE_ACTIVATION_CONSTRAINT
  );
}

/**
 * A deeply frozen copy of a JSON value read from a `jsonb` column. The driver returns fresh plain
 * objects, so the copy only freezes them; nothing is checked again.
 */
export function frozenJson(value: unknown): JsonValue {
  if (Array.isArray(value)) return Object.freeze(value.map(frozenJson));
  if (isRecord(value)) {
    const object: Record<string, JsonValue> = {};
    for (const [key, item] of Object.entries(value)) object[key] = frozenJson(item);
    return Object.freeze(object);
  }
  return value as JsonValue;
}
