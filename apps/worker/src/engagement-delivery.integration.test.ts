import { randomUUID } from 'node:crypto';

import {
  composeEngagementApplication,
  createEngagementWorker,
  validateDeliverySettings,
} from '@fixora/domain-engagement/application';
import { SecretValue } from '@fixora/platform-config';
import { type Database, createDatabase } from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
} from '@fixora/platform-database/testing';
import {
  SYSTEM_ACTORS,
  findRepositoryRoot,
  loadEventContracts,
  systemActorId,
} from '@fixora/platform-events';
import {
  NOOP_TELEMETRY,
  createLogger,
  createMemorySink,
  runWithContext,
} from '@fixora/platform-observability';
import { createOutbox } from '@fixora/platform-outbox';
import { EVENT_DISPATCH_JOB, type EventJob } from '@fixora/platform-queues';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { createConsumerRouter } from './consumers.js';

/**
 * FIX-ENG-004 AC-2 and AC-4 through the worker's consumer runner on a REAL PostgreSQL: a
 * `PRIVACY_EXPORT_READY` event recorded in the real outbox is delivered to Engagement's notice
 * consumer by the router (twice: one notice); the delivery then fails at the channel and the
 * RetryDelivery job ends the notice `FAILED_FINAL`, escalated, with `NOTIFICATION_FAILED` published,
 * while the business record that triggered it (the export request) and its account are unchanged
 * (invariant 3). Customer & Identity's answer is a stand-in (the real adapter is the API suite's).
 * FIX-ENG-005 plan D-10: a forged job is recorded at once and never applied (a poison message the
 * router refuses); a delivery whose Customer & Identity read keeps failing is retried, never
 * acknowledged, creates nothing and, its attempts spent, is recorded per consumer in
 * `platform.job_failures`; once the read answers, the redelivery applies and resolves the row.
 */
function databaseUrl(): string {
  const value = process.env.DATABASE_URL;
  if (value === undefined || value === '') throw new Error('DATABASE_URL must be set');
  return value;
}
const IDENTITY = {
  service_name: 'fixora-worker',
  service_version: 'test',
  environment: 'development' as const,
};
const READY = 'fixora.customer_identity.privacy_export_ready';

describe('FIX-ENG-004: a notice through the worker, and a delivery failure that touches nothing else', () => {
  const logger = createLogger({ identity: IDENTITY, sink: createMemorySink(), level: 'debug' });
  const contracts = loadEventContracts({ repositoryRoot: findRepositoryRoot(process.cwd()) ?? '' });
  const outbox = createOutbox({ contracts });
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
  const unit = <T>(work: () => Promise<T>): Promise<T> =>
    runWithContext({ correlation_id: randomUUID(), request_id: randomUUID() }, work);
  // a minute ahead of the database clock (every stamped instant is after created_at)
  const now = new Date(Date.now() + 60_000);
  const settings = validateDeliverySettings(
    { intervalMs: 60_000, runBoundMs: 45_000, pageSize: 100 },
    {
      maxAttempts: 1,
      settingsVersion: 1,
      backoffBaseMs: 60_000,
      backoffMaxMs: 900_000,
      staleSentAfterMs: 900_000,
    },
  );
  /** FIX-ENG-005: Customer & Identity's read fails while set (an outage of the decision pool). */
  let identityDown: Error | undefined;
  const deps = () => ({
    database: db(),
    logger,
    telemetry: NOOP_TELEMETRY,
    outbox,
    clock: () => now,
    contactFacts: {
      contactFacts: () =>
        identityDown === undefined
          ? Promise.resolve({ consent: 'NOT_REQUIRED', preference: 'ENABLED' })
          : Promise.reject(identityDown),
    },
  });
  const worker = () =>
    createEngagementWorker({ ...deps(), jobs: settings.jobs, retry: settings.retry });
  const run = (job: ReturnType<typeof worker>['retryDeliveryJob']) =>
    unit(() =>
      job.run({
        signal: new AbortController().signal,
        correlationId: randomUUID(),
        runBoundMs: 45_000,
        boundReached: () => false,
      }),
    );

  beforeAll(async () => {
    database = createDatabase({
      lockWaitMs: 'none',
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

  test('one notice per event through the router; a forced failure ends FAILED_FINAL, escalated, and the export request is unchanged', async () => {
    const me = randomUUID();
    await ta().rows("INSERT INTO identity.users (id, status) VALUES ($1, 'PENDING_VERIFICATION')", [
      me,
    ]);
    await ta().rows("UPDATE identity.users SET status = 'ACTIVE' WHERE id = $1", [me]);
    const exportId = randomUUID();
    await ta().rows(
      'INSERT INTO identity.export_requests (id, user_id, requested_at) VALUES ($1, $2, now())',
      [exportId, me],
    );
    const business = () =>
      ta().rows<{ state: string; updated: string; user: string }>(
        `SELECT r.state, r.updated_at::text AS updated, u.status || u.updated_at::text AS user
           FROM identity.export_requests r JOIN identity.users u ON u.id = r.user_id WHERE r.id = $1`,
        [exportId],
      );
    // the catalogue template a platform administrator wrote
    const w = worker();
    const templateId = randomUUID();
    await ta().rows(
      "INSERT INTO engagement.message_templates (id, template_key, channel) VALUES ($1, 'PRIVACY_EXPORT_READY', 'IN_APP')",
      [templateId],
    );
    await ta().rows(
      `INSERT INTO engagement.template_versions (message_template_id, channel, version_number, subject_text, body_text)
       VALUES ($1, 'IN_APP', 1, 'Your copy is ready', 'You have an update in Fixora.')`,
      [templateId],
    );
    // the event as PrivacyExportPreparation publishes it, in the real outbox
    await unit(() =>
      db().transaction((tx) =>
        outbox.append(tx, {
          event_type: READY,
          event_version: 1,
          producer: 'customer-identity',
          aggregate_type: 'ExportRequest',
          aggregate_id: exportId,
          occurred_at: new Date(),
          actor_type: 'system',
          actor_id: systemActorId('customer-identity.privacy-export-assembly', SYSTEM_ACTORS),
          market_id: null,
          causation_id: null,
          payload: { export_id: exportId, user_id: me, ready_at: new Date().toISOString() },
        }),
      ),
    );
    const before = await business();
    const [row] = await ta().rows<{
      id: string;
      payload_json: Record<string, unknown>;
      metadata_json: { producer: string; schema: string };
      occurred_at: Date;
      recorded_at: Date;
      actor_type: 'user' | 'system' | 'anonymous';
      actor_id: string;
      correlation_id: string;
    }>(
      'SELECT id, payload_json, metadata_json, occurred_at, recorded_at, actor_type, actor_id, correlation_id FROM platform.outbox_events WHERE event_type = $1',
      [READY],
    );
    if (row === undefined) throw new Error('no event');
    const job: EventJob = {
      id: row.id,
      name: EVENT_DISPATCH_JOB,
      data: {
        event_id: row.id,
        event_type: READY,
        event_version: 1,
        aggregate_type: 'ExportRequest',
        aggregate_id: exportId,
        occurred_at: row.occurred_at.toISOString(),
        recorded_at: row.recorded_at.toISOString(),
        actor_type: row.actor_type,
        actor_id: row.actor_id,
        market_id: null,
        correlation_id: row.correlation_id,
        causation_id: null,
        payload: row.payload_json,
        metadata: row.metadata_json,
      },
      attempt: 1,
      final: false,
    };
    const router = createConsumerRouter({
      database: db(),
      contracts,
      consumers: w.consumers,
      logger,
      telemetry: NOOP_TELEMETRY,
      statementTimeoutMs: 5_000,
    });
    await router.process(job);
    await router.process({ ...job, attempt: 2 });
    const notices = await ta().rows<{ id: string; state: string }>(
      'SELECT id, state FROM engagement.notifications WHERE recipient_user_id = $1',
      [me],
    );
    expect(notices.map((n) => n.state)).toEqual(['QUEUED']);
    const id = notices[0]?.id ?? '';
    expect(await business()).toEqual(before);
    // the forced failure: the first send, then the channel answers FAILED_TRANSIENT (a channel that
    // can fail stands in for FIX-ENG-006's), through the domain's own commands
    const app = composeEngagementApplication(deps());
    const sender = {
      type: 'system' as const,
      id: systemActorId('engagement.send-notification', SYSTEM_ACTORS),
    };
    const sent = await unit(() =>
      db().transaction((tx) =>
        app.commands.sendMessage(tx, {
          actor: sender,
          operationId: randomUUID(),
          notificationId: id,
        }),
      ),
    );
    await unit(() =>
      db().transaction((tx) =>
        app.commands.recordDeliveryStatus(tx, {
          actor: sender,
          operationId: randomUUID(),
          notificationId: id,
          deliveryAttemptId: sent.data.delivery_attempt_id,
          outcome: 'FAILED_TRANSIENT',
        }),
      ),
    );
    // the retry budget of this test is one attempt: the job ends it FAILED_FINAL, escalated
    expect((await run(w.retryDeliveryJob)).outcome).toBe('succeeded');
    const [final] = await ta().rows<{ state: string }>(
      'SELECT state FROM engagement.notifications WHERE id = $1',
      [id],
    );
    expect(final?.state).toBe('FAILED_FINAL');
    // recorded_at can tie at the millisecond across the two writes: the final one sorts last
    const failed = await ta().rows<{ payload_json: Record<string, unknown> }>(
      "SELECT payload_json FROM platform.outbox_events WHERE aggregate_id = $1 AND event_type = 'fixora.engagement.notification_failed' ORDER BY recorded_at, (payload_json->>'final')::boolean",
      [id],
    );
    expect(failed.map((e) => e.payload_json)).toEqual([
      expect.objectContaining({ final: false, outcome_code: 'FAILED_TRANSIENT' }),
      expect.objectContaining({
        final: true,
        final_reason: 'RETRY_BUDGET_EXHAUSTED',
        escalate: true,
      }),
    ]);
    // invariant 3: the business record and its account are untouched; nothing is parked
    expect(await business()).toEqual(before);
    expect(await ta().rows('SELECT 1 FROM platform.job_failures')).toEqual([]);
  });
  test('FIX-ENG-005 D-10: a forged job is recorded at once and never applied; a delivery whose Customer & Identity read keeps failing is exhausted and recorded per consumer, never acknowledged; once the read answers, it applies once', async () => {
    const me = randomUUID();
    await ta().rows("INSERT INTO identity.users (id, status) VALUES ($1, 'PENDING_VERIFICATION')", [
      me,
    ]);
    await ta().rows("UPDATE identity.users SET status = 'ACTIVE' WHERE id = $1", [me]);
    const exportId = randomUUID();
    await ta().rows(
      'INSERT INTO identity.export_requests (id, user_id, requested_at) VALUES ($1, $2, now())',
      [exportId, me],
    );
    const w = worker();
    const router = createConsumerRouter({
      database: db(),
      contracts,
      consumers: w.consumers,
      logger,
      telemetry: NOOP_TELEMETRY,
      statementTimeoutMs: 5_000,
    });
    const engagementRows = async () =>
      JSON.stringify([
        await ta().rows(
          'SELECT id, state FROM engagement.notifications WHERE recipient_user_id = $1',
          [me],
        ),
        await ta().rows(
          "SELECT count(*)::int AS n FROM platform.audit_events WHERE action LIKE 'engagement.%'",
        ),
      ]);
    const failures = (jobId: string) =>
      ta().rows<{ job_type: string; last_error_code: string; status: string }>(
        'SELECT job_type, last_error_code, status FROM platform.job_failures WHERE job_id = $1 ORDER BY job_type',
        [jobId],
      );
    // a poison message: a job no outbox row stands behind, with a payload no contract admits
    const forgedId = randomUUID();
    const forged: EventJob = {
      id: forgedId,
      name: EVENT_DISPATCH_JOB,
      data: {
        event_id: forgedId,
        event_type: READY,
        event_version: 1,
        aggregate_type: 'ExportRequest',
        aggregate_id: exportId,
        occurred_at: new Date().toISOString(),
        recorded_at: new Date().toISOString(),
        actor_type: 'system',
        actor_id: systemActorId('customer-identity.privacy-export-assembly', SYSTEM_ACTORS),
        market_id: null,
        correlation_id: randomUUID(),
        causation_id: null,
        payload: { export_id: exportId, user_id: 'not-a-uuid' },
        metadata: { producer: 'customer-identity', schema: `${READY}.v1` },
      },
      attempt: 1,
      final: false,
    };
    const before = await engagementRows();
    await router.process(forged);
    expect((await failures(forgedId)).map((f) => [f.job_type, f.last_error_code])).toEqual([
      ['event-router', 'EVENT_CONTRACT_VIOLATION'],
    ]);
    expect(await engagementRows()).toBe(before);
    // a real event whose recipient check cannot be read: retried, then recorded, never acknowledged
    await unit(() =>
      db().transaction((tx) =>
        outbox.append(tx, {
          event_type: READY,
          event_version: 1,
          producer: 'customer-identity',
          aggregate_type: 'ExportRequest',
          aggregate_id: exportId,
          occurred_at: new Date(),
          actor_type: 'system',
          actor_id: systemActorId('customer-identity.privacy-export-assembly', SYSTEM_ACTORS),
          market_id: null,
          causation_id: null,
          payload: { export_id: exportId, user_id: me, ready_at: new Date().toISOString() },
        }),
      ),
    );
    const [row] = await ta().rows<{
      id: string;
      payload_json: Record<string, unknown>;
      metadata_json: { producer: string; schema: string };
      occurred_at: Date;
      recorded_at: Date;
      actor_type: 'user' | 'system' | 'anonymous';
      actor_id: string;
      correlation_id: string;
    }>(
      'SELECT id, payload_json, metadata_json, occurred_at, recorded_at, actor_type, actor_id, correlation_id FROM platform.outbox_events WHERE event_type = $1 AND aggregate_id = $2',
      [READY, exportId],
    );
    if (row === undefined) throw new Error('no event');
    const job: EventJob = {
      id: row.id,
      name: EVENT_DISPATCH_JOB,
      data: {
        event_id: row.id,
        event_type: READY,
        event_version: 1,
        aggregate_type: 'ExportRequest',
        aggregate_id: exportId,
        occurred_at: row.occurred_at.toISOString(),
        recorded_at: row.recorded_at.toISOString(),
        actor_type: row.actor_type,
        actor_id: row.actor_id,
        market_id: null,
        correlation_id: row.correlation_id,
        causation_id: null,
        payload: row.payload_json,
        metadata: row.metadata_json,
      },
      attempt: 1,
      final: false,
    };
    identityDown = new Error('timeout exceeded when trying to connect');
    let last: unknown;
    try {
      for (let attempt = 1; attempt <= 3; attempt += 1) {
        last = await router.process({ ...job, attempt, final: attempt === 3 }).then(
          () => undefined,
          (error: unknown) => error,
        );
        expect(last, `attempt ${String(attempt)}`).toMatchObject({
          code: 'ENGAGEMENT_PORT_UNAVAILABLE',
        });
      }
      await router.onExhausted({ ...job, attempt: 3, final: true }, last);
    } finally {
      identityDown = undefined;
    }
    expect(await failures(row.id)).toEqual([
      {
        job_type: 'event-consumer:engagement.privacy-export-ready',
        last_error_code: 'ENGAGEMENT_PORT_UNAVAILABLE',
        status: 'open',
      },
    ]);
    expect(await engagementRows()).toBe(before);
    // the read answers again: the redelivery applies once and the recorded failure is resolved
    await router.process({ ...job, attempt: 4 });
    await router.process({ ...job, attempt: 5 });
    const notices = await ta().rows<{ state: string }>(
      'SELECT state FROM engagement.notifications WHERE recipient_user_id = $1',
      [me],
    );
    expect(notices.map((n) => n.state)).toEqual(['QUEUED']);
    expect((await failures(row.id)).map((f) => f.status)).not.toContain('open');
  });
});
