import { AppError, createErrorCatalog, toErrorResponse } from '@fixora/platform-errors';
import { describe, expect, test } from 'vitest';

import {
  DATABASE_ERRORS,
  DATABASE_PROVISIONING_FAILED,
  DATABASE_SCHEMA_MISSING,
  DATABASE_UNAVAILABLE,
} from './errors.js';

const NOT_A_REAL_PASSWORD = 'not-a-real-password';

const DRIVER_TEXT = `connection refused: postgres://fixora:${NOT_A_REAL_PASSWORD}@db.internal/fixora`;

describe('the FIX-DATA-001 error definitions', () => {
  test('carry exactly the approved metadata', () => {
    expect(DATABASE_UNAVAILABLE).toEqual({
      code: 'DATABASE_UNAVAILABLE',
      category: 'INTERNAL',
      status: 503,
      retryable: true,
      message: 'The database is not available.',
      owner: 'FIX-DATA-001',
    });
    expect(DATABASE_PROVISIONING_FAILED).toEqual({
      code: 'DATABASE_PROVISIONING_FAILED',
      category: 'INTERNAL',
      status: 500,
      retryable: false,
      message: 'The database schema baseline could not be applied.',
      owner: 'FIX-DATA-001',
    });
    expect(DATABASE_SCHEMA_MISSING).toEqual({
      code: 'DATABASE_SCHEMA_MISSING',
      category: 'INTERNAL',
      status: 503,
      retryable: false,
      message: 'One or more approved database schemas are missing.',
      owner: 'FIX-DATA-001',
    });
  });

  test('are exactly three, frozen, and compose into a catalog without duplicates', () => {
    expect(DATABASE_ERRORS).toHaveLength(3);
    expect(Object.isFrozen(DATABASE_ERRORS)).toBe(true);
    const catalog = createErrorCatalog([...DATABASE_ERRORS]);
    expect(catalog.get('DATABASE_UNAVAILABLE')).toBe(DATABASE_UNAVAILABLE);
    expect(catalog.get('DATABASE_SCHEMA_MISSING')).toBe(DATABASE_SCHEMA_MISSING);
  });

  test('a driver error kept on cause never reaches the envelope or serialisation', () => {
    const failure = new AppError(DATABASE_UNAVAILABLE, { cause: new Error(DRIVER_TEXT) });
    expect(failure.cause).toBeInstanceOf(Error);
    expect(failure.message).not.toContain('postgres://');
    expect(JSON.stringify(failure)).not.toContain('not-a-real-password');
    expect(JSON.stringify(failure)).not.toContain('db.internal');
    const response = toErrorResponse(failure, { request_id: 'r1', correlation_id: 'c1' });
    expect(response.status).toBe(503);
    expect(JSON.stringify(response.body)).not.toContain('db.internal');
    expect(response.body.error).toEqual({
      code: 'DATABASE_UNAVAILABLE',
      message: 'The database is not available.',
      retryable: true,
    });
  });
});
