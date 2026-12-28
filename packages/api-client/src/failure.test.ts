import { describe, expect, it } from 'vitest';

import { type ApiFailure, classifyFailure, isOutcomeUnknown, isRetryable } from './failure.js';

const C = '22222222-2222-4222-8222-222222222222';

function api(status: number, code: string, message = 'text'): ApiFailure {
  return { kind: 'api', status, code, message, retryable: false, details: {}, correlationId: C };
}

describe('classifyFailure', () => {
  it.each([
    [401, 'AUTH_REQUIRED', 'session_expired'],
    [401, 'AUTH_CREDENTIAL_INVALID', 'session_expired'],
    [401, 'AUTH_CREDENTIAL_EXPIRED', 'session_expired'],
    [401, 'AUTH_RECENT_SIGN_IN_REQUIRED', 'session_expired'], // not the `_REQUIRED` validation family
    [401, 'AUTH_MULTI_FACTOR_REQUIRED', 'session_expired'],
    [401, 'AUTH_SESSION_TOO_OLD', 'session_expired'],
    [503, 'AUTH_PROVIDER_UNAVAILABLE', 'provider_unavailable'],
    [403, 'AUTH_FORBIDDEN', 'forbidden'],
    [403, 'API_ACTOR_NOT_REGISTERED', 'not_registered'],
    [404, 'IDENTITY_HOUSEHOLD_NOT_FOUND', 'not_found'],
    [403, 'IDENTITY_ACCOUNT_RESTRICTED', 'account_restricted'],
    [400, 'IDENTITY_REQUEST_INVALID', 'validation'],
    [400, 'API_BODY_INVALID_JSON', 'validation'],
    [409, 'VERSION_CONFLICT', 'conflict'],
    [409, 'IDEMPOTENCY_KEY_REUSED', 'key_reused'],
    [409, 'IDEMPOTENCY_REQUEST_IN_PROGRESS', 'in_progress'],
    [429, 'ANY_CODE', 'rate_limited'],
    [503, 'DATABASE_UNAVAILABLE', 'unavailable'],
    [500, 'INTERNAL_UNEXPECTED', 'unexpected'],
  ] as const)('%i %s -> %s', (status, code, state) => {
    expect(classifyFailure(api(status, code))).toBe(state);
  });

  it('never reads the message: replacing every message changes no state (AC-11)', () => {
    const codes = [
      'AUTH_REQUIRED',
      'VERSION_CONFLICT',
      'IDENTITY_HOUSEHOLD_NOT_FOUND',
      'INTERNAL_UNEXPECTED',
    ];
    for (const code of codes) {
      expect(classifyFailure(api(409, code, 'not found, forbidden, expired'))).toBe(
        classifyFailure(api(409, code, '')),
      );
    }
  });

  it('maps transport failures and says which are retryable with the same key', () => {
    expect(classifyFailure({ kind: 'network', correlationId: C })).toBe('offline');
    expect(classifyFailure({ kind: 'timeout', correlationId: C })).toBe('timeout');
    expect(classifyFailure({ kind: 'malformed', status: 502, correlationId: C })).toBe(
      'unexpected',
    );
    expect(isRetryable({ kind: 'network', correlationId: C })).toBe(true);
    expect(isRetryable(api(409, 'IDEMPOTENCY_REQUEST_IN_PROGRESS'))).toBe(true);
    expect(isRetryable(api(409, 'IDEMPOTENCY_KEY_REUSED'))).toBe(false);
    expect(isRetryable(api(409, 'VERSION_CONFLICT'))).toBe(false);
  });

  it('says which writes may still have been carried out: no answer, one that cannot be read, a server error', () => {
    for (const failure of [
      { kind: 'network', correlationId: C },
      { kind: 'timeout', correlationId: C },
      { kind: 'aborted', correlationId: C },
      { kind: 'malformed', status: 200, correlationId: C },
      { kind: 'malformed', status: 403, correlationId: C },
      api(500, 'INTERNAL_UNEXPECTED'),
      api(503, 'DATABASE_COMMIT_UNKNOWN'),
      api(409, 'IDEMPOTENCY_REQUEST_IN_PROGRESS'),
    ] as const) {
      expect(isOutcomeUnknown(failure)).toBe(true);
    }
    for (const [status, code] of [
      [401, 'AUTH_CREDENTIAL_EXPIRED'],
      [403, 'AUTH_FORBIDDEN'],
      [409, 'VERSION_CONFLICT'],
      [418, 'SOMETHING_NEW'],
      [429, 'RATE_LIMITED'],
    ] as const) {
      expect(isOutcomeUnknown(api(status, code))).toBe(false);
    }
    // the caller gave up before anything was sent
    expect(isOutcomeUnknown({ kind: 'aborted', correlationId: C, notSent: true })).toBe(false);
  });
});
