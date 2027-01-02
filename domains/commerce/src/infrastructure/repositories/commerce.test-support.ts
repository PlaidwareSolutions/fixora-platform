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

import { type Money, money } from '@fixora/money';

import type {
  Payment,
  PaymentAuthorization,
  PaymentCapture,
} from '../../domain/aggregates/model.js';
import { paymentRepository } from './payment-repository.js';

/**
 * Shared support of the Commerce schema and repository suites (the repository test pattern of
 * FIX-ID-001 D14, FIX-SUP-001, FIX-FUL-001 and FIX-SVC-001). Test-only: excluded from the build, imported only
 * by `*.integration.test.ts` files. Each suite applies the bundled migrations itself and tears down
 * afterwards. Writing tests use fresh uuids and assert only over the rows they created.
 */
const UNSET =
  'DATABASE_URL must name the dedicated integration-test database (postgres://...); the FIX-COM-001 suites fail closed without it';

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

/** A needle the log assertions look for; no provider reference may appear in any log line. */
export const NEEDLE_REFERENCE = 'pi_NEEDLE_3f7a91';

export const at = new Date('2026-11-24T12:00:00.000Z');
export const later = (minutes: number): Date => new Date(at.getTime() + minutes * 60_000);

export const usd = (minor: bigint): Money => money(minor, 'USD');

export const PROVIDER = 'test-provider';

/**
 * A payout of this company that `releasedBy` released, and `repeatedBy` sent again. Only the two records the
 * setup rule reads (OD-COM-002-06), written beside every guard: nothing else of the payout exists.
 */
export async function seedReleaseOf(
  tx: Transaction,
  payeeOrganizationId: string,
  releasedBy: string,
  repeatedBy?: string,
  provider: string = PROVIDER,
): Promise<void> {
  await tx.query('SET LOCAL session_replication_role = replica');
  const operationId = randomUUID();
  await tx.query(
    `INSERT INTO commerce.payout_release_intents
       (operation_id, payout_id, currency, amount_minor, payee_organization_id, provider,
        payee_provider_reference_id, rule_policy_name, rule_policy_version, asked_by_user_id,
        asked_at, resolution, resolved_at)
     VALUES ($1, gen_random_uuid(), 'USD', 100, $2, $3, gen_random_uuid(), 'commerce.payout-release', 1,
             $4, now(), 'APPLIED', now())`,
    [operationId, payeeOrganizationId, provider, releasedBy],
  );
  if (repeatedBy !== undefined) {
    await tx.query(
      `INSERT INTO commerce.payout_release_repeats
         (operation_id, sequence_number, released_by_user_id, asked_by_user_id, asked_at, after_attempt)
       VALUES ($1, 1, $2, $3, now(), 1)`,
      [operationId, releasedBy, repeatedBy],
    );
  }
  await tx.query('SET LOCAL session_replication_role = origin');
}

export const createPayment = (
  tx: Transaction,
  fields: { readonly payeeOrganizationId?: string; readonly workOrderId?: string } = {},
): Promise<Payment> =>
  paymentRepository.createPayment(tx, {
    workOrderId: fields.workOrderId ?? newId(),
    payerUserId: newId(),
    payeeOrganizationId: fields.payeeOrganizationId ?? newId(),
    provider: PROVIDER,
    currency: 'USD',
  });

/**
 * A payment held for the approved price `amount` of one scope version and captured for exactly that
 * price (the interim rule of OD-COM-001-01); returns all three, the payment at its new version.
 */
export async function createCapturedPayment(
  tx: Transaction,
  amount: Money = usd(12_550n),
  fields: {
    readonly payeeOrganizationId?: string;
    readonly workOrderId?: string;
    /** The provider's own reference of the charge: a refund needs one. */
    readonly chargeReference?: string;
  } = {},
): Promise<{
  readonly payment: Payment;
  readonly authorization: PaymentAuthorization;
  readonly capture: PaymentCapture;
}> {
  const payment = await createPayment(tx, fields);
  const held = await paymentRepository.appendAuthorization(tx, payment.id, payment.version, {
    scopeVersionId: newId(),
    amount,
    authorizedAt: at,
  });
  const { capture, rootVersion } = await paymentRepository.recordCapture(
    tx,
    payment.id,
    held.rootVersion,
    {
      amount,
      capturedAt: at,
      ...(fields.chargeReference === undefined
        ? {}
        : { providerReference: fields.chargeReference }),
    },
  );
  return {
    payment: { ...payment, version: rootVersion },
    authorization: held.authorization,
    capture,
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
