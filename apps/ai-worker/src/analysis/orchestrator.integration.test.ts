import { randomUUID } from 'node:crypto';

import type { EventEnvelope } from '@fixora/event-types';
import {
  AI_WORKER_KEY,
  type DiagnosisApplication,
  type MediaLimits,
  createDiagnosisApplication,
  createStaticMediaConsent,
  createStaticPropertyAccess,
  createStaticSafetyPolicy,
  stepOperationId,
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
import { AppError } from '@fixora/platform-errors';
import { findRepositoryRoot, loadEventContracts, systemActorId } from '@fixora/platform-events';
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

import { type FakeProvider, createFakeProvider } from '../test-support/analysis-fakes.js';
import { createEventJobReader } from '../event-job.js';
import { AI_ORCHESTRATOR_WAITING } from './errors.js';
import {
  type Orchestrator,
  type OrchestratorSettings,
  createOrchestrator,
} from './orchestrator.js';
import type { AnalysisVersionSource } from './ports.js';
import {
  type CaseJobProcessor,
  CASE_SUBMITTED_EVENT_TYPE,
  ORCHESTRATOR_JOB_TYPE,
  createCaseJobProcessor,
} from './processor.js';
import { confirmed } from '../test-support/safety-statements.js';

/**
 * FIX-DIAG-007 Part 1 against PostgreSQL, on the fake provider only (no vendor, no SDK, no network):
 * the orchestrator drives a real submitted case through the real commands. The tests that claim
 * "never" hold a provider whose call counter is read, and a positive control proves the counter
 * moves. Media in these cases is made final by the test (the media pipeline has its own suite).
 */
function required(): string {
  const raw = process.env.DATABASE_URL;
  if (raw === undefined || raw === '') {
    throw new Error('DATABASE_URL must be set; the orchestrator suite fails closed without it');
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
  allowedContentTypes: ['video/mp4', 'audio/mp4'],
  maxSizeBytes: 1_000_000,
  maxAssetsPerCase: 20,
  maxDurationSeconds: null,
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
/** The marker for "no safety policy is active": the fake answers as the real system does. */
/** A policy that asks for review (round 5, decision 2): held for a person like no policy. */
const POLICY_REVIEW = {
  policyName: 'diagnosis.safety-check',
  policyVersion: 'v3',
  outcome: 'review',
  reasonCodes: ['HUMAN_REVIEW_REQUIRED_BY_VERSION'],
} as const;
const NO_POLICY = 'NO_ACTIVE_POLICY' as const;
const worker = { type: 'system', id: systemActorId(AI_WORKER_KEY) } as const;
/** Engineering values for the tests: a call bound the hanging tests reach, and no real back-off. */
const SETTINGS: OrchestratorSettings = {
  callTimeoutMs: 200,
  providerAttempts: 2,
  backoffMs: 1,
  readLinkSeconds: 60,
};

describe('FIX-DIAG-007 orchestrator against PostgreSQL', () => {
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  const store = createMemoryObjectStore({ ttlSeconds: 900 });
  const consent = createStaticMediaConsent();
  const safety = createStaticSafetyPolicy();
  const identity = {
    service_name: 'fixora-ai-worker',
    service_version: 'test',
    environment: 'development',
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
  let versions!: { providerKey: string; model: string; prompt: string; rule: string };

  interface Rig {
    readonly provider: FakeProvider;
    readonly orchestrator: Orchestrator;
    readonly processor: CaseJobProcessor;
  }
  function rig(
    options: {
      settings?: OrchestratorSettings;
      fallback?: 'valid' | 'none';
      versions?: AnalysisVersionSource;
    } = {},
  ): Rig {
    const provider = createFakeProvider({
      kind: 'answer',
      answer: options.fallback === 'none' ? undefined : answerWith('RESULT_READY'),
    });
    const orchestrator = createOrchestrator({
      database: db(),
      diagnosis,
      store,
      provider,
      settings: options.settings ?? SETTINGS,
      ...(options.versions === undefined ? {} : { versions: options.versions }),
      logger,
      telemetry,
      sleep: () => Promise.resolve(),
    });
    const processor = createCaseJobProcessor({
      database: db(),
      contracts,
      orchestrator,
      logger,
      telemetry,
    });
    return { provider, orchestrator, processor };
  }

  /** A valid structured answer of the registered versions; the evidence reference is this case's. */
  function answerWith(outcome: string, caseAssetId?: string) {
    return {
      schemaVersion: 1,
      output: {
        outcome,
        providerKey: versions.providerKey,
        modelVersionId: versions.model,
        promptVersionId: versions.prompt,
        ruleVersionId: versions.rule,
        inputReferences: [{ kind: 'media_asset', id: caseAssetId ?? randomUUID() }],
        propertyContextVersion: 3,
        confidence: 0.8,
      },
      usage: { inputUnits: 10, outputUnits: 4 },
    };
  }

  beforeAll(async () => {
    database = createDatabase({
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
      propertyAccess: createStaticPropertyAccess(),
      safety,
      objectStore: store,
    });
    const suffix = randomUUID().slice(0, 8);
    const sha = 'a'.repeat(64);
    const ids = await db().transaction(async (tx) => {
      const model = await tx.query<{ id: string }>(
        `INSERT INTO diagnosis.model_versions (provider_key, model_key, version_label)
         VALUES ($1, $2, '1') RETURNING id`,
        [`fixture-provider-${suffix}`, `fixture-model-${suffix}`],
      );
      const prompt = await tx.query<{ id: string }>(
        `INSERT INTO diagnosis.prompt_versions (prompt_key, version_number, content_checksum)
         VALUES ($1, 1, $2) RETURNING id`,
        [`fixture-prompt-${suffix}`, sha],
      );
      const rule = await tx.query<{ id: string }>(
        `INSERT INTO diagnosis.rule_versions (rule_key, version_number, content_checksum)
         VALUES ($1, 1, $2) RETURNING id`,
        [`fixture-rule-${suffix}`, sha],
      );
      return {
        model: must(model.rows[0]).id,
        prompt: must(prompt.rows[0]).id,
        rule: must(rule.rows[0]).id,
      };
    });
    versions = { providerKey: `fixture-provider-${suffix}`, ...ids };
  });

  afterAll(async () => {
    try {
      await admin?.tearDown();
    } finally {
      await database?.close();
    }
  });

  // ---- fixtures -------------------------------------------------------------------------------

  const property = () => ({
    propertyId: randomUUID(),
    householdId: randomUUID(),
    version: 3,
    scope: { geography: { country: 'US', state: 'TX', market: 'houston' } },
    archived: false,
    hasEquipment: () => Promise.resolve(true),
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
  const count = async (sql: string, params: unknown[]): Promise<number> =>
    Number(
      must((await db().transaction((tx) => tx.query<{ n: string }>(sql, params as never))).rows[0])
        .n,
    );
  const rowsOf = (caseId: string): Promise<readonly OutboxEventRow[]> =>
    readOutboxEvents(db(), { aggregateId: caseId });
  const typesOf = async (caseId: string): Promise<string[]> =>
    (await rowsOf(caseId)).map((r) => r.event_type.replace('fixora.diagnosis_ai.', ''));

  interface Submitted {
    readonly caseId: string;
    readonly userId: string;
    readonly context: ReturnType<typeof property>;
    readonly assetIds: readonly string[];
  }

  /**
   * A case submitted under `policy` with `assets` verified uploads, each then made `PROCESSED` (what
   * the media pipeline leaves) unless `final` says otherwise.
   */
  async function submitted(
    policy: Parameters<typeof safety.script>[0] | typeof NO_POLICY,
    options: { assets?: number; final?: 'PROCESSED' | 'FAILED' | 'UPLOADED' } = {},
  ): Promise<Submitted> {
    const script = (): void => {
      if (policy === NO_POLICY) safety.scriptNoActivePolicy();
      else safety.script(policy);
    };
    // the server refuses an upload link under a deny (A-18): uploads happen under an allow, the
    // submit under the policy the test wants stored
    if ((options.assets ?? 0) > 0) safety.script(ALLOW);
    else script();
    const userId = randomUUID();
    consent.grant(userId, { mediaCapture: true, audioNarration: true });
    const context = property();
    const actor = { type: 'user', userId } as const;
    const created = await inTx((tx) =>
      diagnosis.commands
        .createDiagnosticCase(tx, { actor, body: {}, propertyContext: context })
        .then(confirmed(tx)),
    );
    const caseId = created.data.diagnostic_case_id;
    const assetIds: string[] = [];
    for (let i = 0; i < (options.assets ?? 0); i += 1) {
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
      const final = options.final ?? 'PROCESSED';
      if (final !== 'UPLOADED') {
        await inTx((tx) =>
          tx.query(
            'UPDATE diagnosis.media_assets SET processing_status = $2, processing_failure_code = $3 WHERE id = $1',
            [asked.data.asset_id, final, final === 'FAILED' ? 'MEDIA_VALIDATION_FAILED' : null],
          ),
        );
      }
      assetIds.push(asked.data.asset_id);
    }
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
    return { caseId, userId, context, assetIds };
  }

  /** The dispatched job of the `DIAGNOSTIC_CASE_SUBMITTED` row, as the outbox dispatcher builds it. */
  async function jobFor(c: Submitted, attempt = 1, final = true, nth = 0): Promise<EventJob> {
    const row = must(
      (await rowsOf(c.caseId)).filter((r) => r.event_type === CASE_SUBMITTED_EVENT_TYPE)[nth],
    );
    const envelope: EventEnvelope = {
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

  const checks = async (caseId: string) =>
    (
      await db().transaction((tx) =>
        tx.query(
          'SELECT id, outcome, allows_result FROM diagnosis.safety_checks WHERE diagnostic_case_id = $1 ORDER BY evaluated_at, id',
          [caseId],
        ),
      )
    ).rows;
  const analyses = (caseId: string) =>
    count('SELECT count(*) AS n FROM diagnosis.ai_analyses WHERE diagnostic_case_id = $1', [
      caseId,
    ]);
  const recommendations = (caseId: string) =>
    count('SELECT count(*) AS n FROM diagnosis.recommendations WHERE diagnostic_case_id = $1', [
      caseId,
    ]);
  const reviews = (caseId: string) =>
    count('SELECT count(*) AS n FROM diagnosis.human_reviews WHERE diagnostic_case_id = $1', [
      caseId,
    ]);

  /** Every case status the case transition counter ever recorded as a target, from this process. */
  const reachedStatuses = (): ReadonlySet<string> =>
    new Set(
      exporter.records
        .filter((r) => r.kind === 'metric' && r.name === 'diagnosis.case_transition')
        .map((r) => (r.kind === 'metric' ? String(r.labels.to) : '')),
    );

  // ---- AC-01, AC-02: a held case reaches a person and never the provider --------------------

  test('a case the safety check refused, one with no active policy and one whose media failed each reach a reviewer without any state set by hand; the provider is never called', async () => {
    const cases: [string, Submitted][] = [
      ['deny', await submitted(DENY)],
      ['no active policy', await submitted(NO_POLICY)],
      ['policy review', await submitted(POLICY_REVIEW)],
      ['failed media', await submitted(ALLOW, { assets: 1, final: 'FAILED' })],
    ];
    for (const [label, c] of cases) {
      const r = rig();
      const before = await checks(c.caseId);
      expect((await caseState(c.caseId)).status, label).toBe('SUBMITTED');
      await r.processor.process(await jobFor(c));
      expect((await caseState(c.caseId)).status, label).toBe('REVIEW_REQUIRED');
      expect(r.provider.calls(), label).toBe(0);
      // StartAnalysis never ran: no analysis row, no analysis event
      expect(await analyses(c.caseId), label).toBe(0);
      const types = await typesOf(c.caseId);
      expect(types, label).not.toContain('ai_analysis_started');
      expect(
        types.filter((t) => t === 'human_review_requested'),
        label,
      ).toHaveLength(1);
      expect(types, label).not.toContain('diagnostic_result_ready');
      // the refusal is read, unchanged, afterwards
      expect(await checks(c.caseId), label).toEqual(before);
      // a reviewer finds it: a REQUESTED review is in the queue with the case version
      const queue = await diagnosis.queries.listHumanReviewQueue(200);
      const entry = queue.reviews.find((x) => x.diagnostic_case_id === c.caseId);
      expect(entry, label).toMatchObject({
        status: 'REQUESTED',
        case_version: (await caseState(c.caseId)).version,
      });
      expect(await recommendations(c.caseId), label).toBe(0);
    }
    // the reason codes of the review request are the registered ones
    const noPolicy = must(cases[1])[1];
    const requested = must(
      (await rowsOf(noPolicy.caseId)).find((r) => r.event_type.endsWith('human_review_requested')),
    );
    expect(requested.payload_json).toMatchObject({ fallback_reasons: ['NO_ACTIVE_SAFETY_POLICY'] });
    // the route audit row names the AI worker
    expect(reachedStatuses().has('PRELIMINARY_RESULT_READY')).toBe(false);
  });

  test('positive control: a case whose check allowed it, with processed media, reaches the provider once and its result is recorded', async () => {
    const c = await submitted(ALLOW, { assets: 1 });
    const assetId = must(c.assetIds[0]);
    const r = rig();
    r.provider.setFallback({ kind: 'answer', answer: answerWith('RESULT_READY', assetId) });
    await r.processor.process(await jobFor(c));
    expect(r.provider.calls()).toBe(1);
    expect((await caseState(c.caseId)).status).toBe('PRELIMINARY_RESULT_READY');
    expect(await analyses(c.caseId)).toBe(1);
    // the request carried this case's evidence, a private link, and nothing else of the case
    const request = must(r.provider.requests()[0]);
    expect(request.caseId).toBe(c.caseId);
    expect(request.propertyContextVersion).toBe(3);
    expect(request.evidence.map((e) => e.assetId)).toEqual([assetId]);
    expect(request.evidence[0]?.readUrl).toBeInstanceOf(SecretValue);
    // AC-04: the analysis row records provider, model, prompt, rule and context versions
    const trace = await diagnosis.queries.getAITrace(c.caseId);
    expect(trace.analyses).toHaveLength(1);
    expect(trace.analyses[0]).toMatchObject({
      outcome: 'RESULT_READY',
      provider_key: versions.providerKey,
      model_version_id: versions.model,
      prompt_version_id: versions.prompt,
      rule_version_id: versions.rule,
      property_context_version: 3,
    });
    // latency and usage are recorded per call, with closed labels and no identifier
    const metrics = exporter.records.filter((x) => x.kind === 'metric');
    expect(
      metrics.some(
        (m) => m.name === 'diagnosis.ai_call_duration' && m.labels.outcome === 'answered',
      ),
    ).toBe(true);
    const units = metrics.filter((m) => m.name === 'diagnosis.ai_usage_units');
    expect(units.map((m) => [m.labels.kind, m.value])).toEqual(
      expect.arrayContaining([
        ['input', 10],
        ['output', 4],
      ]),
    );
    expect(JSON.stringify(metrics)).not.toContain(c.caseId);
    // nothing is published to the household: that waits for the rule that turns an analysis into a recommendation
    expect(await recommendations(c.caseId)).toBe(0);
    expect(await typesOf(c.caseId)).not.toContain('diagnostic_result_ready');
  });

  // ---- AC-03: nothing bad becomes a result --------------------------------------------------

  test('provider timeout, provider error, malformed output, an unsupported schema version and unsupported content never produce PRELIMINARY_RESULT_READY', async () => {
    exporter.clear();
    const bad: [string, (p: FakeProvider, assetId: string) => void][] = [
      [
        'timeout',
        (p) => {
          p.setFallback({ kind: 'hang' });
        },
      ],
      [
        'error',
        (p) => {
          p.setFallback({ kind: 'throw' });
        },
      ],
      [
        'not an object',
        (p) => {
          p.setFallback({ kind: 'answer', answer: 'RESULT_READY' });
        },
      ],
      [
        'undefined',
        (p) => {
          p.setFallback({ kind: 'answer', answer: undefined });
        },
      ],
      [
        'unknown schema version',
        (p, id) => {
          p.setFallback({
            kind: 'answer',
            answer: { ...answerWith('RESULT_READY', id), schemaVersion: 2 },
          });
        },
      ],
      [
        'output is a list',
        (p) => {
          p.setFallback({ kind: 'answer', answer: { schemaVersion: 1, output: ['RESULT_READY'] } });
        },
      ],
      [
        'bad usage report',
        (p, id) => {
          p.setFallback({
            kind: 'answer',
            answer: {
              ...answerWith('RESULT_READY', id),
              usage: { inputUnits: -1, outputUnits: 0 },
            },
          });
        },
      ],
      [
        'outcome the domain does not know',
        (p, id) => {
          p.setFallback({ kind: 'answer', answer: answerWith('DIAGNOSED', id) });
        },
      ],
      [
        'evidence of another case',
        (p) => {
          p.setFallback({ kind: 'answer', answer: answerWith('RESULT_READY') });
        },
      ],
      [
        'unregistered model version',
        (p, id) => {
          p.setFallback({
            kind: 'answer',
            answer: {
              ...answerWith('RESULT_READY', id),
              output: { ...answerWith('RESULT_READY', id).output, modelVersionId: randomUUID() },
            },
          });
        },
      ],
      [
        'unsupported content',
        (p, id) => {
          p.setFallback({ kind: 'answer', answer: answerWith('UNSUPPORTED', id) });
        },
      ],
      [
        'human review wanted',
        (p, id) => {
          p.setFallback({ kind: 'answer', answer: answerWith('HUMAN_REVIEW_REQUIRED', id) });
        },
      ],
    ];
    for (const [label, script] of bad) {
      const c = await submitted(ALLOW, { assets: 1 });
      const r = rig();
      script(r.provider, must(c.assetIds[0]));
      await r.processor.process(await jobFor(c));
      expect((await caseState(c.caseId)).status, label).toBe('REVIEW_REQUIRED');
      expect(await reviews(c.caseId), label).toBe(1);
      expect(await recommendations(c.caseId), label).toBe(0);
      const types = await typesOf(c.caseId);
      expect(types, label).not.toContain('diagnostic_result_ready');
      expect(
        types.filter((t) => t === 'human_review_requested'),
        label,
      ).toHaveLength(1);
      // a failed call is retried the bounded number of times; a bad answer is not retried
      const failedCall = label === 'timeout' || label === 'error';
      expect(r.provider.calls(), label).toBe(failedCall ? SETTINGS.providerAttempts : 1);
      if (label === 'timeout') expect(r.provider.aborted()).toBe(true);
    }
    // at no moment did any case in this test reach the status
    expect(reachedStatuses().has('PRELIMINARY_RESULT_READY')).toBe(false);
    expect(reachedStatuses().has('CUSTOMER_DECISION')).toBe(false);
  });

  test('the failure is recorded as a reason, not as an analysis, and the case waits for a reviewer', async () => {
    const c = await submitted(ALLOW, { assets: 1 });
    const r = rig();
    r.provider.setFallback({ kind: 'hang' });
    await r.processor.process(await jobFor(c));
    expect(await analyses(c.caseId)).toBe(0);
    const requested = must(
      (await rowsOf(c.caseId)).find((x) => x.event_type.endsWith('human_review_requested')),
    );
    expect(requested.payload_json).toMatchObject({ failure_reason: 'TIMEOUT' });
    const queue = await diagnosis.queries.listHumanReviewQueue(200);
    expect(queue.reviews.some((x) => x.diagnostic_case_id === c.caseId)).toBe(true);
  });

  test('a provider that fails once and then answers is retried and its answer recorded', async () => {
    const c = await submitted(ALLOW, { assets: 1 });
    const r = rig();
    r.provider.next(
      { kind: 'throw' },
      { kind: 'answer', answer: answerWith('RESULT_READY', must(c.assetIds[0])) },
    );
    await r.processor.process(await jobFor(c));
    expect(r.provider.calls()).toBe(2);
    expect((await caseState(c.caseId)).status).toBe('PRELIMINARY_RESULT_READY');
    expect(await analyses(c.caseId)).toBe(1);
  });

  // ---- waiting for media -------------------------------------------------------------------

  test('an unfinished upload makes the job wait, with a retryable error and nothing changed; a refused case does not wait', async () => {
    const pending = await submitted(ALLOW, { assets: 1, final: 'UPLOADED' });
    const r = rig();
    let error: unknown;
    try {
      await r.processor.process(await jobFor(pending));
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).code).toBe(AI_ORCHESTRATOR_WAITING.code);
    expect((error as AppError).retryable).toBe(true);
    expect(r.provider.calls()).toBe(0);
    // StartMediaProcessing ran (it is idempotent); no analysis started
    expect((await caseState(pending.caseId)).status).toBe('MEDIA_PROCESSING');
    expect(await analyses(pending.caseId)).toBe(0);
    // the media finishes: the redelivery goes on to the provider
    await inTx((tx) =>
      tx.query("UPDATE diagnosis.media_assets SET processing_status = 'PROCESSED' WHERE id = $1", [
        must(pending.assetIds[0]),
      ]),
    );
    r.provider.setFallback({
      kind: 'answer',
      answer: answerWith('RESULT_READY', must(pending.assetIds[0])),
    });
    await r.processor.process(await jobFor(pending, 2));
    expect((await caseState(pending.caseId)).status).toBe('PRELIMINARY_RESULT_READY');

    // a refused case goes to a person at once, even with an unfinished upload
    const refused = await submitted(DENY, { assets: 1, final: 'UPLOADED' });
    await r.processor.process(await jobFor(refused));
    expect((await caseState(refused.caseId)).status).toBe('REVIEW_REQUIRED');
  });

  test('a failed upload followed by a good replacement does not hold the case: the provider is called', async () => {
    const c = await submitted(ALLOW, { assets: 2 });
    const [badId, goodId] = [must(c.assetIds[0]), must(c.assetIds[1])];
    await inTx(async (tx) => {
      await tx.query(
        "UPDATE diagnosis.media_assets SET processing_status = 'FAILED', processing_failure_code = 'MEDIA_VALIDATION_FAILED', verified_at = now() - interval '10 minutes' WHERE id = $1",
        [badId],
      );
      await tx.query('UPDATE diagnosis.media_assets SET verified_at = now() WHERE id = $1', [
        goodId,
      ]);
    });
    const r = rig();
    r.provider.setFallback({ kind: 'answer', answer: answerWith('RESULT_READY', goodId) });
    await r.processor.process(await jobFor(c));
    expect(r.provider.calls()).toBe(1);
    expect((await caseState(c.caseId)).status).toBe('PRELIMINARY_RESULT_READY');
    // the failed object is never evidence
    expect(must(r.provider.requests()[0]).evidence.map((e) => e.assetId)).toEqual([goodId]);
  });

  // ---- AC-06: idempotency ------------------------------------------------------------------

  test('a duplicate delivery and a repeat of a finished delivery leave one analysis, one review request and one set of transitions', async () => {
    const held = await submitted(NO_POLICY);
    const rh = rig();
    const heldJob = await jobFor(held);
    await rh.processor.process(heldJob);
    const stateAfterOne = await caseState(held.caseId);
    await rh.processor.process(heldJob);
    await rh.processor.process({ ...heldJob, attempt: 2 });
    expect(await caseState(held.caseId)).toEqual(stateAfterOne);
    expect(await reviews(held.caseId)).toBe(1);
    expect((await typesOf(held.caseId)).filter((t) => t === 'human_review_requested')).toHaveLength(
      1,
    );

    const ok = await submitted(ALLOW, { assets: 1 });
    const r = rig();
    r.provider.setFallback({
      kind: 'answer',
      answer: answerWith('RESULT_READY', must(ok.assetIds[0])),
    });
    const job = await jobFor(ok);
    await r.processor.process(job);
    await r.processor.process(job);
    expect(r.provider.calls()).toBe(1);
    expect(await analyses(ok.caseId)).toBe(1);
    const types = await typesOf(ok.caseId);
    expect(types.filter((t) => t === 'ai_analysis_started')).toHaveLength(1);
    expect(types.filter((t) => t === 'ai_analysis_completed')).toHaveLength(1);
  });

  test('every command of a delivery carries an operation id derived from the event id and the step; another delivery of the same case gets other ids', async () => {
    const seen: [string, string][] = [];
    const spy: DiagnosisApplication = {
      ...diagnosis,
      commands: {
        ...diagnosis.commands,
        startMediaProcessing: (tx, input) => {
          seen.push(['start-media', input.operationId]);
          return diagnosis.commands.startMediaProcessing(tx, input);
        },
        startAnalysis: (tx, input) => {
          seen.push(['start-analysis', input.operationId]);
          return diagnosis.commands.startAnalysis(tx, input);
        },
        recordAIAnalysis: (tx, input) => {
          seen.push(['record-analysis', input.operationId]);
          return diagnosis.commands.recordAIAnalysis(tx, input);
        },
        routeHeldCaseToReview: (tx, input) => {
          seen.push(['route', input.operationId]);
          return diagnosis.commands.routeHeldCaseToReview(tx, input);
        },
      },
    };
    const provider = createFakeProvider({ kind: 'throw' });
    const orchestrator = createOrchestrator({
      database: db(),
      diagnosis: spy,
      store,
      provider,
      settings: SETTINGS,
      logger,
      telemetry,
      sleep: () => Promise.resolve(),
    });
    const c = await submitted(ALLOW, { assets: 1 });
    const eventId = randomUUID();
    await inTx(() => orchestrator.run({ eventId, caseId: c.caseId }));
    expect(seen.map(([step]) => step)).toEqual([
      'start-media',
      'start-analysis',
      'record-analysis',
    ]);
    for (const [step, operationId] of seen) {
      expect(operationId, step).toBe(stepOperationId(eventId, step));
    }
    // the same step of another delivery is another operation
    expect(new Set(seen.map(([, id]) => id)).size).toBe(seen.length);
    expect(stepOperationId(randomUUID(), 'start-media')).not.toBe(seen[0]?.[1]);
    // and the ids are a function of the delivery: a held case routes under its own derived id
    seen.length = 0;
    const held = await submitted(DENY);
    const heldEvent = randomUUID();
    await inTx(() => orchestrator.run({ eventId: heldEvent, caseId: held.caseId }));
    expect(seen).toEqual([
      ['start-media', stepOperationId(heldEvent, 'start-media')],
      ['route', stepOperationId(heldEvent, 'route')],
    ]);
  });

  test('a job is read as the stored event, whatever else it says', async () => {
    const c = await submitted(ALLOW, { assets: 1 });
    const job = await jobFor(c);
    const genuine = job.data as EventEnvelope;
    const read = createEventJobReader({
      database: db(),
      contracts,
      logger,
      clock: () => new Date(),
      eventType: CASE_SUBMITTED_EVENT_TYPE,
      routerJobType: 'fixture-router',
      refusedMessage: 'fixture job refused',
      wrongEventIssue: 'another event',
    });
    const other = { ...genuine, actor_id: randomUUID(), correlation_id: randomUUID() };
    expect(await read({ ...job, data: other })).toEqual(genuine);
    expect(
      await read({ ...job, data: { ...genuine, aggregate_id: randomUUID() } }),
    ).toBeUndefined();
  });

  test('concurrent deliveries of one event: a loser is refused by the domain, never corrupts, and its retry finds the work done', async () => {
    const c = await submitted(ALLOW, { assets: 1 });
    const r = rig();
    r.provider.setFallback({
      kind: 'answer',
      answer: answerWith('RESULT_READY', must(c.assetIds[0])),
    });
    const job = await jobFor(c);
    const settled = await Promise.allSettled([
      r.processor.process(job),
      r.processor.process(job),
      r.processor.process(job),
    ]);
    // a race costs provider calls (each run that read ANALYZING calls it), never extra results
    expect(r.provider.calls()).toBeGreaterThanOrEqual(1);
    expect(r.provider.calls()).toBeLessThanOrEqual(3);
    // at least one run completes; any other fails with a stable refusal, never anything else
    expect(settled.some((x) => x.status === 'fulfilled')).toBe(true);
    for (const x of settled) {
      if (x.status === 'rejected') {
        expect([
          'DIAGNOSIS_IDEMPOTENCY_MISMATCH',
          'VERSION_CONFLICT',
          'DIAGNOSIS_INVALID_STATE_TRANSITION',
        ]).toContain((x.reason as { code?: string }).code);
      }
    }
    // the queue retries a failed run: it reads the finished case and has nothing to drive
    await r.processor.process({ ...job, attempt: 2 });
    expect((await caseState(c.caseId)).status).toBe('PRELIMINARY_RESULT_READY');
    expect(await analyses(c.caseId)).toBe(1);
    const types = await typesOf(c.caseId);
    expect(types.filter((t) => t === 'ai_analysis_started')).toHaveLength(1);
    expect(types.filter((t) => t === 'ai_analysis_completed')).toHaveLength(1);
  });

  test('review M2: a case held for a person waits for unfinished media like any other; a refused case does not', async () => {
    const pending = await submitted(NO_POLICY, { assets: 1, final: 'UPLOADED' });
    const r = rig();
    let error: unknown;
    try {
      await r.processor.process(await jobFor(pending));
    } catch (e) {
      error = e;
    }
    expect((error as AppError).code).toBe(AI_ORCHESTRATOR_WAITING.code);
    expect((await caseState(pending.caseId)).status).toBe('MEDIA_PROCESSING');
    expect(await reviews(pending.caseId)).toBe(0);
    expect(r.provider.calls()).toBe(0);
    // the media finishes: the redelivery routes it to a reviewer, still with no provider call
    await inTx((tx) =>
      tx.query("UPDATE diagnosis.media_assets SET processing_status = 'PROCESSED' WHERE id = $1", [
        must(pending.assetIds[0]),
      ]),
    );
    await r.processor.process(await jobFor(pending, 2));
    expect((await caseState(pending.caseId)).status).toBe('REVIEW_REQUIRED');
    expect(r.provider.calls()).toBe(0);
    // a refused case goes at once (covered above); the contrast is the point of this test
    const refused = await submitted(DENY, { assets: 1, final: 'UPLOADED' });
    await r.processor.process(await jobFor(refused));
    expect((await caseState(refused.caseId)).status).toBe('REVIEW_REQUIRED');
  });

  test('a malformed answer is still counted as billed usage; the case goes to review', async () => {
    exporter.clear();
    const c = await submitted(ALLOW, { assets: 1 });
    const r = rig({
      versions: {
        read: () =>
          Promise.resolve({
            modelVersionId: versions.model,
            promptVersionId: versions.prompt,
            ruleVersionId: versions.rule,
          }),
      },
    });
    // FIX-DIAG-012: the billed answer is stored too (7 and 3 units, no price) with the versions the
    // send ran as, and no case on it
    const storedCalls = () =>
      count(
        `SELECT count(*)::text AS n FROM diagnosis.ai_provider_calls
          WHERE input_units = 7 AND output_units = 3 AND cost_micro_usd IS NULL
            AND model_version_id = $1 AND prompt_version_id = $2 AND rule_version_id = $3`,
        [versions.model, versions.prompt, versions.rule],
      );
    const storedBefore = await storedCalls();
    r.provider.setFallback({
      kind: 'answer',
      answer: {
        ...answerWith('RESULT_READY', must(c.assetIds[0])),
        schemaVersion: 2,
        usage: { inputUnits: 7, outputUnits: 3 },
      },
    });
    await r.processor.process(await jobFor(c));
    expect((await caseState(c.caseId)).status).toBe('REVIEW_REQUIRED');
    expect(await storedCalls()).toBe(storedBefore + 1);
    const units = exporter.records
      .filter((x) => x.kind === 'metric' && x.name === 'diagnosis.ai_usage_units')
      .map((x) => (x.kind === 'metric' ? [x.labels.kind, x.value] : []));
    expect(units).toEqual(
      expect.arrayContaining([
        ['input', 7],
        ['output', 3],
      ]),
    );
  });

  test('review N6: an old event replayed after the case went back for more evidence and was resubmitted ends as skipped, with no failure row and no change; the newer event drives the case', async () => {
    const c = await submitted(NO_POLICY, { assets: 1 });
    const r = rig();
    const first = await jobFor(c);
    await r.processor.process(first);
    expect((await caseState(c.caseId)).status).toBe('REVIEW_REQUIRED');
    // a reviewer sends it back for more evidence, and the household submits again
    const review = must(
      (await diagnosis.queries.listHumanReviewQueue(200)).reviews.find(
        (x) => x.diagnostic_case_id === c.caseId,
      ),
    );
    const reviewer = randomUUID();
    const started = await inTx((tx) =>
      diagnosis.commands.startHumanReview(tx, {
        actor: { type: 'user', userId: reviewer },
        operationId: randomUUID(),
        reviewId: review.review_id,
        body: { expected_version: review.case_version },
      }),
    );
    await inTx((tx) =>
      diagnosis.commands.requestMoreEvidence(tx, {
        actor: { type: 'user', userId: reviewer },
        operationId: randomUUID(),
        reviewId: review.review_id,
        body: { expected_version: started.data.case_version },
      }),
    );
    expect((await caseState(c.caseId)).status).toBe('DRAFT');
    const draft = await caseState(c.caseId);
    safety.scriptNoActivePolicy();
    await inTx((tx) =>
      diagnosis.commands.submitDiagnosticCase(tx, {
        actor: { type: 'user', userId: c.userId },
        operationId: randomUUID(),
        caseId: c.caseId,
        body: { expected_version: draft.version },
        propertyContext: c.context,
      }),
    );
    const resubmitted = await caseState(c.caseId);
    expect(resubmitted.status).toBe('SUBMITTED');
    // the old event replays: nothing changes, nothing fails
    await r.processor.process({ ...first, attempt: 2 });
    expect(await caseState(c.caseId)).toEqual(resubmitted);
    expect(await openFailures(first.id)).toEqual([]);
    expect(r.provider.calls()).toBe(0);
    // the newer event drives the case to a reviewer again
    await r.processor.process(await jobFor(c, 1, true, 1));
    expect((await caseState(c.caseId)).status).toBe('REVIEW_REQUIRED');
  });

  test('a crash after each step: the redelivery continues from the stored state and produces the one result', async () => {
    // a process that dies right after the commit of a step: the commit happened, the job failed
    const stops = ['start-media', 'start-analysis', 'record-analysis'] as const;
    for (const stop of stops) {
      const c = await submitted(ALLOW, { assets: 1 });
      let armed = true;
      const provider = createFakeProvider({
        kind: 'answer',
        answer: answerWith('RESULT_READY', must(c.assetIds[0])),
      });
      // crash by failing the database handle after the named commit
      const failing = {
        transaction: async <T>(work: (tx: Transaction) => Promise<T>): Promise<T> => {
          const done = await db().transaction(work);
          if (armed && (await stepDone(c.caseId, stop))) {
            armed = false;
            throw new Error('process died after the commit');
          }
          return done;
        },
      };
      const orchestrator = createOrchestrator({
        database: failing,
        diagnosis,
        store,
        provider,
        settings: SETTINGS,
        logger,
        telemetry,
        sleep: () => Promise.resolve(),
      });
      const processor = createCaseJobProcessor({
        database: db(),
        contracts,
        orchestrator,
        logger,
        telemetry,
      });
      const job = await jobFor(c);
      await expect(processor.process(job), stop).rejects.toThrow('process died');
      await processor.process({ ...job, attempt: 2 });
      expect((await caseState(c.caseId)).status, stop).toBe('PRELIMINARY_RESULT_READY');
      expect(await analyses(c.caseId), stop).toBe(1);
      const types = await typesOf(c.caseId);
      expect(
        types.filter((t) => t === 'ai_analysis_started'),
        stop,
      ).toHaveLength(1);
      expect(
        types.filter((t) => t === 'ai_analysis_completed'),
        stop,
      ).toHaveLength(1);
    }
  });

  // ---- G-OPS-004-7: the finished marker ------------------------------------------------------

  const finished = (eventId: string) =>
    count(
      "SELECT count(*) AS n FROM platform.idempotency_records WHERE operation = 'event-consumer:diagnosis.ai-case-finished' AND idempotency_key = $1",
      [eventId],
    );
  /** An allowed case with one processed upload, its job and a provider that answers for it. */
  async function readyCase() {
    const c = await submitted(ALLOW, { assets: 1 });
    const provider = createFakeProvider({
      kind: 'answer',
      answer: answerWith('RESULT_READY', must(c.assetIds[0])),
    });
    return { c, provider, job: await jobFor(c) };
  }
  /** A processor whose analysis runs over `orchestrating` and whose marker is written over `marking`. */
  function processorOver(
    provider: FakeProvider,
    orchestrating: Pick<Database, 'transaction'>,
    marking: Pick<Database, 'transaction'> = db(),
  ): CaseJobProcessor {
    return createCaseJobProcessor({
      database: marking,
      contracts,
      orchestrator: createOrchestrator({
        database: orchestrating,
        diagnosis,
        store,
        provider,
        settings: SETTINGS,
        logger,
        telemetry,
        sleep: () => Promise.resolve(),
      }),
      logger,
      telemetry,
    });
  }

  test('G-OPS-004-7: the worker stops after the provider answered and the result was saved, before the marker: the next delivery writes it and pays nothing', async () => {
    const { c, provider, job } = await readyCase();
    // the process dies at the write of the marker: that transaction never commits
    const dying: Pick<Database, 'transaction'> = {
      transaction: (work) =>
        db().transaction(async (tx) => {
          const done = await work(tx);
          const written = await tx.query<{ n: string }>(
            "SELECT count(*) AS n FROM platform.idempotency_records WHERE operation = 'event-consumer:diagnosis.ai-case-finished' AND idempotency_key = $1",
            [job.id],
          );
          if (Number(must(written.rows[0]).n) > 0) throw new Error('process died');
          return done;
        }),
    };
    await expect(processorOver(provider, db(), dying).process(job)).rejects.toThrow('process died');
    expect(provider.calls()).toBe(1);
    expect(await analyses(c.caseId)).toBe(1);
    expect(await finished(job.id)).toBe(0);

    await processorOver(provider, db()).process({ ...job, attempt: 2 });
    expect(provider.calls()).toBe(1);
    expect(await analyses(c.caseId)).toBe(1);
    expect(await finished(job.id)).toBe(1);
    expect((await caseState(c.caseId)).status).toBe('PRELIMINARY_RESULT_READY');
  });

  test('G-OPS-004-7, the known limit: the worker stops after the provider answered but before the result is saved: the answer is gone, so the next delivery pays once more and saves one result', async () => {
    const { c, provider, job } = await readyCase();
    // the cost record is the first write after the answer and never fails an analysis; both it
    // and the save of the result are lost with the process
    let refusals = 0;
    const stopped: Pick<Database, 'transaction'> = {
      transaction: (work) => {
        if (refusals < 2 && provider.calls() > 0) {
          refusals += 1;
          return Promise.reject(new Error('process died'));
        }
        return db().transaction(work);
      },
    };
    await expect(processorOver(provider, stopped).process(job)).rejects.toThrow('process died');
    expect(provider.calls()).toBe(1);
    expect(await analyses(c.caseId)).toBe(0);
    expect(await finished(job.id)).toBe(0);

    await processorOver(provider, db()).process({ ...job, attempt: 2 });
    expect(provider.calls()).toBe(2);
    expect(await analyses(c.caseId)).toBe(1);
    // finished now: any later repeat pays nothing
    await processorOver(provider, db()).process({ ...job, attempt: 1 });
    expect(provider.calls()).toBe(2);
  });

  test('G-OPS-004-7, a deployment both ways: a repeat from the old main worker runs nothing on the new AI worker, and a delivery the old AI worker finished without a marker is closed without a second call', async () => {
    const { c, provider, job } = await readyCase();
    const processor = processorOver(provider, db());
    await processor.process(job);
    const done = await caseState(c.caseId);

    // new AI worker, old main worker: it sends the event again each time the old job is cleaned up
    sink.clear();
    await processor.process(job);
    await processor.process(job);
    expect(
      sink.records.filter((r) => r.message === 'orchestrator job already finished'),
    ).toHaveLength(2);
    expect(sink.records.filter((r) => r.message === 'orchestrator step')).toEqual([]);

    // new main worker, old AI worker: the work is done and nothing says so. The next delivery to the
    // new AI worker finds nothing to do and writes the marker
    await inTx((tx) =>
      tx.query('DELETE FROM platform.idempotency_records WHERE idempotency_key = $1', [job.id]),
    );
    await processor.process(job);
    expect(await finished(job.id)).toBe(1);
    expect(provider.calls()).toBe(1);
    expect(await analyses(c.caseId)).toBe(1);
    expect(await caseState(c.caseId)).toEqual(done);
  });

  test('G-OPS-004-7: a delivery that ended in a failure record has no finished marker; the record owns it', async () => {
    const c = await submitted(ALLOW, { assets: 1, final: 'UPLOADED' });
    const { processor } = rig();
    const job = await jobFor(c);
    const error = await processor.process(job).catch((e: unknown) => e);
    await processor.onExhausted(job, error);
    expect(await finished(job.id)).toBe(0);
  });

  /** Whether the named step's operation id has been committed for the case. */
  async function stepDone(caseId: string, step: string): Promise<boolean> {
    const names: Record<string, string> = {
      'start-media': 'StartMediaProcessing',
      'start-analysis': 'StartAnalysis',
      'record-analysis': 'ApplyAnalysisResult',
    };
    return (
      (await count(
        'SELECT count(*) AS n FROM diagnosis.case_operations WHERE diagnostic_case_id = $1 AND command = $2',
        [caseId, must(names[step])],
      )) > 0
    );
  }

  // ---- terminal failure --------------------------------------------------------------------

  test('an exhausted job leaves one failure row; a case still ANALYZING goes to a reviewer, one waiting for media stays with the row', async () => {
    // a case left ANALYZING by a crash: start it by hand through the commands, as the orchestrator would
    const c = await submitted(ALLOW, { assets: 1 });
    const state = await caseState(c.caseId);
    const media = await inTx((tx) =>
      diagnosis.commands.startMediaProcessing(tx, {
        actor: worker,
        operationId: randomUUID(),
        caseId: c.caseId,
        expectedVersion: state.version,
      }),
    );
    await inTx((tx) =>
      diagnosis.commands.startAnalysis(tx, {
        actor: worker,
        operationId: randomUUID(),
        caseId: c.caseId,
        expectedVersion: media.data.version,
      }),
    );
    expect((await caseState(c.caseId)).status).toBe('ANALYZING');
    const r = rig();
    const job = await jobFor(c, 3);
    await r.processor.onExhausted(job, new AppError(AI_ORCHESTRATOR_WAITING));
    expect((await caseState(c.caseId)).status).toBe('REVIEW_REQUIRED');
    expect(await recommendations(c.caseId)).toBe(0);
    const failures = await openFailures(job.id);
    expect(failures).toEqual([
      expect.objectContaining({
        job_type: ORCHESTRATOR_JOB_TYPE,
        entity_id: c.caseId,
        last_error_code: AI_ORCHESTRATOR_WAITING.code,
      }),
    ]);
    // a second exhaustion is a no-op for the case and keeps the one row
    await r.processor.onExhausted(job, new AppError(AI_ORCHESTRATOR_WAITING));
    expect(await openFailures(job.id)).toHaveLength(1);

    // media that never became final: the case stays, the row is the record
    const waiting = await submitted(ALLOW, { assets: 1, final: 'UPLOADED' });
    const wjob = await jobFor(waiting, 3);
    let failed = false;
    try {
      await r.processor.process(wjob);
    } catch {
      failed = true;
    }
    expect(failed).toBe(true);
    await r.processor.onExhausted(wjob, new AppError(AI_ORCHESTRATOR_WAITING));
    expect((await caseState(waiting.caseId)).status).toBe('MEDIA_PROCESSING');
    expect(await openFailures(wjob.id)).toHaveLength(1);
    // the held-case list does not carry it: it is not held, and an engineer finds it by the row
    expect(
      (await diagnosis.queries.listHeldCases()).cases.some(
        (x) => x.diagnostic_case_id === waiting.caseId,
      ),
    ).toBe(false);
    // a success later resolves the row
    await inTx((tx) =>
      tx.query("UPDATE diagnosis.media_assets SET processing_status = 'PROCESSED' WHERE id = $1", [
        must(waiting.assetIds[0]),
      ]),
    );
    r.provider.setFallback({
      kind: 'answer',
      answer: answerWith('RESULT_READY', must(waiting.assetIds[0])),
    });
    await r.processor.process(wjob);
    expect(await openFailures(wjob.id)).toHaveLength(0);
  });

  async function openFailures(jobId: string) {
    return (
      await db().transaction((tx) =>
        tx.query<{ job_type: string; entity_id: string; last_error_code: string }>(
          "SELECT job_type, entity_id, last_error_code FROM platform.job_failures WHERE job_id = $1 AND job_type = $2 AND status = 'open'",
          [jobId, ORCHESTRATOR_JOB_TYPE],
        ),
      )
    ).rows;
  }

  // ---- the contract of the job entry --------------------------------------------------------

  test('an event that is not the registered submitted event, or does not match the outbox, is refused once and never driven', async () => {
    const c = await submitted(ALLOW, { assets: 1 });
    const job = await jobFor(c);
    const r = rig();
    const forged = {
      ...job,
      id: randomUUID(),
      data: {
        ...(job.data as object),
        payload: { ...(job.data as { payload: object }).payload, case_version: 99 },
      },
    } as EventJob;
    await r.processor.process(forged);
    expect(
      await count(
        "SELECT count(*) AS n FROM platform.job_failures WHERE job_type = 'ai-orchestrator-router' AND job_id = $1",
        [forged.id],
      ),
    ).toBe(1);
    expect((await caseState(c.caseId)).status).toBe('SUBMITTED');
    expect(r.provider.calls()).toBe(0);
  });

  test('the settings have no default: a missing or invalid one is refused at construction', () => {
    const base = { ...SETTINGS };
    for (const bad of [
      { ...base, callTimeoutMs: 0 },
      { ...base, providerAttempts: 0 },
      { ...base, backoffMs: -1 },
      { ...base, readLinkSeconds: 1.5 },
      {
        callTimeoutMs: 1,
        providerAttempts: 1,
        readLinkSeconds: 1,
      } as unknown as OrchestratorSettings,
    ]) {
      expect(() => rig({ settings: bad })).toThrow(TypeError);
    }
  });
});
