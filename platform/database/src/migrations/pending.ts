import { AppError } from '@fixora/platform-errors';
import { type Logger, describeError } from '@fixora/platform-observability';

import type { Driver, DriverConnection } from '../driver.js';
import { DATABASE_UNAVAILABLE } from '../errors.js';
import { elapsedMs, now as performanceNow } from '../timing.js';
import {
  DATABASE_MIGRATION_AHEAD,
  DATABASE_MIGRATION_INVALID,
  DATABASE_MIGRATION_PENDING,
} from './errors.js';
import { defaultMigrationsDirectory, readMigrationDirectory } from './files.js';
import { findingToJson, formatVersion } from './findings.js';
import { type LedgerRow, ledgerExists, readLedger } from './ledger.js';

/**
 * The migration gate (FIX-DEP-007, decision D4): a read-only check that the migration ledger
 * `platform.schema_versions` holds every migration bundled with this build, so a process never
 * starts against a database its code is ahead of. It takes no lock and writes nothing: it reads
 * the ledger (a missing ledger counts as every bundled version pending) and the migration files
 * shipped in the package (`migrations/`, part of the package `files`). While any bundled version
 * is pending it re-reads the ledger at a fixed interval until `waitMs` has passed, then rejects
 * with `DATABASE_MIGRATION_PENDING`; aborting `signal` ends the wait at once with the same error
 * and no further read. A ledger ahead of the build (an older build after a migration) passes with
 * one warning naming the extra versions: that tolerance holds for Development and Staging; with
 * `refuseAhead` (Production, FIX-DEP-008 D-3, OD-W11-23 A, finding M5) it rejects at once with
 * `DATABASE_MIGRATION_AHEAD` instead, so an older build never starts there. Checksum drift stays the runner's
 * (`DATABASE_MIGRATION_DRIFT`). One line `database migrations current` names the ledger's and the
 * build's highest versions when the gate passes; the Staging smoke check reads it (D5 check 6).
 * Internal to the package: the bootstraps reach it as `Database.awaitMigrations`.
 */
export interface AwaitMigrationsOptions {
  /** How long to keep re-reading while a bundled migration is pending, in ms; `0` reads once. */
  readonly waitMs: number;
  /** The pause between two reads while waiting, in ms; `DEFAULT_GATE_INTERVAL_MS` by default. */
  readonly intervalMs?: number;
  /** Aborting it ends the wait at once with `DATABASE_MIGRATION_PENDING`. */
  readonly signal?: AbortSignal;
  /**
   * FIX-DEP-008 D-3: reject a ledger ahead of the build with `DATABASE_MIGRATION_AHEAD` instead of
   * warning. The bootstraps set it in Production only; `false` by default.
   */
  readonly refuseAhead?: boolean;
}

/** The engineering default between two ledger reads (D4: 5 s). */
export const DEFAULT_GATE_INTERVAL_MS = 5_000;

/** The test seams: the migrations directory, the clock and the pause. */
export interface MigrationGateSeams {
  readonly directory?: string;
  /** Monotonic milliseconds. */
  readonly now?: () => number;
  /** Resolves after `ms`, or as soon as `signal` aborts. */
  readonly sleep?: (ms: number, signal: AbortSignal | undefined) => Promise<void>;
}

function defaultSleep(ms: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted === true) {
      resolve();
      return;
    }
    const done = (): void => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener('abort', done, { once: true });
  });
}

function checkOptions(input: AwaitMigrationsOptions): {
  waitMs: number;
  intervalMs: number;
  refuseAhead: boolean;
} {
  const candidate: unknown = input; // a caller outside TypeScript may pass anything
  if (typeof candidate !== 'object' || candidate === null) {
    throw new TypeError('awaitMigrations needs an options object');
  }
  const options = candidate as AwaitMigrationsOptions;
  const { waitMs } = options;
  const intervalMs = options.intervalMs ?? DEFAULT_GATE_INTERVAL_MS;
  if (!Number.isSafeInteger(waitMs) || waitMs < 0) {
    throw new TypeError('awaitMigrations: waitMs must be a non-negative integer of milliseconds');
  }
  if (!Number.isSafeInteger(intervalMs) || intervalMs < 1) {
    throw new TypeError('awaitMigrations: intervalMs must be a positive integer of milliseconds');
  }
  const signal: unknown = options.signal;
  if (signal !== undefined && !(signal instanceof AbortSignal)) {
    throw new TypeError('awaitMigrations: signal must be an AbortSignal');
  }
  const refuseAhead: unknown = options.refuseAhead ?? false;
  if (typeof refuseAhead !== 'boolean') {
    throw new TypeError('awaitMigrations: refuseAhead must be a boolean');
  }
  return { waitMs, intervalMs, refuseAhead };
}

const highest = (versions: readonly number[]): number =>
  versions.reduce((max, version) => Math.max(max, version), 0);

async function readApplied(
  driver: Driver,
  log: Logger,
  started: number,
): Promise<readonly number[]> {
  let connection: DriverConnection;
  try {
    connection = await driver.connect();
  } catch (error) {
    throw unavailable(log, started, error);
  }
  let rows: readonly LedgerRow[] = [];
  try {
    if (await ledgerExists(connection)) rows = await readLedger(connection);
    connection.release();
  } catch (error) {
    connection.release(true);
    throw unavailable(log, started, error);
  }
  return rows.map((row) => row.version);
}

function unavailable(log: Logger, started: number, error: unknown): AppError {
  const failure = new AppError(DATABASE_UNAVAILABLE, { cause: error });
  log.error('database migration gate failed: the ledger could not be read', {
    operation: 'database.migrate.gate',
    result: 'failed',
    duration_ms: elapsedMs(started),
    ...describeError(failure),
  });
  return failure;
}

/** Resolves once the ledger holds every bundled migration; see the module comment. */
export async function awaitMigrations(
  driver: Driver,
  log: Logger,
  options: AwaitMigrationsOptions,
  seams: MigrationGateSeams = {},
): Promise<void> {
  const { waitMs, intervalMs, refuseAhead } = checkOptions(options);
  const { signal } = options;
  // a function, not a narrowed property read: the signal can abort during any await below
  const isAborted = (): boolean => signal?.aborted === true;
  const clock = seams.now ?? performanceNow;
  const sleep = seams.sleep ?? defaultSleep;
  const started = performanceNow();
  const begun = clock();

  const listing = await readMigrationDirectory(seams.directory ?? defaultMigrationsDirectory());
  if (listing.findings.length > 0) {
    const failure = new AppError(DATABASE_MIGRATION_INVALID, {
      details: { findings: listing.findings.map(findingToJson) },
    });
    log.error('database migration gate failed: the bundled migration set cannot be read', {
      operation: 'database.migrate.gate',
      result: 'failed',
      ...describeError(failure),
    });
    throw failure;
  }
  const bundled = listing.files.map((file) => file.version);
  const bundledVersion = highest(bundled);

  const refuse = (
    result: 'aborted' | 'pending' | 'timed-out',
    pending: readonly number[],
    ledgerVersion: number,
  ): AppError => {
    const pendingVersions = pending.map(formatVersion);
    const failure = new AppError(DATABASE_MIGRATION_PENDING, {
      details: { pending_versions: pendingVersions },
    });
    log.error('database migrations pending; not starting', {
      operation: 'database.migrate.gate',
      result,
      ledger_version: formatVersion(ledgerVersion),
      bundled_version: formatVersion(bundledVersion),
      pending_versions: pendingVersions,
      wait_ms: waitMs,
      waited_ms: Math.max(0, Math.round(clock() - begun)),
      ...describeError(failure),
    });
    return failure;
  };

  let announced = false;
  for (;;) {
    const applied = await readApplied(driver, log, started);
    const ledger = new Set(applied);
    const pending = bundled.filter((version) => !ledger.has(version));
    const ledgerVersion = highest(applied);
    const waited = Math.max(0, Math.round(clock() - begun));
    if (pending.length === 0) {
      const known = new Set(bundled);
      const ahead = applied.filter((version) => !known.has(version)).sort((a, b) => a - b);
      if (ahead.length > 0 && refuseAhead) {
        const aheadVersions = ahead.map(formatVersion);
        const failure = new AppError(DATABASE_MIGRATION_AHEAD, {
          details: { ahead_versions: aheadVersions },
        });
        log.error('database ledger is ahead of this build; not starting', {
          operation: 'database.migrate.gate',
          result: 'ahead-refused',
          ledger_version: formatVersion(ledgerVersion),
          bundled_version: formatVersion(bundledVersion),
          ahead_versions: aheadVersions,
          ...describeError(failure),
        });
        throw failure;
      }
      if (ahead.length > 0) {
        log.warn('database ledger is ahead of this build; continuing', {
          operation: 'database.migrate.gate',
          result: 'ahead',
          ledger_version: formatVersion(ledgerVersion),
          bundled_version: formatVersion(bundledVersion),
          ahead_versions: ahead.map(formatVersion),
        });
      }
      log.info('database migrations current', {
        operation: 'database.migrate.gate',
        result: 'current',
        ledger_version: formatVersion(ledgerVersion),
        bundled_version: formatVersion(bundledVersion),
        waited_ms: waited,
        duration_ms: elapsedMs(started),
      });
      return;
    }
    if (isAborted()) throw refuse('aborted', pending, ledgerVersion);
    if (waited >= waitMs)
      throw refuse(waitMs === 0 ? 'pending' : 'timed-out', pending, ledgerVersion);
    if (!announced) {
      announced = true;
      log.info('database migrations pending; waiting for the release step', {
        operation: 'database.migrate.gate',
        result: 'waiting',
        ledger_version: formatVersion(ledgerVersion),
        bundled_version: formatVersion(bundledVersion),
        pending_versions: pending.map(formatVersion),
        wait_ms: waitMs,
        interval_ms: intervalMs,
      });
    }
    await sleep(Math.min(intervalMs, waitMs - waited), signal);
    // an abort during the pause ends the wait at once: no further read
    if (isAborted()) throw refuse('aborted', pending, ledgerVersion);
  }
}
