import { definePermission } from '@fixora/platform-auth';
import { describe, expect, test } from 'vitest';

import { pipelineErrors, routeErrorCodes } from './route-errors.js';
import { defineRoute } from './router.js';

/** FIX-ID-002 D13: the pipeline's codes follow a route's declarations, sorted and distinct. */
const PERMISSION = definePermission({ key: 'test.route', owner: 'tests', description: 'A test.' });
const handle = () => Promise.resolve({ data: null });

describe('pipelineErrors', () => {
  test('ADR-0014: recency and factor declarations add their codes, and only then', () => {
    const base = {
      method: 'POST' as const,
      path: '/api/v1/x',
      operationId: 'x',
      auth: 'authenticated' as const,
      handle,
    };
    const plain = routeErrorCodes(defineRoute({ ...base, access: { permission: PERMISSION } }));
    expect(plain).not.toContain('AUTH_RECENT_SIGN_IN_REQUIRED');
    // the factor and age codes are on every authorising route: a staff grant is held to them whatever
    // the route declares (ADR-0014 note of 2026-11-09, FIX-SEC-004 H-S1)
    expect(plain).toContain('AUTH_MULTI_FACTOR_REQUIRED');
    expect(plain).toContain('AUTH_SESSION_TOO_OLD');
    const strict = routeErrorCodes(
      defineRoute({
        ...base,
        access: { permission: PERMISSION, recentAuthentication: true, requiredFactors: 'multi' },
      }),
    );
    expect(strict).toContain('AUTH_RECENT_SIGN_IN_REQUIRED');
    expect(strict).toContain('AUTH_MULTI_FACTOR_REQUIRED');
  });

  test('an anonymous read answers only the unexpected failure and the deadline', () => {
    const route = defineRoute({
      method: 'GET',
      path: '/api/v1/x',
      operationId: 'x',
      auth: 'anonymous',
      handle,
    });
    expect(pipelineErrors(route).map((d) => d.code)).toEqual([
      'API_REQUEST_TIMEOUT',
      'INTERNAL_UNEXPECTED',
    ]);
  });

  test('an authenticated read answers every code of the read transactions its actor step and handler open (review finding: GET catalogs lacked them)', () => {
    const codes = routeErrorCodes(
      defineRoute({
        method: 'GET',
        path: '/api/v1/x',
        operationId: 'x',
        auth: 'authenticated',
        access: { permission: PERMISSION },
        handle,
      }),
    );
    for (const code of [
      'DATABASE_COMMIT_UNKNOWN',
      'DATABASE_SERIALIZATION_FAILURE',
      'DATABASE_STATEMENT_FAILED',
      'DATABASE_UNAVAILABLE',
    ]) {
      expect(codes, code).toContain(code);
    }
  });

  test('an authenticated, idempotent, versioned JSON route adds each step, and the actor refusal unless unregistered principals are allowed', () => {
    const declared = {
      method: 'POST' as const,
      path: '/api/v1/x',
      operationId: 'x',
      auth: 'authenticated' as const,
      body: 'json' as const,
      idempotency: 'required' as const,
      concurrency: 'expected-version' as const,
      handle,
    };
    const codes = routeErrorCodes(defineRoute({ ...declared, access: { permission: PERMISSION } }));
    expect(codes).toEqual([
      'API_ACTOR_NOT_REGISTERED',
      'API_BODY_INVALID_JSON',
      'API_BODY_TOO_LARGE',
      'API_REQUEST_TIMEOUT',
      'API_UNSUPPORTED_MEDIA_TYPE',
      'AUTH_AUTHORIZER_UNAVAILABLE',
      'AUTH_CREDENTIAL_EXPIRED',
      'AUTH_CREDENTIAL_INVALID',
      'AUTH_FORBIDDEN',
      'AUTH_MULTI_FACTOR_REQUIRED',
      'AUTH_PROVIDER_UNAVAILABLE',
      'AUTH_REQUIRED',
      'AUTH_SESSION_TOO_OLD',
      'DATABASE_COMMIT_UNKNOWN',
      'DATABASE_SERIALIZATION_FAILURE',
      'DATABASE_STATEMENT_FAILED',
      'DATABASE_UNAVAILABLE',
      'EXPECTED_VERSION_INVALID',
      'EXPECTED_VERSION_REQUIRED',
      'IDEMPOTENCY_KEY_INVALID',
      'IDEMPOTENCY_KEY_REQUIRED',
      'IDEMPOTENCY_KEY_REUSED',
      'IDEMPOTENCY_REQUEST_IN_PROGRESS',
      'INTERNAL_UNEXPECTED',
    ]);
    const open = routeErrorCodes(
      defineRoute({ ...declared, access: { permission: PERMISSION, allowUnregistered: true } }),
    );
    expect(open).not.toContain('API_ACTOR_NOT_REGISTERED');
    expect(open.length).toBe(codes.length - 1);
  });
});
