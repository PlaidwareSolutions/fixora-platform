import { describe, expect, test } from 'vitest';

import { SERVICE_ERRORS } from './service-errors.js';
import { SERVICE_RULE_ERRORS } from './service-rule-errors.js';

describe('the stable rule errors (FIX-SVC-003 D-13)', () => {
  test('every code is SERVICE_-prefixed, unique across both lists, owned and holds no value', () => {
    const codes = [...SERVICE_ERRORS, ...SERVICE_RULE_ERRORS].map((error) => error.code);
    expect(new Set(codes).size).toBe(codes.length);
    expect(SERVICE_RULE_ERRORS).toHaveLength(9);
    for (const error of SERVICE_RULE_ERRORS) {
      expect(error.code).toMatch(/^SERVICE_/);
      expect(error.owner).toBe('FIX-SVC-003');
      expect(error.message).not.toMatch(/\{|\$/);
    }
  });
});
