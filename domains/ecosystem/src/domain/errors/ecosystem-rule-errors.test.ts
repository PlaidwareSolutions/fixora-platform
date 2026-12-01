import { describe, expect, test } from 'vitest';

import { ECOSYSTEM_ERRORS } from './ecosystem-errors.js';
import { ECOSYSTEM_RULE_ERRORS } from './ecosystem-rule-errors.js';

describe('the stable refusals of the rules (FIX-ECO-003 D-12)', () => {
  test('six codes, ECOSYSTEM_-prefixed, unique across the domain, owned, no value in a message', () => {
    const codes = ECOSYSTEM_RULE_ERRORS.map((error) => error.code);
    expect([...codes].sort()).toEqual([
      'ECOSYSTEM_AUTOMATIC_TRANSITION_NOT_PERMITTED',
      'ECOSYSTEM_DELIVERY_NOT_PERMITTED',
      'ECOSYSTEM_INBOUND_NOT_ACCEPTED',
      'ECOSYSTEM_INVALID_STATE_TRANSITION',
      'ECOSYSTEM_PRECONDITION_NOT_MET',
      'ECOSYSTEM_PROVENANCE_INCOMPLETE',
    ]);
    const all = [...codes, ...ECOSYSTEM_ERRORS.map((error) => error.code)];
    expect(new Set(all).size).toBe(all.length);
    for (const error of ECOSYSTEM_RULE_ERRORS) {
      expect(error.owner).toBe('FIX-ECO-003');
      expect(error.retryable).toBe(false);
      expect(error.message).not.toMatch(/\{|\$/);
    }
  });
});
