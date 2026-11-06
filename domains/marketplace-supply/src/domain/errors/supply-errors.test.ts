import { describe, expect, test } from 'vitest';

import { SUPPLY_ERRORS, SUPPLY_TRANSITION_ERRORS } from './supply-errors.js';

describe('the stable errors (FIX-SUP-001 D-21)', () => {
  test('every code is SUPPLY_-prefixed, unique and owned', () => {
    const codes = SUPPLY_ERRORS.map((error) => error.code);
    expect(new Set(codes).size).toBe(codes.length);
    for (const error of SUPPLY_ERRORS) {
      expect(error.code).toMatch(/^SUPPLY_/);
      expect(error.owner).toBe('FIX-SUP-001');
    }
  });

  test('the transition refusals are owned by FIX-SUP-003 and hold no value in a message', () => {
    const codes = SUPPLY_TRANSITION_ERRORS.map((error) => error.code);
    expect(new Set(codes).size).toBe(codes.length);
    for (const error of SUPPLY_TRANSITION_ERRORS) {
      expect(error.owner).toBe('FIX-SUP-003');
      expect(error.message).not.toMatch(/\{|\$/);
    }
  });
});
