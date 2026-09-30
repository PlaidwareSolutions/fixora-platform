/**
 * @fixora/platform-database (FIX-DATA-001).
 *
 * The PostgreSQL system of record for the backend deployables: the `database` configuration
 * section (`DATABASE_URL`), the registry of the fourteen approved logical schemas, and a handle
 * that provisions and verifies that baseline over a replaceable driver. Server-only and
 * framework-neutral: it wires no bootstrap, endpoint, migration runner or CLI, and exposes no
 * pool, client, query, transaction or repository API (FIX-DATA-002 and FIX-DATA-003 own those).
 */
export { databaseSection } from './config.js';
export type { DatabaseConfig } from './config.js';
export { APPROVED_SCHEMAS, isApprovedSchema } from './schemas.js';
export type { ApprovedSchema, SchemaName } from './schemas.js';
export { createDatabase } from './database.js';
export type { CreateDatabaseOptions, Database } from './database.js';
export type { SchemaVerification } from './verify.js';
export {
  DATABASE_ERRORS,
  DATABASE_PROVISIONING_FAILED,
  DATABASE_SCHEMA_MISSING,
  DATABASE_UNAVAILABLE,
} from './errors.js';
