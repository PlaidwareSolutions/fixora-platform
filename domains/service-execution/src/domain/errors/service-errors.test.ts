import { describe, expect, test } from 'vitest';

import { SERVICE_ERRORS } from './service-errors.js';

describe('the stable errors (FIX-SVC-001 D-19)', () => {
  test('every code is SERVICE_-prefixed, unique, owned and holds no value in its message', () => {
    const codes = SERVICE_ERRORS.map((error) => error.code);
    expect(new Set(codes).size).toBe(codes.length);
    expect(codes.sort()).toEqual([
      'SERVICE_COMPLETION_EVIDENCE_NOT_FOUND',
      'SERVICE_SCOPE_CHANGE_NOT_FOUND',
      'SERVICE_SCOPE_CHANGE_PENDING',
      'SERVICE_WORK_ORDER_NOT_FOUND',
      'SERVICE_WRITE_CONFLICT',
      'SERVICE_WRITE_REJECTED',
    ]);
    for (const error of SERVICE_ERRORS) {
      expect(error.code).toMatch(/^SERVICE_/);
      expect(error.owner).toBe('FIX-SVC-001');
      expect(error.message).not.toMatch(/\{|\$/);
    }
  });
});
