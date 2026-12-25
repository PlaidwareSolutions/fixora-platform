import { AppError } from '@fixora/platform-errors';
import { type Logger, describeError } from '@fixora/platform-observability';

import type { Driver, DriverConnection } from '../driver.js';
import { DATABASE_UNAVAILABLE } from '../errors.js';
import { elapsedMs, now } from '../timing.js';
import { DATABASE_COMMIT_UNKNOWN } from '../transaction/errors.js';
import {
  DATABASE_MIGRATION_DRIFT,
  DATABASE_MIGRATION_FAILED,
  DATABASE_MIGRATION_INVALID,
  DATABASE_MIGRATION_LOCKED,
} from './errors.js';
import type { MigrationFile } from './files.js';
import { type MigrationFinding, finding, findingToJson, formatVersion } from './findings.js';
import {
  CommitReplyLost,
  type LedgerRow,
  bootstrapLedger,
  commit,
  ledgerExists,
  readLedger,
  recordApplied,
} from './ledger.js';
import { LOCK_SQL, UNLOCK_SQL, advisoryLockKeys } from './lock.js';
import { validateMigrationSet } from './validate.js';

/**
 * The migration run behind `pnpm db:migrate` (FIX-DATA-002 approved decisions S-7 to S-10):
 * static validation, one dedicated connection, the advisory lock, the ledger, drift detection,
 * then either the plan (`--plan`, non-mutating) or the application of every pending migration in
 * its own transaction together with its ledger row. Every failure is an `AppError` of this
 * package with the driver error on `cause` only; nothing here retries, waits or times out. A
 * `COMMIT` whose reply was lost is `DATABASE_COMMIT_UNKNOWN`, never reported as rolled back
 * (G-DATA-002-1): `--plan` reads the ledger and says which it was.
 * Not exported from the package: the CLI is the surface (S-18).
 */
export type MigrationRunMode = 'apply' | 'plan';

export interface MigrationSummary {
  readonly version: number;
  readonly name: string;
  readonly checksum: string;
}

export interface AppliedMigration extends MigrationSummary {
  readonly duration_ms: number;
}

export interface MigrationRunResult {
  readonly mode: MigrationRunMode;
  /** The highest ledger version after the run; 0 when the ledger is empty or absent. */
  readonly ledger_version: number;
  /** Migrations this run applied, in order (always empty for `plan`). */
  readonly applied: readonly AppliedMigration[];
  /** Migrations still pending after the run: every pending one for `plan`, none after `apply`. */
  readonly pending: readonly MigrationSummary[];
  readonly duration_ms: number;
}

export interface RunMigrationsOptions {
  readonly driver: Driver;
  /** A logger already bound with `component: platform-database`. */
  readonly log: Logger;
  readonly mode: MigrationRunMode;
  /** The migrations directory; the package's own by default. */
  readonly directory?: string | undefined;
}

const OUTCOME_UNKNOWN =
  'database migration outcome unknown: the reply to COMMIT was lost; run pnpm db:migrate -- --plan before anything else';

const summaryOf = (file: MigrationFile): MigrationSummary =>
  Object.freeze({ version: file.version, name: file.name, checksum: file.checksum });

/** Compares the ledger with the files: every disagreement is a drift finding (S-9). */
export function driftFindings(
  files: readonly MigrationFile[],
  ledger: readonly LedgerRow[],
): readonly MigrationFinding[] {
  const findings: MigrationFinding[] = [];
  const byVersion = new Map(files.map((file) => [file.version, file]));
  const maxFile = files.reduce((max, file) => Math.max(max, file.version), 0);
  const maxApplied = ledger.reduce((max, row) => Math.max(max, row.version), 0);
  for (const row of ledger) {
    const file = byVersion.get(row.version);
    const label = formatVersion(row.version);
    if (file === undefined) {
      findings.push(
        row.version > maxFile
          ? finding(
              'MIGRATION_DATABASE_AHEAD',
              null,
              `the ledger records version ${label} (${row.name}) above the repository's highest version ${formatVersion(maxFile)}; the repository is behind the database`,
            )
          : finding(
              'MIGRATION_APPLIED_UNKNOWN',
              null,
              `the ledger records version ${label} (${row.name}) but no migration file carries it`,
            ),
      );
      continue;
    }
    if (file.checksum !== row.checksum) {
      findings.push(
        finding(
          'MIGRATION_CHECKSUM_MISMATCH',
          file.fileName,
          `applied migration ${label} was modified after it was applied; applied migrations are immutable`,
        ),
      );
    }
  }
  const applied = new Set(ledger.map((row) => row.version));
  for (const file of files) {
    if (file.version <= maxApplied && !applied.has(file.version)) {
      findings.push(
        finding(
          'MIGRATION_LEDGER_GAP',
          file.fileName,
          `version ${formatVersion(file.version)} is below the ledger's highest version ${formatVersion(maxApplied)} but has no ledger row`,
        ),
      );
    }
  }
  return Object.freeze(findings);
}

async function acquireLock(connection: DriverConnection): Promise<boolean> {
  const [k1, k2] = advisoryLockKeys();
  const result = await connection.query(LOCK_SQL, [k1, k2]);
  return result.rows[0]?.locked === true;
}

async function releaseLock(connection: DriverConnection): Promise<boolean> {
  const [k1, k2] = advisoryLockKeys();
  const result = await connection.query(UNLOCK_SQL, [k1, k2]);
  return result.rows[0]?.unlocked === true;
}

export async function runMigrations(options: RunMigrationsOptions): Promise<MigrationRunResult> {
  const { driver, log, mode } = options;
  const started = now();

  const set = await validateMigrationSet(options.directory);
  if (!set.ok) {
    const failure = new AppError(DATABASE_MIGRATION_INVALID, {
      details: { findings: set.findings.map(findingToJson) },
    });
    log.error('database migration set invalid', {
      operation: 'database.migrate.validate',
      result: 'failed',
      migration_count: set.migrations.length,
      finding_count: set.findings.length,
      ...describeError(failure),
    });
    throw failure;
  }
  log.debug('database migration set validated', {
    operation: 'database.migrate.validate',
    result: 'ok',
    migration_count: set.migrations.length,
  });

  let connection: DriverConnection;
  try {
    connection = await driver.connect();
  } catch (error) {
    const failure = new AppError(DATABASE_UNAVAILABLE, { cause: error });
    log.error('database migrations not run: connection failed', {
      operation: 'database.migrate.run',
      result: 'failed',
      duration_ms: elapsedMs(started),
      ...describeError(failure),
    });
    throw failure;
  }

  let locked = false;
  let discard = false;
  try {
    try {
      locked = await acquireLock(connection);
    } catch (error) {
      discard = true;
      throw unavailable(log, started, error, 'database migrations not run: lock query failed');
    }
    if (!locked) {
      const failure = new AppError(DATABASE_MIGRATION_LOCKED);
      log.error('database migration lock held by another session', {
        operation: 'database.migrate.lock',
        result: 'locked',
        duration_ms: elapsedMs(started),
        ...describeError(failure),
      });
      throw failure;
    }
    log.debug('database migration lock acquired', {
      operation: 'database.migrate.lock',
      result: 'ok',
    });

    let present: boolean;
    try {
      present = await ledgerExists(connection);
    } catch (error) {
      discard = true;
      throw unavailable(log, started, error, 'database migrations not run: ledger check failed');
    }
    if (!present && mode === 'apply') {
      try {
        await bootstrapLedger(connection);
      } catch (error) {
        if (error instanceof CommitReplyLost) {
          discard = true;
          const unknown = new AppError(DATABASE_COMMIT_UNKNOWN, {
            cause: error,
            details: { phase: 'ledger-bootstrap' },
          });
          log.error(OUTCOME_UNKNOWN, {
            operation: 'database.migrate.run',
            result: 'commit-unknown',
            duration_ms: elapsedMs(started),
            ...describeError(unknown),
          });
          throw unknown;
        }
        const failure = new AppError(DATABASE_MIGRATION_FAILED, {
          cause: error,
          details: { phase: 'ledger-bootstrap' },
        });
        log.error('database migration ledger bootstrap failed and was rolled back', {
          operation: 'database.migrate.run',
          result: 'failed',
          duration_ms: elapsedMs(started),
          ...describeError(failure),
        });
        throw failure;
      }
      present = true;
    }

    let ledger: readonly LedgerRow[] = [];
    if (present) {
      try {
        ledger = await readLedger(connection);
      } catch (error) {
        discard = true;
        throw unavailable(log, started, error, 'database migrations not run: ledger read failed');
      }
    }

    const drift = driftFindings(set.migrations, ledger);
    if (drift.length > 0) {
      const failure = new AppError(DATABASE_MIGRATION_DRIFT, {
        details: { findings: drift.map(findingToJson) },
      });
      log.error('database migration drift detected; nothing applied', {
        operation: 'database.migrate.run',
        result: 'failed',
        ledger_version: ledger.reduce((max, row) => Math.max(max, row.version), 0),
        finding_count: drift.length,
        duration_ms: elapsedMs(started),
        ...describeError(failure),
      });
      throw failure;
    }

    const maxApplied = ledger.reduce((max, row) => Math.max(max, row.version), 0);
    const pending = set.migrations.filter((file) => file.version > maxApplied);

    if (mode === 'plan') {
      const result: MigrationRunResult = Object.freeze({
        mode,
        ledger_version: maxApplied,
        applied: Object.freeze([]),
        pending: Object.freeze(pending.map(summaryOf)),
        duration_ms: elapsedMs(started),
      });
      log.info('database migration plan', {
        operation: 'database.migrate.plan',
        result: pending.length === 0 ? 'up-to-date' : 'pending',
        ledger_present: present,
        ledger_version: maxApplied,
        pending_count: pending.length,
        pending_versions: pending.map((file) => formatVersion(file.version)),
        duration_ms: result.duration_ms,
      });
      return result;
    }

    const applied: AppliedMigration[] = [];
    for (const file of pending) {
      const migrationStarted = now();
      await connection.query('BEGIN');
      try {
        await connection.query(file.content);
        await recordApplied(connection, summaryOf(file));
        await commit(connection);
      } catch (error) {
        const facts = {
          operation: 'database.migrate.apply',
          migration_version: formatVersion(file.version),
          migration_name: file.name,
          checksum: file.checksum,
          duration_ms: elapsedMs(migrationStarted),
          applied_count: applied.length,
          applied_versions: applied.map((item) => formatVersion(item.version)),
        };
        if (error instanceof CommitReplyLost) {
          discard = true;
          const unknown = new AppError(DATABASE_COMMIT_UNKNOWN, {
            cause: error,
            details: { version: file.version, name: file.name },
          });
          log.error(OUTCOME_UNKNOWN, {
            ...facts,
            result: 'commit-unknown',
            ...describeError(unknown),
          });
          throw unknown;
        }
        try {
          await connection.query('ROLLBACK');
        } catch {
          discard = true;
        }
        const failure = new AppError(DATABASE_MIGRATION_FAILED, {
          cause: error,
          details: { version: file.version, name: file.name },
        });
        log.error('database migration failed and was rolled back', {
          ...facts,
          result: 'failed',
          ...describeError(failure),
        });
        throw failure;
      }
      const item: AppliedMigration = Object.freeze({
        ...summaryOf(file),
        duration_ms: elapsedMs(migrationStarted),
      });
      applied.push(item);
      log.info('database migration applied', {
        operation: 'database.migrate.apply',
        result: 'ok',
        migration_version: formatVersion(file.version),
        migration_name: file.name,
        checksum: file.checksum,
        duration_ms: item.duration_ms,
      });
    }

    const ledgerVersion = applied.reduce((max, item) => Math.max(max, item.version), maxApplied);
    const result: MigrationRunResult = Object.freeze({
      mode,
      ledger_version: ledgerVersion,
      applied: Object.freeze(applied),
      pending: Object.freeze([]),
      duration_ms: elapsedMs(started),
    });
    log.info(
      applied.length === 0 ? 'database migrations up to date' : 'database migrations applied',
      {
        operation: 'database.migrate.run',
        result: applied.length === 0 ? 'no-op' : 'ok',
        ledger_version: ledgerVersion,
        applied_count: applied.length,
        pending_count: pending.length,
        applied_versions: applied.map((item) => formatVersion(item.version)),
        duration_ms: result.duration_ms,
      },
    );
    return result;
  } finally {
    if (locked) {
      try {
        if (!(await releaseLock(connection))) discard = true;
      } catch {
        discard = true;
      }
      if (discard) {
        log.warn('database migration lock release could not be confirmed; connection discarded', {
          operation: 'database.migrate.lock',
          result: 'discarded',
        });
      } else {
        log.debug('database migration lock released', {
          operation: 'database.migrate.lock',
          result: 'released',
        });
      }
    }
    connection.release(discard);
  }
}

function unavailable(log: Logger, started: number, error: unknown, message: string): AppError {
  const failure = new AppError(DATABASE_UNAVAILABLE, { cause: error });
  log.error(message, {
    operation: 'database.migrate.run',
    result: 'failed',
    duration_ms: elapsedMs(started),
    ...describeError(failure),
  });
  return failure;
}
