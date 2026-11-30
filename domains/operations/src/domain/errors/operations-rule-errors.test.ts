import { describe, expect, test } from 'vitest';

import { OPERATIONS_APPLICATION_ERRORS } from './operations-application-errors.js';
import { OPERATIONS_ERRORS } from './operations-errors.js';
import { OPERATIONS_RULE_ERRORS } from './operations-rule-errors.js';

describe('the stable refusals of the machines (FIX-OPS-003 D-13)', () => {
  test('every code is OPERATIONS_-prefixed, unique across the domain, owned and holds no value in its message', () => {
    const codes = OPERATIONS_RULE_ERRORS.map((error) => error.code);
    expect([...codes].sort()).toEqual([
      'OPERATIONS_CASE_NOT_TAKEN',
      'OPERATIONS_EXECUTION_ANSWER_MISMATCH',
      'OPERATIONS_EXECUTION_ANSWER_UNRESOLVED',
      'OPERATIONS_FRESH_SIGN_IN_REQUIRED',
      'OPERATIONS_MANUAL_ACTION_CASE_NOT_OPEN',
      'OPERATIONS_MANUAL_ACTION_KIND_UNKNOWN',
      'OPERATIONS_MANUAL_ACTION_MOVE_NOT_ALLOWED',
      'OPERATIONS_MANUAL_ACTION_REASON_REQUIRED',
      'OPERATIONS_MANUAL_ACTION_TARGET_NOT_ALLOWED',
      'OPERATIONS_MONEY_AMOUNT_UNNAMED',
      'OPERATIONS_SECOND_PERSON_REQUIRED',
    ]);
    const all = [...OPERATIONS_ERRORS, ...OPERATIONS_APPLICATION_ERRORS, ...OPERATIONS_RULE_ERRORS];
    expect(new Set(all.map((e) => e.code)).size).toBe(all.length);
    for (const error of OPERATIONS_RULE_ERRORS) {
      expect(error.code).toMatch(/^OPERATIONS_/);
      expect(error.owner).toBe('FIX-OPS-003');
      expect(error.retryable).toBe(false);
      expect(error.message).not.toMatch(/\{|\$|[0-9]/);
    }
  });
});
