import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

import { SecretValue } from '@fixora/platform-config';
import {
  type Database,
  type QueryParam,
  type Transaction,
  createDatabase,
  databaseSection,
} from '@fixora/platform-database';
import { type AppError, isAppError } from '@fixora/platform-errors';
import { type LogSink, createLogger, createMemorySink } from '@fixora/platform-observability';
import { createDeferred } from '@fixora/test-utils';

/**
 * Shared support of the Trust & Risk repository suites (FIX-RISK-001 decision D13, the FIX-ID-001
 * repository test pattern). A domain-local copy of the generic helpers of
 * `customer-identity`'s `identity.test-support.ts`, because a domain may not import another
 * domain's internals; extracting one shared helper is a follow-up once the parallel Wave 1 lanes
 * have merged. Test-only: excluded from the build by `tsconfig.build.json`, imported only by
 * `*.integration.test.ts` files. It imports neither the test runner nor a `/testing` entry, so each
 * suite keeps its own lifecycle: `createDatabaseTestAdmin` with `applyBundledMigrations` and the
 * shared drop lists, then `assertDedicated`, `tearDown` and `setUp` in `beforeAll`, and `tearDown`
 * then `close` in `afterAll`. Writing tests use fresh uuids and names and assert only over the
 * rows they created; nothing is cleaned per test, because no `risk` row is ever deleted.
 */

const UNSET =
  'DATABASE_URL must name the dedicated integration-test database (postgres://...); the FIX-RISK-001 repository suites fail closed without it';

export function testDatabaseUrl(): string {
  const raw = process.env.DATABASE_URL;
  if (raw === undefined || raw === '') throw new Error(UNSET);
  const outcome = databaseSection.fields.DATABASE_URL.spec.parse(raw);
  if (!outcome.ok) throw new Error(`DATABASE_URL ${outcome.reason}; ${UNSET}`);
  return outcome.value;
}

/** A handle on the test database; its log lines go to `sink` (a fresh memory sink by default). */
export function connectTestDatabase(sink: LogSink = createMemorySink()): Database {
  const logger = createLogger({
    identity: { service_name: 'fixora-api', service_version: 'test', environment: 'development' },
    sink,
    level: 'debug',
  });
  return createDatabase({
    lockWaitMs: 'none',
    config: { DATABASE_URL: new SecretValue(testDatabaseUrl()) },
    logger,
  });
}

/** A fresh lowercase uuid for a row a test creates. */
export function newId(): string {
  return randomUUID();
}

/** A fresh policy name in the `definePolicy` grammar, unique per call. */
export function newPolicyName(prefix = 'fixture'): string {
  return `${prefix}.policy-${randomUUID().slice(0, 8)}`;
}

export async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('expected a rejection');
}

export async function appRejection(promise: Promise<unknown>): Promise<AppError> {
  const error = await rejection(promise);
  if (isAppError(error)) return error;
  throw new Error(`expected an AppError, got ${String(error)}`, { cause: error });
}

/** The first string property `key` found on the cause chain (the FIX-DATA-003 driver error). */
function causeProperty(error: unknown, key: 'constraint' | 'sqlstate'): string | undefined {
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current instanceof Error; depth += 1) {
    const value: unknown = (current as unknown as Record<string, unknown>)[key];
    if (typeof value === 'string') return value;
    current = current.cause;
  }
  return undefined;
}

/** The constraint PostgreSQL named, read from the cause chain. */
export function constraintOf(error: unknown): string | undefined {
  return causeProperty(error, 'constraint');
}

/** The SQLSTATE PostgreSQL returned, read from the cause chain. */
export function sqlstateOf(error: unknown): string | undefined {
  return causeProperty(error, 'sqlstate');
}

/** The real transaction, with every statement's SQL appended to `statements` before it is sent. */
export function recordingTransaction(tx: Transaction, statements: string[]): Transaction {
  return {
    query: (sql: string, params?: readonly QueryParam[]) => {
      statements.push(sql);
      return tx.query(sql, params);
    },
  };
}

/** The first statement of a transaction that runs at REPEATABLE READ. */
export const REPEATABLE_READ_SQL = 'SET TRANSACTION ISOLATION LEVEL REPEATABLE READ';

export type Settled<T> =
  { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: unknown };

async function settle<T>(promise: Promise<T>): Promise<Settled<T>> {
  try {
    return { ok: true, value: await promise };
  } catch (error) {
    return { ok: false, error };
  }
}

/** How long the first transaction keeps its locks after the second has sent its contested statement. */
const CONTENTION_PAUSE_MS = 150;

/**
 * Two transactions behind a barrier. `first` runs to its end and then holds its locks uncommitted;
 * `second` starts, and once it has sent the statement `contested` matches (and so waits on those
 * locks), `first` commits after a pause. A test whose outcome depends on `second`'s snapshot
 * (REPEATABLE READ) takes that snapshot with a read before its contested statement, so the outcome
 * is deterministic either way. Both settlements are returned, in order.
 */
export async function contend<A, B>(
  database: Database,
  first: (tx: Transaction) => Promise<A>,
  second: (tx: Transaction) => Promise<B>,
  contested: (sql: string) => boolean,
): Promise<readonly [Settled<A>, Settled<B>]> {
  const firstDone = createDeferred<undefined>();
  const release = createDeferred<undefined>();
  const sent = createDeferred<undefined>();
  const a = settle(
    database.transaction(async (tx) => {
      const value = await first(tx);
      firstDone.resolve(undefined);
      await release.promise;
      return value;
    }),
  );
  await Promise.race([firstDone.promise, a]);
  const b = settle(
    database.transaction((tx) =>
      second({
        query: (sql: string, params?: readonly QueryParam[]) => {
          if (contested(sql)) sent.resolve(undefined);
          return tx.query(sql, params);
        },
      }),
    ),
  );
  await Promise.race([sent.promise, b]);
  await delay(CONTENTION_PAUSE_MS);
  release.resolve(undefined);
  return [await a, await b] as const;
}
