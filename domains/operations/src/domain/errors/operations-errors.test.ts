import { describe, expect, test } from 'vitest';

import { OPERATIONS_ERRORS } from './operations-errors.js';

describe('the stable errors (FIX-OPS-001 D-18)', () => {
  test('every code is OPERATIONS_-prefixed, unique, owned and holds no value in its message', () => {
    const codes = OPERATIONS_ERRORS.map((error) => error.code);
    expect(new Set(codes).size).toBe(codes.length);
    expect(codes.sort()).toEqual([
      'OPERATIONS_ASSIGNMENT_NOT_FOUND',
      'OPERATIONS_CASE_ALREADY_ASSIGNED',
      'OPERATIONS_CASE_NOT_FOUND',
      'OPERATIONS_MANUAL_ACTION_NOT_FOUND',
      'OPERATIONS_RUNBOOK_REFERENCE_NOT_FOUND',
      'OPERATIONS_WRITE_CONFLICT',
      'OPERATIONS_WRITE_REJECTED',
    ]);
    for (const error of OPERATIONS_ERRORS) {
      expect(error.code).toMatch(/^OPERATIONS_/);
      expect(error.owner).toBe('FIX-OPS-001');
      expect(error.message).not.toMatch(/\{|\$/);
    }
  });
});
