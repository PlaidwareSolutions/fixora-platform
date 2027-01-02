import { AppError, INTERNAL_UNEXPECTED, createErrorCatalog } from '@fixora/platform-errors';
import { describe, expect, test } from 'vitest';

import {
  AUTH_CREDENTIAL_EXPIRED,
  AUTH_CREDENTIAL_INVALID,
  AUTH_ERRORS,
  AUTH_PROVIDER_UNAVAILABLE,
  AUTH_REQUIRED,
} from './errors.js';

describe('the authentication errors (FIX-PLAT-004)', () => {
  test('declare the approved code, category, status, retryability, message and owner', () => {
    expect(AUTH_REQUIRED).toEqual({
      code: 'AUTH_REQUIRED',
      category: 'AUTH',
      status: 401,
      retryable: false,
      message: 'Authentication is required.',
      owner: 'FIX-PLAT-004',
      description: undefined,
    });
    expect(AUTH_CREDENTIAL_INVALID).toEqual({
      code: 'AUTH_CREDENTIAL_INVALID',
      category: 'AUTH',
      status: 401,
      retryable: false,
      message: 'The credential is not valid.',
      owner: 'FIX-PLAT-004',
      description: undefined,
    });
    expect(AUTH_CREDENTIAL_EXPIRED).toEqual({
      code: 'AUTH_CREDENTIAL_EXPIRED',
      category: 'AUTH',
      status: 401,
      retryable: false,
      message: 'The credential has expired.',
      owner: 'FIX-PLAT-004',
      description: undefined,
    });
    expect(AUTH_PROVIDER_UNAVAILABLE).toEqual({
      code: 'AUTH_PROVIDER_UNAVAILABLE',
      category: 'PROVIDER',
      status: 503,
      retryable: true,
      message: 'The identity provider is temporarily unavailable.',
      owner: 'FIX-PLAT-004',
      description: undefined,
    });
    for (const definition of AUTH_ERRORS) expect(Object.isFrozen(definition)).toBe(true);
  });

  test('AUTH_ERRORS lists the eight (ADR-0014 added two, its 2026-11-07 amendment one, G-PROD-006-4 one), frozen, for catalog composition', () => {
    expect(Object.isFrozen(AUTH_ERRORS)).toBe(true);
    expect(AUTH_ERRORS.map((definition) => definition.code)).toEqual([
      'AUTH_REQUIRED',
      'AUTH_CREDENTIAL_INVALID',
      'AUTH_CREDENTIAL_EXPIRED',
      'AUTH_PROVIDER_UNAVAILABLE',
      'AUTH_RECENT_SIGN_IN_REQUIRED',
      'AUTH_MULTI_FACTOR_REQUIRED',
      'AUTH_SESSION_TOO_OLD',
      'AUTH_SIGN_IN_REPORT_INVALID',
    ]);
    const catalog = createErrorCatalog([INTERNAL_UNEXPECTED, ...AUTH_ERRORS]);
    expect(catalog.codes).toHaveLength(9);
    expect(catalog.get('AUTH_PROVIDER_UNAVAILABLE')).toBe(AUTH_PROVIDER_UNAVAILABLE);
  });

  test('only the provider outage is retryable; every other code is a final 401', () => {
    const retryable = AUTH_ERRORS.filter((definition) => definition.retryable);
    expect(retryable).toEqual([AUTH_PROVIDER_UNAVAILABLE]);
    for (const definition of AUTH_ERRORS.filter((candidate) => candidate.category === 'AUTH')) {
      expect(definition.status).toBe(401);
      expect(definition.retryable).toBe(false);
    }
  });

  test('an occurrence carries no details and serialises to code, message and retryable only', () => {
    for (const definition of AUTH_ERRORS) {
      const error = new AppError(definition);
      expect(error.details).toBeUndefined();
      expect(error.cause).toBeUndefined();
      expect(JSON.parse(JSON.stringify(error))).toEqual({
        code: definition.code,
        message: definition.message,
        retryable: definition.retryable,
      });
    }
  });
});
