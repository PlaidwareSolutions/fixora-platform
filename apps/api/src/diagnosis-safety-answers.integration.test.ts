import { randomUUID } from 'node:crypto';

import { type ApiClient, createApiClient } from '@fixora/api-client';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import {
  ALLOW_CHECK,
  type DiagnosisActors,
  WORKER_ACTOR,
  asWorker,
  mediaProcessingCase,
  setUpDiagnosisActors,
} from './test-support/diagnosis-actors.js';
import { type IdentityApi, type Principal, startIdentityApi } from './test-support/identity-api.js';
import { SAFETY_QUESTION_KEY, SAFETY_QUESTION_PROMPT } from './test-support/safety-question.js';

/**
 * G-HO-004-1 through the real pipeline, PostgreSQL and the real `Authorizer`, with the generated
 * client as the apps use it: a household answers a safety question with yes while the policy allows
 * the case. The case reaches a reviewer, who reads the question and the answer; nobody else does.
 */
describe('G-HO-004-1: an answered safety question reaches a person over HTTP', () => {
  let api: IdentityApi | undefined;
  let fixtures: DiagnosisActors | undefined;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };
  const who = (kind: 'owner' | 'reviewer' | 'member' | 'stranger' | 'staff'): Principal => {
    const principal = fixtures?.actors[kind].principal;
    if (principal === undefined) throw new Error(`no ${kind}`);
    return principal;
  };
  const as = (kind: Parameters<typeof who>[0] | 'nobody'): ApiClient =>
    createApiClient({
      baseUrl: a().base,
      client: { app: 'operations-web', version: 'test', buildId: 'test' },
      credential: () => (kind === 'nobody' ? undefined : who(kind).token),
    });
  type Answered<R> = { readonly ok: true; readonly data: R } | { readonly ok: false };
  function data<R>(result: Answered<R>): R {
    if (!result.ok) throw new Error(`refused: ${JSON.stringify(result)}`);
    return result.data;
  }
  const key = () => ({ idempotencyKey: randomUUID() });

  /** A case of the owner over HTTP: every question of the server's set answered, then sent. */
  async function sent(danger: boolean): Promise<{ caseId: string; outcome: string }> {
    const owner = as('owner');
    const made = data(
      await owner.call('createDiagnosticCase', {
        body: { property_id: fixtures?.propertyId ?? '' },
        ...key(),
      }),
    );
    const params = { diagnosticId: made.diagnostic_case_id };
    let version = made.version;
    const { questions } = data(await owner.call('getIntakeQuestions', { params }));
    for (const q of questions.filter((one) => one.section === 'safety')) {
      const answer = q.question_key === SAFETY_QUESTION_KEY ? danger : true;
      version = data(
        await owner.call('recordIntakeAnswer', {
          params,
          body: { expected_version: version, question_key: q.question_key, answer },
          ...key(),
        }),
      ).version;
    }
    const submitted = data(
      await owner.call('submitDiagnosticCase', {
        params,
        body: { expected_version: version },
        ...key(),
      }),
    );
    return { caseId: params.diagnosticId, outcome: submitted.safety_check.outcome };
  }
  const refusal = (result: { readonly ok: boolean }) => {
    const failure = (result as { failure?: { status?: number; code?: string } }).failure;
    return [failure?.status, failure?.code];
  };

  beforeAll(async () => {
    api = await startIdentityApi({});
    fixtures = await setUpDiagnosisActors(a());
    a().diagnosis.safety.script(ALLOW_CHECK);
    await a().diagnosis.safetyQuestion.ask((await mediaProcessingCase(a(), fixtures)).caseId);
  });
  beforeEach(() => {
    a().diagnosis.safety.script(ALLOW_CHECK);
  });
  afterAll(async () => {
    await api?.close();
  });

  test('a yes wins over a policy that allows: held, counted, first, read by the reviewer; a no goes on', async () => {
    const calm = await sent(false);
    const yes = await sent(true);
    expect([calm.outcome, yes.outcome]).toEqual(['allow', 'review']);
    const reviewer = as('reviewer');

    // before anybody routed it, it is in the list of held cases and in the count of the staff home
    const held = data(await reviewer.call('listHeldCases', {})).cases;
    expect(held[0]).toMatchObject({
      diagnostic_case_id: yes.caseId,
      safety_answer_attention: 'YES',
    });
    expect(held.map((c) => c.diagnostic_case_id)).not.toContain(calm.caseId);
    const before = data(await reviewer.call('listHumanReviewQueue', {})).safety_answers;
    expect(before.waiting_count).toBe(1);
    expect(before.newest_submitted_at).not.toBeNull();

    // no analysis can start: nothing is decided by a machine
    const submitted = data(
      await as('owner').call('getDiagnosticCase', { params: { diagnosticId: yes.caseId } }),
    );
    const media = await asWorker(a(), (tx) =>
      a().diagnosis.application.commands.startMediaProcessing(tx, {
        actor: WORKER_ACTOR,
        operationId: randomUUID(),
        caseId: yes.caseId,
        expectedVersion: submitted.version,
      }),
    );
    await expect(
      asWorker(a(), (tx) =>
        a().diagnosis.application.commands.startAnalysis(tx, {
          actor: WORKER_ACTOR,
          operationId: randomUUID(),
          caseId: yes.caseId,
          expectedVersion: media.data.version,
        }),
      ),
    ).rejects.toMatchObject({ code: 'DIAGNOSIS_SAFETY_CHECK_NOT_ALLOWED' });

    // the reviewer takes it and reads the question and the answer, the yes first
    const params = { diagnosticId: yes.caseId };
    data(
      await reviewer.call('routeHeldCaseToReview', {
        params,
        body: { expected_version: media.data.version },
        ...key(),
      }),
    );
    const queue = data(await reviewer.call('listHumanReviewQueue', {}));
    expect(queue.reviews[0]).toMatchObject({
      diagnostic_case_id: yes.caseId,
      safety_answer_attention: 'YES',
    });
    const read = data(await reviewer.call('getSafetyAnswers', { params }));
    expect(read.answers[0]).toMatchObject({
      question_key: SAFETY_QUESTION_KEY,
      prompt: SAFETY_QUESTION_PROMPT,
      kind: 'question',
      answer: 'yes',
      attention: 'YES',
      answered_under: { question_set_id: 'test-with-hazard' },
    });
    expect(read.answers.slice(1).map((one) => [one.kind, one.answer, one.attention])).toEqual([
      ['statement', 'yes', null],
      ['statement', 'yes', null],
    ]);

    // nobody else reads them, the household included, and a stranger learns nothing from the refusal
    for (const kind of ['owner', 'member', 'stranger', 'staff'] as const) {
      const [status] = refusal(await as(kind).call('getSafetyAnswers', { params }));
      expect([403, 404], kind).toContain(status);
    }
    expect(refusal(await as('nobody').call('getSafetyAnswers', { params }))[0]).toBe(401);

    // the read is on record, without a question or an answer
    const audit = await a().admin.rows<{ row: string }>(
      "SELECT row_to_json(e)::text AS row FROM platform.audit_events e WHERE action = 'diagnostic-safety-answers.read' AND resource_id = $1",
      [yes.caseId],
    );
    expect(audit).toHaveLength(1);
    const outbox = await a().admin.rows<{ row: string }>(
      'SELECT row_to_json(o)::text AS row FROM platform.outbox_events o WHERE row_to_json(o)::text LIKE $1',
      [`%${yes.caseId}%`],
    );
    expect(outbox.length).toBeGreaterThan(0);
    const quiet = [
      JSON.stringify(a().sink.records),
      ...audit.map((r) => r.row),
      ...outbox.map((r) => r.row),
    ].join('\n');
    for (const word of [SAFETY_QUESTION_KEY, SAFETY_QUESTION_PROMPT, 'placeholder_understood']) {
      expect(quiet).not.toContain(word);
    }
  });

  test('the reviewer reads what an answer was before, over HTTP; the household never does', async () => {
    const owner = as('owner');
    const reviewer = as('reviewer');
    const { caseId } = await sent(true);
    const params = { diagnosticId: caseId };
    const read = async () => data(await owner.call('getDiagnosticCase', { params }));
    const waiting = async () =>
      data(await reviewer.call('listHumanReviewQueue', {})).safety_answers;
    // just sent: counted, and said to be not open yet
    const first = await waiting();
    expect(first.not_ready_count).toBe(1);

    /** The worker's first step, then the reviewer takes the case in: only then the answers open. */
    const route = async () => {
      const media = await asWorker(a(), async (tx) =>
        a().diagnosis.application.commands.startMediaProcessing(tx, {
          actor: WORKER_ACTOR,
          operationId: randomUUID(),
          caseId,
          expectedVersion: (await read()).version,
        }),
      );
      expect(await waiting()).toMatchObject({
        waiting_count: first.waiting_count,
        not_ready_count: 0,
      });
      return data(
        await reviewer.call('routeHeldCaseToReview', {
          params,
          body: { expected_version: media.data.version },
          ...key(),
        }),
      );
    };
    const routed = await route();
    const review = { reviewId: routed.review_id ?? '' };
    const started = data(
      await reviewer.call('startHumanReview', {
        params: review,
        body: { expected_version: routed.version },
        ...key(),
      }),
    );
    data(
      await reviewer.call('completeHumanReview', {
        params: review,
        body: { expected_version: started.case_version, outcome: 'MORE_EVIDENCE_REQUIRED' },
        ...key(),
      }),
    );
    const saved = data(
      await owner.call('recordIntakeAnswer', {
        params,
        body: {
          expected_version: (await read()).version,
          question_key: SAFETY_QUESTION_KEY,
          answer: false,
        },
        ...key(),
      }),
    );
    const again = data(
      await owner.call('submitDiagnosticCase', {
        params,
        body: { expected_version: saved.version },
        ...key(),
      }),
    );
    expect(again.safety_check).toMatchObject({ outcome: 'review', allows_result: false });
    await route();
    const answers = data(await reviewer.call('getSafetyAnswers', { params })).answers;
    expect(answers[0]).toMatchObject({
      question_key: SAFETY_QUESTION_KEY,
      answer: 'no',
      earlier_answers: ['yes'],
      attention: 'YES',
    });
    for (const own of [saved, again, await read()]) {
      expect(JSON.stringify(own)).not.toContain('earlier');
    }
  });

  test('the questions a client reads do not say what an answer means', async () => {
    const made = data(
      await as('owner').call('createDiagnosticCase', {
        body: { property_id: fixtures?.propertyId ?? '' },
        ...key(),
      }),
    );
    const set = data(
      await as('owner').call('getIntakeQuestions', {
        params: { diagnosticId: made.diagnostic_case_id },
      }),
    );
    expect(set.questions.map((q) => q.question_key)).toContain(SAFETY_QUESTION_KEY);
    expect(set.questions.filter((q) => 'meaning' in q)).toEqual([]);
  });

  test('a yes stays in front of a reviewer when the safety policy cannot be read', async () => {
    a().diagnosis.safety.script(new Error('policy store down'));
    const yes = await sent(true);
    expect(yes.outcome).toBe('review');
    const held = data(await as('reviewer').call('listHeldCases', {})).cases;
    expect(held.map((c) => c.diagnostic_case_id)).toContain(yes.caseId);
  });
});
