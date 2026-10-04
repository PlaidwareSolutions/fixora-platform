import { AppError, INTERNAL_UNEXPECTED, createErrorCatalog } from '@fixora/platform-errors';
import { describe, expect, test } from 'vitest';

import {
  POLICY_BLOCKED,
  POLICY_ERRORS,
  POLICY_REVIEW_REQUIRED,
  POLICY_SOURCE_UNAVAILABLE,
  POLICY_UNRESOLVED,
} from './errors.js';

describe('the policy errors (FIX-PLAT-006)', () => {
  test('declare the approved code, category, status, retryability and owner', () => {
    expect(POLICY_ERRORS.map((d) => [d.code, d.category, d.status, d.retryable, d.owner])).toEqual([
      ['POLICY_BLOCKED', 'POLICY', 403, false, 'FIX-PLAT-006'],
      ['POLICY_REVIEW_REQUIRED', 'POLICY', 403, false, 'FIX-PLAT-006'],
      ['POLICY_UNRESOLVED', 'POLICY', 403, false, 'FIX-PLAT-006'],
      ['POLICY_SOURCE_UNAVAILABLE', 'INTERNAL', 503, true, 'FIX-PLAT-006'],
    ]);
    expect(POLICY_ERRORS).toEqual([
      POLICY_BLOCKED,
      POLICY_REVIEW_REQUIRED,
      POLICY_UNRESOLVED,
      POLICY_SOURCE_UNAVAILABLE,
    ]);
    expect(Object.isFrozen(POLICY_ERRORS)).toBe(true);
  });

  test('compose into a catalog without a duplicate', () => {
    expect(createErrorCatalog([INTERNAL_UNEXPECTED, ...POLICY_ERRORS]).codes).toHaveLength(5);
  });

  test('an occurrence carries no details and serialises to code, message and retryable only', () => {
    for (const definition of POLICY_ERRORS) {
      const error = new AppError(definition);
      expect(error.details).toBeUndefined();
      expect(JSON.parse(JSON.stringify(error))).toEqual({
        code: definition.code,
        message: definition.message,
        retryable: definition.retryable,
      });
    }
  });
});
