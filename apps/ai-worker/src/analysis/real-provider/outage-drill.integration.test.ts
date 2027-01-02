import { randomUUID } from 'node:crypto';
import { type ServerResponse, createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

import type { EventEnvelope } from '@fixora/event-types';
import {
  AI_WORKER_KEY,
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
import { findRepositoryRoot, loadEventContracts, systemActorId } from '@fixora/platform-events';
import {
  createLogger,
  createMemorySink,
  createTelemetry,
  runWithContext,
} from '@fixora/platform-observability';
import { createMemoryExporter } from '@fixora/platform-observability/testing';
import { createOutbox } from '@fixora/platform-outbox';
import { readOutboxEvents } from '@fixora/platform-outbox/testing';
import {
  type EventQueuePublisher,
  type QueueConnection,
  type QueueLike,
  createBullmqEventPublisher,
  createQueueConnection,
  redisSection,
} from '@fixora/platform-queues';
import { type TestQueueHarness, createTestQueueHarness } from '@fixora/platform-queues/testing';
import { createMemoryObjectStore } from '@fixora/platform-storage/testing';
import { type OutageProxy, createOutageProxy } from '@fixora/test-utils/outage-proxy';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import { startAiWorker } from '../../bootstrap.js';
import { createFakeToolkit, createFakeWriter } from '../../test-support/media-fakes.js';
import { REAL_PROVIDER_KEY } from './anthropic.js';
import { REAL_PROVIDER_MODEL, sha256Hex } from './index.js';
import { ANALYSIS_PROMPT } from './prompt.js';
import { confirmed } from '../../test-support/safety-statements.js';

/**
 * FIX-PROD-004 Part 2: an AI provider that fails, rehearsed through the real `fixora-ai-worker`
 * start-up, the real queue, the real orchestrator, the real provider adapter and PostgreSQL
 * (`docs/runbooks/ai-provider-outage.md`). Only what stands behind the provider's address is a
 * stand-in, a server on `127.0.0.1`: **no real provider is called**. The safety answer is a scripted
 * `allow`, because no safety policy is active anywhere; the media are records without bytes.
 *
 * The last two drills cut PostgreSQL and Redis instead (`docs/runbooks/postgresql-unavailable.md`,
 * `redis-unavailable.md`): only the worker reaches them through the proxies, so the test still reads
 * what is stored. They publish no time to detect or recover (plan P-6).
 *
 * What each fault of the provider must leave: the case with a person, no analysis, no result anybody could read as
 * one, no open job; and after the outage new cases are analysed again.
 */
function required(name: 'DATABASE_URL' | 'REDIS_URL'): string {
  const raw = process.env[name];
  if (raw === undefined || raw === '') {
    throw new Error(`${name} must be set; the drill fails closed without it`);
  }
  const field =
    name === 'DATABASE_URL' ? databaseSection.fields.DATABASE_URL : redisSection.fields.REDIS_URL;
  const outcome = field.spec.parse(raw);
  if (!outcome.ok) throw new Error(`${name} ${outcome.reason}`);
  return raw;
}
function must<T>(value: T | undefined): T {
  if (value === undefined) throw new Error('expected a value');
  return value;
}

const LIMITS: MediaLimits = {
  allowedContentTypes: ['video/mp4', 'image/jpeg'],
  maxSizeBytes: 1_000_000,
  maxAssetsPerCase: 20,
  maxDurationSeconds: null,
};
const ATTEMPTS = 2;
const CALL_TIMEOUT_MS = 700;
const RESULT = {
  outcome: 'RESULT_READY',
  confidence: 0.7,
  hypotheses: [{ rank: 1, hypothesisCode: 'WORN_CARTRIDGE', confidence: 0.6 }],
  safetyFindings: [],
};
const answerWith = (text: string): string =>
  JSON.stringify({
    content: [{ type: 'text', text }],
    stop_reason: 'end_turn',
    usage: { input_tokens: 1000, output_tokens: 200 },
  });

/** What stands behind the provider's address. `late`: a good answer, after the caller gave up. */
type Provider = 'answering' | 'down' | 'silent' | 'late' | 'garbled';

describe('FIX-PROD-004 Part 2: the AI provider fails', () => {
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  let connection: QueueConnection | undefined;
  let harness: TestQueueHarness | undefined;
  let publisher: EventQueuePublisher | undefined;
  let queue: QueueLike | undefined;
  let postgres: OutageProxy | undefined;
  let redis: OutageProxy | undefined;
  /** What happens while the provider has the request and has not answered yet; nothing by default. */
  let duringCall: () => Promise<void> = () => Promise.resolve();
  let provider: Provider = 'answering';
  let calls = 0;
  let lateAnswers = 0;
  const held = new Set<ServerResponse>();
  const server = createServer((request, response) => {
    calls += 1;
    request.resume();
    const mode = provider;
    if (mode === 'down') response.writeHead(503).end('upstream');
    else if (mode === 'garbled') {
      response.writeHead(200).end(answerWith('It looks like a worn tap.'));
    } else if (mode === 'answering') {
      void duringCall().then(() => {
        response.writeHead(200).end(answerWith(JSON.stringify(RESULT)));
      });
    } else {
      held.add(response);
      if (mode === 'late') {
        setTimeout(() => {
          lateAnswers += 1;
          response.writeHead(200).end(answerWith(JSON.stringify(RESULT)));
        }, CALL_TIMEOUT_MS * 2);
      }
    }
  });
  let address = '';

  const identity = {
    service_name: 'fixora-ai-worker',
    service_version: 'test',
    environment: 'development',
  } as const;
  const logger = createLogger({ identity, sink: createMemorySink() });
  const contracts = loadEventContracts({ repositoryRoot: must(findRepositoryRoot(process.cwd())) });
  const store = createMemoryObjectStore({ ttlSeconds: 900 });
  const consent = createStaticMediaConsent();
  const safety = createStaticSafetyPolicy();
  const workerLines = createMemorySink();
  const stop = new AbortController();
  let running: Promise<void> | undefined;
  let diagnosis!: DiagnosisApplication;

  const db = (): Database => must(database);
  const inTx = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
    runWithContext({ correlation_id: randomUUID(), request_id: randomUUID() }, () =>
      db().transaction(work),
    );
  const rows = async <R extends Record<string, unknown>>(
    sql: string,
    params: readonly unknown[] = [],
  ): Promise<readonly R[]> =>
    (await db().transaction((tx) => tx.query<R>(sql, params as never))).rows;

  beforeAll(async () => {
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', resolve);
    });
    address = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}/v1/messages`;
    database = createDatabase({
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
    connection = createQueueConnection({
      config: { REDIS_URL: new SecretValue(required('REDIS_URL')) },
      logger,
    });
    harness = createTestQueueHarness({
      connection,
      environment: 'development',
      logger,
      run: `prod004-${randomUUID().slice(0, 8)}`,
    });
    publisher = createBullmqEventPublisher({
      connection,
      environment: 'development',
      logger,
      createQueue: (name, options) => (queue = must(harness).createQueue(name, options)),
    });
    diagnosis = createDiagnosisApplication({
      database: db(),
      logger,
      telemetry: createTelemetry({ identity, exporter: createMemoryExporter() }),
      outbox: createOutbox({ contracts }),
      governance: {
        settings: { maxEvidenceReturns: 1, maxWaitSeconds: null },
        mediaLimits: LIMITS,
      },
      consent,
      safety,
      objectStore: store,
    });
    // The active rollout of this environment (FIX-DIAG-011): without one nothing is sent. No command
    // can make the first one until the owner's approval is recorded (OD-DIAG-011-01), so it is seeded
    // as `ai-rollout.integration.test.ts` does: triggers off for this one transaction, test database
    // only.
    await inTx(async (tx) => {
      await tx.query('SET LOCAL session_replication_role = replica');
      const id = async (sql: string, params: readonly string[]): Promise<string> =>
        must((await tx.query<{ id: string }>(sql, [...params])).rows[0]).id;
      const model = await id(
        `INSERT INTO diagnosis.model_versions (provider_key, model_key, version_label)
         VALUES ($1, $2, '1') RETURNING id`,
        [REAL_PROVIDER_KEY, REAL_PROVIDER_MODEL],
      );
      const prompt = await id(
        `INSERT INTO diagnosis.prompt_versions (prompt_key, version_number, content_checksum)
         VALUES ('analysis', 1, $1) RETURNING id`,
        [sha256Hex(ANALYSIS_PROMPT)],
      );
      const rule = await id(
        `INSERT INTO diagnosis.rule_versions (rule_key, version_number, content_checksum)
         VALUES ('analysis', 1, $1) RETURNING id`,
        ['b'.repeat(64)],
      );
      await tx.query(
        `INSERT INTO diagnosis.ai_rollouts
           (environment, kind, model_version_id, prompt_version_id, rule_version_id,
            evidence_reference, status, proposed_by, proposed_at, decided_by, decided_at, version)
         VALUES ('development', 'ROLLOUT', $1, $2, $3, 'test/fix-prod-004', 'ACTIVE',
                 $4, now() - interval '2 minutes', $5, now() - interval '1 minute', 2)`,
        [model, prompt, rule, randomUUID(), randomUUID()],
      );
    });
    postgres = await createOutageProxy(required('DATABASE_URL'));
    redis = await createOutageProxy(required('REDIS_URL'));
    const started = Promise.withResolvers<undefined>();
    running = startAiWorker({
      source: {
        APP_ENV: 'development',
        NODE_ENV: 'test',
        SERVICE_NAME: 'fixora-ai-worker',
        SERVICE_VERSION: 'test',
        DATABASE_URL: postgres.url,
        REDIS_URL: redis.url,
        DIAGNOSIS_AI_PROVIDER: 'anthropic',
        DIAGNOSIS_ANTHROPIC_API_KEY: 'test-key-not-real-0000',
      },
      signal: stop.signal,
      sink: workerLines,
      onStarted: () => {
        started.resolve(undefined);
      },
      media: {
        store,
        toolkit: createFakeToolkit(),
        writer: createFakeWriter(store),
        governance: {
          settings: { maxEvidenceReturns: 1, maxWaitSeconds: null },
          mediaLimits: LIMITS,
        },
        pipeline: { stepTimeoutMs: 1_000, readLinkSeconds: 60 },
        analysis: {
          settings: {
            callTimeoutMs: CALL_TIMEOUT_MS,
            providerAttempts: ATTEMPTS,
            backoffMs: 10,
            readLinkSeconds: 60,
          },
          consent,
          // the one change of the drill: the same request, to the stand-in's address
          providerFetch: (_provider, init) => fetch(address, init),
        },
        worker: {
          concurrency: 1,
          maxAttempts: 3,
          backoffBaseMs: 50,
          backoffMaxMs: 100,
          jobTimeoutMs: 10_000,
          jobRetentionMs: 60_000,
        },
        queue: 'ai-media',
        queuePrefix: must(harness).prefix,
      },
    });
    // a start that fails ends the wait too
    await Promise.race([started.promise, running]);
  }, 120_000);

  afterAll(async () => {
    try {
      stop.abort();
      await running;
      server.closeAllConnections();
      server.close();
      await harness?.close();
      await connection?.close();
      await postgres?.close();
      await redis?.close();
    } finally {
      try {
        await admin?.tearDown();
      } finally {
        await database?.close();
      }
    }
  });

  beforeEach(() => {
    provider = 'answering';
    calls = 0;
    lateAnswers = 0;
    workerLines.clear();
  });

  afterEach(async () => {
    duringCall = () => Promise.resolve();
    await postgres?.restore();
    await redis?.restore();
  });

  /** A submitted case with one derived picture, and its event as the dispatcher sends it. */
  async function submitted(): Promise<{ caseId: string; envelope: EventEnvelope }> {
    safety.script({
      policyName: 'diagnosis.safety-check',
      policyVersion: 'v1',
      outcome: 'allow',
      reasonCodes: ['NO_REVIEW_REQUIRED_BY_VERSION'],
    });
    const userId = randomUUID();
    consent.grant(userId, { mediaCapture: true, audioNarration: true });
    const actor = { type: 'user', userId } as const;
    const propertyContext = {
      propertyId: randomUUID(),
      householdId: randomUUID(),
      version: 1,
      scope: { geography: { country: 'US', state: 'TX', market: 'houston' } },
      archived: false,
      hasEquipment: () => Promise.resolve(true),
    };
    const created = await inTx((tx) =>
      diagnosis.commands
        .createDiagnosticCase(tx, { actor, body: {}, propertyContext })
        .then(confirmed(tx)),
    );
    const caseId = created.data.diagnostic_case_id;
    const asked = await inTx((tx) =>
      diagnosis.commands.requestMediaUpload(tx, {
        propertyContext,
        actor,
        operationId: randomUUID(),
        caseId,
        body: { content_type: 'video/mp4', size_bytes: 500, purpose: 'diagnostic_original' },
      }),
    );
    const assetId = asked.data.asset_id;
    store.put(`diagnostics/${caseId}/original/${assetId}`, {
      contentType: 'video/mp4',
      sizeBytes: 500,
    });
    await inTx((tx) =>
      diagnosis.commands.confirmMediaUpload(tx, {
        actor,
        operationId: randomUUID(),
        caseId,
        assetId,
      }),
    );
    // as the media pipeline leaves a video: its frame recorded by the real command, both final
    const mark = (status: string) =>
      inTx((tx) =>
        tx.query('UPDATE diagnosis.media_assets SET processing_status = $2 WHERE id = $1', [
          assetId,
          status,
        ]),
      );
    await mark('PROCESSING');
    await inTx((tx) =>
      diagnosis.commands.recordMediaDerivatives(tx, {
        actor: { type: 'system', id: systemActorId(AI_WORKER_KEY) },
        operationId: randomUUID(),
        caseId,
        assetId,
        step: 'frames',
        outputs: [{ index: 0, contentType: 'image/jpeg', sizeBytes: 5 }],
      }),
    );
    await mark('PROCESSED');
    const [current] = await rows<{ version: number }>(
      'SELECT version FROM diagnosis.diagnostic_cases WHERE id = $1',
      [caseId],
    );
    await inTx((tx) =>
      diagnosis.commands.submitDiagnosticCase(tx, {
        actor,
        operationId: randomUUID(),
        caseId,
        body: { expected_version: must(current).version },
        propertyContext,
      }),
    );
    const row = must(
      (await readOutboxEvents(db(), { aggregateId: caseId })).find((event) =>
        event.event_type.endsWith('diagnostic_case_submitted'),
      ),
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
    return { caseId, envelope };
  }

  /** Sends the event through the real queue and waits until the worker has finished its job. */
  async function deliver(envelope: EventEnvelope): Promise<void> {
    // a finished job is kept for a while and a copy of its event ignored: remove it, as time does
    const finished = (await queue?.getJob(envelope.event_id)) as
      { remove(): Promise<void> } | undefined;
    await finished?.remove();
    const before = (await must(harness).counts('ai-media')).completed ?? 0;
    await must(publisher).publish(envelope);
    await expect
      .poll(async () => (await must(harness).counts('ai-media')).completed, { timeout: 30_000 })
      .toBe(before + 1);
  }

  /** Everything the case shows: its state, its analyses, its reviews, its open jobs, its events. */
  async function facts(caseId: string, eventId: string) {
    const count = async (sql: string, id: string): Promise<number> =>
      Number(must((await rows<{ n: string }>(sql, [id]))[0]).n);
    const [current] = await rows<{ status: string }>(
      'SELECT status FROM diagnosis.diagnostic_cases WHERE id = $1',
      [caseId],
    );
    return {
      status: current?.status,
      analyses: await count(
        'SELECT count(*) AS n FROM diagnosis.ai_analyses WHERE diagnostic_case_id = $1',
        caseId,
      ),
      reviews: await count(
        'SELECT count(*) AS n FROM diagnosis.human_reviews WHERE diagnostic_case_id = $1',
        caseId,
      ),
      jobFailures: await count(
        'SELECT count(*) AS n FROM platform.job_failures WHERE job_id = $1',
        eventId,
      ),
      resultEvents: (await readOutboxEvents(db(), { aggregateId: caseId })).filter((event) =>
        /result_ready|result_published|recommendation/.test(event.event_type),
      ).length,
    };
  }
  const WITH_A_PERSON = {
    status: 'REVIEW_REQUIRED',
    analyses: 0,
    reviews: 1,
    jobFailures: 0,
    resultEvents: 0,
  };
  const text = (value: unknown): string => (typeof value === 'string' ? value : 'undefined');
  const steps = () =>
    workerLines.records
      .filter((line) => line.message === 'orchestrator step')
      .map((line) => `${text(line.step)}:${text(line.outcome)}`);

  test.each([
    ['answers 503', 'down', ATTEMPTS, 'error', 'failure_recorded', 'AI_PROVIDER_FAILED'],
    ['never answers', 'silent', ATTEMPTS, 'timeout', 'failure_recorded', 'AI_PROVIDER_TIMEOUT'],
    ['answers something unreadable', 'garbled', 1, undefined, 'malformed', undefined],
  ] as const)(
    'the provider %s: the case goes to a person, nothing is made up, and the runbook names what the log shows',
    async (_name, fault, sent, call, recorded, code) => {
      const c = await submitted();
      provider = fault;
      await deliver(c.envelope);
      expect(calls).toBe(sent);
      expect(await facts(c.caseId, c.envelope.event_id)).toEqual(WITH_A_PERSON);
      // the two signals of the runbook; an outage is handled, so no job fails or is exhausted
      const seen = steps();
      expect(seen.filter((step) => step === `RunMultimodalAnalysis:${String(call)}`)).toHaveLength(
        call === undefined ? 0 : ATTEMPTS,
      );
      expect(seen).toContain(`RecordAIAnalysis:${recorded}`);
      // G-PROD-004-4: the code of each failed call, one of a closed list
      expect(
        workerLines.records
          .filter((line) => line.step === 'RunMultimodalAnalysis' && 'failure' in line)
          .map((line) => line.failure),
      ).toEqual(code === undefined ? [] : Array.from({ length: ATTEMPTS }, () => code));
      expect(
        workerLines.records.filter((line) =>
          /orchestrator job (failed|exhausted)/.test(line.message),
        ),
      ).toEqual([]);

      // the provider is back: the case stays with its person, also when its event comes again
      provider = 'answering';
      await deliver({ ...c.envelope });
      expect(calls).toBe(sent);
      expect(await facts(c.caseId, c.envelope.event_id)).toEqual(WITH_A_PERSON);
    },
    60_000,
  );

  test('a good answer that comes after the time limit is not used', async () => {
    const c = await submitted();
    provider = 'late';
    await deliver(c.envelope);
    await expect.poll(() => lateAnswers, { timeout: 10_000 }).toBe(ATTEMPTS);
    expect(await facts(c.caseId, c.envelope.event_id)).toEqual(WITH_A_PERSON);
  }, 60_000);

  test('after the outage a new case is analysed again, with one call', async () => {
    const lost = await submitted();
    provider = 'down';
    await deliver(lost.envelope);
    provider = 'answering';
    calls = 0;
    const next = await submitted();
    await deliver(next.envelope);
    expect(calls).toBe(1);
    expect(await facts(next.caseId, next.envelope.event_id)).toMatchObject({
      status: 'PRELIMINARY_RESULT_READY',
      analyses: 1,
      jobFailures: 0,
    });
    expect(await facts(lost.caseId, lost.envelope.event_id)).toEqual(WITH_A_PERSON);
  }, 60_000);

  /** The case was finished once: one analysis, nobody asked to look, nothing left open. */
  const FINISHED_ONCE = {
    status: 'PRELIMINARY_RESULT_READY',
    analyses: 1,
    reviews: 0,
    jobFailures: 0,
  };
  const logged = (message: string): number =>
    workerLines.records.filter((line) => line.message === message).length;

  test('PostgreSQL is lost while the provider has the case: nothing is half-stored, the worker stays up, and the case is then finished once', async () => {
    const c = await submitted();
    duringCall = () => must(postgres).cut();
    await must(publisher).publish(c.envelope);
    await expect
      .poll(() => logged('orchestrator job failed'), { timeout: 30_000 })
      .toBeGreaterThan(0);
    // the answer came and could not be stored: no result, and the log says both (the runbook's words)
    expect(calls).toBe(1);
    expect(await facts(c.caseId, c.envelope.event_id)).toEqual({
      status: 'ANALYZING',
      analyses: 0,
      reviews: 0,
      jobFailures: 0,
      resultEvents: 0,
    });
    expect(logged('ai provider call may not be recorded')).toBe(1);
    expect(logged('database connection lost while in use')).toBeGreaterThan(0);

    duringCall = () => Promise.resolve();
    await must(postgres).restore();
    await expect
      .poll(async () => (await facts(c.caseId, c.envelope.event_id)).status, { timeout: 90_000 })
      .toBe('PRELIMINARY_RESULT_READY');
    // the lost answer is asked for once more, and only that
    await expect.poll(() => logged('orchestrator job processed'), { timeout: 10_000 }).toBe(1);
    expect(calls).toBe(2);
    expect(await facts(c.caseId, c.envelope.event_id)).toMatchObject(FINISHED_ONCE);
  }, 150_000);

  test('Redis is lost while the provider has a case and another waits: the first is stored meanwhile, the second follows when Redis is back, each once', async () => {
    const [c, waiting] = [await submitted(), await submitted()];
    duringCall = () => must(redis).cut();
    const before = (await must(harness).counts('ai-media')).completed ?? 0;
    await must(publisher).publish(c.envelope);
    await expect.poll(() => calls, { timeout: 30_000 }).toBe(1);
    await must(publisher).publish(waiting.envelope);
    // PostgreSQL is there, so the work in hand is kept; the next job cannot be fetched
    await expect.poll(() => logged('orchestrator job processed'), { timeout: 10_000 }).toBe(1);
    expect(logged('redis queue connection error')).toBeGreaterThan(0);
    expect(calls).toBe(1);
    expect(await facts(c.caseId, c.envelope.event_id)).toMatchObject(FINISHED_ONCE);
    expect((await facts(waiting.caseId, waiting.envelope.event_id)).analyses).toBe(0);

    duringCall = () => Promise.resolve();
    await must(redis).restore();
    // both jobs end in the queue; should the first one be delivered again, it changes nothing
    await expect
      .poll(async () => (await must(harness).counts('ai-media')).completed, { timeout: 120_000 })
      .toBe(before + 2);
    expect(calls).toBe(2);
    expect(await facts(c.caseId, c.envelope.event_id)).toMatchObject(FINISHED_ONCE);
    expect(await facts(waiting.caseId, waiting.envelope.event_id)).toMatchObject(FINISHED_ONCE);
  }, 180_000);
});
