import { randomUUID } from 'node:crypto';

import {
  createDeclaredPolicies,
  deletionVetoWindowContextSchema,
  deletionVetoWindowPolicy,
} from '@fixora/domain-trust-risk';
import {
  DELETION_SWEEP_JOB_NAME,
  IDENTITY_DELETION_REQUESTED_CONSUMER,
  createTrustRiskApplication,
} from '@fixora/domain-trust-risk/application';
import { SecretValue } from '@fixora/platform-config';
import { type Database, type Transaction, createDatabase } from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
} from '@fixora/platform-database/testing';
import { findRepositoryRoot, loadEventContracts } from '@fixora/platform-events';
import {
  NOOP_TELEMETRY,
  createLogger,
  createMemorySink,
  runWithContext,
} from '@fixora/platform-observability';
import { createOutbox } from '@fixora/platform-outbox';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { startWorker } from './bootstrap.js';

/**
 * FIX-PROD-005: the real worker, real PostgreSQL and real Redis, with the switch
 * `ACCOUNT_ERASURE_DECISIONS_ENABLED` off and on. A request that is due and a person under a hold:
 * off, the request is recorded and nobody decides, and it stays undecided until engineering
 * publishes it again; on, the hold vetoes it and a released hold re-opens it. In both cases nothing
 * is erased, because no erasure pass is scheduled. The rules themselves are
 * `identity-deletion.integration.test.ts`'s.
 */

function required(name: 'DATABASE_URL' | 'REDIS_URL'): string {
  const value = process.env[name];
  if (value === undefined || value === '') throw new Error(`${name} must be set`);
  return value;
}

const SOURCE = (): Record<string, string> => ({
  APP_ENV: 'development',
  NODE_ENV: 'test',
  SERVICE_NAME: 'fixora-worker',
  SERVICE_VERSION: 'test',
  DATABASE_URL: required('DATABASE_URL'),
  REDIS_URL: required('REDIS_URL'),
  OUTBOX_DISPATCH_POLL_INTERVAL_MS: '100',
  OUTBOX_DISPATCH_BATCH_SIZE: '50',
  OUTBOX_DISPATCH_MAX_ATTEMPTS: '3',
  OUTBOX_DISPATCH_BACKOFF_BASE_MS: '100',
  OUTBOX_DISPATCH_BACKOFF_MAX_MS: '1000',
  OUTBOX_DISPATCH_PUBLISH_TIMEOUT_MS: '2000',
  RETENTION_EXPIRY_INTERVAL_MS: '3600000',
  RETENTION_EXPIRY_BATCH_SIZE: '500',
  RETENTION_EXPIRY_MAX_BATCHES_PER_RUN: '100',
  RETENTION_EXPIRY_RUN_BOUND_MS: '600000',
  POLICY_EFFECTIVE_DATE_INTERVAL_MS: '300000',
  POLICY_EFFECTIVE_DATE_RUN_BOUND_MS: '60000',
  EVENT_CONSUMER_CONCURRENCY: '4',
  EVENT_CONSUMER_MAX_ATTEMPTS: '5',
  EVENT_CONSUMER_BACKOFF_BASE_MS: '100',
  EVENT_CONSUMER_BACKOFF_MAX_MS: '200',
  EVENT_CONSUMER_JOB_TIMEOUT_MS: '6000',
  EVENT_CONSUMER_JOB_RETENTION_MS: '60000',
  ACCOUNT_DELETION_INTERVAL_MS: '86400000',
  ACCOUNT_DELETION_RUN_BOUND_MS: '60000',
});

const ADMIN = { type: 'user' as const, id: '0b8f2c3e-5d1a-4f6b-9c7d-2e4a6b8c0d1e' };
const APPROVER = { type: 'user' as const, id: '1c9a3d4f-6e2b-4a7c-8d8e-3f5b7c9d1e2f' };

describe('FIX-PROD-005 the account erasure decisions in the real worker', () => {
  const contracts = loadEventContracts({ repositoryRoot: findRepositoryRoot(process.cwd()) ?? '' });
  const outbox = createOutbox({ contracts });
  const logger = createLogger({
    identity: {
      service_name: 'fixora-worker',
      service_version: 'test',
      environment: 'development',
    },
    sink: createMemorySink(),
  });
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  const ta = (): DatabaseTestAdmin => {
    if (admin === undefined) throw new Error('not initialised');
    return admin;
  };
  const inTx = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> => {
    if (database === undefined) throw new Error('not initialised');
    const db = database;
    return runWithContext({ correlation_id: randomUUID(), request_id: randomUUID() }, () =>
      db.transaction(work),
    );
  };
  const commands = () => {
    if (database === undefined) throw new Error('not initialised');
    return createTrustRiskApplication({
      database,
      declared: createDeclaredPolicies([
        { definition: deletionVetoWindowPolicy, contextSchema: deletionVetoWindowContextSchema },
      ]),
      logger,
      telemetry: NOOP_TELEMETRY,
      outbox,
    }).commands;
  };

  /** Runs the real worker until `done`, then stops it; returns its log. */
  async function runWorker(extra: Record<string, string>, done: () => Promise<boolean>) {
    await ta().rows('DELETE FROM platform.scheduled_jobs'); // every job is due at the start
    const sink = createMemorySink();
    const controller = new AbortController();
    const running = startWorker({
      source: { ...SOURCE(), ...extra },
      signal: controller.signal,
      sink,
    });
    const deadline = Date.now() + 45_000;
    let reached = false;
    try {
      while (!reached && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 200));
        reached = await done();
      }
    } finally {
      controller.abort();
      await running;
    }
    expect(reached, 'the worker reached the expected state').toBe(true);
    const line = (message: string) => sink.records.find((record) => record.message === message);
    return {
      on: line('fixora-worker started: outbox dispatcher running')?.account_erasure_decisions,
      jobs: line('fixora-worker scheduler running')?.jobs as string[],
      consumers: line('fixora-worker consumer runner running')?.consumers as string[],
      finished: () =>
        sink.records
          .filter((record) => record.message === 'scheduled job finished')
          .map((record) => [record.job, record.outcome]),
      text: JSON.stringify(sink.records),
    };
  }

  /** A closed person whose deletion request is due, and the event the workflow publishes for it. */
  async function dueUser(): Promise<string> {
    const id = randomUUID();
    const now = new Date();
    await ta().rows("INSERT INTO identity.users (id, status) VALUES ($1, 'PENDING_VERIFICATION')", [
      id,
    ]);
    await ta().rows("UPDATE identity.users SET status = 'CLOSED' WHERE id = $1", [id]);
    await ta().rows('INSERT INTO identity.user_profiles (user_id) VALUES ($1)', [id]);
    await ta().rows(
      "INSERT INTO identity.deletion_requests (user_id, requested_at, origin) VALUES ($1, $2, 'CLOSURE')",
      [id, now],
    );
    await ta().rows(
      "UPDATE identity.deletion_requests SET state = 'DUE', due_at = $2 WHERE user_id = $1",
      [id, now],
    );
    return id;
  }
  const publishDue = (userId: string) =>
    inTx((tx) =>
      outbox.append(tx, {
        event_type: 'fixora.customer_identity.user_deletion_due',
        event_version: 1,
        producer: 'customer-identity',
        aggregate_type: 'User',
        aggregate_id: userId,
        occurred_at: new Date(),
        actor_type: 'user',
        actor_id: ADMIN.id,
        market_id: null,
        causation_id: null,
        payload: { user_id: userId, effective_at: new Date().toISOString() },
      }),
    );
  const placeHold = (userId: string) =>
    inTx((tx) =>
      commands().placeRetentionHold(tx, {
        subject: { type: 'user', id: userId },
        kind: 'legal',
        reason: 'Fixture hold',
        actor: ADMIN,
      }),
    );
  const intentOf = async (userId: string) =>
    (
      await ta().rows<{ state: string; generation: number }>(
        'SELECT state, generation FROM identity.deletion_intents WHERE user_id = $1',
        [userId],
      )
    )[0];
  const decisionsOf = async (userId: string) =>
    (
      await ta().rows<{ generation: number; decision: string }>(
        'SELECT generation, decision FROM risk.deletion_decisions WHERE subject_user_id = $1 ORDER BY generation',
        [userId],
      )
    ).map((row) => [row.generation, row.decision]);
  const erased = async (userId: string) =>
    (
      await ta().rows<{ erased: boolean }>(
        'SELECT erased_at IS NOT NULL AS erased FROM identity.users WHERE id = $1',
        [userId],
      )
    )[0]?.erased;
  /** How many domains answered ACCOUNT_ERASURE_REQUESTED: the event did reach the consumers. */
  const heldReports = async (userId: string) =>
    Number(
      (
        await ta().rows<{ n: string }>(
          "SELECT count(*) AS n FROM platform.audit_events WHERE action = 'account-erasure.held' AND resource_id = $1",
          [userId],
        )
      )[0]?.n,
    );

  beforeAll(async () => {
    database = createDatabase({
      lockWaitMs: 'none',
      config: { DATABASE_URL: new SecretValue(required('DATABASE_URL')) },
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

  test('off: the request is recorded, nobody decides on it and nothing is erased', async () => {
    const user = await dueUser();
    await placeHold(user);
    await publishDue(user);
    const run = await runWorker({}, async () => (await heldReports(user)) >= 6);
    expect(await intentOf(user)).toEqual({ state: 'REQUESTED', generation: 1 });
    expect(run.on).toBe(false);
    expect(run.jobs).not.toContain(DELETION_SWEEP_JOB_NAME);
    expect(run.consumers).not.toContain(IDENTITY_DELETION_REQUESTED_CONSUMER);
    expect(await decisionsOf(user)).toEqual([]);
    expect(await erased(user)).toBe(false);
  });

  test('on: a hold vetoes, a released hold starts the check again, and nothing is erased', async () => {
    const versions = commands();
    const created = await inTx((tx) =>
      versions.createPolicyVersion(tx, {
        policyName: deletionVetoWindowPolicy.name,
        scope: {},
        values: { vetoWindowHours: 24 },
        effectiveFrom: null,
        effectiveTo: null,
        actor: ADMIN,
      }),
    );
    const validated = await inTx((tx) =>
      versions.validatePolicyVersion(tx, {
        versionId: created.policy_version_id,
        expectedVersion: created.version,
        actor: ADMIN,
      }),
    );
    const approved = await inTx((tx) =>
      versions.approvePolicyVersion(tx, {
        versionId: created.policy_version_id,
        expectedVersion: validated.version,
        reason: 'Reviewed at the policy board',
        environment: 'staging',
        approverIsSoleHolder: false,
        actor: APPROVER,
      }),
    );
    await inTx((tx) =>
      versions.activatePolicyVersion(tx, {
        environment: 'development' as const,
        versionId: created.policy_version_id,
        expectedVersion: approved.version,
        reason: 'Reviewed at the policy board',
        actor: APPROVER,
      }),
    );

    const on = { ACCOUNT_ERASURE_DECISIONS_ENABLED: 'true' };
    const user = await dueUser();
    const hold = await placeHold(user);
    await publishDue(user);
    const first = await runWorker(on, async () => (await intentOf(user))?.state === 'VETOED');
    expect(first.on).toBe(true);
    expect(first.consumers).toContain(IDENTITY_DELETION_REQUESTED_CONSUMER);
    expect(first.jobs).toContain(DELETION_SWEEP_JOB_NAME);
    // still no erasure pass: this switch decides, it does not erase
    expect(first.jobs.filter((name) => /erasure|hard-delete/.test(name))).toEqual([]);
    expect(await decisionsOf(user)).toEqual([[1, 'VETOED']]);

    await inTx((tx) =>
      versions.releaseRetentionHold(tx, {
        holdId: hold.hold_id,
        expectedVersion: hold.version,
        reason: 'Fixture release',
        actor: ADMIN,
      }),
    );
    // the sweep re-opens, Identity asks again, the consumer records the second check with its window
    const second = await runWorker(on, async () => (await decisionsOf(user)).length === 2);
    expect(second.finished()).toContainEqual([DELETION_SWEEP_JOB_NAME, 'succeeded']);
    expect(await decisionsOf(user)).toEqual([
      [1, 'REOPENED'],
      [2, 'PENDING'],
    ]);
    expect(await intentOf(user)).toEqual({ state: 'REQUESTED', generation: 2 });
    expect(await erased(user)).toBe(false);
  });
});
