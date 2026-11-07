import { describe, expect, test } from 'vitest';

import { BearerCredential } from './credential.js';
import { definePermission } from './permission.js';
import type { Authorizer } from './authorizer.js';
import { authenticatedPrincipal } from './principal.js';
import {
  type FakeAuthenticationProviderOptions,
  type FakeAuthorizerOptions,
  authorizerPortContractCases,
  createFakeAuthenticationProvider,
  createFakeAuthorizer,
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
  test('carries the session start of a fixture (ADR-0014 amendment of 2026-11-07)', async () => {
    const authentication = {
      authenticatedAt: '2026-11-07T12:00:00.000Z',
      factors: ['email_code', 'totp'] as const,
      emailVerified: true,
      sessionStartedAt: '2026-11-07T04:00:00.000Z',
    };
    const provider = createFakeAuthenticationProvider({
      credentials: { [TOKEN]: { subject: 'alice', authentication } },
    });
    expect(await provider.verify(bearer(TOKEN))).toEqual({
      kind: 'authenticated',
      subject: 'alice',
      authentication,
    });
    expect(() =>
      createFakeAuthenticationProvider({
        credentials: {
          [TOKEN]: {
            subject: 'alice',
            authentication: { ...authentication, sessionStartedAt: 'x' },
          },
        },
      }),
    ).toThrow(TypeError);
  });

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

describe('createFakeAuthorizer', () => {
  const permission = definePermission({
    key: 'fixture.widget.update',
    owner: 'FIX-PLAT-005',
    description: 'Update a fixture widget.',
  });
  const alice = authenticatedPrincipal({ provider: 'fake', subject: 'alice' });
  const bob = authenticatedPrincipal({ provider: 'fake', subject: 'bob' });
  const widget = { type: 'fixture_widget', id: 'widget-1' };
  const authorizerOptions: FakeAuthorizerOptions = {
    grants: [
      { provider: 'fake', subject: 'alice', permission: permission.key },
      { provider: 'fake', subject: 'bob', permission: permission.key, resource: widget },
    ],
  };

  test('allows exactly the configured combinations, deterministically, and counts calls', async () => {
    const authorizer = createFakeAuthorizer(authorizerOptions);
    expect(authorizer.name).toBe('fake-authorizer');
    expect(Object.isFrozen(authorizer)).toBe(true);
    for (let round = 0; round < 2; round += 1) {
      expect(await authorizer.decide({ principal: alice, permission })).toEqual({ kind: 'allow' });
      expect(await authorizer.decide({ principal: bob, permission, resource: widget })).toEqual({
        kind: 'allow',
      });
    }
    expect(authorizer.decisionCount).toBe(4);
  });

  test('everything not configured is denied: identity, permission and resource must match exactly', async () => {
    const authorizer = createFakeAuthorizer(authorizerOptions);
    const other = definePermission({
      key: 'fixture.widget.delete',
      owner: 'FIX-PLAT-005',
      description: 'Delete a fixture widget.',
    });
    const requests = [
      { principal: bob, permission },
      { principal: alice, permission: other },
      { principal: alice, permission, resource: widget },
      { principal: bob, permission, resource: { ...widget, id: 'widget-2' } },
      { principal: bob, permission, resource: { ...widget, type: 'other' } },
      {
        principal: authenticatedPrincipal({ provider: 'other-idp', subject: 'alice' }),
        permission,
      },
    ];
    for (const request of requests) {
      expect(await authorizer.decide(request)).toEqual({ kind: 'deny' });
    }
    const empty = createFakeAuthorizer({ grants: [] });
    expect(await empty.decide({ principal: alice, permission })).toEqual({ kind: 'deny' });
  });

  test('setUnavailable makes every decision reject with the given error until setAvailable', async () => {
    const authorizer = createFakeAuthorizer(authorizerOptions);
    const outage = new Error('fixture outage');
    authorizer.setUnavailable(outage);
    await expect(authorizer.decide({ principal: alice, permission })).rejects.toBe(outage);
    authorizer.setAvailable();
    expect(await authorizer.decide({ principal: alice, permission })).toEqual({ kind: 'allow' });
    expect(authorizer.decisionCount).toBe(2);
  });

  test('takes a custom label', () => {
    expect(createFakeAuthorizer({ ...authorizerOptions, name: 'test-authz' }).name).toBe(
      'test-authz',
    );
  });

  test('a misconfigured grant is a programming error', () => {
    const grant = { provider: 'fake', subject: 'alice', permission: permission.key };
    const cases: unknown[] = [
      undefined,
      {},
      { grants: {} },
      { grants: [null] },
      { grants: [{ ...grant, provider: 'has space' }] },
      { grants: [{ ...grant, subject: '' }] },
      { grants: [{ ...grant, permission: 'single' }] },
      { grants: [{ ...grant, permission: 'Fixture.Widget' }] },
      { grants: [{ ...grant, resource: { type: 'W', id: 'w' } }] },
      { grants: [{ ...grant, resource: null }] },
      { name: '', grants: [] },
    ];
    for (const value of cases) {
      expect(() => createFakeAuthorizer(value as FakeAuthorizerOptions)).toThrow(TypeError);
      expect(() => createFakeAuthorizer(value as FakeAuthorizerOptions)).toThrow(
        'createFakeAuthorizer:',
      );
    }
  });
});

describe('authorizerPortContractCases against the fake authoriser (FIX-ID-005 D13)', () => {
  const permission = definePermission({
    key: 'contract.widget.read',
    owner: 'contract-test',
    description: 'A permission of the port contract suite.',
  });
  const identity = { provider: 'fake', subject: 'alice' };
  const authorizer = createFakeAuthorizer({
    grants: [
      {
        provider: 'fake',
        subject: 'alice',
        permission: permission.key,
        resource: { type: 'widget', id: 'w1' },
      },
    ],
  });
  const cases = authorizerPortContractCases({
    authorizer,
    allowed: {
      principal: authenticatedPrincipal(identity),
      permission,
      resource: { type: 'widget', id: 'w1' },
    },
    denied: {
      principal: authenticatedPrincipal(identity),
      permission,
      resource: { type: 'widget', id: 'w2' },
    },
    unavailable: {
      fail: () => {
        authorizer.setUnavailable(new Error('fixture outage'));
      },
      restore: () => {
        authorizer.setAvailable();
      },
    },
  });

  test('offers the two outage cases only when the subject can be made unavailable', () => {
    expect(cases).toHaveLength(10);
    const withoutOutage = authorizerPortContractCases({
      authorizer,
      allowed: {
        principal: authenticatedPrincipal(identity),
        permission,
        resource: { type: 'widget', id: 'w1' },
      },
      denied: { principal: authenticatedPrincipal(identity), permission },
    });
    expect(withoutOutage).toHaveLength(8);
    expect(Object.isFrozen(withoutOutage)).toBe(true);
  });

  for (const contractCase of cases) {
    test(contractCase.name, contractCase.run);
  }

  test('a case fails loudly for an authoriser that answers wrongly', async () => {
    const wrong: Authorizer = { name: 'wrong', decide: () => Promise.resolve({ kind: 'allow' }) };
    const [, , deniedCase] = authorizerPortContractCases({
      authorizer: wrong,
      allowed: { principal: authenticatedPrincipal(identity), permission },
      denied: { principal: authenticatedPrincipal(identity), permission },
    });
    await expect(deniedCase?.run()).rejects.toThrow(/exactly \{ kind: 'deny' \}/);
  });
});
