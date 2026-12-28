import { randomUUID } from 'node:crypto';

import { recordAuditEvent } from '@fixora/platform-audit';
import type { Database, Transaction } from '@fixora/platform-database';
import * as testing from '@fixora/platform-database/testing';
import { systemActorId } from '@fixora/platform-events';
import {
  createLogger,
  createMemorySink,
  createTelemetry,
  runWithContext,
} from '@fixora/platform-observability';
import { createMemoryExporter } from '@fixora/platform-observability/testing';
import { noActiveVersionError } from '@fixora/platform-policy';
import type { Outbox } from '@fixora/platform-outbox';
import { type OutboxEventRow, readOutboxEvents } from '@fixora/platform-outbox/testing';
import { createMemoryObjectStore } from '@fixora/platform-storage/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  AI_WORKER_KEY,
  type DiagnosisApplication,
  type MediaLimits,
  createDiagnosisApplication,
  createStaticMediaConsent,
  createStaticPropertyAccess,
  createStaticSafetyPolicy,
} from '../../contracts/application.js';
import {
  type TestHandle,
  closeTestDatabase,
  newId,
  openTestDatabase,
  registerVersions,
  testOutbox,
} from '../../infrastructure/repositories/diagnosis.test-support.js';
import { diagnosticCaseRepository } from '../../infrastructure/repositories/case-repository.js';
import { mediaProcessingCompletedEvent } from './diagnosis-events.js';
import { confirmed } from './safety-answers.test-support.js';

/**
 * FIX-DIAG-004 Part A on a real PostgreSQL (AC-01, decisions D-1, D-5, D-8): each command appends
 * its events, in order and in its own transaction, through the real outbox; a replay appends
 * nothing; a failing append rolls the state change back; `MEDIA_PROCESSING_COMPLETED` is accepted
 * by the real outbox (its call site is FIX-DIAG-006). Duplicate delivery (AC-02) is not applicable
 * to this part: Diagnosis consumes no event here (plan D-3).
 */
const LIMITS: MediaLimits = {
  allowedContentTypes: ['video/mp4', 'audio/mp4'],
  maxSizeBytes: 1_000_000,
  maxAssetsPerCase: 3,
  maxDurationSeconds: null,
};
const WORKER_ID = systemActorId(AI_WORKER_KEY);
const worker = { type: 'system', id: WORKER_ID } as const;
const property = () => ({
  propertyId: newId(),
  householdId: newId(),
  version: 3,
  scope: { geography: { country: 'US', state: 'TX', market: 'houston' } },
  archived: false,
  hasEquipment: () => Promise.resolve(true),
});
const ALLOW = {
  policyName: 'diagnosis.safety-check',
  policyVersion: 'v1',
  outcome: 'allow',
  reasonCodes: ['NO_REVIEW_REQUIRED_BY_VERSION'],
} as const;

describe('FIX-DIAG-004 Part A: the commands append their events', () => {
  let handle: TestHandle | undefined;
  const consent = createStaticMediaConsent();
  const safety = createStaticSafetyPolicy();
  const store = createMemoryObjectStore();
  const identity = {
    service_name: 'fixora-api',
    service_version: 'test',
    environment: 'development',
  } as const;
  const sink = createMemorySink();
  const logger = createLogger({ identity, sink, level: 'debug' });
  const telemetry = createTelemetry({ identity, exporter: createMemoryExporter() });
  const db = (): Database => {
    if (handle === undefined) throw new Error('database not initialised');
    return handle.database;
  };
  const make = (outbox: Outbox = testOutbox()): DiagnosisApplication =>
    createDiagnosisApplication({
      database: db(),
      logger,
      telemetry,
      outbox,
      governance: {
        settings: {
          maxEvidenceReturns: 1,
          maxWaitSeconds: null,
          approvedRecommendationCodes: ['FIXTURE_RECOMMENDATION'],
        },
        mediaLimits: LIMITS,
      },
      consent,
      propertyAccess: createStaticPropertyAccess(),
      safety,
      objectStore: store,
      audit: (tx, input) => recordAuditEvent(tx, input),
    });
  const inTx = <T>(work: (tx: Transaction) => Promise<T>, correlation = randomUUID()): Promise<T> =>
    runWithContext({ correlation_id: correlation, request_id: randomUUID() }, () =>
      db().transaction(work),
    );
  const short = (row: OutboxEventRow): string => row.event_type.replace('fixora.diagnosis_ai.', '');
  /**
   * The event types of a case in outbox order. Rows of one transaction share a millisecond and so
   * sort by event id, so the platform gives them no order; events of one transition share a
   * `case_version` (plan critique 6). Callers compare such a group as a set.
   */
  const types = async (caseId: string): Promise<string[]> =>
    (await readOutboxEvents(db(), { aggregateId: caseId })).map(short);
  const groups = async (caseId: string): Promise<string[][]> => {
    const out = new Map<number, string[]>();
    for (const row of await readOutboxEvents(db(), { aggregateId: caseId })) {
      const version = (row.payload_json as { case_version: number }).case_version;
      out.set(version, [...(out.get(version) ?? []), short(row)].sort());
    }
    return [...out.entries()].sort(([x], [y]) => x - y).map(([, names]) => names);
  };
  const rows = (caseId: string): Promise<readonly OutboxEventRow[]> =>
    readOutboxEvents(db(), { aggregateId: caseId });

  beforeAll(async () => {
    handle = await openTestDatabase(testing);
    safety.script(ALLOW);
  });
  afterAll(async () => {
    await closeTestDatabase(handle);
  });

  async function open(app: DiagnosisApplication) {
    const userId = newId();
    const created = await inTx((tx) =>
      app.commands
        .createDiagnosticCase(tx, {
          actor: { type: 'user', userId },
          body: {},
          propertyContext: property(),
        })
        .then(confirmed(tx)),
    );
    return { userId, caseId: created.data.diagnostic_case_id, version: created.data.version };
  }

  async function submit(app: DiagnosisApplication, c: Awaited<ReturnType<typeof open>>) {
    const out = await inTx((tx) =>
      app.commands.submitDiagnosticCase(tx, {
        actor: { type: 'user', userId: c.userId },
        operationId: newId(),
        caseId: c.caseId,
        body: { expected_version: c.version },
        propertyContext: property(),
      }),
    );
    return { ...c, version: out.data.version };
  }

  async function worker2(
    app: DiagnosisApplication,
    c: { caseId: string; version: number },
    name: 'startMediaProcessing' | 'startAnalysis',
    operationId = newId(),
  ) {
    const out = await inTx((tx) =>
      app.commands[name](tx, {
        actor: worker,
        operationId,
        caseId: c.caseId,
        expectedVersion: c.version,
      }),
    );
    return { ...c, version: out.data.version };
  }

  const submission = (
    versions: Awaited<ReturnType<typeof registerVersions>>,
    outcome: string,
    extra: Record<string, unknown> = {},
  ) => ({
    outcome,
    providerKey: versions.providerKey,
    modelVersionId: versions.modelVersionId,
    promptVersionId: versions.promptVersionId,
    ruleVersionId: versions.ruleVersionId,
    inputReferences: [{ kind: 'intake_answer', id: newId() }],
    propertyContextVersion: 3,
    ...extra,
  });

  async function analyzing(app: DiagnosisApplication) {
    const c = await submit(app, await open(app));
    const m = await worker2(app, c, 'startMediaProcessing');
    return worker2(app, m, 'startAnalysis');
  }

  async function record(
    app: DiagnosisApplication,
    c: { caseId: string; version: number },
    analysis: { kind: 'output'; output: unknown } | { kind: 'failure'; reason: 'TIMEOUT' },
    operationId = newId(),
  ) {
    return inTx((tx) =>
      app.commands.recordAIAnalysis(tx, {
        actor: worker,
        operationId,
        caseId: c.caseId,
        expectedVersion: c.version,
        analysis,
      }),
    );
  }

  test('AC-01: the happy path appends one event per command, in order, with the right actor and the request correlation', async () => {
    const app = make();
    const versions = await inTx((tx) => registerVersions(tx));
    const c = await open(app);
    consent.grant(c.userId);
    const asked = await inTx((tx) =>
      app.commands.requestMediaUpload(tx, {
        propertyContext: property(),
        actor: { type: 'user', userId: c.userId },
        operationId: newId(),
        caseId: c.caseId,
        body: { content_type: 'video/mp4', size_bytes: 1000, purpose: 'diagnostic_original' },
      }),
    );
    store.put(`diagnostics/${c.caseId}/original/${asked.data.asset_id}`, {
      contentType: 'video/mp4',
      sizeBytes: 1000,
    });
    const correlation = randomUUID();
    await inTx(
      (tx) =>
        app.commands.confirmMediaUpload(tx, {
          actor: { type: 'user', userId: c.userId },
          operationId: newId(),
          caseId: c.caseId,
          assetId: asked.data.asset_id,
        }),
      correlation,
    );
    const s = await submit(app, { ...c, version: 3 });
    const m = await worker2(app, s, 'startMediaProcessing');
    const a = await worker2(app, m, 'startAnalysis');
    const recorded = await record(app, a, {
      kind: 'output',
      output: submission(versions, 'RESULT_READY'),
    });
    const published = await inTx((tx) =>
      app.commands.publishPreliminaryResult(tx, {
        actor: worker,
        operationId: newId(),
        caseId: c.caseId,
        expectedVersion: recorded.data.version,
        recommendationCode: 'FIXTURE_RECOMMENDATION',
        scopeContent: { note: 'inspect' },
      }),
    );
    await inTx((tx) =>
      app.commands.createEstimateVersion(tx, {
        actor: worker,
        operationId: newId(),
        caseId: c.caseId,
        content: { note: 'draft' },
        expectedEstimateVersion: 0,
      }),
    );
    expect(published.data.status).toBe('CUSTOMER_DECISION');
    expect(await groups(c.caseId)).toEqual([
      ['diagnostic_case_created'],
      ['media_upload_authorized'],
      ['media_uploaded'],
      ['diagnostic_case_submitted'],
      ['ai_analysis_started'],
      ['ai_analysis_completed'],
      ['diagnostic_result_ready', 'estimate_created', 'preliminary_scope_created'],
    ]);
    const stored = await rows(c.caseId);
    for (const row of stored) {
      expect(row.aggregate_type).toBe('DiagnosticCase');
      expect(row.market_id).toBeNull();
      expect(row.causation_id).toBeNull();
    }
    const byType = (name: string) =>
      stored.find((row) => row.event_type === `fixora.diagnosis_ai.${name}`);
    expect(byType('diagnostic_case_created')).toMatchObject({
      actor_type: 'user',
      actor_id: c.userId,
    });
    expect(byType('media_uploaded')?.correlation_id).toBe(correlation);
    expect(byType('ai_analysis_started')).toMatchObject({
      actor_type: 'system',
      actor_id: WORKER_ID,
    });
    expect(byType('diagnostic_case_submitted')?.payload_json).toMatchObject({
      status: 'SUBMITTED',
      verified_media_count: 1,
      safety_check_outcome: 'allow',
    });
    // case versions order the events of the aggregate (Constitution section 6.10)
    const versionsSeen = stored.map(
      (row) => (row.payload_json as { case_version: number }).case_version,
    );
    expect([...versionsSeen].sort((x, y) => x - y)).toEqual(versionsSeen);
    // the log line names types, never a payload
    expect(JSON.stringify(sink.records)).not.toContain('FIXTURE_RECOMMENDATION');
  });

  test('a safety escalation appends the analysis, the escalation and the review request, in that order', async () => {
    const app = make();
    const versions = await inTx((tx) => registerVersions(tx));
    const a = await analyzing(app);
    const out = await record(app, a, {
      kind: 'output',
      output: submission(versions, 'SAFETY_ESCALATION', {
        safetyFindings: [
          { findingCode: 'FIXTURE_FINDING', sourceType: 'AI_INFERRED', ruleVersionId: null },
        ],
      }),
    });
    expect(out.data.status).toBe('REVIEW_REQUIRED');
    expect((await groups(a.caseId)).at(-1)).toEqual([
      'ai_analysis_completed',
      'human_review_requested',
      'safety_escalated',
    ]);
    const escalated = (await rows(a.caseId)).find((r) => r.event_type.endsWith('safety_escalated'));
    const payload = escalated?.payload_json as { safety_finding_ids: string[] };
    expect(payload.safety_finding_ids).toHaveLength(1);
    expect(JSON.stringify(escalated?.payload_json)).not.toContain('FIXTURE_FINDING');
  });

  test('more evidence from an analysis, a failure and a human review each append their events', async () => {
    const app = make();
    const versions = await inTx((tx) => registerVersions(tx));
    // analysis asks for more evidence -> back to DRAFT
    const more = await analyzing(app);
    await record(app, more, {
      kind: 'output',
      output: submission(versions, 'MORE_EVIDENCE_REQUIRED'),
    });
    expect((await groups(more.caseId)).at(-1)).toEqual([
      'ai_analysis_completed',
      'more_evidence_requested',
    ]);
    // a timeout routes to review with its closed reason
    const failed = await analyzing(app);
    const timeout = await record(app, failed, { kind: 'failure', reason: 'TIMEOUT' });
    expect(timeout.data.status).toBe('REVIEW_REQUIRED');
    const requested = (await rows(failed.caseId)).find((row) =>
      row.event_type.endsWith('human_review_requested'),
    );
    expect(requested).toBeDefined();
    expect(requested?.payload_json).toMatchObject({
      failure_reason: 'TIMEOUT',
      analysis_id: null,
      analysis_outcome: null,
    });
    // a reviewer completes it with a result, and another asks for more evidence
    const reviewer = newId();
    const complete = async (
      app2: DiagnosisApplication,
      reviewId: string,
      caseVersion: number,
      outcome: 'RESULT_READY' | 'MORE_EVIDENCE_REQUIRED',
      caseId: string,
    ) => {
      const started = await inTx((tx) =>
        app2.commands.startHumanReview(tx, {
          actor: { type: 'user', userId: reviewer },
          operationId: newId(),
          reviewId,
          body: { expected_version: caseVersion },
        }),
      );
      await inTx((tx) =>
        app2.commands.completeHumanReview(tx, {
          actor: { type: 'user', userId: reviewer },
          operationId: newId(),
          reviewId,
          body: { expected_version: started.data.case_version, outcome },
        }),
      );
      return types(caseId);
    };
    const doneResult = await complete(
      app,
      timeout.data.review_id ?? '',
      timeout.data.version,
      'RESULT_READY',
      failed.caseId,
    );
    expect(doneResult).toContain('human_review_completed');
    const held = await analyzing(app);
    const reviewed = await record(app, held, {
      kind: 'output',
      output: submission(versions, 'HUMAN_REVIEW_REQUIRED'),
    });
    const doneMore = await complete(
      app,
      reviewed.data.review_id ?? '',
      reviewed.data.version,
      'MORE_EVIDENCE_REQUIRED',
      held.caseId,
    );
    expect(doneMore.slice(-2).sort()).toEqual([
      'human_review_completed',
      'more_evidence_requested',
    ]);
    const humanRows = (await rows(held.caseId)).slice(-2);
    expect(humanRows.every((row) => row.actor_id === reviewer)).toBe(true);
    expect(
      humanRows.find((row) => row.event_type.endsWith('more_evidence_requested'))?.payload_json,
    ).toMatchObject({ requested_by: 'HUMAN_REVIEW' });
  });

  test('a replay of a worker command appends nothing', async () => {
    const app = make();
    const versions = await inTx((tx) => registerVersions(tx));
    const c = await submit(app, await open(app));
    const media = newId();
    const m = await worker2(app, c, 'startMediaProcessing', media);
    const startOp = newId();
    const a = await worker2(app, m, 'startAnalysis', startOp);
    const analysisOp = newId();
    const analysisInput = {
      kind: 'output' as const,
      output: submission(versions, 'HUMAN_REVIEW_REQUIRED'),
    };
    await record(app, a, analysisInput, analysisOp);
    const before = await types(c.caseId);
    // the same operation ids again, with the versions the first runs read
    await worker2(app, m, 'startAnalysis', startOp);
    await record(app, a, analysisInput, analysisOp);
    expect(await types(c.caseId)).toEqual(before);
  });

  test('a failing append rolls the state change back (AC-01)', async () => {
    const real = testOutbox();
    const failingOn = (suffix: string): Outbox => ({
      async append(tx, input) {
        const stored = await real.append(tx, input);
        if (input.event_type.endsWith(suffix)) throw new Error('append down');
        return stored;
      },
    });
    const userId = newId();
    const refused = make(failingOn('diagnostic_case_created'));
    await expect(
      inTx((tx) =>
        refused.commands
          .createDiagnosticCase(tx, {
            actor: { type: 'user', userId },
            body: {},
            propertyContext: property(),
          })
          .then(confirmed(tx)),
      ),
    ).rejects.toThrow('append down');
    const cases = await inTx((tx) =>
      tx.query('SELECT count(*)::int AS n FROM diagnosis.diagnostic_cases WHERE user_id = $1', [
        userId,
      ]),
    );
    expect(cases.rows[0]).toEqual({ n: 0 });

    // a later failure undoes the change and the events appended before it
    const app = make();
    const c = await open(app);
    const failing = make(failingOn('diagnostic_case_submitted'));
    await expect(
      inTx((tx) =>
        failing.commands.submitDiagnosticCase(tx, {
          actor: { type: 'user', userId: c.userId },
          operationId: newId(),
          caseId: c.caseId,
          body: { expected_version: c.version },
          propertyContext: property(),
        }),
      ),
    ).rejects.toThrow('append down');
    expect((await app.queries.getAnalysisStatus(c.caseId)).status).toBe('DRAFT');
    expect(await types(c.caseId)).toEqual(['diagnostic_case_created']);
  });

  test('a refused command appends nothing', async () => {
    const app = make();
    const c = await open(app);
    const refusedStale = inTx((tx) =>
      app.commands.submitDiagnosticCase(tx, {
        actor: { type: 'user', userId: c.userId },
        operationId: newId(),
        caseId: c.caseId,
        body: { expected_version: 99 },
        propertyContext: property(),
      }),
    );
    await expect(refusedStale).rejects.toMatchObject({ code: 'VERSION_CONFLICT' });
    expect(await types(c.caseId)).toEqual(['diagnostic_case_created']);
  });

  test('a submit whose safety evaluation fails appends nothing', async () => {
    const app = make();
    const c = await open(app);
    safety.script(new Error('policy source down'));
    try {
      await expect(submit(app, c)).rejects.toMatchObject({
        code: 'DIAGNOSIS_SAFETY_POLICY_UNAVAILABLE',
      });
    } finally {
      safety.script(ALLOW);
    }
    expect(await types(c.caseId)).toEqual(['diagnostic_case_created']);
  });

  test('an unresolved policy holds the case: submitted, then never analysed', async () => {
    const app = make();
    const c = await open(app);
    safety.script(noActiveVersionError());
    try {
      const held = await submit(app, c);
      const m = await worker2(app, held, 'startMediaProcessing', newId());
      await expect(worker2(app, m, 'startAnalysis', newId())).rejects.toMatchObject({
        code: 'DIAGNOSIS_SAFETY_CHECK_NOT_ALLOWED',
      });
    } finally {
      safety.script(ALLOW);
    }
    const published = await types(c.caseId);
    expect(published).toContain('diagnostic_case_submitted');
    expect(published).not.toContain('ai_analysis_started');
  });

  test('two concurrent runs of one analysis operation publish one analysis', async () => {
    const app = make();
    const versions = await inTx((tx) => registerVersions(tx));
    const c = await submit(app, await open(app));
    const m = await worker2(app, c, 'startMediaProcessing', newId());
    const a = await worker2(app, m, 'startAnalysis', newId());
    const operation = newId();
    const input = { kind: 'output' as const, output: submission(versions, 'SAFETY_ESCALATION') };
    const runs = await Promise.allSettled([
      record(app, a, input, operation),
      record(app, a, input, operation),
    ]);
    expect(runs.some((run) => run.status === 'fulfilled')).toBe(true);
    const published = await types(c.caseId);
    expect(published.filter((name) => name === 'ai_analysis_completed')).toHaveLength(1);
    expect(published.filter((name) => name === 'safety_escalated')).toHaveLength(1);
  });

  test('MEDIA_PROCESSING_COMPLETED is accepted by the real outbox: committed with its transaction, absent when that rolls back (D-2)', async () => {
    const app = make();
    const c = await open(app);
    consent.grant(c.userId);
    const asked = await inTx((tx) =>
      app.commands.requestMediaUpload(tx, {
        propertyContext: property(),
        actor: { type: 'user', userId: c.userId },
        operationId: newId(),
        caseId: c.caseId,
        body: { content_type: 'video/mp4', size_bytes: 1000, purpose: 'diagnostic_original' },
      }),
    );
    const loaded = await inTx((tx) => diagnosticCaseRepository.loadCase(tx, c.caseId));
    const asset = loaded?.mediaAssets.find((a) => a.id === asked.data.asset_id);
    if (loaded === undefined || asset === undefined) throw new Error('the fixture case is missing');
    const outbox = testOutbox();
    const event = mediaProcessingCompletedEvent(
      { actor: worker, occurredAt: new Date() },
      loaded.case,
      { ...asset, processingStatus: 'FAILED' },
      'FIXTURE_FAILURE',
    );
    const count = async () =>
      (await types(c.caseId)).filter((t) => t === 'media_processing_completed').length;
    await expect(
      inTx(async (tx) => {
        await outbox.append(tx, event);
        throw new Error('rolled back');
      }),
    ).rejects.toThrow('rolled back');
    expect(await count()).toBe(0);
    await inTx((tx) => outbox.append(tx, event));
    expect(await count()).toBe(1);
    const stored = (await rows(c.caseId)).find((r) =>
      r.event_type.endsWith('processing_completed'),
    );
    expect(stored).toMatchObject({ actor_type: 'system', actor_id: WORKER_ID });
    expect(stored?.payload_json).toMatchObject({
      media_asset_id: asset.id,
      object_class: 'original',
      processing_status: 'FAILED',
      failure_code: 'FIXTURE_FAILURE',
    });
  });

  test('createDiagnosisApplication refuses a composition without an outbox (D-8)', () => {
    expect(() =>
      createDiagnosisApplication({
        database: db(),
        logger,
        telemetry,
      } as unknown as Parameters<typeof createDiagnosisApplication>[0]),
    ).toThrow(TypeError);
  });
});
