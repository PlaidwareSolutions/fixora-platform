import { describe, expect, expectTypeOf, test } from 'vitest';

import type { AuthenticationFacts } from './provider.js';

import {
  ANONYMOUS,
  type AuthIdentity,
  type AuthenticatedPrincipal,
  MAX_PROVIDER_NAME_LENGTH,
  MAX_SUBJECT_LENGTH,
  type Principal,
  authenticatedPrincipal,
  isAuthIdentity,
  isAuthenticatedPrincipal,
  isPrincipal,
} from './principal.js';

/** Hands an arbitrary value to the constructor the way a JavaScript caller could. */
const build = (value: unknown): AuthenticatedPrincipal =>
  authenticatedPrincipal(value as AuthIdentity);

function capture(fn: () => unknown): unknown {
  try {
    fn();
  } catch (error) {
    return error;
  }
  throw new Error('expected a throw');
}

describe('Principal', () => {
  test('ANONYMOUS is the one frozen anonymous principal', () => {
    expect(ANONYMOUS).toEqual({ kind: 'anonymous' });
    expect(Object.isFrozen(ANONYMOUS)).toBe(true);
    expect(isPrincipal(ANONYMOUS)).toBe(true);
    expect(isAuthenticatedPrincipal(ANONYMOUS)).toBe(false);
  });

  test('authenticatedPrincipal copies and freezes the identity and carries nothing else', () => {
    const identity = { provider: 'fake', subject: 'user-1', extra: 'dropped' };
    const principal = authenticatedPrincipal(identity);
    expect(principal).toEqual({
      kind: 'authenticated',
      identity: { provider: 'fake', subject: 'user-1' },
    });
    expect(Object.keys(principal)).toEqual(['kind', 'identity']);
    expect(Object.isFrozen(principal)).toBe(true);
    expect(Object.isFrozen(principal.identity)).toBe(true);
    expect(principal.identity).not.toBe(identity);
    expect(isPrincipal(principal)).toBe(true);
    expect(isAuthenticatedPrincipal(principal)).toBe(true);
    expectTypeOf(principal).toEqualTypeOf<AuthenticatedPrincipal>();
  });

  test('the type is a closed union with no role, permission, token, session or actor field', () => {
    expectTypeOf<Principal>().toEqualTypeOf<
      | { readonly kind: 'anonymous' }
      | {
          readonly kind: 'authenticated';
          readonly identity: { readonly provider: string; readonly subject: string };
          readonly authentication?: AuthenticationFacts;
        }
    >();
  });

  test('accepts labels and subjects exactly at the documented bounds', () => {
    const provider = 'p'.repeat(MAX_PROVIDER_NAME_LENGTH);
    const subject = 's'.repeat(MAX_SUBJECT_LENGTH);
    expect(authenticatedPrincipal({ provider, subject }).identity).toEqual({ provider, subject });
    expect(authenticatedPrincipal({ provider: 'idp.tenant_1-eu', subject: 'idp|abc 123' })).toEqual(
      { kind: 'authenticated', identity: { provider: 'idp.tenant_1-eu', subject: 'idp|abc 123' } },
    );
  });

  test('rejects an invalid identity with a TypeError that never repeats the value', () => {
    const offending = 'offending-value';
    const cases: unknown[] = [
      null,
      'fake',
      { provider: '', subject: offending },
      { provider: `has space ${offending}`, subject: 's' },
      { provider: `-${offending}`, subject: 's' },
      { provider: 'p'.repeat(MAX_PROVIDER_NAME_LENGTH + 1), subject: offending },
      { provider: 'fake', subject: '' },
      { provider: 'fake', subject: '   ' },
      { provider: 'fake', subject: 's'.repeat(MAX_SUBJECT_LENGTH + 1) },
      { provider: 'fake', subject: `${offending}\nsecond line` },
      { provider: 'fake', subject: 42 },
    ];
    for (const value of cases) {
      const error = capture(() => build(value));
      expect(error).toBeInstanceOf(TypeError);
      expect((error as TypeError).message).toContain('authenticatedPrincipal:');
      expect((error as TypeError).message).not.toContain(offending);
      expect(isAuthIdentity(value)).toBe(false);
    }
  });

  test('isPrincipal and isAuthIdentity reject malformed values', () => {
    const rejected: unknown[] = [
      undefined,
      null,
      'anonymous',
      {},
      { kind: 'system' },
      { kind: 'authenticated' },
      { kind: 'authenticated', identity: { provider: 'fake' } },
      { kind: 'authenticated', identity: { provider: 'fake', subject: '' } },
      { kind: 'authenticated', identity: null },
    ];
    for (const value of rejected) expect(isPrincipal(value)).toBe(false);
    expect(isPrincipal({ kind: 'anonymous', extra: true })).toBe(true);
    expect(isAuthIdentity({ provider: 'fake', subject: 'user-1' })).toBe(true);
  });
});
