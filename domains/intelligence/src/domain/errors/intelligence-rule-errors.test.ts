import { describe, expect, test } from 'vitest';

import { INTELLIGENCE_ERRORS } from './intelligence-errors.js';
import { INTELLIGENCE_RULE_ERRORS } from './intelligence-rule-errors.js';

describe('the stable refusals of the rules (FIX-INT-003 D-11)', () => {
  test('seven codes, INTELLIGENCE_-prefixed, unique across the domain, owned, no value in a message', () => {
    const codes = INTELLIGENCE_RULE_ERRORS.map((error) => error.code);
    expect([...codes].sort()).toEqual([
      'INTELLIGENCE_DEFINITION_VERSION_NOT_NAMED',
      'INTELLIGENCE_EXPERIMENT_VARIANTS_UNDECIDED',
      'INTELLIGENCE_INVALID_STATE_TRANSITION',
      'INTELLIGENCE_PROJECTION_INCOMPLETE',
      'INTELLIGENCE_PROJECTION_NOT_CURRENT',
      'INTELLIGENCE_SOURCE_EVENT_MISSING',
      'INTELLIGENCE_STAGES_MERGED',
    ]);
    const all = [...codes, ...INTELLIGENCE_ERRORS.map((error) => error.code)];
    expect(new Set(all).size).toBe(all.length);
    for (const error of INTELLIGENCE_RULE_ERRORS) {
      expect(error.code).toMatch(/^INTELLIGENCE_/);
      expect(error.owner).toBe('FIX-INT-003');
      expect(error.retryable).toBe(false);
      expect(error.message).not.toMatch(/\{|\$/);
    }
  });
});
