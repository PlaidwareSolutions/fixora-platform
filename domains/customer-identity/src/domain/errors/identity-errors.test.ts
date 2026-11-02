import { AppError, createErrorCatalog } from '@fixora/platform-errors';
import { describeError } from '@fixora/platform-observability';
import { describe, expect, test } from 'vitest';

import {
  IDENTITY_ALREADY_MAPPED,
  IDENTITY_ERRORS,
  IDENTITY_HOUSEHOLD_NOT_FOUND,
  IDENTITY_HOUSEHOLD_VERSION_CONFLICT,
  IDENTITY_USER_ERASED,
  IDENTITY_USER_NOT_FOUND,
  IDENTITY_USER_VERSION_CONFLICT,
  IDENTITY_WRITE_REJECTED,
} from './identity-errors.js';

describe('FIX-ID-001 identity errors', () => {
  test('the seven definitions compose into one catalog, owned by FIX-ID-001', () => {
    const catalog = createErrorCatalog(IDENTITY_ERRORS);
    expect(IDENTITY_ERRORS.map((definition) => definition.code)).toEqual([
      'IDENTITY_ALREADY_MAPPED',
      'IDENTITY_USER_ERASED',
      'IDENTITY_USER_NOT_FOUND',
      'IDENTITY_HOUSEHOLD_NOT_FOUND',
      'IDENTITY_USER_VERSION_CONFLICT',
      'IDENTITY_HOUSEHOLD_VERSION_CONFLICT',
      'IDENTITY_WRITE_REJECTED',
    ]);
    for (const definition of IDENTITY_ERRORS) {
      expect(catalog.get(definition.code)).toBe(definition);
      expect(definition.owner).toBe('FIX-ID-001');
      expect(definition.retryable).toBe(false);
    }
  });

  test('categories and statuses: conflicts 409, absences 404, a rejected write 500', () => {
    for (const definition of [
      IDENTITY_ALREADY_MAPPED,
      IDENTITY_USER_ERASED,
      IDENTITY_USER_VERSION_CONFLICT,
      IDENTITY_HOUSEHOLD_VERSION_CONFLICT,
    ]) {
      expect([definition.category, definition.status]).toEqual(['CONFLICT', 409]);
    }
    for (const definition of [IDENTITY_USER_NOT_FOUND, IDENTITY_HOUSEHOLD_NOT_FOUND]) {
      expect([definition.category, definition.status]).toEqual(['NOT_FOUND', 404]);
    }
    expect([IDENTITY_WRITE_REJECTED.category, IDENTITY_WRITE_REJECTED.status]).toEqual([
      'INTERNAL',
      500,
    ]);
  });

  test('D9: IDENTITY_ALREADY_MAPPED and IDENTITY_USER_ERASED serialise and log as fixed text with no details', () => {
    for (const definition of [IDENTITY_ALREADY_MAPPED, IDENTITY_USER_ERASED]) {
      const error = new AppError(definition);
      expect(JSON.parse(JSON.stringify(error))).toEqual({
        code: definition.code,
        message: definition.message,
        retryable: false,
      });
      const described = describeError(error);
      expect(described.error).not.toHaveProperty('details');
      expect(described.error.message).toBe(definition.message);
      // the messages name no account, provider or subject
      expect(definition.message).not.toMatch(/[0-9a-f]{8}-|provider|subject/i);
    }
  });
});
