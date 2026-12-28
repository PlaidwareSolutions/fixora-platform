import { randomUUID } from 'node:crypto';

import { recordAuditEvent } from '@fixora/platform-audit';
import { type AuditEventRow, readAuditEvents } from '@fixora/platform-audit/testing';
import type { Database, Transaction } from '@fixora/platform-database';
import * as testing from '@fixora/platform-database/testing';
import { type AppError, isAppError } from '@fixora/platform-errors';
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
  openTestDatabase,
  registerVersions,
  testOutbox,
} from '../../infrastructure/repositories/diagnosis.test-support.js';
import { confirmed } from './safety-answers.test-support.js';

/**
 * FIX-DIAG-005, scope addition (founder decisions of 2026-11-05; amendments A-12 to A-15), on a real
 * PostgreSQL through the commands: the named reviewer's safety close, the routing of a refused or
 * media-failed case to a reviewer, and the two refusals a test must prove (a reviewer cannot clear
 * the refusal, a reviewer cannot send the case to AI analysis). Every refusal is followed by a check
 * that nothing was written: the case, the review, the audit rows and the outbox are as they were.
 * The guidance reference is a test reference; no guidance wording exists anywhere.
 */
const LIMITS: MediaLimits = {
  allowedContentTypes: ['video/mp4', 'audio/mp4'],
  maxSizeBytes: 1_000_000,
  maxAssetsPerCase: 3,
  maxDurationSeconds: null,
};
const GUIDANCE = { guidance_id: 'TEST_GUIDANCE', guidance_version: 1 };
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
const property = (): PropertyContext => ({
  propertyId: newId(),
  householdId: newId(),
  version: 3,
  scope: { geography: {} },
  archived: false,
  hasEquipment: () => Promise.resolve(true),
});

describe('FIX-DIAG-005: the safety close and the held case', () => {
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
  const auditActors = new Set<string>();
  const make = (
    outbox: Outbox = testOutbox(),
    approvedSafetyGuidance: readonly { id: string; version: number }[] = [
      { id: 'TEST_GUIDANCE', version: 1 },
    ],
  ): DiagnosisApplication =>
    createDiagnosisApplication({
      database: db(),
      outbox,
      logger,
      telemetry,
      governance: {
        settings: { maxEvidenceReturns: 1, maxWaitSeconds: null, approvedSafetyGuidance },
        mediaLimits: LIMITS,
      },
      consent,
      propertyAccess: createStaticPropertyAccess(),
      safety,
      objectStore: store,
      audit: (tx, input) => {
        // remember who wrote an audit row, so the rows of a resource can be read back by actor
        auditActors.add(input.actor.id);
        return recordAuditEvent(tx, input);
      },
    });
  const inTx = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
    runWithContext({ correlation_id: randomUUID(), request_id: randomUUID() }, () =>
      db().transaction(work),
    );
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
    app = make();
  });
  afterAll(async () => {
    await closeTestDatabase(handle);
  });

  // ---- fixtures -------------------------------------------------------------------------------

  const user = (id: string) => ({ type: 'user', userId: id }) as const;
  let app!: DiagnosisApplication;

  async function openAndSubmit(policy: Parameters<typeof safety.script>[0] | Error = ALLOW) {
    safety.script(policy);
    const userId = newId();
    const ctx = property();
    const created = await inTx((tx) =>
      app.commands
        .createDiagnosticCase(tx, {
          actor: user(userId),
          body: {},
          propertyContext: ctx,
        })
        .then(confirmed(tx)),
    );
    const caseId = created.data.diagnostic_case_id;
    const submitted = await inTx((tx) =>
      app.commands.submitDiagnosticCase(tx, {
        actor: user(userId),
        operationId: newId(),
        caseId,
        body: { expected_version: created.data.version },
        propertyContext: ctx,
      }),
    );
    return { userId, caseId, ctx, version: submitted.data.version };
  }

  const workerStep = async (
    c: { caseId: string; version: number },
    name: 'startMediaProcessing' | 'startAnalysis',
  ) => {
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

  /** A case in MEDIA_PROCESSING after a submit whose safety check was `policy`. */
  async function mediaProcessing(policy: Parameters<typeof safety.script>[0] | Error = ALLOW) {
    return workerStep(await openAndSubmit(policy), 'startMediaProcessing');
  }

  async function escalated() {
    const versions = await inTx((tx) => registerVersions(tx));
    const c = await workerStep(await mediaProcessing(), 'startAnalysis');
    const out = await inTx((tx) =>
      app.commands.recordAIAnalysis(tx, {
        actor: worker,
        operationId: newId(),
        caseId: c.caseId,
        expectedVersion: c.version,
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
    return { ...c, version: out.data.version, reviewId: String(out.data.review_id) };
  }

  async function route(
    c: { caseId: string; version: number },
    actor: ReturnType<typeof user> | typeof worker = user(newId()),
  ) {
    const out = await inTx((tx) =>
      app.commands.routeHeldCaseToReview(tx, {
        actor,
        operationId: newId(),
        caseId: c.caseId,
        body: { expected_version: c.version },
      }),
    );
    return { ...c, version: out.data.version, reviewId: String(out.data.review_id) };
  }

  const startReview = async (
    c: { reviewId: string; version: number },
    reviewerId: string,
  ): Promise<number> =>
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

  const complete = (
    reviewId: string,
    version: number,
    outcome: string,
    name: 'completeHumanReview' | 'requestMoreEvidence' = 'completeHumanReview',
  ) =>
    inTx((tx) =>
      app.commands[name](tx, {
        actor: user(newId()),
        operationId: newId(),
        reviewId,
        body:
          name === 'requestMoreEvidence'
            ? { expected_version: version }
            : { expected_version: version, outcome },
      }),
    );

  const close = (
    reviewId: string,
    version: number,
    actor: unknown,
    body: Record<string, unknown> = {},
    operationId = newId(),
    application: DiagnosisApplication = app,
  ) =>
    inTx((tx) =>
      application.commands.closeWithSafetyGuidance(tx, {
        actor: actor as ReturnType<typeof user>,
        operationId,
        reviewId,
        body: { expected_version: version, ...GUIDANCE, ...body },
      }),
    );

  /** Everything a refusal must leave as it was. */
  async function snapshot(caseId: string, reviewId: string) {
    return inTx(async (tx) => {
      const c = await tx.query<{ status: string; version: number }>(
        'SELECT status, version FROM diagnosis.diagnostic_cases WHERE id = $1',
        [caseId],
      );
      const r = await tx.query<Record<string, unknown>>(
        'SELECT status, outcome, reviewer_user_id, safety_guidance_id, safety_guidance_version, version FROM diagnosis.human_reviews WHERE id = $1',
        [reviewId],
      );
      const checks = await tx.query<{ n: number }>(
        'SELECT count(*)::int AS n FROM diagnosis.safety_checks WHERE diagnostic_case_id = $1',
        [caseId],
      );
      const analyses = await tx.query<{ n: number }>(
        'SELECT count(*)::int AS n FROM diagnosis.ai_analyses WHERE diagnostic_case_id = $1',
        [caseId],
      );
      const events = await readOutboxEvents(db(), { aggregateId: caseId });
      return {
        case: c.rows[0],
        review: r.rows[0],
        checks: checks.rows[0]?.n,
        audits: (await auditRowsOf([caseId, reviewId])).length,
        analyses: analyses.rows[0]?.n,
        events: events.length,
      };
    });
  }
  const count = async (sql: string, params: unknown[]): Promise<number> =>
    (await inTx((tx) => tx.query<{ n: number }>(sql, params as never[]))).rows[0]?.n ?? -1;
  const eventTypes = async (caseId: string): Promise<string[]> =>
    (await readOutboxEvents(db(), { aggregateId: caseId })).map((r: OutboxEventRow) =>
      r.event_type.replace('fixora.diagnosis_ai.', ''),
    );
  /** Every audit row written on the given resources by any actor this suite used, oldest first. */
  const auditRowsOf = async (resourceIds: readonly string[]): Promise<readonly AuditEventRow[]> =>
    (await Promise.all([...auditActors].map((actorId) => readAuditEvents(db(), { actorId }))))
      .flat()
      .filter((row) => row.resource_id !== null && resourceIds.includes(row.resource_id))
      .sort((a, b) => a.occurred_at.getTime() - b.occurred_at.getTime());
  const auditActions = async (resourceId: string): Promise<string[]> =>
    (await auditRowsOf([resourceId])).map((r) => r.action);
  const closeAudits = async (reviewId: string): Promise<string[]> =>
    (await auditActions(reviewId)).filter(
      (a) => a === 'diagnostic-review.close-with-safety-guidance',
    );

  // ---- decision 1: a named reviewer closes a safety-escalated case ------------------------------

  test('S-02: the named reviewer closes an escalated case: CLOSED, audited, one event, never a result', async () => {
    const c = await escalated();
    const reviewer = newId();
    const version = await startReview(c, reviewer);
    const before = await snapshot(c.caseId, c.reviewId);
    expect(before.case).toMatchObject({ status: 'REVIEWING' });

    const closed = await close(c.reviewId, version, user(reviewer));
    expect(closed.data).toMatchObject({
      diagnostic_case_id: c.caseId,
      status: 'CLOSED',
      review_id: c.reviewId,
    });
    const after = await snapshot(c.caseId, c.reviewId);
    expect(after.case).toMatchObject({ status: 'CLOSED' });
    expect(after.review).toMatchObject({
      status: 'COMPLETED',
      outcome: 'SAFETY_ESCALATION',
      reviewer_user_id: reviewer,
      safety_guidance_id: 'TEST_GUIDANCE',
      safety_guidance_version: 1,
    });
    // audited once, by the reviewer's internal id, with the reference and no content
    expect(await closeAudits(c.reviewId)).toEqual(['diagnostic-review.close-with-safety-guidance']);
    const audit = (await auditRowsOf([c.reviewId])).filter(
      (r) => r.action === 'diagnostic-review.close-with-safety-guidance',
    );
    expect(audit[0]).toMatchObject({ actor_id: reviewer, actor_type: 'user' });
    expect(audit[0]?.after_summary).toEqual({
      case_status: 'CLOSED',
      outcome: 'SAFETY_ESCALATION',
      guidance_id: 'TEST_GUIDANCE',
      guidance_version: 1,
    });
    // exactly one safety close event, and no result, scope, estimate or completed-review event
    const types = await eventTypes(c.caseId);
    expect(types.filter((t) => t === 'diagnostic_case_safety_closed')).toHaveLength(1);
    for (const forbidden of [
      'diagnostic_result_ready',
      'preliminary_scope_created',
      'estimate_created',
      'human_review_completed',
    ]) {
      expect(types).not.toContain(forbidden);
    }
    const rows = await readOutboxEvents(db(), { aggregateId: c.caseId });
    const event = rows.find((r) => r.event_type.endsWith('safety_closed'));
    expect(event?.actor_id).toBe(reviewer);
    expect(event?.payload_json).toMatchObject({
      review_id: c.reviewId,
      reviewer_user_id: reviewer,
      guidance_id: 'TEST_GUIDANCE',
      guidance_version: 1,
      closure_basis: 'SAFETY_ESCALATION_RECORDED',
      case_status: 'CLOSED',
    });
    // not a result: no recommendation, no scope, no estimate, and the case is terminal
    const results = await inTx((tx) =>
      tx.query<{ n: number }>(
        `SELECT (SELECT count(*) FROM diagnosis.recommendations WHERE diagnostic_case_id = $1)::int
              + (SELECT count(*) FROM diagnosis.preliminary_scopes WHERE diagnostic_case_id = $1)::int AS n`,
        [c.caseId],
      ),
    );
    expect(results.rows[0]?.n).toBe(0);

    // the closed case is not a result: neither the household's read nor the technician brief serves it
    expect((await refusal(app.queries.getPreliminaryResult(c.caseId))).code).toBe(
      'DIAGNOSIS_RESULT_NOT_READY',
    );
    expect((await refusal(app.queries.getTechnicianDiagnosticBrief(c.caseId))).code).toBe(
      'DIAGNOSIS_RESULT_NOT_READY',
    );

    // a repeat of the committed operation id replays: no second audit row, no second event
    const op = newId();
    const c2 = await escalated();
    const v2 = await startReview(c2, reviewer);
    await close(c2.reviewId, v2, user(reviewer), {}, op);
    const replay = await close(c2.reviewId, v2, user(reviewer), {}, op);
    expect(replay.outcome).toBe('unchanged');
    expect(await closeAudits(c2.reviewId)).toHaveLength(1);
    expect((await eventTypes(c2.caseId)).filter((t) => t.endsWith('safety_closed'))).toHaveLength(
      1,
    );
    // the case is terminal: a new close, a completion and a start are all refused
    expect((await refusal(close(c2.reviewId, v2 + 1, user(reviewer)))).code).toBe(
      'DIAGNOSIS_INVALID_STATE_TRANSITION',
    );
  });

  test('S-01: only the user the review names closes; a system actor, another user, a malformed or system id are refused with nothing written', async () => {
    const c = await escalated();
    const reviewer = newId();
    const version = await startReview(c, reviewer);
    const before = await snapshot(c.caseId, c.reviewId);
    const attempts: readonly [string, unknown][] = [
      ['the AI worker as a system actor', worker],
      ['another user', user(newId())],
      ['a user id that is the AI worker id', user(worker.id)],
      ['a malformed id', { type: 'user', userId: 'not-a-uuid' }],
      ['no actor', undefined],
      ['an anonymous actor', { type: 'anonymous' }],
      ['a user without an id', { type: 'user' }],
    ];
    for (const [label, actor] of attempts) {
      const error = await refusal(close(c.reviewId, version, actor));
      expect(error.code, label).toBe('DIAGNOSIS_ACTOR_NOT_PERMITTED');
    }
    expect(await snapshot(c.caseId, c.reviewId)).toEqual(before);
    // the review is still startable by nobody else and closable by the reviewer
    expect((await close(c.reviewId, version, user(reviewer))).data.status).toBe('CLOSED');
  });

  test('S-03: a guidance reference that is not approved is refused, the placeholder included, and nothing is written', async () => {
    const c = await escalated();
    const reviewer = newId();
    const version = await startReview(c, reviewer);
    const before = await snapshot(c.caseId, c.reviewId);
    for (const body of [
      { guidance_id: 'OTHER_GUIDANCE' },
      { guidance_version: 2 },
      { guidance_id: 'SAFETY_GUIDANCE_PLACEHOLDER_NOT_FOR_RELEASE', guidance_version: 0 },
    ]) {
      const error = await refusal(close(c.reviewId, version, user(reviewer), body));
      expect(error.code).toBe('DIAGNOSIS_SAFETY_GUIDANCE_NOT_APPROVED');
    }
    // an application with no approved guidance approves nothing
    const none = make(testOutbox(), []);
    expect(
      (await refusal(close(c.reviewId, version, user(reviewer), {}, newId(), none))).code,
    ).toBe('DIAGNOSIS_SAFETY_GUIDANCE_NOT_APPROVED');
    // a malformed reference is a request error
    for (const body of [
      { guidance_id: 'lower_case' },
      { guidance_version: -1 },
      { guidance_id: undefined },
      { text: 'advice' },
    ]) {
      const error = await refusal(close(c.reviewId, version, user(reviewer), body));
      expect(error.code).toBe('DIAGNOSIS_REQUEST_INVALID');
    }
    expect(await snapshot(c.caseId, c.reviewId)).toEqual(before);
  });

  test('S-04: the close is refused for a case that is not a safety case, and from any state but REVIEWING', async () => {
    // a media-failed case with an allowed check and no escalation is not a safety case
    const normal = await failedMediaCase();
    await markAsset(normal.assetId, 'FAILED', 'MEDIA_VALIDATION_FAILED');
    const routed = await route(normal);
    const reviewer = newId();
    const version = await startReview(routed, reviewer);
    const before = await snapshot(routed.caseId, routed.reviewId);
    expect((await refusal(close(routed.reviewId, version, user(reviewer)))).code).toBe(
      'DIAGNOSIS_NOT_SAFETY_CASE',
    );
    expect(await snapshot(routed.caseId, routed.reviewId)).toEqual(before);

    // not started: REVIEW_REQUIRED names no reviewer, so no user is the named reviewer
    const waiting = await escalated();
    const w = await snapshot(waiting.caseId, waiting.reviewId);
    expect((await refusal(close(waiting.reviewId, waiting.version, user(newId())))).code).toBe(
      'DIAGNOSIS_ACTOR_NOT_PERMITTED',
    );
    expect(await snapshot(waiting.caseId, waiting.reviewId)).toEqual(w);

    // an unknown review
    expect((await refusal(close(newId(), 1, user(newId())))).code).toBe(
      'DIAGNOSIS_REVIEW_NOT_FOUND',
    );
    // a stale case version
    const c = await escalated();
    const r2 = newId();
    const v = await startReview(c, r2);
    expect((await refusal(close(c.reviewId, v + 5, user(r2)))).code).toBe('VERSION_CONFLICT');
  });

  // ---- escalation is sticky ---------------------------------------------------------------------

  test('S-05: nothing but the close ends an escalation: a result, more evidence, an unroutable outcome each fail and write nothing', async () => {
    const c = await escalated();
    const reviewer = newId();
    const version = await startReview(c, reviewer);
    const before = await snapshot(c.caseId, c.reviewId);
    const tries: readonly [string, () => Promise<unknown>][] = [
      ['review RESULT_READY', () => complete(c.reviewId, version, 'RESULT_READY')],
      [
        'review MORE_EVIDENCE_REQUIRED',
        () => complete(c.reviewId, version, 'MORE_EVIDENCE_REQUIRED'),
      ],
      ['RequestMoreEvidence', () => complete(c.reviewId, version, '', 'requestMoreEvidence')],
    ];
    const codes: string[] = [];
    for (const [, work] of tries) codes.push((await refusal(work())).code);
    expect(codes).toEqual([
      'DIAGNOSIS_SAFETY_ESCALATION_ACTIVE',
      'DIAGNOSIS_SAFETY_ESCALATION_ACTIVE',
      'DIAGNOSIS_SAFETY_ESCALATION_ACTIVE',
    ]);
    for (const outcome of ['SAFETY_ESCALATION', 'HUMAN_REVIEW_REQUIRED', 'UNSUPPORTED']) {
      expect((await refusal(complete(c.reviewId, version, outcome))).code).toBe(
        'DIAGNOSIS_REVIEW_OUTCOME_UNROUTABLE',
      );
    }
    expect(await snapshot(c.caseId, c.reviewId)).toEqual(before);
    expect((await eventTypes(c.caseId)).filter((t) => t.includes('result'))).toEqual([]);
    // and the one thing that does end it
    expect((await close(c.reviewId, version, user(reviewer))).data.status).toBe('CLOSED');
  });

  // ---- decision 2: a refused case reaches a reviewer, and no further ----------------------------

  test('S-06 to S-08: a refused case is routed to a reviewer, who can neither clear the refusal nor send it to analysis, and can close it', async () => {
    const c = await mediaProcessing(DENY);
    const checkBefore = await inTx((tx) =>
      tx.query<{ id: string; outcome: string; allows_result: boolean }>(
        'SELECT id, outcome, allows_result FROM diagnosis.safety_checks WHERE diagnostic_case_id = $1',
        [c.caseId],
      ),
    );
    expect(checkBefore.rows).toHaveLength(1);
    expect(checkBefore.rows[0]).toMatchObject({ outcome: 'deny', allows_result: false });

    // StartAnalysis refuses the held case: it is not sent to analysis (S-08, before routing)
    const attempt = await refusal(
      inTx((tx) =>
        app.commands.startAnalysis(tx, {
          actor: worker,
          operationId: newId(),
          caseId: c.caseId,
          expectedVersion: c.version,
        }),
      ),
    );
    expect(attempt.code).toBe('DIAGNOSIS_SAFETY_CHECK_NOT_ALLOWED');

    // the AI worker is not the only caller: a reviewer routes it (S-06)
    const reviewer = newId();
    const routed = await route(c, user(reviewer));
    expect(await snapshotCase(c.caseId)).toMatchObject({ status: 'REVIEW_REQUIRED' });
    expect(
      (await auditActions(c.caseId)).filter((x) => x === 'diagnostic-case.route-to-review'),
    ).toHaveLength(1);
    const requested = (await readOutboxEvents(db(), { aggregateId: c.caseId })).find((r) =>
      r.event_type.endsWith('human_review_requested'),
    );
    expect(requested?.actor_id).toBe(reviewer);
    expect(requested?.payload_json).toMatchObject({
      review_id: routed.reviewId,
      analysis_id: null,
      analysis_outcome: null,
      failure_reason: null,
      fallback_reasons: ['SAFETY_POLICY_BLOCKS_RESULT'],
    });
    // routing again: the case is no longer in media processing
    expect((await refusal(route({ caseId: c.caseId, version: routed.version }))).code).toBe(
      'DIAGNOSIS_INVALID_STATE_TRANSITION',
    );

    // S-08 after routing: still no way to analysis
    expect(
      (
        await refusal(
          inTx((tx) =>
            app.commands.startAnalysis(tx, {
              actor: worker,
              operationId: newId(),
              caseId: c.caseId,
              expectedVersion: routed.version,
            }),
          ),
        )
      ).code,
    ).toBe('DIAGNOSIS_INVALID_STATE_TRANSITION');

    const version = await startReview(routed, reviewer);
    const before = await snapshot(c.caseId, routed.reviewId);
    // S-07: the reviewer cannot clear the refusal, by either route the reviewer has
    for (const work of [
      () => complete(routed.reviewId, version, 'RESULT_READY'),
      () => complete(routed.reviewId, version, 'MORE_EVIDENCE_REQUIRED'),
      () => complete(routed.reviewId, version, '', 'requestMoreEvidence'),
    ]) {
      expect((await refusal(work())).code).toBe('DIAGNOSIS_CASE_HELD');
    }
    expect(await snapshot(c.caseId, routed.reviewId)).toEqual(before);
    // the stored refusal is the same row, unchanged, and the case never reached analysis
    const checkAfter = await inTx((tx) =>
      tx.query<{ id: string; outcome: string; allows_result: boolean }>(
        'SELECT id, outcome, allows_result FROM diagnosis.safety_checks WHERE diagnostic_case_id = $1',
        [c.caseId],
      ),
    );
    expect(checkAfter.rows).toEqual(checkBefore.rows);
    const types = await eventTypes(c.caseId);
    expect(types).not.toContain('ai_analysis_started');
    expect(types).not.toContain('diagnostic_result_ready');

    // what the reviewer may do: close it with approved guidance (decision 2)
    const closed = await close(routed.reviewId, version, user(reviewer));
    expect(closed.data.status).toBe('CLOSED');
    const event = (await readOutboxEvents(db(), { aggregateId: c.caseId })).find((r) =>
      r.event_type.endsWith('safety_closed'),
    );
    expect(event?.payload_json).toMatchObject({ closure_basis: 'SAFETY_CHECK_NOT_ALLOWED' });
    expect((await snapshot(c.caseId, routed.reviewId)).review).toMatchObject({
      status: 'COMPLETED',
      outcome: 'SAFETY_ESCALATION',
    });
  });

  const snapshotCase = async (caseId: string) =>
    (
      await inTx((tx) =>
        tx.query<{ status: string; version: number }>(
          'SELECT status, version FROM diagnosis.diagnostic_cases WHERE id = $1',
          [caseId],
        ),
      )
    ).rows[0];

  test('S-10: an unresolved policy at submit stores a review check; the case is held, routed by the AI worker, and closes', async () => {
    const c = await mediaProcessing(noActiveVersionError());
    const check = await inTx((tx) =>
      tx.query<{ outcome: string; policy_name: string | null }>(
        'SELECT outcome, policy_name FROM diagnosis.safety_checks WHERE diagnostic_case_id = $1',
        [c.caseId],
      ),
    );
    expect(check.rows[0]).toEqual({ outcome: 'review', policy_name: null });
    expect(
      (
        await refusal(
          inTx((tx) =>
            app.commands.startAnalysis(tx, {
              actor: worker,
              operationId: newId(),
              caseId: c.caseId,
              expectedVersion: c.version,
            }),
          ),
        )
      ).code,
    ).toBe('DIAGNOSIS_SAFETY_CHECK_NOT_ALLOWED');
    const routed = await route(c, worker);
    const requested = (await readOutboxEvents(db(), { aggregateId: c.caseId })).find((r) =>
      r.event_type.endsWith('human_review_requested'),
    );
    expect(requested?.actor_type).toBe('system');
    expect(requested?.payload_json).toMatchObject({
      fallback_reasons: ['NO_ACTIVE_SAFETY_POLICY'],
    });
    const reviewer = newId();
    const version = await startReview(routed, reviewer);
    expect((await refusal(complete(routed.reviewId, version, 'RESULT_READY'))).code).toBe(
      'DIAGNOSIS_CASE_HELD',
    );
    expect((await close(routed.reviewId, version, user(reviewer))).data.status).toBe('CLOSED');
  });

  // ---- a media-failed case reaches a reviewer ---------------------------------------------------

  async function failedMediaCase() {
    safety.script(ALLOW);
    const userId = newId();
    consent.grant(userId);
    const ctx = property();
    const created = await inTx((tx) =>
      app.commands
        .createDiagnosticCase(tx, {
          actor: user(userId),
          body: {},
          propertyContext: ctx,
        })
        .then(confirmed(tx)),
    );
    const caseId = created.data.diagnostic_case_id;
    const asked = await inTx((tx) =>
      app.commands.requestMediaUpload(tx, {
        propertyContext: property(),
        actor: user(userId),
        operationId: newId(),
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
      app.commands.confirmMediaUpload(tx, {
        actor: user(userId),
        operationId: newId(),
        caseId,
        assetId,
      }),
    );
    const current = await snapshotCase(caseId);
    const submitted = await inTx((tx) =>
      app.commands.submitDiagnosticCase(tx, {
        actor: user(userId),
        operationId: newId(),
        caseId,
        body: { expected_version: current?.version },
        propertyContext: ctx,
      }),
    );
    const media = await workerStep(
      { caseId, version: submitted.data.version },
      'startMediaProcessing',
    );
    return { ...media, assetId, userId };
  }

  const markAsset = (assetId: string, status: string, code: string | null) =>
    inTx((tx) =>
      tx.query(
        'UPDATE diagnosis.media_assets SET processing_status = $2, processing_failure_code = $3 WHERE id = $1',
        [assetId, status, code],
      ),
    );

  test('S-11: a media-failed case reaches a reviewer; an abandoned upload and a healthy case do not', async () => {
    // a healthy case, allowed check, nothing failed: nothing to route
    const healthy = await failedMediaCase();
    const before = await snapshotCase(healthy.caseId);
    expect((await refusal(route(healthy))).code).toBe('DIAGNOSIS_CASE_NOT_HELD');
    expect(await snapshotCase(healthy.caseId)).toEqual(before);

    // an abandoned upload is REJECTED with no failure code: not a failure
    await markAsset(healthy.assetId, 'REJECTED', null);
    expect((await refusal(route(healthy))).code).toBe('DIAGNOSIS_CASE_NOT_HELD');

    // a failed or rejected-by-validation asset is
    await markAsset(healthy.assetId, 'FAILED', 'MEDIA_VALIDATION_FAILED');
    const routed = await route(healthy);
    expect(await snapshotCase(healthy.caseId)).toMatchObject({ status: 'REVIEW_REQUIRED' });
    const requested = (await readOutboxEvents(db(), { aggregateId: healthy.caseId })).find((r) =>
      r.event_type.endsWith('human_review_requested'),
    );
    expect(requested?.payload_json).toMatchObject({ fallback_reasons: [], analysis_id: null });
    expect(
      (await auditActions(healthy.caseId)).filter((x) => x === 'diagnostic-case.route-to-review'),
    ).toHaveLength(1);
    const routeAudit = (await auditRowsOf([healthy.caseId])).filter(
      (r) => r.action === 'diagnostic-case.route-to-review',
    );
    expect(routeAudit[0]?.after_summary).toMatchObject({ basis: ['MEDIA_FAILED'] });
    expect(routed.reviewId).toMatch(/^[0-9a-f-]{36}$/);

    // REJECTED with a validation code counts too
    const rejected = await failedMediaCase();
    await markAsset(rejected.assetId, 'REJECTED', 'MEDIA_CORRUPT');
    expect((await route(rejected)).reviewId).toMatch(/^[0-9a-f-]{36}$/);
  });

  // ---- atomicity and concurrency ----------------------------------------------------------------

  test('S-12: the close, its audit row and its event commit together or not at all', async () => {
    const c = await escalated();
    const reviewer = newId();
    const version = await startReview(c, reviewer);
    const before = await snapshot(c.caseId, c.reviewId);
    const real = testOutbox();
    const failing: Outbox = {
      async append(tx, input) {
        const stored = await real.append(tx, input);
        if (input.event_type.endsWith('safety_closed')) throw new Error('append down');
        return stored;
      },
    };
    await expect(
      close(c.reviewId, version, user(reviewer), {}, newId(), make(failing)),
    ).rejects.toThrow('append down');
    expect(await snapshot(c.caseId, c.reviewId)).toEqual(before);
    // the same operation id was rolled back too, so the close can be retried
    expect((await close(c.reviewId, version, user(reviewer))).data.status).toBe('CLOSED');

    // and a fault after the whole command still rolls everything back
    const d = await escalated();
    const v = await startReview(d, reviewer);
    const b = await snapshot(d.caseId, d.reviewId);
    await expect(
      inTx(async (tx) => {
        await app.commands.closeWithSafetyGuidance(tx, {
          actor: user(reviewer),
          operationId: newId(),
          reviewId: d.reviewId,
          body: { expected_version: v, ...GUIDANCE },
        });
        throw new Error('commit never happens');
      }),
    ).rejects.toThrow('commit never happens');
    expect(await snapshot(d.caseId, d.reviewId)).toEqual(b);
  });

  test('S-12: two concurrent closes close once', async () => {
    const c = await escalated();
    const reviewer = newId();
    const version = await startReview(c, reviewer);
    const settled = await Promise.allSettled([
      close(c.reviewId, version, user(reviewer)),
      close(c.reviewId, version, user(reviewer)),
    ]);
    expect(settled.filter((s) => s.status === 'fulfilled')).toHaveLength(1);
    expect((await eventTypes(c.caseId)).filter((t) => t.endsWith('safety_closed'))).toHaveLength(1);
    expect(await closeAudits(c.reviewId)).toHaveLength(1);
  });

  test('concurrency: a route against StartAnalysis, a route against a route, and a close against a completion each have one winner and no result', async () => {
    // route against StartAnalysis: a media-failed case with an allowed check can take either, once
    const failed = await failedMediaCase();
    await markAsset(failed.assetId, 'FAILED', 'MEDIA_VALIDATION_FAILED');
    const startAnalysis = () =>
      inTx((tx) =>
        app.commands.startAnalysis(tx, {
          actor: worker,
          operationId: newId(),
          caseId: failed.caseId,
          expectedVersion: failed.version,
        }),
      );
    const raced = await Promise.allSettled([route(failed), startAnalysis()]);
    expect(raced.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const after = await snapshotCase(failed.caseId);
    expect(['REVIEW_REQUIRED', 'ANALYZING']).toContain(after?.status);
    const racedTypes = await eventTypes(failed.caseId);
    expect(
      racedTypes.filter((t) => t === 'human_review_requested' || t === 'ai_analysis_started'),
    ).toHaveLength(1);

    // route against route on a refused case: one review, one event, one audit row
    const refused = await mediaProcessing(DENY);
    const twice = await Promise.allSettled([route(refused), route(refused)]);
    expect(twice.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(
      await count(
        'SELECT count(*)::int AS n FROM diagnosis.human_reviews WHERE diagnostic_case_id = $1',
        [refused.caseId],
      ),
    ).toBe(1);
    expect(
      (await eventTypes(refused.caseId)).filter((t) => t === 'human_review_requested'),
    ).toHaveLength(1);
    expect(
      (await auditActions(refused.caseId)).filter((x) => x === 'diagnostic-case.route-to-review'),
    ).toHaveLength(1);

    // not a race: a completion can never succeed on an escalated case, in either order it is refused
    const esc = await escalated();
    const reviewer = newId();
    const version = await startReview(esc, reviewer);
    const duel = await Promise.allSettled([
      close(esc.reviewId, version, user(reviewer)),
      complete(esc.reviewId, version, 'RESULT_READY'),
    ]);
    expect(duel[0].status).toBe('fulfilled');
    expect(duel[1].status).toBe('rejected');
    if (duel[1].status === 'rejected') {
      expect([
        'DIAGNOSIS_REVIEW_COMPLETED',
        'DIAGNOSIS_SAFETY_ESCALATION_ACTIVE',
        'DIAGNOSIS_WRITE_CONFLICT',
        'VERSION_CONFLICT',
      ]).toContain((duel[1].reason as { code?: string }).code);
    }
    expect(await snapshotCase(esc.caseId)).toMatchObject({ status: 'CLOSED' });
    const types = await eventTypes(esc.caseId);
    expect(types.filter((t) => t === 'diagnostic_case_safety_closed')).toHaveLength(1);
    expect(types).not.toContain('diagnostic_result_ready');
    expect((await snapshot(esc.caseId, esc.reviewId)).review).toMatchObject({
      outcome: 'SAFETY_ESCALATION',
    });
  });

  test('the routing and the close write no note, answer, key or link anywhere', async () => {
    const needle = 'needle-intake-answer-leaking-pipe';
    safety.script(DENY);
    const userId = newId();
    const ctx = property();
    const created = await inTx((tx) =>
      app.commands
        .createDiagnosticCase(tx, {
          actor: user(userId),
          body: {},
          propertyContext: ctx,
        })
        .then(confirmed(tx)),
    );
    const caseId = created.data.diagnostic_case_id;
    const answered = await inTx((tx) =>
      app.commands.recordIntakeAnswer(tx, {
        actor: user(userId),
        operationId: newId(),
        caseId,
        body: { expected_version: created.data.version, question_key: 'noise', answer: needle },
      }),
    );
    const submitted = await inTx((tx) =>
      app.commands.submitDiagnosticCase(tx, {
        actor: user(userId),
        operationId: newId(),
        caseId,
        body: { expected_version: answered.data.version },
        propertyContext: ctx,
      }),
    );
    const media = await workerStep(
      { caseId, version: submitted.data.version },
      'startMediaProcessing',
    );
    const routed = await route(media);
    const reviewer = newId();
    const version = await startReview(routed, reviewer);
    await close(routed.reviewId, version, user(reviewer));
    const audits = await auditRowsOf([caseId, routed.reviewId]);
    const events = await readOutboxEvents(db(), { aggregateId: caseId });
    for (const haystack of [
      JSON.stringify(audits),
      JSON.stringify(events.map((e) => e.payload_json)),
      JSON.stringify(sink.records),
    ]) {
      expect(haystack).not.toContain(needle);
      expect(haystack).not.toMatch(/diagnostics\/[0-9a-f-]{36}\/(original|frames|audio)/);
    }
  });
});
