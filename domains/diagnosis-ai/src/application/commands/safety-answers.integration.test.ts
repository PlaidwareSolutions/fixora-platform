import { randomUUID } from 'node:crypto';

import { recordAuditEvent } from '@fixora/platform-audit';
import { readAuditEvents } from '@fixora/platform-audit/testing';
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
import { readOutboxEvents } from '@fixora/platform-outbox/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import {
  AI_WORKER_KEY,
  type DiagnosisApplication,
  type PropertyContext,
  createDiagnosisApplication,
  createStaticPropertyAccess,
  createStaticSafetyPolicy,
} from '../../contracts/application.js';
import {
  type SafetyAttention,
  safetyAnswerRule,
  safetyAttention,
  type SafetyAnswerValue,
} from '../../domain/value-objects/safety-answers.js';
import { CASE_STATUSES } from '../../domain/value-objects/vocabulary.js';
import {
  type TestHandle,
  closeTestDatabase,
  newId,
  openTestDatabase,
  registerVersions,
  testOutbox,
} from '../../infrastructure/repositories/diagnosis.test-support.js';
import { listCasesNeedingAPerson } from '../../infrastructure/repositories/safety-answer-repository.js';
import { questionSetWithHazards, storeAnswer } from './safety-answers.test-support.js';

/**
 * G-HO-004-1 on a real PostgreSQL through the commands: a yes to a safety question, and one with no
 * readable answer, reach a person whatever the policy or the model says, come first, and are never
 * lost. The questions are test questions; which answers stop a case is not decided here (OD-W2-04).
 */
const worker = { type: 'system', id: systemActorId(AI_WORKER_KEY) } as const;
const ALLOW = {
  policyName: 'diagnosis.safety-check',
  policyVersion: 'v1',
  outcome: 'allow',
  reasonCodes: ['NO_REVIEW_REQUIRED_BY_VERSION'],
} as const;
const DENY = { ...ALLOW, outcome: 'deny', reasonCodes: ['TEST_REASON'] } as const;
const REVIEW = { ...ALLOW, outcome: 'review', reasonCodes: ['TEST_REVIEW'] } as const;
const set = questionSetWithHazards();
/** The confirmation of the capture step: stored with the answers, not a safety question. */
const PEOPLE = 'people_in_frame_agreed';
const questions = { ...set, confirmationKeys: [PEOPLE] };
const CALM = {
  placeholder_understood_emergency: true,
  placeholder_understood_not_watched: true,
  test_hazard_one: false,
  test_hazard_two: false,
};
const without = (key: string): Record<string, unknown> =>
  Object.fromEntries(Object.entries(CALM).filter(([k]) => k !== key));
const YES = { ...CALM, test_hazard_two: true };
const ctx = (): PropertyContext => ({
  propertyId: newId(),
  householdId: newId(),
  version: 3,
  scope: { geography: {} },
  archived: false,
  hasEquipment: () => Promise.resolve(true),
});

describe('G-HO-004-1: a safety answer reaches a person', () => {
  let handle: TestHandle | undefined;
  let app!: DiagnosisApplication;
  const safety = createStaticSafetyPolicy();
  const sink = createMemorySink();
  const identity = {
    service_name: 'fixora-api',
    service_version: 'test',
    environment: 'development',
  } as const;
  const logger = createLogger({ identity, sink, level: 'debug' });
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
  const codeOf = async (work: Promise<unknown>): Promise<string> => {
    try {
      await work;
    } catch (error) {
      if (isAppError(error)) return error.code;
      throw error;
    }
    return 'NO_REFUSAL';
  };

  beforeAll(async () => {
    handle = await openTestDatabase(testing);
    app = createDiagnosisApplication({
      database: db(),
      outbox: testOutbox(),
      logger,
      telemetry: createTelemetry({ identity, exporter: createMemoryExporter() }),
      governance: {
        settings: {
          maxEvidenceReturns: 5,
          maxWaitSeconds: null,
          approvedRecommendationCodes: ['TEST_RECOMMENDATION'],
        },
        mediaLimits: null,
        intakeQuestions: set,
      },
      safety,
      propertyAccess: createStaticPropertyAccess(),
      audit: (tx, input) => {
        auditActors.add(input.actor.id);
        return recordAuditEvent(tx, input);
      },
    });
  });
  afterAll(async () => {
    await closeTestDatabase(handle);
  });
  beforeEach(async () => {
    safety.script(ALLOW);
    // the lists and the count are about every case, so each test starts from none that waits
    await inTx((tx) =>
      tx.query(
        "UPDATE diagnosis.diagnostic_cases SET status = 'CANCELLED' WHERE status <> 'CLOSED'",
      ),
    );
  });

  async function draft(answers: Record<string, unknown>) {
    const userId = newId();
    const context = ctx();
    const created = await inTx((tx) =>
      app.commands.createDiagnosticCase(tx, {
        actor: user(userId),
        body: {},
        propertyContext: context,
      }),
    );
    const caseId = created.data.diagnostic_case_id;
    let version = created.data.version;
    for (const [question_key, answer] of Object.entries(answers)) {
      const saved = await inTx((tx) =>
        app.commands.recordIntakeAnswer(tx, {
          actor: user(userId),
          operationId: newId(),
          caseId,
          body: { expected_version: version, question_key, answer },
        }),
      );
      version = saved.data.version;
    }
    return { userId, caseId, context, version };
  }
  const submit = (c: Awaited<ReturnType<typeof draft>>) =>
    inTx((tx) =>
      app.commands.submitDiagnosticCase(tx, {
        actor: user(c.userId),
        operationId: newId(),
        caseId: c.caseId,
        body: { expected_version: c.version },
        propertyContext: c.context,
      }),
    );
  async function submitted(answers: Record<string, unknown>) {
    const c = await draft(answers);
    const out = await submit(c);
    return { ...c, version: out.data.version, check: out.data.safety_check };
  }
  interface Case {
    readonly caseId: string;
    readonly version: number;
  }
  const step = async (c: Case, command: 'startMediaProcessing' | 'startAnalysis') =>
    (
      await inTx((tx) =>
        app.commands[command](tx, {
          actor: worker,
          operationId: newId(),
          caseId: c.caseId,
          expectedVersion: c.version,
        }),
      )
    ).data.version;
  const processed = async (answers: Record<string, unknown>) => {
    const c = await submitted(answers);
    return { ...c, version: await step(c, 'startMediaProcessing') };
  };
  /** A yes stored in a case the release before this one had already let through. */
  const storeYes = (caseId: string) =>
    inTx((tx) => storeAnswer(tx, caseId, 'test_hazard_two', true));
  async function analysed(c: Case, outcome: string) {
    const versions = await inTx((tx) => registerVersions(tx));
    return (
      await inTx((tx) =>
        app.commands.recordAIAnalysis(tx, {
          actor: worker,
          operationId: newId(),
          caseId: c.caseId,
          expectedVersion: c.version,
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
      )
    ).data;
  }
  const route = (c: Case) =>
    inTx((tx) =>
      app.commands.routeHeldCaseToReview(tx, {
        actor: worker,
        operationId: newId(),
        caseId: c.caseId,
        body: { expected_version: c.version },
      }),
    );
  /** Inside a request, because the read writes an audit row. */
  const readAnswers = (caseId: string) =>
    runWithContext({ correlation_id: randomUUID(), request_id: randomUUID() }, () =>
      app.queries.getSafetyAnswers({ caseId, actor: user(newId()) }),
    );
  const queue = (limit?: number) => app.queries.listHumanReviewQueue(limit);
  /** What the list of held cases says of one: why its answers need a person, and why it is held. */
  const heldAs = async (caseId: string) => {
    const held = (await app.queries.listHeldCases()).cases.find(
      (h) => h.diagnostic_case_id === caseId,
    );
    return [held?.status, held?.safety_answer_attention, held?.hold_reasons];
  };
  const waiting = async () => (await queue()).safety_answers.waiting_count;

  test('a yes wins over a policy that allows: before the camera, at the submit and at the analysis', async () => {
    const c = await draft(YES);
    const before = await inTx((tx) =>
      app.commands.checkCaseSafety(tx, {
        actor: user(c.userId),
        operationId: newId(),
        caseId: c.caseId,
        body: {},
        propertyContext: c.context,
      }),
    );
    expect(before.data.safety_check).toEqual({
      outcome: 'review',
      allows_result: false,
      reason_codes: ['NO_REVIEW_REQUIRED_BY_VERSION', 'SAFETY_ANSWER_NEEDS_PERSON'],
    });
    const out = await submit(c);
    expect(out.data.safety_check).toMatchObject({ outcome: 'review', allows_result: false });
    const version = await step({ ...c, version: out.data.version }, 'startMediaProcessing');
    expect(await codeOf(step({ ...c, version }, 'startAnalysis'))).toBe(
      'DIAGNOSIS_SAFETY_CHECK_NOT_ALLOWED',
    );
    const plan = await app.queries.getOrchestrationPlan({ actor: worker, caseId: c.caseId });
    expect(plan.safety_hold).toBe('HELD_FOR_PERSON');
    // the household is told that a person reviews it, with the wording that already exists
    expect((await app.queries.getAnalysisStatus(c.caseId)).safety_notice).toContain('911');
  });

  test('all answered and no yes: the policy decides alone, as before', async () => {
    for (const answers of [CALM, { ...CALM, placeholder_understood_emergency: false }]) {
      const c = await processed(answers);
      expect(c.check).toEqual({
        outcome: 'allow',
        allows_result: true,
        reason_codes: ['NO_REVIEW_REQUIRED_BY_VERSION'],
      });
      expect(await step(c, 'startAnalysis')).toBeGreaterThan(c.version);
    }
    expect(await waiting()).toBe(0);
  });

  test('a missing and an unreadable answer reach a person as well, without the notice of a yes', async () => {
    const missing = without('test_hazard_one');
    for (const answers of [missing, { ...CALM, test_hazard_one: 'maybe' }]) {
      const c = await processed(answers);
      expect(c.check).toMatchObject({ outcome: 'review', allows_result: false });
      const held = (await app.queries.listHeldCases()).cases.find(
        (h) => h.diagnostic_case_id === c.caseId,
      );
      expect(held?.safety_answer_attention).toBe('UNCLEAR');
    }
    expect(await waiting()).toBe(0);
  });

  test('a deny stays a deny and a review keeps its own reason beside the answer', async () => {
    safety.script(DENY);
    const denied = await submitted(YES);
    expect(denied.check).toEqual({
      outcome: 'deny',
      allows_result: false,
      reason_codes: ['TEST_REASON'],
    });
    safety.script(REVIEW);
    const c = await processed(YES);
    expect(c.check.reason_codes).toEqual(['TEST_REVIEW']);
    expect(await heldAs(c.caseId)).toEqual([
      'MEDIA_PROCESSING',
      'YES',
      ['SAFETY_POLICY_REVIEW_REQUIRED'],
    ]);
    // refused by its policy, still in SUBMITTED, and still seen
    expect(await heldAs(denied.caseId)).toEqual(['SUBMITTED', 'YES', ['SAFETY_CHECK_REFUSED']]);
    expect(await waiting()).toBe(2);
  });

  test('the policy cannot be read: a yes goes to a person, any other case waits for it', async () => {
    safety.script(new Error('policy source down'));
    const c = await processed(YES);
    expect(c.check).toEqual({
      outcome: 'review',
      allows_result: false,
      reason_codes: ['SAFETY_POLICY_NOT_READ', 'SAFETY_ANSWER_NEEDS_PERSON'],
    });
    // it does not claim that no policy is active: nobody could read whether there is one
    expect(await heldAs(c.caseId)).toEqual([
      'MEDIA_PROCESSING',
      'YES',
      ['SAFETY_POLICY_REVIEW_REQUIRED'],
    ]);
    expect(await codeOf(submitted(CALM))).toBe('DIAGNOSIS_SAFETY_POLICY_UNAVAILABLE');
  });

  test('a case stored as allowed before the answers counted is held now, in every state it can wait in', async () => {
    const media = await processed(CALM);
    const ready = await processed(CALM);
    const result = await analysed(
      { ...ready, version: await step(ready, 'startAnalysis') },
      'RESULT_READY',
    );
    expect(result.status).toBe('PRELIMINARY_RESULT_READY');
    await storeYes(media.caseId);
    await storeYes(ready.caseId);

    expect(await waiting()).toBe(2);
    const held = (await app.queries.listHeldCases()).cases;
    expect(held.map((h) => [h.diagnostic_case_id, h.status, h.safety_answer_attention])).toEqual([
      [media.caseId, 'MEDIA_PROCESSING', 'YES'],
      [ready.caseId, 'PRELIMINARY_RESULT_READY', 'YES'],
    ]);
    expect(await codeOf(step(media, 'startAnalysis'))).toBe('DIAGNOSIS_SAFETY_CHECK_NOT_ALLOWED');
    // the model's own result is not published
    expect(
      await codeOf(
        inTx((tx) =>
          app.commands.publishPreliminaryResult(tx, {
            actor: worker,
            operationId: newId(),
            caseId: ready.caseId,
            expectedVersion: result.version,
            recommendationCode: 'TEST_RECOMMENDATION',
          }),
        ),
      ),
    ).toBe('DIAGNOSIS_SAFETY_CHECK_NOT_ALLOWED');
    const routed = [
      await route(media),
      await route({ caseId: ready.caseId, version: result.version }),
    ];
    expect(routed.map((r) => r.data.status)).toEqual(['REVIEW_REQUIRED', 'REVIEW_REQUIRED']);
    // nothing stored was changed: the checks still say what was decided then
    const checks = await inTx((tx) =>
      tx.query<{ outcome: string }>(
        'SELECT outcome FROM diagnosis.safety_checks WHERE diagnostic_case_id = ANY ($1::uuid[])',
        [[media.caseId, ready.caseId]],
      ),
    );
    expect(checks.rows.map((r) => r.outcome)).toEqual(['allow', 'allow']);
  });

  test('a yes wins over the model: neither a result nor a return for more photos', async () => {
    for (const outcome of ['RESULT_READY', 'MORE_EVIDENCE_REQUIRED']) {
      const c = await processed(CALM);
      const version = await step(c, 'startAnalysis');
      await storeYes(c.caseId);
      const out = await analysed({ caseId: c.caseId, version }, outcome);
      expect(out.status, outcome).toBe('REVIEW_REQUIRED');
      expect(out.review_id, outcome).not.toBeNull();
    }
  });

  test('a yes comes first, then an unclear answer, also when the limit is smaller than the queue', async () => {
    safety.script(REVIEW);
    const calm = [await processed(CALM), await processed(CALM)];
    const unclear = await processed({ ...CALM, test_hazard_one: 'maybe' });
    const yes = await processed(YES);
    // read before they are routed: the list of held cases has the same order
    expect((await app.queries.listHeldCases(1)).cases.map((h) => h.diagnostic_case_id)).toEqual([
      yes.caseId,
    ]);
    const order = [...calm, unclear, yes];
    for (const c of order) await route(c);
    const all = (await queue()).reviews;
    expect(all.map((r) => r.diagnostic_case_id)).toEqual(
      [yes, unclear, ...calm].map((c) => c.caseId),
    );
    expect(all.map((r) => r.safety_answer_attention)).toEqual(['YES', 'UNCLEAR', null, null]);
    expect((await queue(1)).reviews.map((r) => r.diagnostic_case_id)).toEqual([yes.caseId]);
    // counted however short the list is
    expect((await queue(1)).safety_answers.waiting_count).toBe(1);
  });

  test('the count holds until a reviewer takes the case, and its time does not move with the case', async () => {
    const c = await submitted(YES);
    const first = (await queue()).safety_answers;
    expect(first.waiting_count).toBe(1);
    expect(first.newest_submitted_at).not.toBeNull();
    // just sent, there is nothing to open yet; from the next step on a reviewer can take it
    expect(first.not_ready_count).toBe(1);
    const version = await step(c, 'startMediaProcessing');
    const ready = { ...first, not_ready_count: 0 };
    expect((await queue()).safety_answers).toEqual(ready);
    const routed = await route({ caseId: c.caseId, version });
    expect((await queue()).safety_answers).toEqual(ready);
    await inTx((tx) =>
      app.commands.startHumanReview(tx, {
        actor: user(newId()),
        operationId: newId(),
        reviewId: String(routed.data.review_id),
        body: { expected_version: routed.data.version },
      }),
    );
    expect((await queue()).safety_answers).toEqual({
      waiting_count: 0,
      not_ready_count: 0,
      newest_submitted_at: null,
    });
    expect((await queue()).reviews[0]?.safety_answer_attention).toBe('YES');
  });

  test('a draft is not shown: its answers were not sent', async () => {
    await draft(YES);
    expect(await waiting()).toBe(0);
    expect((await app.queries.listHeldCases()).cases).toEqual([]);
  });

  test('the reviewer reads each question with its answer and the set it was given under', async () => {
    const c = await processed(YES);
    await inTx((tx) => storeAnswer(tx, c.caseId, 'old_question', true));
    const read = () => readAnswers(c.caseId);
    // only while the case waits for or is under review
    expect(await codeOf(read())).toBe('DIAGNOSIS_CASE_NOT_UNDER_REVIEW');
    await route(c);
    const out = await read();
    expect(out).toMatchObject({
      diagnostic_case_id: c.caseId,
      question_set_id: 'intake-test-hazards',
      question_set_version: 7,
    });
    expect(out.answers).toHaveLength(5);
    expect(out.answers[0]).toMatchObject({
      question_key: 'test_hazard_two',
      prompt: 'Test question two?',
      kind: 'question',
      answer: 'yes',
      attention: 'YES',
      answered_under: { question_set_id: 'intake-test-hazards', question_set_version: 7 },
    });
    // an answer from before the set was recorded says so, and is not hidden
    expect(out.answers[1]).toMatchObject({
      question_key: 'old_question',
      prompt: null,
      kind: 'unknown',
      attention: 'YES',
      answered_under: null,
    });
  });

  describe('the safety answers of a case stay with it', () => {
    async function givenBack(c: Case) {
      const routed = await route(c);
      const reviewer = user(newId());
      const reviewId = String(routed.data.review_id);
      const started = await inTx((tx) =>
        app.commands.startHumanReview(tx, {
          actor: reviewer,
          operationId: newId(),
          reviewId,
          body: { expected_version: routed.data.version },
        }),
      );
      await inTx((tx) =>
        app.commands.completeHumanReview(tx, {
          actor: reviewer,
          operationId: newId(),
          reviewId,
          body: {
            expected_version: started.data.case_version,
            outcome: 'MORE_EVIDENCE_REQUIRED',
          },
        }),
      );
      const now = await app.queries.getDiagnosticCase(c.caseId);
      expect(now.status).toBe('DRAFT');
      return now.version;
    }
    const answer = async (c: Case & { readonly userId: string }, key: string, value: unknown) =>
      (
        await inTx((tx) =>
          app.commands.recordIntakeAnswer(tx, {
            actor: user(c.userId),
            operationId: newId(),
            caseId: c.caseId,
            body: { expected_version: c.version, question_key: key, answer: value },
          }),
        )
      ).data.version;

    /** Whatever the check stored for the case said, the rule is the same. */
    const FIRST: Readonly<Record<string, () => Promise<Awaited<ReturnType<typeof processed>>>>> = {
      'the policy allowed it': () => processed(YES),
      'the policy asked for a person': () => {
        safety.script(REVIEW);
        return processed(YES);
      },
      'no policy was active': () => {
        safety.scriptNoActivePolicy();
        return processed(YES);
      },
      'it was stored as allowed before the answers counted': async () => {
        const c = await processed(CALM);
        await storeYes(c.caseId);
        return c;
      },
    };
    for (const [what, first] of Object.entries(FIRST)) {
      test(`${what}: a person decides the case, at every step`, async () => {
        const c = await first();
        safety.script(ALLOW);
        let version = await givenBack(c);
        version = await answer({ ...c, version }, 'test_hazard_two', false);
        const checked = await inTx((tx) =>
          app.commands.checkCaseSafety(tx, {
            actor: user(c.userId),
            operationId: newId(),
            caseId: c.caseId,
            body: {},
            propertyContext: c.context,
          }),
        );
        expect(checked.data.safety_check.outcome).toBe('review');
        const sent = await submit({ ...c, version });
        expect(sent.data.safety_check).toMatchObject({ outcome: 'review', allows_result: false });
        version = await step(
          { caseId: c.caseId, version: sent.data.version },
          'startMediaProcessing',
        );
        expect(await codeOf(step({ caseId: c.caseId, version }, 'startAnalysis'))).toBe(
          'DIAGNOSIS_SAFETY_CHECK_NOT_ALLOWED',
        );
        expect(await waiting()).toBe(1);
        expect((await app.queries.listHeldCases()).cases[0]).toMatchObject({
          diagnostic_case_id: c.caseId,
          safety_answer_attention: 'YES',
        });
        const routed = await route({ caseId: c.caseId, version });
        // the reviewer reads both
        expect((await readAnswers(c.caseId)).answers[0]).toMatchObject({
          question_key: 'test_hazard_two',
          answer: 'no',
          earlier_answers: ['yes'],
          attention: 'YES',
        });
        // a person can decide it: nothing but the evidence floor (one usable photo) is asked of the case
        const photo = newId();
        await inTx((tx) =>
          tx.query(
            `INSERT INTO diagnosis.media_assets (id, owner_entity_id, bucket, object_key, content_type,
               size_bytes, retention_policy, uploaded_by, uploaded_at, verified_at, processing_status)
             VALUES ($1, $2, 'test-bucket', $3, 'image/jpeg', 5, 'DIAGNOSTIC_RAW_MEDIA', $4, now(), now(), 'PROCESSED')`,
            [photo, c.caseId, `diagnostics/${c.caseId}/original/${photo}`, c.userId],
          ),
        );
        const reviewer = user(newId());
        const taken = await inTx((tx) =>
          app.commands.startHumanReview(tx, {
            actor: reviewer,
            operationId: newId(),
            reviewId: String(routed.data.review_id),
            body: { expected_version: routed.data.version },
          }),
        );
        const decided = await inTx((tx) =>
          app.commands.concludeHeldCaseWithResult(tx, {
            actor: reviewer,
            operationId: newId(),
            reviewId: String(routed.data.review_id),
            body: {
              expected_version: taken.data.case_version,
              recommendation_code: 'TEST_RECOMMENDATION',
            },
          }),
        );
        expect(decided.data.status).toBe('CUSTOMER_DECISION');
      });
    }

    test('a late analysis and a late result go to a person as well', async () => {
      for (const status of ['ANALYZING', 'PRELIMINARY_RESULT_READY'] as const) {
        const c = await processed(YES);
        let version = await answer({ ...c, version: await givenBack(c) }, 'test_hazard_two', false);
        version = (await submit({ ...c, version })).data.version;
        // the state is forced: no command leads there
        await inTx((tx) =>
          tx.query('UPDATE diagnosis.diagnostic_cases SET status = $2 WHERE id = $1', [
            c.caseId,
            status,
          ]),
        );
        if (status === 'ANALYZING') {
          const out = await analysed({ caseId: c.caseId, version }, 'RESULT_READY');
          expect(out.status).toBe('REVIEW_REQUIRED');
          continue;
        }
        expect(
          await codeOf(
            inTx((tx) =>
              app.commands.publishPreliminaryResult(tx, {
                actor: worker,
                operationId: newId(),
                caseId: c.caseId,
                expectedVersion: version,
                recommendationCode: 'TEST_RECOMMENDATION',
              }),
            ),
          ),
        ).toBe('DIAGNOSIS_SAFETY_CHECK_NOT_ALLOWED');
      }
    });

    test('a stored allow of an earlier release is read together with what an answer was before', async () => {
      const media = await processed(CALM);
      const ready = await processed(CALM);
      const result = await analysed(
        { ...ready, version: await step(ready, 'startAnalysis') },
        'RESULT_READY',
      );
      for (const { caseId } of [media, ready]) {
        const { rows } = await inTx((tx) =>
          tx.query<{ answer: unknown; outcome: string }>(
            `UPDATE diagnosis.intake_answers a SET earlier_answers = ARRAY['yes']
             FROM diagnosis.safety_checks s
             WHERE a.diagnostic_case_id = $1 AND a.question_key = 'test_hazard_two'
               AND s.diagnostic_case_id = a.diagnostic_case_id
             RETURNING a.answer, s.outcome`,
            [caseId],
          ),
        );
        // the current answer and the stored check both look calm
        expect(rows).toEqual([{ answer: false, outcome: 'allow' }]);
      }
      expect(await codeOf(step(media, 'startAnalysis'))).toBe('DIAGNOSIS_SAFETY_CHECK_NOT_ALLOWED');
      expect(
        await codeOf(
          inTx((tx) =>
            app.commands.publishPreliminaryResult(tx, {
              actor: worker,
              operationId: newId(),
              caseId: ready.caseId,
              expectedVersion: result.version,
              recommendationCode: 'TEST_RECOMMENDATION',
            }),
          ),
        ),
      ).toBe('DIAGNOSIS_SAFETY_CHECK_NOT_ALLOWED');
      expect(await waiting()).toBe(2);
      const routed = [
        await route(media),
        await route({ caseId: ready.caseId, version: result.version }),
      ];
      expect(routed.map((r) => r.data.status)).toEqual(['REVIEW_REQUIRED', 'REVIEW_REQUIRED']);
    });

    test('a safety question without an answer at the first submit counts as unclear', async () => {
      const c = await processed(without('test_hazard_one'));
      expect(c.check.outcome).toBe('review');
      const version = await answer({ ...c, version: await givenBack(c) }, 'test_hazard_one', false);
      const sent = await submit({ ...c, version });
      expect(sent.data.safety_check.outcome).toBe('review');
      expect(await heldAs(c.caseId)).toEqual([
        'SUBMITTED',
        'UNCLEAR',
        ['SAFETY_POLICY_REVIEW_REQUIRED'],
      ]);
    });

    test('each earlier answer is kept once, as a word; a draft that was never sent keeps none', async () => {
      const earlier = async (caseId: string) =>
        (
          await inTx((tx) =>
            tx.query<{ question_key: string; earlier_answers: string[] | null }>(
              'SELECT question_key, earlier_answers FROM diagnosis.intake_answers WHERE diagnostic_case_id = $1 AND earlier_answers IS NOT NULL',
              [caseId],
            ),
          )
        ).rows;
      const fresh = await draft(YES);
      await answer(fresh, 'test_hazard_two', false);
      expect(await earlier(fresh.caseId)).toEqual([]);

      safety.script(REVIEW);
      const c = await processed({ ...CALM, placeholder_issue_description: 'first words' });
      let version = await givenBack(c);
      // the same answer again is no change; the app sends them all when the household goes on
      version = await answer({ ...c, version }, 'test_hazard_two', false);
      expect(await earlier(c.caseId)).toEqual([]);
      for (const value of [true, false, true, 'text', false]) {
        version = await answer({ ...c, version }, 'test_hazard_two', value);
      }
      await answer({ ...c, version }, 'placeholder_issue_description', 'other words');
      const rows = await earlier(c.caseId);
      expect(rows.find((r) => r.question_key === 'test_hazard_two')?.earlier_answers).toEqual([
        'no',
        'yes',
        'unreadable',
      ]);
      expect(JSON.stringify(rows)).not.toContain('words');
    });

    test('an ordinary case given back and sent again goes on', async () => {
      safety.script(REVIEW);
      const c = await processed(CALM);
      const version = await answer({ ...c, version: await givenBack(c) }, PEOPLE, true);
      safety.script(ALLOW);
      const sent = await submit({ ...c, version });
      expect(sent.data.safety_check.outcome).toBe('allow');
      expect(await waiting()).toBe(0);
    });
  });

  test('an ordinary case with photos is not held: the people confirmation is no safety answer', async () => {
    const c = await processed({ ...CALM, [PEOPLE]: true });
    expect(c.check.outcome).toBe('allow');
    await step(c, 'startAnalysis');
    expect(await waiting()).toBe(0);
    expect((await app.queries.listHeldCases()).cases).toEqual([]);
  });

  test('no answer reaches a log line, an event or an audit row', async () => {
    sink.clear();
    const marker = 'needle-safety-answer-5c1';
    const c = await processed({ ...YES, test_hazard_one: marker });
    await route(c);
    await readAnswers(c.caseId);
    await queue();
    const events = await readOutboxEvents(db(), { aggregateId: c.caseId });
    expect(events.length).toBeGreaterThan(2);
    const audits = (
      await Promise.all([...auditActors].map((actorId) => readAuditEvents(db(), { actorId })))
    )
      .flat()
      .filter((row) => row.resource_id === c.caseId);
    expect(audits.map((row) => row.action)).toContain('diagnostic-safety-answers.read');
    for (const written of [sink.records, events, audits]) {
      const text = JSON.stringify(written);
      expect(text).not.toContain(marker);
      for (const word of ['test_hazard', 'Test question']) {
        expect(text).not.toContain(word);
      }
    }
  });

  test('the database and the code agree on what needs a person', async () => {
    // seven, against six keys: every key meets every one of them
    const EARLIER: readonly (readonly SafetyAnswerValue[] | null)[] = [
      null,
      ['yes'],
      ['no'],
      ['unanswered'],
      ['unreadable'],
      ['no', 'yes'],
      ['no', 'unanswered'],
    ];
    const values: readonly unknown[] = [true, false, 'yes', 1, { a: true }, undefined, false];
    const cases = new Map<string, SafetyAttention | null>();
    for (const one of values) {
      for (const key of [
        'test_hazard_one',
        'placeholder_understood_emergency',
        'old_question',
        PEOPLE,
        'people_in_frame_confirmed',
        'placeholder_intake_3',
      ]) {
        const all: Record<string, unknown> = {
          ...CALM,
          placeholder_issue_description: 'text',
          [key]: one,
        };
        const answers = Object.fromEntries(
          Object.entries(all).filter(([, answer]) => answer !== undefined),
        );
        const c = await draft(answers);
        const earlier = EARLIER[cases.size % EARLIER.length] ?? null;
        if (Object.hasOwn(answers, key)) {
          await inTx((tx) =>
            tx.query(
              'UPDATE diagnosis.intake_answers SET earlier_answers = $3 WHERE diagnostic_case_id = $1 AND question_key = $2',
              [c.caseId, key, earlier],
            ),
          );
        }
        cases.set(
          c.caseId,
          safetyAttention(
            questions,
            Object.entries(answers).map(([questionKey, answer]) => ({
              questionKey,
              answer,
              ...(questionKey === key && earlier !== null ? { earlier } : {}),
            })),
          ),
        );
      }
    }
    const listed = await inTx((tx) =>
      listCasesNeedingAPerson(tx, CASE_STATUSES, safetyAnswerRule(questions), 1000),
    );
    const got = listed.map((c) => c.id).filter((id) => cases.has(id));
    const want = (attention: SafetyAttention) =>
      [...cases].filter(([, a]) => a === attention).map(([id]) => id);
    expect(new Set(got.slice(0, want('YES').length))).toEqual(new Set(want('YES')));
    expect(new Set(got)).toEqual(new Set([...want('YES'), ...want('UNCLEAR')]));
    expect(want('YES').length).toBeGreaterThan(4);
    expect(want('UNCLEAR').length).toBeGreaterThan(4);
    expect([...cases.values()].filter((a) => a === null).length).toBeGreaterThan(3);
  });
});
