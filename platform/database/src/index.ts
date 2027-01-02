/**
 * @fixora/platform-database (FIX-DATA-001, FIX-DATA-002, FIX-DATA-003).
 *
 * The PostgreSQL system of record for the backend deployables: the `database` configuration
 * section (`DATABASE_URL`), the registry of the fourteen approved logical schemas, a handle that
 * provisions and verifies that baseline over a replaceable driver, and, since FIX-DATA-003, the
 * transaction foundation on that handle (`Database.transaction`, the `Transaction` handle, the
 * query parameter model with `jsonParam`, and the transaction errors). Server-only and
 * framework-neutral: it wires no bootstrap or endpoint and exposes no pool, client, connection,
 * driver, standalone query, repository or fake. FIX-DATA-002's migration runner and ledger are
 * reached through the package's `db:migrate` and `db:validate` scripts (`src/cli.ts`), never
 * through this entry point; only their error definitions are exported here. FIX-DEP-007 adds the
 * read-only migration gate `Database.awaitMigrations` and its errors `DATABASE_MIGRATION_PENDING` and
 * (FIX-DEP-008) `DATABASE_MIGRATION_AHEAD`.
 */
export { databaseSection } from './config.js';
export type { DatabaseConfig } from './config.js';
export { APPROVED_SCHEMAS, isApprovedSchema } from './schemas.js';
export type { ApprovedSchema, SchemaName } from './schemas.js';
export { createDatabase, isInsideTransaction } from './database.js';
export type { CreateDatabaseOptions, Database, TransactionOptions } from './database.js';
export {
  AFTER_OUTSIDE,
  DECISION_POOL_SETTINGS,
  LOCK_WAIT_MS,
  REQUEST_POOL_SETTINGS,
} from './pools.js';
export type { DatabasePoolSettings, LockWait } from './pools.js';
export { isWaitLimitFailure } from './transaction/normalize.js';
export type { SchemaVerification } from './verify.js';
export {
  DATABASE_ERRORS,
  DATABASE_PROVISIONING_FAILED,
  DATABASE_SCHEMA_MISSING,
  DATABASE_UNAVAILABLE,
} from './errors.js';
export {
  DATABASE_MIGRATION_AHEAD,
  DATABASE_MIGRATION_DRIFT,
  DATABASE_MIGRATION_FAILED,
  DATABASE_MIGRATION_INVALID,
  DATABASE_MIGRATION_LOCKED,
  DATABASE_MIGRATION_PENDING,
  MIGRATION_ERRORS,
} from './migrations/errors.js';
export type { AwaitMigrationsOptions } from './migrations/pending.js';
export type { QueryResult, QueryRow, Transaction } from './transaction/transaction.js';
export { jsonParam } from './transaction/params.js';
export type { JsonParam, JsonPrimitive, JsonValue, QueryParam } from './transaction/params.js';
export {
  DATABASE_COMMIT_UNKNOWN,
  DATABASE_CONSTRAINT_VIOLATION,
  DATABASE_SERIALIZATION_FAILURE,
  DATABASE_STATEMENT_FAILED,
  TRANSACTION_ERRORS,
} from './transaction/errors.js';
/*
 * The optimistic-concurrency standard (FIX-API-004): the `version` column convention, a versioned
 * update that can never overwrite newer state silently, and its three error definitions.
 */
export {
  CONCURRENCY_ERRORS,
  EXPECTED_VERSION_INVALID,
  EXPECTED_VERSION_REQUIRED,
  MAX_VERSION,
  VERSION_CONFLICT,
  readExpectedVersion,
  versionedUpdate,
  versionedUpdateProblems,
} from './concurrency.js';
export type { Statement, VersionedUpdateInput, VersionedUpdateOutcome } from './concurrency.js';
