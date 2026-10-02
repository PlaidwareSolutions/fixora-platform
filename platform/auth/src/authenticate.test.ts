import { inspect } from 'node:util';

import { type AppError, isAppError } from '@fixora/platform-errors';
import { describe, expect, test } from 'vitest';

import {
  type AuthenticateDependencies,
  type AuthenticateInput,
  authenticate,
  requireAuthenticated,
} from './authenticate.js';
import { ANONYMOUS, type Principal, authenticatedPrincipal } from './principal.js';
import type { AuthenticationProvider, AuthenticationVerdict } from './provider.js';
import { createFakeAuthenticationProvider } from './testing.js';

/** Self-naming fixtures; none is credential-shaped material. */
const TOKEN = 'fixture-token-alice';
const EXPIRED_TOKEN = 'fixture-token-carol-expired';
const UNKNOWN_TOKEN = 'fixture-token-nobody';
const ADAPTER_SECRET = 'fixture-adapter-detail-never-shown';

const fake = (name?: string) =>
  createFakeAuthenticationProvider({
    ...(name === undefined ? {} : { name }),
    credentials: {
      [TOKEN]: { subject: 'alice' },
      [EXPIRED_TOKEN]: { subject: 'carol', expired: true },
    },
  });

/** A provider whose verdict is whatever the test says, for the fail-closed paths. */
const returning = (value: unknown): AuthenticationProvider => ({
  name: 'odd',
  verify: () => Promise.resolve(value as AuthenticationVerdict),
});

const throwing = (error: Error): AuthenticationProvider => ({
  name: 'down',
  verify: () => Promise.reject(error),
});

async function appErrorOf(promise: Promise<unknown>): Promise<AppError> {
  const thrown: unknown = await promise.then(
    () => undefined,
    (error: unknown) => error,
  );
  if (!isAppError(thrown)) throw new Error('expected an AppError rejection');
  return thrown;
}

async function typeErrorOf(promise: Promise<unknown>): Promise<TypeError> {
  const thrown: unknown = await promise.then(
    () => undefined,
    (error: unknown) => error,
  );
  if (!(thrown instanceof TypeError)) throw new Error('expected a TypeError rejection');
  return thrown;
}

/** Every surface of an error a caller, logger or serialiser could read. */
function surfaces(error: AppError): string[] {
  return [
    error.message,
    JSON.stringify(error),
    JSON.stringify(error.details ?? null),
    String(error.cause),
    inspect(error, { depth: 8 }),
  ];
}

function expectNoLeak(error: AppError, ...secrets: string[]): void {
  for (const text of surfaces(error)) {
    for (const secret of secrets) expect(text).not.toContain(secret);
  }
}

describe('authenticate', () => {
  test('no credential -> the anonymous principal, without consulting the provider', async () => {
    const provider = fake();
    for (const authorization of [undefined, null, '', '  ']) {
      const principal = await authenticate({ authorization }, { provider });
      expect(principal).toBe(ANONYMOUS);
    }
    expect(await authenticate({}, { provider })).toBe(ANONYMOUS);
    expect(provider.verificationCount).toBe(0);
  });

  test('a verified Bearer credential -> a frozen authenticated principal with the provider label and subject', async () => {
    const provider = fake();
    const principal = await authenticate({ authorization: `Bearer ${TOKEN}` }, { provider });
    expect(principal).toEqual({
      kind: 'authenticated',
      identity: { provider: 'fake', subject: 'alice' },
    });
    expect(Object.isFrozen(principal)).toBe(true);
    expect(JSON.stringify(principal)).not.toContain(TOKEN);
    expect(inspect(principal, { depth: 5 })).not.toContain(TOKEN);
    expect(provider.verificationCount).toBe(1);

    const labelled = await authenticate(
      { authorization: `bearer ${TOKEN}` },
      { provider: fake('test-idp') },
    );
    expect(labelled.kind === 'authenticated' && labelled.identity.provider).toBe('test-idp');
  });

  test('a rejected credential -> AUTH_CREDENTIAL_INVALID, 401, final, with nothing of the credential', async () => {
    const provider = fake();
    const error = await appErrorOf(
      authenticate({ authorization: `Bearer ${UNKNOWN_TOKEN}` }, { provider }),
    );
    expect(error.code).toBe('AUTH_CREDENTIAL_INVALID');
    expect(error.category).toBe('AUTH');
    expect(error.status).toBe(401);
    expect(error.retryable).toBe(false);
    expect(error.details).toBeUndefined();
    expect(error.cause).toBeUndefined();
    expectNoLeak(error, UNKNOWN_TOKEN);
    expect(provider.verificationCount).toBe(1);
  });

  test('an expired credential -> AUTH_CREDENTIAL_EXPIRED, 401, final', async () => {
    const error = await appErrorOf(
      authenticate({ authorization: `Bearer ${EXPIRED_TOKEN}` }, { provider: fake() }),
    );
    expect(error.code).toBe('AUTH_CREDENTIAL_EXPIRED');
    expect(error.status).toBe(401);
    expect(error.retryable).toBe(false);
    expect(error.details).toBeUndefined();
    expectNoLeak(error, EXPIRED_TOKEN);
  });

  test('malformed or unsupported material -> AUTH_CREDENTIAL_INVALID without consulting the provider; never anonymous', async () => {
    const provider = fake();
    for (const authorization of [
      `Basic ${TOKEN}`,
      'Bearer',
      `Bearer ${TOKEN}!`,
      `Bearer ${TOKEN} ${TOKEN}`,
      [`Bearer ${TOKEN}`, `Bearer ${TOKEN}`],
      42,
    ]) {
      const error = await appErrorOf(authenticate({ authorization }, { provider }));
      expect(error.code).toBe('AUTH_CREDENTIAL_INVALID');
      expectNoLeak(error, TOKEN);
    }
    expect(provider.verificationCount).toBe(0);
  });

  test('a provider that throws -> AUTH_PROVIDER_UNAVAILABLE, 503, retryable; the thrown value is not carried', async () => {
    class VendorTimeout extends Error {
      override readonly name = 'VendorTimeout';
    }
    const error = await appErrorOf(
      authenticate(
        { authorization: `Bearer ${TOKEN}` },
        { provider: throwing(new VendorTimeout(`upstream rejected ${TOKEN}: ${ADAPTER_SECRET}`)) },
      ),
    );
    expect(error.code).toBe('AUTH_PROVIDER_UNAVAILABLE');
    expect(error.category).toBe('PROVIDER');
    expect(error.status).toBe(503);
    expect(error.retryable).toBe(true);
    expect(error.details).toBeUndefined();
    expect(error.cause).toBeInstanceOf(Error);
    expect((error.cause as Error).message).toBe(
      'authentication provider "down" threw VendorTimeout while verifying a credential',
    );
    expect((error.cause as Error).cause).toBeUndefined();
    expectNoLeak(error, TOKEN, ADAPTER_SECRET, 'upstream rejected');
  });

  test('the fake provider made unavailable follows the same path and recovers', async () => {
    const provider = fake();
    provider.setUnavailable(new Error(`network down ${ADAPTER_SECRET}`));
    const error = await appErrorOf(
      authenticate({ authorization: `Bearer ${TOKEN}` }, { provider }),
    );
    expect(error.code).toBe('AUTH_PROVIDER_UNAVAILABLE');
    expect((error.cause as Error).message).toBe(
      'authentication provider "fake" threw Error while verifying a credential',
    );
    expectNoLeak(error, TOKEN, ADAPTER_SECRET);
    provider.setAvailable();
    expect((await authenticate({ authorization: `Bearer ${TOKEN}` }, { provider })).kind).toBe(
      'authenticated',
    );
  });

  test('a result that is not exactly a verdict fails closed as AUTH_PROVIDER_UNAVAILABLE, never anonymous or authenticated', async () => {
    const impossible: unknown[] = [
      undefined,
      null,
      {},
      'authenticated',
      [{ kind: 'invalid' }],
      { kind: 'ok', subject: 'alice' },
      { kind: 'unavailable' },
      { kind: 'authenticated' },
      { kind: 'authenticated', subject: '' },
      { kind: 'authenticated', subject: 'a'.repeat(257) },
      { kind: 'authenticated', subject: 'alice', raw: { token: TOKEN } },
      { kind: 'invalid', echo: TOKEN },
    ];
    for (const value of impossible) {
      const error = await appErrorOf(
        authenticate({ authorization: `Bearer ${TOKEN}` }, { provider: returning(value) }),
      );
      expect(error.code).toBe('AUTH_PROVIDER_UNAVAILABLE');
      expect(error.retryable).toBe(true);
      expect((error.cause as Error).message).toBe(
        'authentication provider "odd" returned a value that is not an authentication verdict',
      );
      expectNoLeak(error, TOKEN);
    }
  });

  test('concurrent calls share nothing', async () => {
    const provider = fake();
    const results = await Promise.all([
      authenticate({ authorization: `Bearer ${TOKEN}` }, { provider }),
      authenticate({}, { provider }),
      authenticate({ authorization: `Bearer ${TOKEN}` }, { provider }),
    ]);
    expect(results.map((principal) => principal.kind)).toEqual([
      'authenticated',
      'anonymous',
      'authenticated',
    ]);
    expect(provider.verificationCount).toBe(2);
  });

  test('a missing or malformed provider is a programming error, reported before any credential is read', async () => {
    const input = { authorization: `Bearer ${TOKEN}` };
    const bad: unknown[] = [
      undefined,
      null,
      {},
      { name: 'fake' },
      { verify: () => Promise.resolve({ kind: 'invalid' }) },
      { name: 'has space', verify: () => Promise.resolve({ kind: 'invalid' }) },
      { name: 'fake', verify: 'not a function' },
    ];
    for (const provider of bad) {
      const error = await typeErrorOf(
        authenticate(input, { provider } as unknown as AuthenticateDependencies),
      );
      expect(error.message).toContain('authenticate: deps.provider');
      expect(error.message).not.toContain(TOKEN);
    }
    await expect(
      authenticate(null as unknown as AuthenticateInput, { provider: fake() }),
    ).rejects.toThrow(TypeError);
    await expect(
      authenticate(input, undefined as unknown as AuthenticateDependencies),
    ).rejects.toThrow(TypeError);
  });
});

describe('requireAuthenticated', () => {
  test('returns the authenticated principal unchanged', () => {
    const principal = authenticatedPrincipal({ provider: 'fake', subject: 'alice' });
    expect(requireAuthenticated(principal)).toBe(principal);
  });

  test('refuses the anonymous principal with AUTH_REQUIRED, 401, final', () => {
    let thrown: unknown;
    try {
      requireAuthenticated(ANONYMOUS);
    } catch (error) {
      thrown = error;
    }
    if (!isAppError(thrown)) throw new Error('expected an AppError');
    expect(thrown.code).toBe('AUTH_REQUIRED');
    expect(thrown.category).toBe('AUTH');
    expect(thrown.status).toBe(401);
    expect(thrown.retryable).toBe(false);
    expect(thrown.details).toBeUndefined();
  });

  test('a value that is not a principal is a programming error', () => {
    for (const value of [undefined, null, {}, { kind: 'system' }, { kind: 'authenticated' }]) {
      expect(() => requireAuthenticated(value as unknown as Principal)).toThrow(TypeError);
    }
  });
});
