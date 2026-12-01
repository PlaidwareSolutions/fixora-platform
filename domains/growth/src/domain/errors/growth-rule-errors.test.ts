import { describe, expect, test } from 'vitest';

import { GROWTH_ERRORS } from './growth-errors.js';
import { GROWTH_RULE_ERRORS } from './growth-rule-errors.js';

describe('the stable refusals of the rules (FIX-GROW-003 D-13)', () => {
  test('ten codes, GROWTH_-prefixed, unique across the domain, owned, no value in a message', () => {
    const codes = GROWTH_RULE_ERRORS.map((error) => error.code);
    expect([...codes].sort()).toEqual([
      'GROWTH_APPROVER_IS_DRAFTER',
      'GROWTH_ATTRIBUTION_RULE_UNDECIDED',
      'GROWTH_CAMPAIGN_TYPE_UNDECIDED',
      'GROWTH_CAPACITY_CAMPAIGN_NOT_PERMITTED',
      'GROWTH_DELIVERY_NOT_OWNED',
      'GROWTH_INVALID_STATE_TRANSITION',
      'GROWTH_PRECONDITION_NOT_MET',
      'GROWTH_SEGMENT_ATTRIBUTE_GATED',
      'GROWTH_SEGMENT_ATTRIBUTE_NOT_ALLOWED',
      'GROWTH_SEND_NOT_PERMITTED',
    ]);
    const all = [...codes, ...GROWTH_ERRORS.map((error) => error.code)];
    expect(new Set(all).size).toBe(all.length);
    for (const error of GROWTH_RULE_ERRORS) {
      expect(error.owner).toBe('FIX-GROW-003');
      expect(error.retryable).toBe(false);
      expect(error.message).not.toMatch(/\{|\$/);
    }
  });
});
