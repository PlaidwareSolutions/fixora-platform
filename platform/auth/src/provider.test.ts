import { describe, expect, expectTypeOf, test } from 'vitest';

import type { AuthCredential } from './credential.js';
import { MAX_SUBJECT_LENGTH } from './principal.js';
import {
  type AuthenticationProvider,
  type AuthenticationVerdict,
  isAuthenticationVerdict,
  readVerdict,
} from './provider.js';

describe('AuthenticationVerdict', () => {
  test('is a closed union of authenticated, invalid and expired', () => {
    expectTypeOf<AuthenticationVerdict>().toEqualTypeOf<
      | { readonly kind: 'authenticated'; readonly subject: string }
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
