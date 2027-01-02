import { AppError, INTERNAL_UNEXPECTED, createErrorCatalog } from '@fixora/platform-errors';
import { describe, expect, test } from 'vitest';

import {
  AUTHORIZATION_ERRORS,
  AUTH_AUTHORIZER_UNAVAILABLE,
  AUTH_FORBIDDEN,
} from './authorization-errors.js';
import { AUTH_ERRORS } from './errors.js';

describe('the authorization errors (FIX-PLAT-005)', () => {
  test('declare the approved code, category, status, retryability, message and owner', () => {
    expect(AUTH_FORBIDDEN).toEqual({
      code: 'AUTH_FORBIDDEN',
      category: 'AUTH',
      status: 403,
      retryable: false,
      message: 'You do not have permission to perform this action.',
      owner: 'FIX-PLAT-005',
      description: undefined,
    });
    expect(AUTH_AUTHORIZER_UNAVAILABLE).toEqual({
      code: 'AUTH_AUTHORIZER_UNAVAILABLE',
      category: 'INTERNAL',
      status: 503,
      retryable: true,
      message: 'Authorization could not be completed.',
      owner: 'FIX-PLAT-005',
      description: undefined,
    });
    for (const definition of AUTHORIZATION_ERRORS) expect(Object.isFrozen(definition)).toBe(true);
  });

  test('AUTHORIZATION_ERRORS lists the two, frozen, and composes with the authentication errors', () => {
    expect(Object.isFrozen(AUTHORIZATION_ERRORS)).toBe(true);
    expect(AUTHORIZATION_ERRORS.map((definition) => definition.code)).toEqual([
      'AUTH_FORBIDDEN',
      'AUTH_AUTHORIZER_UNAVAILABLE',
    ]);
    const catalog = createErrorCatalog([
      INTERNAL_UNEXPECTED,
      ...AUTH_ERRORS,
      ...AUTHORIZATION_ERRORS,
    ]);
    expect(catalog.codes).toHaveLength(11);
    expect(catalog.get('AUTH_FORBIDDEN')).toBe(AUTH_FORBIDDEN);
  });

  test('leaves the FIX-PLAT-004 authentication errors unchanged', () => {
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
  });

  test('only the authorizer outage is retryable; a denial is final', () => {
    expect(AUTHORIZATION_ERRORS.filter((definition) => definition.retryable)).toEqual([
      AUTH_AUTHORIZER_UNAVAILABLE,
    ]);
  });

  test('an occurrence carries no details and serialises to code, message and retryable only', () => {
    for (const definition of AUTHORIZATION_ERRORS) {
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
