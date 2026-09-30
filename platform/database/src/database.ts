import { SecretValue } from '@fixora/platform-config';
import { AppError } from '@fixora/platform-errors';
import { type Logger, describeError } from '@fixora/platform-observability';

import type { DatabaseConfig } from './config.js';
import type { Driver } from './driver.js';
import { DATABASE_UNAVAILABLE } from './errors.js';
import { createPgDriver } from './pg-driver.js';
import { provisionSchemas } from './provision.js';
import { elapsedMs, now } from './timing.js';
import { type SchemaVerification, assertSchemas, verifySchemas } from './verify.js';

export interface CreateDatabaseOptions {
  /** The loaded `database` section (`config.database` of `loadServerConfig`). */
  readonly config: DatabaseConfig;
  /** The process logger; this package writes through a child of it. */
  readonly logger: Logger;
}

/**
 * The FIX-DATA-001 capability: reach the PostgreSQL system of record named by `DATABASE_URL`,
 * apply and verify the approved fourteen-schema baseline, and close. No raw pool or client, no
 * general query, no transaction, repository, migration or timeout API: those belong to
 * FIX-DATA-002 and FIX-DATA-003 or to no requirement yet.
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
  const log = options.logger.child({ component: 'platform-database' });
  const driver = createPgDriver(options.config.DATABASE_URL.reveal(), (error) => {
    log.warn(
      'database idle connection failed',
      describeError(new AppError(DATABASE_UNAVAILABLE, { cause: error })),
    );
  });
  return createDatabaseWithDriver(driver, log);
}

/** Internal: the handle over any driver, so the behaviour is tested without a server. */
export function createDatabaseWithDriver(driver: Driver, log: Logger): Database {
  let closed = false;
  const assertOpen = (): void => {
    if (closed) throw new TypeError('the database has been closed');
  };

  return Object.freeze({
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
}
