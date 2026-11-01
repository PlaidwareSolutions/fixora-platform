import { AppError, createErrorCatalog, toErrorResponse } from '@fixora/platform-errors';
import { describe, expect, test } from 'vitest';

import { RATE_LIMITED, RATE_LIMIT_UNAVAILABLE, SECURITY_ERRORS } from './errors.js';

describe('the security error definitions', () => {
  test('RATE_LIMITED is a retryable 429 in the provisional POLICY category', () => {
    expect(RATE_LIMITED).toMatchObject({
      code: 'RATE_LIMITED',
      category: 'POLICY',
      status: 429,
      retryable: true,
      owner: 'FIX-SEC-002',
    });
    expect(RATE_LIMITED.description).toContain('provisional');
  });

  test('RATE_LIMIT_UNAVAILABLE is a retryable 503 in the INTERNAL category', () => {
    expect(RATE_LIMIT_UNAVAILABLE).toMatchObject({
      code: 'RATE_LIMIT_UNAVAILABLE',
      category: 'INTERNAL',
      status: 503,
      retryable: true,
      owner: 'FIX-SEC-002',
    });
  });

  test('the two compose into one catalog, and the wire body carries no details or cause', () => {
    expect(createErrorCatalog(SECURITY_ERRORS).codes).toEqual([
      'RATE_LIMITED',
      'RATE_LIMIT_UNAVAILABLE',
    ]);
    expect(Object.isFrozen(SECURITY_ERRORS)).toBe(true);
    const response = toErrorResponse(
      new AppError(RATE_LIMIT_UNAVAILABLE, { cause: new Error('redis down at 10.0.0.1') }),
      { request_id: 'req-1', correlation_id: 'corr-1' },
    );
    expect(response.status).toBe(503);
    expect(JSON.stringify(response.body)).not.toContain('10.0.0.1');
    expect(response.body.error).toEqual({
      code: 'RATE_LIMIT_UNAVAILABLE',
      message: RATE_LIMIT_UNAVAILABLE.message,
      retryable: true,
    });
  });
});
