import { AppError } from '@fixora/platform-errors';
import { type Logger, describeError } from '@fixora/platform-observability';

import type { Driver, DriverConnection } from './driver.js';
import { DATABASE_PROVISIONING_FAILED, DATABASE_UNAVAILABLE } from './errors.js';
import { SCHEMA_NAMES } from './schemas.js';
import { elapsedMs, now } from './timing.js';

const OPERATION = 'database.provision';

/** Approved schema names are lower-case identifiers; anything else is a programming error. */
const IDENTIFIER = /^[a-z_][a-z0-9_]*$/;

export function quoteIdentifier(name: string): string {
  if (!IDENTIFIER.test(name)) throw new TypeError(`"${name}" is not a plain SQL identifier`);
  return `"${name}"`;
}

/**
 * The schema baseline: one `CREATE SCHEMA IF NOT EXISTS` per approved schema, in the order of
 * Data Architecture section 3. Nothing else: no table, index, extension, role, grant, trigger,
 * function or policy (FIX-DATA-001 S-7). Idempotent by construction.
 */
export function provisioningStatements(): readonly string[] {
  return Object.freeze(
    SCHEMA_NAMES.map((name) => `CREATE SCHEMA IF NOT EXISTS ${quoteIdentifier(name)}`),
  );
}

/**
 * Applies the baseline in one transaction: a fresh database ends with all fourteen schemas or is
 * left unchanged. A failed connection is `DATABASE_UNAVAILABLE`; a failure inside the transaction
 * rolls back and is `DATABASE_PROVISIONING_FAILED`. The driver error stays on `cause` only.
 */
export async function provisionSchemas(driver: Driver, log: Logger): Promise<void> {
  const started = now();
  let connection: DriverConnection;
  try {
    connection = await driver.connect();
  } catch (error) {
    const failure = new AppError(DATABASE_UNAVAILABLE, { cause: error });
    log.error('database schema baseline not applied: connection failed', {
      operation: OPERATION,
      result: 'failed',
      duration_ms: elapsedMs(started),
      ...describeError(failure),
    });
    throw failure;
  }

  const statements = provisioningStatements();
  try {
    await connection.query('BEGIN');
    for (const statement of statements) await connection.query(statement);
    await connection.query('COMMIT');
    connection.release();
  } catch (error) {
    try {
      await connection.query('ROLLBACK');
      connection.release();
    } catch {
      connection.release(true);
    }
    const failure = new AppError(DATABASE_PROVISIONING_FAILED, { cause: error });
    log.error('database schema baseline failed and was rolled back', {
      operation: OPERATION,
      result: 'failed',
      duration_ms: elapsedMs(started),
      ...describeError(failure),
    });
    throw failure;
  }

  log.info('database schema baseline applied', {
    operation: OPERATION,
    result: 'ok',
    duration_ms: elapsedMs(started),
    schema_count: statements.length,
    schemas: [...SCHEMA_NAMES],
  });
}
