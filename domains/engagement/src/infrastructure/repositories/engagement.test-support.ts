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
  MessageTemplate,
  Notification,
  TemplateVersion,
} from '../../domain/aggregates/model.js';
import type { DeliveryChannel } from '../../domain/value-objects/vocabulary.js';
import { notificationRepository } from './notification-repository.js';
import { templateRepository } from './template-repository.js';

/**
 * Shared support of the Engagement schema and repository suites (the repository test pattern of
 * FIX-ID-001 D14, FIX-FUL-001 and FIX-SVC-001). Test-only: excluded from the build, imported only
 * by `*.integration.test.ts` files. Each suite applies the bundled migrations itself and tears down
 * afterwards. Writing tests use fresh uuids and assert only over the rows they created.
 */
const UNSET =
  'DATABASE_URL must name the dedicated integration-test database (postgres://...); the FIX-ENG-001 suites fail closed without it';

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
export const NEEDLE_TEXT = 'NEEDLE-template-wording-7f3a';
export const NEEDLE_PROVIDER = 'NEEDLE-provider-ref-0042';

export const at = new Date('2026-11-24T12:00:00.000Z');
export const later = (minutes: number): Date => new Date(at.getTime() + minutes * 60_000);

/** A fresh upper-case template key, so suites never collide on (template_key, channel). */
export const freshKey = (): string => `T_${randomUUID().replaceAll('-', '').toUpperCase()}`;

/** A template on a channel with its first version; the template at its new version. */
export async function createTemplateWithVersion(
  tx: Transaction,
  channel: DeliveryChannel = 'IN_APP',
): Promise<{ readonly template: MessageTemplate; readonly templateVersion: TemplateVersion }> {
  const template = await templateRepository.createTemplate(tx, {
    templateKey: freshKey(),
    channel,
  });
  const { templateVersion, messageTemplateVersion } =
    await templateRepository.appendTemplateVersion(tx, template.id, template.version, {
      subjectText: 'You have an update in Fixora',
      bodyText: 'You have an update in Fixora.',
    });
  return { template: { ...template, version: messageTemplateVersion }, templateVersion };
}

/** A notification on a fresh template of the channel. */
export async function createNotification(
  tx: Transaction,
  channel: DeliveryChannel = 'IN_APP',
  fields: { readonly sourceEventId?: string; readonly recipientUserId?: string } = {},
): Promise<Notification> {
  const { templateVersion } = await createTemplateWithVersion(tx, channel);
  return notificationRepository.createNotification(tx, {
    recipientUserId: fields.recipientUserId ?? newId(),
    notificationType: 'DIAGNOSTIC_RESULT_READY',
    channel,
    templateVersionId: templateVersion.id,
    relatedRecordType: 'DIAGNOSTIC_CASE',
    relatedRecordId: newId(),
    sourceEventId: fields.sourceEventId ?? null,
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
