import { randomUUID } from 'node:crypto';

import { createTrustRiskWorker } from '@fixora/domain-trust-risk/application';
import { type Database, createDatabase } from '@fixora/platform-database';
import { SecretValue } from '@fixora/platform-config';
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
import { type Outbox, createOutbox } from '@fixora/platform-outbox';
import { EVENT_DISPATCH_JOB, type EventJob } from '@fixora/platform-queues';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { createConsumerRouter } from './consumers.js';

/**
 * FIX-RISK-006 AC-01, AC-02 and the failure flows through the worker's consumer router (the
 * FIX-ID-004 runner) against a real PostgreSQL, with no queue: a `SAFETY_ESCALATED` event appended
 * to the real outbox by its publisher is applied by `trust-risk.safety-escalated` exactly as the
 * runner applies it (the envelope validated against the registered contract and found in the
 * outbox, one transaction under `consumeOnce`, the event's correlation, the event as causation).
 * A duplicate creates nothing; an envelope the registered schema refuses is recorded as a contract
 * violation and applies nothing; a consumer that fails on its last attempt appears in
 * `platform.job_failures` (the ops fallback) and the redelivery resolves it.
 */

const IDENTITY = {
  service_name: 'fixora-worker',
  service_version: 'test',
  environment: 'development' as const,
};
const CONSUMER = 'trust-risk.safety-escalated';
const CONSUMER_ID = systemActorId(CONSUMER, SYSTEM_ACTORS);
const AI_WORKER = systemActorId('diagnosis.ai-worker', SYSTEM_ACTORS);

function databaseUrl(): string {
  const value = process.env.DATABASE_URL;
  if (value === undefined || value === '') throw new Error('DATABASE_URL must be set');
  return value;
}

describe('FIX-RISK-006 the SAFETY_ESCALATED consumer through the worker router', () => {
  const sink = createMemorySink();
  const logger = createLogger({ identity: IDENTITY, sink, level: 'debug' });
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

  const routerOver = (over: Outbox) =>
    createConsumerRouter({
      database: db(),
      contracts,
      consumers: createTrustRiskWorker({ logger, telemetry: NOOP_TELEMETRY, outbox: over })
        .consumers,
      logger,
      telemetry: NOOP_TELEMETRY,
      statementTimeoutMs: 5_000,
    });

  /** `SAFETY_ESCALATED` as Diagnosis appends it; returns the stored envelope as a dispatched job. */
  async function escalate(
    change: { caseId?: string; analysisId?: string; payload?: Record<string, unknown> } = {},
  ) {
    const caseId = change.caseId ?? randomUUID();
    const correlation = randomUUID();
    const envelope = await runWithContext({ correlation_id: correlation }, () =>
      db().transaction((tx) =>
        outbox.append(tx, {
          event_type: 'fixora.diagnosis_ai.safety_escalated',
          event_version: 1,
          producer: 'diagnosis-ai',
          aggregate_type: 'DiagnosticCase',
          aggregate_id: caseId,
          occurred_at: new Date(),
          actor_type: 'system',
          actor_id: AI_WORKER,
          market_id: null,
          causation_id: null,
          payload: {
            diagnostic_case_id: caseId,
            case_version: 2,
            analysis_id: change.analysisId ?? randomUUID(),
            case_status: 'REVIEW_REQUIRED',
            model_version_id: randomUUID(),
            prompt_version_id: randomUUID(),
            rule_version_id: randomUUID(),
            safety_finding_ids: [randomUUID()],
            safety_check_id: null,
            ...change.payload,
          },
        }),
      ),
    );
    const job = (attempt = 1, final = false): EventJob => ({
      id: envelope.event_id,
      name: EVENT_DISPATCH_JOB,
      data: envelope,
      attempt,
      final,
    });
    return { caseId, correlation, envelope, job };
  }

  const findings = (caseId: string) =>
    ta().rows<{ id: string; status: string; severity: string; source_event_id: string }>(
      'SELECT id, status, severity, source_event_id FROM risk.risk_findings WHERE subject_id = $1',
      [caseId],
    );
  const created = (findingId: string) =>
    ta().rows<{ correlation_id: string; causation_id: string; actor_id: string }>(
      "SELECT correlation_id, causation_id, actor_id FROM platform.outbox_events WHERE aggregate_id = $1 AND event_type = 'fixora.trust_risk.risk_finding_created'",
      [findingId],
    );
  const failures = (jobType: string, jobId: string) =>
    ta().rows<{ status: string; last_error_code: string }>(
      'SELECT status, last_error_code FROM platform.job_failures WHERE job_type = $1 AND job_id = $2',
      [jobType, jobId],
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

  test('the router routes SAFETY_ESCALATED to the Trust & Risk consumer', () => {
    expect(routerOver(outbox).routes).toEqual({
      'fixora.diagnosis_ai.safety_escalated': [CONSUMER],
      // FIX-RISK-010 D-8: the second Trust & Risk consumer, one block per expired credential
      'fixora.marketplace_supply.credential_expired': ['trust-risk.credential-expired'],
      // FIX-RISK-011 D-6: the three payment consumers, record only (OD-W6-22)
      'fixora.commerce.payment_authorization_failed': ['trust-risk.payment-authorization-failed'],
      'fixora.commerce.payment_capture_failed': ['trust-risk.payment-capture-failed'],
      'fixora.commerce.payment_captured': ['trust-risk.payment-captured'],
    });
  });

  test('AC-01: one escalation creates one finding and one RISK_FINDING_CREATED, under the event correlation', async () => {
    const event = await escalate();
    await routerOver(outbox).process(event.job());
    const rows = await findings(event.caseId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      status: 'OPEN',
      severity: 'unclassified',
      source_event_id: event.envelope.event_id,
    });
    const events = await created(rows[0]?.id ?? '');
    expect(events).toEqual([
      {
        correlation_id: event.correlation,
        causation_id: event.envelope.event_id,
        actor_id: CONSUMER_ID,
      },
    ]);
  });

  test('AC-02: a duplicate delivery creates nothing new', async () => {
    const event = await escalate();
    const router = routerOver(outbox);
    await router.process(event.job());
    await router.process(event.job(2));
    const rows = await findings(event.caseId);
    expect(rows).toHaveLength(1);
    expect(await created(rows[0]?.id ?? '')).toHaveLength(1);
  });

  test('a second event for the same case and analysis creates nothing new', async () => {
    const caseId = randomUUID();
    const analysisId = randomUUID();
    const router = routerOver(outbox);
    await router.process((await escalate({ caseId, analysisId })).job());
    await router.process((await escalate({ caseId, analysisId })).job());
    expect(await findings(caseId)).toHaveLength(1);
  });

  test('an envelope the registered schema refuses is recorded as a contract violation and applies nothing', async () => {
    const event = await escalate();
    const bad: EventJob = {
      ...event.job(),
      data: {
        ...event.envelope,
        payload: { ...event.envelope.payload, diagnostic_case_id: 'not-a-uuid' },
      },
    };
    await routerOver(outbox).process(bad);
    expect(await findings(event.caseId)).toEqual([]);
    expect(await failures('event-router', bad.id)).toEqual([
      { status: 'open', last_error_code: 'EVENT_CONTRACT_VIOLATION' },
    ]);
  });

  test('an event that is not in the outbox is refused, not applied (Redis is non-authoritative)', async () => {
    const event = await escalate();
    const forged: EventJob = {
      ...event.job(),
      id: randomUUID(),
      data: {
        ...event.envelope,
        event_id: randomUUID(),
      },
    };
    await routerOver(outbox).process(forged);
    expect(await findings(event.caseId)).toEqual([]);
    expect(await failures('event-router', forged.id)).toHaveLength(1);
  });

  test('a consumer that fails is retried, recorded on the last attempt (ops fallback) and resolved by the redelivery', async () => {
    const event = await escalate();
    const failing: Outbox = {
      append: () => Promise.reject(new Error('fixture: the outbox insert failed')),
    };
    const broken = routerOver(failing);
    await expect(broken.process(event.job(1))).rejects.toThrow('fixture');
    await broken.onExhausted(event.job(2, true), new Error('fixture'));
    expect(await findings(event.caseId)).toEqual([]);
    expect(await failures(`event-consumer:${CONSUMER}`, event.envelope.event_id)).toEqual([
      { status: 'open', last_error_code: 'UNKNOWN' },
    ]);
    // the redelivery after the fault is fixed applies the event and resolves the failure
    await routerOver(outbox).process(event.job(3));
    expect(await findings(event.caseId)).toHaveLength(1);
    expect(await failures(`event-consumer:${CONSUMER}`, event.envelope.event_id)).toEqual([
      expect.objectContaining({ status: 'resolved' }),
    ]);
  });
});
