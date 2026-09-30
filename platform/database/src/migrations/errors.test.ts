import { describe, expect, test } from 'vitest';

import { DATABASE_ERRORS } from '../errors.js';
import {
  DATABASE_MIGRATION_DRIFT,
  DATABASE_MIGRATION_FAILED,
  DATABASE_MIGRATION_INVALID,
  DATABASE_MIGRATION_LOCKED,
  MIGRATION_ERRORS,
} from './errors.js';

describe('migration error definitions (FIX-DATA-002 S-12)', () => {
  test('exactly the four approved definitions, owned by FIX-DATA-002, all INTERNAL', () => {
    expect(MIGRATION_ERRORS.map((definition) => definition.code)).toEqual([
      'DATABASE_MIGRATION_INVALID',
      'DATABASE_MIGRATION_DRIFT',
      'DATABASE_MIGRATION_LOCKED',
      'DATABASE_MIGRATION_FAILED',
    ]);
    expect(Object.isFrozen(MIGRATION_ERRORS)).toBe(true);
    for (const definition of MIGRATION_ERRORS) {
      expect(definition.owner).toBe('FIX-DATA-002');
      expect(definition.category).toBe('INTERNAL');
      expect(definition.message).not.toMatch(/postgres|\$|SELECT|\//i);
    }
  });

  test('statuses and retryability as approved', () => {
    expect(DATABASE_MIGRATION_INVALID).toMatchObject({ status: 500, retryable: false });
    expect(DATABASE_MIGRATION_DRIFT).toMatchObject({ status: 500, retryable: false });
    expect(DATABASE_MIGRATION_LOCKED).toMatchObject({ status: 503, retryable: true });
    expect(DATABASE_MIGRATION_FAILED).toMatchObject({ status: 500, retryable: false });
  });

  test('no code collides with a FIX-DATA-001 definition', () => {
    const existing = new Set(DATABASE_ERRORS.map((definition) => definition.code));
    for (const definition of MIGRATION_ERRORS) expect(existing.has(definition.code)).toBe(false);
  });
});
