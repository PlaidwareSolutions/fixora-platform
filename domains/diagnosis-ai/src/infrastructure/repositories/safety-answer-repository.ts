import type { JsonValue, QueryRow, Transaction } from '@fixora/platform-database';

import type { DiagnosticCase } from '../../domain/aggregates/model.js';
import { assertThat, isUuid } from '../../domain/value-objects/checks.js';
import type {
  SafetyAnswerRule,
  SafetyAnswerValue,
  StoredAnswer,
} from '../../domain/value-objects/safety-answers.js';
import type { CaseStatus } from '../../domain/value-objects/vocabulary.js';
import { type CaseRow, CASE_COLUMNS, toCase } from './rows.js';
import { assertLimit, assertTransaction, requireNumber } from './sql.js';

/**
 * Which cases have a safety answer that needs a person (G-HO-004-1), in the order they need one. The
 * rule is `domain/value-objects/safety-answers.ts`; it is repeated in SQL because the order has to hold
 * before the limit, and an integration test compares the two. The keys come from the question set in
 * force, so a case stored before this rule existed is found as well. No answer leaves the database
 * here except to `answersOf`, and no statement logs a parameter.
 */

/** 0: a yes; 1: an answer that is missing or not readable; 2: neither. */
export const safetyRankSql = (caseId: string, calm: string, safety: string): string => `CASE
    WHEN EXISTS (SELECT 1 FROM diagnosis.intake_answers a WHERE a.diagnostic_case_id = ${caseId}
      AND (a.answer = 'true'::jsonb OR 'yes' = ANY (a.earlier_answers))
      AND a.question_key <> ALL (${calm}::text[])) THEN 0
    WHEN EXISTS (SELECT 1 FROM diagnosis.intake_answers a WHERE a.diagnostic_case_id = ${caseId}
      AND (jsonb_typeof(a.answer) <> 'boolean' AND a.question_key <> ALL (${calm}::text[])
        OR a.earlier_answers && ARRAY['unanswered', 'unreadable']
          AND (a.question_key = ANY (${safety}::text[]) OR a.question_key <> ALL (${calm}::text[]))))
      OR (SELECT count(*) FROM diagnosis.intake_answers a WHERE a.diagnostic_case_id = ${caseId}
        AND jsonb_typeof(a.answer) = 'boolean' AND a.question_key = ANY (${safety}::text[]))
        < cardinality(${safety}::text[]) THEN 1
    ELSE 2 END`;

/** The statuses in which a submitted case has no reviewer yet, so nobody may have seen its answers. */
export const WAITING_FOR_A_REVIEWER: readonly CaseStatus[] = Object.freeze([
  'SUBMITTED',
  'MEDIA_PROCESSING',
  'ANALYZING',
  'PRELIMINARY_RESULT_READY',
  'REVIEW_REQUIRED',
]);

/** Of these, the ones `RouteHeldCaseToReview` does not take yet. */
export const NOT_READY_FOR_A_REVIEWER: readonly CaseStatus[] = Object.freeze([
  'SUBMITTED',
  'ANALYZING',
]);

const SELECT_ANSWERS_SQL = `SELECT question_key, answer, earlier_answers FROM diagnosis.intake_answers
  WHERE diagnostic_case_id = $1 ORDER BY question_key COLLATE "C"`;
const LIST_NEEDING_SQL = `SELECT ${CASE_COLUMNS} FROM (
    SELECT c.*, ${safetyRankSql('c.id', '$2', '$3')} AS safety_rank
    FROM diagnosis.diagnostic_cases c WHERE c.status = ANY ($1::text[])
  ) ranked WHERE safety_rank < 2 ORDER BY safety_rank, created_at, id LIMIT $4`;
// the time of the submit, which does not move while the case goes on: a new time is a new case
const WAITING_SQL = `SELECT count(*)::int AS waiting,
    count(*) FILTER (WHERE c.status = ANY ($4::text[]))::int AS not_ready,
    max(coalesce((SELECT max(s.evaluated_at) FROM diagnosis.safety_checks s
      WHERE s.diagnostic_case_id = c.id), c.created_at)) AS newest_at
  FROM diagnosis.diagnostic_cases c
  WHERE c.status = ANY ($1::text[]) AND ${safetyRankSql('c.id', '$2', '$3')} = 0`;

export async function answersOf(tx: Transaction, caseId: string): Promise<readonly StoredAnswer[]> {
  assertTransaction(tx, 'answersOf');
  assertThat(isUuid(caseId), 'answersOf', 'caseId', 'a lowercase uuid');
  const { rows } = await tx.query<
    {
      readonly question_key: string;
      readonly answer: JsonValue;
      readonly earlier_answers: SafetyAnswerValue[] | null;
    } & QueryRow
  >(SELECT_ANSWERS_SQL, [caseId]);
  return rows.map((row) => ({
    questionKey: row.question_key,
    answer: row.answer,
    earlier: row.earlier_answers ?? [],
  }));
}

/** The cases in `statuses` whose safety answers need a person: a yes first, then the oldest. */
export async function listCasesNeedingAPerson(
  tx: Transaction,
  statuses: readonly CaseStatus[],
  rule: SafetyAnswerRule,
  limit: number,
): Promise<readonly DiagnosticCase[]> {
  assertTransaction(tx, 'listCasesNeedingAPerson');
  const { rows } = await tx.query<CaseRow>(LIST_NEEDING_SQL, [
    [...statuses],
    [...rule.calmKeys],
    [...rule.safetyKeys],
    assertLimit(limit, 'listCasesNeedingAPerson'),
  ]);
  return Object.freeze(rows.map(toCase));
}

export interface WaitingSafetyAnswers {
  readonly count: number;
  /** How many of them no reviewer can take yet: nothing has routed them, and no route is open. */
  readonly notReady: number;
  /** When the newest of them was submitted; `null` when there is none. */
  readonly newestAt: Date | null;
}

/** How many submitted cases have a yes and no reviewer yet, however many there are. */
export async function waitingSafetyAnswers(
  tx: Transaction,
  rule: SafetyAnswerRule,
): Promise<WaitingSafetyAnswers> {
  assertTransaction(tx, 'waitingSafetyAnswers');
  const { rows } = await tx.query<
    {
      readonly waiting: number;
      readonly not_ready: number;
      readonly newest_at: Date | null;
    } & QueryRow
  >(WAITING_SQL, [
    [...WAITING_FOR_A_REVIEWER],
    [...rule.calmKeys],
    [...rule.safetyKeys],
    [...NOT_READY_FOR_A_REVIEWER],
  ]);
  const row = rows[0];
  if (row === undefined) throw new Error('waitingSafetyAnswers: the count cannot be read');
  return Object.freeze({
    count: requireNumber(row.waiting),
    notReady: requireNumber(row.not_ready),
    newestAt: row.newest_at,
  });
}
