import { AppError } from '@fixora/platform-errors';
import { describe, expect, test } from 'vitest';

import { ANALYSIS_OUTCOMES, type AnalysisOutcome } from '../value-objects/vocabulary.js';
import {
  REVIEWER,
  SETTINGS_RETURNS_2,
  analysisFor,
  caseAt,
  reviewFor,
} from './fixtures.test-support.js';
import { GOVERNED_SETTINGS_PLACEHOLDER } from './settings.js';
import { completeHumanReview, startHumanReview, takeOverHumanReview } from './review-operations.js';

function refusal(work: () => unknown): AppError {
  try {
    work();
  } catch (error) {
    if (error instanceof AppError) return error;
    throw new Error('expected an AppError', { cause: error });
  }
  throw new Error('expected a refusal');
}

const DONE_AT = new Date('2026-11-04T11:00:00Z');

describe('startHumanReview', () => {
  test('moves the case to REVIEWING and the review to IN_PROGRESS with the reviewer', () => {
    const c = caseAt('REVIEW_REQUIRED');
    const review = reviewFor(c, 'REQUESTED');
    const out = startHumanReview(c, review, REVIEWER);
    expect(out.transition).toMatchObject({
      from: 'REVIEW_REQUIRED',
      to: 'REVIEWING',
      reviewId: review.id,
    });
    expect(out.review).toMatchObject({
      id: review.id,
      version: review.version,
      status: 'IN_PROGRESS',
      reviewerUserId: REVIEWER,
    });
    expect(out.state.case.version).toBe(c.version);
  });

  test('refused unless the case is REVIEW_REQUIRED and the review REQUESTED', () => {
    const c = caseAt('REVIEW_REQUIRED');
    expect(
      refusal(() => startHumanReview(caseAt('ANALYZING'), reviewFor(c, 'REQUESTED'), REVIEWER))
        .code,
    ).toBe('DIAGNOSIS_INVALID_STATE_TRANSITION');
    expect(refusal(() => startHumanReview(c, reviewFor(c, 'IN_PROGRESS'), REVIEWER)).code).toBe(
      'DIAGNOSIS_INVALID_STATE_TRANSITION',
    );
    expect(refusal(() => startHumanReview(c, reviewFor(c, 'COMPLETED'), REVIEWER)).code).toBe(
      'DIAGNOSIS_REVIEW_COMPLETED',
    );
    expect(
      refusal(() =>
        startHumanReview(c, reviewFor(caseAt('REVIEW_REQUIRED'), 'REQUESTED'), REVIEWER),
      ).code,
    ).toBe('DIAGNOSIS_RECORD_MISMATCH');
    expect(() => startHumanReview(c, reviewFor(c, 'REQUESTED'), 'not-a-uuid')).toThrow(TypeError);
  });
});

describe('takeOverHumanReview (A-57)', () => {
  const c = caseAt('REVIEWING');
  const review = { ...reviewFor(c, 'IN_PROGRESS'), reviewerUserId: c.userId };
  const people = { reviewerUserId: REVIEWER, replacedUserId: c.userId };

  test('the review names the new person; the case stays REVIEWING and nothing else changes', () => {
    const out = takeOverHumanReview(c, review, people);
    expect(out.transition).toMatchObject({ from: 'REVIEWING', to: 'REVIEWING' });
    expect(out.state.case).toEqual({ id: c.id, status: 'REVIEWING', version: c.version });
    expect(out.review).toEqual({
      id: review.id,
      version: review.version,
      status: 'IN_PROGRESS',
      reviewerUserId: REVIEWER,
      outcome: null,
      reviewerNotes: review.reviewerNotes,
      completedAt: null,
    });
  });

  test('refused when the review is not under way, or names somebody else than the one replaced', () => {
    const code = (value: typeof review) =>
      refusal(() => takeOverHumanReview(c, value, people)).code;
    expect(code({ ...review, status: 'REQUESTED' })).toBe('DIAGNOSIS_INVALID_STATE_TRANSITION');
    expect(code({ ...review, status: 'COMPLETED' })).toBe('DIAGNOSIS_REVIEW_COMPLETED');
    expect(code({ ...review, reviewerUserId: review.id })).toBe(
      'DIAGNOSIS_INVALID_STATE_TRANSITION',
    );
    expect(() => takeOverHumanReview(c, review, { ...people, reviewerUserId: c.userId })).toThrow(
      TypeError,
    );
  });
});

describe('completeHumanReview', () => {
  const c = caseAt('REVIEWING');
  const review = reviewFor(c, 'IN_PROGRESS');
  const input = (
    outcome: AnalysisOutcome,
    extra = {},
  ): Parameters<typeof completeHumanReview>[2] => ({
    outcome,
    notes: null,
    completedAt: DONE_AT,
    history: { analyses: [], reviews: [] },
    settings: SETTINGS_RETURNS_2,
    hold: 'NONE' as const,
    ...extra,
  });

  test('RESULT_READY completes the review and gives a preliminary result', () => {
    const out = completeHumanReview(c, review, input('RESULT_READY', { notes: 'seen' }));
    expect(out.transition.to).toBe('PRELIMINARY_RESULT_READY');
    expect(out.review).toMatchObject({
      status: 'COMPLETED',
      outcome: 'RESULT_READY',
      completedAt: DONE_AT,
      reviewerNotes: 'seen',
      reviewerUserId: REVIEWER,
    });
    expect(JSON.stringify(out.transition)).not.toContain('seen');
  });

  test('MORE_EVIDENCE_REQUIRED returns to capture only while a limit allows (G-5)', () => {
    expect(completeHumanReview(c, review, input('MORE_EVIDENCE_REQUIRED')).transition.to).toBe(
      'DRAFT',
    );
    const error = refusal(() =>
      completeHumanReview(
        c,
        review,
        input('MORE_EVIDENCE_REQUIRED', { settings: GOVERNED_SETTINGS_PLACEHOLDER }),
      ),
    );
    expect(error.code).toBe('DIAGNOSIS_REVIEW_OUTCOME_UNROUTABLE');
  });

  test.each(['HUMAN_REVIEW_REQUIRED', 'SAFETY_ESCALATION', 'UNSUPPORTED'] as const)(
    '%s has no destination in Wave 2 and is refused (D-5)',
    (outcome) => {
      expect(refusal(() => completeHumanReview(c, review, input(outcome))).code).toBe(
        'DIAGNOSIS_REVIEW_OUTCOME_UNROUTABLE',
      );
    },
  );

  test('a review result cannot clear a recorded safety escalation (invariant 3, D-4)', () => {
    const escalated = { analyses: [analysisFor(c, 'SAFETY_ESCALATION')], reviews: [] };
    const error = refusal(() =>
      completeHumanReview(c, review, input('RESULT_READY', { history: escalated })),
    );
    expect(error.code).toBe('DIAGNOSIS_SAFETY_ESCALATION_ACTIVE');
  });

  test('every outcome is either routed to one state or refused', () => {
    for (const outcome of ANALYSIS_OUTCOMES) {
      let to: string | undefined;
      try {
        to = completeHumanReview(c, review, input(outcome)).transition.to;
      } catch (error) {
        expect(error).toBeInstanceOf(AppError);
      }
      expect(to === undefined || ['PRELIMINARY_RESULT_READY', 'DRAFT'].includes(to)).toBe(true);
    }
  });

  test('a completed review is final; a REQUESTED one cannot be completed; wrong case refused', () => {
    expect(
      refusal(() => completeHumanReview(c, reviewFor(c, 'COMPLETED'), input('RESULT_READY'))).code,
    ).toBe('DIAGNOSIS_REVIEW_COMPLETED');
    expect(
      refusal(() => completeHumanReview(c, reviewFor(c, 'REQUESTED'), input('RESULT_READY'))).code,
    ).toBe('DIAGNOSIS_INVALID_STATE_TRANSITION');
    expect(
      refusal(() =>
        completeHumanReview(
          c,
          reviewFor(caseAt('REVIEWING'), 'IN_PROGRESS'),
          input('RESULT_READY'),
        ),
      ).code,
    ).toBe('DIAGNOSIS_RECORD_MISMATCH');
    expect(
      refusal(() => completeHumanReview(caseAt('ANALYZING'), review, input('RESULT_READY'))).code,
    ).toBe('DIAGNOSIS_INVALID_STATE_TRANSITION');
  });

  test('malformed input is a TypeError', () => {
    expect(() => completeHumanReview(c, review, input('DONE' as never))).toThrow(TypeError);
    expect(() =>
      completeHumanReview(c, review, input('RESULT_READY', { completedAt: 'now' })),
    ).toThrow(TypeError);
    expect(() => completeHumanReview(c, review, input('RESULT_READY', { notes: '' }))).toThrow(
      TypeError,
    );
  });
});
