import { type DriverConnection, isDriverQueryError } from '../driver.js';
import { quoteIdentifier } from '../provision.js';

/**
 * The migration ledger `platform.schema_versions` (Initial Deployment Specification section 10
 * names it and places it; FIX-DATA-002 approved decision S-6 fixes the minimum columns). It
 * records successes only: a row is inserted in the same transaction as its migration, so a
 * failed migration leaves no row and no dirty state exists. Duration and the runtime identity of
 * the run belong to the structured log, not to this table. The ledger is runner infrastructure,
 * bootstrapped idempotently under the migration lock; it is not hidden inside a migration file.
 */
export const LEDGER_SCHEMA = 'platform';
export const LEDGER_TABLE = 'schema_versions';

const LEDGER = `${quoteIdentifier(LEDGER_SCHEMA)}.${quoteIdentifier(LEDGER_TABLE)}`;

/** The exact columns of the ledger, in order; nothing else is persisted (S-6). */
export const LEDGER_COLUMNS = Object.freeze(['version', 'name', 'checksum', 'applied_at'] as const);

/** Idempotent bootstrap, executed inside one transaction while the migration lock is held. */
export const LEDGER_BOOTSTRAP_SQL: readonly string[] = Object.freeze([
  `CREATE SCHEMA IF NOT EXISTS ${quoteIdentifier(LEDGER_SCHEMA)}`,
  `CREATE TABLE IF NOT EXISTS ${LEDGER} (` +
    'version integer PRIMARY KEY, ' +
    'name text NOT NULL, ' +
    'checksum text NOT NULL, ' +
    'applied_at timestamptz NOT NULL DEFAULT now())',
]);

/** Whether the ledger table exists; the name is a literal, never interpolated from input. */
export const LEDGER_EXISTS_SQL = `SELECT to_regclass('${LEDGER_SCHEMA}.${LEDGER_TABLE}') IS NOT NULL AS present`;

export const LEDGER_SELECT_SQL = `SELECT version, name, checksum FROM ${LEDGER} ORDER BY version`;

export const LEDGER_INSERT_SQL = `INSERT INTO ${LEDGER} (version, name, checksum) VALUES ($1, $2, $3)`;

export interface LedgerRow {
  readonly version: number;
  readonly name: string;
  readonly checksum: string;
}

export async function ledgerExists(connection: DriverConnection): Promise<boolean> {
  const result = await connection.query(LEDGER_EXISTS_SQL);
  return result.rows[0]?.present === true;
}

/**
 * The reply to a migration run's `COMMIT` was lost with the connection: applied or not, this session
 * can no longer tell. The runner turns it into `DATABASE_COMMIT_UNKNOWN`.
 */
export class CommitReplyLost extends Error {
  override readonly name = 'CommitReplyLost';
}

/** `COMMIT`; a connection-class failure is `CommitReplyLost`, any other rejection is unchanged. */
export async function commit(connection: DriverConnection): Promise<void> {
  try {
    await connection.query('COMMIT');
  } catch (error) {
    if (isDriverQueryError(error) && error.kind === 'connection') {
      throw new CommitReplyLost('the reply to COMMIT was lost', { cause: error });
    }
    throw error;
  }
}

export async function bootstrapLedger(connection: DriverConnection): Promise<void> {
  await connection.query('BEGIN');
  try {
    for (const statement of LEDGER_BOOTSTRAP_SQL) await connection.query(statement);
    await commit(connection);
  } catch (error) {
    if (error instanceof CommitReplyLost) throw error; // no session is left to roll back
    await connection.query('ROLLBACK');
    throw error;
  }
}

/** Reads every ledger row in version order; a malformed row is a programming error. */
export async function readLedger(connection: DriverConnection): Promise<readonly LedgerRow[]> {
  const result = await connection.query(LEDGER_SELECT_SQL);
  return Object.freeze(
    result.rows.map((row) => {
      const version = typeof row.version === 'string' ? Number(row.version) : row.version;
      if (
        typeof version !== 'number' ||
        !Number.isInteger(version) ||
        typeof row.name !== 'string' ||
        typeof row.checksum !== 'string'
      ) {
        throw new TypeError('the migration ledger returned a row of an unexpected shape');
      }
      return Object.freeze({ version, name: row.name, checksum: row.checksum });
    }),
  );
}

export async function recordApplied(connection: DriverConnection, row: LedgerRow): Promise<void> {
  await connection.query(LEDGER_INSERT_SQL, [row.version, row.name, row.checksum]);
}
