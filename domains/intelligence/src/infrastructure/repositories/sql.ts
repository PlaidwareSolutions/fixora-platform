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
  INTELLIGENCE_EXPERIMENT_GATED,
  INTELLIGENCE_EXPERIMENT_NOT_RUNNING,
  INTELLIGENCE_PROJECTION_NOT_REBUILDING,
  INTELLIGENCE_WRITE_CONFLICT,
  INTELLIGENCE_WRITE_REJECTED,
} from '../../domain/errors/intelligence-errors.js';
import { assertThat, isUuid } from '../../domain/value-objects/checks.js';

/**
 * What the Intelligence repositories share (the `sql.ts` pattern of FIX-ENG-001, FIX-ECO-001 and
 * FIX-GROW-001): the `Transaction` check, the translation of a rejected write and the
 * compare-and-set save. The repositories name only `intelligence.*` tables, bind every value and
 * log nothing.
 */

const REJECTED_WRITE_CODES: ReadonlySet<string> = new Set([
  DATABASE_CONSTRAINT_VIOLATION.code,
  DATABASE_STATEMENT_FAILED.code,
]);

/**
 * The guards whose violation has its own stable error (decision D-16): the OD-W9-11 gate, an
 * assignment outside a running experiment, and a clear of derived rows outside a rebuild.
 */
export const NAMED_GUARD_ERRORS: ReadonlyMap<string, ErrorDefinition> = new Map([
  ['experiments_running_gated_check', INTELLIGENCE_EXPERIMENT_GATED],
  ['experiment_assignments_not_running', INTELLIGENCE_EXPERIMENT_NOT_RUNNING],
  ['analytics_facts_not_rebuilding', INTELLIGENCE_PROJECTION_NOT_REBUILDING],
  ['metric_values_not_rebuilding', INTELLIGENCE_PROJECTION_NOT_REBUILDING],
]);

/**
 * The unique constraints and guards whose violation is a conflict with an existing record, not an
 * internal fault (decision D-16): an id a retried create already holds, a projection key, a metric
 * definition or experiment version already taken, a watermark that would move backwards, and an
 * evaluation stage already recorded. A violation of any other constraint stays a rejected write.
 */
export const CONFLICT_CONSTRAINTS: ReadonlySet<string> = new Set([
  'event_projections_pkey',
  'event_projections_projection_key_key',
  'event_projections_watermark_backwards',
  'analytics_facts_pkey',
  'metric_definitions_pkey',
  'metric_definitions_version_key',
  'metric_definitions_version_gap',
  'metric_values_pkey',
  'experiments_pkey',
  'experiments_key_version_key',
  'experiment_assignments_pkey',
  'model_evaluations_pkey',
  'model_evaluations_stage_fixed',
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
 * A violation of a named guard becomes its own error (409); of one of the constraints a caller can
 * meet by writing a record that already exists, `INTELLIGENCE_WRITE_CONFLICT` (409); any other
 * constraint violation or refused statement (a guard trigger included) becomes
 * `INTELLIGENCE_WRITE_REJECTED` (500). The FIX-DATA-003 error stays as `cause`; availability and
 * serialization failures keep their own codes; anything else is returned unchanged.
 */
export function translateWriteFailure(error: unknown): unknown {
  if (isAppError(error) && REJECTED_WRITE_CODES.has(error.code)) {
    const constraint = constraintOf(error);
    const named = constraint === undefined ? undefined : NAMED_GUARD_ERRORS.get(constraint);
    if (named !== undefined) return new AppError(named, { cause: error });
    if (constraint !== undefined && CONFLICT_CONSTRAINTS.has(constraint)) {
      return new AppError(INTELLIGENCE_WRITE_CONFLICT, { cause: error });
    }
    return new AppError(INTELLIGENCE_WRITE_REJECTED, { cause: error });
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
 */
export async function saveVersioned(
  tx: Transaction,
  input: {
    readonly id: string;
    readonly updateSql: string;
    readonly updateParams: readonly QueryParam[];
    readonly currentVersionSql: string;
    readonly notFound: ErrorDefinition;
    /** An update that compares more than id and version: its refusal at the same version. */
    readonly notApplied?: ErrorDefinition;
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
  // an update comparing only id and version cannot be unapplied at the same version: a fault
  if (outcome.outcome === 'not-applied') {
    if (input.notApplied !== undefined) throw new AppError(input.notApplied);
    throw new Error('saveVersioned: the update was not applied');
  }
  return outcome.version;
}

/**
 * The rebuild precondition of a clear (invariant 6; decision D-5): the projection exists and is
 * `REBUILDING`, read under a share lock so it cannot leave that state before the delete commits.
 * The schema guard (`<table>_not_rebuilding`) repeats the rule for every row it deletes; this check
 * also refuses a clear that would delete nothing.
 */
export async function assertRebuilding(
  tx: Transaction,
  eventProjectionId: string,
  notFound: ErrorDefinition,
): Promise<void> {
  const row = (
    await tx.query<QueryRow & { readonly state: string }>(
      'SELECT state FROM intelligence.event_projections WHERE id = $1 FOR SHARE',
      [eventProjectionId],
    )
  ).rows[0];
  if (row === undefined) throw new AppError(notFound);
  if (row.state !== 'REBUILDING') throw new AppError(INTELLIGENCE_PROJECTION_NOT_REBUILDING);
}

/** The DELETE of each table the erasure path clears by source event (review M-1; decision D-15). */
const SOURCE_EVENT_DELETES = Object.freeze({
  analyticsFacts:
    'DELETE FROM intelligence.analytics_facts WHERE source_event_id = ANY($1::uuid[])',
  metricValueSources:
    'DELETE FROM intelligence.metric_value_sources WHERE source_event_id = ANY($1::uuid[])',
});

const ERASURE_ON = "SELECT set_config('intelligence.erasure_by_source_event', 'on', true)";
const ERASURE_OFF = "SELECT set_config('intelligence.erasure_by_source_event', 'off', true)";

/**
 * The erasure and withdrawal path by source event (review M-1). The schema's delete guards admit
 * these rows only while the transaction-local setting `intelligence.erasure_by_source_event` is
 * `on`; it is set for this one DELETE and turned off straight after, so any other delete in the
 * same transaction meets the guards as before. 1 to 1000 distinct lowercase uuids.
 */
export async function deleteBySourceEvents(
  tx: Transaction,
  operation: string,
  target: keyof typeof SOURCE_EVENT_DELETES,
  sourceEventIds: readonly string[],
): Promise<{ readonly deleted: number }> {
  assertTransaction(tx, operation);
  assertThat(
    Array.isArray(sourceEventIds) &&
      sourceEventIds.length >= 1 &&
      sourceEventIds.length <= 1000 &&
      sourceEventIds.every(isUuid) &&
      new Set(sourceEventIds).size === sourceEventIds.length,
    operation,
    'sourceEventIds',
    '1 to 1000 distinct lowercase uuids',
  );
  await tx.query(ERASURE_ON, []);
  const result = await write(tx, SOURCE_EVENT_DELETES[target], [[...sourceEventIds]]);
  await tx.query(ERASURE_OFF, []);
  return Object.freeze({ deleted: result.rowCount });
}
