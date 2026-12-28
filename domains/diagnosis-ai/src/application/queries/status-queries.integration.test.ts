import { randomUUID } from 'node:crypto';

import { recordAuditEvent } from '@fixora/platform-audit';
import type { Database, Transaction } from '@fixora/platform-database';
import * as testing from '@fixora/platform-database/testing';
import { isAppError } from '@fixora/platform-errors';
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
  type MediaLimits,
  type PropertyContext,
  STATUS_STEPS,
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
import { confirmed } from '../commands/safety-answers.test-support.js';

/**
 * FIX-HO-006, amendments A-32 and A-33, on a real PostgreSQL through the real commands: every step
 * a household can see is reached by the operations a case really passes through, the stop is only
 * what stored facts say, `review` is neither a stop nor an all-clear, a returned case is told from
 * a new draft, a result is "ready" only when the result read answers, a case is "stuck" only past
 * the governed age, and the list holds only open cases. The guidance reference is a test reference.
 */
const LIMITS: MediaLimits = {
  allowedContentTypes: ['video/mp4'],
  maxSizeBytes: 1_000_000,
  maxAssetsPerCase: 3,
  maxDurationSeconds: null,
};
const worker = { type: 'system', id: systemActorId(AI_WORKER_KEY) } as const;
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
const REVIEW_WITH_POLICY = {
  policyName: 'diagnosis.safety-check',
  policyVersion: 'v3',
  outcome: 'review',
  reasonCodes: ['TEST_REVIEW'],
} as const;
const GUIDANCE = { guidance_id: 'TEST_GUIDANCE', guidance_version: 1 };

describe('FIX-HO-006: the household status and the open-case list', () => {
  let handle: TestHandle | undefined;
  const consent = createStaticMediaConsent();
  const safety = createStaticSafetyPolicy();
  const store = createMemoryObjectStore();
  const identity = {
    service_name: 'fixora-api',
    service_version: 'test',
    environment: 'development',
  } as const;
  const logger = createLogger({ identity, sink: createMemorySink(), level: 'debug' });
  const exporter = createMemoryExporter();
  const telemetry = createTelemetry({ identity, exporter });
  const settings = {
    maxEvidenceReturns: 1 as number | null,
    maxWaitSeconds: null as number | null,
    approvedRecommendationCodes: ['TEST_RECOMMENDATION_CODE'],
    approvedSafetyGuidance: [{ id: 'TEST_GUIDANCE', version: 1 }],
  };
  // the application's clock runs at real time plus an offset a test can move forward
  let offsetMs = 0;
  const db = (): Database => {
    if (handle === undefined) throw new Error('database not initialised');
    return handle.database;
  };
  let app!: DiagnosisApplication;
  const inTx = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
    runWithContext({ correlation_id: randomUUID(), request_id: randomUUID() }, () =>
      db().transaction(work),
    );
  const user = (id: string) => ({ type: 'user', userId: id }) as const;

  beforeAll(async () => {
    handle = await openTestDatabase(testing);
    app = createDiagnosisApplication({
      database: db(),
      outbox: testOutbox(),
      logger,
      telemetry,
      governance: { settings, mediaLimits: LIMITS },
      consent,
      propertyAccess: createStaticPropertyAccess(),
      safety,
      objectStore: store,
      audit: recordAuditEvent,
      clock: () => new Date(Date.now() + offsetMs),
    });
  });
  afterAll(async () => {
    await closeTestDatabase(handle);
  });

  // ---- fixtures -------------------------------------------------------------------------------

  interface Held {
    caseId: string;
    version: number;
    userId: string;
    ctx: PropertyContext;
  }
  const newProperty = (): PropertyContext => ({
    propertyId: newId(),
    householdId: newId(),
    version: 3,
    scope: { geography: {} },
    archived: false,
    hasEquipment: () => Promise.resolve(true),
  });
  const status = (caseId: string) => inTx(() => app.queries.getAnalysisStatus(caseId));

  async function draft(ctx = newProperty()): Promise<Held> {
    const userId = newId();
    const created = await inTx((tx) =>
      app.commands
        .createDiagnosticCase(tx, {
          actor: user(userId),
          body: {},
          propertyContext: ctx,
        })
        .then(confirmed(tx)),
    );
    return { caseId: created.data.diagnostic_case_id, version: created.data.version, userId, ctx };
  }
  async function submit(
    policy: Parameters<typeof safety.script>[0] | Error | 'none' = ALLOW,
    ctx = newProperty(),
  ): Promise<Held> {
    if (policy === 'none') safety.scriptNoActivePolicy();
    else safety.script(policy);
    const c = await draft(ctx);
    const out = await inTx((tx) =>
      app.commands.submitDiagnosticCase(tx, {
        actor: user(c.userId),
        operationId: newId(),
        caseId: c.caseId,
        body: { expected_version: c.version },
        propertyContext: c.ctx,
      }),
    );
    return { ...c, version: out.data.version };
  }
  const workerStep = async (c: Held, name: 'startMediaProcessing' | 'startAnalysis') => {
    const out = await inTx((tx) =>
      app.commands[name](tx, {
        actor: worker,
        operationId: newId(),
        caseId: c.caseId,
        expectedVersion: c.version,
      }),
    );
    return { ...c, version: out.data.version };
  };
  const route = async (c: Held) => {
    const out = await inTx((tx) =>
      app.commands.routeHeldCaseToReview(tx, {
        actor: worker,
        operationId: newId(),
        caseId: c.caseId,
        body: { expected_version: c.version },
      }),
    );
    return { ...c, version: out.data.version, reviewId: String(out.data.review_id) };
  };
  /** An `allow` case sent to a reviewer by an AI failure (the only way an allowed case gets there). */
  async function allowedInReview(): Promise<Held & { reviewId: string }> {
    const analyzing = await workerStep(
      await workerStep(await submit(ALLOW), 'startMediaProcessing'),
      'startAnalysis',
    );
    const out = await inTx((tx) =>
      app.commands.recordAIAnalysis(tx, {
        actor: worker,
        operationId: newId(),
        caseId: analyzing.caseId,
        expectedVersion: analyzing.version,
        analysis: { kind: 'failure', reason: 'TIMEOUT' },
      }),
    );
    expect(out.data.status).toBe('REVIEW_REQUIRED');
    return { ...analyzing, version: out.data.version, reviewId: String(out.data.review_id) };
  }
  const startReview = async (c: { reviewId: string; version: number }, reviewerId: string) =>
    (
      await inTx((tx) =>
        app.commands.startHumanReview(tx, {
          actor: user(reviewerId),
          operationId: newId(),
          reviewId: c.reviewId,
          body: { expected_version: c.version },
        }),
      )
    ).data.case_version;
  const complete = (reviewId: string, version: number, outcome: string) =>
    inTx((tx) =>
      app.commands.completeHumanReview(tx, {
        actor: user(newId()),
        operationId: newId(),
        reviewId,
        body: { expected_version: version, outcome },
      }),
    );

  /** The sentence of an outcome as the status shows it: the step beside it carries the draft mark. */
  const intakeNotice = async (caseId: string, outcome: string): Promise<string | undefined> => {
    const text = (await inTx(() => app.queries.getIntakeQuestions(caseId))).outcome_notices.find(
      (n) => n.outcome === outcome,
    )?.text;
    expect(text).toMatch(/ \(Placeholder\)$/);
    return text?.replace(/ \(Placeholder\)$/, '');
  };

  // ---- the steps ------------------------------------------------------------------------------

  test('a new draft is NOT_SENT, with the governed placeholder wording and nothing else', async () => {
    const c = await draft();
    const read = await status(c.caseId);
    expect(read).toMatchObject({
      step: 'NOT_SENT',
      status: 'DRAFT',
      stuck: false,
      safety_notice: null,
      stuck_notice: null,
      turnaround_notice: null,
      release_status: 'NOT_FOR_RELEASE',
      latest_analysis_outcome: null,
      review_status: null,
    });
    expect(read.notice.title).toBe('Not sent yet');
    expect(read.notice.text).toMatch(/have not sent this case yet.* \(Placeholder\)$/);
    // nothing but the contract's keys: no answer, key, note, reviewer, policy or reason
    expect(Object.keys(read).sort()).toEqual(
      [
        'diagnostic_case_id',
        'latest_analysis_outcome',
        'notice',
        'release_status',
        'review_status',
        'safety_notice',
        'status',
        'step',
        'stuck',
        'stuck_notice',
        'turnaround_notice',
        'version',
        'wording_set_id',
        'wording_version',
      ].sort(),
    );
  });

  test('the case with no active policy: RECEIVED, PROCESSING, WAITING_FOR_PERSON, WITH_A_PERSON; the stored review reads as the server wording, never a stop', async () => {
    const review = await intakeNotice((await draft()).caseId, 'review');
    const deny = await intakeNotice((await draft()).caseId, 'deny');
    expect(review).toBeDefined();
    const submitted = await submit('none');
    const received = await status(submitted.caseId);
    expect(received).toMatchObject({
      step: 'RECEIVED',
      status: 'SUBMITTED',
      safety_notice: review,
    });
    expect(received.safety_notice).not.toBe(deny);

    const processing = await workerStep(submitted, 'startMediaProcessing');
    expect((await status(processing.caseId)).step).toBe('PROCESSING');

    const routed = await route(processing);
    const waiting = await status(routed.caseId);
    expect(waiting).toMatchObject({
      step: 'WAITING_FOR_PERSON',
      review_status: 'REQUESTED',
      safety_notice: review,
    });
    expect(waiting.notice.text).toMatch(/waiting for a person/);

    const reviewerId = newId();
    const version = await startReview(routed, reviewerId);
    const withPerson = await status(routed.caseId);
    expect(withPerson).toMatchObject({
      step: 'WITH_A_PERSON',
      review_status: 'IN_PROGRESS',
      safety_notice: review,
    });
    expect(withPerson.notice.text).toMatch(/A person on our team is reviewing/);

    // the named reviewer closes it with guidance: the stop, with the server's stop wording
    await inTx((tx) =>
      app.commands.closeWithSafetyGuidance(tx, {
        actor: user(reviewerId),
        operationId: newId(),
        reviewId: routed.reviewId,
        body: { expected_version: version, ...GUIDANCE },
      }),
    );
    const closed = await status(routed.caseId);
    expect(closed).toMatchObject({ step: 'STOPPED', status: 'CLOSED', safety_notice: deny });
    // the stop is not a result: the result read does not answer
    const result = await inTx(() => app.queries.getPreliminaryResult(routed.caseId)).catch(
      (e: unknown) => e,
    );
    expect(isAppError(result) && result.code).toBe('DIAGNOSIS_RESULT_NOT_READY');
  });

  test('AC-04: a stored deny is the stop at once, before any reviewer, with the server stop wording', async () => {
    const denied = await submit(DENY);
    const read = await status(denied.caseId);
    expect(read).toMatchObject({
      step: 'STOPPED',
      status: 'SUBMITTED',
      safety_notice: await intakeNotice(denied.caseId, 'deny'),
    });
    // and it stays a stop while the case is routed to a person
    const routed = await route(await workerStep(denied, 'startMediaProcessing'));
    expect((await status(routed.caseId)).step).toBe('STOPPED');
  });

  test('a policy that asked for a review is held for a person, read as neither a stop nor an all-clear', async () => {
    const held = await submit(REVIEW_WITH_POLICY);
    const read = await status(held.caseId);
    expect(read.step).toBe('RECEIVED');
    expect(read.safety_notice).toBe(await intakeNotice(held.caseId, 'review'));
    expect(read.safety_notice).not.toBe(await intakeNotice(held.caseId, 'deny'));
    expect(read.safety_notice).not.toBe(await intakeNotice(held.caseId, 'allow'));
  });

  test('an allowed case never shows the allow wording (no all-clear), and ANALYSING is the server state only', async () => {
    const received = await status((await submit(ALLOW)).caseId);
    expect(received).toMatchObject({ step: 'RECEIVED', safety_notice: null });
    const analysing = await workerStep(
      await workerStep(await submit(ALLOW), 'startMediaProcessing'),
      'startAnalysis',
    );
    const read = await status(analysing.caseId);
    expect(read).toMatchObject({ step: 'ANALYSING', status: 'ANALYZING', safety_notice: null });
  });

  test('a recorded analysis escalation is the stop even though the case waits for a reviewer', async () => {
    const versions = await inTx((tx) => registerVersions(tx));
    const analysing = await workerStep(
      await workerStep(await submit(ALLOW), 'startMediaProcessing'),
      'startAnalysis',
    );
    const out = await inTx((tx) =>
      app.commands.recordAIAnalysis(tx, {
        actor: worker,
        operationId: newId(),
        caseId: analysing.caseId,
        expectedVersion: analysing.version,
        analysis: {
          kind: 'output',
          output: {
            outcome: 'SAFETY_ESCALATION',
            providerKey: versions.providerKey,
            modelVersionId: versions.modelVersionId,
            promptVersionId: versions.promptVersionId,
            ruleVersionId: versions.ruleVersionId,
            inputReferences: [{ kind: 'intake_answer', id: newId() }],
            propertyContextVersion: 3,
          },
        },
      }),
    );
    expect(out.data.status).toBe('REVIEW_REQUIRED');
    const read = await status(analysing.caseId);
    expect(read).toMatchObject({
      step: 'STOPPED',
      status: 'REVIEW_REQUIRED',
      latest_analysis_outcome: 'SAFETY_ESCALATION',
      safety_notice: await intakeNotice(analysing.caseId, 'deny'),
    });
  });

  test('FIX-HO-007 M5: an unsupported analysis reads as the review it becomes, not as an error, a stop or a distinct outcome', async () => {
    const versions = await inTx((tx) => registerVersions(tx));
    const analysing = await workerStep(
      await workerStep(await submit(ALLOW), 'startMediaProcessing'),
      'startAnalysis',
    );
    const out = await inTx((tx) =>
      app.commands.recordAIAnalysis(tx, {
        actor: worker,
        operationId: newId(),
        caseId: analysing.caseId,
        expectedVersion: analysing.version,
        analysis: {
          kind: 'output',
          output: {
            outcome: 'UNSUPPORTED',
            providerKey: versions.providerKey,
            modelVersionId: versions.modelVersionId,
            promptVersionId: versions.promptVersionId,
            ruleVersionId: versions.ruleVersionId,
            inputReferences: [{ kind: 'intake_answer', id: newId() }],
            propertyContextVersion: 3,
          },
        },
      }),
    );
    expect(out.data.status).toBe('REVIEW_REQUIRED');
    const read = await status(analysing.caseId);
    // the same step and the same governed words as any case waiting for a person; no result exists
    expect(read).toMatchObject({ step: 'WAITING_FOR_PERSON', safety_notice: null });
    expect(read.notice.text).toMatch(/waiting for a person/);
    const result = await inTx(() => app.queries.getPreliminaryResult(analysing.caseId)).catch(
      (e: unknown) => e,
    );
    expect(isAppError(result) && result.code).toBe('DIAGNOSIS_RESULT_NOT_READY');
  });

  test('a case sent back for more evidence is MORE_EVIDENCE, a never-sent draft is NOT_SENT', async () => {
    const neverSent = await draft();
    const held = await allowedInReview();
    const version = await startReview(held, newId());
    await complete(held.reviewId, version, 'MORE_EVIDENCE_REQUIRED');
    const returned = await status(held.caseId);
    expect(returned).toMatchObject({ step: 'MORE_EVIDENCE', status: 'DRAFT' });
    expect((await status(neverSent.caseId)).step).toBe('NOT_SENT');
    // no reason code exists to return (hand-off): the contract carries none
    expect(Object.keys(returned)).not.toContain('reason_code');
  });

  test('a result is READY only when the result read answers: PRELIMINARY_RESULT_READY is PREPARING_RESULT', async () => {
    const held = await allowedInReview();
    const version = await startReview(held, newId());
    const done = await complete(held.reviewId, version, 'RESULT_READY');
    const preparing = await status(held.caseId);
    expect(preparing).toMatchObject({
      step: 'PREPARING_RESULT',
      status: 'PRELIMINARY_RESULT_READY',
    });
    const notReady = await inTx(() => app.queries.getPreliminaryResult(held.caseId)).catch(
      (e: unknown) => e,
    );
    expect(isAppError(notReady) && notReady.code).toBe('DIAGNOSIS_RESULT_NOT_READY');

    const published = await inTx((tx) =>
      app.commands.publishPreliminaryResult(tx, {
        actor: worker,
        operationId: newId(),
        caseId: held.caseId,
        expectedVersion: done.data.case_version,
        recommendationCode: 'TEST_RECOMMENDATION_CODE',
      }),
    );
    expect(await status(held.caseId)).toMatchObject({ step: 'READY', status: 'CUSTOMER_DECISION' });
    expect((await inTx(() => app.queries.getPreliminaryResult(held.caseId))).label).toBe(
      'PRELIMINARY',
    );

    await inTx((tx) =>
      app.commands.closeDiagnosticCase(tx, {
        actor: user(held.userId),
        operationId: newId(),
        caseId: held.caseId,
        body: { expected_version: published.data.version },
      }),
    );
    expect(await status(held.caseId)).toMatchObject({ step: 'READY', status: 'CLOSED' });
  });

  // ---- stuck, turnaround, metrics -------------------------------------------------------------

  test('stuck: only in an automatic step, only past the governed age, never while the age is open', async () => {
    const received = await submit(ALLOW);
    const waiting = await route(await workerStep(await submit('none'), 'startMediaProcessing'));
    try {
      offsetMs = 24 * 3_600_000;
      // the age is open (null): nothing is ever stuck
      expect((await status(received.caseId)).stuck).toBe(false);
      settings.maxWaitSeconds = 3600;
      const stuck = await status(received.caseId);
      expect(stuck.stuck).toBe(true);
      expect(stuck.stuck_notice).toMatch(/^This is taking longer than we expected\./);
      // a person's wait is not "stuck"
      expect(await status(waiting.caseId)).toMatchObject({
        step: 'WAITING_FOR_PERSON',
        stuck: false,
        stuck_notice: null,
      });
      // and the same case read at the real time is not stuck
      offsetMs = 0;
      expect((await status(received.caseId)).stuck).toBe(false);
    } finally {
      settings.maxWaitSeconds = null;
      offsetMs = 0;
    }
  });

  test('age is time in the status: a save that keeps the status does not reset it', async () => {
    const c = await submit(ALLOW);
    // two hours in SUBMITTED, then a save that changes no status (updated_at moves, status_changed_at does not)
    await inTx((tx) =>
      tx.query(
        "UPDATE diagnosis.diagnostic_cases SET status_changed_at = now() - interval '2 hours', updated_at = now() WHERE id = $1",
        [c.caseId],
      ),
    );
    try {
      settings.maxWaitSeconds = 3600;
      expect(await status(c.caseId)).toMatchObject({ step: 'RECEIVED', stuck: true });
    } finally {
      settings.maxWaitSeconds = null;
    }
  });

  test('time in state is recorded per read with the step as the only label (no identifier)', async () => {
    const c = await draft();
    exporter.clear();
    await status(c.caseId);
    const records = exporter.records.flatMap((r) =>
      r.kind === 'metric' && r.name === 'diagnosis.case_state_age' ? [r] : [],
    );
    expect(records).toHaveLength(1);
    for (const record of records) {
      expect(record.instrument).toBe('histogram');
      expect(Object.keys(record.labels)).toEqual(['step']);
      expect(STATUS_STEPS).toContain(record.labels.step);
    }
  });

  test('the list holds only open cases of the property, newest first, with no content', async () => {
    const ctx = newProperty();
    const first = await draft(ctx);
    const second = await draft(ctx);
    const other = await draft();
    const read = await inTx(() => app.queries.listDiagnosticCases(ctx.propertyId));
    expect(read.cases.map((c) => c.diagnostic_case_id)).toEqual([second.caseId, first.caseId]);
    expect(read.cases.map((c) => c.diagnostic_case_id)).not.toContain(other.caseId);
    expect(Object.keys(read.cases[0] ?? {}).sort()).toEqual([
      'created_at',
      'diagnostic_case_id',
      'status',
      'version',
    ]);
    // a closed case leaves the list
    const closedCtx = newProperty();
    const sent = await workerStep(await submit(DENY, closedCtx), 'startMediaProcessing');
    const routed = await route(sent);
    const reviewerId = newId();
    const version = await startReview(routed, reviewerId);
    await inTx((tx) =>
      app.commands.closeWithSafetyGuidance(tx, {
        actor: user(reviewerId),
        operationId: newId(),
        reviewId: routed.reviewId,
        body: { expected_version: version, ...GUIDANCE },
      }),
    );
    expect((await inTx(() => app.queries.listDiagnosticCases(closedCtx.propertyId))).cases).toEqual(
      [],
    );
    const bad = await inTx(() => app.queries.listDiagnosticCases('nope')).catch((e: unknown) => e);
    expect(isAppError(bad) && bad.code).toBe('DIAGNOSIS_REQUEST_INVALID');
  });
});
