import { describe, expect, test } from 'vitest';

import { GROWTH_ERRORS } from './growth-errors.js';

describe('the stable errors (FIX-GROW-001 D-18)', () => {
  test('every code is GROWTH_-prefixed, unique, owned and holds no value in its message', () => {
    const codes = GROWTH_ERRORS.map((error) => error.code);
    expect(new Set(codes).size).toBe(codes.length);
    expect(codes.sort()).toEqual([
      'GROWTH_AUDIENCE_DEFINITION_NOT_FOUND',
      'GROWTH_CAMPAIGN_NOT_FOUND',
      'GROWTH_CAMPAIGN_RECIPIENT_NOT_FOUND',
      'GROWTH_CAMPAIGN_RUN_NOT_FOUND',
      'GROWTH_CAMPAIGN_VERSION_IMMUTABLE',
      'GROWTH_CAMPAIGN_VERSION_NOT_FOUND',
      'GROWTH_LIFECYCLE_STATE_NOT_FOUND',
      'GROWTH_WRITE_CONFLICT',
      'GROWTH_WRITE_REJECTED',
    ]);
    for (const error of GROWTH_ERRORS) {
      expect(error.code).toMatch(/^GROWTH_/);
      expect(error.owner).toBe('FIX-GROW-001');
      expect(error.message).not.toMatch(/\{|\$/);
    }
  });
});
