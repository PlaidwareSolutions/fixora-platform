import { inspect } from 'node:util';

import { AppError, defineError, isAppError } from '@fixora/platform-errors';
import { describe, expect, test } from 'vitest';

import { authenticate } from './authenticate.js';
import { AUTH_AUTHORIZER_UNAVAILABLE, AUTH_FORBIDDEN } from './authorization-errors.js';
import {
  type AuthorizationDecision,
  type AuthorizationRequest,
  type Authorizer,
  DENY_ALL_AUTHORIZER,
} from './authorizer.js';
import { type AuthorizeDependencies, type AuthorizeInput, authorize } from './authorize.js';
import { AUTH_REQUIRED } from './errors.js';
import { definePermission } from './permission.js';
import { ANONYMOUS, type Principal, authenticatedPrincipal } from './principal.js';
import { createFakeAuthenticationProvider, createFakeAuthorizer } from './testing.js';

/** Fixture permissions and identities; no business permission is declared by this package. */
const UPDATE = definePermission({
  key: 'fixture.widget.update',
  owner: 'FIX-PLAT-005',
  description: 'Update a fixture widget.',
});
const DELETE = definePermission({
  key: 'fixture.widget.delete',
  owner: 'FIX-PLAT-005',
  description: 'Delete a fixture widget.',
});
const SUBJECT = 'fixture-subject-alice';
const RESOURCE_ID = 'fixture-widget-secret-id';
const WIDGET = { type: 'fixture_widget', id: RESOURCE_ID };
const alice = authenticatedPrincipal({ provider: 'fake', subject: SUBJECT });
const bob = authenticatedPrincipal({ provider: 'fake', subject: 'fixture-subject-bob' });
const AUTHORIZER_DETAIL = 'fixture-authorizer-detail-never-shown';

const fake = () =>
  createFakeAuthorizer({
    grants: [
      { provider: 'fake', subject: SUBJECT, permission: UPDATE.key },
      { provider: 'fake', subject: SUBJECT, permission: DELETE.key, resource: WIDGET },
    ],
  });

/** An authoriser whose answer is whatever the test says, for the fail-closed paths. */
const returning = (value: unknown): Authorizer => ({
  name: 'odd',
  decide: () => Promise.resolve(value as AuthorizationDecision),
});

const rejecting = (value: unknown): Authorizer => ({
  name: 'down',
  // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- the non-Error throw is the case under test
  decide: () => Promise.reject(value),
});

const throwingSynchronously = (value: unknown): Authorizer => ({
  name: 'sync',
  decide: () => {
    throw value;
  },
});

async function rejectionOf(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => {
      throw new Error('expected a rejection, got a resolved authorisation');
    },
    (error: unknown) => error,
  );
}

async function appErrorOf(promise: Promise<unknown>): Promise<AppError> {
  const thrown = await rejectionOf(promise);
  if (!isAppError(thrown)) throw new Error('expected an AppError rejection');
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

function expectNoLeak(error: AppError, ...values: string[]): void {
  for (const text of surfaces(error)) for (const value of values) expect(text).not.toContain(value);
}

describe('authorize: the only success path is an explicit allow', () => {
  test('allow -> a frozen AuthorizedAction naming the principal and the permission', async () => {
    const action = await authorize(
      { principal: alice, permission: UPDATE },
      { authorizer: fake() },
    );
    expect(action).toEqual({ principal: alice, permission: UPDATE });
    expect(action.permission).toBe(UPDATE);
    expect(Object.isFrozen(action)).toBe(true);
    expect(Object.isFrozen(action.principal)).toBe(true);
    expect('resource' in action).toBe(false);
  });

  test('allow on a resource -> the action carries a frozen copy of the resource', async () => {
    const resource = { ...WIDGET };
    const action = await authorize(
      { principal: alice, permission: DELETE, resource },
      { authorizer: fake() },
    );
    expect(action.resource).toEqual(WIDGET);
    expect(action.resource).not.toBe(resource);
    expect(Object.isFrozen(action.resource)).toBe(true);
  });

  test('deny -> AUTH_FORBIDDEN (403, final)', async () => {
    const cases: [AuthorizeInput, Authorizer][] = [
      [{ principal: bob, permission: UPDATE }, fake()],
      [{ principal: alice, permission: DELETE }, fake()],
      [{ principal: alice, permission: DELETE, resource: { ...WIDGET, id: 'other' } }, fake()],
      [{ principal: alice, permission: UPDATE, resource: WIDGET }, fake()],
      [{ principal: alice, permission: UPDATE }, DENY_ALL_AUTHORIZER],
      [{ principal: alice, permission: UPDATE }, returning({ kind: 'deny' })],
    ];
    for (const [input, authorizer] of cases) {
      const error = await appErrorOf(authorize(input, { authorizer }));
      expect(error.definition).toBe(AUTH_FORBIDDEN);
      expect(error.status).toBe(403);
      expect(error.retryable).toBe(false);
    }
  });

  test('an authenticated principal grants nothing by itself: the deny-all default denies everyone', async () => {
    for (const principal of [alice, bob]) {
      const error = await appErrorOf(
        authorize({ principal, permission: UPDATE }, { authorizer: DENY_ALL_AUTHORIZER }),
      );
      expect(error.definition).toBe(AUTH_FORBIDDEN);
    }
  });
});

describe('authorize: anonymous principals never reach the authoriser', () => {
  test('anonymous -> AUTH_REQUIRED (401) without consulting the authoriser', async () => {
    const authorizer = fake();
    for (const resource of [undefined, WIDGET]) {
      const input: AuthorizeInput =
        resource === undefined
          ? { principal: ANONYMOUS, permission: UPDATE }
          : { principal: ANONYMOUS, permission: UPDATE, resource };
      const error = await appErrorOf(authorize(input, { authorizer }));
      expect(error.definition).toBe(AUTH_REQUIRED);
    }
    const allowEverything = returning({ kind: 'allow' });
    const error = await appErrorOf(
      authorize({ principal: ANONYMOUS, permission: UPDATE }, { authorizer: allowEverything }),
    );
    expect(error.definition).toBe(AUTH_REQUIRED);
    expect(authorizer.decisionCount).toBe(0);
  });
});

describe('authorize: an authoriser fault fails closed', () => {
  test('an AppError the authoriser throws passes through unchanged', async () => {
    const classified = new AppError(
      defineError({
        code: 'FIXTURE_STORE_UNAVAILABLE',
        category: 'INTERNAL',
        status: 503,
        retryable: true,
        message: 'Fixture store unavailable.',
        owner: 'FIX-PLAT-005',
      }),
    );
    const forbidden = new AppError(AUTH_FORBIDDEN);
    for (const thrown of [classified, forbidden]) {
      for (const authorizer of [rejecting(thrown), throwingSynchronously(thrown)]) {
        const error = await rejectionOf(
          authorize({ principal: alice, permission: UPDATE }, { authorizer }),
        );
        expect(error).toBe(thrown);
      }
    }
  });

  test('any other thrown value -> AUTH_AUTHORIZER_UNAVAILABLE, naming only the label and the class', async () => {
    const hostile = new Proxy(
      {},
      {
        getPrototypeOf() {
          throw new Error(AUTHORIZER_DETAIL);
        },
      },
    );
    class FixtureStoreError extends Error {
      override name = 'FixtureStoreError';
    }
    const cases: [unknown, string][] = [
      [new Error(AUTHORIZER_DETAIL), 'threw Error'],
      [new FixtureStoreError(AUTHORIZER_DETAIL), 'threw FixtureStoreError'],
      [new TypeError(AUTHORIZER_DETAIL), 'threw TypeError'],
      [AUTHORIZER_DETAIL, 'threw string'],
      [undefined, 'threw undefined'],
      [{ message: AUTHORIZER_DETAIL }, 'threw object'],
      [hostile, 'threw object'],
    ];
    for (const [thrown, reason] of cases) {
      for (const authorizer of [rejecting(thrown), throwingSynchronously(thrown)]) {
        const error = await appErrorOf(
          authorize({ principal: alice, permission: UPDATE, resource: WIDGET }, { authorizer }),
        );
        expect(error.definition).toBe(AUTH_AUTHORIZER_UNAVAILABLE);
        expect(error.status).toBe(503);
        expect(error.retryable).toBe(true);
        expect(String(error.cause)).toContain(`authorizer "${authorizer.name}" ${reason}`);
        expectNoLeak(error, AUTHORIZER_DETAIL, RESOURCE_ID, SUBJECT, UPDATE.key);
      }
    }
  });

  test('a malformed answer -> AUTH_AUTHORIZER_UNAVAILABLE, never an allow', async () => {
    let reads = 0;
    const answers: unknown[] = [
      undefined,
      null,
      true,
      'allow',
      1,
      [],
      {},
      { kind: 'ALLOW' },
      { kind: 'permit' },
      { kind: 'allow', reason: 'extra' },
      { kind: 'deny', subject: SUBJECT },
      { allowed: true },
      Object.create({ kind: 'allow' }) as unknown,
      new Proxy(
        {},
        {
          ownKeys() {
            throw new Error(AUTHORIZER_DETAIL);
          },
        },
      ),
      {
        get kind() {
          reads += 1;
          throw new Error(AUTHORIZER_DETAIL);
        },
      },
    ];
    for (const answer of answers) {
      const error = await appErrorOf(
        authorize({ principal: alice, permission: UPDATE }, { authorizer: returning(answer) }),
      );
      expect(error.definition).toBe(AUTH_AUTHORIZER_UNAVAILABLE);
      expect(String(error.cause)).toContain(
        'authorizer "odd" returned a value that is not an authorization decision',
      );
      expectNoLeak(error, AUTHORIZER_DETAIL, SUBJECT, UPDATE.key);
    }
    expect(reads).toBe(1);
  });

  test('the fake authoriser outage and its recovery', async () => {
    const authorizer = fake();
    authorizer.setUnavailable(new Error(AUTHORIZER_DETAIL));
    const error = await appErrorOf(
      authorize({ principal: alice, permission: UPDATE }, { authorizer }),
    );
    expect(error.definition).toBe(AUTH_AUTHORIZER_UNAVAILABLE);
    authorizer.setAvailable();
    await expect(
      authorize({ principal: alice, permission: UPDATE }, { authorizer }),
    ).resolves.toBeDefined();
  });
});

describe('authorize: programming errors fail fast before anything is consulted', () => {
  test('invalid input, permission, resource, principal or authoriser -> TypeError', async () => {
    const authorizer = fake();
    const deps: AuthorizeDependencies = { authorizer };
    const lookalike = { ...UPDATE };
    const cases: [unknown, unknown, string][] = [
      [undefined, deps, 'input must be an object'],
      [{ principal: alice, permission: UPDATE }, undefined, 'deps must be an object'],
      [{ principal: alice, permission: UPDATE }, {}, 'deps.authorizer must be'],
      [{ principal: alice, permission: UPDATE }, { authorizer: { name: 'x' } }, 'deps.authorizer'],
      [
        { principal: alice, permission: UPDATE },
        { authorizer: { name: 'has space', decide: () => Promise.resolve({ kind: 'allow' }) } },
        'deps.authorizer',
      ],
      [{ principal: undefined, permission: UPDATE }, deps, 'input.principal must be a Principal'],
      [{ principal: { kind: 'admin' }, permission: UPDATE }, deps, 'input.principal'],
      [
        {
          principal: { kind: 'authenticated', identity: { provider: 'fake', subject: '' } },
          permission: UPDATE,
        },
        deps,
        'input.principal',
      ],
      [
        { principal: alice, permission: UPDATE.key },
        deps,
        'input.permission must be a permission declared',
      ],
      [{ principal: alice, permission: lookalike }, deps, 'input.permission'],
      [{ principal: alice, permission: undefined }, deps, 'input.permission'],
      [{ principal: alice, permission: UPDATE, resource: null }, deps, 'input.resource must be'],
      [{ principal: alice, permission: UPDATE, resource: RESOURCE_ID }, deps, 'input.resource'],
      [
        { principal: alice, permission: UPDATE, resource: { type: 'W', id: 'w' } },
        deps,
        'input.resource',
      ],
      [
        { principal: alice, permission: UPDATE, resource: { type: 'w', id: '' } },
        deps,
        'input.resource',
      ],
    ];
    for (const [input, dependencies, message] of cases) {
      const thrown = await rejectionOf(
        authorize(input as AuthorizeInput, dependencies as AuthorizeDependencies),
      );
      expect(thrown).toBeInstanceOf(TypeError);
      expect((thrown as TypeError).message).toContain(message);
      expect((thrown as TypeError).message).not.toContain(RESOURCE_ID);
    }
    expect(authorizer.decisionCount).toBe(0);
  });
});

describe('authorize: AC-01, resolves only for an explicit allow, before any mutation the caller performs', () => {
  /**
   * The intended handler composition: await `authorize`, then mutate. The primitive performs and
   * controls no mutation and cannot guarantee that a handler calls it (FIX-API-001); what it
   * guarantees is that no `AuthorizedAction` reaches the caller on any path but an explicit allow.
   */
  async function handler(input: AuthorizeInput, authorizer: Authorizer, mutate: () => void) {
    await authorize(input, { authorizer });
    mutate();
  }

  test('the mutation runs after an allow and is never reached on any other path', async () => {
    const mutations: string[] = [];
    const record = (label: string) => () => mutations.push(label);

    await handler({ principal: alice, permission: UPDATE }, fake(), record('allowed'));

    const failing: [string, AuthorizeInput, Authorizer][] = [
      ['denied', { principal: bob, permission: UPDATE }, fake()],
      ['deny-all', { principal: alice, permission: UPDATE }, DENY_ALL_AUTHORIZER],
      ['anonymous', { principal: ANONYMOUS, permission: UPDATE }, returning({ kind: 'allow' })],
      ['unavailable', { principal: alice, permission: UPDATE }, rejecting(new Error('down'))],
      ['malformed', { principal: alice, permission: UPDATE }, returning({ kind: 'yes' })],
      [
        'classified',
        { principal: alice, permission: UPDATE },
        rejecting(new AppError(AUTH_FORBIDDEN)),
      ],
      [
        'invalid',
        { principal: alice, permission: UPDATE, resource: { type: 'w', id: '' } },
        returning({ kind: 'allow' }),
      ],
    ];
    for (const [label, input, authorizer] of failing) {
      await rejectionOf(handler(input, authorizer, record(label)));
    }
    expect(mutations).toEqual(['allowed']);
  });
});

describe('authorize: what the authoriser sees and what it never gets', () => {
  test('the request is frozen, carries the principal, the declared permission and the resource only', async () => {
    const seen: AuthorizationRequest[] = [];
    const recording: Authorizer = {
      name: 'recording',
      decide: (request) => {
        seen.push(request);
        return Promise.resolve({ kind: 'allow' });
      },
    };
    const unfrozen = {
      kind: 'authenticated' as const,
      identity: { provider: 'fake', subject: SUBJECT },
    };
    await authorize(
      {
        principal: unfrozen,
        permission: UPDATE,
        resource: { ...WIDGET, extra: 'x' },
      } as AuthorizeInput,
      { authorizer: recording },
    );
    await authorize({ principal: alice, permission: UPDATE }, { authorizer: recording });
    const [withResource, withoutResource] = seen;
    expect(Object.isFrozen(withResource)).toBe(true);
    expect(withResource).toEqual({ principal: alice, permission: UPDATE, resource: WIDGET });
    expect(withResource?.principal).not.toBe(unfrozen);
    expect(Object.isFrozen(withResource?.principal.identity)).toBe(true);
    expect(Object.keys(withoutResource ?? {}).sort()).toEqual(['permission', 'principal']);
  });

  test('FIX-ID-005 review R2: the visibility purpose reaches decide as a hint only; anything else is refused', async () => {
    const seen: AuthorizationRequest[] = [];
    const recording: Authorizer = {
      name: 'recording',
      decide: (request) => {
        seen.push(request);
        return Promise.resolve({ kind: 'allow' });
      },
    };
    const action = await authorize(
      { principal: alice, permission: UPDATE, resource: WIDGET, purpose: 'visibility' },
      { authorizer: recording },
    );
    expect(seen).toEqual([
      { principal: alice, permission: UPDATE, resource: WIDGET, purpose: 'visibility' },
    ]);
    expect(Object.isFrozen(seen[0])).toBe(true);
    expect(action).toEqual({ principal: alice, permission: UPDATE, resource: WIDGET });
    expect(Object.isFrozen(action)).toBe(true);
    await expect(
      authorize(
        { principal: alice, permission: UPDATE, purpose: 'audit' } as unknown as AuthorizeInput,
        {
          authorizer: recording,
        },
      ),
    ).rejects.toBeInstanceOf(TypeError);
    expect(seen).toHaveLength(1);
  });

  test('FIX-ID-007 AC-02: the organization the route resolved reaches decide as a frozen field; a malformed one is refused before decide', async () => {
    const seen: AuthorizationRequest[] = [];
    const recording: Authorizer = {
      name: 'recording',
      decide: (request) => {
        seen.push(request);
        return Promise.resolve({ kind: 'allow' });
      },
    };
    const ORGANIZATION = '3f2b8f0e-6c1a-4d3e-9a47-0000000000a1';
    const action = await authorize(
      { principal: alice, permission: UPDATE, organizationId: ORGANIZATION },
      { authorizer: recording },
    );
    expect(seen[0]).toEqual({ principal: alice, permission: UPDATE, organizationId: ORGANIZATION });
    expect(action.organizationId).toBe(ORGANIZATION);
    expect(Object.isFrozen(seen[0])).toBe(true);
    const withoutOne = await authorize(
      { principal: alice, permission: UPDATE },
      { authorizer: recording },
    );
    expect('organizationId' in withoutOne).toBe(false);
    expect('organizationId' in (seen[1] ?? {})).toBe(false);
    for (const bad of ['', '   ', 'a'.repeat(257), 'x\u0000y', 7, null]) {
      await expect(
        authorize(
          {
            principal: alice,
            permission: UPDATE,
            organizationId: bad,
          } as unknown as AuthorizeInput,
          { authorizer: recording },
        ),
      ).rejects.toBeInstanceOf(TypeError);
    }
    expect(seen).toHaveLength(2);
  });

  test('FIX-ID-005 AC-06: role or claim fields on the input or the principal never reach decide', async () => {
    const seen: AuthorizationRequest[] = [];
    const recording: Authorizer = {
      name: 'recording',
      decide: (request) => {
        seen.push(request);
        return Promise.resolve({ kind: 'deny' });
      },
    };
    const smuggled = {
      principal: {
        kind: 'authenticated' as const,
        identity: { provider: 'fake', subject: SUBJECT, roles: ['platform_admin'] },
        claims: { role: 'platform_admin' },
      },
      permission: UPDATE,
      roles: ['platform_admin'],
      role: 'platform_admin',
    } as unknown as AuthorizeInput;
    await expect(authorize(smuggled, { authorizer: recording })).rejects.toMatchObject({
      code: AUTH_FORBIDDEN.code,
    });
    expect(seen).toEqual([{ principal: alice, permission: UPDATE }]);
    expect(JSON.stringify(seen)).not.toContain('platform_admin');
  });

  test('nothing is cached: every call consults the authoriser, so a revocation applies at once', async () => {
    let allowed = true;
    let calls = 0;
    const toggling: Authorizer = {
      name: 'toggling',
      decide: () => {
        calls += 1;
        return Promise.resolve(allowed ? { kind: 'allow' } : { kind: 'deny' });
      },
    };
    const input: AuthorizeInput = { principal: alice, permission: UPDATE };
    await authorize(input, { authorizer: toggling });
    await authorize(input, { authorizer: toggling });
    allowed = false;
    const error = await appErrorOf(authorize(input, { authorizer: toggling }));
    expect(error.definition).toBe(AUTH_FORBIDDEN);
    expect(calls).toBe(3);
  });

  test('concurrent calls are independent', async () => {
    const authorizer = fake();
    const results = await Promise.allSettled([
      authorize({ principal: alice, permission: UPDATE }, { authorizer }),
      authorize({ principal: bob, permission: UPDATE }, { authorizer }),
      authorize({ principal: alice, permission: DELETE, resource: WIDGET }, { authorizer }),
      authorize({ principal: alice, permission: DELETE }, { authorizer }),
    ]);
    expect(results.map((result) => result.status)).toEqual([
      'fulfilled',
      'rejected',
      'fulfilled',
      'rejected',
    ]);
    expect(authorizer.decisionCount).toBe(4);
  });

  test('a denial reveals neither the permission, the resource nor the principal', async () => {
    const error = await appErrorOf(
      authorize(
        { principal: alice, permission: DELETE, resource: WIDGET },
        { authorizer: DENY_ALL_AUTHORIZER },
      ),
    );
    expect(error.details).toBeUndefined();
    expect(error.cause).toBeUndefined();
    expectNoLeak(error, RESOURCE_ID, SUBJECT, DELETE.key, 'fixture_widget');
  });
});

describe('authenticate then authorize (FIX-PLAT-004 behaviour preserved)', () => {
  test('a verified credential is authorised only through the authoriser', async () => {
    const provider = createFakeAuthenticationProvider({
      credentials: { 'fixture-token-alice': { subject: SUBJECT } },
    });
    const principal: Principal = await authenticate(
      { authorization: 'Bearer fixture-token-alice' },
      { provider },
    );
    const action = await authorize({ principal, permission: UPDATE }, { authorizer: fake() });
    expect(action.principal).toEqual(alice);
    const anonymous = await authenticate({}, { provider });
    expect(anonymous).toBe(ANONYMOUS);
    const error = await appErrorOf(
      authorize({ principal: anonymous, permission: UPDATE }, { authorizer: fake() }),
    );
    expect(error.definition).toBe(AUTH_REQUIRED);
  });
});
