import type { Review, ReviewChange } from '../aggregates/model.js';
import { assertThat, isDate, isRecord } from '../value-objects/checks.js';
import {
  FEEDBACK_QUESTION_KEYS,
  type FeedbackAnswers,
  isFeedbackAnswer,
} from '../value-objects/vocabulary.js';
import { mintChange } from './changes.js';
import { type TransitionRecord, assertReview, moveTarget, record } from './common.js';
import { REVIEW_MACHINE } from './transitions.js';

/**
 * The Review operation of FIX-ENG-003 (plan section 3, decision D-11), completed by FIX-HO-014
 * Part 4 (plan section 12, P4-2, P4-3). Private feedback to Fixora only (OD-W7-06 option A): nothing
 * is published and no moderation exists (OD-ENG-003-02 option C, founder round 34), so `SUBMITTED`
 * is terminal. The one row, `REQUESTED -> SUBMITTED`, is checked first (a second submission is
 * `ENGAGEMENT_INVALID_STATE_TRANSITION`); the answers are the founder's five fixed-choice questions
 * (OD-ENG-001-01, round 34 item 5), each optional. The command reads and checks the answers from the
 * request; anything else reaching here is a programming error (`TypeError`).
 */
export interface ReviewResult {
  readonly change: ReviewChange;
  readonly transition: TransitionRecord;
}

function assertAnswers(value: unknown): asserts value is FeedbackAnswers {
  assertThat(isRecord(value), 'submitReview', 'answers', 'an object');
  const answers = value as Record<string, unknown>;
  assertThat(
    Object.keys(answers).length === FEEDBACK_QUESTION_KEYS.length,
    'submitReview',
    'answers',
    'one entry per question',
  );
  for (const key of FEEDBACK_QUESTION_KEYS) {
    const answer = answers[key];
    assertThat(
      answer === null || isFeedbackAnswer(key, answer),
      'submitReview',
      `answers.${key}`,
      "null or one of the question's codes",
    );
  }
}

export function submitReview(review: Review, answers: FeedbackAnswers, at: Date): ReviewResult {
  assertReview(review, 'submitReview');
  const to = moveTarget(REVIEW_MACHINE, review.state, 'submitReview');
  assertAnswers(answers);
  assertThat(isDate(at), 'submitReview', 'at', 'a valid Date');
  return Object.freeze({
    change: mintChange({
      id: review.id,
      state: to,
      submittedAt: at,
      answers: Object.freeze({ ...answers }),
      version: review.version,
    }),
    transition: record(REVIEW_MACHINE, 'submitReview', review, review.state, to),
  });
}
