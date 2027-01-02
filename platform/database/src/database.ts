import { AsyncLocalStorage } from 'node:async_hooks';

import { SecretValue } from '@fixora/platform-config';
import { AppError } from '@fixora/platform-errors';
import { type Logger, describeError } from '@fixora/platform-observability';

import type { DatabaseConfig } from './config.js';
import type { Driver } from './driver.js';
import { DATABASE_UNAVAILABLE } from './errors.js';
import { type AwaitMigrationsOptions, awaitMigrations } from './migrations/pending.js';
import { createPgDriver } from './pg-driver.js';
import {
  type DatabasePoolSettings,
  type LockWait,
  assertLockWait,
  assertPoolSettings,
} from './pools.js';
import { provisionSchemas } from './provision.js';
import { elapsedMs, now } from './timing.js';
import { type Transaction, runTransaction } from './transaction/transaction.js';
import { type SchemaVerification, assertSchemas, verifySchemas } from './verify.js';

/**
 * FIX-COM-006 (review m1): marks the asynchronous scope of every `Database.transaction` callback, so
 * code that must never run inside a caller's transaction (a call to an external provider, ADR-0019
 * PC-4) can refuse. It changes nothing about the transaction itself.
 */
const insideTransaction = new AsyncLocalStorage<true>();

/** True while the current asynchronous scope is inside a `Database.transaction` callback. */
export function isInsideTransaction(): boolean {
  return insideTransaction.getStore() === true;
}

export interface CreateDatabaseOptions {
  /** The loaded `database` section (`config.database` of `loadServerConfig`). */
  readonly config: DatabaseConfig;
  /** The process logger; this package writes through a child of it. */
  readonly logger: Logger;
  /**
   * The pool's size and acquire bound (FIX-HOME-006 D7): `REQUEST_POOL_SETTINGS` or
   * `DECISION_POOL_SETTINGS`; the driver's defaults when absent.
   */
  readonly pool?: DatabasePoolSettings;
  /**
   * How long each transaction of this handle waits for one lock (G-COM-005-62): one of
   * `LOCK_WAIT_MS`, or `'none'` in a test or a tool. Required, so that no deployable forgets it.
   */
  readonly lockWaitMs: LockWait;
}

export interface TransactionOptions {
  /** Another limit for this one transaction: `LOCK_WAIT_MS.OUTSIDE` after something happened outside. */
  readonly lockWaitMs?: number;
}

/**
 * The handle on the PostgreSQL system of record named by `DATABASE_URL`: the FIX-DATA-001
 * capability (reach it, apply and verify the approved fourteen-schema baseline, close) and the
 * FIX-DATA-003 transaction foundation (`transaction`, the only data-access entry), and since
 * FIX-DEP-007 the read-only migration gate (`awaitMigrations`). No raw pool,
 * client or connection, no standalone query, no repository, migration or timeout API: migrations
 * are reached through `pnpm db:migrate`, repositories live inside their domains, and timeouts
 * belong to no requirement yet.
 *
 * Lifecycle: created without connecting; the first operation connects. `close()` releases every
 * connection and is idempotent; any operation after `close()` is a programming error and rejects
 * with a `TypeError`. Every failure of a reachable-or-not database is an `AppError` of this
 * package with the driver error on `cause` only.
 */
export interface Database {
  /** `SELECT 1` on a pooled connection; rejects with `DATABASE_UNAVAILABLE`. */
  ping(): Promise<void>;
  /** Applies the schema baseline in one transaction; idempotent. */
  provisionSchemas(): Promise<void>;
  /** Reports which approved schemas exist; rejects only when the database is unreachable. */
  verifySchemas(): Promise<SchemaVerification>;
  /** Like `verifySchemas`, but rejects with `DATABASE_SCHEMA_MISSING` when any is absent. */
  assertSchemas(): Promise<void>;
  /**
   * The migration gate (FIX-DEP-007 D4): resolves once the ledger holds every migration bundled
   * with this build, logging `database migrations current`; re-reads every `intervalMs` (5 s by
   * default) for up to `waitMs`, then rejects with `DATABASE_MIGRATION_PENDING`, at once when
   * `signal` aborts. Read-only: no lock, no write. A ledger ahead of the build passes with a
   * warning; `DATABASE_UNAVAILABLE` when the ledger cannot be read.
   */
  awaitMigrations(options: AwaitMigrationsOptions): Promise<void>;
  /**
   * Runs `fn` inside one transaction on one pooled connection (FIX-DATA-003): `BEGIN`, the
   * transaction-local qualification setting, `fn`, then `COMMIT` when `fn` resolves and every
   * statement succeeded, or `ROLLBACK` when `fn` rejects or any statement failed. Resolves with
   * `fn`'s value; rejects with `fn`'s thrown value unchanged, with the remembered statement
   * failure when `fn` swallowed one, or with `DATABASE_UNAVAILABLE`, `DATABASE_STATEMENT_FAILED`,
   * `DATABASE_SERIALIZATION_FAILURE` or `DATABASE_COMMIT_UNKNOWN` for the transaction itself.
   * A wait for a lock that reaches the handle's `lockWaitMs`, or this transaction's own, rolls back
   * with `DATABASE_SERIALIZATION_FAILURE`. The `Transaction` is usable only inside `fn`. No nesting,
   * savepoint, isolation option, statement timeout or retry exists.
   */
  transaction<T>(fn: (tx: Transaction) => Promise<T>, options?: TransactionOptions): Promise<T>;
  /** Closes every connection; safe to call more than once. */
  close(): Promise<void>;
}

function isLogger(value: unknown): value is Logger {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return ['child', 'debug', 'info', 'warn', 'error'].every(
    (name) => typeof candidate[name] === 'function',
  );
}

/**
 * Creates the database handle over the `pg` driver. `DATABASE_URL` is revealed exactly here, to
 * configure the pool, and is retained nowhere in this package.
 */
export function createDatabase(options: CreateDatabaseOptions): Database {
  if (typeof options !== 'object') throw new TypeError('createDatabase needs an options object');
  if (!(options.config.DATABASE_URL instanceof SecretValue)) {
    throw new TypeError('config.DATABASE_URL must be the loaded database section value');
  }
  if (!isLogger(options.logger))
    throw new TypeError('logger must be a platform-observability Logger');
  const pool = options.pool === undefined ? undefined : assertPoolSettings(options.pool);
  const lockWaitMs = assertLockWait(options.lockWaitMs, 'lockWaitMs');
  const log = options.logger.child({ component: 'platform-database' });
  const driver = createPgDriver(
    options.config.DATABASE_URL.reveal(),
    (error, use) => {
      log.warn(
        use === 'idle'
          ? 'database idle connection failed'
          : 'database connection lost while in use',
        describeError(new AppError(DATABASE_UNAVAILABLE, { cause: error })),
      );
    },
    pool,
  );
  return createDatabaseWithDriver(driver, log, lockWaitMs);
}

/**
 * The driver and package logger behind each handle this package created (FIX-DEP-007 D4), so the
 * test administration of `./testing` can run the package's own migration runner on the same pool.
 * Internal: neither this map nor `handleInternals` leaves the package entry point (S-18).
 */
const internals = new WeakMap<Database, { readonly driver: Driver; readonly log: Logger }>();

/** Internal: the driver and logger of a handle created here, or `undefined` for any other object. */
export function handleInternals(
  database: Database,
): { readonly driver: Driver; readonly log: Logger } | undefined {
  return internals.get(database);
}

/** Internal: the handle over any driver, so the behaviour is tested without a server. */
export function createDatabaseWithDriver(
  driver: Driver,
  log: Logger,
  lockWaitMs: LockWait = 'none',
): Database {
  let closed = false;
  const assertOpen = (): void => {
    if (closed) throw new TypeError('the database has been closed');
  };

  const database: Database = Object.freeze({
    async ping(): Promise<void> {
      assertOpen();
      const started = now();
      try {
        const connection = await driver.connect();
        try {
          await connection.query('SELECT 1');
          connection.release();
        } catch (error) {
          connection.release(true);
          throw error;
        }
      } catch (error) {
        const failure = new AppError(DATABASE_UNAVAILABLE, { cause: error });
        log.error('database ping failed', {
          operation: 'database.ping',
          result: 'failed',
          duration_ms: elapsedMs(started),
          ...describeError(failure),
        });
        throw failure;
      }
      log.debug('database ping succeeded', {
        operation: 'database.ping',
        result: 'ok',
        duration_ms: elapsedMs(started),
      });
    },

    async provisionSchemas(): Promise<void> {
      assertOpen();
      await provisionSchemas(driver, log);
    },

    async verifySchemas(): Promise<SchemaVerification> {
      assertOpen();
      return verifySchemas(driver, log);
    },

    async assertSchemas(): Promise<void> {
      assertOpen();
      await assertSchemas(driver, log);
    },

    async awaitMigrations(options: AwaitMigrationsOptions): Promise<void> {
      assertOpen();
      await awaitMigrations(driver, log, options);
    },

    async transaction<T>(
      fn: (tx: Transaction) => Promise<T>,
      options: TransactionOptions = {},
    ): Promise<T> {
      assertOpen();
      const wait =
        options.lockWaitMs === undefined
          ? lockWaitMs
          : assertLockWait(options.lockWaitMs, 'transaction: lockWaitMs');
      // FIX-COM-006 review m1: the unit of work knows it runs inside a transaction
      return insideTransaction.run(true, () => runTransaction(driver, log, fn, wait));
    },

    async close(): Promise<void> {
      if (closed) return;
      closed = true;
      try {
        await driver.end();
      } catch (error) {
        const failure = new AppError(DATABASE_UNAVAILABLE, { cause: error });
        log.error('database close failed', {
          operation: 'database.close',
          result: 'failed',
          ...describeError(failure),
        });
        throw failure;
      }
      log.info('database closed', { operation: 'database.close', result: 'ok' });
    },
  });
  internals.set(database, { driver, log });
  return database;
}
