import * as testing from '@fixora/platform-database/testing';
import type { Database, Transaction } from '@fixora/platform-database';
import { createTelemetry } from '@fixora/platform-observability';
import { createMemoryExporter } from '@fixora/platform-observability/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import type { AnalysisOutcome } from '../../domain/value-objects/vocabulary.js';
import {
  type DiagnosisSettings,
  GOVERNED_SETTINGS_PLACEHOLDER,
} from '../../domain/state-machines/settings.js';
import { applicationRepository } from '../../infrastructure/repositories/application-repository.js';
import { analysisRepository } from '../../infrastructure/repositories/analysis-repository.js';
import { diagnosticCaseRepository } from '../../infrastructure/repositories/case-repository.js';
import {
  type TestHandle,
  appRejection,
  closeTestDatabase,
  createCase,
  newId,
  openTestDatabase,
  recordAnalysis,
} from '../../infrastructure/repositories/diagnosis.test-support.js';
import { humanReviewRepository } from '../../infrastructure/repositories/review-repository.js';
import {
  type CaseCommand,
  type TransitionOutcome,
  createTransitionService,
} from './transition-service.js';

/**
 * FIX-DIAG-003 on a real PostgreSQL: the service over the FIX-DIAG-001 repositories. Covers the
 * stale version, the refused transition that writes nothing, the replayed operation id, the
 * exclusive transitions under concurrency (AC-5), the sticky safety escalation and the counters.
 */
describe('FIX-DIAG-003: the transition service', () => {
  let handle: TestHandle | undefined;
  const exporter = createMemoryExporter();
  const telemetry = createTelemetry({
    identity: { service_name: 'fixora-api', service_version: 'test', environment: 'development' },
    exporter,
  });
  const make = (settings: DiagnosisSettings = { maxEvidenceReturns: 1, maxWaitSeconds: null }) =>
    createTransitionService({
      cases: diagnosticCaseRepository,
      analyses: analysisRepository,
      reviews: humanReviewRepository,
      settings,
      safetyChecks: applicationRepository,
      telemetry,
    });
  const service = make();
  const db = (): Database => {
    if (handle === undefined) throw new Error('database not initialised');
    return handle.database;
  };
  const inTx = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> => db().transaction(work);

  beforeAll(async () => {
    handle = await openTestDatabase(testing);
  });
  afterAll(async () => {
    await closeTestDatabase(handle);
  });

  const run = (
    caseId: string,
    expectedVersion: number,
    command: CaseCommand,
    operationId = newId(),
  ): Promise<TransitionOutcome> =>
    inTx((tx) => service.run(tx, { caseId, operationId, expectedVersion, command }));

  async function caseAtStatus(upTo: 'DRAFT' | 'MEDIA_PROCESSING' | 'ANALYZING') {
    const created = await inTx((tx) => createCase(tx));
    let version = created.case.version;
    const id = created.case.id;
    if (upTo !== 'DRAFT') {
      // what a real submit stores (FIX-DIAG-002): FIX-DIAG-005 reads the latest check to decide
      // whether a case is held, and an absent check is held, so a case that reaches review needs one
      await inTx((tx) =>
        applicationRepository.recordSafetyCheck(tx, {
          diagnosticCaseId: id,
          operationId: newId(),
          policyName: 'diagnosis.safety-check',
          policyVersion: 1,
          decisionId: newId(),
          outcome: 'allow',
          reasonCodes: ['NO_REVIEW_REQUIRED_BY_VERSION'],
        }),
      );
    }
    const steps: CaseCommand['operation'][] =
      upTo === 'DRAFT'
        ? []
        : upTo === 'MEDIA_PROCESSING'
          ? ['submitCase', 'startMediaProcessing']
          : ['submitCase', 'startMediaProcessing', 'startAnalysis'];
    for (const operation of steps) {
      const out = await run(id, version, { operation } as CaseCommand);
      version = out.aggregate.case.version;
    }
    return { id, version };
  }

  const statusOf = async (id: string) =>
    (await inTx((tx) => diagnosticCaseRepository.loadCase(tx, id)))?.case;

  async function toReview(outcome: AnalysisOutcome) {
    const c = await caseAtStatus('ANALYZING');
    const analysis = await inTx((tx) =>
      recordAnalysis(tx, c.id, { outcome, recordedAt: new Date() }),
    );
    const out = await run(c.id, c.version, {
      operation: 'applyAnalysisResult',
      analysisId: analysis.analysis.id,
      safetyPolicy: { policyName: 'safety.routing', policyVersion: 1, allowsResult: true },
    });
    return { id: c.id, version: out.aggregate.case.version, out };
  }

  test('the happy path walks the specification states and bumps the version each step', async () => {
    const c = await caseAtStatus('ANALYZING');
    expect((await statusOf(c.id))?.status).toBe('ANALYZING');
    const analysis = await inTx((tx) =>
      recordAnalysis(tx, c.id, { outcome: 'RESULT_READY', recordedAt: new Date() }),
    );
    const out = await run(c.id, c.version, {
      operation: 'applyAnalysisResult',
      analysisId: analysis.analysis.id,
      safetyPolicy: { policyName: 'safety.routing', policyVersion: 1, allowsResult: true },
    });
    expect(out.aggregate.case.status).toBe('PRELIMINARY_RESULT_READY');
    expect(out.transition?.to).toBe('PRELIMINARY_RESULT_READY');
    const presented = await run(c.id, out.aggregate.case.version, { operation: 'presentResult' });
    const closed = await run(c.id, presented.aggregate.case.version, { operation: 'closeCase' });
    expect(closed.aggregate.case.status).toBe('CLOSED');
    expect(closed.aggregate.case.version).toBe(c.version + 3);
    const error = await appRejection(
      run(c.id, closed.aggregate.case.version, { operation: 'cancelCase' }),
    );
    expect(error.code).toBe('DIAGNOSIS_INVALID_STATE_TRANSITION');
  });

  test('an illegal transition writes nothing, not even the operation id', async () => {
    const created = await inTx((tx) => createCase(tx));
    const id = created.case.id;
    const operationId = newId();
    const error = await appRejection(
      run(id, created.case.version, { operation: 'startAnalysis' }, operationId),
    );
    expect(error.code).toBe('DIAGNOSIS_INVALID_STATE_TRANSITION');
    expect(await statusOf(id)).toMatchObject({ status: 'DRAFT', version: created.case.version });
    // the id was rolled back with the refusal, so the same id can run a legal operation
    const ok = await run(id, created.case.version, { operation: 'submitCase' }, operationId);
    expect(ok.replayed).toBe(false);
  });

  test('a stale version is VERSION_CONFLICT with the current version, and writes nothing', async () => {
    const created = await inTx((tx) => createCase(tx));
    await run(created.case.id, created.case.version, { operation: 'submitCase' });
    const error = await appRejection(
      run(created.case.id, created.case.version, { operation: 'cancelCase' }),
    );
    expect(error.code).toBe('VERSION_CONFLICT');
    expect(error.details).toEqual({ current_version: created.case.version + 1 });
    expect((await statusOf(created.case.id))?.status).toBe('SUBMITTED');
  });

  test('repeating a committed operation id returns the current case and applies nothing', async () => {
    const created = await inTx((tx) => createCase(tx));
    const operationId = newId();
    const first = await run(created.case.id, 1, { operation: 'submitCase' }, operationId);
    const again = await run(created.case.id, 1, { operation: 'submitCase' }, operationId);
    expect(first.replayed).toBe(false);
    expect(again.replayed).toBe(true);
    expect(again.aggregate.case.version).toBe(first.aggregate.case.version);
    expect((await statusOf(created.case.id))?.version).toBe(2);
  });

  test('two concurrent StartAnalysis calls start one analysis (AC-5)', async () => {
    const c = await caseAtStatus('MEDIA_PROCESSING');
    const settled = await Promise.allSettled([
      run(c.id, c.version, { operation: 'startAnalysis' }),
      run(c.id, c.version, { operation: 'startAnalysis' }),
    ]);
    const won = settled.filter((s) => s.status === 'fulfilled');
    const lost = settled.filter((s) => s.status === 'rejected');
    expect(won).toHaveLength(1);
    expect(lost).toHaveLength(1);
    expect(lost.map((l): unknown => l.reason)).toMatchObject([{ code: 'VERSION_CONFLICT' }]);
    expect(await statusOf(c.id)).toMatchObject({ status: 'ANALYZING', version: c.version + 1 });
  });

  test('two concurrent StartAnalysis calls with one operation id apply once', async () => {
    const c = await caseAtStatus('MEDIA_PROCESSING');
    const operationId = newId();
    const results = await Promise.all([
      run(c.id, c.version, { operation: 'startAnalysis' }, operationId),
      run(c.id, c.version, { operation: 'startAnalysis' }, operationId),
    ]);
    expect(results.filter((r) => r.replayed)).toHaveLength(1);
    expect(await statusOf(c.id)).toMatchObject({ status: 'ANALYZING', version: c.version + 1 });
  });

  test('a provider failure leaves no analysis and routes to review, never to a result', async () => {
    const c = await caseAtStatus('ANALYZING');
    const out = await run(c.id, c.version, {
      operation: 'applyAnalysisFailure',
      reason: 'MALFORMED_OUTPUT',
    });
    expect(out.aggregate.case.status).toBe('REVIEW_REQUIRED');
    expect(out.transition?.reviewRequested).toBe(true);
    expect(await inTx((tx) => analysisRepository.listAnalyses(tx, c.id))).toHaveLength(0);
  });

  test('review start and completion are exclusive under concurrency', async () => {
    const r = await toReview('HUMAN_REVIEW_REQUIRED');
    expect(r.out.aggregate.case.status).toBe('REVIEW_REQUIRED');
    const review = r.out.review;
    if (review === undefined) throw new Error('entering REVIEW_REQUIRED creates the review');
    const start = (reviewerUserId: string) =>
      run(r.id, r.version, { operation: 'startHumanReview', reviewId: review.id, reviewerUserId });
    const started = await Promise.allSettled([start(newId()), start(newId())]);
    expect(started.filter((s) => s.status === 'fulfilled')).toHaveLength(1);
    const current = await statusOf(r.id);
    expect(current?.status).toBe('REVIEWING');
    const complete = () =>
      run(r.id, current?.version ?? 0, {
        operation: 'completeHumanReview',
        reviewId: review.id,
        outcome: 'RESULT_READY',
        notes: null,
        completedAt: new Date(Date.now() - 500),
      });
    const done = await Promise.allSettled([complete(), complete()]);
    expect(done.filter((s) => s.status === 'fulfilled')).toHaveLength(1);
    expect((await statusOf(r.id))?.status).toBe('PRELIMINARY_RESULT_READY');
    const stored = await inTx((tx) => humanReviewRepository.loadReview(tx, review.id));
    expect(stored).toMatchObject({ status: 'COMPLETED', outcome: 'RESULT_READY' });
  });

  test('a safety escalation is not cleared by a later model result or a review result', async () => {
    const r = await toReview('SAFETY_ESCALATION');
    expect(r.out.aggregate.case.status).toBe('REVIEW_REQUIRED');
    const review = r.out.review;
    if (review === undefined) throw new Error('entering REVIEW_REQUIRED creates the review');
    const started = await run(r.id, r.version, {
      operation: 'startHumanReview',
      reviewId: review.id,
      reviewerUserId: newId(),
    });
    const error = await appRejection(
      run(r.id, started.aggregate.case.version, {
        operation: 'completeHumanReview',
        reviewId: review.id,
        outcome: 'RESULT_READY',
        notes: null,
        completedAt: new Date(Date.now() - 500),
      }),
    );
    expect(error.code).toBe('DIAGNOSIS_SAFETY_ESCALATION_ACTIVE');
    expect(await statusOf(r.id)).toMatchObject({ status: 'REVIEWING' });
    const stored = await inTx((tx) => humanReviewRepository.loadReview(tx, review.id));
    expect(stored?.status).toBe('IN_PROGRESS');
  });

  test('FIX-DIAG-005 A-15: an escalated case cannot be cancelled or returned to capture; the table alone would allow both', async () => {
    const r = await toReview('SAFETY_ESCALATION');
    const review = r.out.review;
    if (review === undefined) throw new Error('entering REVIEW_REQUIRED creates the review');
    const before = await statusOf(r.id);
    // cancel is legal in REVIEW_REQUIRED by the table, but the case is safety-sticky
    expect((await appRejection(run(r.id, r.version, { operation: 'cancelCase' }))).code).toBe(
      'DIAGNOSIS_SAFETY_ESCALATION_ACTIVE',
    );
    const started = await run(r.id, r.version, {
      operation: 'startHumanReview',
      reviewId: review.id,
      reviewerUserId: newId(),
    });
    const version = started.aggregate.case.version;
    expect((await appRejection(run(r.id, version, { operation: 'cancelCase' }))).code).toBe(
      'DIAGNOSIS_SAFETY_ESCALATION_ACTIVE',
    );
    const more = await appRejection(
      run(r.id, version, {
        operation: 'completeHumanReview',
        reviewId: review.id,
        outcome: 'MORE_EVIDENCE_REQUIRED',
        notes: null,
        completedAt: new Date(Date.now() - 500),
      }),
    );
    expect(more.code).toBe('DIAGNOSIS_SAFETY_ESCALATION_ACTIVE');
    expect(await statusOf(r.id)).toMatchObject({ status: 'REVIEWING', version });
    expect(before).toBeDefined();
  });

  test('FIX-DIAG-005 A-13: with no stored safety check a case is held: it can be routed, its review cannot clear it, it cannot be cancelled', async () => {
    // the fixtures of this file store an allow check; here none is stored, as for a case that never
    // passed through the submit command
    const created = await inTx((tx) => createCase(tx));
    let version = created.case.version;
    for (const operation of ['submitCase', 'startMediaProcessing'] as const) {
      version = (await run(created.case.id, version, { operation })).aggregate.case.version;
    }
    const id = created.case.id;
    expect((await appRejection(run(id, version, { operation: 'cancelCase' }))).code).toBe(
      'DIAGNOSIS_CASE_HELD',
    );
    const routed = await run(id, version, { operation: 'routeHeldCaseToReview' });
    expect(routed.aggregate.case.status).toBe('REVIEW_REQUIRED');
    expect(routed.transition).toMatchObject({
      routeBases: ['SAFETY_CHECK_NOT_ALLOWED'],
      fallbackReasons: ['NO_ACTIVE_SAFETY_POLICY'],
    });
    expect(routed.review?.status).toBe('REQUESTED');
    expect(routed.review?.aiAnalysisId).toBeNull();
    const reviewer = newId();
    const started = await run(id, routed.aggregate.case.version, {
      operation: 'startHumanReview',
      reviewId: routed.review?.id ?? '',
      reviewerUserId: reviewer,
    });
    const complete = (outcome: AnalysisOutcome) =>
      run(id, started.aggregate.case.version, {
        operation: 'completeHumanReview',
        reviewId: routed.review?.id ?? '',
        outcome,
        notes: null,
        completedAt: new Date(Date.now() - 500),
      });
    expect((await appRejection(complete('RESULT_READY'))).code).toBe('DIAGNOSIS_CASE_HELD');
    expect((await appRejection(complete('MORE_EVIDENCE_REQUIRED'))).code).toBe(
      'DIAGNOSIS_CASE_HELD',
    );
    expect(await statusOf(id)).toMatchObject({ status: 'REVIEWING' });
    // the close is the way out, and it is the named reviewer's
    const wrong = await appRejection(
      run(id, started.aggregate.case.version, {
        operation: 'closeWithSafetyGuidance',
        reviewId: routed.review?.id ?? '',
        actorUserId: newId(),
        guidance: { id: 'TEST_GUIDANCE', version: 1 },
        completedAt: new Date(Date.now() - 500),
      }),
    );
    expect(wrong.code).toBe('DIAGNOSIS_ACTOR_NOT_PERMITTED');
  });

  test('with the placeholder settings a MORE_EVIDENCE_REQUIRED outcome goes to review', async () => {
    const strict = make(GOVERNED_SETTINGS_PLACEHOLDER);
    const c = await caseAtStatus('ANALYZING');
    const analysis = await inTx((tx) =>
      recordAnalysis(tx, c.id, { outcome: 'MORE_EVIDENCE_REQUIRED', recordedAt: new Date() }),
    );
    const out = await inTx((tx) =>
      strict.run(tx, {
        caseId: c.id,
        operationId: newId(),
        expectedVersion: c.version,
        command: {
          operation: 'applyAnalysisResult',
          analysisId: analysis.analysis.id,
          safetyPolicy: null,
        },
      }),
    );
    expect(out.aggregate.case.status).toBe('REVIEW_REQUIRED');
  });

  test('a limit of one allows one return to capture, then review', async () => {
    const c = await caseAtStatus('ANALYZING');
    const a1 = await inTx((tx) =>
      recordAnalysis(tx, c.id, { outcome: 'MORE_EVIDENCE_REQUIRED', recordedAt: new Date() }),
    );
    const back = await run(c.id, c.version, {
      operation: 'applyAnalysisResult',
      analysisId: a1.analysis.id,
      safetyPolicy: null,
    });
    expect(back.aggregate.case.status).toBe('DRAFT');
    let version = back.aggregate.case.version;
    for (const operation of ['submitCase', 'startMediaProcessing', 'startAnalysis'] as const) {
      version = (await run(c.id, version, { operation })).aggregate.case.version;
    }
    // the first analysis belongs to the earlier run: applying it again is refused, not looped
    const reapply = await appRejection(
      run(c.id, version, {
        operation: 'applyAnalysisResult',
        analysisId: a1.analysis.id,
        safetyPolicy: null,
      }),
    );
    expect(reapply.code).toBe('DIAGNOSIS_ANALYSIS_STALE');
    const a2 = await inTx((tx) =>
      recordAnalysis(tx, c.id, { outcome: 'MORE_EVIDENCE_REQUIRED', recordedAt: new Date() }),
    );
    const second = await run(c.id, version, {
      operation: 'applyAnalysisResult',
      analysisId: a2.analysis.id,
      safetyPolicy: null,
    });
    expect(second.aggregate.case.status).toBe('REVIEW_REQUIRED');
  });

  test('the same operation id for a different operation is an idempotency mismatch', async () => {
    const created = await inTx((tx) => createCase(tx));
    const operationId = newId();
    const first = await run(created.case.id, 1, { operation: 'submitCase' }, operationId);
    const error = await appRejection(
      run(created.case.id, first.aggregate.case.version, { operation: 'cancelCase' }, operationId),
    );
    expect(error.code).toBe('DIAGNOSIS_IDEMPOTENCY_MISMATCH');
    expect((await statusOf(created.case.id))?.status).toBe('SUBMITTED');
  });

  test('entering REVIEW_REQUIRED creates the REQUESTED review in the same transaction', async () => {
    const viaOutcome = await toReview('UNSUPPORTED');
    expect(viaOutcome.out.review).toMatchObject({ status: 'REQUESTED', version: 1 });
    const open = await inTx((tx) => humanReviewRepository.findOpenReview(tx, viaOutcome.id));
    expect(open?.id).toBe(viaOutcome.out.review?.id);
    expect(open?.aiAnalysisId).toBe(viaOutcome.out.transition?.analysisId);

    const failed = await caseAtStatus('ANALYZING');
    const out = await run(failed.id, failed.version, {
      operation: 'applyAnalysisFailure',
      reason: 'TIMEOUT',
    });
    expect(out.transition?.failureReason).toBe('TIMEOUT');
    expect(out.review).toMatchObject({ status: 'REQUESTED', diagnosticCaseId: failed.id });
  });

  test('a cancelled case drops out of the reviewer queue but keeps its review row', async () => {
    const live = await toReview('HUMAN_REVIEW_REQUIRED');
    const dead = await toReview('HUMAN_REVIEW_REQUIRED');
    const deadReview = dead.out.review;
    if (deadReview === undefined) throw new Error('expected a review');
    await run(dead.id, dead.version, { operation: 'cancelCase' });
    const queue = await inTx((tx) =>
      humanReviewRepository.listReviewsByStatus(tx, 'REQUESTED', 1000),
    );
    const ids = queue.map((r) => r.id);
    expect(ids).toContain(live.out.review?.id);
    expect(ids).not.toContain(deadReview.id);
    expect(await inTx((tx) => humanReviewRepository.loadReview(tx, deadReview.id))).toMatchObject({
      status: 'REQUESTED',
    });
  });

  test('counters carry operation, from, to and result and no identifier', () => {
    const records = exporter.records.filter(
      (r) => r.kind === 'metric' && r.name === 'diagnosis.case_transition',
    );
    expect(records.length).toBeGreaterThan(0);
    const results = new Set(
      records.map((r) => (r.kind === 'metric' ? r.labels.result : undefined)),
    );
    expect(results).toContain('applied');
    expect(results).toContain('refused');
    expect(results).toContain('replayed');
    expect(JSON.stringify(records)).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/);
  });
});
