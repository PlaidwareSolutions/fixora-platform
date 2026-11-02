import { AppError, createErrorCatalog } from '@fixora/platform-errors';
import { describeError } from '@fixora/platform-observability';
import { describe, expect, test } from 'vitest';

import { HOME_ERRORS, HOME_PROPERTY_NOT_FOUND, HOME_WRITE_REJECTED } from './home-errors.js';

describe('FIX-HOME-001 D10: home errors', () => {
  test('the two definitions compose into one catalog, owned by FIX-HOME-001', () => {
    const catalog = createErrorCatalog(HOME_ERRORS);
    expect(HOME_ERRORS.map((definition) => definition.code)).toEqual([
      'HOME_PROPERTY_NOT_FOUND',
      'HOME_WRITE_REJECTED',
    ]);
    for (const definition of HOME_ERRORS) {
      expect(catalog.get(definition.code)).toBe(definition);
      expect(definition.owner).toBe('FIX-HOME-001');
      expect(definition.retryable).toBe(false);
    }
    expect([HOME_PROPERTY_NOT_FOUND.category, HOME_PROPERTY_NOT_FOUND.status]).toEqual([
      'NOT_FOUND',
      404,
    ]);
    expect([HOME_WRITE_REJECTED.category, HOME_WRITE_REJECTED.status]).toEqual(['INTERNAL', 500]);
  });

  test('both serialise and log as fixed text with no details', () => {
    for (const definition of HOME_ERRORS) {
      const error = new AppError(definition);
      expect(JSON.parse(JSON.stringify(error))).toEqual({
        code: definition.code,
        message: definition.message,
        retryable: false,
      });
      const described = describeError(error);
      expect(described.error).not.toHaveProperty('details');
      expect(described.error.message).toBe(definition.message);
    }
  });
});
