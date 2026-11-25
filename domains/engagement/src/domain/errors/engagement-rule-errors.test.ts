import { describe, expect, test } from 'vitest';

import { ENGAGEMENT_ERRORS } from './engagement-errors.js';
import { ENGAGEMENT_RULE_ERRORS } from './engagement-rule-errors.js';

describe('the stable rule errors (FIX-ENG-003 D-13)', () => {
  test('every code is ENGAGEMENT_-prefixed, unique across both lists, owned and holds no value', () => {
    const codes = [...ENGAGEMENT_ERRORS, ...ENGAGEMENT_RULE_ERRORS].map((error) => error.code);
    expect(new Set(codes).size).toBe(codes.length);
    expect(ENGAGEMENT_RULE_ERRORS.map((error) => error.code).sort()).toEqual([
      'ENGAGEMENT_DELIVERY_NOT_PERMITTED',
      'ENGAGEMENT_INVALID_STATE_TRANSITION',
      'ENGAGEMENT_PRECONDITION_NOT_MET',
      'ENGAGEMENT_REVIEW_SUBMISSION_UNDECIDED',
      'ENGAGEMENT_TEMPLATE_VERSION_MISMATCH',
    ]);
    for (const error of ENGAGEMENT_RULE_ERRORS) {
      expect(error.owner).toBe('FIX-ENG-003');
      expect(error.retryable).toBe(false);
      expect(error.message).not.toMatch(/\{|\$/);
    }
  });

  test('the recheck refusal is a policy refusal; the others are conflicts', () => {
    for (const error of ENGAGEMENT_RULE_ERRORS) {
      if (error.code === 'ENGAGEMENT_DELIVERY_NOT_PERMITTED') {
        expect([error.category, error.status]).toEqual(['POLICY', 422]);
      } else {
        expect([error.category, error.status]).toEqual(['CONFLICT', 409]);
      }
    }
  });
});
