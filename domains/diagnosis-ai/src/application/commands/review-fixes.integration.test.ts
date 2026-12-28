import { recordAuditEvent } from '@fixora/platform-audit';
import type { Database, Transaction } from '@fixora/platform-database';
import * as testing from '@fixora/platform-database/testing';
import { AppError, defineError, isAppError } from '@fixora/platform-errors';
import { systemActorId } from '@fixora/platform-events';
import {
  createLogger,
  createMemorySink,
  createTelemetry,
  runWithContext,
} from '@fixora/platform-observability';
import { createMemoryExporter } from '@fixora/platform-observability/testing';
import { createMemoryObjectStore } from '@fixora/platform-storage/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  AI_WORKER_KEY,
  type DiagnosisApplication,
  MEDIA_UPLOADED_CONSUMER,
  type MediaLimits,
  type PropertyContext,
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
 * The independent reviews of FIX-DIAG-002 at 162bba9, closed by behaviour tests: each test here
 * fails without the fix it names (F1 to F13, M2, M3, L1 to L4 of the review record).
 */
const LIMITS: MediaLimits = {
  allowedContentTypes: ['video/mp4', 'audio/mp4'],
  maxSizeBytes: 1_000_000,
  maxAssetsPerCase: 2,
  maxDurationSeconds: null,
};
const worker = { type: 'system', id: systemActorId(AI_WORKER_KEY) } as const;
const ALLOW = {
  policyName: 'diagnosis.safety-check',
  policyVersion: 'v1',
  outcome: 'allow',
  reasonCodes: ['NO_REVIEW_REQUIRED_BY_VERSION'],
} as const;
const context = (overrides: Partial<PropertyContext> = {}): PropertyContext => ({
  propertyId: newId(),
  householdId: newId(),
  version: 3,
  scope: { geography: {} },
  archived: false,
  hasEquipment: () => Promise.resolve(true),
  ...overrides,
});

describe('FIX-DIAG-002 review fixes', () => {
  let handle: TestHandle | undefined;
  const consent = createStaticMediaConsent();
  const safety = createStaticSafetyPolicy();
  const identity = {
    service_name: 'fixora-api',
    service_version: 'test',
    environment: 'development',
  } as const;
  const telemetry = createTelemetry({ identity, exporter: createMemoryExporter() });
  const sink = createMemorySink();
  const logger = createLogger({ identity, sink, level: 'debug' });
  const audits: { action: string; id: string | undefined }[] = [];
  const db = (): Database => {
    if (handle === undefined) throw new Error('database not initialised');
    return handle.database;
  };
  const unit = <T>(work: () => Promise<T>): Promise<T> =>
    runWithContext({ correlation_id: newId(), request_id: newId() }, work);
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
  const make = (
    extra: Partial<Parameters<typeof createDiagnosisApplication>[0]> = {},
    store = createMemoryObjectStore(),
  ): { app: DiagnosisApplication; store: ReturnType<typeof createMemoryObjectStore> } => ({
    store,
    app: createDiagnosisApplication({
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
    }),
  });

  beforeAll(async () => {
    handle = await openTestDatabase(testing);
    safety.script(ALLOW);
  });
  afterAll(async () => {
    await closeTestDatabase(handle);
  });

  const statusOf = async (caseId: string): Promise<{ status: string; version: number }> => {
    const rows = await inTx((tx) =>
      tx.query<{ status: string; version: number }>(
        'SELECT status, version FROM diagnosis.diagnostic_cases WHERE id = $1',
        [caseId],
      ),
    );
    const row = rows.rows[0];
    if (row === undefined) throw new Error('no case');
    return row;
  };

  async function open(app: DiagnosisApplication, ctx = context()) {
    const userId = newId();
    consent.grant(userId, { audioNarration: true });
    const created = await inTx((tx) =>
      app.commands
        .createDiagnosticCase(tx, {
          actor: { type: 'user', userId },
          body: {},
          propertyContext: ctx,
        })
        .then(confirmed(tx)),
    );
    return { userId, caseId: created.data.diagnostic_case_id, version: created.data.version, ctx };
  }
  const user = (c: { userId: string }) => ({ type: 'user', userId: c.userId }) as const;

  async function addMedia(
    app: DiagnosisApplication,
    store: ReturnType<typeof createMemoryObjectStore>,
    c: { userId: string; caseId: string },
    options: { upload: boolean; purpose?: string; type?: string } = { upload: true },
  ) {
    const purpose = options.purpose ?? 'diagnostic_original';
    const type = options.type ?? 'video/mp4';
    const asked = await inTx((tx) =>
      app.commands.requestMediaUpload(tx, {
        propertyContext: context(),
        actor: user(c),
        operationId: newId(),
        caseId: c.caseId,
        body: { content_type: type, size_bytes: 500, purpose },
      }),
    );
    const assetId = asked.data.asset_id;
    if (options.upload) {
      const cls = purpose === 'diagnostic_audio' ? 'audio' : 'original';
      store.put(`diagnostics/${c.caseId}/${cls}/${assetId}`, { contentType: type, sizeBytes: 500 });
    }
    return { assetId, asked };
  }
  const confirm = (
    app: DiagnosisApplication,
    c: { userId: string; caseId: string },
    assetId: string,
  ) =>
    inTx((tx) =>
      app.commands.confirmMediaUpload(tx, {
        actor: user(c),
        operationId: newId(),
        caseId: c.caseId,
        assetId,
      }),
    );
  const submit = (
    app: DiagnosisApplication,
    c: { userId: string; caseId: string; ctx: PropertyContext },
    version: number,
    operationId = newId(),
  ) =>
    inTx((tx) =>
      app.commands.submitDiagnosticCase(tx, {
        actor: user(c),
        operationId,
        caseId: c.caseId,
        body: { expected_version: version },
        propertyContext: c.ctx,
      }),
    );
  const currentVersion = async (c: { caseId: string }) => (await statusOf(c.caseId)).version;

  async function toAnalyzing(app: DiagnosisApplication) {
    const c = await open(app);
    const sub = await submit(app, c, c.version);
    const media = await inTx((tx) =>
      app.commands.startMediaProcessing(tx, {
        actor: worker,
        operationId: newId(),
        caseId: c.caseId,
        expectedVersion: sub.data.version,
      }),
    );
    const analyzing = await inTx((tx) =>
      app.commands.startAnalysis(tx, {
        actor: worker,
        operationId: newId(),
        caseId: c.caseId,
        expectedVersion: media.data.version,
      }),
    );
    return { ...c, version: analyzing.data.version };
  }
  const output = (
    versions: Awaited<ReturnType<typeof registerVersions>>,
    outcome: string,
    references: readonly { kind: string; id: string }[] = [{ kind: 'intake_answer', id: newId() }],
  ) => ({
    outcome,
    providerKey: versions.providerKey,
    modelVersionId: versions.modelVersionId,
    promptVersionId: versions.promptVersionId,
    ruleVersionId: versions.ruleVersionId,
    inputReferences: references,
    propertyContextVersion: 3,
  });
  const record = (
    app: DiagnosisApplication,
    c: { caseId: string },
    version: number,
    body: unknown,
    operationId = newId(),
    name: 'recordAIAnalysis' | 'escalateSafety' | 'requestHumanReview' = 'recordAIAnalysis',
  ) =>
    inTx((tx) =>
      app.commands[name](tx, {
        actor: worker,
        operationId,
        caseId: c.caseId,
        expectedVersion: version,
        analysis: { kind: 'output', output: body },
      }),
    );

  test('F1 and F10: an unverified upload blocks the submit; abandoning or a mismatch frees the way and the slot', async () => {
    const { app, store } = make();
    const c = await open(app);
    const pending = await addMedia(app, store, c, { upload: false });
    expect((await refusal(submit(app, c, await currentVersion(c)))).code).toBe(
      'DIAGNOSIS_MEDIA_UNVERIFIED',
    );
    expect((await statusOf(c.caseId)).status).toBe('DRAFT');

    // the slot: two assets reach the limit of two
    await addMedia(app, store, c, { upload: false });
    expect((await refusal(addMedia(app, store, c, { upload: false }))).code).toBe(
      'DIAGNOSIS_MEDIA_LIMIT_EXCEEDED',
    );
    const gone = await inTx((tx) =>
      app.commands.abandonMediaUpload(tx, {
        actor: user(c),
        operationId: newId(),
        caseId: c.caseId,
        assetId: pending.assetId,
      }),
    );
    expect(gone.data.processing_status).toBe('REJECTED');
    // a rejected asset is not confirmable and no longer holds a slot
    expect((await refusal(confirm(app, c, pending.assetId))).code).toBe(
      'DIAGNOSIS_MEDIA_NOT_FOUND',
    );
    const third = await addMedia(app, store, c, { upload: true });
    expect((await confirm(app, c, third.assetId)).data.verified).toBe(true);
    // the second pending asset still blocks
    expect((await refusal(submit(app, c, await currentVersion(c)))).code).toBe(
      'DIAGNOSIS_MEDIA_UNVERIFIED',
    );
    // a verified asset cannot be abandoned
    expect(
      (
        await refusal(
          inTx((tx) =>
            app.commands.abandonMediaUpload(tx, {
              actor: user(c),
              operationId: newId(),
              caseId: c.caseId,
              assetId: third.assetId,
            }),
          ),
        )
      ).code,
    ).toBe('DIAGNOSIS_MEDIA_VERIFIED');
  });

  test('F1: the safety context counts verified assets only, and a confirm after the submit is refused', async () => {
    const { app, store } = make();
    const c = await open(app);
    const a = await addMedia(app, store, c, { upload: true });
    await confirm(app, c, a.assetId);
    const submitted = await submit(app, c, await currentVersion(c));
    const last = safety.requests.at(-1)?.context as { mediaAssetCount: number };
    expect(last.mediaAssetCount).toBe(1);
    const late = await refusal(confirm(app, c, a.assetId));
    expect(late.code).toBe('DIAGNOSIS_CASE_NOT_EDITABLE');
    expect(submitted.data.status).toBe('SUBMITTED');
  });

  test('F10: a mismatching object rejects its asset and frees the slot (wrong content type)', async () => {
    const { app, store } = make();
    const c = await open(app);
    const asked = await addMedia(app, store, c, { upload: false });
    store.put(`diagnostics/${c.caseId}/original/${asked.assetId}`, {
      contentType: 'video/webm',
      sizeBytes: 500,
    });
    const result = await confirm(app, c, asked.assetId);
    expect(result.data).toMatchObject({
      processing_status: 'REJECTED',
      verified: false,
      rejection: 'DIAGNOSIS_MEDIA_MISMATCH',
      mismatch_fields: ['content_type'],
    });
    // the case is not stuck: it can submit with no pending asset
    expect((await submit(app, c, await currentVersion(c))).data.status).toBe('SUBMITTED');
  });

  test('F2: a command called twice with one operation id replays and does not conflict', async () => {
    const { app } = make();
    const versions = await inTx((tx) => registerVersions(tx));
    safety.script(ALLOW);
    const c = await open(app);
    const op = newId();
    const before = safety.requests.length;
    const first = await submit(app, c, c.version, op);
    const again = await submit(app, c, c.version, op);
    expect(again.data).toMatchObject({ status: 'SUBMITTED', version: first.data.version });
    expect(safety.requests.length).toBe(before + 1);

    const mediaOp = newId();
    const m1 = await inTx((tx) =>
      app.commands.startMediaProcessing(tx, {
        actor: worker,
        operationId: mediaOp,
        caseId: c.caseId,
        expectedVersion: first.data.version,
      }),
    );
    const m2 = await inTx((tx) =>
      app.commands.startMediaProcessing(tx, {
        actor: worker,
        operationId: mediaOp,
        caseId: c.caseId,
        expectedVersion: first.data.version,
      }),
    );
    expect(m2.data.version).toBe(m1.data.version);

    const analysisOp = newId();
    const s1 = await inTx((tx) =>
      app.commands.startAnalysis(tx, {
        actor: worker,
        operationId: analysisOp,
        caseId: c.caseId,
        expectedVersion: m1.data.version,
      }),
    );
    expect(s1.data.status).toBe('ANALYZING');

    const recOp = newId();
    const body = output(versions, 'RESULT_READY');
    const r1 = await record(app, c, s1.data.version, body, recOp);
    const r2 = await record(app, c, s1.data.version, body, recOp);
    expect(r1.data).toMatchObject({ accepted: true, status: 'PRELIMINARY_RESULT_READY' });
    expect(r2.data).toMatchObject({
      accepted: true,
      status: 'PRELIMINARY_RESULT_READY',
      version: r1.data.version,
      analysis_id: r1.data.analysis_id,
    });
    const rows = await inTx((tx) =>
      tx.query('SELECT 1 FROM diagnosis.ai_analyses WHERE diagnostic_case_id = $1', [c.caseId]),
    );
    expect(rows.rows).toHaveLength(1);

    const pubOp = newId();
    const publish = () =>
      inTx((tx) =>
        app.commands.publishPreliminaryResult(tx, {
          actor: worker,
          operationId: pubOp,
          caseId: c.caseId,
          expectedVersion: r1.data.version,
          recommendationCode: 'CHECK_PART',
        }),
      );
    const p1 = await publish();
    const p2 = await publish();
    expect(p2.data.version).toBe(p1.data.version);
    const recs = await inTx((tx) =>
      tx.query('SELECT trade_code FROM diagnosis.recommendations WHERE diagnostic_case_id = $1', [
        c.caseId,
      ]),
    );
    // FIX-DIAG-010 (D-10): the AI publish path names no bookable trade
    expect(recs.rows).toEqual([{ trade_code: null }]);
    // another operation under the same id is still refused
    expect(
      (
        await refusal(
          inTx((tx) =>
            app.commands.closeDiagnosticCase(tx, {
              actor: user(c),
              operationId: pubOp,
              caseId: c.caseId,
              body: { expected_version: p1.data.version },
            }),
          ),
        )
      ).code,
    ).toBe('DIAGNOSIS_IDEMPOTENCY_MISMATCH');
  });

  test('invariant 3 in code: a deny never reaches an analysis, and the case stays put', async () => {
    const { app } = make();
    safety.script({ ...ALLOW, outcome: 'deny', reasonCodes: ['X'] });
    const c = await open(app);
    const sub = await submit(app, c, c.version);
    const media = await inTx((tx) =>
      app.commands.startMediaProcessing(tx, {
        actor: worker,
        operationId: newId(),
        caseId: c.caseId,
        expectedVersion: sub.data.version,
      }),
    );
    const error = await refusal(
      inTx((tx) =>
        app.commands.startAnalysis(tx, {
          actor: worker,
          operationId: newId(),
          caseId: c.caseId,
          expectedVersion: media.data.version,
        }),
      ),
    );
    expect(error.code).toBe('DIAGNOSIS_SAFETY_CHECK_NOT_ALLOWED');
    expect((await statusOf(c.caseId)).status).toBe('MEDIA_PROCESSING');
    safety.script(ALLOW);
  });

  test('M2 and M3: links carry explicit short lifetimes, capped by the store', async () => {
    const now = new Date('2026-01-01T00:00:00.000Z');
    const wide = createMemoryObjectStore({ ttlSeconds: 3600, now: () => now });
    const { app, store } = make({}, wide);
    const c = await open(app);
    const asked = await addMedia(app, store, c, { upload: true });
    expect(Date.parse(asked.asked.data.expires_at) - now.getTime()).toBe(900_000);
    await confirm(app, c, asked.assetId);
    await submit(app, c, await currentVersion(c));
    // a short store lifetime wins over the requested one
    const narrow = createMemoryObjectStore({ ttlSeconds: 120, now: () => now });
    const second = make({}, narrow);
    const c2 = await open(second.app);
    const asked2 = await addMedia(second.app, second.store, c2, { upload: false });
    expect(Date.parse(asked2.asked.data.expires_at) - now.getTime()).toBe(120_000);
  });

  test('M3 and L4: evidence links are 300 seconds and only a case under review is readable', async () => {
    const now = new Date('2026-01-01T00:00:00.000Z');
    const wide = createMemoryObjectStore({ ttlSeconds: 3600, now: () => now });
    const { app, store } = make({}, wide);
    const versions = await inTx((tx) => registerVersions(tx));
    const c = await open(app);
    const a = await addMedia(app, store, c, { upload: true });
    await confirm(app, c, a.assetId);
    const reviewer = { type: 'user', userId: newId() } as const;
    expect(
      (
        await refusal(
          unit(() => app.queries.getDiagnosticEvidence({ caseId: c.caseId, actor: reviewer })),
        )
      ).code,
    ).toBe('DIAGNOSIS_CASE_NOT_UNDER_REVIEW');
    const sub = await submit(app, c, await currentVersion(c));
    const media = await inTx((tx) =>
      app.commands.startMediaProcessing(tx, {
        actor: worker,
        operationId: newId(),
        caseId: c.caseId,
        expectedVersion: sub.data.version,
      }),
    );
    const an = await inTx((tx) =>
      app.commands.startAnalysis(tx, {
        actor: worker,
        operationId: newId(),
        caseId: c.caseId,
        expectedVersion: media.data.version,
      }),
    );
    await record(
      app,
      c,
      an.data.version,
      output(versions, 'HUMAN_REVIEW_REQUIRED', [{ kind: 'media_asset', id: a.assetId }]),
    );
    const evidence = await unit(() =>
      app.queries.getDiagnosticEvidence({ caseId: c.caseId, actor: reviewer }),
    );
    expect(evidence.assets).toHaveLength(1);
    expect(Date.parse(evidence.assets[0]?.expires_at ?? '') - now.getTime()).toBe(300_000);
  });

  test('FIX-DIAG-006 m4: reviewer evidence leaves out a REJECTED asset, so a wrong-type or corrupt object gets no signed link', async () => {
    const { app, store } = make();
    const versions = await inTx((tx) => registerVersions(tx));
    const c = await open(app);
    const good = await addMedia(app, store, c, { upload: true });
    const bad = await addMedia(app, store, c, { upload: true });
    await confirm(app, c, good.assetId);
    await confirm(app, c, bad.assetId);
    const consumerActor = { type: 'system', id: systemActorId(MEDIA_UPLOADED_CONSUMER) } as const;
    for (const assetId of [good.assetId, bad.assetId]) {
      await inTx((tx) =>
        app.commands.beginMediaProcessing(tx, {
          actor: consumerActor,
          operationId: newId(),
          caseId: c.caseId,
          assetId,
        }),
      );
    }
    await inTx((tx) =>
      app.commands.completeMediaProcessing(tx, {
        actor: worker,
        operationId: newId(),
        caseId: c.caseId,
        assetId: bad.assetId,
        result: { kind: 'rejected', code: 'MEDIA_CORRUPT' },
      }),
    );
    const sub = await submit(app, c, await currentVersion(c));
    const media = await inTx((tx) =>
      app.commands.startMediaProcessing(tx, {
        actor: worker,
        operationId: newId(),
        caseId: c.caseId,
        expectedVersion: sub.data.version,
      }),
    );
    const an = await inTx((tx) =>
      app.commands.startAnalysis(tx, {
        actor: worker,
        operationId: newId(),
        caseId: c.caseId,
        expectedVersion: media.data.version,
      }),
    );
    await record(
      app,
      c,
      an.data.version,
      output(versions, 'HUMAN_REVIEW_REQUIRED', [{ kind: 'media_asset', id: good.assetId }]),
    );
    const reviewer = { type: 'user', userId: newId() } as const;
    const evidence = await unit(() =>
      app.queries.getDiagnosticEvidence({ caseId: c.caseId, actor: reviewer }),
    );
    expect(evidence.assets.map((a) => a.asset_id)).toEqual([good.assetId]);
  });

  test('F5: the audio family belongs to the audio purpose, so the audio consent cannot be bypassed', async () => {
    const { app, store } = make();
    const c = await open(app);
    consent.grant(c.userId, { mediaCapture: true, audioNarration: false });
    const ask = (body: unknown) =>
      inTx((tx) =>
        app.commands.requestMediaUpload(tx, {
          propertyContext: context(),
          actor: user(c),
          operationId: newId(),
          caseId: c.caseId,
          body,
        }),
      );
    const bypass = await refusal(
      ask({ content_type: 'audio/mp4', size_bytes: 10, purpose: 'diagnostic_original' }),
    );
    expect(bypass.code).toBe('DIAGNOSIS_REQUEST_INVALID');
    expect(
      (
        await refusal(
          ask({ content_type: 'video/mp4', size_bytes: 10, purpose: 'diagnostic_audio' }),
        )
      ).code,
    ).toBe('DIAGNOSIS_REQUEST_INVALID');
    expect(
      (
        await refusal(
          ask({ content_type: 'audio/mp4', size_bytes: 10, purpose: 'diagnostic_audio' }),
        )
      ).code,
    ).toBe('DIAGNOSIS_MEDIA_CONSENT_REQUIRED');
    expect(store.issued()).toHaveLength(0);
  });

  test('F3, F4, F7: reviewer flow, case_version, escalation audited by outcome, requestHumanReview, requestMoreEvidence', async () => {
    const { app } = make();
    const versions = await inTx((tx) => registerVersions(tx));
    const reviewer = { type: 'user', userId: newId() } as const;

    // escalateSafety through its own command, and the same outcome through RecordAIAnalysis
    const esc = await toAnalyzing(app);
    const e1 = await record(
      app,
      esc,
      esc.version,
      output(versions, 'SAFETY_ESCALATION'),
      newId(),
      'escalateSafety',
    );
    expect(e1.data.status).toBe('REVIEW_REQUIRED');
    expect(
      audits.filter((x) => x.action === 'diagnostic-case.escalate-safety' && x.id === esc.caseId),
    ).toHaveLength(1);
    const esc2 = await toAnalyzing(app);
    await record(app, esc2, esc2.version, output(versions, 'SAFETY_ESCALATION'));
    expect(
      audits.filter((x) => x.action === 'diagnostic-case.escalate-safety' && x.id === esc2.caseId),
    ).toHaveLength(1);
    // the command refuses another outcome
    const wrong = await toAnalyzing(app);
    expect(
      (
        await refusal(
          record(
            app,
            wrong,
            wrong.version,
            output(versions, 'RESULT_READY'),
            newId(),
            'escalateSafety',
          ),
        )
      ).code,
    ).toBe('DIAGNOSIS_REQUEST_INVALID');

    // requestHumanReview, then again on the waiting case returns the open review unchanged
    const hr = await toAnalyzing(app);
    const h1 = await record(
      app,
      hr,
      hr.version,
      output(versions, 'HUMAN_REVIEW_REQUIRED'),
      newId(),
      'requestHumanReview',
    );
    expect(h1.data).toMatchObject({ status: 'REVIEW_REQUIRED' });
    const h2 = await record(
      app,
      hr,
      h1.data.version,
      output(versions, 'HUMAN_REVIEW_REQUIRED'),
      newId(),
      'requestHumanReview',
    );
    expect(h2.data.review_id).toBe(h1.data.review_id);
    expect(h2.data.version).toBe(h1.data.version);

    // the queue carries the case version a reviewer needs
    const queue = await app.queries.listHumanReviewQueue();
    const queued = queue.reviews.find((r) => r.review_id === h1.data.review_id);
    expect(queued?.case_version).toBe(h1.data.version);
    const started = await inTx((tx) =>
      app.commands.startHumanReview(tx, {
        actor: reviewer,
        operationId: newId(),
        reviewId: h1.data.review_id ?? '',
        body: { expected_version: queued?.case_version },
      }),
    );
    expect(started.data.case_version).toBe(h1.data.version + 1);

    // requestMoreEvidence returns the case to capture (one return is allowed here)
    const more = await inTx((tx) =>
      app.commands.requestMoreEvidence(tx, {
        actor: reviewer,
        operationId: newId(),
        reviewId: h1.data.review_id ?? '',
        body: { expected_version: started.data.case_version, notes: 'more please' },
      }),
    );
    expect(more.data).toMatchObject({ status: 'COMPLETED', outcome: 'MORE_EVIDENCE_REQUIRED' });
    expect((await statusOf(hr.caseId)).status).toBe('DRAFT');
    // outcome is fixed by the command
    expect(
      (
        await refusal(
          inTx((tx) =>
            app.commands.requestMoreEvidence(tx, {
              actor: reviewer,
              operationId: newId(),
              reviewId: h1.data.review_id ?? '',
              body: { expected_version: 1, outcome: 'RESULT_READY' },
            }),
          ),
        )
      ).code,
    ).toBe('DIAGNOSIS_REQUEST_INVALID');
  });

  test('F8: an input reference to an asset of another case is rejected and routes to review (AC-06 persists)', async () => {
    const { app, store } = make();
    const versions = await inTx((tx) => registerVersions(tx));
    const other = await open(app);
    const foreign = await addMedia(app, store, other, { upload: true });
    const a = await toAnalyzing(app);
    const r = await record(
      app,
      a,
      a.version,
      output(versions, 'RESULT_READY', [{ kind: 'media_asset', id: foreign.assetId }]),
    );
    expect(r.data).toMatchObject({
      accepted: false,
      code: 'DIAGNOSIS_ANALYSIS_REJECTED',
      status: 'REVIEW_REQUIRED',
    });
    // AC-06: the routing committed and persists after the rejected submission
    expect((await statusOf(a.caseId)).status).toBe('REVIEW_REQUIRED');
    const none = await inTx((tx) =>
      tx.query('SELECT 1 FROM diagnosis.ai_analyses WHERE diagnostic_case_id = $1', [a.caseId]),
    );
    expect(none.rows).toHaveLength(0);
  });

  test('F13: CreateEstimateVersion is idempotent per operation id and checks the version it read', async () => {
    const { app } = make();
    const versions = await inTx((tx) => registerVersions(tx));
    const a = await toAnalyzing(app);
    const rec = await record(app, a, a.version, output(versions, 'RESULT_READY'));
    expect(rec.data.status).toBe('PRELIMINARY_RESULT_READY');
    const create = (operationId: string, expectedEstimateVersion: number) =>
      inTx((tx) =>
        app.commands.createEstimateVersion(tx, {
          actor: worker,
          operationId,
          caseId: a.caseId,
          content: { note: 'scope' },
          expectedEstimateVersion,
        }),
      );
    const op = newId();
    const one = await create(op, 0);
    const retry = await create(op, 0);
    expect(one.data.version_number).toBe(1);
    expect(retry.data.version_number).toBe(1);
    expect((await refusal(create(newId(), 0))).code).toBe('VERSION_CONFLICT');
    expect((await create(newId(), 1)).data.version_number).toBe(2);
    const rows = await inTx((tx) =>
      tx.query('SELECT 1 FROM diagnosis.estimate_versions WHERE diagnostic_case_id = $1', [
        a.caseId,
      ]),
    );
    expect(rows.rows).toHaveLength(2);
  });

  test('L3: an archived property and equipment of another property are refused', async () => {
    const { app } = make();
    const userId = newId();
    const create = (ctx: PropertyContext, body: unknown = {}) =>
      inTx((tx) =>
        app.commands
          .createDiagnosticCase(tx, {
            actor: { type: 'user', userId },
            body,
            propertyContext: ctx,
          })
          .then(confirmed(tx)),
      );
    expect((await refusal(create(context({ archived: true })))).code).toBe(
      'DIAGNOSIS_PROPERTY_ARCHIVED',
    );
    const foreign = await refusal(
      create(context({ hasEquipment: () => Promise.resolve(false) }), { equipment_id: newId() }),
    );
    expect(foreign.code).toBe('DIAGNOSIS_REQUEST_INVALID');
    expect((await create(context(), { equipment_id: newId() })).outcome).toBe('created');
  });

  test('AC-07: after a failed policy call a new operation id evaluates the policy again', async () => {
    const { app } = make();
    const c = await open(app);
    safety.script(new Error('policy down'));
    const failedOp = newId();
    const before = safety.requests.length;
    expect((await refusal(submit(app, c, c.version, failedOp))).code).toBe(
      'DIAGNOSIS_SAFETY_POLICY_UNAVAILABLE',
    );
    safety.script(ALLOW);
    const retryOp = newId();
    const ok = await submit(app, c, c.version, retryOp);
    expect(ok.data.status).toBe('SUBMITTED');
    const used = safety.requests.slice(before).map((r) => r.operationId);
    expect(used).toHaveLength(2);
    expect(used[0]).not.toBe(used[1]);
    // the policy operation id is never the command's operation id (S3)
    expect(used).not.toContain(failedOp);
    expect(used).not.toContain(retryOp);
  });

  test('F11: no storage is a non-retryable refusal; a provider error on confirm leaves the asset unverified', async () => {
    const noneApp = createDiagnosisApplication({
      database: db(),
      outbox: testOutbox(),
      logger,
      telemetry,
      governance: {
        settings: { maxEvidenceReturns: 1, maxWaitSeconds: null },
        mediaLimits: LIMITS,
      },
      consent,
      propertyAccess: createStaticPropertyAccess(),
      safety,
    });
    const none = { app: noneApp };
    const c = await open(none.app);
    const error = await refusal(
      inTx((tx) =>
        none.app.commands.requestMediaUpload(tx, {
          propertyContext: context(),
          actor: user(c),
          operationId: newId(),
          caseId: c.caseId,
          body: { content_type: 'video/mp4', size_bytes: 10, purpose: 'diagnostic_original' },
        }),
      ),
    );
    expect([error.code, error.retryable]).toEqual(['DIAGNOSIS_STORAGE_UNAVAILABLE', false]);

    const down = defineError({
      code: 'PROVIDER_UNAVAILABLE',
      category: 'PROVIDER',
      status: 503,
      retryable: true,
      message: 'down',
      owner: 'test',
    });
    const real = createMemoryObjectStore();
    const faulty = { ...real, inspect: () => Promise.reject(new AppError(down)) };
    const { app, store } = make({ objectStore: faulty }, real);
    const c2 = await open(app);
    const asked = await addMedia(app, store, c2, { upload: true });
    const failed = await refusal(confirm(app, c2, asked.assetId));
    expect(failed.code).toBe('PROVIDER_UNAVAILABLE');
    const row = await inTx((tx) =>
      tx.query<{ verified_at: Date | null }>(
        'SELECT verified_at FROM diagnosis.media_assets WHERE id = $1',
        [asked.assetId],
      ),
    );
    expect(row.rows[0]?.verified_at).toBeNull();
  });

  test('F12: intake answers come back to the household and reach no log or audit row', async () => {
    const { app } = make();
    const c = await open(app);
    const secret = 'needle-intake-answer-private-9f3';
    const saved = await inTx((tx) =>
      app.commands.recordIntakeAnswer(tx, {
        actor: user(c),
        operationId: newId(),
        caseId: c.caseId,
        body: { expected_version: c.version, question_key: 'noise', answer: secret },
      }),
    );
    expect(saved.data.intake_answers).toContainEqual({ question_key: 'noise', answer: secret });
    expect((await app.queries.getDiagnosticCase(c.caseId)).intake_answers).toHaveLength(
      1 + STATEMENT_KEYS.length,
    );
    expect(JSON.stringify(sink.records)).not.toContain(secret);
    expect(JSON.stringify(audits)).not.toContain(secret);
  });

  test('the application does not expose its runtime or any repository', () => {
    const { app } = make();
    // FIX-DIAG-006 adds `consumers` (the event consumers for a consumer runner): still no runtime
    // and no repository. FIX-DIAG-013 adds `labelReading`: the largest photo, never the reader
    expect(app.labelReading).toBeUndefined();
    expect(Object.keys(app).sort()).toEqual([
      'commands',
      'consumers',
      'labelReading',
      'permissions',
      'queries',
      'retentionHold',
    ]);
  });
});
