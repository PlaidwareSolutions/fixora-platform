import { describe, expect, test } from 'vitest';

import { ENGAGEMENT_ERRORS } from './engagement-errors.js';

describe('the stable errors (FIX-ENG-001 D-18)', () => {
  test('every code is ENGAGEMENT_-prefixed, unique, owned and holds no value in its message', () => {
    const codes = ENGAGEMENT_ERRORS.map((error) => error.code);
    expect(new Set(codes).size).toBe(codes.length);
    expect(codes.sort()).toEqual([
      'ENGAGEMENT_DELIVERY_ATTEMPT_NOT_FOUND',
      'ENGAGEMENT_MESSAGE_TEMPLATE_NOT_FOUND',
      'ENGAGEMENT_NOTIFICATION_NOT_FOUND',
      'ENGAGEMENT_REVIEW_ALREADY_REQUESTED',
      'ENGAGEMENT_REVIEW_NOT_FOUND',
      'ENGAGEMENT_WRITE_CONFLICT',
      'ENGAGEMENT_WRITE_REJECTED',
    ]);
    for (const error of ENGAGEMENT_ERRORS) {
      expect(error.code).toMatch(/^ENGAGEMENT_/);
      expect(error.owner).toBe('FIX-ENG-001');
      expect(error.message).not.toMatch(/\{|\$/);
    }
  });
});
