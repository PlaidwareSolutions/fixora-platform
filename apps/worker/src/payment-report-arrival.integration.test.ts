import { randomUUID } from 'node:crypto';

import { SecretValue } from '@fixora/platform-config';
import { type Database, createDatabase } from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
} from '@fixora/platform-database/testing';
import { receiveOnce } from '@fixora/platform-idempotency';
import { createLogger, createMemorySink } from '@fixora/platform-observability';
import { readOpenJobFailures, recordJobFailure } from '@fixora/platform-outbox';
import { REFUSED_REPORT_ALERT, REPORT_ARRIVAL_ALERT } from '@fixora/platform-payments';
import {
  STRIPE_REPORTED_OPERATIONS,
  STRIPE_REPORT_RETRY_MS,
} from '@fixora/platform-payments-stripe';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import { createPaymentReportArrivalJob } from './payment-report-arrival.js';

/**
 * G-PROD-006-5 over a real PostgreSQL. Receipts are written by `receiveOnce`, as the webhook route does; the
 * calls and the ages of rows are set by hand, because no test waits an hour.
 */
const IDENTITY = {
  service_name: 'fixora-worker',
  service_version: 'test',
  environment: 'development' as const,
};
const WAIT = 60;
const DAY = 24 * 60;

function databaseUrl(): string {
  const value = process.env.DATABASE_URL;
  if (value === undefined || value === '') throw new Error('DATABASE_URL must be set');
  return value;
}

describe('commerce-check-report-arrival', () => {
  const sink = createMemorySink();
  const logger = createLogger({ identity: IDENTITY, sink, level: 'debug' });
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  const db = (): Database => {
    if (database === undefined) throw new Error('not initialised');
    return database;
  };
  const ta = (): DatabaseTestAdmin => {
    if (admin === undefined) throw new Error('not initialised');
    return admin;
  };

  beforeAll(async () => {
    database = createDatabase({
      config: { DATABASE_URL: new SecretValue(databaseUrl()) },
      logger,
    });
    admin = createDatabaseTestAdmin(database, {
      applyBundledMigrations: true,
      tables: BUNDLED_MIGRATION_TABLES,
      functions: BUNDLED_MIGRATION_FUNCTIONS,
    });
    await admin.assertDedicated();
    await admin.tearDown();
    await admin.setUp();
  });
  afterAll(async () => {
    try {
      await admin?.tearDown();
    } finally {
      await database?.close();
    }
  });
  beforeEach(async () => {
    await ta().rows('DELETE FROM platform.payment_provider_calls');
    await ta().rows("DELETE FROM platform.idempotency_records WHERE operation LIKE 'webhook:%'");
    await ta().rows('DELETE FROM platform.job_failures');
  });

  const job = () =>
    createPaymentReportArrivalJob({
      database: db(),
      logger,
      provider: 'stripe',
      operations: STRIPE_REPORTED_OPERATIONS,
      retryMs: STRIPE_REPORT_RETRY_MS,
      waitMinutes: WAIT,
    });
  const run = () =>
    job().run({
      signal: new AbortController().signal,
      correlationId: randomUUID(),
      runBoundMs: 30_000,
      boundReached: () => false,
    });

  interface CallShape {
    readonly began: number;
    readonly answered?: number;
    readonly operation?: string;
    readonly provider?: string;
    readonly state?: string;
    readonly settledBy?: 'ANSWER' | 'READ';
    readonly alreadyEnded?: boolean;
  }
  /** A provider call that began, and was answered, so many minutes ago. */
  const call = async ({
    began,
    answered = began,
    operation = 'capture',
    provider = 'stripe',
    state = 'SUCCEEDED',
    settledBy = 'ANSWER',
    alreadyEnded,
  }: CallShape): Promise<void> => {
    const settled = ['SUCCEEDED', 'DECLINED', 'PENDING'].includes(state);
    await ta().rows(
      `INSERT INTO platform.payment_provider_calls
         (operation_id, operation, provider, request_fingerprint, state, attempt, lease_expires_at,
          provider_reference, provider_occurred_at, answered_at, settled_by, created_at, hold_already_ended)
       VALUES ($1, $2, $3, $4, $5, 1, now(), $6, $7, $8, $9, now() - make_interval(mins => $10::int), $11)`,
      [
        randomUUID(),
        operation,
        provider,
        'a'.repeat(64),
        state,
        settled ? `acct_needle/${randomUUID()}` : null,
        settled ? new Date() : null,
        settled ? new Date(Date.now() - answered * 60_000) : null,
        settled ? settledBy : null,
        began,
        alreadyEnded ?? null,
      ],
    );
  };
  /** A report accepted so many minutes ago. */
  const accepted = async (minutesAgo = 0, source = 'payments.stripe'): Promise<void> => {
    const eventId = `evt_${randomUUID()}`;
    await db().transaction((tx) =>
      receiveOnce(tx, { source, eventId, fingerprint: 'b'.repeat(64) }, () => Promise.resolve()),
    );
    await ta().rows(
      'UPDATE platform.idempotency_records SET created_at = created_at - make_interval(mins => $2::int), expires_at = expires_at - make_interval(mins => $2::int) WHERE idempotency_key = $1',
      [eventId, minutesAgo],
    );
  };
  const refusedAt = (minutesAgo: number) =>
    db().transaction((tx) =>
      recordJobFailure(tx, {
        jobType: REFUSED_REPORT_ALERT.jobType,
        jobId: REFUSED_REPORT_ALERT.jobId,
        entityType: null,
        entityId: null,
        code: REFUSED_REPORT_ALERT.code,
        attemptCount: 1,
        failedAt: new Date(Date.now() - minutesAgo * 60_000),
        correlationId: randomUUID(),
      }),
    );
  const open = async () =>
    (await db().transaction((tx) => readOpenJobFailures(tx, { limit: 1_000 }))).map((row) => [
      row.job_type,
      row.last_error_code,
      row.entity_type,
      row.entity_id,
    ]);
  const missing = [[REPORT_ARRIVAL_ALERT.jobType, REPORT_ARRIVAL_ALERT.code, null, null]];

  test('nothing asked, or asked a moment ago: no record', async () => {
    expect(await run()).toEqual({ outcome: 'succeeded', summary: { overdue: false } });
    await call({ began: WAIT - 1 });
    await run();
    expect(await open()).toEqual([]);
  });

  test.each(STRIPE_REPORTED_OPERATIONS)(
    '%s without a report after the wait: one record, and the next accepted report closes it',
    async (operation) => {
      await call({ began: WAIT + 1, operation });
      expect(await run()).toEqual({ outcome: 'succeeded', summary: { overdue: true } });
      await run();
      expect(await open()).toEqual(missing);
      await accepted();
      await run();
      expect(await open()).toEqual([]);
    },
  );

  test.each<[string, CallShape]>([
    ['a refund that is still pending', { began: 90, operation: 'refund', state: 'PENDING' }],
    ['a payout that is still pending', { began: 90, operation: 'createPayout', state: 'PENDING' }],
    ['a charge whose answer was lost and then read', { began: 90, settledBy: 'READ' }],
  ])('%s is waited for', async (_name, shape) => {
    await call(shape);
    await run();
    expect(await open()).toEqual(missing);
  });

  test('the wait counts from the answer, not from the start of the call', async () => {
    await call({ began: 90, answered: 10 });
    await run();
    expect(await open()).toEqual([]);
  });

  test('two workers at once still make one record', async () => {
    await call({ began: WAIT + 1 });
    await Promise.all([run(), run(), run(), run()]);
    expect(await open()).toEqual(missing);
    expect(await ta().rows('SELECT 1 FROM platform.job_failures')).toHaveLength(1);
  });

  test.each<[string, CallShape]>([
    [
      'a raised hold, whose report was not seen yet',
      { began: 90, operation: 'adjustAuthorization' },
    ],
    ['a new customer, which nothing reports', { began: 90, operation: 'createCustomerReference' }],
    ['a company sign-up, which nothing surely reports', { began: 90, operation: 'onboardPayee' }],
    ['a refused charge', { began: 90, state: 'DECLINED' }],
    ['a call without an answer', { began: 90, state: 'IN_FLIGHT' }],
    [
      'a release of a hold that had already ended',
      { began: 90, operation: 'releaseAuthorization', alreadyEnded: true },
    ],
    ['another provider', { began: 90, provider: 'acme' }],
  ])('%s is not waited for', async (_name, shape) => {
    await call(shape);
    await run();
    expect(await open()).toEqual([]);
  });

  test('a report that came before the answer of its own call counts', async () => {
    await call({ began: 100, answered: 80 });
    await accepted(90);
    await run();
    expect(await open()).toEqual([]);
  });

  test('a report from before the call does not count, nor one of another source', async () => {
    await call({ began: 90 });
    await accepted(91);
    await accepted(0, 'payments.acme');
    await accepted(0, 'messaging.stripe');
    await run();
    expect(await open()).toEqual(missing);
  });

  test('a call older than receipts are kept opens nothing, and an open record is not closed by time', async () => {
    await call({ began: 31 * DAY });
    await run();
    expect(await open()).toEqual([]);
    await call({ began: 90 });
    await run();
    expect(await open()).toEqual(missing);
    // the call leaves the window; an old receipt that nobody has deleted yet says nothing either
    await ta().rows(
      "UPDATE platform.payment_provider_calls SET created_at = created_at - interval '31 days'",
    );
    await accepted(32 * DAY);
    await run();
    expect(await open()).toEqual(missing);
    await accepted();
    await run();
    expect(await open()).toEqual([]);
  });

  test('refused and accepted by turns: the record stays open, and does not open and close', async () => {
    const refused = [[REFUSED_REPORT_ALERT.jobType, REFUSED_REPORT_ALERT.code, null, null]];
    await refusedAt(2 * DAY);
    for (let turn = 0; turn < 3; turn += 1) {
      await accepted();
      await run();
      expect(await open()).toEqual(refused);
      await refusedAt(DAY - turn);
    }
    // the first refusal is still the start of it
    const [row] = await ta().rows<{ first: Date; last: Date }>(
      'SELECT first_failed_at AS first, last_failed_at AS last FROM platform.job_failures',
    );
    expect(Number(row?.last) - Number(row?.first)).toBeGreaterThan(23 * 3_600_000);
  });

  test('the record of refused reports closes after 3 days without one, and only if a report was accepted since', async () => {
    await refusedAt(3 * DAY + 5);
    await accepted(3 * DAY + 10);
    await run();
    expect(await open()).toHaveLength(1);
    await accepted(60);
    await run();
    expect(await open()).toEqual([]);
  });

  test('a database that fails is a failed run, and the log holds no reference', async () => {
    await call({ began: 90 });
    await run();
    const broken = createPaymentReportArrivalJob({
      database: { ...db(), transaction: () => Promise.reject(new Error('needle')) } as Database,
      logger,
      provider: 'stripe',
      operations: STRIPE_REPORTED_OPERATIONS,
      retryMs: STRIPE_REPORT_RETRY_MS,
      waitMinutes: WAIT,
    });
    const result = await broken.run({
      signal: new AbortController().signal,
      correlationId: randomUUID(),
      runBoundMs: 30_000,
      boundReached: () => false,
    });
    expect(result).toEqual({ outcome: 'failed', summary: { error_code: 'INTERNAL' } });
    expect(JSON.stringify(sink.records)).toContain('an expected payment report is missing');
    expect(JSON.stringify(sink.records)).not.toContain('needle');
  });
});
