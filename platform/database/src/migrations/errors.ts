import { defineError } from '@fixora/platform-errors';

const OWNER = 'FIX-DATA-002';

/**
 * The migration errors this package owns (FIX-DATA-002 approved decision S-12, and since FIX-DEP-007
 * the gate's `DATABASE_MIGRATION_PENDING`). All five use the
 * `INTERNAL` category because the taxonomy has no infrastructure category (finding D6, extending
 * FIX-PLAT-003 R2; recorded, not resolved). Connection failures reuse `DATABASE_UNAVAILABLE` of
 * FIX-DATA-001 and configuration failures the `CONFIG_*` path of `@fixora/platform-config`.
 * `details` carries file names, versions and stable finding codes only: never SQL text, a
 * connection string, parameters or driver text.
 */

/** Static validation of the migration set found at least one finding; `details.findings` lists them. */
export const DATABASE_MIGRATION_INVALID = defineError({
  code: 'DATABASE_MIGRATION_INVALID',
  category: 'INTERNAL',
  status: 500,
  retryable: false,
  message: 'The migration set is invalid.',
  owner: OWNER,
});

/**
 * The repository and the ledger disagree: an applied migration's checksum differs from its file,
 * the ledger names a version the repository lacks, or the database is ahead of the repository.
 * Nothing was applied. `details.findings` lists the drift.
 */
export const DATABASE_MIGRATION_DRIFT = defineError({
  code: 'DATABASE_MIGRATION_DRIFT',
  category: 'INTERNAL',
  status: 500,
  retryable: false,
  message: 'The database and the migration set have drifted apart.',
  owner: OWNER,
});

/** Another session holds the migration lock; nothing was changed. Rerunning later may succeed. */
export const DATABASE_MIGRATION_LOCKED = defineError({
  code: 'DATABASE_MIGRATION_LOCKED',
  category: 'INTERNAL',
  status: 503,
  retryable: true,
  message: 'Another migration run holds the migration lock.',
  owner: OWNER,
});

/**
 * One migration's transaction failed and was rolled back, or the ledger bootstrap failed; the
 * database holds no trace of it. Migrations committed earlier in the same run stand.
 * `details.version` and `details.name` identify the migration.
 */
export const DATABASE_MIGRATION_FAILED = defineError({
  code: 'DATABASE_MIGRATION_FAILED',
  category: 'INTERNAL',
  status: 500,
  retryable: false,
  message: 'A database migration failed and was rolled back.',
  owner: OWNER,
});

/**
 * The migration gate (FIX-DEP-007, decision D4): the ledger does not yet hold every migration
 * bundled with this build, after the gate's wait or because the stop signal ended it. Nothing was
 * started and nothing was changed; the release step (`db:migrate`) applies them, and a restart may
 * succeed. `details.pending_versions` lists the pending versions (`0005` style) and nothing else.
 */
export const DATABASE_MIGRATION_PENDING = defineError({
  code: 'DATABASE_MIGRATION_PENDING',
  category: 'INTERNAL',
  status: 503,
  retryable: true,
  message: 'The database does not yet hold every migration this build needs.',
  owner: 'FIX-DEP-007',
});

/**
 * The migration gate in Production (FIX-DEP-008, decision D-3; OD-W11-23 A, finding M5): the ledger
 * holds a version this build does not carry, so the build is older than the database. Nothing was
 * started and nothing was changed; a rollback across a migration is a roll-forward, never the older
 * build. `details.ahead_versions` lists the extra versions (`0005` style) and nothing else.
 */
export const DATABASE_MIGRATION_AHEAD = defineError({
  code: 'DATABASE_MIGRATION_AHEAD',
  category: 'INTERNAL',
  status: 503,
  retryable: false,
  message: 'The database holds migrations this build does not carry.',
  owner: 'FIX-DEP-008',
});

/** Every migration error definition, for a bootstrap's or tool's catalog composition. */
export const MIGRATION_ERRORS = Object.freeze([
  DATABASE_MIGRATION_INVALID,
  DATABASE_MIGRATION_DRIFT,
  DATABASE_MIGRATION_LOCKED,
  DATABASE_MIGRATION_FAILED,
  DATABASE_MIGRATION_PENDING,
  DATABASE_MIGRATION_AHEAD,
] as const);
