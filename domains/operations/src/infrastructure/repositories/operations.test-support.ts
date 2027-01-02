import { randomUUID } from 'node:crypto';

import { SecretValue } from '@fixora/platform-config';
import {
  type Database,
  type Transaction,
  createDatabase,
  databaseSection,
} from '@fixora/platform-database';
import { type AppError, isAppError } from '@fixora/platform-errors';
import { type LogSink, createLogger, createMemorySink } from '@fixora/platform-observability';

import type { ManualAction, OpsCase } from '../../domain/aggregates/model.js';
import { manualActionRepository } from './manual-action-repository.js';
import { opsCaseRepository } from './ops-case-repository.js';

/**
 * Shared support of the Operations schema and repository suites (the repository test pattern of
 * FIX-ID-001 D14, FIX-FUL-001, FIX-SVC-001 and FIX-ENG-001). Test-only: excluded from the build,
 * imported only by `*.integration.test.ts` files. Each suite applies the bundled migrations itself
 * and tears down afterwards. Writing tests use fresh uuids and assert only over the rows they
 * created.
 */
const UNSET =
  'DATABASE_URL must name the dedicated integration-test database (postgres://...); the FIX-OPS-001 suites fail closed without it';

export function testDatabaseUrl(): string {
  const raw = process.env.DATABASE_URL;
  if (raw === undefined || raw === '') throw new Error(UNSET);
  const outcome = databaseSection.fields.DATABASE_URL.spec.parse(raw);
  if (!outcome.ok) throw new Error(`DATABASE_URL ${outcome.reason}; ${UNSET}`);
  return outcome.value;
}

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

export const newId = (): string => randomUUID();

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

/** The constraint PostgreSQL named, read from the cause chain. */
export function constraintOf(error: unknown): string | undefined {
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current instanceof Error; depth += 1) {
    const constraint: unknown = (current as { constraint?: unknown }).constraint;
    if (typeof constraint === 'string') return constraint;
    current = current.cause;
  }
  return undefined;
}

/** A refused write: the stable code and the constraint PostgreSQL named. */
export async function refusal(
  promise: Promise<unknown>,
): Promise<{ readonly code: string; readonly constraint: string | undefined }> {
  const error = await appRejection(promise);
  return { code: error.code, constraint: constraintOf(error) };
}

/** A needle the log assertions look for; it may appear in no log line. */
export const NEEDLE_NOTE = 'NEEDLE-internal-note-text-5c1d';

export const at = new Date('2026-11-28T12:00:00.000Z');
export const later = (minutes: number): Date => new Date(at.getTime() + minutes * 60_000);

/** A fresh upper-case code, so suites never collide on a unique key. */
export const freshKey = (prefix = 'K'): string =>
  `${prefix}_${randomUUID().replaceAll('-', '').toUpperCase()}`;

/** A case about a fresh subject. */
export async function createCase(
  tx: Transaction,
  fields: { readonly opsQueueId?: string | null; readonly subjectId?: string } = {},
): Promise<OpsCase> {
  return opsCaseRepository.createCase(tx, {
    caseKind: 'MANUAL_DISPATCH',
    subjectType: 'SERVICE_REQUEST',
    subjectId: fields.subjectId ?? newId(),
    opsQueueId: fields.opsQueueId ?? null,
    openedAt: at,
  });
}

/** A proposed manual action on a fresh target, optionally for a case. */
export async function proposeAction(
  tx: Transaction,
  fields: {
    readonly opsCaseId?: string | null;
    readonly proposedByUserId?: string;
    readonly recordedInput?: Readonly<Record<string, string | number>>;
  } = {},
): Promise<ManualAction> {
  return manualActionRepository.proposeAction(tx, {
    opsCaseId: fields.opsCaseId ?? null,
    actionKind: 'DISPATCH_TAKEOVER',
    targetType: 'SERVICE_REQUEST',
    targetId: newId(),
    reasonCode: 'NO_TECHNICIAN_MATCHED',
    proposedByUserId: fields.proposedByUserId ?? newId(),
    proposedAt: at,
    ...(fields.recordedInput === undefined ? {} : { recordedInput: fields.recordedInput }),
  });
}

// suite lifecycle -------------------------------------------------------------------------------

/**
 * The part of `@fixora/platform-database/testing` the lifecycle needs. A suite passes the entry
 * itself (`import * as testing from '@fixora/platform-database/testing'`), because the lint rule
 * lets only test files import a `/testing` entry.
 */
export interface TestingEntry {
  readonly BUNDLED_MIGRATION_TABLES: readonly string[];
  readonly BUNDLED_MIGRATION_FUNCTIONS: readonly string[];
  readonly createDatabaseTestAdmin: (
    database: Database,
    options: {
      readonly applyBundledMigrations: boolean;
      readonly tables: readonly string[];
      readonly functions: readonly string[];
    },
  ) => TestAdmin;
}

export interface TestAdmin {
  assertDedicated(): Promise<void>;
  tearDown(): Promise<void>;
  setUp(): Promise<void>;
}

export interface TestHandle {
  readonly database: Database;
  readonly admin: TestAdmin;
}

/** The marker-guarded reset every suite starts with: bundled migrations applied to an empty database. */
export async function openTestDatabase(testing: TestingEntry, sink?: LogSink): Promise<TestHandle> {
  const database = connectTestDatabase(sink);
  const admin = testing.createDatabaseTestAdmin(database, {
    applyBundledMigrations: true,
    tables: testing.BUNDLED_MIGRATION_TABLES,
    functions: testing.BUNDLED_MIGRATION_FUNCTIONS,
  });
  await admin.assertDedicated();
  await admin.tearDown();
  await admin.setUp();
  return { database, admin };
}

export async function closeTestDatabase(handle: TestHandle | undefined): Promise<void> {
  try {
    await handle?.admin.tearDown();
  } finally {
    await handle?.database.close();
  }
}

/**
 * Registers the suite lifecycle in the calling `describe` and returns the unit-of-work helpers:
 * `inTx(work)` runs `work` in one committed transaction, `db()` is the open handle.
 */
export function useTestDatabase(
  testing: TestingEntry,
  hooks: {
    readonly beforeAll: (fn: () => Promise<void>, timeout?: number) => void;
    readonly afterAll: (fn: () => Promise<void>, timeout?: number) => void;
  },
  sink?: LogSink,
): {
  readonly db: () => Database;
  readonly inTx: <T>(work: (tx: Transaction) => Promise<T>) => Promise<T>;
} {
  let handle: TestHandle | undefined;
  const db = (): Database => {
    if (handle === undefined) throw new Error('database not initialised');
    return handle.database;
  };
  hooks.beforeAll(async () => {
    handle = await openTestDatabase(testing, sink);
  });
  hooks.afterAll(async () => {
    await closeTestDatabase(handle);
  });
  return { db, inTx: <T>(work: (tx: Transaction) => Promise<T>) => db().transaction(work) };
}
