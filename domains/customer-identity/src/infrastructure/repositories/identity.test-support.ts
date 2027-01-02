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

import type { UserAccount } from '../../domain/aggregates/user-account.js';
import { householdRepository } from './household-repository.js';
import { userAccountRepository } from './user-account-repository.js';

/**
 * Shared support of the Customer & Identity repository suites (FIX-ID-001 decision D14, the
 * repository test pattern of finding T9). Test-only: excluded from the build by
 * `tsconfig.build.json`, imported only by `*.integration.test.ts` files. It imports neither the test
 * runner nor a `/testing` entry, so each suite keeps its own lifecycle: `createDatabaseTestAdmin`
 * with `applyBundledMigrations` and the shared drop lists, then `assertDedicated`, `tearDown` and
 * `setUp` in `beforeAll`, and `tearDown` then `close` in `afterAll`. Writing tests use fresh uuids
 * and assert only over the rows they created; nothing is cleaned per test, because the consent
 * ledger is append-only.
 */

const UNSET =
  'DATABASE_URL must name the dedicated integration-test database (postgres://...); the FIX-ID-001 repository suites fail closed without it';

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

/**
 * An `ACTIVE` account the way the FIX-ID-003 backstop allows one to come about: created as
 * `PENDING_VERIFICATION`, then saved as `ACTIVE` (`users_status_transition_check` refuses an
 * account inserted in any other status). Returns the account as loaded afterwards, at version 2.
 */
export async function createActiveAccount(
  tx: Transaction,
  input: { readonly id?: string } = {},
): Promise<UserAccount> {
  const created = await userAccountRepository.createAccount(tx, {
    ...input,
    status: 'PENDING_VERIFICATION',
  });
  await userAccountRepository.saveAccount(tx, { ...created.user, status: 'ACTIVE' });
  const loaded = await userAccountRepository.loadAccount(tx, created.user.id);
  if (loaded === undefined)
    throw new Error('createActiveAccount: the new account was not readable');
  return loaded;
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

/** The constraint PostgreSQL named, read from the cause chain (the FIX-DATA-003 driver error). */
export function constraintOf(error: unknown): string | undefined {
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current instanceof Error; depth += 1) {
    const constraint: unknown = (current as { constraint?: unknown }).constraint;
    if (typeof constraint === 'string') return constraint;
    current = current.cause;
  }
  return undefined;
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
 * Two transactions on one row, behind a barrier. `first` runs to its end and then holds its locks
 * uncommitted; `second` starts, and once it has sent the statement `contested` matches (and so
 * waits on those locks), `first` commits after a pause. Whether the contested statement reaches the
 * server before or after that commit, PostgreSQL's answer is the same, so the outcome is
 * deterministic. Both settlements are returned, in order.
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

/**
 * A transaction whose `now()` predates a row: `older` opens and reads its `now()`, `create` then
 * commits the row in a transaction of its own, and only then does `act` run inside `older` on it.
 * This is the READ COMMITTED interleaving in which an end or a revoke sees a row committed after
 * its own transaction began. `olderNow` lets a test prove the row really is the younger one.
 */
export async function insideOlderTransaction<C, R>(
  database: Database,
  create: () => Promise<C>,
  act: (tx: Transaction, created: C) => Promise<R>,
): Promise<{ readonly olderNow: Date; readonly created: C; readonly result: R }> {
  return database.transaction(async (tx) => {
    const olderNow = (await tx.query<{ now: Date }>('SELECT now() AS now')).rows[0]?.now;
    if (!(olderNow instanceof Date)) throw new Error('now() returned no timestamp');
    const created = await create();
    return { olderNow, created, result: await act(tx, created) };
  });
}

/** FIX-ID-003: the `system` actor, and a user actor, of the transition runners. */
export const SYSTEM_ACTOR = Object.freeze({ type: 'system' as const });

export function userActor(userId: string): { readonly type: 'user'; readonly userId: string } {
  return Object.freeze({ type: 'user' as const, userId });
}

/** One day after `now`: an invitation validity for tests only, never a product value (OD-ID-002-01). */
export function inOneDay(now: Date = new Date()): Date {
  return new Date(now.getTime() + 86_400_000);
}

/** A household whose single active member is `ownerId` as `owner`. Returns the household id. */
export async function householdOwnedBy(tx: Transaction, ownerId: string): Promise<string> {
  const household = await householdRepository.createHousehold(tx);
  await householdRepository.addMember(tx, {
    householdId: household.id,
    userId: ownerId,
    householdRole: 'owner',
  });
  return household.id;
}

/**
 * An invitation of the household moved to `SENT` the way the backstop allows (created, then sent),
 * valid for one day. Bumps the household version as a runner would not: the test writes directly.
 */
export async function sentInvitation(
  tx: Transaction,
  householdId: string,
  inviterId: string,
): Promise<string> {
  const invitation = await householdRepository.addInvitation(tx, {
    householdId,
    invitedByUserId: inviterId,
    expiresAt: inOneDay(),
  });
  await householdRepository.saveInvitation(tx, {
    ...invitation,
    status: 'SENT',
    sentAt: new Date(),
  });
  return invitation.id;
}
