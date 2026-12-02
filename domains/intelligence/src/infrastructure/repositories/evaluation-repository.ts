import { randomUUID } from 'node:crypto';

import type { QueryRow, Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';

import type {
  CodedStage,
  EvaluationAgreementCounts,
  EvaluationRepository,
  LaterStage,
  ModelEvaluation,
  PredictionStage,
} from '../../domain/aggregates/model.js';
import {
  INTELLIGENCE_MODEL_EVALUATION_NOT_FOUND,
  INTELLIGENCE_WRITE_CONFLICT,
} from '../../domain/errors/intelligence-errors.js';
import {
  assertThat,
  isCode,
  isConfidence,
  isDate,
  isRecord,
  isUuid,
} from '../../domain/value-objects/checks.js';
import { assertTransaction, write } from './sql.js';

/**
 * The ModelEvaluation repository (FIX-INT-001 decisions D-1, D-11, D-12; invariant 5; OD-W9-14).
 * One record per AI prediction of a consenting homeowner's case. The prediction, the human review,
 * the technician's confirmation and the final outcome are kept in separate columns, each with the
 * canonical event it came from and its instant; each later stage is written once and never
 * overwrites another (the schema refuses it, `model_evaluations_stage_fixed`). Structured fields
 * only: codes, a confidence and references; no media, transcript or free text. Whether a case may
 * be evaluated (the consent read at evaluation time) is FIX-INT-004's; the instant of that read is
 * required here. A person's records are deleted by `deleteEvaluationsOfSubject`, which FIX-INT-004's
 * withdrawal and erasure paths call (OD-W9-14 placeholder; OD-W9-21).
 */

const COLUMNS = `id, diagnostic_case_id, subject_user_id, consent_checked_at, prediction_outcome,
  prediction_classification, prediction_confidence, model_version_id, prompt_version_id,
  rule_version_id, prediction_source_event_id, predicted_at, review_outcome, review_source_event_id,
  reviewed_at, technician_finding_code, technician_source_event_id, technician_observed_at,
  final_outcome_code, outcome_source_event_id, outcome_recorded_at, created_at, updated_at`;

interface EvaluationRow extends QueryRow {
  readonly id: string;
  readonly diagnostic_case_id: string;
  readonly subject_user_id: string;
  readonly consent_checked_at: Date;
  readonly prediction_outcome: string;
  readonly prediction_classification: string | null;
  /** PostgreSQL `numeric` arrives as text. */
  readonly prediction_confidence: string | null;
  readonly model_version_id: string | null;
  readonly prompt_version_id: string | null;
  readonly rule_version_id: string | null;
  readonly prediction_source_event_id: string;
  readonly predicted_at: Date;
  readonly review_outcome: string | null;
  readonly review_source_event_id: string | null;
  readonly reviewed_at: Date | null;
  readonly technician_finding_code: string | null;
  readonly technician_source_event_id: string | null;
  readonly technician_observed_at: Date | null;
  readonly final_outcome_code: string | null;
  readonly outcome_source_event_id: string | null;
  readonly outcome_recorded_at: Date | null;
  readonly created_at: Date;
  readonly updated_at: Date;
}

/** The three columns of each later stage (decision D-11). */
const STAGE_COLUMNS: Readonly<
  Record<LaterStage, readonly [code: string, sourceEvent: string, at: string]>
> = Object.freeze({
  humanReview: ['review_outcome', 'review_source_event_id', 'reviewed_at'],
  technicianConfirmation: [
    'technician_finding_code',
    'technician_source_event_id',
    'technician_observed_at',
  ],
  finalOutcome: ['final_outcome_code', 'outcome_source_event_id', 'outcome_recorded_at'],
});

const stageOf = (
  code: string | null,
  sourceEventId: string | null,
  at: Date | null,
): CodedStage | null =>
  code === null || sourceEventId === null || at === null
    ? null
    : Object.freeze({ code, sourceEventId, at });

const toEvaluation = (row: EvaluationRow): ModelEvaluation =>
  Object.freeze({
    id: row.id,
    diagnosticCaseId: row.diagnostic_case_id,
    subjectUserId: row.subject_user_id,
    consentCheckedAt: row.consent_checked_at,
    prediction: Object.freeze({
      outcome: row.prediction_outcome,
      classification: row.prediction_classification,
      confidence: row.prediction_confidence === null ? null : Number(row.prediction_confidence),
      modelVersionId: row.model_version_id,
      promptVersionId: row.prompt_version_id,
      ruleVersionId: row.rule_version_id,
      sourceEventId: row.prediction_source_event_id,
      at: row.predicted_at,
    }),
    humanReview: stageOf(row.review_outcome, row.review_source_event_id, row.reviewed_at),
    technicianConfirmation: stageOf(
      row.technician_finding_code,
      row.technician_source_event_id,
      row.technician_observed_at,
    ),
    finalOutcome: stageOf(
      row.final_outcome_code,
      row.outcome_source_event_id,
      row.outcome_recorded_at,
    ),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });

const SELECT_SQL = `SELECT ${COLUMNS} FROM intelligence.model_evaluations WHERE id = $1`;

const isOptionalUuid = (value: unknown): boolean => value === null || isUuid(value);

function assertPrediction(operation: string, prediction: PredictionStage): void {
  assertThat(isRecord(prediction), operation, 'prediction', 'an object');
  assertThat(isCode(prediction.outcome), operation, 'prediction.outcome', 'an upper-case code');
  assertThat(
    prediction.classification === null || isCode(prediction.classification),
    operation,
    'prediction.classification',
    'an upper-case code or null',
  );
  assertThat(
    prediction.confidence === null || isConfidence(prediction.confidence),
    operation,
    'prediction.confidence',
    'a number from 0 to 1 with at most four decimals, or null',
  );
  for (const field of ['modelVersionId', 'promptVersionId', 'ruleVersionId'] as const) {
    assertThat(
      isOptionalUuid(prediction[field]),
      operation,
      `prediction.${field}`,
      'a lowercase uuid or null',
    );
  }
  assertThat(
    isUuid(prediction.sourceEventId),
    operation,
    'prediction.sourceEventId',
    'a lowercase uuid',
  );
  assertThat(isDate(prediction.at), operation, 'prediction.at', 'a valid Date');
}

const sameStage = (stored: CodedStage | null, value: CodedStage): boolean =>
  stored !== null &&
  stored.code === value.code &&
  stored.sourceEventId === value.sourceEventId &&
  stored.at.getTime() === value.at.getTime();

export function createEvaluationRepository(): EvaluationRepository {
  return Object.freeze<EvaluationRepository>({
    async recordPrediction(tx: Transaction, input) {
      const operation = 'recordPrediction';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      const id = input.id ?? randomUUID();
      assertThat(isUuid(id), operation, 'id', 'a lowercase uuid');
      assertThat(isUuid(input.diagnosticCaseId), operation, 'diagnosticCaseId', 'a lowercase uuid');
      assertThat(isUuid(input.subjectUserId), operation, 'subjectUserId', 'a lowercase uuid');
      assertThat(isDate(input.consentCheckedAt), operation, 'consentCheckedAt', 'a valid Date');
      assertPrediction(operation, input.prediction);
      const p = input.prediction;
      const inserted = (
        await write<EvaluationRow>(
          tx,
          `INSERT INTO intelligence.model_evaluations
             (id, diagnostic_case_id, subject_user_id, consent_checked_at, prediction_outcome,
              prediction_classification, prediction_confidence, model_version_id,
              prompt_version_id, rule_version_id, prediction_source_event_id, predicted_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
           ON CONFLICT ON CONSTRAINT model_evaluations_prediction_key DO NOTHING
           RETURNING ${COLUMNS}`,
          [
            id,
            input.diagnosticCaseId,
            input.subjectUserId,
            input.consentCheckedAt,
            p.outcome,
            p.classification,
            p.confidence,
            p.modelVersionId,
            p.promptVersionId,
            p.ruleVersionId,
            p.sourceEventId,
            p.at,
          ],
        )
      ).rows[0];
      if (inserted !== undefined)
        return Object.freeze({ evaluation: toEvaluation(inserted), created: true });
      const existing = (
        await tx.query<EvaluationRow>(
          `SELECT ${COLUMNS} FROM intelligence.model_evaluations
           WHERE prediction_source_event_id = $1`,
          [p.sourceEventId],
        )
      ).rows[0];
      if (existing === undefined) throw new Error(`${operation}: the existing row cannot be read`);
      return Object.freeze({ evaluation: toEvaluation(existing), created: false });
    },

    async recordStage(tx: Transaction, evaluationId, stage, value) {
      const operation = 'recordStage';
      assertTransaction(tx, operation);
      assertThat(isUuid(evaluationId), operation, 'evaluationId', 'a lowercase uuid');
      assertThat(Object.hasOwn(STAGE_COLUMNS, stage), operation, 'stage', 'a later stage');
      assertThat(isRecord(value), operation, 'value', 'an object');
      assertThat(isCode(value.code), operation, 'value.code', 'an upper-case code');
      assertThat(isUuid(value.sourceEventId), operation, 'value.sourceEventId', 'a lowercase uuid');
      assertThat(isDate(value.at), operation, 'value.at', 'a valid Date');
      const [code, sourceEvent, at] = STAGE_COLUMNS[stage];
      const row = (
        await write<EvaluationRow>(
          tx,
          `UPDATE intelligence.model_evaluations
           SET ${code} = $2, ${sourceEvent} = $3, ${at} = $4, updated_at = now()
           WHERE id = $1 AND ${code} IS NULL RETURNING ${COLUMNS}`,
          [evaluationId, value.code, value.sourceEventId, value.at],
        )
      ).rows[0];
      if (row !== undefined)
        return Object.freeze({ evaluation: toEvaluation(row), recorded: true });
      const stored = (await tx.query<EvaluationRow>(SELECT_SQL, [evaluationId])).rows[0];
      if (stored === undefined) throw new AppError(INTELLIGENCE_MODEL_EVALUATION_NOT_FOUND);
      const evaluation = toEvaluation(stored);
      // a redelivery of the same stage records nothing; another value is a conflict (invariant 5)
      if (sameStage(evaluation[stage], value))
        return Object.freeze({ evaluation, recorded: false });
      throw new AppError(INTELLIGENCE_WRITE_CONFLICT);
    },

    async loadEvaluation(tx: Transaction, id) {
      assertTransaction(tx, 'loadEvaluation');
      assertThat(isUuid(id), 'loadEvaluation', 'id', 'a lowercase uuid');
      const row = (await tx.query<EvaluationRow>(SELECT_SQL, [id])).rows[0];
      return row === undefined ? undefined : toEvaluation(row);
    },

    async countAgreement(tx: Transaction, versions): Promise<EvaluationAgreementCounts> {
      const operation = 'countAgreement';
      assertTransaction(tx, operation);
      assertThat(isRecord(versions), operation, 'versions', 'an object');
      assertThat(isUuid(versions.modelVersionId), operation, 'modelVersionId', 'a lowercase uuid');
      assertThat(
        isUuid(versions.promptVersionId),
        operation,
        'promptVersionId',
        'a lowercase uuid',
      );
      assertThat(isUuid(versions.ruleVersionId), operation, 'ruleVersionId', 'a lowercase uuid');
      // one aggregate row, always: a set with no evaluation counts zeros (FIX-INT-006 D-2)
      const row = (
        await tx.query<
          QueryRow & {
            readonly evaluations: string;
            readonly reviewed: string;
            readonly agreed: string;
            readonly technician: string;
            readonly evaluation_subjects: string;
            readonly reviewed_subjects: string;
            readonly agreed_subjects: string;
            readonly disagreed_subjects: string;
            readonly technician_subjects: string;
          }
        >(
          `SELECT count(*) AS evaluations,
                  count(review_outcome) AS reviewed,
                  count(*) FILTER (WHERE review_outcome = prediction_outcome) AS agreed,
                  count(technician_finding_code) AS technician,
                  count(DISTINCT subject_user_id) AS evaluation_subjects,
                  count(DISTINCT subject_user_id) FILTER (WHERE review_outcome IS NOT NULL)
                    AS reviewed_subjects,
                  count(DISTINCT subject_user_id) FILTER (WHERE review_outcome = prediction_outcome)
                    AS agreed_subjects,
                  count(DISTINCT subject_user_id) FILTER (WHERE review_outcome <> prediction_outcome)
                    AS disagreed_subjects,
                  count(DISTINCT subject_user_id) FILTER (WHERE technician_finding_code IS NOT NULL)
                    AS technician_subjects
             FROM intelligence.model_evaluations
            WHERE model_version_id = $1 AND prompt_version_id = $2 AND rule_version_id = $3`,
          [versions.modelVersionId, versions.promptVersionId, versions.ruleVersionId],
        )
      ).rows[0];
      if (row === undefined) throw new Error('countAgreement: the aggregate returned no row');
      return Object.freeze({
        evaluations: Number(row.evaluations),
        reviewed: Number(row.reviewed),
        agreedWithReview: Number(row.agreed),
        technicianConfirmed: Number(row.technician),
        evaluationSubjects: Number(row.evaluation_subjects),
        reviewedSubjects: Number(row.reviewed_subjects),
        agreedSubjects: Number(row.agreed_subjects),
        disagreedSubjects: Number(row.disagreed_subjects),
        technicianSubjects: Number(row.technician_subjects),
      });
    },

    async listEvaluationsOfCase(tx: Transaction, diagnosticCaseId) {
      const operation = 'listEvaluationsOfCase';
      assertTransaction(tx, operation);
      assertThat(isUuid(diagnosticCaseId), operation, 'diagnosticCaseId', 'a lowercase uuid');
      const { rows } = await tx.query<EvaluationRow>(
        `SELECT ${COLUMNS} FROM intelligence.model_evaluations
         WHERE diagnostic_case_id = $1 ORDER BY predicted_at, id`,
        [diagnosticCaseId],
      );
      return Object.freeze(rows.map(toEvaluation));
    },

    async deleteEvaluationsOfSubject(tx: Transaction, subjectUserId) {
      const operation = 'deleteEvaluationsOfSubject';
      assertTransaction(tx, operation);
      assertThat(isUuid(subjectUserId), operation, 'subjectUserId', 'a lowercase uuid');
      const result = await write(
        tx,
        'DELETE FROM intelligence.model_evaluations WHERE subject_user_id = $1',
        [subjectUserId],
      );
      return Object.freeze({ deleted: result.rowCount });
    },

    async sourceEventsOfSubject(tx: Transaction, subjectUserId) {
      const operation = 'sourceEventsOfSubject';
      assertTransaction(tx, operation);
      assertThat(isUuid(subjectUserId), operation, 'subjectUserId', 'a lowercase uuid');
      const { rows } = await tx.query<QueryRow & { readonly source_event_id: string }>(
        `SELECT DISTINCT e.source_event_id
           FROM intelligence.model_evaluations m
           CROSS JOIN LATERAL (VALUES (m.prediction_source_event_id), (m.review_source_event_id),
             (m.technician_source_event_id), (m.outcome_source_event_id)) AS e (source_event_id)
          WHERE m.subject_user_id = $1 AND e.source_event_id IS NOT NULL
          ORDER BY e.source_event_id`,
        [subjectUserId],
      );
      return Object.freeze(rows.map((row) => row.source_event_id));
    },
  });
}

export const evaluationRepository: EvaluationRepository = createEvaluationRepository();
