import { describe, expect, test } from 'vitest';

import { isAppError } from '@fixora/platform-errors';

import { AUTH_ERRORS } from './errors.js';
import { authenticatedPrincipal } from './principal.js';
import {
  CLOCK_SKEW_TOLERANCE_MS,
  AUTHENTICATOR_FACTORS,
  COUNTED_FACTORS,
  RECENT_AUTHENTICATION_WINDOW_MS,
  SESSION_AGE_RULES,
  STAFF_SESSION_MAX_AGE_MS,
  TECHNICIAN_SESSION_MAX_AGE_MS,
  requireMultiFactor,
  requireRecentAuthentication,
  requireRecentAuthenticationAt,
  requireSessionWithin,
} from './recent.js';

const NOW = new Date('2026-11-03T12:00:00.000Z');
const identity = { provider: 'fake', subject: 'user-1' };
const at = (minutesAgo: number): string =>
  new Date(NOW.getTime() - minutesAgo * 60_000).toISOString();
const facts = (
  authenticatedAt: string,
  factors: readonly ('email_code' | 'passkey' | 'totp')[] = ['email_code'],
) => ({ authenticatedAt, factors, emailVerified: true }) as const;

function codeOf(run: () => void): string | undefined {
  try {
    run();
  } catch (error) {
    return isAppError(error) ? error.code : 'NOT_APP_ERROR';
  }
  return undefined;
}

describe('requireRecentAuthentication (ADR-0014 decision 2)', () => {
  test('the clock skew tolerance is 60 seconds', () => {
    expect(CLOCK_SKEW_TOLERANCE_MS).toBe(60_000);
  });

  test('a time that does not parse is refused', () => {
    const principal = authenticatedPrincipal(identity, facts('not a time'));
    expect(
      codeOf(() => {
        requireRecentAuthentication(principal, { now: NOW });
      }),
    ).toBe('AUTH_RECENT_SIGN_IN_REQUIRED');
  });

  test('the window is 15 minutes (founder, OD-HO-001-04 item 6)', () => {
    expect(RECENT_AUTHENTICATION_WINDOW_MS).toBe(15 * 60 * 1000);
  });

  test.each([
    ['just now', 0, undefined],
    ['14 minutes ago', 14, undefined],
    ['exactly 15 minutes ago', 15, undefined],
    ['16 minutes ago', 16, 'AUTH_RECENT_SIGN_IN_REQUIRED'],
    ['a day ago', 24 * 60, 'AUTH_RECENT_SIGN_IN_REQUIRED'],
    ['30 seconds in the future (clock skew)', -0.5, undefined],
    ['exactly the skew tolerance in the future', -1, undefined],
    ['past the skew tolerance in the future', -1.01, 'AUTH_RECENT_SIGN_IN_REQUIRED'],
    ['an hour in the future', -60, 'AUTH_RECENT_SIGN_IN_REQUIRED'],
  ])('authenticated %s', (_label, minutesAgo, expected) => {
    const principal = authenticatedPrincipal(identity, facts(at(minutesAgo)));
    expect(
      codeOf(() => {
        requireRecentAuthentication(principal, { now: NOW });
      }),
    ).toBe(expected);
  });

  test('a principal with no facts is not recent (fail closed)', () => {
    expect(
      codeOf(() => {
        requireRecentAuthentication(authenticatedPrincipal(identity), { now: NOW });
      }),
    ).toBe('AUTH_RECENT_SIGN_IN_REQUIRED');
  });

  test('withinMs overrides the window', () => {
    const principal = authenticatedPrincipal(identity, facts(at(5)));
    expect(
      codeOf(() => {
        requireRecentAuthentication(principal, { now: NOW, withinMs: 60_000 });
      }),
    ).toBe('AUTH_RECENT_SIGN_IN_REQUIRED');
  });
});

describe('requireRecentAuthenticationAt (FIX-RISK-012 D-6: the same rule over a bare time)', () => {
  const run = (value: string | undefined, withinMs?: number): string | undefined =>
    codeOf(() => {
      requireRecentAuthenticationAt(value, {
        now: NOW,
        ...(withinMs === undefined ? {} : { withinMs }),
      });
    });

  test('a time inside the window and the skew passes; the window edge passes', () => {
    expect(run(at(0))).toBeUndefined();
    expect(run(at(14))).toBeUndefined();
    expect(run(at(RECENT_AUTHENTICATION_WINDOW_MS / 60_000))).toBeUndefined();
    expect(run(new Date(NOW.getTime() + CLOCK_SKEW_TOLERANCE_MS).toISOString())).toBeUndefined();
  });

  test('a stale, future, missing, unreadable or non-text time is refused', () => {
    expect(run(at(16))).toBe('AUTH_RECENT_SIGN_IN_REQUIRED');
    expect(run(new Date(NOW.getTime() + CLOCK_SKEW_TOLERANCE_MS + 1).toISOString())).toBe(
      'AUTH_RECENT_SIGN_IN_REQUIRED',
    );
    expect(run(undefined)).toBe('AUTH_RECENT_SIGN_IN_REQUIRED');
    expect(run('not a time')).toBe('AUTH_RECENT_SIGN_IN_REQUIRED');
    expect(run(12 as unknown as string)).toBe('AUTH_RECENT_SIGN_IN_REQUIRED');
    expect(run(at(5), 60_000)).toBe('AUTH_RECENT_SIGN_IN_REQUIRED');
  });
});

describe('requireMultiFactor (ADR-0014 decision 3)', () => {
  test('multi needs two distinct factor kinds', () => {
    const two = authenticatedPrincipal(identity, facts(at(0), ['email_code', 'totp']));
    const one = authenticatedPrincipal(identity, facts(at(0), ['passkey']));
    expect(
      codeOf(() => {
        requireMultiFactor(two);
      }),
    ).toBeUndefined();
    expect(
      codeOf(() => {
        requireMultiFactor(one);
      }),
    ).toBe('AUTH_MULTI_FACTOR_REQUIRED');
    expect(
      codeOf(() => {
        requireMultiFactor(authenticatedPrincipal(identity));
      }),
    ).toBe('AUTH_MULTI_FACTOR_REQUIRED');
  });

  // FIX-SEC-004 HIGH review M-A and M-B (lead ruling 2026-11-07, founder ratification queued)
  test.each([
    [['email_code', 'totp'], undefined],
    [['passkey', 'email_code'], 'AUTH_MULTI_FACTOR_REQUIRED'],
    [['passkey', 'password', 'email_code'], 'AUTH_MULTI_FACTOR_REQUIRED'],
    [['passkey', 'totp'], undefined],
    [['password', 'totp'], undefined],
    [['email_code', 'password'], 'AUTH_MULTI_FACTOR_REQUIRED'],
    [['email_code', 'oauth'], 'AUTH_MULTI_FACTOR_REQUIRED'],
    [['email_code', 'other'], 'AUTH_MULTI_FACTOR_REQUIRED'],
    [['totp', 'other'], 'AUTH_MULTI_FACTOR_REQUIRED'],
    [['passkey'], 'AUTH_MULTI_FACTOR_REQUIRED'],
    [['totp'], 'AUTH_MULTI_FACTOR_REQUIRED'],
    [['other'], 'AUTH_MULTI_FACTOR_REQUIRED'],
  ] as const)('factors %j: %s', (factors, expected) => {
    const principal = authenticatedPrincipal(identity, {
      authenticatedAt: at(0),
      factors,
      emailVerified: true,
    });
    expect(
      codeOf(() => {
        requireMultiFactor(principal);
      }),
    ).toBe(expected);
  });

  test('the one authenticator kind is the authenticator app; other never counts', () => {
    expect(AUTHENTICATOR_FACTORS).toEqual(['totp']);
    expect(COUNTED_FACTORS).not.toContain('other');
  });

  test('both codes are in the package catalog', () => {
    const codes = AUTH_ERRORS.map((entry) => entry.code);
    expect(codes).toContain('AUTH_RECENT_SIGN_IN_REQUIRED');
    expect(codes).toContain('AUTH_MULTI_FACTOR_REQUIRED');
  });
});

describe('requireSessionWithin (ADR-0014 amendment of 2026-11-07, FIX-SEC-004)', () => {
  const started = (sessionStartedAt: string | undefined, authenticatedAt = at(1)) =>
    authenticatedPrincipal(identity, {
      ...facts(authenticatedAt, ['email_code', 'totp']),
      ...(sessionStartedAt === undefined ? {} : { sessionStartedAt }),
    });
  const refusal = (principal: ReturnType<typeof started>) =>
    codeOf(() => {
      requireSessionWithin(principal, { now: NOW });
    });

  test('the staff limit is 8 hours (founder, OD-HO-001-04 item 7); the rule table holds staff and technician', () => {
    expect(STAFF_SESSION_MAX_AGE_MS).toBe(8 * 60 * 60 * 1000);
    expect(SESSION_AGE_RULES).toEqual({
      staff: STAFF_SESSION_MAX_AGE_MS,
      technician: TECHNICIAN_SESSION_MAX_AGE_MS,
    });
    expect(Object.isFrozen(SESSION_AGE_RULES)).toBe(true);
  });

  test('the technician limit is 12 hours (founder, OD-HO-001-04 item 7; round 10 decision 3)', () => {
    expect(TECHNICIAN_SESSION_MAX_AGE_MS).toBe(12 * 60 * 60 * 1000);
    expect(SESSION_AGE_RULES.technician).toBe(720 * 60 * 1000);
  });

  test.each([
    ['just begun', 0, undefined],
    ['the technician limit less a minute', 12 * 60 - 1, undefined],
    ['exactly the technician limit', 12 * 60, undefined],
    ['one minute past the technician limit', 12 * 60 + 1, 'AUTH_SESSION_TOO_OLD'],
    ['a 29-day token', 29 * 24 * 60, 'AUTH_SESSION_TOO_OLD'],
  ])('under the technician rule, a session %s', (_name, minutesAgo, expected) => {
    expect(
      codeOf(() => {
        requireSessionWithin(started(at(minutesAgo)), {
          now: NOW,
          maxAgeMs: SESSION_AGE_RULES.technician,
        });
      }),
    ).toBe(expected);
  });

  test('the technician rule fails closed on an unreadable or missing start', () => {
    for (const bad of [undefined, 'yesterday']) {
      expect(
        codeOf(() => {
          requireSessionWithin(started(bad), { now: NOW, maxAgeMs: SESSION_AGE_RULES.technician });
        }),
      ).toBe('AUTH_SESSION_TOO_OLD');
    }
  });

  test('a nine-hour session passes the technician rule and is refused by the staff rule', () => {
    const nine = started(at(9 * 60));
    expect(
      codeOf(() => {
        requireSessionWithin(nine, { now: NOW, maxAgeMs: SESSION_AGE_RULES.technician });
      }),
    ).toBeUndefined();
    expect(refusal(nine)).toBe('AUTH_SESSION_TOO_OLD');
  });

  test.each([
    ['just begun', 0, undefined],
    ['one minute short of the limit', 8 * 60 - 1, undefined],
    ['exactly at the limit', 8 * 60, undefined],
    ['one minute past the limit', 8 * 60 + 1, 'AUTH_SESSION_TOO_OLD'],
    ['a homeowner-length session of 29 days', 29 * 24 * 60, 'AUTH_SESSION_TOO_OLD'],
  ])('a session %s', (_name, minutesAgo, expected) => {
    expect(refusal(started(at(minutesAgo)))).toBe(expected);
  });

  test('a session the provider did not time, or with no facts at all, is too old (fail closed)', () => {
    expect(refusal(started(undefined))).toBe('AUTH_SESSION_TOO_OLD');
    expect(
      codeOf(() => {
        requireSessionWithin(authenticatedPrincipal(identity), { now: NOW });
      }),
    ).toBe('AUTH_SESSION_TOO_OLD');
  });

  test('a start in the future beyond the skew tolerance, or unreadable, is refused', () => {
    const ahead = (ms: number) => new Date(NOW.getTime() + ms).toISOString();
    expect(refusal(started(ahead(CLOCK_SKEW_TOLERANCE_MS)))).toBeUndefined();
    expect(refusal(started(ahead(CLOCK_SKEW_TOLERANCE_MS + 1000)))).toBe('AUTH_SESSION_TOO_OLD');
    expect(refusal(started('yesterday'))).toBe('AUTH_SESSION_TOO_OLD');
  });

  test('a fresh factor on an old session does not extend it', () => {
    // authenticated a minute ago (a new TOTP challenge), but the session began nine hours ago
    expect(refusal(started(at(9 * 60), at(1)))).toBe('AUTH_SESSION_TOO_OLD');
  });

  test('the error is the stable 401, not retryable', () => {
    const definition = AUTH_ERRORS.find((entry) => entry.code === 'AUTH_SESSION_TOO_OLD');
    expect(definition).toMatchObject({ status: 401, retryable: false, category: 'AUTH' });
  });
});
