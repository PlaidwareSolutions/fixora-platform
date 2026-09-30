import { AppError } from '@fixora/platform-errors';
import { type Logger, describeError } from '@fixora/platform-observability';

import type { Driver, DriverConnection } from './driver.js';
import { DATABASE_SCHEMA_MISSING, DATABASE_UNAVAILABLE } from './errors.js';
import { SCHEMA_NAMES, type SchemaName, isApprovedSchema } from './schemas.js';
import { elapsedMs, now } from './timing.js';

/** Which approved schemas exist in the connected database, in Data Architecture section 3 order. */
export interface SchemaVerification {
  /** True when all fourteen approved schemas are present. */
  readonly complete: boolean;
  readonly present: readonly SchemaName[];
  readonly missing: readonly SchemaName[];
}

/** Schemas the current role can see; the names are bound as a parameter, never interpolated. */
export const VERIFY_SQL =
  'SELECT schema_name FROM information_schema.schemata WHERE schema_name = ANY($1::text[])';

function unavailable(log: Logger, started: number, error: unknown): AppError {
  const failure = new AppError(DATABASE_UNAVAILABLE, { cause: error });
  log.error('database schema verification failed', {
    operation: 'database.verify',
    result: 'failed',
    duration_ms: elapsedMs(started),
    ...describeError(failure),
  });
  return failure;
}

/** Reports present and missing approved schemas. Never throws for a reachable database. */
export async function verifySchemas(driver: Driver, log: Logger): Promise<SchemaVerification> {
  const started = now();
  let connection: DriverConnection;
  try {
    connection = await driver.connect();
  } catch (error) {
    throw unavailable(log, started, error);
  }

  const found = new Set<string>();
  try {
    const result = await connection.query(VERIFY_SQL, [[...SCHEMA_NAMES]]);
    for (const row of result.rows) {
      const name = row.schema_name;
      if (isApprovedSchema(name)) found.add(name);
    }
    connection.release();
  } catch (error) {
    connection.release(true);
    throw unavailable(log, started, error);
  }

  const present = SCHEMA_NAMES.filter((name) => found.has(name));
  const missing = SCHEMA_NAMES.filter((name) => !found.has(name));
  const verification: SchemaVerification = Object.freeze({
    complete: missing.length === 0,
    present: Object.freeze(present),
    missing: Object.freeze(missing),
  });
  log.info('database schema verification finished', {
    operation: 'database.verify',
    result: verification.complete ? 'complete' : 'incomplete',
    duration_ms: elapsedMs(started),
    schemas_present: [...present],
    schemas_missing: [...missing],
  });
  return verification;
}

/** Verifies and throws `DATABASE_SCHEMA_MISSING` (naming the missing schemas) when incomplete. */
export async function assertSchemas(driver: Driver, log: Logger): Promise<void> {
  const verification = await verifySchemas(driver, log);
  if (verification.complete) return;
  const failure = new AppError(DATABASE_SCHEMA_MISSING, {
    details: { missing: [...verification.missing] },
  });
  log.error('database schema baseline is incomplete', {
    operation: 'database.verify',
    result: 'failed',
    ...describeError(failure),
  });
  throw failure;
}
