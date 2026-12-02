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
  GROWTH_CAMPAIGN_NOT_FOUND,
  GROWTH_CAMPAIGN_VERSION_IMMUTABLE,
  GROWTH_WRITE_CONFLICT,
  GROWTH_WRITE_REJECTED,
} from '../../domain/errors/growth-errors.js';

/**
 * What the Growth repositories share (the `sql.ts` pattern of FIX-ENG-001 and FIX-ECO-001): the
 * `Transaction` check, the translation of a rejected write, the compare-and-set save and the bump
 * of the campaign version a child write or a run start is taken under. The repositories name only
 * `growth.*` tables, bind every value and log nothing.
 */

const REJECTED_WRITE_CODES: ReadonlySet<string> = new Set([
  DATABASE_CONSTRAINT_VIOLATION.code,
  DATABASE_STATEMENT_FAILED.code,
]);

/**
 * Invariant 4 (decisions D-6, D-26): the guards that refuse changing a campaign version a run
 * references. Their violation is `GROWTH_CAMPAIGN_VERSION_IMMUTABLE`.
 */
export const IMMUTABLE_VERSION_CONSTRAINTS: ReadonlySet<string> = new Set([
  'campaign_versions_run_started',
  'campaign_triggers_run_started',
  'eligibility_rules_run_started',
  'suppression_rules_run_started',
  // FIX-GROW-002 D-6 (G-GROW-003-3): a validated version is frozen as well
  'campaign_versions_validated',
  'campaign_triggers_validated',
  'eligibility_rules_validated',
  'suppression_rules_validated',
]);

/**
 * The unique constraints and guards whose violation is a conflict with an existing record, not an
 * internal fault (decision D-18): an id a retried create already holds, a version number, trigger
 * or rule code already on the version, a recipient already in the run, an attribution already
 * recorded, a lifecycle state already present, a run start or end already written, and a segment
 * added to an audience already in use. A violation of any other constraint stays a rejected write.
 */
export const CONFLICT_CONSTRAINTS: ReadonlySet<string> = new Set([
  'audience_definitions_pkey',
  'segments_pkey',
  'segments_definition_in_use',
  'campaigns_pkey',
  'campaign_versions_pkey',
  'campaign_versions_number_key',
  'campaign_triggers_pkey',
  'campaign_triggers_version_key',
  'eligibility_rules_pkey',
  'eligibility_rules_version_rule_key',
  'suppression_rules_pkey',
  'suppression_rules_version_rule_key',
  'campaign_runs_pkey',
  'campaign_runs_progress_fixed',
  'campaign_recipients_pkey',
  'campaign_recipients_run_user_key',
  'campaign_recipients_consent_fixed',
  'attributions_pkey',
  'attributions_event_key',
  'lifecycle_states_pkey',
  'lifecycle_states_user_key',
  // FIX-GROW-002 D-5: a validation or an approval already recorded
  'campaigns_decision_fixed',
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
 * A violation of an invariant-4 guard becomes `GROWTH_CAMPAIGN_VERSION_IMMUTABLE` (409); of one of
 * the constraints a caller can meet by writing a record that already exists,
 * `GROWTH_WRITE_CONFLICT` (409); any other constraint violation or refused statement (a guard
 * trigger included) becomes `GROWTH_WRITE_REJECTED` (500). The FIX-DATA-003 error stays as
 * `cause`; availability and serialization failures keep their own codes; anything else is returned
 * unchanged.
 */
export function translateWriteFailure(error: unknown): unknown {
  if (isAppError(error) && REJECTED_WRITE_CODES.has(error.code)) {
    const constraint = constraintOf(error);
    if (constraint !== undefined && IMMUTABLE_VERSION_CONSTRAINTS.has(constraint)) {
      return new AppError(GROWTH_CAMPAIGN_VERSION_IMMUTABLE, { cause: error });
    }
    if (constraint !== undefined && CONFLICT_CONSTRAINTS.has(constraint)) {
      return new AppError(GROWTH_WRITE_CONFLICT, { cause: error });
    }
    return new AppError(GROWTH_WRITE_REJECTED, { cause: error });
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
 * Compares and bumps the campaign version a child write or a run start is taken under (the
 * FIX-ENG-001 D-7 pattern): two commands that read the same version cannot both write. Returns the
 * new version.
 */
export function bumpCampaign(
  tx: Transaction,
  id: string,
  expectedVersion: number,
): Promise<number> {
  return saveVersioned(tx, {
    id,
    updateSql: `UPDATE growth.campaigns SET version = version + 1, updated_at = now()
      WHERE id = $1 AND version = $2 RETURNING version`,
    updateParams: [id, expectedVersion],
    currentVersionSql: 'SELECT version FROM growth.campaigns WHERE id = $1',
    notFound: GROWTH_CAMPAIGN_NOT_FOUND,
  });
}

/**
 * FIX-GROW-004 review finding 4: the keyset of a state page. Rows are ordered by their state-change
 * instant truncated to the millisecond (all a `Date` cursor holds) and their id, and the condition
 * admits only the rows past the cursor; both bind values are null for the first page.
 */
export const STATE_KEYSET_ORDER = "date_trunc('milliseconds', state_changed_at), id";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** The two bind values of a keyset (a `TypeError` for anything else than a keyset or nothing). */
export function stateKeysetParams(
  after: unknown,
  operation: string,
): readonly [Date | null, string | null] {
  if (after === undefined) return [null, null];
  if (
    !isRecord(after) ||
    !(after.stateChangedAt instanceof Date) ||
    !Number.isFinite(after.stateChangedAt.getTime()) ||
    typeof after.id !== 'string' ||
    !UUID.test(after.id)
  ) {
    throw new TypeError(`${operation}: after must be a state keyset`);
  }
  return [after.stateChangedAt, after.id];
}

/** The keyset condition over the bind positions of the instant and the id. */
export function stateKeysetCondition(at: number, id: number): string {
  const instant = `$${String(at)}::timestamptz`;
  return `(${instant} IS NULL OR (${STATE_KEYSET_ORDER}) > (${instant}, $${String(id)}::uuid))`;
}
