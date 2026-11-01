import { AppError, isErrorCategory, isErrorStatus, toErrorResponse } from '@fixora/platform-errors';
import { describe, expect, test } from 'vitest';

import {
  API_BODY_INVALID_JSON,
  API_BODY_TOO_LARGE,
  API_CORS_ORIGIN_NOT_ALLOWED,
  API_CORS_PREFLIGHT_REFUSED,
  API_ERRORS,
  API_METHOD_NOT_ALLOWED,
  API_REQUEST_TIMEOUT,
  API_ROUTE_NOT_FOUND,
  API_UNSUPPORTED_MEDIA_TYPE,
} from './errors.js';

describe('the API boundary errors', () => {
  test('ten distinct definitions, each valid under the taxonomy with a permitted status, owned by FIX-API-001, FIX-API-006 (the stream cap), FIX-OBS-001 (readiness) or FIX-SEC-002 (cross-origin)', () => {
    const codes = API_ERRORS.map((definition) => definition.code);
    expect(codes).toEqual([
      'API_ROUTE_NOT_FOUND',
      'API_METHOD_NOT_ALLOWED',
      'API_UNSUPPORTED_MEDIA_TYPE',
      'API_BODY_TOO_LARGE',
      'API_BODY_INVALID_JSON',
      'API_REQUEST_TIMEOUT',
      'API_STREAM_CAPACITY',
      'API_NOT_READY',
      'API_CORS_ORIGIN_NOT_ALLOWED',
      'API_CORS_PREFLIGHT_REFUSED',
    ]);
    expect(new Set(codes).size).toBe(10);
    for (const definition of API_ERRORS) {
      expect(isErrorStatus(definition.status), definition.code).toBe(true);
      expect(isErrorCategory(definition.category), definition.code).toBe(true);
      expect(definition.owner).toBe(
        definition.code === 'API_STREAM_CAPACITY'
          ? 'FIX-API-006'
          : definition.code === 'API_NOT_READY'
            ? 'FIX-OBS-001'
            : definition.code.startsWith('API_CORS_')
              ? 'FIX-SEC-002'
              : 'FIX-API-001',
      );
      expect(definition.message.trim()).not.toBe('');
      expect(Object.isFrozen(definition)).toBe(true);
    }
  });

  test('statuses and retryability follow decision D7: 405, 413 and 415 are never used', () => {
    expect([API_ROUTE_NOT_FOUND.category, API_ROUTE_NOT_FOUND.status]).toEqual(['NOT_FOUND', 404]);
    for (const validation of [
      API_METHOD_NOT_ALLOWED,
      API_UNSUPPORTED_MEDIA_TYPE,
      API_BODY_TOO_LARGE,
      API_BODY_INVALID_JSON,
    ]) {
      expect([validation.category, validation.status, validation.retryable]).toEqual([
        'VALIDATION',
        400,
        false,
      ]);
    }
    expect([
      API_REQUEST_TIMEOUT.category,
      API_REQUEST_TIMEOUT.status,
      API_REQUEST_TIMEOUT.retryable,
    ]).toEqual(['INTERNAL', 503, true]);
    expect(API_ERRORS.some((d) => [405, 413, 415].includes(d.status))).toBe(false);
  });

  test('a refused preflight is POLICY 403 for the origin and VALIDATION 400 for the method or headers, neither retryable (FIX-SEC-002 D9)', () => {
    expect([
      API_CORS_ORIGIN_NOT_ALLOWED.category,
      API_CORS_ORIGIN_NOT_ALLOWED.status,
      API_CORS_ORIGIN_NOT_ALLOWED.retryable,
    ]).toEqual(['POLICY', 403, false]);
    expect([
      API_CORS_PREFLIGHT_REFUSED.category,
      API_CORS_PREFLIGHT_REFUSED.status,
      API_CORS_PREFLIGHT_REFUSED.retryable,
    ]).toEqual(['VALIDATION', 400, false]);
  });

  test('an occurrence translates to the standard envelope with its details and the given identifiers', () => {
    const meta = { request_id: 'r', correlation_id: 'c' };
    const response = toErrorResponse(
      new AppError(API_METHOD_NOT_ALLOWED, { details: { allowed: ['GET', 'DELETE'] } }),
      meta,
    );
    expect(response.status).toBe(400);
    expect(response.body).toEqual({
      error: {
        code: 'API_METHOD_NOT_ALLOWED',
        message: 'This method is not allowed for this path.',
        retryable: false,
        details: { allowed: ['GET', 'DELETE'] },
      },
      meta,
    });
  });
});
