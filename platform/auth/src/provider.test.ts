import { describe, expect, expectTypeOf, test } from 'vitest';

import type { AuthCredential } from './credential.js';
import { MAX_SUBJECT_LENGTH } from './principal.js';
import {
  type AuthenticationFacts,
  type AuthenticationProvider,
  type AuthenticationVerdict,
  isAuthenticationVerdict,
  readVerdict,
} from './provider.js';

describe('AuthenticationVerdict', () => {
  test('is a closed union of authenticated, invalid and expired', () => {
    expectTypeOf<AuthenticationVerdict>().toEqualTypeOf<
      | {
          readonly kind: 'authenticated';
          readonly subject: string;
          readonly authentication?: AuthenticationFacts;
        }
      | { readonly kind: 'invalid' }
      | { readonly kind: 'expired' }
    >();
    expectTypeOf<AuthenticationProvider['verify']>().parameter(0).toEqualTypeOf<AuthCredential>();
    expectTypeOf<AuthenticationProvider['verify']>().returns.toEqualTypeOf<
      Promise<AuthenticationVerdict>
    >();
  });

  test('accepts exactly the three verdicts and returns a fresh frozen copy', () => {
    const input = { kind: 'authenticated', subject: 'user-1' };
    const read = readVerdict(input);
    expect(read).toEqual(input);
    expect(read).not.toBe(input);
    expect(Object.isFrozen(read)).toBe(true);
    expect(readVerdict({ kind: 'invalid' })).toEqual({ kind: 'invalid' });
    expect(readVerdict(Object.freeze({ kind: 'expired' }))).toEqual({ kind: 'expired' });
    for (const value of [input, { kind: 'invalid' }, { kind: 'expired' }]) {
      expect(isAuthenticationVerdict(value)).toBe(true);
    }
  });

  test('refuses anything else, so an adapter fault fails closed upstream', () => {
    const refused: unknown[] = [
      undefined,
      null,
      true,
      'authenticated',
      {},
      { kind: 'ok', subject: 'user-1' },
      { kind: 'unavailable' },
      { kind: 'authenticated' },
      { kind: 'authenticated', subject: '' },
      { kind: 'authenticated', subject: '  ' },
      { kind: 'authenticated', subject: 42 },
      { kind: 'authenticated', subject: 's'.repeat(MAX_SUBJECT_LENGTH + 1) },
      { kind: 'authenticated', subject: 'user\u00001' },
      { kind: 'authenticated', subject: 'user-1', raw: { vendor: 'response' } },
      { kind: 'expired', reason: 'ttl' },
      { kind: 'invalid', detail: 'anything' },
      Object.create({ kind: 'invalid' }) as unknown,
      { ok: true, subject: 'user-1' },
      [{ kind: 'invalid' }],
    ];
    for (const value of refused) {
      expect(readVerdict(value)).toBeUndefined();
      expect(isAuthenticationVerdict(value)).toBe(false);
    }
  });

  test('never throws on a hostile value and reads each property once', () => {
    const hostile = new Proxy(
      {},
      {
        get() {
          throw new Error('trap');
        },
        ownKeys() {
          throw new Error('trap');
        },
      },
    );
    expect(readVerdict(hostile)).toBeUndefined();

    let reads = 0;
    const shifting = {
      kind: 'authenticated',
      get subject() {
        reads += 1;
        return reads === 1 ? 'user-1' : '';
      },
    };
    expect(readVerdict(shifting)).toEqual({ kind: 'authenticated', subject: 'user-1' });
    expect(reads).toBe(1);
  });
});

describe('AuthenticationFacts (ADR-0014 decision 1)', () => {
  const facts = {
    authenticatedAt: '2026-11-03T10:00:00.000Z',
    factors: ['email_code', 'email_code', 'passkey'],
    emailVerified: true,
  };

  test('an authenticated verdict may carry exactly the closed facts, read as a frozen de-duplicated copy', () => {
    const read = readVerdict({ kind: 'authenticated', subject: 'user-1', authentication: facts });
    expect(read).toEqual({
      kind: 'authenticated',
      subject: 'user-1',
      authentication: {
        authenticatedAt: '2026-11-03T10:00:00.000Z',
        factors: ['email_code', 'passkey'],
        emailVerified: true,
      },
    });
    expect(Object.isFrozen(read)).toBe(true);
    expect(
      Object.isFrozen((read as { authentication: { factors: unknown } }).authentication.factors),
    ).toBe(true);
  });

  test.each([
    ['a stray key', { ...facts, extra: 1 }],
    ['an unknown factor', { ...facts, factors: ['stytch_session'] }],
    ['a time that is not UTC ISO', { ...facts, authenticatedAt: '2026-11-03 10:00:00' }],
    ['an impossible date', { ...facts, authenticatedAt: '2026-13-45T10:00:00Z' }],
    ['a non-boolean verified flag', { ...facts, emailVerified: 'yes' }],
    ['no factor list', { authenticatedAt: facts.authenticatedAt, emailVerified: true }],
    ['a null value', null],
    ['a session start that is not UTC ISO', { ...facts, sessionStartedAt: '2026-11-03' }],
    ['a session start that is not text', { ...facts, sessionStartedAt: 1_762_000_000 }],
    ['a session start that is null', { ...facts, sessionStartedAt: null }],
    ['a verified address that is not text', { ...facts, verifiedEmail: 7 }],
    ['a verified address that is null', { ...facts, verifiedEmail: null }],
    ['a verified address that is absent by name', { ...facts, verifiedEmail: undefined }],
    ['a verified address that is no address', { ...facts, verifiedEmail: 'person' }],
    ['a verified address with a space', { ...facts, verifiedEmail: 'a person@example.test' }],
    [
      'a verified address of 255 characters',
      { ...facts, verifiedEmail: `${'a'.repeat(250)}@b.co` },
    ],
    [
      'an address of somebody whose email is not verified',
      { ...facts, emailVerified: false, verifiedEmail: 'person@example.test' },
    ],
  ])('%s is not a verdict (fail closed)', (_name, authentication) => {
    expect(
      readVerdict({ kind: 'authenticated', subject: 'user-1', authentication }),
    ).toBeUndefined();
  });

  test('the facts may carry the session start (ADR-0014 amendment of 2026-11-07), read verbatim', () => {
    const read = readVerdict({
      kind: 'authenticated',
      subject: 'user-1',
      authentication: { ...facts, sessionStartedAt: '2026-11-03T08:00:00.000Z' },
    });
    expect(read).toEqual({
      kind: 'authenticated',
      subject: 'user-1',
      authentication: {
        authenticatedAt: '2026-11-03T10:00:00.000Z',
        factors: ['email_code', 'passkey'],
        emailVerified: true,
        sessionStartedAt: '2026-11-03T08:00:00.000Z',
      },
    });
  });

  test('the facts may carry the one verified address (ADR-0014 amendment of 2026-11-27), read verbatim', () => {
    const read = readVerdict({
      kind: 'authenticated',
      subject: 'user-1',
      authentication: { ...facts, verifiedEmail: 'Person@Example.test' },
    });
    expect(read).toMatchObject({
      authentication: { emailVerified: true, verifiedEmail: 'Person@Example.test' },
    });
  });

  test('invalid and expired verdicts carry no facts', () => {
    expect(readVerdict({ kind: 'invalid', authentication: facts })).toBeUndefined();
  });
});
