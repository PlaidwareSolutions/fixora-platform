import { describe, expect, test } from 'vitest';

import { INTELLIGENCE_APPLICATION_ERRORS } from './intelligence-application-errors.js';
import { INTELLIGENCE_ERRORS } from './intelligence-errors.js';
import { INTELLIGENCE_RULE_ERRORS } from './intelligence-rule-errors.js';

describe('the stable refusals of the commands and queries (FIX-INT-002 D-12)', () => {
  test('four codes, INTELLIGENCE_-prefixed, unique across the domain, owned, no value in a message', () => {
    expect(INTELLIGENCE_APPLICATION_ERRORS.map((e) => [e.code, e.status]).sort()).toEqual([
      ['INTELLIGENCE_EVALUATION_CONSENT_NOT_GRANTED', 422],
      ['INTELLIGENCE_METRIC_NOT_IN_CATALOG', 404],
      ['INTELLIGENCE_METRIC_UP_TO_DATE', 409],
      ['INTELLIGENCE_REQUEST_INVALID', 400],
    ]);
    const all = [
      ...INTELLIGENCE_APPLICATION_ERRORS,
      ...INTELLIGENCE_ERRORS,
      ...INTELLIGENCE_RULE_ERRORS,
    ].map((e) => e.code);
    expect(new Set(all).size).toBe(all.length);
    for (const error of INTELLIGENCE_APPLICATION_ERRORS) {
      expect(error.owner).toBe('FIX-INT-002');
      expect(error.retryable).toBe(false);
      expect(error.message).not.toMatch(/\{|\$/);
    }
  });
});
