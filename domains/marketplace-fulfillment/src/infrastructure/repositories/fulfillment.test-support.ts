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

import type {
  Assignment,
  JobOffer,
  MatchCandidate,
  ServiceRequest,
} from '../../domain/aggregates/model.js';
import { assignmentRepository } from './assignment-repository.js';
import { jobOfferRepository } from './job-offer-repository.js';
import { matchCandidateRepository } from './match-candidate-repository.js';
import { serviceRequestRepository } from './service-request-repository.js';

/**
 * Shared support of the Marketplace Fulfillment schema and repository suites (the repository test pattern
 * of FIX-ID-001 D14 and FIX-SUP-001). Test-only: excluded from the build, imported only by
 * `*.integration.test.ts` files. Each suite applies the bundled migrations itself and tears down
 * afterwards. Writing tests use fresh uuids and assert only over the rows they created.
 */
const UNSET =
  'DATABASE_URL must name the dedicated integration-test database (postgres://...); the FIX-FUL-001 suites fail closed without it';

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

/** Needles the log assertions look for; none may appear in any log line. */
export const NEEDLE_LATITUDE = 41.123456789;
export const NEEDLE_POSTAL = '77406';

export const evaluatedAt = new Date('2026-11-10T12:00:00.000Z');

export const createServiceRequest = (
  tx: Transaction,
  fields: { readonly postalCode?: string } = {},
): Promise<ServiceRequest> =>
  serviceRequestRepository.createServiceRequest(tx, {
    requestedAt: evaluatedAt,
    requesterUserId: newId(),
    propertyId: newId(),
    diagnosticCaseId: newId(),
    tradeCode: 'FIXTURE_TRADE',
    postalCode: fields.postalCode ?? '77406',
  });

/** A request with ELIGIBLE candidates admitted; returns the request at its new version. */
export async function createRequestWithCandidates(
  tx: Transaction,
  technicianIds: readonly string[],
): Promise<ServiceRequest> {
  const request = await createServiceRequest(tx);
  const version = await matchCandidateRepository.addCandidates(
    tx,
    request.id,
    request.version,
    technicianIds.map((technicianId) => ({
      technicianId,
      eligibilityResult: 'ELIGIBLE' as const,
      eligibilityEvaluatedAt: evaluatedAt,
    })),
  );
  return { ...request, version };
}

/** The current (not withdrawn) admission of a technician to a request. */
export async function currentCandidate(
  tx: Transaction,
  request: ServiceRequest,
  technicianId: string,
): Promise<MatchCandidate> {
  const found = (await matchCandidateRepository.listCandidates(tx, request.id)).find(
    (candidate) => candidate.technicianId === technicianId && candidate.withdrawnAt === null,
  );
  if (found === undefined) throw new Error('the technician has no current admission');
  return found;
}

export async function createOffer(
  tx: Transaction,
  request: ServiceRequest,
  technicianId: string,
): Promise<JobOffer> {
  const candidate = await currentCandidate(tx, request, technicianId);
  return jobOfferRepository.createJobOffer(tx, { matchCandidateId: candidate.id });
}

export async function createAssignment(
  tx: Transaction,
  request: ServiceRequest,
  technicianId: string,
): Promise<Assignment> {
  const candidate = await currentCandidate(tx, request, technicianId);
  return assignmentRepository.createAssignment(tx, {
    matchCandidateId: candidate.id,
    assignedAt: evaluatedAt,
  });
}

/**
 * Inserts a position by SQL: `upsertLocation` refuses until OD-W4-05 is decided, but the table's own
 * rules (expiry, retention class, one row per technician) are still tested.
 */
export const insertLocation = (
  tx: Transaction,
  fields: {
    readonly technicianId: string;
    readonly latitude: number;
    readonly longitude: number;
    readonly observedAt: Date;
    readonly expiresAt: Date | string;
  },
) =>
  tx.query(
    `INSERT INTO fulfillment.technician_operational_locations
       (technician_id, latitude, longitude, observed_at, expires_at)
     VALUES ($1, $2, $3, $4, $5)`,
    [fields.technicianId, fields.latitude, fields.longitude, fields.observedAt, fields.expiresAt],
  );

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
