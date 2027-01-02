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
  AudienceDefinition,
  Campaign,
  CampaignRun,
  CampaignVersion,
} from '../../domain/aggregates/model.js';
import { audienceRepository } from './audience-repository.js';
import { campaignRepository } from './campaign-repository.js';
import { campaignRunRepository } from './campaign-run-repository.js';

/**
 * Shared support of the Growth schema and repository suites (the repository test pattern of
 * FIX-ID-001 D14, FIX-ENG-001 and FIX-ECO-001). Test-only: excluded from the build, imported only
 * by `*.integration.test.ts` files. Each suite applies the bundled migrations itself and tears down
 * afterwards. Writing tests use fresh uuids and assert only over the rows they created.
 */
const UNSET =
  'DATABASE_URL must name the dedicated integration-test database (postgres://...); the FIX-GROW-001 suites fail closed without it';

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

/** Needles the log assertions look for; none may appear in any log line. */
export const NEEDLE_USER = '7e3a0c11-5d1f-4c6b-9a2e-00000000beef';
export const NEEDLE_PROPERTY = '7e3a0c11-5d1f-4c6b-9a2e-00000000cafe';
export const NEEDLE_SEGMENT_VALUE = '7e3a0c11-5d1f-4c6b-9a2e-0000000d0042';
/** A service region, by reference (a segment value is a code or a uuid, review m-4). */
export const REGION_ID = '5a1d3c2e-0b4f-4e6a-8c7d-000000000001';

export const at = new Date('2026-12-01T12:00:00.000Z');
export const later = (minutes: number): Date => new Date(at.getTime() + minutes * 60_000);

/** A draft seasonal maintenance reminder campaign at version 1. */
export function createCampaign(tx: Transaction): Promise<Campaign> {
  return campaignRepository.createCampaign(tx, {
    campaignType: 'SEASONAL_MAINTENANCE_REMINDER',
    displayName: 'Autumn furnace check',
  });
}

/** An audience definition with one open-service-region segment. */
export async function createAudience(tx: Transaction): Promise<AudienceDefinition> {
  const audience = await audienceRepository.createAudienceDefinition(tx, {
    displayName: 'Open region homeowners',
  });
  await audienceRepository.addSegment(tx, audience.id, {
    attribute: 'OPEN_SERVICE_REGION',
    attributeValue: REGION_ID,
  });
  return audience;
}

/** A campaign with one version naming a fresh audience; the campaign at its new version. */
export async function createVersionedCampaign(tx: Transaction): Promise<{
  readonly campaign: Campaign;
  readonly version: CampaignVersion;
  readonly audience: AudienceDefinition;
}> {
  const campaign = await createCampaign(tx);
  const audience = await createAudience(tx);
  const { value: version, campaignVersion } = await campaignRepository.createVersion(
    tx,
    campaign.id,
    campaign.version,
    { audienceDefinitionId: audience.id },
  );
  return { campaign: { ...campaign, version: campaignVersion }, version, audience };
}

/** A campaign, a version and a run of that version. */
export async function createRunContext(tx: Transaction): Promise<{
  readonly campaign: Campaign;
  readonly version: CampaignVersion;
  readonly run: CampaignRun;
}> {
  const { campaign, version } = await createVersionedCampaign(tx);
  const { value: run, campaignVersion } = await campaignRunRepository.createRun(
    tx,
    campaign.id,
    campaign.version,
    { campaignVersionId: version.id, scheduledFor: at },
  );
  return { campaign: { ...campaign, version: campaignVersion }, version, run };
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
 * invariant-4 race of decision D-26).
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
