import { randomUUID } from 'node:crypto';

import { SecretValue } from '@fixora/platform-config';
import {
  type Database,
  type Transaction,
  createDatabase,
  databaseSection,
} from '@fixora/platform-database';
import { type AppError, isAppError } from '@fixora/platform-errors';
import { findRepositoryRoot, loadEventContracts } from '@fixora/platform-events';
import { type LogSink, createLogger, createMemorySink } from '@fixora/platform-observability';
import { type Outbox, createOutbox } from '@fixora/platform-outbox';

import type { NewAIAnalysis } from '../../domain/aggregates/model.js';
import { analysisRepository } from './analysis-repository.js';
import { diagnosticCaseRepository } from './case-repository.js';
import { versionRecordRepository } from './version-repository.js';

/**
 * Shared support of the Diagnosis & AI schema and repository suites (FIX-DIAG-001 decision D-19, the
 * repository test pattern of FIX-ID-001 D14 and FIX-HOME-001 D12). Test-only: excluded from the
 * build, imported only by `*.integration.test.ts` files. Each suite applies the bundled migrations
 * itself with `createDatabaseTestAdmin`, `assertDedicated`, `tearDown`, `setUp` in `beforeAll` and
 * `tearDown` then `close` in `afterAll`. Writing tests use fresh uuids and assert only over the rows
 * they created.
 */
const UNSET =
  'DATABASE_URL must name the dedicated integration-test database (postgres://...); the FIX-DIAG-001 suites fail closed without it';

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

/** The real outbox over the repository's event contracts, as the bootstrap composes it (FIX-DIAG-004 D-8). */
export function testOutbox(): Outbox {
  const root = findRepositoryRoot(process.cwd());
  if (root === undefined) throw new Error('the repository root was not found');
  return createOutbox({ contracts: loadEventContracts({ repositoryRoot: root }) });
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

/** The column a NOT NULL refusal names (PostgreSQL 16 names no constraint for it; 18 does). */
export function columnOf(error: unknown): string | undefined {
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current instanceof Error; depth += 1) {
    const column: unknown = (current as { column?: unknown }).column;
    if (typeof column === 'string') return column;
    current = current.cause;
  }
  return undefined;
}

export const SHA = 'a'.repeat(64);
export const OTHER_SHA = 'b'.repeat(64);

/** Needles the log assertions look for; none may appear in any log line. */
export const NEEDLE_ANSWER = 'needle-intake-answer-leaking-pipe';
export const NEEDLE_TRANSCRIPT = 'needle-transcript-my-furnace-is-making-a-noise';
export const NEEDLE_NOTES = 'needle-reviewer-notes-private';

export async function createCase(tx: Transaction, fields: { readonly userId?: string } = {}) {
  return diagnosticCaseRepository.createCase(tx, {
    userId: fields.userId ?? newId(),
    householdId: newId(),
    propertyId: newId(),
    equipmentId: newId(),
  });
}

export interface VersionIds {
  /** The provider of the registered model version; an analysis names the same one. */
  readonly providerKey: string;
  readonly modelVersionId: string;
  readonly promptVersionId: string;
  readonly ruleVersionId: string;
}

/** Registers one model, prompt and rule version under fresh keys; no vendor name is used. */
export async function registerVersions(tx: Transaction): Promise<VersionIds> {
  const suffix = newId().slice(0, 8);
  const model = await versionRecordRepository.registerModelVersion(tx, {
    providerKey: `fixture-provider-${suffix}`,
    modelKey: `fixture-model-${suffix}`,
    versionLabel: '1',
  });
  const prompt = await versionRecordRepository.registerPromptVersion(tx, {
    promptKey: `fixture-prompt-${suffix}`,
    versionNumber: 1,
    contentChecksum: SHA,
  });
  const rule = await versionRecordRepository.registerRuleVersion(tx, {
    ruleKey: `fixture-rule-${suffix}`,
    versionNumber: 1,
    contentChecksum: SHA,
  });
  return {
    providerKey: model.providerKey,
    modelVersionId: model.id,
    promptVersionId: prompt.id,
    ruleVersionId: rule.id,
  };
}

export function analysisInput(
  caseId: string,
  versions: VersionIds,
  fields: Partial<NewAIAnalysis> = {},
): NewAIAnalysis {
  return {
    diagnosticCaseId: caseId,
    ...versions,
    inputReferences: [{ kind: 'media_asset', id: newId() }],
    propertyContextVersion: 3,
    outcome: 'HUMAN_REVIEW_REQUIRED',
    recordedAt: new Date(Date.now() - 60_000),
    ...fields,
  };
}

export async function recordAnalysis(
  tx: Transaction,
  caseId: string,
  fields: Partial<NewAIAnalysis> = {},
) {
  const versions = await registerVersions(tx);
  return analysisRepository.recordAnalysis(tx, analysisInput(caseId, versions, fields));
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
