import { describe, expect, test } from 'vitest';

import { isAppError } from '@fixora/platform-errors';

import { AUTH_ERRORS } from './errors.js';
import { authenticatedPrincipal } from './principal.js';
import {
  CLOCK_SKEW_TOLERANCE_MS,
  RECENT_AUTHENTICATION_WINDOW_MS,
  requireMultiFactor,
  requireRecentAuthentication,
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

  test('both codes are in the package catalog', () => {
    const codes = AUTH_ERRORS.map((entry) => entry.code);
    expect(codes).toContain('AUTH_RECENT_SIGN_IN_REQUIRED');
    expect(codes).toContain('AUTH_MULTI_FACTOR_REQUIRED');
  });
});
