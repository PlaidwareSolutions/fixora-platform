import { randomUUID } from 'node:crypto';

import { recordAuditEvent } from '@fixora/platform-audit';
import { type AuditEventRow, readAuditEvents } from '@fixora/platform-audit/testing';
import type { Database, Transaction } from '@fixora/platform-database';
import * as testing from '@fixora/platform-database/testing';
import { AppError, isAppError } from '@fixora/platform-errors';
import { systemActorId } from '@fixora/platform-events';
import {
  createLogger,
  createMemorySink,
  createTelemetry,
  runWithContext,
} from '@fixora/platform-observability';
import { createMemoryExporter } from '@fixora/platform-observability/testing';
import { POLICY_UNRESOLVED, noActiveVersionError } from '@fixora/platform-policy';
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
  createDiagnosisBookingReader,
  createStaticTradeCatalog,
} from '../../contracts/application.js';
import {
  type TestHandle,
  closeTestDatabase,
  newId,
  openTestDatabase,
  registerVersions,
  testOutbox,
} from '../../infrastructure/repositories/diagnosis.test-support.js';
import { placeholderCaptureWording } from '../../domain/value-objects/capture-requirements.js';
import { placeholderResultWording } from '../../domain/value-objects/result-wording.js';
import { placeholderStatusWording } from '../../domain/value-objects/status-wording.js';
import { placeholderIntakeQuestionSet } from '../../domain/value-objects/intake-questions.js';
import { confirmed } from './safety-answers.test-support.js';

/**
 * FIX-DIAG-007 (amendments A-20 to A-22; founder decision of round 4, decision 2), on a real
 * PostgreSQL through the commands: a case with no active safety policy is held for a person, whose
 * named reviewer concludes it with a result they write; a real deny, a policy-named non-allow and an
 * escalation stay refused; the held-case list and the orchestration plan read what they claim. Every
 * refusal is followed by a check that nothing was written. The recommendation codes are test codes;
 * no wording, hazard or threshold exists here.
 */
const LIMITS: MediaLimits = {
  allowedContentTypes: ['video/mp4', 'audio/mp4'],
  maxSizeBytes: 1_000_000,
  maxAssetsPerCase: 3,
  maxDurationSeconds: null,
};
const worker = { type: 'system', id: systemActorId(AI_WORKER_KEY) } as const;
const NO_POLICY = noActiveVersionError();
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
const POLICY_REVIEW = {
  policyName: 'diagnosis.safety-check',
  policyVersion: 'v3',
  outcome: 'review',
  reasonCodes: ['HUMAN_REVIEW_REQUIRED_BY_VERSION'],
} as const;
const idAt = (ids: readonly string[], index: number): string => {
  const id = ids[index];
  if (id === undefined) throw new Error('no such asset');
  return id;
};
const property = (): PropertyContext => ({
  propertyId: newId(),
  householdId: newId(),
  version: 3,
  scope: { geography: {} },
  archived: false,
  hasEquipment: () => Promise.resolve(true),
});

describe('FIX-DIAG-007: a case held for a person, concluded by its named reviewer', () => {
  let handle: TestHandle | undefined;
  let app!: DiagnosisApplication;
  const consent = createStaticMediaConsent();
  const safety = createStaticSafetyPolicy();
  // FIX-DIAG-010: Supply's trades as the port answers them (the pilot list of founder round 20)
  const trades = createStaticTradeCatalog(['ELECTRICAL', 'HVAC', 'PLUMBING']);
  const store = createMemoryObjectStore();
  const identity = {
    service_name: 'fixora-api',
    service_version: 'test',
    environment: 'development',
  } as const;
  const logger = createLogger({ identity, sink: createMemorySink(), level: 'debug' });
  const telemetry = createTelemetry({ identity, exporter: createMemoryExporter() });
  const auditActors = new Set<string>();
  const db = (): Database => {
    if (handle === undefined) throw new Error('database not initialised');
    return handle.database;
  };
  const inTx = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
    runWithContext({ correlation_id: randomUUID(), request_id: randomUUID() }, () =>
      db().transaction(work),
    );
  const user = (id: string) => ({ type: 'user', userId: id }) as const;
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
    app = createDiagnosisApplication({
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
      tradeCatalog: trades,
      objectStore: store,
      audit: (tx, input) => {
        auditActors.add(input.actor.id);
        return recordAuditEvent(tx, input);
      },
    });
  });
  afterAll(async () => {
    await closeTestDatabase(handle);
  });

  // ---- fixtures -------------------------------------------------------------------------------

  /** A case submitted under `policy`, with `assets` verified uploads, moved to MEDIA_PROCESSING. */
  async function mediaProcessing(
    policy: Parameters<typeof safety.script>[0] | Error = NO_POLICY,
    assets = 0,
  ) {
    safety.script(policy);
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
    const assetIds: string[] = [];
    for (let i = 0; i < assets; i += 1) {
      const asked = await inTx((tx) =>
        app.commands.requestMediaUpload(tx, {
          propertyContext: ctx,
          actor: user(userId),
          operationId: newId(),
          caseId,
          body: { content_type: 'video/mp4', size_bytes: 500, purpose: 'diagnostic_original' },
        }),
      );
      store.put(`diagnostics/${caseId}/original/${asked.data.asset_id}`, {
        contentType: 'video/mp4',
        sizeBytes: 500,
      });
      await inTx((tx) =>
        app.commands.confirmMediaUpload(tx, {
          actor: user(userId),
          operationId: newId(),
          caseId,
          assetId: asked.data.asset_id,
        }),
      );
      assetIds.push(asked.data.asset_id);
    }
    const current = await caseRow(caseId);
    const submitted = await inTx((tx) =>
      app.commands.submitDiagnosticCase(tx, {
        actor: user(userId),
        operationId: newId(),
        caseId,
        body: { expected_version: current.version },
        propertyContext: ctx,
      }),
    );
    const started = await inTx((tx) =>
      app.commands.startMediaProcessing(tx, {
        actor: worker,
        operationId: newId(),
        caseId,
        expectedVersion: submitted.data.version,
      }),
    );
    return { userId, caseId, assetIds, ctx, version: started.data.version };
  }

  const caseRow = async (caseId: string) =>
    (
      await inTx((tx) =>
        tx.query<{ status: string; version: number }>(
          'SELECT status, version FROM diagnosis.diagnostic_cases WHERE id = $1',
          [caseId],
        ),
      )
    ).rows[0] ?? { status: 'MISSING', version: 0 };

  async function route(c: { caseId: string; version: number }) {
    const out = await inTx((tx) =>
      app.commands.routeHeldCaseToReview(tx, {
        actor: worker,
        operationId: newId(),
        caseId: c.caseId,
        body: { expected_version: c.version },
      }),
    );
    return { ...c, version: out.data.version, reviewId: String(out.data.review_id) };
  }

  async function startReview(c: { reviewId: string; version: number }, reviewerId: string) {
    const out = await inTx((tx) =>
      app.commands.startHumanReview(tx, {
        actor: user(reviewerId),
        operationId: newId(),
        reviewId: c.reviewId,
        body: { expected_version: c.version },
      }),
    );
    return out.data.case_version;
  }

  /** A routed case with its review started by `reviewer`; the version to conclude at. */
  async function inReview(
    policy?: Parameters<typeof mediaProcessing>[0],
    assets = 1,
    processed = true,
  ) {
    const reviewer = newId();
    const started = await mediaProcessing(policy, assets);
    if (processed && assets > 0) {
      // what the media pipeline leaves: the uploads are final (the floor of A-27 needs one)
      await inTx((tx) =>
        tx.query(
          "UPDATE diagnosis.media_assets SET processing_status = 'PROCESSED' WHERE id = ANY($1::uuid[])",
          [started.assetIds],
        ),
      );
    }
    const routed = {
      ...(await route(started)),
      userId: started.userId,
      ctx: started.ctx,
      assetIds: started.assetIds,
    };
    const version = await startReview(routed, reviewer);
    return { ...routed, reviewer, version };
  }

  /** A case with an allow check whose AI analysis answered `outcome`, its review started. */
  async function afterAnalysis(outcome: 'SAFETY_ESCALATION' | 'HUMAN_REVIEW_REQUIRED') {
    const versions = await inTx((tx) => registerVersions(tx));
    const c = await mediaProcessing(ALLOW);
    const started = await inTx((tx) =>
      app.commands.startAnalysis(tx, {
        actor: worker,
        operationId: newId(),
        caseId: c.caseId,
        expectedVersion: c.version,
      }),
    );
    const recorded = await inTx((tx) =>
      app.commands.recordAIAnalysis(tx, {
        actor: worker,
        operationId: newId(),
        caseId: c.caseId,
        expectedVersion: started.data.version,
        analysis: {
          kind: 'output',
          output: {
            outcome,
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
    const reviewer = newId();
    const reviewId = String(recorded.data.review_id);
    const version = await startReview({ reviewId, version: recorded.data.version }, reviewer);
    return { caseId: c.caseId, reviewId, reviewer, version };
  }

  const conclude = (
    reviewId: string,
    version: number,
    actor: unknown,
    body: Record<string, unknown> = {},
    operationId = newId(),
  ) =>
    inTx((tx) =>
      app.commands.concludeHeldCaseWithResult(tx, {
        actor: actor as ReturnType<typeof user>,
        operationId,
        reviewId,
        body: { expected_version: version, recommendation_code: 'TEST_RECOMMENDATION', ...body },
      }),
    );

  const count = async (sql: string, params: unknown[]): Promise<number> =>
    (await inTx((tx) => tx.query<{ n: number }>(sql, params as never[]))).rows[0]?.n ?? -1;
  const eventTypes = async (caseId: string): Promise<string[]> =>
    (await readOutboxEvents(db(), { aggregateId: caseId })).map((r: OutboxEventRow) =>
      r.event_type.replace('fixora.diagnosis_ai.', ''),
    );
  const auditRowsOf = async (resourceIds: readonly string[]): Promise<readonly AuditEventRow[]> =>
    (await Promise.all([...auditActors].map((actorId) => readAuditEvents(db(), { actorId }))))
      .flat()
      .filter((row) => row.resource_id !== null && resourceIds.includes(row.resource_id))
      .sort((a, b) => a.occurred_at.getTime() - b.occurred_at.getTime());

  /** Everything a refusal must leave as it was. */
  async function snapshot(caseId: string, reviewId: string) {
    const rows = await inTx(async (tx) => {
      const review = await tx.query<Record<string, unknown>>(
        'SELECT status, outcome, reviewer_user_id, version FROM diagnosis.human_reviews WHERE id = $1',
        [reviewId],
      );
      const checks = await tx.query<Record<string, unknown>>(
        'SELECT id, outcome, allows_result FROM diagnosis.safety_checks WHERE diagnostic_case_id = $1 ORDER BY evaluated_at, id',
        [caseId],
      );
      return { review: review.rows[0], checks: checks.rows };
    });
    return {
      case: await caseRow(caseId),
      ...rows,
      recommendations: await count(
        'SELECT count(*)::int AS n FROM diagnosis.recommendations WHERE diagnostic_case_id = $1',
        [caseId],
      ),
      scopes: await count(
        'SELECT count(*)::int AS n FROM diagnosis.preliminary_scopes WHERE diagnostic_case_id = $1',
        [caseId],
      ),
      analyses: await count(
        'SELECT count(*)::int AS n FROM diagnosis.ai_analyses WHERE diagnostic_case_id = $1',
        [caseId],
      ),
      audits: (await auditRowsOf([caseId, reviewId])).length,
      events: (await readOutboxEvents(db(), { aggregateId: caseId })).length,
    };
  }

  // ---- AC-07: the result --------------------------------------------------------------------

  test('R-01: a case with no active policy is concluded by its named reviewer with a result they write', async () => {
    const c = await inReview(NO_POLICY);
    const before = await snapshot(c.caseId, c.reviewId);
    expect(before.case.status).toBe('REVIEWING');
    expect(before.checks).toHaveLength(1);
    expect(before.checks[0]).toMatchObject({ outcome: 'review', allows_result: false });

    const out = await conclude(c.reviewId, c.version, user(c.reviewer), {
      recommendation_code: 'TEST_BLOWER_MOTOR',
      scope_content: { summary: 'inspect the blower assembly', checked: true },
      notes: 'reviewer private note',
    });
    expect(out.data).toMatchObject({
      diagnostic_case_id: c.caseId,
      status: 'CUSTOMER_DECISION',
      review_id: c.reviewId,
    });

    // the household reads it: labelled preliminary, written by a person, no figure, not confirmed
    const result = await app.queries.getPreliminaryResult(c.caseId);
    expect(result).toMatchObject({
      label: 'PRELIMINARY',
      technician_confirmed: false,
      status: 'CUSTOMER_DECISION',
      recommendations: [
        {
          recommendation_code: 'TEST_BLOWER_MOTOR',
          source_type: 'HUMAN_REVIEWED',
          confidence: null,
        },
      ],
      scope: {
        scope_version: 1,
        content: { summary: 'inspect the blower assembly', checked: true },
      },
    });

    const after = await snapshot(c.caseId, c.reviewId);
    expect(after.review).toMatchObject({
      status: 'COMPLETED',
      outcome: 'RESULT_READY',
      reviewer_user_id: c.reviewer,
    });
    // no check was stored or changed, and the AI never analysed the case
    expect(after.checks).toEqual(before.checks);
    expect(after.analyses).toBe(0);
    expect(after.recommendations).toBe(1);
    expect(after.scopes).toBe(1);

    // one audit row, by the reviewer, identifiers only: no code, no scope, no note
    const audit = (await auditRowsOf([c.reviewId])).filter(
      (r) => r.action === 'diagnostic-review.conclude-with-result',
    );
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ actor_id: c.reviewer, actor_type: 'user' });
    const summary = audit[0]?.after_summary as Record<string, unknown>;
    expect(Object.keys(summary).sort()).toEqual([
      'case_status',
      'outcome',
      'recommendation_id',
      'scope_version',
      'trade_code',
    ]);
    expect(summary).toMatchObject({
      case_status: 'CUSTOMER_DECISION',
      outcome: 'RESULT_READY',
      scope_version: 1,
    });
    expect(JSON.stringify(audit)).not.toContain('TEST_BLOWER_MOTOR');
    expect(JSON.stringify(audit)).not.toContain('reviewer private note');
    expect(JSON.stringify(audit)).not.toContain('blower');

    // the events, in order, none with the code, the scope or the note
    const types = await eventTypes(c.caseId);
    // stored in one transaction, so their order in the table is not defined: each exactly once
    for (const type of [
      'human_review_completed',
      'diagnostic_result_ready',
      'preliminary_scope_created',
    ]) {
      expect(
        types.filter((t) => t === type),
        type,
      ).toHaveLength(1);
    }
    const rows = await readOutboxEvents(db(), { aggregateId: c.caseId });
    const completed = rows.find((r) => r.event_type.endsWith('human_review_completed'));
    expect(completed?.payload_json).toMatchObject({
      outcome: 'RESULT_READY',
      case_status: 'PRELIMINARY_RESULT_READY',
      reviewer_user_id: c.reviewer,
    });
    const ready = rows.find((r) => r.event_type.endsWith('diagnostic_result_ready'));
    // the case version orders them: the completion saw PRELIMINARY_RESULT_READY, the result the next
    expect((ready?.payload_json as { case_version: number }).case_version).toBe(
      (completed?.payload_json as { case_version: number }).case_version + 1,
    );
    expect(ready?.payload_json).toMatchObject({
      status: 'CUSTOMER_DECISION',
      source_type: 'HUMAN_REVIEWED',
      analysis_id: null,
      review_id: c.reviewId,
      finality: 'NON_FINAL',
    });
    for (const row of rows) {
      const text = JSON.stringify(row.payload_json);
      expect(text).not.toContain('TEST_BLOWER_MOTOR');
      expect(text).not.toContain('blower');
      expect(text).not.toContain('reviewer private note');
    }

    // a repeat of the committed operation id replays: nothing is written twice
    const op = newId();
    const c2 = await inReview(NO_POLICY);
    await conclude(c2.reviewId, c2.version, user(c2.reviewer), {}, op);
    const state = await snapshot(c2.caseId, c2.reviewId);
    const replay = await conclude(c2.reviewId, c2.version, user(c2.reviewer), {}, op);
    expect(replay.outcome).toBe('unchanged');
    expect(await snapshot(c2.caseId, c2.reviewId)).toEqual(state);
  });

  test('R-02: AI analysis stays off for a case with no active policy: StartAnalysis refuses it', async () => {
    const c = await mediaProcessing(NO_POLICY);
    const before = await caseRow(c.caseId);
    const error = await refusal(
      inTx((tx) =>
        app.commands.startAnalysis(tx, {
          actor: worker,
          operationId: newId(),
          caseId: c.caseId,
          expectedVersion: c.version,
        }),
      ),
    );
    expect(error.code).toBe('DIAGNOSIS_SAFETY_CHECK_NOT_ALLOWED');
    expect(await caseRow(c.caseId)).toEqual(before);
  });

  // ---- AC-08: what stays refused ------------------------------------------------------------

  test('R-03: a real deny and an absent check are refused as held; nothing is written', async () => {
    for (const policy of [DENY, 'ABSENT' as const]) {
      // (an upload link is refused under a deny, A-18, so these cases carry no media: the refusal of the
      // hold comes before the evidence floor)
      const c = await inReview(policy === 'ABSENT' ? NO_POLICY : policy, 0);
      if (policy === 'ABSENT') {
        // a case with no stored check at all (fail closed: it is refused, not held for a person)
        // the table is append-only; the test owner lifts its trigger for the one delete
        await inTx(async (tx) => {
          await tx.query('ALTER TABLE diagnosis.safety_checks DISABLE TRIGGER USER');
          await tx.query('DELETE FROM diagnosis.safety_checks WHERE diagnostic_case_id = $1', [
            c.caseId,
          ]);
          await tx.query('ALTER TABLE diagnosis.safety_checks ENABLE TRIGGER USER');
        });
      }
      const before = await snapshot(c.caseId, c.reviewId);
      if (policy === 'ABSENT') expect(before.checks).toHaveLength(0);
      const error = await refusal(conclude(c.reviewId, c.version, user(c.reviewer)));
      expect(error.code, typeof policy === 'string' ? policy : policy.outcome).toBe(
        'DIAGNOSIS_CASE_HELD',
      );
      expect(await snapshot(c.caseId, c.reviewId)).toEqual(before);
      expect((await app.queries.getAnalysisStatus(c.caseId)).status).toBe('REVIEWING');
    }
  });

  test('R-04: a case whose check allowed is not held for a person; the ordinary review still cannot give a no-policy case a result', async () => {
    const allowed = await afterAnalysis('HUMAN_REVIEW_REQUIRED');
    const beforeAllowed = await snapshot(allowed.caseId, allowed.reviewId);
    expect(
      (await refusal(conclude(allowed.reviewId, allowed.version, user(allowed.reviewer)))).code,
    ).toBe('DIAGNOSIS_NOT_HELD_FOR_PERSON');
    expect(await snapshot(allowed.caseId, allowed.reviewId)).toEqual(beforeAllowed);

    // A-13 intact: completing the review of a no-policy case with a result is still refused
    const held = await inReview(NO_POLICY);
    const beforeHeld = await snapshot(held.caseId, held.reviewId);
    const error = await refusal(
      inTx((tx) =>
        app.commands.completeHumanReview(tx, {
          actor: user(held.reviewer),
          operationId: newId(),
          reviewId: held.reviewId,
          body: { expected_version: held.version, outcome: 'RESULT_READY' },
        }),
      ),
    );
    expect(error.code).toBe('DIAGNOSIS_CASE_HELD');
    expect(await snapshot(held.caseId, held.reviewId)).toEqual(beforeHeld);
  });

  test('R-05: an escalated case is refused first, whatever its check says', async () => {
    const c = await afterAnalysis('SAFETY_ESCALATION');
    const before = await snapshot(c.caseId, c.reviewId);
    expect((await refusal(conclude(c.reviewId, c.version, user(c.reviewer)))).code).toBe(
      'DIAGNOSIS_SAFETY_ESCALATION_ACTIVE',
    );
    expect(await snapshot(c.caseId, c.reviewId)).toEqual(before);
  });

  test('R-06: only the named reviewer concludes: another administrator, a system actor and a system id as a user are refused', async () => {
    const c = await inReview(NO_POLICY);
    const before = await snapshot(c.caseId, c.reviewId);
    const impostors: unknown[] = [
      user(newId()),
      worker,
      { type: 'user', userId: worker.id },
      { type: 'anonymous' },
    ];
    for (const [index, actor] of impostors.entries()) {
      expect(
        (await refusal(conclude(c.reviewId, c.version, actor))).code,
        `impostor ${String(index)}`,
      ).toBe('DIAGNOSIS_ACTOR_NOT_PERMITTED');
    }
    expect(await snapshot(c.caseId, c.reviewId)).toEqual(before);
    // the named reviewer can
    expect((await conclude(c.reviewId, c.version, user(c.reviewer))).data.status).toBe(
      'CUSTOMER_DECISION',
    );
  });

  test('R-07: a figure in the code or the scope, an unknown field and a bad body are refused before any write (OD-W2-06)', async () => {
    const c = await inReview(NO_POLICY);
    const before = await snapshot(c.caseId, c.reviewId);
    const cases: [Record<string, unknown>, string][] = [
      [{ recommendation_code: 'REPLACE_PART_450' }, 'DIAGNOSIS_ESTIMATE_FIGURE_REFUSED'],
      // review B1: the bypasses of the figure guard
      [{ recommendation_code: 'PRICE_LOW' }, 'DIAGNOSIS_ESTIMATE_FIGURE_REFUSED'],
      [{ recommendation_code: 'FIVEHUNDRED_DOLLARS' }, 'DIAGNOSIS_ESTIMATE_FIGURE_REFUSED'],
      [{ scope_content: { $500: true } }, 'DIAGNOSIS_ESTIMATE_FIGURE_REFUSED'],
      [{ scope_content: { note: 'about $５００' } }, 'DIAGNOSIS_ESTIMATE_FIGURE_REFUSED'],
      [{ scope_content: { note: '٥٠٠ dollars' } }, 'DIAGNOSIS_ESTIMATE_FIGURE_REFUSED'],
      [
        { scope_content: { note: 'several hundreds of dollars' } },
        'DIAGNOSIS_ESTIMATE_FIGURE_REFUSED',
      ],
      // review B2: no do-it-yourself outcome, whoever writes the code
      [{ recommendation_code: 'DIY_RESOLVED' }, 'DIAGNOSIS_DIY_OUTCOME_REFUSED'],
      [{ recommendation_code: 'DO_IT_YOURSELF' }, 'DIAGNOSIS_DIY_OUTCOME_REFUSED'],
      [{ recommendation_code: 'ABOUT_ONE_FAN' }, 'DIAGNOSIS_ESTIMATE_FIGURE_REFUSED'],
      [{ scope_content: { note: 'about $200 to fix' } }, 'DIAGNOSIS_ESTIMATE_FIGURE_REFUSED'],
      [{ scope_content: { price: 'low' } }, 'DIAGNOSIS_ESTIMATE_FIGURE_REFUSED'],
      [{ scope_content: { parts: 3 } }, 'DIAGNOSIS_ESTIMATE_FIGURE_REFUSED'],
      [{ scope_content: ['x'] }, 'DIAGNOSIS_REQUEST_INVALID'],
      [{ recommendation_code: 'lower case' }, 'DIAGNOSIS_REQUEST_INVALID'],
      [{ recommendation_code: undefined }, 'DIAGNOSIS_REQUEST_INVALID'],
      [{ notes: 5 }, 'DIAGNOSIS_REQUEST_INVALID'],
      [{ surprise: true }, 'DIAGNOSIS_REQUEST_INVALID'],
    ];
    for (const [body, code] of cases) {
      expect((await refusal(conclude(c.reviewId, c.version, user(c.reviewer), body))).code).toBe(
        code,
      );
      expect(await snapshot(c.caseId, c.reviewId)).toEqual(before);
    }
    // a stale version is a conflict, and writes nothing
    expect((await refusal(conclude(c.reviewId, c.version + 5, user(c.reviewer)))).code).toBe(
      'VERSION_CONFLICT',
    );
    expect(await snapshot(c.caseId, c.reviewId)).toEqual(before);
  });

  test('R-08: a concluded case is terminal for the review: a second conclusion and a safety close are refused', async () => {
    const c = await inReview(NO_POLICY);
    await conclude(c.reviewId, c.version, user(c.reviewer));
    const done = await snapshot(c.caseId, c.reviewId);
    const error = await refusal(conclude(c.reviewId, done.case.version, user(c.reviewer)));
    expect(error.code).toBe('DIAGNOSIS_INVALID_STATE_TRANSITION');
    expect(await snapshot(c.caseId, c.reviewId)).toEqual(done);
  });

  // ---- AC-09, AC-10: the reviewer's reads and the replaced upload ---------------------------

  test('R-09: held cases are listed with the version to act on; healthy cases are not; the version routes the case', async () => {
    const noPolicy = await mediaProcessing(NO_POLICY);
    const denied = await mediaProcessing(DENY);
    const healthy = await mediaProcessing(ALLOW, 1);
    const failed = await mediaProcessing(ALLOW, 1);
    await inTx((tx) =>
      tx.query(
        "UPDATE diagnosis.media_assets SET processing_status = 'FAILED', processing_failure_code = 'MEDIA_VALIDATION_FAILED' WHERE id = $1",
        [idAt(failed.assetIds, 0)],
      ),
    );
    const listed = await app.queries.listHeldCases();
    const byId = new Map(listed.cases.map((x) => [x.diagnostic_case_id, x]));
    expect(byId.get(noPolicy.caseId)).toMatchObject({
      version: noPolicy.version,
      status: 'MEDIA_PROCESSING',
      hold_reasons: ['NO_ACTIVE_SAFETY_POLICY'],
    });
    expect(byId.get(denied.caseId)?.hold_reasons).toEqual(['SAFETY_CHECK_REFUSED']);
    expect(byId.get(failed.caseId)?.hold_reasons).toEqual(['MEDIA_FAILED']);
    expect(byId.has(healthy.caseId)).toBe(false);
    // oldest first
    const order = listed.cases.map((x) => x.updated_at);
    expect([...order].sort()).toEqual(order);
    // the listed version is the one the routing needs
    const listedVersion = byId.get(noPolicy.caseId)?.version ?? -1;
    const routed = await route({ caseId: noPolicy.caseId, version: listedVersion });
    expect(routed.reviewId).toMatch(/^[0-9a-f-]{36}$/);
    // once routed it is in the review queue and no longer listed as held
    expect(
      (await app.queries.listHeldCases()).cases.some(
        (x) => x.diagnostic_case_id === noPolicy.caseId,
      ),
    ).toBe(false);
    expect(
      (await app.queries.listHumanReviewQueue()).reviews.some(
        (r) => r.review_id === routed.reviewId,
      ),
    ).toBe(true);
    // the list carries ids, versions, closed reasons and times only
    expect(Object.keys(byId.get(denied.caseId) ?? {}).sort()).toEqual([
      'diagnostic_case_id',
      'hold_reasons',
      'safety_answer_attention',
      'status',
      'updated_at',
      'uploads_in_progress_count',
      'usable_media_count',
      'version',
    ]);
    // a bad limit is refused
    expect(() => app.queries.listHeldCases(0)).toThrow(TypeError);
    expect(() => app.queries.listHeldCases(201)).toThrow(TypeError);
  });

  test('R-10: a failed upload that a good one replaced does not hold the case; one with no replacement does', async () => {
    const replaced = await mediaProcessing(ALLOW, 2);
    const alone = await mediaProcessing(ALLOW, 1);
    const badId = idAt(replaced.assetIds, 0);
    const goodId = idAt(replaced.assetIds, 1);
    await inTx(async (tx) => {
      await tx.query(
        "UPDATE diagnosis.media_assets SET processing_status = 'FAILED', processing_failure_code = 'MEDIA_VALIDATION_FAILED', verified_at = now() - interval '10 minutes' WHERE id = $1",
        [badId],
      );
      await tx.query(
        "UPDATE diagnosis.media_assets SET processing_status = 'PROCESSED', verified_at = now() WHERE id = $1",
        [goodId],
      );
      await tx.query(
        "UPDATE diagnosis.media_assets SET processing_status = 'FAILED', processing_failure_code = 'MEDIA_VALIDATION_FAILED' WHERE id = $1",
        [idAt(alone.assetIds, 0)],
      );
    });
    const ids = (await app.queries.listHeldCases()).cases.map((x) => x.diagnostic_case_id);
    expect(ids).not.toContain(replaced.caseId);
    expect(ids).toContain(alone.caseId);
    // the routing operation agrees: the replaced case is not held, the lone failure is
    expect(
      (
        await refusal(
          inTx((tx) =>
            app.commands.routeHeldCaseToReview(tx, {
              actor: worker,
              operationId: newId(),
              caseId: replaced.caseId,
              body: { expected_version: replaced.version },
            }),
          ),
        )
      ).code,
    ).toBe('DIAGNOSIS_CASE_NOT_HELD');
    expect((await route(alone)).reviewId).toMatch(/^[0-9a-f-]{36}$/);
  });

  test("R-11: the orchestration plan is the AI worker's read and holds closed facts", async () => {
    const c = await mediaProcessing(NO_POLICY, 1);
    const plan = await app.queries.getOrchestrationPlan({ actor: worker, caseId: c.caseId });
    expect(plan).toMatchObject({
      diagnostic_case_id: c.caseId,
      status: 'MEDIA_PROCESSING',
      version: c.version,
      property_context_version: 3,
      safety_hold: 'HELD_FOR_PERSON',
      media_failed: false,
      pending_media_count: 1,
    });
    // an unfinished asset is not evidence yet
    expect(plan.evidence.media).toEqual([]);
    await inTx((tx) =>
      tx.query("UPDATE diagnosis.media_assets SET processing_status = 'PROCESSED' WHERE id = $1", [
        idAt(c.assetIds, 0),
      ]),
    );
    const done = await app.queries.getOrchestrationPlan({ actor: worker, caseId: c.caseId });
    expect(done.pending_media_count).toBe(0);
    expect(done.evidence.media.map((m) => m.asset_id)).toEqual(c.assetIds);
    // not for a user, a reviewer or an unregistered system actor
    for (const actor of [user(newId()), { type: 'system', id: newId() }, undefined]) {
      await expect(
        app.queries.getOrchestrationPlan({ actor, caseId: c.caseId }),
      ).rejects.toBeInstanceOf(TypeError);
    }
    expect(
      (await refusal(app.queries.getOrchestrationPlan({ actor: worker, caseId: newId() }))).code,
    ).toBe('DIAGNOSIS_CASE_NOT_FOUND');
  });

  test('R-12 (A-27): a written result needs a usable asset and no upload in progress; a failed upload beside good evidence is allowed', async () => {
    // an upload still arriving: refused with the stable code and the reason, nothing written
    const arriving = await inReview(NO_POLICY, 1, false);
    const before = await snapshot(arriving.caseId, arriving.reviewId);
    const e1 = await refusal(
      conclude(arriving.reviewId, arriving.version, user(arriving.reviewer)),
    );
    expect([e1.code, e1.details]).toEqual([
      'DIAGNOSIS_RESULT_EVIDENCE_INSUFFICIENT',
      { reason: 'UPLOAD_IN_PROGRESS' },
    ]);
    expect(await snapshot(arriving.caseId, arriving.reviewId)).toEqual(before);
    // no media at all
    const none = await inReview(NO_POLICY, 0);
    const e2 = await refusal(conclude(none.reviewId, none.version, user(none.reviewer)));
    expect([e2.code, e2.details]).toEqual([
      'DIAGNOSIS_RESULT_EVIDENCE_INSUFFICIENT',
      { reason: 'NO_USABLE_MEDIA' },
    ]);
    // only a failed upload: nothing usable
    const failedOnly = await inReview(NO_POLICY, 1, false);
    await inTx((tx) =>
      tx.query(
        "UPDATE diagnosis.media_assets SET processing_status = 'FAILED', processing_failure_code = 'MEDIA_VALIDATION_FAILED' WHERE id = $1",
        [idAt(failedOnly.assetIds, 0)],
      ),
    );
    const e3 = await refusal(
      conclude(failedOnly.reviewId, failedOnly.version, user(failedOnly.reviewer)),
    );
    expect([e3.code, e3.details]).toEqual([
      'DIAGNOSIS_RESULT_EVIDENCE_INSUFFICIENT',
      { reason: 'NO_USABLE_MEDIA' },
    ]);
    // a failed upload beside good evidence is allowed, and the reviewer sees it in the hold reasons
    const beside = await inReview(NO_POLICY, 2);
    await inTx((tx) =>
      tx.query(
        "UPDATE diagnosis.media_assets SET processing_status = 'FAILED', processing_failure_code = 'MEDIA_VALIDATION_FAILED', verified_at = now() - interval '1 hour' WHERE id = $1",
        [idAt(beside.assetIds, 0)],
      ),
    );
    const queue = await app.queries.listHumanReviewQueue(200);
    const entry = queue.reviews.find((x) => x.review_id === beside.reviewId);
    expect(entry).toMatchObject({
      hold_reasons: ['NO_ACTIVE_SAFETY_POLICY'],
      usable_media_count: 1,
      uploads_in_progress_count: 0,
    });
    // (a failed upload with a later good one is replaced, so it is not a hold reason; with the
    // reverse order below it is)
    await inTx((tx) =>
      tx.query(
        "UPDATE diagnosis.media_assets SET verified_at = now() + interval '1 hour' WHERE id = $1",
        [idAt(beside.assetIds, 0)],
      ),
    );
    const again = (await app.queries.listHumanReviewQueue(200)).reviews.find(
      (x) => x.review_id === beside.reviewId,
    );
    expect(again?.hold_reasons).toEqual(['NO_ACTIVE_SAFETY_POLICY', 'MEDIA_FAILED']);
    const out = await conclude(beside.reviewId, beside.version, user(beside.reviewer));
    expect(out.data.status).toBe('CUSTOMER_DECISION');
  });

  test('R-13 (review M1): only "no active version" is no policy; a placeholder or a resolution fault refuses the submit and stores nothing', async () => {
    const bare = new AppError(POLICY_UNRESOLVED);
    for (const failure of [
      bare,
      new AppError(POLICY_UNRESOLVED, { details: { basis: 'OTHER' } }),
    ]) {
      safety.script(failure);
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
      const error = await refusal(
        inTx((tx) =>
          app.commands.submitDiagnosticCase(tx, {
            actor: user(userId),
            operationId: newId(),
            caseId,
            body: { expected_version: created.data.version },
            propertyContext: ctx,
          }),
        ),
      );
      expect(error.code).toBe('DIAGNOSIS_SAFETY_POLICY_UNAVAILABLE');
      expect(await caseRow(caseId)).toMatchObject({ status: 'DRAFT' });
      expect(
        await count(
          'SELECT count(*)::int AS n FROM diagnosis.safety_checks WHERE diagnostic_case_id = $1',
          [caseId],
        ),
      ).toBe(0);
    }
    // the genuine absence is stored as a review check with no policy
    const ok = await mediaProcessing(NO_POLICY);
    expect(
      await count(
        "SELECT count(*)::int AS n FROM diagnosis.safety_checks WHERE diagnostic_case_id = $1 AND outcome = 'review' AND policy_name IS NULL",
        [ok.caseId],
      ),
    ).toBe(1);
  });

  const requestMore = (reviewId: string, version: number, reviewer: string) =>
    inTx((tx) =>
      app.commands.requestMoreEvidence(tx, {
        actor: user(reviewer),
        operationId: newId(),
        reviewId,
        body: { expected_version: version },
      }),
    );
  const checkRows = async (caseId: string) =>
    (
      await inTx((tx) =>
        tx.query<{ id: string; outcome: string }>(
          'SELECT id, outcome FROM diagnosis.safety_checks WHERE diagnostic_case_id = $1 ORDER BY evaluated_at, id',
          [caseId],
        ),
      )
    ).rows;

  test('R-14 (A-25): a policy review is held for a person: listed with its own reason, concluded like no policy, never analysed; a deny is not', async () => {
    const held = await mediaProcessing(POLICY_REVIEW);
    const listed = (await app.queries.listHeldCases()).cases.find(
      (x) => x.diagnostic_case_id === held.caseId,
    );
    expect(listed?.hold_reasons).toEqual(['SAFETY_POLICY_REVIEW_REQUIRED']);
    // AI analysis stays off for it
    const before = await caseRow(held.caseId);
    const analysis = await refusal(
      inTx((tx) =>
        app.commands.startAnalysis(tx, {
          actor: worker,
          operationId: newId(),
          caseId: held.caseId,
          expectedVersion: held.version,
        }),
      ),
    );
    expect(analysis.code).toBe('DIAGNOSIS_SAFETY_CHECK_NOT_ALLOWED');
    expect(await caseRow(held.caseId)).toEqual(before);
    // the reviewer writes the result; the stored check is the same before and after
    const c = await inReview(POLICY_REVIEW);
    const checks = await checkRows(c.caseId);
    expect(checks).toHaveLength(1);
    expect((await conclude(c.reviewId, c.version, user(c.reviewer))).data.status).toBe(
      'CUSTOMER_DECISION',
    );
    expect(await checkRows(c.caseId)).toEqual(checks);
    expect(
      await count(
        'SELECT count(*)::int AS n FROM diagnosis.ai_analyses WHERE diagnostic_case_id = $1',
        [c.caseId],
      ),
    ).toBe(0);
    // a real deny is not held for a person
    const denied = await inReview(DENY, 0);
    expect(
      (await refusal(conclude(denied.reviewId, denied.version, user(denied.reviewer)))).code,
    ).toBe('DIAGNOSIS_CASE_HELD');
  });

  test('R-15 (A-26): a case held for a person goes back for more evidence; no check is cleared, the next submit checks again; an escalated or refused case cannot go back', async () => {
    for (const policy of [NO_POLICY, POLICY_REVIEW]) {
      const c = await inReview(policy);
      const checks = await checkRows(c.caseId);
      const back = await requestMore(c.reviewId, c.version, c.reviewer);
      expect(back.data.status).toBe('COMPLETED');
      const row = await caseRow(c.caseId);
      expect(row.status).toBe('DRAFT');
      // no stored check was cleared or changed
      expect(await checkRows(c.caseId)).toEqual(checks);
      expect(
        (await eventTypes(c.caseId)).filter((t) => t === 'more_evidence_requested'),
      ).toHaveLength(1);
      // the safety check runs again at the next submit and appends its own
      safety.script(ALLOW);
      await inTx((tx) =>
        app.commands.submitDiagnosticCase(tx, {
          actor: user(c.userId),
          operationId: newId(),
          caseId: c.caseId,
          body: { expected_version: row.version },
          propertyContext: c.ctx,
        }),
      );
      const after = await checkRows(c.caseId);
      expect(after).toHaveLength(2);
      expect(after[0]).toEqual(checks[0]);
      expect(after[1]?.outcome).toBe('allow');
      expect((await caseRow(c.caseId)).status).toBe('SUBMITTED');
    }
    // a truly refused case cannot go back; nothing is written
    const denied = await inReview(DENY, 0);
    const beforeDenied = await snapshot(denied.caseId, denied.reviewId);
    expect(
      (await refusal(requestMore(denied.reviewId, denied.version, denied.reviewer))).code,
    ).toBe('DIAGNOSIS_CASE_HELD');
    expect(await snapshot(denied.caseId, denied.reviewId)).toEqual(beforeDenied);
    // an escalated case cannot go back (A-15)
    const escalated = await afterAnalysis('SAFETY_ESCALATION');
    const beforeEscalated = await snapshot(escalated.caseId, escalated.reviewId);
    expect(
      (await refusal(requestMore(escalated.reviewId, escalated.version, escalated.reviewer))).code,
    ).toBe('DIAGNOSIS_SAFETY_ESCALATION_ACTIVE');
    expect(await snapshot(escalated.caseId, escalated.reviewId)).toEqual(beforeEscalated);
  });

  test('R-18 (A-40): the queue entry names the reviewer, the escalation and the returns used; an unstarted review names nobody', async () => {
    const queue = async (reviewId: string) =>
      (await app.queries.listHumanReviewQueue(200)).reviews.find((x) => x.review_id === reviewId);
    // routed, not started: nobody is named
    const waiting = await mediaProcessing(NO_POLICY, 1);
    const routed = await route(waiting);
    expect(await queue(routed.reviewId)).toMatchObject({
      status: 'REQUESTED',
      reviewer_user_id: null,
      safety_escalation_recorded: false,
      evidence_returns_used: 0,
    });
    // started: the named reviewer, no escalation, nothing returned yet
    const held = await inReview(NO_POLICY);
    expect(await queue(held.reviewId)).toMatchObject({
      status: 'IN_PROGRESS',
      reviewer_user_id: held.reviewer,
      safety_escalation_recorded: false,
      evidence_returns_used: 0,
    });
    // an earlier completed review that sent the case back is counted
    await inTx((tx) =>
      tx.query(
        `INSERT INTO diagnosis.human_reviews
           (id, diagnostic_case_id, status, reviewer_user_id, outcome, requested_at, completed_at)
         VALUES ($1, $2, 'COMPLETED', $3, 'MORE_EVIDENCE_REQUIRED', now() - interval '2 hours', now() - interval '1 hour')`,
        [newId(), held.caseId, held.reviewer],
      ),
    );
    expect((await queue(held.reviewId))?.evidence_returns_used).toBe(1);
    // a recorded escalation is flagged
    const escalated = await afterAnalysis('SAFETY_ESCALATION');
    expect(await queue(escalated.reviewId)).toMatchObject({
      reviewer_user_id: escalated.reviewer,
      safety_escalation_recorded: true,
    });
    const ordinary = await afterAnalysis('HUMAN_REVIEW_REQUIRED');
    expect((await queue(ordinary.reviewId))?.safety_escalation_recorded).toBe(false);
  });

  test('R-16 (A-29, A-30, A-31): through createDiagnosisApplication with release true, a code must be on the governed list, an empty list approves nothing, scope content is refused entirely and never prose; the alpha is not gated', async () => {
    const governedQuestions = {
      ...placeholderIntakeQuestionSet(),
      question_set_id: 'counsel-approved-test',
      version: 1,
      release_status: 'GOVERNED' as const,
    };
    const governedCaptureWording = {
      ...placeholderCaptureWording(),
      wording_set_id: 'counsel-approved-test',
      version: 1,
      release_status: 'GOVERNED' as const,
    };
    const releaseApp = (approvedRecommendationCodes?: string[]) =>
      createDiagnosisApplication({
        database: db(),
        outbox: testOutbox(),
        logger,
        telemetry,
        release: true,
        governance: {
          settings: {
            maxEvidenceReturns: 1,
            maxWaitSeconds: null,
            approvedSafetyGuidance: [{ id: 'COUNSEL_APPROVED_TEST', version: 1 }],
            ...(approvedRecommendationCodes === undefined ? {} : { approvedRecommendationCodes }),
          },
          mediaLimits: LIMITS,
          intakeQuestions: governedQuestions,
          captureWording: governedCaptureWording,
          statusWording: {
            ...placeholderStatusWording(),
            wording_set_id: 'counsel-approved-test',
            version: 1,
            release_status: 'GOVERNED' as const,
          },
          resultWording: {
            ...placeholderResultWording(),
            wording_set_id: 'counsel-approved-test',
            version: 1,
            release_status: 'GOVERNED' as const,
          },
        },
        consent,
        propertyAccess: createStaticPropertyAccess(),
        safety,
        objectStore: store,
      });
    const conclueWith = (
      application: DiagnosisApplication,
      c: { reviewId: string; version: number; reviewer: string },
      body: Record<string, unknown>,
    ) =>
      inTx((tx) =>
        application.commands.concludeHeldCaseWithResult(tx, {
          actor: user(c.reviewer),
          operationId: newId(),
          reviewId: c.reviewId,
          body: { expected_version: c.version, ...body },
        }),
      );
    const listed = { recommendation_code: 'COUNSEL_LISTED_CODE' };
    const unlisted = { recommendation_code: 'TEST_RECOMMENDATION' };
    const scope = { scope_content: { summary: 'inspect the blower assembly' } };

    const c = await inReview(NO_POLICY);
    const before = await snapshot(c.caseId, c.reviewId);
    // A-29: an absent list and an empty list approve nothing; a code off the list is refused
    for (const app of [releaseApp(), releaseApp([]), releaseApp(['COUNSEL_OTHER_CODE'])]) {
      expect((await refusal(conclueWith(app, c, unlisted))).code).toBe(
        'DIAGNOSIS_RECOMMENDATION_CODE_NOT_APPROVED',
      );
      expect((await refusal(conclueWith(app, c, listed))).code).toBe(
        'DIAGNOSIS_RECOMMENDATION_CODE_NOT_APPROVED',
      );
    }
    // A-30: even a listed code with any scope content is refused, empty object included
    const governed = releaseApp(['COUNSEL_LISTED_CODE']);
    for (const content of [
      scope,
      { scope_content: {} },
      { scope_content: { template_id: 'T', version: 1 } },
    ]) {
      expect((await refusal(conclueWith(governed, c, { ...listed, ...content }))).code).toBe(
        'DIAGNOSIS_SCOPE_TEXT_NOT_APPROVED',
      );
    }
    // A-51: the worker's publish path refuses scope content in a release composition too (same
    // code), with a listed code, and still refuses an unlisted code first-class
    const publishAs = (
      application: DiagnosisApplication,
      body: { scopeContent?: unknown; recommendationCode?: string },
    ) =>
      inTx((tx) =>
        application.commands.publishPreliminaryResult(tx, {
          actor: worker,
          operationId: newId(),
          caseId: c.caseId,
          expectedVersion: c.version,
          recommendationCode: 'COUNSEL_LISTED_CODE',
          ...body,
        }),
      );
    for (const content of [{ summary: 'inspect the blower assembly' }, {}]) {
      expect((await refusal(publishAs(governed, { scopeContent: content }))).code).toBe(
        'DIAGNOSIS_SCOPE_TEXT_NOT_APPROVED',
      );
    }
    expect(
      (await refusal(publishAs(governed, { recommendationCode: 'TEST_RECOMMENDATION' }))).code,
    ).toBe('DIAGNOSIS_RECOMMENDATION_CODE_NOT_APPROVED');
    expect(await snapshot(c.caseId, c.reviewId)).toEqual(before);
    // a listed code with no scope content is accepted
    expect((await conclueWith(governed, c, listed)).data.status).toBe('CUSTOMER_DECISION');

    // the internal alpha (a non-release composition) takes any well-formed code and scope prose (R-01)
    const alpha = await inReview(NO_POLICY);
    expect((await conclueWith(app, alpha, { ...unlisted, ...scope })).data.status).toBe(
      'CUSTOMER_DECISION',
    );
  });

  test('R-17 (N1): in the alpha a do-it-yourself code or prose is refused, in every spelling of A-14', async () => {
    const c = await inReview(NO_POLICY);
    const before = await snapshot(c.caseId, c.reviewId);
    const cases: Record<string, unknown>[] = [
      ...['DIYRESOLVED', 'DIYFIX', 'D_I_Y', 'SELF_REPAIR', 'SELF_FIX', 'DIY_RESOLVED'].map(
        (recommendation_code) => ({ recommendation_code }),
      ),
      { scope_content: { advice: 'do it yourself' } },
      { scope_content: { advice: 'a DIY job' } },
    ];
    for (const extra of cases) {
      expect((await refusal(conclude(c.reviewId, c.version, user(c.reviewer), extra))).code).toBe(
        'DIAGNOSIS_DIY_OUTCOME_REFUSED',
      );
    }
    expect(await snapshot(c.caseId, c.reviewId)).toEqual(before);
    // trade language is not refused (N2)
    expect(
      (
        await conclude(c.reviewId, c.version, user(c.reviewer), {
          recommendation_code: 'LOW_WATER_PRESSURE',
          scope_content: { note: 'gas range igniter near the low airflow vent' },
        })
      ).data.status,
    ).toBe('CUSTOMER_DECISION');
  });

  // ---- FIX-HO-007: the result the household reads (A-45, A-46) ----------------------------------

  const governedResult = (text: string) => ({
    ...placeholderResultWording(),
    wording_set_id: 'counsel-approved-test',
    version: 7,
    release_status: 'GOVERNED' as const,
    preliminary_label: `${text} label`,
    summary_notice: `${text} summary`,
    confidence_notice: `${text} confidence`,
    limitations_notice: `${text} limits`,
    safety_instruction: `${text} safety`,
    next_step_notice: `${text} next`,
    booking_notice: `${text} booking`,
    reviewed_notice: `${text} reviewed`,
    recommendation_texts: [{ recommendation_code: 'TEST_BLOWER_MOTOR', text: `${text} blower` }],
  });
  const readerWith = (resultWording: ReturnType<typeof governedResult>, release = false) =>
    createDiagnosisApplication({
      database: db(),
      outbox: testOutbox(),
      logger,
      telemetry,
      ...(release ? { release: true } : {}),
      governance: {
        settings: {
          maxEvidenceReturns: 1,
          maxWaitSeconds: null,
          approvedSafetyGuidance: [{ id: 'COUNSEL_APPROVED_TEST', version: 1 }],
        },
        mediaLimits: LIMITS,
        resultWording,
        ...(release
          ? {
              intakeQuestions: {
                ...placeholderIntakeQuestionSet(),
                question_set_id: 'counsel-approved-test',
                version: 1,
                release_status: 'GOVERNED' as const,
              },
              captureWording: {
                ...placeholderCaptureWording(),
                wording_set_id: 'counsel-approved-test',
                version: 1,
                release_status: 'GOVERNED' as const,
              },
              statusWording: {
                ...placeholderStatusWording(),
                wording_set_id: 'counsel-approved-test',
                version: 1,
                release_status: 'GOVERNED' as const,
              },
            }
          : {}),
      },
      consent,
      propertyAccess: createStaticPropertyAccess(),
      safety,
      objectStore: store,
    });

  /** A reviewer's written result, concluded with scope prose (the alpha) and read back. */
  async function writtenResult() {
    const c = await inReview(NO_POLICY);
    await conclude(c.reviewId, c.version, user(c.reviewer), {
      recommendation_code: 'TEST_BLOWER_MOTOR',
      scope_content: { summary: 'inspect the blower assembly' },
    });
    return c;
  }

  test('FIX-HO-007 AC-01, AC-08: the result read carries the governed words, a text for each recommendation and the reviewed notice; nothing else', async () => {
    const c = await writtenResult();
    const placeholder = await app.queries.getPreliminaryResult(c.caseId);
    expect(Object.keys(placeholder).sort()).toEqual(
      [
        'diagnostic_case_id',
        'label',
        'presentation',
        'recommendations',
        'scope',
        'status',
        'technician_confirmed',
        // FIX-DIAG-010 (A-52): the reviewer's bookable trade, an opaque code or null
        'trade_code',
      ].sort(),
    );
    expect(Object.keys(placeholder.presentation).sort()).toEqual(
      [
        'booking_notice',
        'confidence_notice',
        'limitations_notice',
        'next_step_notice',
        'preliminary_label',
        'release_status',
        'reviewed_notice',
        'safety_instruction',
        'wording_set_id',
        'wording_version',
      ].sort(),
    );
    expect(placeholder.presentation.release_status).toBe('NOT_FOR_RELEASE');
    expect(placeholder.presentation.preliminary_label).toBe(
      placeholderResultWording().preliminary_label,
    );
    // a code with no governed text reads as the generic summary, never as the raw code
    expect(placeholder.recommendations[0]?.text).toBe(placeholderResultWording().summary_notice);
    expect(placeholder.presentation.reviewed_notice).toBe(
      placeholderResultWording().reviewed_notice,
    );

    // AC-08: approved wording replaces the placeholder through server data alone
    const governed = await readerWith(governedResult('GOV')).queries.getPreliminaryResult(c.caseId);
    expect(governed.presentation).toEqual({
      wording_set_id: 'counsel-approved-test',
      wording_version: 7,
      release_status: 'GOVERNED',
      preliminary_label: 'GOV label',
      confidence_notice: 'GOV confidence',
      limitations_notice: 'GOV limits',
      safety_instruction: 'GOV safety',
      next_step_notice: 'GOV next',
      booking_notice: 'GOV booking',
      reviewed_notice: 'GOV reviewed',
    });
    expect(governed.recommendations[0]?.text).toBe('GOV blower');
    // no figure, price or range anywhere in the served result
    expect(JSON.stringify(governed)).not.toMatch(/price|estimate|\$\d/i);
  });

  test('FIX-HO-007 A-46, AC-02: a case with a recorded stop is never served a result, whatever else is stored', async () => {
    const stored = await writtenResult();
    expect((await app.queries.getPreliminaryResult(stored.caseId)).label).toBe('PRELIMINARY');
    // the stop of the status read: a stored deny, recorded after the result
    await inTx((tx) =>
      tx.query(
        `INSERT INTO diagnosis.safety_checks
           (diagnostic_case_id, operation_id, policy_name, policy_version, decision_id, outcome, allows_result, reason_codes)
         VALUES ($1, $2, 'diagnosis.safety-check', 9, $3, 'deny', false, ARRAY['TEST_REASON'])`,
        [stored.caseId, newId(), newId()],
      ),
    );
    expect(
      (await refusal(Promise.resolve().then(() => app.queries.getPreliminaryResult(stored.caseId))))
        .code,
    ).toBe('DIAGNOSIS_RESULT_NOT_READY');
    // and the status read agrees: it is the stop
    expect((await app.queries.getAnalysisStatus(stored.caseId)).step).toBe('STOPPED');
  });

  test('FIX-HO-007 A-46 (review M4): a stored review or analysis outcome of SAFETY_ESCALATION refuses the result, with no stored deny check', async () => {
    const refused = async (caseId: string) =>
      (await refusal(Promise.resolve().then(() => app.queries.getPreliminaryResult(caseId)))).code;
    // the review branch: an escalated review outcome on a case that has a recommendation
    const byReview = await writtenResult();
    expect((await app.queries.getPreliminaryResult(byReview.caseId)).label).toBe('PRELIMINARY');
    await inTx((tx) =>
      tx.query(
        "UPDATE diagnosis.human_reviews SET outcome = 'SAFETY_ESCALATION' WHERE diagnostic_case_id = $1",
        [byReview.caseId],
      ),
    );
    expect(await refused(byReview.caseId)).toBe('DIAGNOSIS_RESULT_NOT_READY');
    expect((await app.queries.getAnalysisStatus(byReview.caseId)).step).toBe('STOPPED');

    // the analysis branch: an escalated analysis recorded for a case that has a recommendation
    const byAnalysis = await writtenResult();
    expect((await app.queries.getPreliminaryResult(byAnalysis.caseId)).label).toBe('PRELIMINARY');
    const versions = await inTx((tx) => registerVersions(tx));
    await inTx((tx) =>
      tx.query(
        `INSERT INTO diagnosis.ai_analyses
           (diagnostic_case_id, provider_key, model_version_id, prompt_version_id, rule_version_id,
            input_references, property_context_version, outcome, recorded_at)
         VALUES ($1, $2, $3, $4, $5, $6::jsonb, 3, 'SAFETY_ESCALATION', now())`,
        [
          byAnalysis.caseId,
          versions.providerKey,
          versions.modelVersionId,
          versions.promptVersionId,
          versions.ruleVersionId,
          JSON.stringify([{ kind: 'intake_answer', id: newId() }]),
        ],
      ),
    );
    expect(await refused(byAnalysis.caseId)).toBe('DIAGNOSIS_RESULT_NOT_READY');
    expect((await app.queries.getAnalysisStatus(byAnalysis.caseId)).step).toBe('STOPPED');
  });

  test('FIX-HO-007 round 5 additions: a release composition returns no scope prose, whatever was stored', async () => {
    const c = await writtenResult();
    const alpha = await app.queries.getPreliminaryResult(c.caseId);
    expect(alpha.scope).toEqual({
      scope_version: 1,
      content: { summary: 'inspect the blower assembly' },
    });
    const released = await readerWith(governedResult('REL'), true).queries.getPreliminaryResult(
      c.caseId,
    );
    expect(released.scope).toEqual({ scope_version: 1, content: null });
    expect(JSON.stringify(released)).not.toContain('inspect the blower assembly');
    // the rest of the result is the same
    expect(released.recommendations[0]?.recommendation_code).toBe('TEST_BLOWER_MOTOR');
  });

  // ---- FIX-TECH-006 Part A: the technician diagnostic brief (the Diagnosis side) ---------------

  const denyNotice = placeholderIntakeQuestionSet().outcome_notices.find(
    (n) => n.outcome === 'deny',
  )?.text;
  const briefReader = (
    options: {
      readonly released?: boolean;
      readonly noStore?: boolean;
      readonly store?: typeof store;
      readonly audit?: (action: string) => void;
    } = {},
  ) =>
    createDiagnosisApplication({
      database: db(),
      outbox: testOutbox(),
      logger,
      telemetry,
      governance: {
        settings: { maxEvidenceReturns: 1, maxWaitSeconds: null },
        mediaLimits: LIMITS,
        resultWording: governedResult('GOV'),
      },
      consent,
      propertyAccess: createStaticPropertyAccess(),
      safety,
      ...(options.noStore === true ? {} : { objectStore: options.store ?? store }),
      ...(options.released === true ? { technicianMediaReleased: true } : {}),
      audit: (tx, input) => {
        options.audit?.(input.action);
        return recordAuditEvent(tx, input);
      },
    });
  const unit = <T>(work: () => Promise<T>): Promise<T> =>
    runWithContext({ correlation_id: randomUUID(), request_id: randomUUID() }, work);
  const mediaOf = (
    reader: ReturnType<typeof briefReader>,
    input: Parameters<ReturnType<typeof briefReader>['queries']['getTechnicianBriefMedia']>[0],
  ) => unit(() => reader.queries.getTechnicianBriefMedia(input));
  const technicianIds = new Set<string>();
  const technician = () => {
    const userId = newId();
    technicianIds.add(userId);
    return { type: 'user', userId } as const;
  };
  const mediaAuditRows = async (caseId: string) =>
    (await Promise.all([...technicianIds].map((actorId) => readAuditEvents(db(), { actorId }))))
      .flat()
      .filter((r) => r.resource_id === caseId && r.action === 'technician-brief.media-read');
  const mediaInput = (caseId: string) => ({
    caseId,
    actor: technician(),
    serviceRequestId: newId(),
  });
  const mediaAuditCount = async (caseId: string) => (await mediaAuditRows(caseId)).length;

  test('TECH-006 AC: the brief serves governed words only: no raw code, case id, property id, scope prose or homeowner-voiced sentence', async () => {
    const c = await writtenResult();
    const brief = await briefReader().queries.getTechnicianDiagnosticBrief(c.caseId);
    expect(Object.keys(brief).sort()).toEqual(
      [
        'equipment_id',
        'label',
        'presentation',
        'recommendations',
        'safety',
        'state',
        'technician_confirmed',
      ].sort(),
    );
    expect(brief).toMatchObject({
      state: 'READY',
      label: 'PRELIMINARY',
      technician_confirmed: false,
      safety: { notice: 'GOV safety' },
      recommendations: [{ text: 'GOV blower', source_type: 'HUMAN_REVIEWED', confidence: null }],
    });
    expect(Object.keys(brief.presentation ?? {}).sort()).toEqual(
      [
        'confidence_notice',
        'limitations_notice',
        'preliminary_label',
        'release_status',
        'reviewed_notice',
        'wording_set_id',
        'wording_version',
      ].sort(),
    );
    const text = JSON.stringify(brief);
    for (const forbidden of [
      c.caseId,
      c.ctx.propertyId,
      'TEST_BLOWER_MOTOR',
      'inspect the blower assembly',
      'GOV next',
      'GOV booking',
    ]) {
      expect(text, forbidden).not.toContain(forbidden);
    }
    expect(text).not.toMatch(/price|estimate|\$\d/i);
    // the placeholder wording is served as the placeholder, never as a raw code
    const placeholder = await app.queries.getTechnicianDiagnosticBrief(c.caseId);
    expect(placeholder.recommendations[0]?.text).toBe(placeholderResultWording().summary_notice);
    expect(placeholder.presentation?.release_status).toBe('NOT_FOR_RELEASE');
  });

  test('TECH-006 A-46: a recorded stop after a result serves STOPPED with the safety notice alone, in each of the three branches', async () => {
    const reader = briefReader();
    const expectStopped = async (caseId: string) => {
      const brief = await reader.queries.getTechnicianDiagnosticBrief(caseId);
      expect(brief).toMatchObject({
        state: 'STOPPED',
        safety: { notice: denyNotice },
        recommendations: [],
        presentation: null,
        equipment_id: null,
      });
      expect(JSON.stringify(brief)).not.toContain('GOV blower');
      expect((await reader.queries.getAnalysisStatus(caseId)).step).toBe('STOPPED');
    };
    const byCheck = await writtenResult();
    expect((await reader.queries.getTechnicianDiagnosticBrief(byCheck.caseId)).state).toBe('READY');
    await inTx((tx) =>
      tx.query(
        `INSERT INTO diagnosis.safety_checks
           (diagnostic_case_id, operation_id, policy_name, policy_version, decision_id, outcome, allows_result, reason_codes)
         VALUES ($1, $2, 'diagnosis.safety-check', 9, $3, 'deny', false, ARRAY['TEST_REASON'])`,
        [byCheck.caseId, newId(), newId()],
      ),
    );
    await expectStopped(byCheck.caseId);

    const byReview = await writtenResult();
    await inTx((tx) =>
      tx.query(
        "UPDATE diagnosis.human_reviews SET outcome = 'SAFETY_ESCALATION' WHERE diagnostic_case_id = $1",
        [byReview.caseId],
      ),
    );
    await expectStopped(byReview.caseId);

    const byAnalysis = await writtenResult();
    const versions = await inTx((tx) => registerVersions(tx));
    await inTx((tx) =>
      tx.query(
        `INSERT INTO diagnosis.ai_analyses
           (diagnostic_case_id, provider_key, model_version_id, prompt_version_id, rule_version_id,
            input_references, property_context_version, outcome, recorded_at)
         VALUES ($1, $2, $3, $4, $5, $6::jsonb, 3, 'SAFETY_ESCALATION', now())`,
        [
          byAnalysis.caseId,
          versions.providerKey,
          versions.modelVersionId,
          versions.promptVersionId,
          versions.ruleVersionId,
          JSON.stringify([{ kind: 'intake_answer', id: newId() }]),
        ],
      ),
    );
    await expectStopped(byAnalysis.caseId);
  });

  test('TECH-006: a case with no readable result is not ready, and an unknown case is not found', async () => {
    const early = await mediaProcessing(NO_POLICY, 1);
    expect(
      (
        await refusal(
          Promise.resolve().then(() => app.queries.getTechnicianDiagnosticBrief(early.caseId)),
        )
      ).code,
    ).toBe('DIAGNOSIS_RESULT_NOT_READY');
    expect(
      (
        await refusal(
          Promise.resolve().then(() => app.queries.getTechnicianDiagnosticBrief(newId())),
        )
      ).code,
    ).toBe('DIAGNOSIS_CASE_NOT_FOUND');
  });

  test('TECH-006 D2: the media are NOT_RELEASED by default: no link, no store call, no audit row', async () => {
    const c = await writtenResult();
    const signed: string[] = [];
    const spy = {
      ...store,
      bucket: store.bucket,
      signRead: (input: Parameters<typeof store.signRead>[0]) => {
        signed.push(input.key);
        return store.signRead(input);
      },
    } as typeof store;
    const reader = briefReader({ store: spy });
    expect(await mediaOf(reader, mediaInput(c.caseId))).toEqual({
      state: 'NOT_RELEASED',
      assets: [],
    });
    // and with no store composed at all, nothing is demanded of it while media are off
    expect(await mediaOf(briefReader({ noStore: true }), mediaInput(c.caseId))).toEqual({
      state: 'NOT_RELEASED',
      assets: [],
    });
    expect(signed).toEqual([]);
    expect(await mediaAuditCount(c.caseId)).toBe(0);
  });

  test("TECH-006 D2: when released, the audit row precedes every link, the lifetime is 300 seconds and the filter is the reviewer read's", async () => {
    const c = await writtenResult();
    const order: string[] = [];
    const lifetimes: (number | undefined)[] = [];
    const spy = {
      ...store,
      bucket: store.bucket,
      signRead: (input: Parameters<typeof store.signRead>[0]) => {
        order.push('sign');
        lifetimes.push(input.expiresInSeconds);
        return store.signRead(input);
      },
    } as typeof store;
    const reader = briefReader({
      released: true,
      store: spy,
      audit: (action) => {
        if (action === 'technician-brief.media-read') order.push('audit');
      },
    });
    const input = mediaInput(c.caseId);
    const media = await mediaOf(reader, input);
    expect(media.state).toBe('AVAILABLE');
    expect(media.assets).toHaveLength(1);
    expect(media.assets[0]?.asset_id).toBe(c.assetIds[0]);
    expect(Object.keys(media.assets[0] ?? {}).sort()).toEqual(
      ['asset_id', 'content_type', 'expires_at', 'read_url'].sort(),
    );
    // a signed link of the store, never an object key or an unsigned address
    expect(media.assets[0]?.read_url).toMatch(/^memory:\/\/.+\?read$/);
    expect(order).toEqual(['audit', 'sign']);
    expect(lifetimes).toEqual([300]);
    const seconds = (Date.parse(media.assets[0]?.expires_at ?? '') - Date.now()) / 1000;
    expect(seconds).toBeGreaterThan(250);
    expect(seconds).toBeLessThanOrEqual(300);
    // the audit row names the technician and the request, and holds no link
    const rows = await mediaAuditRows(c.caseId);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.actor_id).toBe(input.actor.userId);
    expect(rows[0]?.after_summary).toEqual({
      asset_count: 1,
      service_request_id: input.serviceRequestId,
    });
    expect(JSON.stringify(rows)).not.toContain('memory://');

    // an unverified, rejected or deleted upload never gets a link
    for (const change of [
      'verified_at = NULL',
      "processing_status = 'REJECTED'",
      "deletion_status = 'DELETION_PENDING'",
    ]) {
      const other = await writtenResult();
      await inTx((tx) =>
        tx.query(`UPDATE diagnosis.media_assets SET ${change} WHERE owner_entity_id = $1`, [
          other.caseId,
        ]),
      );
      expect((await mediaOf(reader, mediaInput(other.caseId))).assets, change).toEqual([]);
    }
  });

  test('TECH-006 D2: when released, a stopped case mints nothing, a missing store fails closed, and a bad actor is a code defect', async () => {
    const stopped = await writtenResult();
    await inTx((tx) =>
      tx.query(
        "UPDATE diagnosis.human_reviews SET outcome = 'SAFETY_ESCALATION' WHERE diagnostic_case_id = $1",
        [stopped.caseId],
      ),
    );
    const reader = briefReader({ released: true });
    expect(await mediaOf(reader, mediaInput(stopped.caseId))).toEqual({
      state: 'NOT_RELEASED',
      assets: [],
    });
    expect(await mediaAuditCount(stopped.caseId)).toBe(0);
    const live = await writtenResult();
    expect(
      (
        await refusal(
          briefReader({ released: true, noStore: true }).queries.getTechnicianBriefMedia(
            mediaInput(live.caseId),
          ),
        )
      ).code,
    ).toBe('DIAGNOSIS_STORAGE_UNAVAILABLE');
    expect(await mediaAuditCount(live.caseId)).toBe(0);
    expect(() =>
      reader.queries.getTechnicianBriefMedia({
        caseId: live.caseId,
        actor: { type: 'system', id: newId() } as never,
        serviceRequestId: newId(),
      }),
    ).toThrow(TypeError);
  });

  // ---- FIX-DIAG-010 (A-52): the reviewer names the bookable trade -----------------------------

  const tradeOf = async (caseId: string): Promise<unknown> =>
    (
      await inTx((tx) =>
        tx.query<{ trade_code: string | null }>(
          'SELECT trade_code FROM diagnosis.recommendations WHERE diagnostic_case_id = $1',
          [caseId],
        ),
      )
    ).rows.map((r) => r.trade_code);
  /** The constraint a database refusal names (the driver error is the AppError's cause). */
  const constraintOf = async (work: Promise<unknown>): Promise<string> => {
    try {
      await work;
    } catch (error) {
      let current: unknown = error;
      while (typeof current === 'object' && current !== null) {
        const { constraint, cause } = current as { constraint?: unknown; cause?: unknown };
        if (typeof constraint === 'string') return constraint;
        current = cause;
      }
      return 'NO_CONSTRAINT';
    }
    throw new Error('expected a refusal');
  };
  const concludeAudit = async (reviewId: string) =>
    (await auditRowsOf([reviewId])).filter(
      (r) => r.action === 'diagnostic-review.conclude-with-result',
    );

  test('T-01: a trade Supply holds is stored with the result, audited, read back by staff and the household; events are unchanged', async () => {
    const c = await inReview(NO_POLICY);
    const reads = trades.reads;
    await conclude(c.reviewId, c.version, user(c.reviewer), { trade_code: 'HVAC' });
    expect(trades.reads).toBe(reads + 1);
    expect(await tradeOf(c.caseId)).toEqual(['HVAC']);
    const audit = await concludeAudit(c.reviewId);
    expect(audit).toHaveLength(1);
    expect(audit[0]?.after_summary).toMatchObject({ trade_code: 'HVAC' });
    // the household's result: an opaque code, nothing else of booking
    const result = await app.queries.getPreliminaryResult(c.caseId);
    expect(result.trade_code).toBe('HVAC');
    expect(JSON.stringify(result)).not.toMatch(/booking_offer|allowed_windows|urgency/);
    // the reviewer's read-back: what was recorded, with its source (the review) and its time
    const trace = await app.queries.getAITrace(c.caseId);
    expect(trace.results).toHaveLength(1);
    expect(trace.results[0]).toMatchObject({
      recommendation_code: 'TEST_RECOMMENDATION',
      source_type: 'HUMAN_REVIEWED',
      human_review_id: c.reviewId,
      trade_code: 'HVAC',
    });
    expect(Object.keys(trace.results[0] ?? {}).sort()).toEqual([
      'human_review_id',
      'recommendation_code',
      'recommendation_id',
      'recorded_at',
      'source_type',
      'trade_code',
    ]);
    // D-6: the events carry no trade (no consumer reads one; Fulfillment reads at decision time)
    for (const row of await readOutboxEvents(db(), { aggregateId: c.caseId })) {
      expect(JSON.stringify(row.payload_json)).not.toContain('HVAC');
      expect(Object.keys(row.payload_json as object)).not.toContain('trade_code');
    }
  });

  test('T-02: no trade named (absent or null) publishes the result with no trade; the port is not read', async () => {
    for (const body of [{}, { trade_code: null }]) {
      const c = await inReview(NO_POLICY);
      const reads = trades.reads;
      const out = await conclude(c.reviewId, c.version, user(c.reviewer), body);
      expect(out.data.status).toBe('CUSTOMER_DECISION');
      expect(trades.reads).toBe(reads);
      expect(await tradeOf(c.caseId)).toEqual([null]);
      expect((await app.queries.getPreliminaryResult(c.caseId)).trade_code).toBeNull();
      expect((await concludeAudit(c.reviewId))[0]?.after_summary).toMatchObject({
        trade_code: null,
      });
    }
  });

  test('T-03: an unknown code, a malformed code and an unreadable catalog are refused and write nothing', async () => {
    const c = await inReview(NO_POLICY);
    const before = await snapshot(c.caseId, c.reviewId);
    const unknown = await refusal(
      conclude(c.reviewId, c.version, user(c.reviewer), { trade_code: 'ROOFING' }),
    );
    expect([unknown.code, unknown.definition.status, unknown.definition.retryable]).toEqual([
      'DIAGNOSIS_TRADE_UNKNOWN',
      422,
      false,
    ]);
    expect(await snapshot(c.caseId, c.reviewId)).toEqual(before);
    for (const bad of ['hvac', 'HV AC', 7, '']) {
      expect(
        (await refusal(conclude(c.reviewId, c.version, user(c.reviewer), { trade_code: bad })))
          .code,
        String(bad),
      ).toBe('DIAGNOSIS_REQUEST_INVALID');
    }
    expect(await snapshot(c.caseId, c.reviewId)).toEqual(before);
    trades.fail(new Error('supply is down'));
    try {
      const down = await refusal(
        conclude(c.reviewId, c.version, user(c.reviewer), { trade_code: 'HVAC' }),
      );
      expect([down.code, down.definition.status, down.definition.retryable]).toEqual([
        'DIAGNOSIS_TRADE_CATALOG_UNAVAILABLE',
        503,
        true,
      ]);
      // a result with no trade does not need Supply
      expect(await snapshot(c.caseId, c.reviewId)).toEqual(before);
    } finally {
      trades.fail(undefined);
    }
    // the retry succeeds once Supply answers
    await conclude(c.reviewId, c.version, user(c.reviewer), { trade_code: 'HVAC' });
    expect(await tradeOf(c.caseId)).toEqual(['HVAC']);
  });

  test('T-04 (D-4): the named-reviewer refusal comes first, whatever the trade or the catalog says', async () => {
    const c = await inReview(NO_POLICY);
    const before = await snapshot(c.caseId, c.reviewId);
    const other = user(newId());
    expect(
      (await refusal(conclude(c.reviewId, c.version, other, { trade_code: 'ROOFING' }))).code,
    ).toBe('DIAGNOSIS_ACTOR_NOT_PERMITTED');
    trades.fail(new Error('supply is down'));
    try {
      expect(
        (await refusal(conclude(c.reviewId, c.version, other, { trade_code: 'HVAC' }))).code,
      ).toBe('DIAGNOSIS_ACTOR_NOT_PERMITTED');
    } finally {
      trades.fail(undefined);
    }
    // and the evidence floor (A-27) before the trade too
    const bare = await inReview(NO_POLICY, 0);
    expect(
      (
        await refusal(
          conclude(bare.reviewId, bare.version, user(bare.reviewer), { trade_code: 'ROOFING' }),
        )
      ).code,
    ).toBe('DIAGNOSIS_RESULT_EVIDENCE_INSUFFICIENT');
    expect(await snapshot(c.caseId, c.reviewId)).toEqual(before);
  });

  test('T-05: the trade of a published result cannot change: a second conclusion, a replay and a direct update all leave it', async () => {
    const op = newId();
    const c = await inReview(NO_POLICY);
    await conclude(c.reviewId, c.version, user(c.reviewer), { trade_code: 'HVAC' }, op);
    // the same operation replayed with another trade: the committed result, nothing applied again
    const replay = await conclude(
      c.reviewId,
      c.version,
      user(c.reviewer),
      { trade_code: 'PLUMBING' },
      op,
    );
    expect(replay.outcome).toBe('unchanged');
    // a new conclusion of the published case is refused by the state machine
    const now = await caseRow(c.caseId);
    const second = await refusal(
      conclude(c.reviewId, now.version, user(c.reviewer), { trade_code: 'PLUMBING' }),
    );
    expect(['DIAGNOSIS_REVIEW_COMPLETED', 'DIAGNOSIS_INVALID_STATE_TRANSITION']).toContain(
      second.code,
    );
    expect(await tradeOf(c.caseId)).toEqual(['HVAC']);
    // the database guard behind the repository (which has no update path)
    for (const sql of [
      "UPDATE diagnosis.recommendations SET trade_code = 'PLUMBING' WHERE diagnostic_case_id = $1",
      'UPDATE diagnosis.recommendations SET trade_code = NULL WHERE diagnostic_case_id = $1',
    ]) {
      expect(await constraintOf(inTx((tx) => tx.query(sql, [c.caseId])))).toBe(
        'recommendations_trade_code_fixed',
      );
    }
    // an update that leaves the trade alone is not the guard's business
    await inTx((tx) =>
      tx.query(
        'UPDATE diagnosis.recommendations SET recorded_at = recorded_at WHERE diagnostic_case_id = $1',
        [c.caseId],
      ),
    );
    expect(await tradeOf(c.caseId)).toEqual(['HVAC']);
    expect((await app.queries.getPreliminaryResult(c.caseId)).trade_code).toBe('HVAC');
  });

  test('T-06 (D-10): an AI result can never carry a trade, and the ordinary completion takes none', async () => {
    // the table refuses a trade on an AI_INFERRED row, before any key is checked
    const c = await inReview(NO_POLICY);
    expect(
      await constraintOf(
        inTx((tx) =>
          tx.query(
            `INSERT INTO diagnosis.recommendations
               (diagnostic_case_id, ai_analysis_id, recommendation_code, source_type, recorded_at, trade_code)
             VALUES ($1, $2, 'TEST_AI', 'AI_INFERRED', now(), 'HVAC')`,
            [c.caseId, newId()],
          ),
        ),
      ),
    ).toBe('recommendations_trade_source_check');
    // CompleteHumanReview writes no result, so it takes no trade: the closed body refuses it
    const before = await snapshot(c.caseId, c.reviewId);
    const refused = await refusal(
      inTx((tx) =>
        app.commands.completeHumanReview(tx, {
          actor: user(c.reviewer),
          operationId: newId(),
          reviewId: c.reviewId,
          body: { expected_version: c.version, outcome: 'RESULT_READY', trade_code: 'HVAC' },
        }),
      ),
    );
    expect(refused.code).toBe('DIAGNOSIS_REQUEST_INVALID');
    expect(await snapshot(c.caseId, c.reviewId)).toEqual(before);
  });

  test('T-07 (review items 2, 3): the booking read gives the trade only for the authorised property and a served result', async () => {
    const reader = createDiagnosisBookingReader({ database: db() });
    const c = await inReview(NO_POLICY);
    // a case under review: its own property, no trade yet
    expect(await reader.bookingFacts(c.caseId, c.ctx.propertyId)).toEqual({
      status: 'REVIEWING',
      tradeCode: null,
    });
    await conclude(c.reviewId, c.version, user(c.reviewer), { trade_code: 'PLUMBING' });
    expect(await reader.bookingFacts(c.caseId, c.ctx.propertyId)).toEqual({
      status: 'CUSTOMER_DECISION',
      tradeCode: 'PLUMBING',
    });
    // another property, an unknown case and malformed ids are one answer: nothing
    expect(await reader.bookingFacts(c.caseId, newId())).toBeUndefined();
    expect(await reader.bookingFacts(newId(), c.ctx.propertyId)).toBeUndefined();
    expect(await reader.bookingFacts('not-a-uuid', c.ctx.propertyId)).toBeUndefined();
    expect(await reader.bookingFacts(c.caseId, 'not-a-uuid')).toBeUndefined();
    // a result with no trade
    const none = await inReview(NO_POLICY);
    await conclude(none.reviewId, none.version, user(none.reviewer));
    expect((await reader.bookingFacts(none.caseId, none.ctx.propertyId))?.tradeCode).toBeNull();
    // a stop recorded after the result (A-46) takes the trade away, as it takes the result away
    await inTx((tx) =>
      tx.query(
        "UPDATE diagnosis.human_reviews SET outcome = 'SAFETY_ESCALATION' WHERE diagnostic_case_id = $1",
        [c.caseId],
      ),
    );
    expect(await reader.bookingFacts(c.caseId, c.ctx.propertyId)).toEqual({
      status: 'CUSTOMER_DECISION',
      tradeCode: null,
    });
  });
});
