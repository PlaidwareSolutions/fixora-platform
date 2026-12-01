import { describe, expect, test } from 'vitest';

import {
  FEEDBACK_QUESTIONS,
  FEEDBACK_QUESTION_KEYS,
  type FeedbackAnswers,
  NO_FEEDBACK_ANSWERS,
} from '../value-objects/vocabulary.js';
import { outcome, review } from './fixtures.test-support.js';
import { submitReview } from './review-operations.js';

const AT = new Date('2026-12-01T10:00:00.000Z');
const SOME: FeedbackAnswers = Object.freeze({
  ...NO_FEEDBACK_ANSWERS,
  arrived_in_window: 'YES',
  problem_fixed: 'TOO_EARLY_TO_TELL',
  would_book_again: 'MAYBE',
});

/**
 * FIX-ENG-003 D-11, completed by FIX-HO-014 Part 4 (plan P4-2, P4-3): the one review row
 * `REQUESTED -> SUBMITTED` with the founder's five fixed-choice answers (round 34 item 5,
 * OD-ENG-001-01), each optional; `SUBMITTED` is terminal (OD-ENG-003-02 option C).
 */
describe('submitReview (REQUESTED -> SUBMITTED)', () => {
  test('the founder round 34 form: five questions in order, with exactly their answer codes', () => {
    expect(FEEDBACK_QUESTION_KEYS).toEqual([
      'arrived_in_window',
      'work_explained',
      'problem_fixed',
      'area_left_clean',
      'would_book_again',
    ]);
    expect(FEEDBACK_QUESTIONS).toEqual({
      arrived_in_window: ['YES', 'NO'],
      work_explained: ['YES', 'PARTLY', 'NO'],
      problem_fixed: ['YES', 'PARTLY', 'NO', 'TOO_EARLY_TO_TELL'],
      area_left_clean: ['YES', 'NO'],
      would_book_again: ['YES', 'MAYBE', 'NO'],
    });
  });

  test('a requested review is submitted with its answers: a minted change and one record, at the version read', () => {
    const r = review('REQUESTED');
    const { change, transition } = submitReview(r, SOME, AT);
    // minted (the repository saves only a minted change: repository-minting.test.ts)
    expect(Object.isFrozen(change)).toBe(true);
    expect(change).toEqual({
      id: r.id,
      state: 'SUBMITTED',
      submittedAt: AT,
      answers: SOME,
      version: r.version,
    });
    expect(transition).toMatchObject({
      aggregate: 'Review',
      operation: 'submitReview',
      aggregateId: r.id,
      versionRead: r.version,
      from: 'REQUESTED',
      to: 'SUBMITTED',
    });
  });

  test('every answer is optional: none answered is a submission too', () => {
    expect(submitReview(review('REQUESTED'), NO_FEEDBACK_ANSWERS, AT).change.answers).toEqual(
      NO_FEEDBACK_ANSWERS,
    );
  });

  test('no double feedback: a submitted review cannot be submitted again (SUBMITTED is terminal)', () => {
    expect(outcome(() => submitReview(review('SUBMITTED'), SOME, AT))).toBe(
      'ENGAGEMENT_INVALID_STATE_TRANSITION',
    );
  });

  test('an answer outside its question, a missing or extra key, or a malformed review is a TypeError', () => {
    const bad = (answers: unknown) => () =>
      submitReview(review('REQUESTED'), answers as FeedbackAnswers, AT);
    expect(bad({ ...SOME, arrived_in_window: 'MAYBE' })).toThrow(TypeError);
    expect(bad({ ...SOME, problem_fixed: 'great' })).toThrow(TypeError);
    const missing: Record<string, unknown> = { ...SOME };
    delete missing.would_book_again;
    expect(bad(missing)).toThrow(TypeError);
    expect(bad({ ...SOME, stars: 5 })).toThrow(TypeError);
    expect(bad(null)).toThrow(TypeError);
    expect(() => submitReview({ ...review(), state: 'PUBLISHED' } as never, SOME, AT)).toThrow(
      TypeError,
    );
  });
});
