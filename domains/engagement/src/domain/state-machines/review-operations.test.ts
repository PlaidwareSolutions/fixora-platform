import { describe, expect, test } from 'vitest';

import { outcome, review } from './fixtures.test-support.js';
import { submitReview } from './review-operations.js';

/** Decision D-11: the one review row is checked, then refused while OD-ENG-001-01 is open. */
describe('submitReview (REQUESTED -> SUBMITTED)', () => {
  test('a requested review is refused with ENGAGEMENT_REVIEW_SUBMISSION_UNDECIDED and no change is minted', () => {
    expect(outcome(() => submitReview(review('REQUESTED')))).toBe(
      'ENGAGEMENT_REVIEW_SUBMISSION_UNDECIDED',
    );
  });

  test('no answer input exists: whatever is passed, the refusal stands', () => {
    const call = submitReview as unknown as (review: unknown, input: unknown) => unknown;
    expect(
      outcome(() => call(review('REQUESTED'), { answers: [{ question: 1, value: 'x' }] })),
    ).toBe('ENGAGEMENT_REVIEW_SUBMISSION_UNDECIDED');
  });

  test('a submitted review cannot be submitted again; a malformed review is a TypeError', () => {
    expect(outcome(() => submitReview(review('SUBMITTED')))).toBe(
      'ENGAGEMENT_INVALID_STATE_TRANSITION',
    );
    expect(() => submitReview({ ...review(), state: 'PUBLISHED' } as never)).toThrow(TypeError);
  });
});
