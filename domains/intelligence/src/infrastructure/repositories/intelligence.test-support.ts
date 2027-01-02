import { randomUUID } from 'node:crypto';

import { SecretValue } from '@fixora/platform-config';
import {
  type Database,
  type LockWait,
  type Transaction,
  createDatabase,
  databaseSection,
} from '@fixora/platform-database';
import { type AppError, isAppError } from '@fixora/platform-errors';
import { type LogSink, createLogger, createMemorySink } from '@fixora/platform-observability';

import type {
  EventProjection,
  Experiment,
  NewModelEvaluation,
} from '../../domain/aggregates/model.js';
import type { ExperimentState, ProjectionState } from '../../domain/value-objects/vocabulary.js';
import { experimentRepository } from './experiment-repository.js';
import { projectionRepository } from './projection-repository.js';
import { testChange } from '../../domain/state-machines/minted.test-support.js';

/**
 * Shared support of the Intelligence schema and repository suites (the repository test pattern of
 * FIX-ID-001 D14, FIX-ENG-001, FIX-ECO-001 and FIX-GROW-001). Test-only: excluded from the build,
 * imported only by `*.integration.test.ts` files. Each suite applies the bundled migrations itself
 * and tears down afterwards. Writing tests use fresh uuids and codes and assert only over the rows
 * they created.
 */
const UNSET =
  'DATABASE_URL must name the dedicated integration-test database (postgres://...); the FIX-INT-001 suites fail closed without it';

export function testDatabaseUrl(): string {
  const raw = process.env.DATABASE_URL;
  if (raw === undefined || raw === '') throw new Error(UNSET);
  const outcome = databaseSection.fields.DATABASE_URL.spec.parse(raw);
  if (!outcome.ok) throw new Error(`DATABASE_URL ${outcome.reason}; ${UNSET}`);
  return outcome.value;
}

export function connectTestDatabase(
  sink: LogSink = createMemorySink(),
  lockWaitMs: LockWait = 'none',
): Database {
  const logger = createLogger({
    identity: { service_name: 'fixora-api', service_version: 'test', environment: 'development' },
    sink,
    level: 'debug',
  });
  return createDatabase({
    lockWaitMs,
    config: { DATABASE_URL: new SecretValue(testDatabaseUrl()) },
    logger,
  });
}

export const newId = (): string => randomUUID();

/** A fresh upper-case code, so suites never collide on a unique key. */
export const newCode = (prefix: string): string =>
  `${prefix}_${randomUUID().replaceAll('-', '').slice(0, 12).toUpperCase()}`;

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

/** Needles the log assertions look for; none may appear in any log line. */
export const NEEDLE_USER = '7e3a0c11-5d1f-4c6b-9a2e-00000000beef';
export const NEEDLE_CASE = '7e3a0c11-5d1f-4c6b-9a2e-00000000ca5e';

export const at = new Date('2026-12-01T12:00:00.000Z');
export const later = (minutes: number): Date => new Date(at.getTime() + minutes * 60_000);

/**
 * A projection moved to `state` through the repository (two saves at most): a persistence probe,
 * minted by hand (FIX-INT-003 D-2), not a legal move.
 */
export async function projectionIn(
  tx: Transaction,
  state: ProjectionState,
): Promise<EventProjection> {
  const created = await projectionRepository.createProjection(tx, {
    projectionKey: newCode('PROJECTION'),
  });
  if (state === 'PENDING') return created;
  return projectionRepository.saveProjectionState(
    tx,
    testChange({
      id: created.id,
      expectedVersion: created.version,
      expectedState: created.state,
      state,
    }),
  );
}

/** A draft experiment, or one moved to a state the gate admits. */
export async function experimentIn(tx: Transaction, state: ExperimentState): Promise<Experiment> {
  const created = await experimentRepository.createExperiment(tx, {
    experimentKey: newCode('EXPERIMENT'),
  });
  if (state === 'DRAFT') return created;
  return experimentRepository.saveExperimentState(
    tx,
    testChange({
      id: created.id,
      expectedVersion: created.version,
      expectedState: created.state,
      state,
    }),
  );
}

/**
 * Lifts the OD-W9-11 gate inside the caller's transaction only, as the founder-approved expand
 * migration would, and moves the experiment to RUNNING by raw SQL. The caller's transaction must
 * roll back (throw at its end), so the gate is never lifted on the database.
 */
export async function liftGateAndRun(tx: Transaction, experimentId: string): Promise<void> {
  await tx.query(
    'ALTER TABLE intelligence.experiments DROP CONSTRAINT experiments_running_gated_check',
  );
  await tx.query("UPDATE intelligence.experiments SET state = 'RUNNING' WHERE id = $1", [
    experimentId,
  ]);
}

/** The sentinel a test throws to roll its transaction back after its assertions. */
export class RollBack extends Error {}

/** A prediction for a fresh case and person. */
export function newPrediction(overrides: Partial<NewModelEvaluation> = {}): NewModelEvaluation {
  return {
    diagnosticCaseId: newId(),
    subjectUserId: newId(),
    consentCheckedAt: at,
    prediction: {
      outcome: 'RESULT_READY',
      classification: 'IGNITER_FAILURE',
      confidence: 0.82,
      modelVersionId: newId(),
      promptVersionId: newId(),
      ruleVersionId: newId(),
      sourceEventId: newId(),
      at,
    },
    ...overrides,
  };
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

/**
 * A promise and its resolver, for holding one transaction open while a second one runs (the
 * rebuild race of decision D-5).
 */
export function deferred<T = void>(): {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
} {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}
