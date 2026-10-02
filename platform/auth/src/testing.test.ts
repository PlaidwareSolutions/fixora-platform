import { describe, expect, test } from 'vitest';

import { BearerCredential } from './credential.js';
import {
  type FakeAuthenticationProviderOptions,
  createFakeAuthenticationProvider,
} from './testing.js';

/** Self-naming fixtures; none is credential-shaped material. */
const TOKEN = 'fixture-token-alice';
const EXPIRED_TOKEN = 'fixture-token-carol-expired';
const UNKNOWN_TOKEN = 'fixture-token-nobody';

const options: FakeAuthenticationProviderOptions = {
  credentials: {
    [TOKEN]: { subject: 'alice' },
    [EXPIRED_TOKEN]: { subject: 'carol', expired: true },
  },
};

const bearer = (token: string) => new BearerCredential(token);

describe('createFakeAuthenticationProvider', () => {
  test('resolves the configured verdicts deterministically and counts calls', async () => {
    const provider = createFakeAuthenticationProvider(options);
    expect(provider.name).toBe('fake');
    expect(Object.isFrozen(provider)).toBe(true);
    for (let round = 0; round < 3; round += 1) {
      expect(await provider.verify(bearer(TOKEN))).toEqual({
        kind: 'authenticated',
        subject: 'alice',
      });
      expect(await provider.verify(bearer(EXPIRED_TOKEN))).toEqual({ kind: 'expired' });
    }
    expect(provider.verificationCount).toBe(6);
  });

  test('an unknown credential fails closed as invalid; it never authenticates by accident', async () => {
    const provider = createFakeAuthenticationProvider(options);
    for (const token of [UNKNOWN_TOKEN, 'alice', `${TOKEN}x`, TOKEN.toUpperCase(), ' ']) {
      expect(await provider.verify(bearer(token))).toEqual({ kind: 'invalid' });
    }
    const empty = createFakeAuthenticationProvider({ credentials: {} });
    expect(await empty.verify(bearer(TOKEN))).toEqual({ kind: 'invalid' });
  });

  test('setUnavailable makes every verification reject with the given error until setAvailable', async () => {
    const provider = createFakeAuthenticationProvider(options);
    const outage = new Error('fixture outage');
    provider.setUnavailable(outage);
    await expect(provider.verify(bearer(TOKEN))).rejects.toBe(outage);
    await expect(provider.verify(bearer(UNKNOWN_TOKEN))).rejects.toBe(outage);
    provider.setAvailable();
    expect(await provider.verify(bearer(TOKEN))).toEqual({
      kind: 'authenticated',
      subject: 'alice',
    });
    expect(provider.verificationCount).toBe(3);
  });

  test('takes a custom provider label', () => {
    expect(createFakeAuthenticationProvider({ ...options, name: 'test-idp' }).name).toBe(
      'test-idp',
    );
  });

  test('a misconfigured fixture is a programming error that never repeats a token', () => {
    const cases: unknown[] = [
      undefined,
      {},
      { credentials: null },
      { credentials: { '': { subject: 'alice' } } },
      { credentials: { [TOKEN]: null } },
      { credentials: { [TOKEN]: { subject: '' } } },
      { credentials: { [TOKEN]: { subject: 'alice', expired: 'yes' } } },
      { credentials: { [TOKEN]: { subject: 's'.repeat(257) } } },
      { name: 'has space', credentials: {} },
      { name: '', credentials: {} },
    ];
    for (const value of cases) {
      let thrown: unknown;
      try {
        createFakeAuthenticationProvider(value as FakeAuthenticationProviderOptions);
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(TypeError);
      expect((thrown as TypeError).message).toContain('createFakeAuthenticationProvider:');
      expect((thrown as TypeError).message).not.toContain(TOKEN);
    }
  });
});
