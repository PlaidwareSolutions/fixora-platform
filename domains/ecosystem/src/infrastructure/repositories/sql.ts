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
  ECOSYSTEM_INTEGRATION_NOT_FOUND,
  ECOSYSTEM_WRITE_CONFLICT,
  ECOSYSTEM_WRITE_REJECTED,
} from '../../domain/errors/ecosystem-errors.js';

/**
 * What the Ecosystem repositories share (the `sql.ts` pattern of FIX-ENG-001 and FIX-SVC-001): the
 * `Transaction` check, the translation of a rejected write, the compare-and-set save and the bump
 * of the integration version a child write is taken under. The repositories name only
 * `ecosystem.*` tables, bind every value and log nothing.
 */

const REJECTED_WRITE_CODES: ReadonlySet<string> = new Set([
  DATABASE_CONSTRAINT_VIOLATION.code,
  DATABASE_STATEMENT_FAILED.code,
]);

/**
 * The unique constraints and guards whose violation is a conflict with an existing record, not an
 * internal fault (decision D-18): an id a retried create already holds, a partner key or a variable
 * name already used, a current entitlement already granted for the key, an external id already
 * mapped for its source, a delivery already created for the event and endpoint, a feed already
 * checkpointed, a retirement or a revocation already written, and a sync that is not later. A
 * violation of any other constraint stays a rejected write.
 */
export const CONFLICT_CONSTRAINTS: ReadonlySet<string> = new Set([
  'partners_pkey',
  'partners_partner_key_key',
  'partner_organizations_pkey',
  'integrations_pkey',
  'webhook_endpoints_pkey',
  'webhook_endpoints_retired_fixed',
  'integration_credential_refs_pkey',
  'integration_credential_refs_variable_name_key',
  'integration_credential_refs_retired_fixed',
  'partner_entitlements_pkey',
  'partner_entitlements_current_key',
  'partner_entitlements_revoked_fixed',
  'webhook_deliveries_pkey',
  'webhook_deliveries_event_key',
  'external_identifiers_pkey',
  'external_identifiers_source_key',
  'external_identifiers_sync_order',
  'external_catalog_refs_pkey',
  'external_catalog_refs_source_key',
  'external_catalog_refs_sync_order',
  'sync_checkpoints_pkey',
  'sync_checkpoints_feed_key',
  'sync_checkpoints_sync_order',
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

const UUID_TEXT = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** A keyset page request (FIX-ECO-002 list queries): a limit from 1 to 100 and an optional uuid cursor. */
export function assertListPage(
  page: unknown,
  operation: string,
): asserts page is {
  readonly limit: number;
  readonly after?: string;
  readonly partnerId?: string;
} {
  if (!isRecord(page)) throw new TypeError(`${operation}: page must be an object`);
  const { limit, after } = page;
  if (typeof limit !== 'number' || !Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
    throw new TypeError(`${operation}: limit must be an integer from 1 to 100`);
  }
  if (after !== undefined && (typeof after !== 'string' || !UUID_TEXT.test(after))) {
    throw new TypeError(`${operation}: after must be a lowercase uuid when present`);
  }
}

/**
 * The keyset clause after the row `after` of `table` (ordered by `created_at, id`), with its
 * parameter appended to `params`; `undefined` when no such row exists (the caller's unknown cursor).
 * `table` is one of this package's own literal table names, never input.
 */
export async function keysetAfter(
  tx: Transaction,
  table: 'ecosystem.partners' | 'ecosystem.integrations',
  after: string,
  params: (string | number)[],
): Promise<string | undefined> {
  const found = await tx.query(`SELECT 1 FROM ${table} WHERE id = $1`, [after]);
  if (found.rows.length === 0) return undefined;
  params.push(after);
  const at = `$${String(params.length)}`;
  return `(created_at, id) > ((SELECT created_at FROM ${table} WHERE id = ${at}::uuid), ${at}::uuid)`;
}

export function assertTransaction(tx: unknown, operation: string): asserts tx is Transaction {
  if (!isRecord(tx) || typeof tx.query !== 'function') {
    throw new TypeError(`${operation}: tx must be a Transaction`);
  }
}

/**
 * A violation of one of the constraints a caller can meet by writing a record that already exists
 * becomes `ECOSYSTEM_WRITE_CONFLICT` (409); any other constraint violation or refused statement (a
 * guard trigger included) becomes `ECOSYSTEM_WRITE_REJECTED` (500). The FIX-DATA-003 error stays as
 * `cause`; availability and serialization failures keep their own codes; anything else is returned
 * unchanged.
 */
export function translateWriteFailure(error: unknown): unknown {
  if (isAppError(error) && REJECTED_WRITE_CODES.has(error.code)) {
    const constraint = constraintOf(error);
    if (constraint !== undefined && CONFLICT_CONSTRAINTS.has(constraint)) {
      return new AppError(ECOSYSTEM_WRITE_CONFLICT, { cause: error });
    }
    return new AppError(ECOSYSTEM_WRITE_REJECTED, { cause: error });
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
 * Compares and bumps the integration version a child write is taken under (the FIX-ENG-001 D-7
 * pattern): two commands that read the same version cannot both write. Returns the new version.
 */
export function bumpIntegration(
  tx: Transaction,
  id: string,
  expectedVersion: number,
): Promise<number> {
  return saveVersioned(tx, {
    id,
    updateSql: `UPDATE ecosystem.integrations SET version = version + 1, updated_at = now()
      WHERE id = $1 AND version = $2 RETURNING version`,
    updateParams: [id, expectedVersion],
    currentVersionSql: 'SELECT version FROM ecosystem.integrations WHERE id = $1',
    notFound: ECOSYSTEM_INTEGRATION_NOT_FOUND,
  });
}
