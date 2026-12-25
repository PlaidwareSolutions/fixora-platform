import type { ApiResult } from '@fixora/api-client';
import type { AccessState, DenialState } from './access';
import { describe, expect, it } from 'vitest';

import {
  CLAIM_READ_PERMISSION,
  COMPLAINT_READ_PERMISSION,
  INCIDENT_READ_PERMISSION,
  PAYMENT_STAFF_READ_PERMISSION,
  MULTI_FACTOR_CODE,
  NAVIGATION,
  CREDENTIAL_REVIEW_PERMISSION,
  DIAGNOSIS_REVIEW_PERMISSION,
  DISPATCH_EXCEPTION_PERMISSION,
  OPERATIONS_ENTRY_PERMISSIONS,
  OPS_CASE_READ_PERMISSION,
  SERVICE_EXCEPTION_PERMISSIONS,
  accessFromResult,
  decideContext,
  navigationFor,
  nextAccess,
} from './access';

const STAFF = {
  registered: true,
  user_id: '11111111-1111-4111-8111-111111111111',
  account_status: 'ACTIVE',
  version: 1,
  households: [],
  permissions: [DIAGNOSIS_REVIEW_PERMISSION, 'diagnostic.evidence.read'],
};
const HOMEOWNER = {
  registered: true,
  account_status: 'ACTIVE',
  households: [{ household_id: '22222222-2222-4222-8222-222222222222', household_role: 'owner' }],
  permissions: ['account.read', 'diagnostic.create'],
};

describe('decideContext (AC-02, AC-03, AC-07)', () => {
  it('grants only a registered, active account that holds the entry permission', () => {
    const decision = decideContext(STAFF);
    expect(decision).toMatchObject({ phase: 'granted' });
    expect(decision.phase === 'granted' && decision.permissions).toContain(
      DIAGNOSIS_REVIEW_PERMISSION,
    );
  });

  it('admits either surface key alone, and both (founder round 32)', () => {
    expect(OPERATIONS_ENTRY_PERMISSIONS).toEqual([
      DIAGNOSIS_REVIEW_PERMISSION,
      CREDENTIAL_REVIEW_PERMISSION,
    ]);
    for (const permissions of [
      [DIAGNOSIS_REVIEW_PERMISSION],
      [CREDENTIAL_REVIEW_PERMISSION],
      [CREDENTIAL_REVIEW_PERMISSION, DIAGNOSIS_REVIEW_PERMISSION],
    ]) {
      expect(decideContext({ ...STAFF, permissions })).toMatchObject({
        phase: 'granted',
        permissions,
      });
    }
  });

  it('denies a staff account holding neither surface key, whatever else it holds', () => {
    expect(
      decideContext({
        ...STAFF,
        permissions: ['diagnostic.evidence.read', 'credential.verify', 'policy-version.read'],
      }),
    ).toEqual({ phase: 'denied', state: 'forbidden' });
  });

  it('denies a homeowner (no entry permission) as forbidden, whatever else they hold', () => {
    expect(decideContext(HOMEOWNER)).toEqual({ phase: 'denied', state: 'forbidden' });
  });

  it('denies an account with an empty permission list', () => {
    expect(decideContext({ ...STAFF, permissions: [] })).toEqual({
      phase: 'denied',
      state: 'forbidden',
    });
  });

  it('denies an unregistered principal, even one that lists the permission', () => {
    expect(
      decideContext({ registered: false, permissions: [DIAGNOSIS_REVIEW_PERMISSION] }),
    ).toEqual({ phase: 'denied', state: 'not_registered' });
  });

  it.each(['PENDING_VERIFICATION', 'SUSPENDED', 'CLOSED'])(
    'denies status %s even with the permission',
    (status) => {
      expect(decideContext({ ...STAFF, account_status: status })).toEqual({
        phase: 'denied',
        state: 'account_restricted',
      });
    },
  );

  it.each([
    undefined,
    null,
    'ACTIVE',
    [],
    {},
    { registered: 'yes' },
    { registered: true },
    { ...STAFF, account_status: undefined },
    { ...STAFF, permissions: undefined },
    { ...STAFF, permissions: 'diagnostic.review.read' },
    { ...STAFF, permissions: [DIAGNOSIS_REVIEW_PERMISSION, 7] },
  ])('denies a malformed answer as unexpected (%j)', (data) => {
    expect(decideContext(data)).toEqual({ phase: 'denied', state: 'unexpected' });
  });
});

const CORRELATION = '33333333-3333-4333-8333-333333333333';
function failure(status: number, code: string): ApiResult<unknown> {
  return {
    ok: false,
    failure: {
      kind: 'api',
      status,
      code,
      message: 'ignored presentation text',
      retryable: false,
      details: {},
      correlationId: CORRELATION,
    },
  };
}
function ok(data: unknown): ApiResult<unknown> {
  return { ok: true, status: 200, data, replayed: false, correlationId: CORRELATION };
}

describe('accessFromResult (AC-04 to AC-06)', () => {
  it('decides from the data of a success', () => {
    expect(accessFromResult(ok(STAFF)).phase).toBe('granted');
    expect(accessFromResult(ok(HOMEOWNER))).toMatchObject({ state: 'forbidden' });
  });

  it.each([
    [401, 'AUTH_REQUIRED', 'session_expired'],
    [401, 'AUTH_CREDENTIAL_EXPIRED', 'session_expired'],
    [401, 'AUTH_RECENT_SIGN_IN_REQUIRED', 'session_expired'],
    [403, 'AUTH_FORBIDDEN', 'forbidden'],
    [403, 'API_ACTOR_NOT_REGISTERED', 'not_registered'],
    [403, 'IDENTITY_ACCOUNT_RESTRICTED', 'account_restricted'],
    [503, 'AUTH_AUTHORIZER_UNAVAILABLE', 'unavailable'],
    [503, 'DATABASE_UNAVAILABLE', 'unavailable'],
    [503, 'AUTH_PROVIDER_UNAVAILABLE', 'unavailable'],
    [504, 'API_REQUEST_TIMEOUT', 'timeout'],
    [429, 'RATE_LIMITED', 'rate_limited'],
    [500, 'INTERNAL_UNEXPECTED', 'unexpected'],
    [404, 'SOMETHING_NOT_FOUND', 'unexpected'],
    [422, 'VALIDATION_FAILED', 'unexpected'],
  ])('maps %i %s to %s', (status, code, state) => {
    expect(accessFromResult(failure(status, code))).toMatchObject({ phase: 'denied', state });
  });

  it('gives a missing second factor its own state, not "sign in again" (AC-06)', () => {
    expect(accessFromResult(failure(401, MULTI_FACTOR_CODE))).toEqual({
      phase: 'denied',
      state: 'second_factor_required',
      reference: CORRELATION,
    });
  });

  it('maps network, timeout, aborted and malformed failures', () => {
    const f = (kind: 'network' | 'timeout' | 'aborted'): ApiResult<unknown> => ({
      ok: false,
      failure: { kind, correlationId: CORRELATION },
    });
    expect(accessFromResult(f('network'))).toMatchObject({ state: 'offline' });
    expect(accessFromResult(f('timeout'))).toMatchObject({ state: 'timeout' });
    expect(accessFromResult(f('aborted'))).toMatchObject({ state: 'unexpected' });
    expect(
      accessFromResult({
        ok: false,
        failure: { kind: 'malformed', status: 200, correlationId: CORRELATION },
      }),
    ).toMatchObject({ state: 'unexpected' });
  });

  it('never grants on any failure', () => {
    for (const code of ['AUTH_FORBIDDEN', 'X', MULTI_FACTOR_CODE]) {
      for (const status of [200, 204, 400, 401, 403, 500, 503]) {
        expect(accessFromResult(failure(status, code)).phase).toBe('denied');
      }
    }
  });
});

describe('decideContext carries the server user id for "mine" (FIX-OPSW-005 D3)', () => {
  it('returns the id the server named, and none when it named none', () => {
    expect(decideContext(STAFF)).toMatchObject({ phase: 'granted', userId: STAFF.user_id });
    const without = { ...STAFF, user_id: undefined };
    expect(decideContext(without)).toEqual({
      phase: 'granted',
      permissions: [DIAGNOSIS_REVIEW_PERMISSION, 'diagnostic.evidence.read'],
    });
  });
});

describe('nextAccess keeps the last grant for a failure of the server or network only (AC-12, D8)', () => {
  const granted = decideContext(STAFF);
  const denied = (state: DenialState): AccessState => ({ phase: 'denied', state, reference: 'r' });

  it.each(['unavailable', 'timeout', 'offline'] as const)(
    'keeps the grant and marks it degraded on %s',
    (state) => {
      const next = nextAccess(granted, denied(state));
      expect(next).toMatchObject({ phase: 'granted', degraded: state, userId: STAFF.user_id });
    },
  );

  it.each([
    'forbidden',
    'not_registered',
    'account_restricted',
    'second_factor_required',
    'session_expired',
    'rate_limited',
    'unexpected',
  ] as const)('replaces the grant on %s', (state) => {
    expect(nextAccess(granted, denied(state))).toEqual(denied(state));
  });

  it('a fresh grant clears the degraded mark, and a denial without a grant is a denial', () => {
    const degraded = nextAccess(granted, denied('unavailable'));
    expect(nextAccess(degraded, decideContext(STAFF))).toEqual(granted);
    expect(nextAccess(undefined, denied('unavailable'))).toEqual(denied('unavailable'));
    expect(nextAccess({ phase: 'checking' }, denied('timeout'))).toEqual(denied('timeout'));
  });
});

describe('navigationFor (AC-07; founder round 32: each surface by its own key)', () => {
  const paths = (permissions: string[]) => navigationFor(permissions).map((e) => e.path);

  it('a diagnosis reviewer sees the home and AI review, not credential review', () => {
    expect(paths([DIAGNOSIS_REVIEW_PERMISSION])).toEqual(['/ops', '/ops/ai-review']);
  });

  it('a credential reviewer sees the home and credential review, not AI review', () => {
    expect(paths([CREDENTIAL_REVIEW_PERMISSION])).toEqual(['/ops', '/ops/credentials']);
  });

  it('a holder of both sees both, and a holder of neither sees nothing', () => {
    expect(paths([DIAGNOSIS_REVIEW_PERMISSION, CREDENTIAL_REVIEW_PERMISSION])).toEqual([
      '/ops',
      '/ops/ai-review',
      '/ops/credentials',
    ]);
    expect(paths(['account.read'])).toEqual([]);
    expect(paths([])).toEqual([]);
  });

  it('has the home, the AI review queue, (FIX-OPSW-007) the credential review queue and (FIX-OPSW-006) the dispatch exceptions and (FIX-OPSW-011) the service exceptions and (FIX-OPSW-003) the search and (FIX-OPSW-009) the claims, complaints and incidents and (FIX-OPSW-008) the payments: no other queue or case entry', () => {
    expect(NAVIGATION.map((e) => e.path)).toEqual([
      '/ops',
      '/ops/ai-review',
      '/ops/credentials',
      '/ops/dispatch',
      '/ops/exceptions',
      '/ops/search',
      '/ops/claims',
      '/ops/complaints',
      '/ops/incidents',
      '/ops/payments',
    ]);
    expect(NAVIGATION.map((e) => e.permission)).toEqual([
      OPERATIONS_ENTRY_PERMISSIONS,
      DIAGNOSIS_REVIEW_PERMISSION,
      CREDENTIAL_REVIEW_PERMISSION,
      DISPATCH_EXCEPTION_PERMISSION,
      SERVICE_EXCEPTION_PERMISSIONS,
      OPS_CASE_READ_PERMISSION,
      CLAIM_READ_PERMISSION,
      COMPLAINT_READ_PERMISSION,
      INCIDENT_READ_PERMISSION,
      PAYMENT_STAFF_READ_PERMISSION,
    ]);
  });

  it('shows the payments only on payment.staff-read (FIX-OPSW-008 D-1)', () => {
    expect(PAYMENT_STAFF_READ_PERMISSION).toBe('payment.staff-read');
    expect(paths([CREDENTIAL_REVIEW_PERMISSION, PAYMENT_STAFF_READ_PERMISSION])).toEqual([
      '/ops',
      '/ops/credentials',
      '/ops/payments',
    ]);
    expect(paths([CREDENTIAL_REVIEW_PERMISSION, 'payment.capture', 'payout.release'])).toEqual([
      '/ops',
      '/ops/credentials',
    ]);
  });

  it('shows the complaints and the incidents each only on its own read key (FIX-OPSW-009 Part 2 D-13)', () => {
    expect(COMPLAINT_READ_PERMISSION).toBe('risk.complaint.read');
    expect(INCIDENT_READ_PERMISSION).toBe('risk.incident.read');
    expect(paths([CREDENTIAL_REVIEW_PERMISSION, COMPLAINT_READ_PERMISSION])).toEqual([
      '/ops',
      '/ops/credentials',
      '/ops/complaints',
    ]);
    expect(paths([CREDENTIAL_REVIEW_PERMISSION, INCIDENT_READ_PERMISSION])).toEqual([
      '/ops',
      '/ops/credentials',
      '/ops/incidents',
    ]);
    expect(
      paths([CREDENTIAL_REVIEW_PERMISSION, 'risk.complaint.advance', 'risk.incident.open']),
    ).toEqual(['/ops', '/ops/credentials']);
  });

  it('shows the claims only when the server list holds risk.claim.read (FIX-OPSW-009 D-1)', () => {
    expect(CLAIM_READ_PERMISSION).toBe('risk.claim.read');
    expect(paths([CREDENTIAL_REVIEW_PERMISSION, CLAIM_READ_PERMISSION])).toEqual([
      '/ops',
      '/ops/credentials',
      '/ops/claims',
    ]);
    expect(paths([CREDENTIAL_REVIEW_PERMISSION, 'risk.claim.decide'])).toEqual([
      '/ops',
      '/ops/credentials',
    ]);
  });

  it('shows the dispatch exceptions only when the server list holds dispatch.exception.read (FIX-OPSW-006 D-1)', () => {
    expect(DISPATCH_EXCEPTION_PERMISSION).toBe('dispatch.exception.read');
    expect(paths([CREDENTIAL_REVIEW_PERMISSION, DISPATCH_EXCEPTION_PERMISSION])).toEqual([
      '/ops',
      '/ops/credentials',
      '/ops/dispatch',
    ]);
    // another dispatch key, or an entry key alone, does not show it
    for (const key of [
      'dispatch.assign',
      'dispatch.match',
      'dispatch.escalate',
      'work-order.read',
    ]) {
      expect(paths([CREDENTIAL_REVIEW_PERMISSION, key]), key).toEqual(['/ops', '/ops/credentials']);
    }
  });

  it('shows the service exceptions for either of their keys and no other (FIX-OPSW-011 D-9)', () => {
    expect(SERVICE_EXCEPTION_PERMISSIONS).toEqual(['work-order.staff-read', 'job-failure.read']);
    for (const key of SERVICE_EXCEPTION_PERMISSIONS) {
      expect(paths([CREDENTIAL_REVIEW_PERMISSION, key]), key).toEqual([
        '/ops',
        '/ops/credentials',
        '/ops/exceptions',
      ]);
    }
    for (const key of ['work-order.read', 'audit-event.read', 'dispatch.exception.read']) {
      expect(paths([CREDENTIAL_REVIEW_PERMISSION, key]), key).not.toContain('/ops/exceptions');
    }
    // neither key admits to the shell on its own
    for (const key of SERVICE_EXCEPTION_PERMISSIONS) {
      expect(OPERATIONS_ENTRY_PERMISSIONS).not.toContain(key);
    }
  });

  it('the dispatch key alone does not admit to the shell (founder round 32 names the two review keys)', () => {
    expect(OPERATIONS_ENTRY_PERMISSIONS).not.toContain(DISPATCH_EXCEPTION_PERMISSION);
    expect(paths([DISPATCH_EXCEPTION_PERMISSION])).toEqual(['/ops/dispatch']);
  });
});
