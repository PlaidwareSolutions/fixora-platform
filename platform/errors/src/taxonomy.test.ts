import { describe, expect, test } from 'vitest';

import {
  ERROR_CATEGORIES,
  ERROR_STATUSES,
  isErrorCategory,
  isErrorCode,
  isErrorStatus,
} from './taxonomy.js';

describe('error categories (API & Contract Specification section 6)', () => {
  test('are exactly the twelve, in specification order, and frozen', () => {
    expect(ERROR_CATEGORIES).toEqual([
      'AUTH',
      'VALIDATION',
      'POLICY',
      'CONFLICT',
      'NOT_FOUND',
      'PAYMENT',
      'PROVIDER',
      'AI',
      'MEDIA',
      'QUEUE',
      'INTEGRATION',
      'INTERNAL',
    ]);
    expect(Object.isFrozen(ERROR_CATEGORIES)).toBe(true);
  });

  test('isErrorCategory accepts each category and nothing else', () => {
    for (const category of ERROR_CATEGORIES) expect(isErrorCategory(category)).toBe(true);
    for (const value of ['auth', 'Auth', 'RATE_LIMIT', '', 'AUTH_', 42, null, undefined, {}]) {
      expect(isErrorCategory(value)).toBe(false);
    }
  });
});

describe('error statuses (API & Contract Specification section 7)', () => {
  test('are exactly the error statuses of the specification and frozen', () => {
    expect(ERROR_STATUSES).toEqual([400, 401, 403, 404, 409, 422, 429, 500, 502, 503]);
    expect(Object.isFrozen(ERROR_STATUSES)).toBe(true);
  });

  test('isErrorStatus accepts each status and rejects success, unlisted and non-numeric values', () => {
    for (const status of ERROR_STATUSES) expect(isErrorStatus(status)).toBe(true);
    for (const value of [200, 201, 202, 204, 402, 418, 501, '500', 500.5, null, undefined]) {
      expect(isErrorStatus(value)).toBe(false);
    }
  });
});

describe('error code syntax', () => {
  test('accepts codes with and without a category-like prefix (S-3: syntax only)', () => {
    for (const code of [
      'SCOPE_VERSION_CONFLICT',
      'TECHNICIAN_NOT_ELIGIBLE',
      'CONSENT_REQUIRED',
      'CLIENT_VERSION_UNSUPPORTED',
      'PAYMENT_AUTHORIZATION_FAILED',
      'AUTH_SESSION_EXPIRED',
      'INTERNAL_UNEXPECTED',
      'A',
      'A1',
      'A1_B2',
    ]) {
      expect(isErrorCode(code)).toBe(true);
    }
  });

  test('rejects lowercase, leading digits, stray underscores, separators and non-strings', () => {
    for (const value of [
      'scope_version_conflict',
      'Scope_Version_Conflict',
      '1_CONFLICT',
      '_CONFLICT',
      'CONFLICT_',
      'SCOPE__CONFLICT',
      'SCOPE-CONFLICT',
      'SCOPE CONFLICT',
      'SCOPE.CONFLICT',
      '',
      ' ',
      42,
      null,
      undefined,
      ['CONFLICT'],
    ]) {
      expect(isErrorCode(value)).toBe(false);
    }
  });
});
