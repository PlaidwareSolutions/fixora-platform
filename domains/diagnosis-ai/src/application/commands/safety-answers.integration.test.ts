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
    const version = await step(c, 'startMediaProcessing');
    const routed = await route({ caseId: c.caseId, version });
    expect((await queue()).safety_answers).toEqual(first);
    await inTx((tx) =>
      app.commands.startHumanReview(tx, {
        actor: user(newId()),
        operationId: newId(),
        reviewId: String(routed.data.review_id),
        body: { expected_version: routed.data.version },
      }),
    );
    expect((await queue()).safety_answers).toEqual({ waiting_count: 0, newest_submitted_at: null });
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
    const values: readonly unknown[] = [true, false, 'yes', 1, { a: true }, undefined];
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
        cases.set(
          c.caseId,
          safetyAttention(
            questions,
            Object.entries(answers).map(([questionKey, answer]) => ({ questionKey, answer })),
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
    expect(want('YES')).toHaveLength(2);
    expect([...cases.values()].filter((a) => a === null).length).toBeGreaterThan(3);
  });
});
