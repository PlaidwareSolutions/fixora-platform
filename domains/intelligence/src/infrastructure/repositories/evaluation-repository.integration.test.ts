import * as testing from '@fixora/platform-database/testing';
import { createMemorySink } from '@fixora/platform-observability';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { evaluationRepository as evaluations } from './evaluation-repository.js';
import {
  NEEDLE_CASE,
  NEEDLE_USER,
  appRejection,
  at,
  later,
  newId,
  newPrediction,
  refusal,
  useTestDatabase,
} from './intelligence.test-support.js';
import { operationRepository as operations } from './operation-repository.js';

/**
 * AC-2 of FIX-INT-001: the ModelEvaluation aggregate and the operation keys against a real
 * PostgreSQL (decisions D-1, D-11, D-13, D-18; invariant 5; OD-W9-14), and the log rule: no person
 * or case reference reaches a log line, even when a write is refused. The four stages are recorded
 * separately, each once, with its own source event; a person's records are deletable for the
 * withdrawal and erasure paths of FIX-INT-004.
 */
describe('FIX-INT-001: the evaluation and operation repositories', () => {
  const sink = createMemorySink();
  const { inTx } = useTestDatabase(testing, { beforeAll, afterAll }, sink);

  const review = () => ({ code: 'RESULT_READY', sourceEventId: newId(), at: later(30) });

  test('a prediction is recorded once per prediction event, with its consent-read instant and structured fields only', async () => {
    const input = newPrediction();
    const first = await inTx((tx) => evaluations.recordPrediction(tx, input));
    expect(first.created).toBe(true);
    expect(first.evaluation).toMatchObject({
      diagnosticCaseId: input.diagnosticCaseId,
      subjectUserId: input.subjectUserId,
      consentCheckedAt: at,
      prediction: input.prediction,
      humanReview: null,
      technicianConfirmation: null,
      finalOutcome: null,
    });
    const redelivered = await inTx((tx) =>
      evaluations.recordPrediction(tx, { ...input, consentCheckedAt: later(1) }),
    );
    expect(redelivered).toEqual({ evaluation: first.evaluation, created: false });
    expect(
      await inTx((tx) => evaluations.listEvaluationsOfCase(tx, input.diagnosticCaseId)),
    ).toEqual([first.evaluation]);
    // a later analysis of the same case is another evaluation
    const reanalysis = await inTx((tx) =>
      evaluations.recordPrediction(tx, {
        ...input,
        prediction: { ...input.prediction, sourceEventId: newId(), at: later(60) },
      }),
    );
    expect(reanalysis.created).toBe(true);
    for (const [overrides, message] of [
      [
        { prediction: { ...input.prediction, outcome: 'the furnace is broken' } },
        /prediction\.outcome/,
      ],
      [{ prediction: { ...input.prediction, confidence: 1.5 } }, /prediction\.confidence/],
      [
        { prediction: { ...input.prediction, classification: 'Igniter failure' } },
        /prediction\.classification/,
      ],
    ] as const) {
      await expect(
        inTx((tx) => evaluations.recordPrediction(tx, newPrediction(overrides))),
      ).rejects.toThrow(message);
    }
    const confidence = await refusal(
      inTx((tx) =>
        tx.query(
          `INSERT INTO intelligence.model_evaluations
             (diagnostic_case_id, subject_user_id, consent_checked_at, prediction_outcome,
              prediction_confidence, prediction_source_event_id, predicted_at)
           VALUES (gen_random_uuid(), gen_random_uuid(), now(), 'RESULT_READY', 2,
              gen_random_uuid(), now())`,
        ),
      ),
    );
    expect(confidence.constraint).toBe('model_evaluations_prediction_confidence_check');
  });

  test('invariant 5: each later stage is recorded once in its own columns; a redelivery records nothing; another value conflicts', async () => {
    const { evaluation } = await inTx((tx) => evaluations.recordPrediction(tx, newPrediction()));
    const humanReview = review();
    const reviewed = await inTx((tx) =>
      evaluations.recordStage(tx, evaluation.id, 'humanReview', humanReview),
    );
    expect(reviewed.recorded).toBe(true);
    expect(reviewed.evaluation).toMatchObject({
      prediction: evaluation.prediction,
      humanReview,
      technicianConfirmation: null,
      finalOutcome: null,
    });
    const same = await inTx((tx) =>
      evaluations.recordStage(tx, evaluation.id, 'humanReview', humanReview),
    );
    expect(same).toEqual({ evaluation: reviewed.evaluation, recorded: false });
    const other = await appRejection(
      inTx((tx) =>
        evaluations.recordStage(tx, evaluation.id, 'humanReview', {
          ...humanReview,
          code: 'SAFETY_ESCALATION',
        }),
      ),
    );
    expect(other.code).toBe('INTELLIGENCE_WRITE_CONFLICT');
    // the technician and the outcome stages are independent of the review and of each other
    const finding = { code: 'IGNITER_REPLACED', sourceEventId: newId(), at: later(600) };
    const outcome = { code: 'RESOLVED', sourceEventId: newId(), at: later(700) };
    await inTx((tx) => evaluations.recordStage(tx, evaluation.id, 'finalOutcome', outcome));
    const complete = await inTx((tx) =>
      evaluations.recordStage(tx, evaluation.id, 'technicianConfirmation', finding),
    );
    expect(complete.evaluation).toMatchObject({
      prediction: evaluation.prediction,
      humanReview,
      technicianConfirmation: finding,
      finalOutcome: outcome,
    });
    expect(await inTx((tx) => evaluations.loadEvaluation(tx, evaluation.id))).toEqual(
      complete.evaluation,
    );
    const missing = await appRejection(
      inTx((tx) => evaluations.recordStage(tx, newId(), 'humanReview', review())),
    );
    expect(missing.code).toBe('INTELLIGENCE_MODEL_EVALUATION_NOT_FOUND');
    await expect(
      inTx((tx) => evaluations.recordStage(tx, evaluation.id, 'prediction' as never, review())),
    ).rejects.toThrow(/^recordStage: stage must be a later stage/);
  });

  test('invariant 5 in the schema: no stage overwrites another, a stage is whole or absent, and the prediction and the person are fixed', async () => {
    const { evaluation } = await inTx((tx) => evaluations.recordPrediction(tx, newPrediction()));
    await inTx((tx) => evaluations.recordStage(tx, evaluation.id, 'humanReview', review()));
    for (const [sql, constraint] of [
      [
        "UPDATE intelligence.model_evaluations SET review_outcome = 'UNSUPPORTED' WHERE id = $1",
        'model_evaluations_stage_fixed',
      ],
      [
        'UPDATE intelligence.model_evaluations SET review_outcome = NULL, review_source_event_id = NULL, reviewed_at = NULL WHERE id = $1',
        'model_evaluations_stage_fixed',
      ],
      [
        "UPDATE intelligence.model_evaluations SET prediction_outcome = 'UNSUPPORTED' WHERE id = $1",
        'model_evaluations_stage_fixed',
      ],
      [
        'UPDATE intelligence.model_evaluations SET prediction_source_event_id = gen_random_uuid() WHERE id = $1',
        'model_evaluations_stage_fixed',
      ],
      [
        "UPDATE intelligence.model_evaluations SET final_outcome_code = 'RESOLVED' WHERE id = $1",
        'model_evaluations_outcome_stage_check',
      ],
      [
        "UPDATE intelligence.model_evaluations SET technician_finding_code = 'X', technician_source_event_id = gen_random_uuid() WHERE id = $1",
        'model_evaluations_technician_stage_check',
      ],
      [
        'UPDATE intelligence.model_evaluations SET consent_checked_at = now() WHERE id = $1',
        'model_evaluations_identity_fixed',
      ],
      [
        'UPDATE intelligence.model_evaluations SET subject_user_id = gen_random_uuid() WHERE id = $1',
        'model_evaluations_identity_fixed',
      ],
      [
        "UPDATE intelligence.model_evaluations SET final_outcome_code = 'customer was happy', outcome_source_event_id = gen_random_uuid(), outcome_recorded_at = now() WHERE id = $1",
        'model_evaluations_final_outcome_code_check',
      ],
    ] as const) {
      expect((await refusal(inTx((tx) => tx.query(sql, [evaluation.id])))).constraint, sql).toBe(
        constraint,
      );
    }
  });

  test('review m-2: each stage has its own source event, no stage precedes the prediction, and the confidence has four decimals at most', async () => {
    const prediction = newPrediction();
    const { evaluation } = await inTx((tx) => evaluations.recordPrediction(tx, prediction));
    const reused = await refusal(
      inTx((tx) =>
        evaluations.recordStage(tx, evaluation.id, 'humanReview', {
          ...review(),
          sourceEventId: prediction.prediction.sourceEventId,
        }),
      ),
    );
    expect(reused).toEqual({
      code: 'INTELLIGENCE_WRITE_REJECTED',
      constraint: 'model_evaluations_stage_events_distinct_check',
    });
    const stage = review();
    await inTx((tx) => evaluations.recordStage(tx, evaluation.id, 'humanReview', stage));
    const shared = await refusal(
      inTx((tx) =>
        evaluations.recordStage(tx, evaluation.id, 'finalOutcome', {
          code: 'RESOLVED',
          sourceEventId: stage.sourceEventId,
          at: later(90),
        }),
      ),
    );
    expect(shared.constraint).toBe('model_evaluations_stage_events_distinct_check');
    const early = await refusal(
      inTx((tx) =>
        evaluations.recordStage(tx, evaluation.id, 'technicianConfirmation', {
          code: 'IGNITER_REPLACED',
          sourceEventId: newId(),
          at: later(-1),
        }),
      ),
    );
    expect(early).toEqual({
      code: 'INTELLIGENCE_WRITE_REJECTED',
      constraint: 'model_evaluations_stage_order_check',
    });
    // a confidence the column cannot hold exactly is refused, never rounded
    await expect(
      inTx((tx) =>
        evaluations.recordPrediction(
          tx,
          newPrediction({ prediction: { ...newPrediction().prediction, confidence: 0.12345 } }),
        ),
      ),
    ).rejects.toThrow(
      /^recordPrediction: prediction.confidence must be a number from 0 to 1 with at most four decimals/,
    );
    const exact = await inTx((tx) =>
      evaluations.recordPrediction(
        tx,
        newPrediction({ prediction: { ...newPrediction().prediction, confidence: 0.1234 } }),
      ),
    );
    expect(
      (await inTx((tx) => evaluations.loadEvaluation(tx, exact.evaluation.id)))?.prediction
        .confidence,
    ).toBe(0.1234);
  });

  test('OD-W9-14 and OD-W9-21: every evaluation record of a person is deleted by the withdrawal and erasure paths, and only theirs', async () => {
    const person = newId();
    const mine = [
      await inTx((tx) =>
        evaluations.recordPrediction(tx, newPrediction({ subjectUserId: person })),
      ),
      await inTx((tx) =>
        evaluations.recordPrediction(tx, newPrediction({ subjectUserId: person })),
      ),
    ];
    await inTx((tx) =>
      evaluations.recordStage(tx, mine[0]?.evaluation.id ?? '', 'humanReview', review()),
    );
    const someoneElse = await inTx((tx) => evaluations.recordPrediction(tx, newPrediction()));
    expect(await inTx((tx) => evaluations.deleteEvaluationsOfSubject(tx, person))).toEqual({
      deleted: 2,
    });
    for (const { evaluation } of mine) {
      expect(await inTx((tx) => evaluations.loadEvaluation(tx, evaluation.id))).toBeUndefined();
    }
    expect(await inTx((tx) => evaluations.loadEvaluation(tx, someoneElse.evaluation.id))).toEqual(
      someoneElse.evaluation,
    );
    expect(await inTx((tx) => evaluations.deleteEvaluationsOfSubject(tx, person))).toEqual({
      deleted: 0,
    });
    const truncated = await refusal(
      inTx((tx) => tx.query('TRUNCATE intelligence.model_evaluations')),
    );
    expect(truncated.constraint).toBe('model_evaluations_no_truncate');
  });

  test('FIX-INT-006: the counts of one exact version set, of what is stored now; a withdrawn person is no longer counted and a null version never matches', async () => {
    const set = { modelVersionId: newId(), promptVersionId: newId(), ruleVersionId: newId() };
    const record = async (
      outcome: string,
      stages: { readonly review?: string; readonly technician?: boolean } = {},
      overrides: Partial<Record<keyof typeof set, string | null>> & {
        readonly subjectUserId?: string;
      } = {},
    ) => {
      const { subjectUserId, ...versions } = overrides;
      const base = newPrediction(subjectUserId === undefined ? {} : { subjectUserId });
      const { evaluation } = await inTx((tx) =>
        evaluations.recordPrediction(tx, {
          ...base,
          prediction: { ...base.prediction, outcome, ...set, ...versions },
        }),
      );
      if (stages.review !== undefined) {
        const code = stages.review;
        await inTx((tx) =>
          evaluations.recordStage(tx, evaluation.id, 'humanReview', { ...review(), code }),
        );
      }
      if (stages.technician === true) {
        await inTx((tx) =>
          evaluations.recordStage(tx, evaluation.id, 'technicianConfirmation', {
            code: 'TECHNICIAN_CONFIRMED',
            sourceEventId: newId(),
            at: later(45),
          }),
        );
      }
    };
    const counts = () => inTx((tx) => evaluations.countAgreement(tx, set));
    expect(await counts()).toEqual({
      evaluations: 0,
      reviewed: 0,
      agreedWithReview: 0,
      technicianConfirmed: 0,
      evaluationSubjects: 0,
      reviewedSubjects: 0,
      agreedSubjects: 0,
      disagreedSubjects: 0,
      technicianSubjects: 0,
    });
    const leaving = newId();
    const twice = newId();
    await record('RESULT_READY', { review: 'RESULT_READY', technician: true });
    await record('RESULT_READY', { review: 'HUMAN_REVIEW_REQUIRED' });
    await record('SAFETY_ESCALATION', { review: 'SAFETY_ESCALATION' }, { subjectUserId: leaving });
    await record('RESULT_READY', { technician: true });
    await record('RESULT_READY');
    // one homeowner with two cases: two records in each group, one person (OD-W9-15 record R-1)
    await record(
      'RESULT_READY',
      { review: 'RESULT_READY', technician: true },
      { subjectUserId: twice },
    );
    await record(
      'RESULT_READY',
      { review: 'RESULT_READY', technician: true },
      { subjectUserId: twice },
    );
    await record('RESULT_READY', { review: 'UNSUPPORTED' }, { subjectUserId: twice });
    // other sets: one id different, or a version the event did not carry
    await record('RESULT_READY', { review: 'RESULT_READY' }, { modelVersionId: newId() });
    await record('RESULT_READY', { review: 'RESULT_READY' }, { promptVersionId: newId() });
    await record('RESULT_READY', { review: 'RESULT_READY' }, { ruleVersionId: newId() });
    await record('RESULT_READY', { review: 'RESULT_READY' }, { ruleVersionId: null });
    await record('RESULT_READY', { review: 'RESULT_READY' }, { modelVersionId: null });
    expect(await counts()).toEqual({
      evaluations: 8,
      reviewed: 6,
      agreedWithReview: 4,
      technicianConfirmed: 4,
      evaluationSubjects: 6,
      reviewedSubjects: 4,
      agreedSubjects: 3,
      disagreedSubjects: 2,
      technicianSubjects: 3,
    });
    await inTx((tx) => evaluations.deleteEvaluationsOfSubject(tx, leaving));
    expect(await counts()).toEqual({
      evaluations: 7,
      reviewed: 5,
      agreedWithReview: 3,
      technicianConfirmed: 4,
      evaluationSubjects: 5,
      reviewedSubjects: 3,
      agreedSubjects: 2,
      disagreedSubjects: 2,
      technicianSubjects: 3,
    });
    await expect(
      inTx((tx) => evaluations.countAgreement(tx, { ...set, ruleVersionId: 'not-a-uuid' })),
    ).rejects.toThrow(/ruleVersionId/);
  });

  test('an operation id is recorded once per aggregate; the command it named is read back (D-13)', async () => {
    const aggregate = { type: 'MetricDefinition', id: newId() } as const;
    const operationId = newId();
    expect(
      await inTx((tx) => operations.recordOperation(tx, aggregate, operationId, 'DefineMetric')),
    ).toEqual({ recorded: true });
    expect(
      await inTx((tx) =>
        operations.recordOperation(tx, aggregate, operationId, 'RecordExperiment'),
      ),
    ).toEqual({ recorded: false });
    expect(await inTx((tx) => operations.commandOf(tx, aggregate, operationId))).toBe(
      'DefineMetric',
    );
    expect(
      await inTx((tx) =>
        operations.commandOf(tx, { type: 'Experiment', id: aggregate.id }, operationId),
      ),
    ).toBeUndefined();
    const raw = await refusal(
      inTx((tx) =>
        tx.query(
          `INSERT INTO intelligence.aggregate_operations (aggregate_type, aggregate_id, operation_id, command)
           VALUES ('DemandForecast', $1, $2, 'x')`,
          [newId(), newId()],
        ),
      ),
    );
    expect(raw.constraint).toBe('aggregate_operations_aggregate_type_check');
  });

  test('D-18: no person or case reference reaches a log line, even from a refused write', async () => {
    const input = newPrediction({ subjectUserId: NEEDLE_USER, diagnosticCaseId: NEEDLE_CASE });
    await inTx((tx) => evaluations.recordPrediction(tx, input));
    // PostgreSQL quotes the failing row in its detail
    await refusal(
      inTx((tx) =>
        tx.query(
          `INSERT INTO intelligence.model_evaluations
             (diagnostic_case_id, subject_user_id, consent_checked_at, prediction_outcome,
              prediction_source_event_id, predicted_at, review_outcome)
           VALUES ($1, $2, now(), 'RESULT_READY', gen_random_uuid(), now(), 'RESULT_READY')`,
          [NEEDLE_CASE, NEEDLE_USER],
        ),
      ),
    );
    await refusal(
      inTx((tx) =>
        tx.query(
          'UPDATE intelligence.model_evaluations SET subject_user_id = $1 WHERE subject_user_id = $2',
          [newId(), NEEDLE_USER],
        ),
      ),
    );
    await inTx((tx) => evaluations.deleteEvaluationsOfSubject(tx, NEEDLE_USER));
    const logged = JSON.stringify(sink.records);
    expect(sink.records.length).toBeGreaterThan(0);
    expect(logged).not.toContain(NEEDLE_USER);
    expect(logged).not.toContain(NEEDLE_CASE);
  });
});
