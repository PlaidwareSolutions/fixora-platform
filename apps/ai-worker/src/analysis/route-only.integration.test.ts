import { randomUUID } from 'node:crypto';

import type { EventEnvelope } from '@fixora/event-types';
import {
  type DiagnosisApplication,
  type MediaLimits,
  createDiagnosisApplication,
  createStaticMediaConsent,
  createStaticSafetyPolicy,
} from '@fixora/domain-diagnosis-ai/application';
import { SecretValue } from '@fixora/platform-config';
import {
  type Database,
  type Transaction,
  createDatabase,
  databaseSection,
} from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
} from '@fixora/platform-database/testing';
import { isAppError } from '@fixora/platform-errors';
import { findRepositoryRoot, loadEventContracts } from '@fixora/platform-events';
import {
  createLogger,
  createMemorySink,
  createTelemetry,
  runWithContext,
} from '@fixora/platform-observability';
import { createMemoryExporter } from '@fixora/platform-observability/testing';
import { createOutbox } from '@fixora/platform-outbox';
import { type OutboxEventRow, readOutboxEvents } from '@fixora/platform-outbox/testing';
import type { EventJob } from '@fixora/platform-queues';
import { createMemoryObjectStore } from '@fixora/platform-storage/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { createRouteOnlyOrchestrator } from './orchestrator.js';
import {
  CASE_SUBMITTED_EVENT_TYPE,
  ORCHESTRATOR_JOB_TYPE,
  createCaseJobProcessor,
} from './processor.js';
import { confirmed } from '../test-support/safety-statements.js';

/**
 * FIX-DIAG-009 plan D-2, D-3 against PostgreSQL: the route-only orchestrator (no provider exists in
 * this composition) drives a submitted case to a person. Held for a person: waits for its media, then
 * `REVIEW_REQUIRED`; refused: at once; a case whose check allows: the failure route, never analysed;
 * repeats and stale deliveries change nothing. Media is made final by the test (the media pipeline has
 * its own suites; `media/real-adapters.integration.test.ts` runs both together).
 */
function required(): string {
  const raw = process.env.DATABASE_URL;
  if (raw === undefined || raw === '') {
    throw new Error('DATABASE_URL must be set; the route-only suite fails closed without it');
  }
  const outcome = databaseSection.fields.DATABASE_URL.spec.parse(raw);
  if (!outcome.ok) throw new Error(`DATABASE_URL ${outcome.reason}`);
  return raw;
}

function must<T>(value: T | undefined): T {
  if (value === undefined) throw new Error('expected a value');
  return value;
}

const LIMITS: MediaLimits = {
  allowedContentTypes: ['video/mp4'],
  maxSizeBytes: 1_000_000,
  maxAssetsPerCase: 20,
  maxDurationSeconds: 60,
};
const ALLOW = {
  policyName: 'diagnosis.safety-check',
  policyVersion: 'v1',
  outcome: 'allow',
  reasonCodes: ['NO_REVIEW_REQUIRED_BY_VERSION'],
} as const;
const DENY = {
  policyName: 'diagnosis.safety-check',
  policyVersion: 'v2',
  outcome: 'deny',
  reasonCodes: ['TEST_REASON'],
} as const;
const NO_POLICY = 'NO_ACTIVE_POLICY' as const;

describe('FIX-DIAG-009 route-only orchestration against PostgreSQL', () => {
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  const store = createMemoryObjectStore({ ttlSeconds: 900 });
  const consent = createStaticMediaConsent();
  const safety = createStaticSafetyPolicy();
  const identity = {
    service_name: 'fixora-ai-worker',
    service_version: 'test',
    environment: 'staging',
  } as const;
  const sink = createMemorySink();
  const logger = createLogger({ identity, sink, level: 'debug' });
  const exporter = createMemoryExporter();
  const telemetry = createTelemetry({ identity, exporter });
  const contracts = loadEventContracts({
    repositoryRoot: must(findRepositoryRoot(process.cwd())),
  });
  const db = (): Database => must(database);
  const inTx = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
    runWithContext({ correlation_id: randomUUID(), request_id: randomUUID() }, () =>
      db().transaction(work),
    );
  let diagnosis!: DiagnosisApplication;

  const processor = () =>
    createCaseJobProcessor({
      database: db(),
      contracts,
      orchestrator: createRouteOnlyOrchestrator({ database: db(), diagnosis, logger, telemetry }),
      logger,
      telemetry,
    });

  beforeAll(async () => {
    database = createDatabase({
      lockWaitMs: 'none',
      config: { DATABASE_URL: new SecretValue(required()) },
      logger: createLogger({ identity, sink: createMemorySink() }),
    });
    admin = createDatabaseTestAdmin(database, {
      applyBundledMigrations: true,
      tables: BUNDLED_MIGRATION_TABLES,
      functions: BUNDLED_MIGRATION_FUNCTIONS,
    });
    await admin.assertDedicated();
    await admin.tearDown();
    await admin.setUp();
    diagnosis = createDiagnosisApplication({
      database: db(),
      logger,
      telemetry,
      outbox: createOutbox({ contracts }),
      governance: {
        settings: { maxEvidenceReturns: 1, maxWaitSeconds: null },
        mediaLimits: LIMITS,
      },
      consent,
      safety,
      objectStore: store,
    });
  });

  afterAll(async () => {
    try {
      await admin?.tearDown();
    } finally {
      await database?.close();
    }
  });

  const caseState = async (caseId: string) =>
    must(
      (
        await db().transaction((tx) =>
          tx.query<{ status: string; version: number }>(
            'SELECT status, version FROM diagnosis.diagnostic_cases WHERE id = $1',
            [caseId],
          ),
        )
      ).rows[0],
    );
  const rowsOf = (caseId: string): Promise<readonly OutboxEventRow[]> =>
    readOutboxEvents(db(), { aggregateId: caseId });
  const typesOf = async (caseId: string): Promise<string[]> =>
    (await rowsOf(caseId)).map((r) => r.event_type.replace('fixora.diagnosis_ai.', ''));
  const count = async (sql: string, params: unknown[]): Promise<number> =>
    Number(
      must((await db().transaction((tx) => tx.query<{ n: string }>(sql, params as never))).rows[0])
        .n,
    );
  const analyses = (caseId: string) =>
    count('SELECT count(*) AS n FROM diagnosis.ai_analyses WHERE diagnostic_case_id = $1', [
      caseId,
    ]);
  const setMedia = (assetId: string, status: 'PROCESSED' | 'FAILED') =>
    inTx((tx) =>
      tx.query(
        'UPDATE diagnosis.media_assets SET processing_status = $2, processing_failure_code = $3 WHERE id = $1',
        [assetId, status, status === 'FAILED' ? 'MEDIA_VALIDATION_FAILED' : null],
      ),
    );

  async function submitted(
    policy: typeof ALLOW | typeof DENY | typeof NO_POLICY,
    final: 'PROCESSED' | 'UPLOADED',
  ) {
    const script = (): void => {
      if (policy === NO_POLICY) safety.scriptNoActivePolicy();
      else safety.script(policy);
    };
    safety.script(ALLOW);
    const userId = randomUUID();
    consent.grant(userId, { mediaCapture: true, audioNarration: true });
    const context = {
      propertyId: randomUUID(),
      householdId: randomUUID(),
      version: 3,
      scope: { geography: { country: 'US', state: 'TX', market: 'houston' } },
      archived: false,
      hasEquipment: () => Promise.resolve(true),
    };
    const actor = { type: 'user', userId } as const;
    const created = await inTx((tx) =>
      diagnosis.commands
        .createDiagnosticCase(tx, { actor, body: {}, propertyContext: context })
        .then(confirmed(tx)),
    );
    const caseId = created.data.diagnostic_case_id;
    const asked = await inTx((tx) =>
      diagnosis.commands.requestMediaUpload(tx, {
        propertyContext: context,
        actor,
        operationId: randomUUID(),
        caseId,
        body: { content_type: 'video/mp4', size_bytes: 500, purpose: 'diagnostic_original' },
      }),
    );
    store.put(`diagnostics/${caseId}/original/${asked.data.asset_id}`, {
      contentType: 'video/mp4',
      sizeBytes: 500,
    });
    await inTx((tx) =>
      diagnosis.commands.confirmMediaUpload(tx, {
        actor,
        operationId: randomUUID(),
        caseId,
        assetId: asked.data.asset_id,
      }),
    );
    if (final === 'PROCESSED') await setMedia(asked.data.asset_id, 'PROCESSED');
    script();
    const now = await caseState(caseId);
    await inTx((tx) =>
      diagnosis.commands.submitDiagnosticCase(tx, {
        actor,
        operationId: randomUUID(),
        caseId,
        body: { expected_version: now.version },
        propertyContext: context,
      }),
    );
    return { caseId, assetId: asked.data.asset_id };
  }

  async function jobFor(caseId: string, attempt = 1, final = false): Promise<EventJob> {
    const row = must(
      (await rowsOf(caseId)).find((r) => r.event_type === CASE_SUBMITTED_EVENT_TYPE),
    );
    const envelope = {
      event_id: row.id,
      event_type: row.event_type,
      event_version: row.event_version,
      aggregate_type: row.aggregate_type,
      aggregate_id: row.aggregate_id,
      occurred_at: row.occurred_at.toISOString(),
      recorded_at: row.recorded_at.toISOString(),
      actor_type: row.actor_type,
      actor_id: row.actor_id,
      market_id: row.market_id,
      correlation_id: row.correlation_id,
      causation_id: row.causation_id,
      payload: row.payload_json,
      metadata: row.metadata_json,
    } as unknown as EventEnvelope;
    return { id: row.id, name: 'event.dispatch', data: envelope, attempt, final };
  }

  test('held for a person (no active policy): waits while its video is not final, then reaches a reviewer with the video PROCESSED', async () => {
    const c = await submitted(NO_POLICY, 'UPLOADED');
    const p = processor();
    const waiting = await p.process(await jobFor(c.caseId)).catch((e: unknown) => e);
    expect(isAppError(waiting) && waiting.code).toBe('AI_ORCHESTRATOR_WAITING');
    expect(isAppError(waiting) && waiting.retryable).toBe(true);
    expect((await caseState(c.caseId)).status).toBe('MEDIA_PROCESSING');
    // the media pipeline finishes the video; the next attempt routes the case by itself
    await setMedia(c.assetId, 'PROCESSED');
    await p.process(await jobFor(c.caseId, 2));
    expect((await caseState(c.caseId)).status).toBe('REVIEW_REQUIRED');
    const types = await typesOf(c.caseId);
    expect(types.filter((t) => t === 'human_review_requested')).toHaveLength(1);
    expect(types).not.toContain('ai_analysis_started');
    expect(await analyses(c.caseId)).toBe(0);
    const queue = await diagnosis.queries.listHumanReviewQueue(200);
    expect(queue.reviews.some((x) => x.diagnostic_case_id === c.caseId)).toBe(true);
    // a repeat of the delivery changes nothing and opens no second review
    await p.process(await jobFor(c.caseId, 3));
    expect((await typesOf(c.caseId)).filter((t) => t === 'human_review_requested')).toHaveLength(1);
  });

  test('refused by the safety check: reaches a person at once, its media still arriving', async () => {
    const c = await submitted(DENY, 'UPLOADED');
    await processor().process(await jobFor(c.caseId));
    expect((await caseState(c.caseId)).status).toBe('REVIEW_REQUIRED');
    expect(await typesOf(c.caseId)).not.toContain('ai_analysis_started');
  });

  test('m9: a case whose check allows is never analysed and nothing false is written: it stays in MEDIA_PROCESSING, recorded at once for an engineer', async () => {
    exporter.clear();
    const c = await submitted(ALLOW, 'PROCESSED');
    const before = await typesOf(c.caseId);
    // not retried: the delivery ends at once with the row, no throw for the worker to repeat
    await processor().process(await jobFor(c.caseId));
    expect((await caseState(c.caseId)).status).toBe('MEDIA_PROCESSING');
    expect(await analyses(c.caseId)).toBe(0);
    const types = await typesOf(c.caseId);
    expect(types).not.toContain('ai_analysis_started');
    expect(types).not.toContain('human_review_requested');
    expect(types.filter((t) => !before.includes(t))).toEqual([]);
    expect(
      await count(
        "SELECT count(*) AS n FROM platform.job_failures WHERE job_type = $1 AND entity_id = $2 AND last_error_code = 'AI_ORCHESTRATOR_NO_PROVIDER' AND status = 'open'",
        [ORCHESTRATOR_JOB_TYPE, c.caseId],
      ),
    ).toBe(1);
    const metrics = exporter.records.filter((r) => r.kind === 'metric');
    expect(
      metrics.some(
        (m) => m.name === 'diagnosis.ai_sends_blocked' && m.labels.reason === 'no_provider',
      ),
    ).toBe(true);
    expect(
      metrics.some(
        (m) =>
          m.name === 'diagnosis.orchestrator_steps' &&
          m.labels.step === 'StartAnalysis' &&
          m.labels.outcome === 'no_provider',
      ),
    ).toBe(true);
    expect(JSON.stringify(metrics)).not.toContain(c.caseId);
  });

  test('a case whose media never becomes final: the exhausted job leaves a row and the case in the held listing', async () => {
    const c = await submitted(NO_POLICY, 'UPLOADED');
    const p = processor();
    const job = await jobFor(c.caseId, 2, true);
    const error = await p.process(job).catch((e: unknown) => e);
    await p.onExhausted(job, error);
    expect((await caseState(c.caseId)).status).toBe('MEDIA_PROCESSING');
    expect(
      await count(
        "SELECT count(*) AS n FROM platform.job_failures WHERE job_type = $1 AND entity_id = $2 AND status = 'open'",
        [ORCHESTRATOR_JOB_TYPE, c.caseId],
      ),
    ).toBe(1);
    expect(
      (await diagnosis.queries.listHeldCases()).cases.some(
        (x) => x.diagnostic_case_id === c.caseId,
      ),
    ).toBe(true);
  });
});
