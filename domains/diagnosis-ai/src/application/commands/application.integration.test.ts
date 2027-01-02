import { recordAuditEvent } from '@fixora/platform-audit';
import { type AppError, isAppError } from '@fixora/platform-errors';
import * as testing from '@fixora/platform-database/testing';
import type { Database, Transaction } from '@fixora/platform-database';
import { systemActorId } from '@fixora/platform-events';
import {
  createLogger,
  createMemorySink,
  createTelemetry,
  runWithContext,
} from '@fixora/platform-observability';
import { createMemoryExporter } from '@fixora/platform-observability/testing';
import { noActiveVersionError } from '@fixora/platform-policy';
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
  testOutbox,
  openTestDatabase,
  registerVersions,
} from '../../infrastructure/repositories/diagnosis.test-support.js';
import { STATEMENT_KEYS, confirmed } from './safety-answers.test-support.js';

/**
 * FIX-DIAG-002 on a real PostgreSQL: each command end to end with the in-memory object store and the
 * consumer fakes of the three ports (AC-01, AC-03 to AC-08, AC-10), the failure paths, and the
 * rule that a refusal rolls back and keeps no operation id (FIX-DIAG-003 D-18).
 */
const LIMITS: MediaLimits = {
  allowedContentTypes: ['video/mp4', 'audio/mp4'],
  maxSizeBytes: 1_000_000,
  maxAssetsPerCase: 3,
  maxDurationSeconds: null,
};
const worker = { type: 'system', id: systemActorId(AI_WORKER_KEY) } as const;
const property = (version = 3) => ({
  propertyId: newId(),
  householdId: newId(),
  version,
  scope: { geography: { country: 'US', state: 'TX', market: 'houston' } },
  archived: false,
  hasEquipment: () => Promise.resolve(true),
});

describe('FIX-DIAG-002: the application layer', () => {
  let handle: TestHandle | undefined;
  const consent = createStaticMediaConsent();
  const safety = createStaticSafetyPolicy();
  const store = createMemoryObjectStore();
  const sink = createMemorySink();
  const telemetry = createTelemetry({
    identity: { service_name: 'fixora-api', service_version: 'test', environment: 'development' },
    exporter: createMemoryExporter(),
  });
  const logger = createLogger({
    identity: { service_name: 'fixora-api', service_version: 'test', environment: 'development' },
    sink,
    level: 'debug',
  });
  const db = (): Database => {
    if (handle === undefined) throw new Error('database not initialised');
    return handle.database;
  };
  const make = (
    extra: Partial<Parameters<typeof createDiagnosisApplication>[0]> = {},
  ): DiagnosisApplication =>
    createDiagnosisApplication({
      database: db(),
      outbox: testOutbox(),
      logger,
      telemetry,
      governance: {
        settings: {
          maxEvidenceReturns: 1,
          maxWaitSeconds: null,
          approvedRecommendationCodes: ['CHECK_PART'],
        },
        mediaLimits: LIMITS,
      },
      consent,
      propertyAccess: createStaticPropertyAccess(),
      safety,
      objectStore: store,
      audit: async (tx, input) => {
        audits.push({ action: input.action, id: input.resource?.id });
        return recordAuditEvent(tx, input);
      },
      ...extra,
    });
  const unit = <T>(work: () => Promise<T>): Promise<T> =>
    runWithContext({ correlation_id: newId(), request_id: newId() }, work);
  const audits: { action: string; id: string | undefined }[] = [];
  const inTx = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
    unit(() => db().transaction(work));
  const refusal = async (work: Promise<unknown>): Promise<AppError> => {
    try {
      await work;
    } catch (error) {
      if (isAppError(error)) return error;
      throw error;
    }
    throw new Error('expected a refusal');
  };

  beforeAll(async () => {
    handle = await openTestDatabase(testing);
  });
  afterAll(async () => {
    await closeTestDatabase(handle);
  });

  async function open(app: DiagnosisApplication, userId = newId()) {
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

  async function submitted(app: DiagnosisApplication) {
    const c = await open(app);
    const out = await inTx((tx) =>
      app.commands.submitDiagnosticCase(tx, {
        actor: { type: 'user', userId: c.userId },
        operationId: newId(),
        caseId: c.caseId,
        body: { expected_version: c.version },
        propertyContext: property(),
      }),
    );
    return { ...c, version: out.data.version, submit: out.data };
  }

  test('create records the opening version and an audit row; intake needs the version', async () => {
    const app = make();
    const c = await open(app);
    const rows = await inTx((tx) =>
      tx.query(
        'SELECT property_context_version AS v FROM diagnosis.case_openings WHERE diagnostic_case_id = $1',
        [c.caseId],
      ),
    );
    expect(rows.rows[0]).toEqual({ v: 3 });
    expect(
      audits.filter((a) => a.action === 'diagnostic-case.create' && a.id === c.caseId),
    ).toHaveLength(1);
    const stale = await refusal(
      inTx((tx) =>
        app.commands.recordIntakeAnswer(tx, {
          actor: { type: 'user', userId: c.userId },
          operationId: newId(),
          caseId: c.caseId,
          body: { expected_version: 99, question_key: 'room', answer: 'kitchen' },
        }),
      ),
    );
    expect(stale.code).toBe('VERSION_CONFLICT');
    const ok = await inTx((tx) =>
      app.commands.recordIntakeAnswer(tx, {
        actor: { type: 'user', userId: c.userId },
        operationId: newId(),
        caseId: c.caseId,
        body: { expected_version: c.version, question_key: 'room', answer: 'kitchen' },
      }),
    );
    expect(ok.data.intake_answer_count).toBe(1 + STATEMENT_KEYS.length);
    // F12: the household's own answer is in the DTO, and in no log line and no audit row
    expect(ok.data.intake_answers).toContainEqual({ question_key: 'room', answer: 'kitchen' });
    expect(JSON.stringify(sink.records)).not.toContain('kitchen');
    expect(JSON.stringify(audits)).not.toContain('kitchen');
  });

  test('media: the placeholder limits refuse, consent is required, a port failure refuses (AC-03)', async () => {
    const c = await open(make());
    const request = (app: DiagnosisApplication, body: unknown) =>
      inTx((tx) =>
        app.commands.requestMediaUpload(tx, {
          propertyContext: property(),
          actor: { type: 'user', userId: c.userId },
          operationId: newId(),
          caseId: c.caseId,
          body,
        }),
      );
    const video = { content_type: 'video/mp4', size_bytes: 1000, purpose: 'diagnostic_original' };
    const placeholder = createDiagnosisApplication({
      database: db(),
      outbox: testOutbox(),
      logger,
      telemetry,
      consent,
      propertyAccess: createStaticPropertyAccess(),
      safety,
      objectStore: store,
    });
    expect((await refusal(request(placeholder, video))).code).toBe(
      'DIAGNOSIS_MEDIA_LIMITS_NOT_SET',
    );

    const app = make();
    expect((await refusal(request(app, video))).code).toBe('DIAGNOSIS_MEDIA_CONSENT_REQUIRED');
    consent.grant(c.userId);
    expect(
      (
        await refusal(
          request(app, { ...video, purpose: 'diagnostic_audio', content_type: 'audio/mp4' }),
        )
      ).code,
    ).toBe('DIAGNOSIS_MEDIA_CONSENT_REQUIRED');
    consent.fail(new Error('down'));
    expect((await refusal(request(app, video))).code).toBe('DIAGNOSIS_CONSENT_UNAVAILABLE');
    consent.fail(undefined);
    expect((await refusal(request(app, { ...video, size_bytes: 2_000_000 }))).code).toBe(
      'DIAGNOSIS_MEDIA_LIMIT_EXCEEDED',
    );
    const media = await inTx((tx) =>
      tx.query('SELECT count(*)::int AS n FROM diagnosis.media_assets WHERE owner_entity_id = $1', [
        c.caseId,
      ]),
    );
    expect(media.rows[0]).toEqual({ n: 0 });
  });

  test('OD-W2-02: a photo has its own size; the videos of a case share one total, also when asked for at the same time', async () => {
    const app = make({
      governance: {
        settings: {
          maxEvidenceReturns: 1,
          maxWaitSeconds: null,
          approvedRecommendationCodes: ['CHECK_PART'],
        },
        mediaLimits: {
          allowedContentTypes: ['video/mp4', 'image/jpeg'],
          maxSizeBytes: 1_000_000,
          maxPhotoSizeBytes: 30_000,
          maxAssetsPerCase: 10,
          maxDurationSeconds: null,
        },
      },
    });
    const c = await open(app);
    consent.grant(c.userId);
    const as = { type: 'user' as const, userId: c.userId };
    const ask = (content_type: string, size_bytes: number) =>
      inTx((tx) =>
        app.commands.requestMediaUpload(tx, {
          propertyContext: property(),
          actor: as,
          operationId: newId(),
          caseId: c.caseId,
          body: { content_type, size_bytes, purpose: 'diagnostic_original' },
        }),
      );
    const refusedAs = async (asked: Promise<unknown>) => {
      const { code, details } = await refusal(asked);
      expect(code).toBe('DIAGNOSIS_MEDIA_LIMIT_EXCEEDED');
      return details?.limit;
    };

    expect(await refusedAs(ask('image/jpeg', 30_001))).toBe('SIZE');
    expect(await refusedAs(ask('image/webp', 1))).toBe('TYPE');
    await ask('image/jpeg', 30_000);
    const first = await ask('video/mp4', 600_000);
    // the photo takes nothing of the videos' total, and the last byte fits
    expect(await refusedAs(ask('video/mp4', 400_001))).toBe('VIDEO_TOTAL');
    // the household gives the first one up: its room is free again
    await inTx((tx) =>
      app.commands.abandonMediaUpload(tx, {
        actor: as,
        operationId: newId(),
        caseId: c.caseId,
        assetId: first.data.asset_id,
      }),
    );
    const both = await Promise.allSettled([ask('video/mp4', 600_000), ask('video/mp4', 600_000)]);
    expect(both.map(({ status }) => status).sort()).toEqual(['fulfilled', 'rejected']);
    await ask('video/mp4', 400_000);
    expect(await refusedAs(ask('video/mp4', 1))).toBe('VIDEO_TOTAL');
    for (let held = 3; held < 10; held += 1) await ask('image/jpeg', 30_000);
    expect(await refusedAs(ask('image/jpeg', 1))).toBe('COUNT');
  });

  test('media: confirm verifies only a matching object (AC-04)', async () => {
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
    const assetId = asked.data.asset_id;
    expect(asked.data.upload_url).toMatch(/^memory:/);
    const key = `diagnostics/${c.caseId}/original/${assetId}`;
    const confirm = () =>
      inTx((tx) =>
        app.commands.confirmMediaUpload(tx, {
          actor: { type: 'user', userId: c.userId },
          operationId: newId(),
          caseId: c.caseId,
          assetId,
        }),
      );
    expect((await refusal(confirm())).code).toBe('DIAGNOSIS_MEDIA_NOT_UPLOADED');
    store.put(key, { contentType: 'video/mp4', sizeBytes: 999 });
    // a mismatching object rejects the asset (the link never overwrites), and says why
    const mismatch = await confirm();
    expect(mismatch.data).toMatchObject({
      verified: false,
      processing_status: 'REJECTED',
      rejection: 'DIAGNOSIS_MEDIA_MISMATCH',
      mismatch_fields: ['size_bytes'],
    });
    const second = await inTx((tx) =>
      app.commands.requestMediaUpload(tx, {
        propertyContext: property(),
        actor: { type: 'user', userId: c.userId },
        operationId: newId(),
        caseId: c.caseId,
        body: { content_type: 'video/mp4', size_bytes: 1000, purpose: 'diagnostic_original' },
      }),
    );
    const key2 = `diagnostics/${c.caseId}/original/${second.data.asset_id}`;
    store.put(key2, { contentType: 'video/mp4', sizeBytes: 1000 });
    const confirm2 = () =>
      inTx((tx) =>
        app.commands.confirmMediaUpload(tx, {
          actor: { type: 'user', userId: c.userId },
          operationId: newId(),
          caseId: c.caseId,
          assetId: second.data.asset_id,
        }),
      );
    const done = await confirm2();
    expect(done.data.verified).toBe(true);
    expect((await confirm2()).outcome).toBe('unchanged');
    expect(JSON.stringify(done.data)).not.toContain(key2);
  });

  test('submit: no active policy, deny, review and allow; a failing policy writes nothing (AC-05, AC-07)', async () => {
    const app = make();
    safety.script(noActiveVersionError());
    const none = await submitted(app);
    expect(none.submit.safety_check).toEqual({
      outcome: 'review',
      allows_result: false,
      reason_codes: ['NO_ACTIVE_SAFETY_POLICY'],
    });
    const before = safety.requests.length;
    safety.script({
      policyName: 'diagnosis.safety-check',
      policyVersion: 'v2',
      outcome: 'allow',
      reasonCodes: ['NO_REVIEW_REQUIRED_BY_VERSION'],
    });
    const allowed = await submitted(app);
    expect(allowed.submit.safety_check.allows_result).toBe(true);
    expect(new Set(safety.requests.slice(before).map((r) => r.operationId)).size).toBe(1);
    safety.script({
      policyName: 'diagnosis.safety-check',
      policyVersion: 'v2',
      outcome: 'deny',
      reasonCodes: ['X'],
    });
    expect((await submitted(app)).submit.safety_check.allows_result).toBe(false);

    safety.script(new Error('policy down'));
    const c = await open(app);
    const failed = await refusal(
      inTx((tx) =>
        app.commands.submitDiagnosticCase(tx, {
          actor: { type: 'user', userId: c.userId },
          operationId: newId(),
          caseId: c.caseId,
          body: { expected_version: c.version },
          propertyContext: property(),
        }),
      ),
    );
    expect(failed.code).toBe('DIAGNOSIS_SAFETY_POLICY_UNAVAILABLE');
    expect(failed.retryable).toBe(true);
    const row = await inTx((tx) =>
      tx.query('SELECT status FROM diagnosis.diagnostic_cases WHERE id = $1', [c.caseId]),
    );
    expect(row.rows[0]).toEqual({ status: 'DRAFT' });
  });

  async function toAnalyzing(app: DiagnosisApplication) {
    const s = await submitted(app);
    const step = async (name: 'startMediaProcessing' | 'startAnalysis', version: number) =>
      (
        await inTx((tx) =>
          app.commands[name](tx, {
            actor: worker,
            operationId: newId(),
            caseId: s.caseId,
            expectedVersion: version,
          }),
        )
      ).data.version;
    const v1 = await step('startMediaProcessing', s.version);
    const v2 = await step('startAnalysis', v1);
    return { ...s, version: v2 };
  }

  const output = (
    versions: Awaited<ReturnType<typeof registerVersions>>,
    outcome = 'RESULT_READY',
  ) => ({
    outcome,
    providerKey: versions.providerKey,
    modelVersionId: versions.modelVersionId,
    promptVersionId: versions.promptVersionId,
    ruleVersionId: versions.ruleVersionId,
    inputReferences: [{ kind: 'intake_answer', id: newId() }],
    propertyContextVersion: 3,
  });

  test('analysis: a policy-allowed result is ready; a missing policy goes to review (AC-05, AC-06)', async () => {
    const app = make();
    const versions = await inTx((tx) => registerVersions(tx));
    safety.script({
      policyName: 'diagnosis.safety-check',
      policyVersion: 'v1',
      outcome: 'allow',
      reasonCodes: ['NO_REVIEW_REQUIRED_BY_VERSION'],
    });
    const ready = await toAnalyzing(app);
    const r1 = await inTx(async (tx) =>
      app.commands.recordAIAnalysis(tx, {
        actor: worker,
        operationId: newId(),
        caseId: ready.caseId,
        expectedVersion: ready.version,
        analysis: { kind: 'output', output: output(versions) },
      }),
    );
    expect(r1.data).toMatchObject({ accepted: true, status: 'PRELIMINARY_RESULT_READY' });

    // invariant 3 in code: a case whose stored check is not `allow` never reaches an analysis
    safety.script(noActiveVersionError());
    const held = await submitted(app);
    const afterMedia = await inTx((tx) =>
      app.commands.startMediaProcessing(tx, {
        actor: worker,
        operationId: newId(),
        caseId: held.caseId,
        expectedVersion: held.version,
      }),
    );
    expect(
      (
        await refusal(
          inTx((tx) =>
            app.commands.startAnalysis(tx, {
              actor: worker,
              operationId: newId(),
              caseId: held.caseId,
              expectedVersion: afterMedia.data.version,
            }),
          ),
        )
      ).code,
    ).toBe('DIAGNOSIS_SAFETY_CHECK_NOT_ALLOWED');
    expect((await app.queries.getAnalysisStatus(held.caseId)).status).toBe('MEDIA_PROCESSING');

    safety.script({
      policyName: 'diagnosis.safety-check',
      policyVersion: 'v1',
      outcome: 'allow',
      reasonCodes: ['NO_REVIEW_REQUIRED_BY_VERSION'],
    });
    const toReview = await toAnalyzing(app);
    const r2 = await inTx((tx) =>
      app.commands.recordAIAnalysis(tx, {
        actor: worker,
        operationId: newId(),
        caseId: toReview.caseId,
        expectedVersion: toReview.version,
        analysis: { kind: 'output', output: output(versions, 'HUMAN_REVIEW_REQUIRED') },
      }),
    );
    expect(r2.data).toMatchObject({ accepted: true, status: 'REVIEW_REQUIRED' });
    expect(r2.data.review_id).not.toBeNull();

    const bad = await toAnalyzing(app);
    const malformed = await inTx((tx) =>
      app.commands.recordAIAnalysis(tx, {
        actor: worker,
        operationId: newId(),
        caseId: bad.caseId,
        expectedVersion: bad.version,
        analysis: { kind: 'output', output: { outcome: 'RESULT_READY' } },
      }),
    );
    expect(malformed.data).toMatchObject({
      accepted: false,
      code: 'DIAGNOSIS_ANALYSIS_REJECTED',
      status: 'REVIEW_REQUIRED',
      analysis_id: null,
    });
    const none = await inTx((tx) =>
      tx.query(
        'SELECT count(*)::int AS n FROM diagnosis.ai_analyses WHERE diagnostic_case_id = $1',
        [bad.caseId],
      ),
    );
    expect(none.rows[0]).toEqual({ n: 0 });

    const unknownModel = await toAnalyzing(app);
    const rejected = await inTx(async (tx) =>
      app.commands.recordAIAnalysis(tx, {
        actor: worker,
        operationId: newId(),
        caseId: unknownModel.caseId,
        expectedVersion: unknownModel.version,
        analysis: {
          kind: 'output',
          output: { ...output(versions), modelVersionId: newId() },
        },
      }),
    );
    expect(rejected.data.accepted).toBe(false);

    await expect(
      inTx((tx) =>
        app.commands.recordAIAnalysis(tx, {
          actor: { type: 'system', id: newId() },
          operationId: newId(),
          caseId: ready.caseId,
          expectedVersion: 1,
          analysis: { kind: 'failure', reason: 'TIMEOUT' },
        }),
      ),
    ).rejects.toThrow(TypeError);
  });

  test('review, publication and queries: preliminary label, no figures, audited evidence, close (AC-08, AC-10)', async () => {
    const app = make();
    const versions = await inTx((tx) => registerVersions(tx));
    safety.script({
      policyName: 'diagnosis.safety-check',
      policyVersion: 'v1',
      outcome: 'allow',
      reasonCodes: ['NO_REVIEW_REQUIRED_BY_VERSION'],
    });
    const a = await toAnalyzing(app);
    const rec = await inTx(async (tx) =>
      app.commands.recordAIAnalysis(tx, {
        actor: worker,
        operationId: newId(),
        caseId: a.caseId,
        expectedVersion: a.version,
        analysis: { kind: 'output', output: output(versions, 'HUMAN_REVIEW_REQUIRED') },
      }),
    );
    const reviewer = { type: 'user', userId: newId() } as const;
    const queue = await app.queries.listHumanReviewQueue();
    const reviewId = rec.data.review_id ?? '';
    expect(queue.reviews.some((r) => r.review_id === reviewId)).toBe(true);
    const started = await inTx((tx) =>
      app.commands.startHumanReview(tx, {
        actor: reviewer,
        operationId: newId(),
        reviewId,
        body: { expected_version: rec.data.version },
      }),
    );
    expect(started.data.status).toBe('IN_PROGRESS');
    const evidence = await unit(() =>
      app.queries.getDiagnosticEvidence({ caseId: a.caseId, actor: reviewer }),
    );
    expect(evidence.assets).toEqual([]);
    expect(
      audits.filter((x) => x.action === 'diagnostic-evidence.read' && x.id === a.caseId),
    ).toHaveLength(1);
    const caseNow = await app.queries.getDiagnosticCase(a.caseId);
    const completed = await inTx((tx) =>
      app.commands.completeHumanReview(tx, {
        actor: reviewer,
        operationId: newId(),
        reviewId,
        body: { expected_version: caseNow.version, outcome: 'RESULT_READY', notes: 'private' },
      }),
    );
    expect(completed.data.status).toBe('COMPLETED');
    const ready = await app.queries.getAnalysisStatus(a.caseId);
    expect(ready.status).toBe('PRELIMINARY_RESULT_READY');

    const publish = (scopeContent: unknown, version: number) =>
      inTx((tx) =>
        app.commands.publishPreliminaryResult(tx, {
          actor: worker,
          operationId: newId(),
          caseId: a.caseId,
          expectedVersion: version,
          recommendationCode: 'CHECK_PART',
          scopeContent,
        }),
      );
    expect((await refusal(publish({ total_price: 'about $500' }, ready.version))).code).toBe(
      'DIAGNOSIS_ESTIMATE_FIGURE_REFUSED',
    );
    expect((await refusal(publish({ steps: [1, 2] }, ready.version))).code).toBe(
      'DIAGNOSIS_ESTIMATE_FIGURE_REFUSED',
    );
    // review B1, B2: the worker's recommendation code is held to the same rules as a reviewer's
    for (const [code, error] of [
      ['DIY_RESOLVED', 'DIAGNOSIS_DIY_OUTCOME_REFUSED'],
      ['DO_IT_YOURSELF', 'DIAGNOSIS_DIY_OUTCOME_REFUSED'],
      ['PRICE_LOW', 'DIAGNOSIS_ESTIMATE_FIGURE_REFUSED'],
    ] as const) {
      expect(
        (
          await refusal(
            inTx((tx) =>
              app.commands.publishPreliminaryResult(tx, {
                actor: worker,
                operationId: newId(),
                caseId: a.caseId,
                expectedVersion: ready.version,
                recommendationCode: code,
              }),
            ),
          )
        ).code,
        code,
      ).toBe(error);
    }
    // FIX-VS-002 Part 2 (H-Result): a code off the governed list is refused on every AI publish,
    // with one stable code, and nothing is written (the case stays where it was)
    for (const code of ['UNLISTED_CODE', 'CHECK_PARTS']) {
      expect(
        (
          await refusal(
            inTx((tx) =>
              app.commands.publishPreliminaryResult(tx, {
                actor: worker,
                operationId: newId(),
                caseId: a.caseId,
                expectedVersion: ready.version,
                recommendationCode: code,
              }),
            ),
          )
        ).code,
        code,
      ).toBe('DIAGNOSIS_RECOMMENDATION_CODE_NOT_APPROVED');
    }
    expect((await app.queries.getAnalysisStatus(a.caseId)).status).toBe('PRELIMINARY_RESULT_READY');
    expect((await refusal(app.queries.getPreliminaryResult(a.caseId))).code).toBe(
      'DIAGNOSIS_RESULT_NOT_READY',
    );
    const published = await publish({ summary: 'inspect the part' }, ready.version);
    expect(published.data.status).toBe('CUSTOMER_DECISION');
    const result = await app.queries.getPreliminaryResult(a.caseId);
    expect(result).toMatchObject({ label: 'PRELIMINARY', technician_confirmed: false });
    expect(result.recommendations[0]?.source_type).toBe('HUMAN_REVIEWED');

    const est = await inTx((tx) =>
      app.commands.createEstimateVersion(tx, {
        actor: worker,
        operationId: newId(),
        caseId: a.caseId,
        content: { note: 'scope only' },
        expectedEstimateVersion: 0,
      }),
    );
    expect(est.data).toMatchObject({ version_number: 1, finality: 'NON_FINAL' });
    expect(
      (
        await refusal(
          inTx((tx) =>
            app.commands.createEstimateVersion(tx, {
              actor: worker,
              operationId: newId(),
              caseId: a.caseId,
              content: { note: 'x' },
              expectedEstimateVersion: 1,
              finality: 'FINAL',
            }),
          ),
        )
      ).code,
    ).toBe('DIAGNOSIS_ESTIMATE_FINALITY_REFUSED');

    const trace = await app.queries.getAITrace(a.caseId);
    expect(trace.analyses).toHaveLength(1);
    const brief = await app.queries.getTechnicianDiagnosticBrief(a.caseId);
    expect(brief.state).toBe('READY');
    // governed words, never the raw recommendation code (FIX-TECH-006)
    expect(JSON.stringify(brief)).not.toContain('CHECK_PART');

    const closed = await inTx((tx) =>
      app.commands.closeDiagnosticCase(tx, {
        actor: { type: 'user', userId: a.userId },
        operationId: newId(),
        caseId: a.caseId,
        body: { expected_version: published.data.version },
      }),
    );
    expect(closed.data.status).toBe('CLOSED');
    expect(sink.records.map((r) => JSON.stringify(r)).join('\n')).not.toContain('private');
  });

  test('H-Result: an AI result is published only under a governed code, in every composition (FIX-VS-002 Part 2)', async () => {
    const governance = (approved: readonly string[] | undefined) => ({
      settings: {
        maxEvidenceReturns: 1,
        maxWaitSeconds: null,
        ...(approved === undefined ? {} : { approvedRecommendationCodes: approved }),
      },
      mediaLimits: LIMITS,
    });
    // the case does not exist: the refusal is decided before any read, so it cannot depend on one
    const attempt = (app: DiagnosisApplication, code: unknown) =>
      refusal(
        inTx((tx) =>
          app.commands.publishPreliminaryResult(tx, {
            actor: worker,
            operationId: newId(),
            caseId: newId(),
            expectedVersion: 1,
            recommendationCode: code as string,
          }),
        ),
      );
    // an absent list, an empty list, and a list without the code each approve nothing (the check
    // does not read `release`: a release composition needs governed wording first, proved elsewhere)
    for (const [name, app] of [
      ['absent', make({ governance: governance(undefined) })],
      ['empty', make({ governance: governance([]) })],
      ['other', make({ governance: governance(['LISTED_CODE']) })],
    ] as const) {
      expect((await attempt(app, 'UNLISTED_CODE')).code, name).toBe(
        'DIAGNOSIS_RECOMMENDATION_CODE_NOT_APPROVED',
      );
    }
    // the same refusal for every way a code can be missing from the list
    const closed = make({ governance: governance(['LISTED_CODE']) });
    for (const code of ['LISTED_CODES', 'RECOMMENDATION_CODE_FOR_TESTS']) {
      expect((await attempt(closed, code)).code, code).toBe(
        'DIAGNOSIS_RECOMMENDATION_CODE_NOT_APPROVED',
      );
    }
    // a listed code passes the guard (the case is then looked up and is not found)
    expect((await attempt(closed, 'LISTED_CODE')).code).toBe('DIAGNOSIS_CASE_NOT_FOUND');
    // a code that is not a code, or absent, is a malformed request, never a pass
    expect((await attempt(closed, 'listed_code')).code).toBe('DIAGNOSIS_REQUEST_INVALID');
    expect((await attempt(closed, undefined)).code).toBe('DIAGNOSIS_REQUEST_INVALID');
    expect((await attempt(closed, 42)).code).toBe('DIAGNOSIS_REQUEST_INVALID');
  });

  test('a refused transition rolls back and keeps no operation id (FIX-DIAG-003 D-18)', async () => {
    const app = make();
    const c = await open(app);
    const operationId = newId();
    const refused = await refusal(
      inTx((tx) =>
        app.commands.startAnalysis(tx, {
          actor: worker,
          operationId,
          caseId: c.caseId,
          expectedVersion: c.version,
        }),
      ),
    );
    expect(refused.code).toBe('DIAGNOSIS_INVALID_STATE_TRANSITION');
    const kept = await inTx((tx) =>
      tx.query('SELECT count(*)::int AS n FROM diagnosis.case_operations WHERE operation_id = $1', [
        operationId,
      ]),
    );
    expect(kept.rows[0]).toEqual({ n: 0 });
  });
});
