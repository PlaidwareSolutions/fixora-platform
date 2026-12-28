import { definePermission } from '@fixora/platform-auth';
import { defineError } from '@fixora/platform-errors';
import { createLocalStatusNotifier } from '@fixora/platform-realtime';
import { createTestWebhookVerifier } from '@fixora/platform-webhooks/testing';
import { describe, expect, test } from 'vitest';

import {
  API_PREFIX,
  HTTP_METHODS,
  type RouteInput,
  UNVERSIONED_PREFIXES,
  createRouter,
  defineRoute,
} from './router.js';

const ok = (): Promise<{ status: 204 }> => Promise.resolve({ status: 204 });
const base: RouteInput = {
  method: 'GET',
  path: '/api/v1/things/:id',
  operationId: 'getThing',
  auth: 'anonymous',
  handle: ok,
};
const route = (path: string, operationId: string, method: RouteInput['method'] = 'GET') =>
  defineRoute({ method, path, operationId, auth: 'anonymous', handle: ok });
const thingUpdate = definePermission({
  key: 'test.thing.update',
  owner: 'FIX-ID-002',
  description: 'Update a test thing',
});
const access = { permission: thingUpdate };

describe('defineRoute', () => {
  test('declares a frozen route with body "none" by default', () => {
    const declared = defineRoute(base);
    expect(declared).toEqual({
      ...base,
      body: 'none',
      idempotency: 'none',
      concurrency: 'none',
      serializationRetries: 0,
      probe: false,
      errors: [],
    });
    expect(Object.isFrozen(declared)).toBe(true);
    expect(defineRoute({ ...base, body: 'json' }).body).toBe('json');
  });

  test('accepts the versioned prefix itself, nested parameters and the two unversioned namespaces', () => {
    expect(API_PREFIX).toBe('/api/v1');
    expect([...UNVERSIONED_PREFIXES]).toEqual(['/health', '/webhooks']);
    for (const path of [
      '/api/v1',
      '/api/v1/home/properties/:propertyId/rooms/:roomId',
      '/health/live',
    ]) {
      expect(() => defineRoute({ ...base, path }), path).not.toThrow();
    }
    // a route under /webhooks is a provider webhook: see http/webhook.test.ts (FIX-API-005)
    expect(() => defineRoute({ ...base, path: '/webhooks/payments/:provider' })).toThrow(
      /auth "signature"/,
    );
  });

  test('refuses every ill-formed declaration with a TypeError, before any server exists', () => {
    const bad: Record<string, Partial<RouteInput>> = {
      method: { method: 'HEAD' as never },
      relative: { path: 'api/v1/things' },
      trailing: { path: '/api/v1/things/' },
      version: { path: '/api/v2/things' },
      outside: { path: '/things' },
      healthRoot: { path: '/healthz' },
      upperCase: { path: '/api/v1/Things' },
      badSegment: { path: '/api/v1/a b' },
      emptySegment: { path: '/api/v1//things' },
      badParam: { path: '/api/v1/things/:Id' },
      duplicateParam: { path: '/api/v1/:id/x/:id' },
      operationIdDigit: { operationId: '1getThing' },
      operationIdSpace: { operationId: 'get thing' },
      operationIdEmpty: { operationId: '' },
      operationIdLong: { operationId: `a${'b'.repeat(128)}` },
      auth: { auth: 'optional' as never },
      body: { body: 'form' as never },
      handle: { handle: 'nope' as never },
    };
    for (const [label, override] of Object.entries(bad)) {
      expect(() => defineRoute({ ...base, ...override }), label).toThrow(TypeError);
    }
    expect(() => defineRoute(undefined as never)).toThrow(TypeError);
  });

  test('idempotency "required" is accepted only on an authenticated mutating route (FIX-API-003)', () => {
    const idempotent = {
      ...base,
      method: 'POST' as const,
      auth: 'authenticated' as const,
      idempotency: 'required' as const,
      access,
    };
    expect(defineRoute(idempotent).idempotency).toBe('required');
    expect(() => defineRoute({ ...base, method: 'POST', idempotency: 'required' })).toThrow(
      /authenticated POST, PUT, PATCH or DELETE/,
    );
    expect(() => defineRoute({ ...idempotent, method: 'GET' })).toThrow(
      /authenticated POST, PUT, PATCH or DELETE/,
    );
    expect(() => defineRoute({ ...base, idempotency: 'optional' as never })).toThrow(TypeError);
  });

  test('beforeBody needs an "exclusive" json route, and its own body limit needs beforeBody (FIX-DIAG-013)', () => {
    const gate = () => Promise.resolve();
    const counted = {
      ...base,
      method: 'POST' as const,
      auth: 'authenticated' as const,
      body: 'json' as const,
      idempotency: 'exclusive' as const,
      access,
    };
    const route = defineRoute({ ...counted, beforeBody: gate, bodyLimitBytes: 9 });
    expect([route.idempotency, route.beforeBody, route.bodyLimitBytes]).toEqual([
      'exclusive',
      gate,
      9,
    ]);
    expect(() => defineRoute({ ...base, method: 'POST', idempotency: 'exclusive' })).toThrow(
      /authenticated POST, PUT, PATCH or DELETE/,
    );
    for (const idempotency of ['required', 'none'] as const) {
      expect(() => defineRoute({ ...counted, idempotency, beforeBody: gate })).toThrow(
        /beforeBody is a function, only on an "exclusive" route/,
      );
    }
    expect(() => defineRoute({ ...counted, body: 'none', beforeBody: gate })).toThrow(/beforeBody/);
    expect(() => defineRoute({ ...counted, beforeBody: true as never })).toThrow(/beforeBody/);
    expect(() => defineRoute({ ...counted, bodyLimitBytes: 9 })).toThrow(/bodyLimitBytes/);
    for (const bodyLimitBytes of [0, -1, 1.5, Number.NaN]) {
      expect(() => defineRoute({ ...counted, beforeBody: gate, bodyLimitBytes })).toThrow(
        /bodyLimitBytes/,
      );
    }
    expect(defineRoute({ ...counted, outsideCallTimeoutMs: 9 }).outsideCallTimeoutMs).toBe(9);
    for (const outsideCallTimeoutMs of [0, -1, 1.5, Number.NaN]) {
      expect(() => defineRoute({ ...counted, outsideCallTimeoutMs })).toThrow(
        /outsideCallTimeoutMs/,
      );
    }
    expect(() =>
      defineRoute({ ...counted, idempotency: 'required', outsideCallTimeoutMs: 9 }),
    ).toThrow(/outsideCallTimeoutMs/);
    const admission = () => () => undefined;
    expect(defineRoute({ ...counted, admission }).admission).toBe(admission);
    for (const wrong of [
      { ...counted, admission: 3 as never },
      { ...counted, idempotency: 'required' as const, admission },
    ]) {
      expect(() => defineRoute(wrong)).toThrow(/admission is a function, only on an "exclusive"/);
    }
    // a hand-made route meets the same rules
    expect(() => createRouter([{ ...route, admission: 3 as never }])).toThrow(TypeError);
    expect(() => createRouter([{ ...route, outsideCallTimeoutMs: 0 }])).toThrow(TypeError);
    expect(() => createRouter([{ ...route, idempotency: 'required' }])).toThrow(TypeError);
    expect(() => createRouter([{ ...route, beforeBody: undefined as never }])).toThrow(TypeError);
  });

  test('concurrency "expected-version" needs a mutating route with a json body (FIX-API-004)', () => {
    const versioned = {
      ...base,
      method: 'PATCH' as const,
      body: 'json' as const,
      concurrency: 'expected-version' as const,
    };
    expect(defineRoute(versioned).concurrency).toBe('expected-version');
    expect(() => defineRoute({ ...versioned, method: 'GET' })).toThrow(
      /json body carrying expected_version/,
    );
    expect(() => defineRoute({ ...versioned, body: 'none' })).toThrow(
      /json body carrying expected_version/,
    );
    expect(() => defineRoute({ ...base, concurrency: 'optimistic' as never })).toThrow(TypeError);
  });

  test('rateLimit binds a bucket only on an authenticated route that is neither a stream nor a probe (FIX-SEC-002 D12)', () => {
    const limited = {
      ...base,
      method: 'POST' as const,
      auth: 'authenticated' as const,
      rateLimit: { bucket: 'things-write' },
      access,
    };
    const declared = defineRoute(limited);
    expect(declared.rateLimit).toEqual({ bucket: 'things-write' });
    expect(Object.isFrozen(declared.rateLimit)).toBe(true);
    expect(defineRoute(base).rateLimit).toBeUndefined();
    expect(createRouter([declared]).routes[0]?.rateLimit).toEqual({ bucket: 'things-write' });

    const onlyAuthenticated = /only on an authenticated route that is neither a stream nor a probe/;
    expect(() =>
      defineRoute({ ...base, method: 'POST', rateLimit: { bucket: 'things-write' } }),
    ).toThrow(onlyAuthenticated);
    expect(() =>
      defineRoute({
        method: 'POST',
        path: '/webhooks/payments/acme',
        operationId: 'receiveAcmePaymentsWebhook',
        auth: 'signature',
        body: 'raw',
        webhook: {
          namespace: 'payments',
          provider: 'acme',
          verifier: createTestWebhookVerifier({ secret: 'x' }),
        },
        handle: ok,
        rateLimit: { bucket: 'webhooks' },
      }),
    ).toThrow(onlyAuthenticated);
    expect(() =>
      defineRoute({
        method: 'GET',
        path: '/api/v1/things/:id/events',
        operationId: 'watchThing',
        auth: 'authenticated',
        stream: {
          permission: definePermission({
            key: 'test.thing.read',
            owner: 'FIX-SEC-002',
            description: 'Watch a test thing',
          }),
          resource: (request) => ({ type: 'thing', id: request.params.id ?? '' }),
          notifier: createLocalStatusNotifier(),
        },
        rateLimit: { bucket: 'streams' },
      }),
    ).toThrow(onlyAuthenticated);
    expect(() =>
      defineRoute({ ...limited, method: 'GET', path: '/health/live', probe: true }),
    ).toThrow(onlyAuthenticated);
    for (const rateLimit of [
      'things-write',
      {},
      { bucket: '' },
      { bucket: 'Things' },
      { bucket: 'a b' },
      { bucket: 'x'.repeat(129) },
    ]) {
      expect(() => defineRoute({ ...limited, rateLimit: rateLimit as never })).toThrow(
        /rateLimit must be \{ bucket \}/,
      );
    }
    // a forged definition is refused by the router as well
    expect(() =>
      createRouter([{ ...defineRoute(base), rateLimit: { bucket: 'things-write' } }]),
    ).toThrow(TypeError);
  });

  test('an authenticated route without access is refused, which closes Z-8 (ADR-0011 S5, AC-15)', () => {
    const authenticated = { ...base, method: 'POST' as const, auth: 'authenticated' as const };
    expect(() => defineRoute(authenticated)).toThrow(/declares access \{ permission/);
    for (const bad of [
      {},
      { permission: 'test.thing.update' },
      { permission: { key: 'test.thing.update', owner: 'x', description: 'forged' } },
      { permission: thingUpdate, resource: 'thing' },
      { permission: thingUpdate, allowUnregistered: 'yes' },
      { permission: thingUpdate, organization: 'org' },
    ]) {
      expect(() => defineRoute({ ...authenticated, access: bad as never })).toThrow(TypeError);
    }
    const resource = () => ({ type: 'thing', id: 'a' });
    const declared = defineRoute({
      ...authenticated,
      access: { permission: thingUpdate, resource },
    });
    expect(declared.access).toEqual({
      permission: thingUpdate,
      resource,
      allowUnregistered: false,
      organization: undefined,
      recentAuthentication: false,
      requiredFactors: undefined,
      sessionAge: undefined,
    });
    expect(Object.isFrozen(declared.access)).toBe(true);
    // FIX-SEC-004: the session-age rule is a closed value
    expect(
      defineRoute({ ...authenticated, access: { permission: thingUpdate, sessionAge: 'staff' } })
        .access?.sessionAge,
    ).toBe('staff');
    expect(
      defineRoute({
        ...authenticated,
        access: { permission: thingUpdate, sessionAge: 'technician' },
      }).access?.sessionAge,
    ).toBe('technician');
    for (const bad of ['homeowner', 'STAFF', 'Technician', true, 8]) {
      expect(() =>
        defineRoute({
          ...authenticated,
          access: { permission: thingUpdate, sessionAge: bad as never },
        }),
      ).toThrow(TypeError);
    }
    // a forged definition with an unknown age rule is refused by the router
    expect(() =>
      createRouter([
        {
          ...declared,
          access: { ...(declared.access as object), sessionAge: 'forever' } as never,
        },
      ]),
    ).toThrow(TypeError);
    // FIX-ID-007: an organization resolver is a function, passed through unchanged
    const organization = () => 'org-id';
    expect(
      defineRoute({ ...authenticated, access: { permission: thingUpdate, organization } }).access
        ?.organization,
    ).toBe(organization);
    expect(
      defineRoute({
        ...authenticated,
        access: { permission: thingUpdate, allowUnregistered: true },
      }).access?.allowUnregistered,
    ).toBe(true);
    // a forged definition without access, or with access it may not have, is refused by the router
    expect(() =>
      createRouter([{ ...defineRoute({ ...authenticated, access }), access: undefined }]),
    ).toThrow(TypeError);
    expect(() =>
      createRouter([
        {
          ...defineRoute(base),
          access: {
            permission: thingUpdate,
            resource: undefined,
            allowUnregistered: false,
            organization: undefined,
            recentAuthentication: false,
            recentAuthenticationWhen: undefined,
            requiredFactors: undefined,
            sessionAge: undefined,
          },
        },
      ]),
    ).toThrow(TypeError);
  });

  test('access is refused on an anonymous, a webhook and a stream route', () => {
    expect(() => defineRoute({ ...base, access })).toThrow(/access is declared only/);
    expect(() =>
      defineRoute({
        method: 'POST',
        path: '/webhooks/payments/acme',
        operationId: 'receiveAcmePaymentsWebhook',
        auth: 'signature',
        body: 'raw',
        webhook: {
          namespace: 'payments',
          provider: 'acme',
          verifier: createTestWebhookVerifier({ secret: 'x' }),
        },
        handle: ok,
        access,
      }),
    ).toThrow(/access is declared only/);
    expect(() =>
      defineRoute({
        method: 'GET',
        path: '/api/v1/things/:id/events',
        operationId: 'watchThing',
        auth: 'authenticated',
        stream: {
          permission: thingUpdate,
          resource: (request) => ({ type: 'thing', id: request.params.id ?? '' }),
          notifier: createLocalStatusNotifier(),
        },
        access,
      }),
    ).toThrow(/access is declared only/);
  });

  test('errors lists defineError definitions with unique codes (FIX-ID-002 D13)', () => {
    const notFound = defineError({
      code: 'TEST_THING_NOT_FOUND',
      category: 'NOT_FOUND',
      status: 404,
      retryable: false,
      message: 'No such thing.',
      owner: 'FIX-ID-002',
    });
    const declared = defineRoute({ ...base, errors: [notFound] });
    expect(declared.errors).toEqual([notFound]);
    expect(Object.isFrozen(declared.errors)).toBe(true);
    expect(() => defineRoute({ ...base, errors: [notFound, notFound] })).toThrow(/code twice/);
    expect(() => defineRoute({ ...base, errors: ['TEST_THING_NOT_FOUND'] as never })).toThrow(
      /defineError definitions/,
    );
    expect(() => defineRoute({ ...base, errors: notFound as never })).toThrow(TypeError);
  });
});

describe('createRouter', () => {
  const things = defineRoute(base);
  const remove = defineRoute({ ...base, method: 'DELETE', operationId: 'deleteThing' });
  const root = defineRoute({ ...base, path: '/api/v1', operationId: 'getApiRoot' });
  const router = createRouter([things, remove, root]);

  test('refuses a duplicate operation id, a duplicate method and path shape, and anything not a route', () => {
    expect(() => createRouter([things, defineRoute({ ...base, path: '/api/v1/other' })])).toThrow(
      /operationId "getThing" is declared twice/,
    );
    expect(() =>
      createRouter([
        things,
        defineRoute({ ...base, path: '/api/v1/things/:other', operationId: 'x' }),
      ]),
    ).toThrow(/GET \/api\/v1\/things\/:other is declared twice/);
    expect(() => createRouter([{ ...base } as never])).toThrow(TypeError);
    expect(() => createRouter('routes' as never)).toThrow(TypeError);
    expect(Object.isFrozen(router.routes)).toBe(true);
  });

  test('matches literal and parameter segments, decoding parameters, with or without a trailing slash', () => {
    expect(router.match('GET', '/api/v1/things/a%20b')).toEqual({
      kind: 'matched',
      route: things,
      params: { id: 'a b' },
    });
    expect(router.match('GET', '/api/v1/things/42/')).toMatchObject({
      kind: 'matched',
      params: { id: '42' },
    });
    expect(router.match('GET', '/api/v1')).toMatchObject({
      kind: 'matched',
      route: root,
      params: {},
    });
    expect(router.match('GET', '/api/v1/')).toMatchObject({ kind: 'matched', route: root });
    expect(router.match('DELETE', '/api/v1/things/9')).toMatchObject({
      kind: 'matched',
      route: remove,
    });
  });

  test('answers not-found for an unknown, over-long, malformed or differently-cased path', () => {
    for (const path of [
      '/api/v1/things',
      '/api/v1/things/1/extra',
      '/api/v2',
      '/API/v1',
      '/api/v1//things/1',
      '/api/v1/things/%E0%A4%A',
      'api/v1',
      `/api/v1/things/${'x'.repeat(2048)}`,
    ]) {
      expect(router.match('GET', path), path).toEqual({ kind: 'not-found' });
    }
  });

  test('answers method-not-allowed with the allowed methods in canonical order and the matched pattern for a known path', () => {
    expect(router.match('POST', '/api/v1/things/1')).toEqual({
      kind: 'method-not-allowed',
      allowed: ['GET', 'DELETE'],
      pattern: '/api/v1/things/:id',
    });
    expect(router.match('HEAD', '/api/v1')).toEqual({
      kind: 'method-not-allowed',
      allowed: ['GET'],
      pattern: '/api/v1',
    });
    expect(router.match('OPTIONS', '/api/v1/nope')).toEqual({ kind: 'not-found' });
    expect([...HTTP_METHODS]).toEqual(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']);
  });

  test('describes a path by its shape: declared literals stay, everything else is hidden', () => {
    expect(router.shape('/api/v1/things/4b7c9f2e-1111-4111-8111-111111111111')).toBe(
      '/api/v1/things/*',
    );
    expect(router.shape('/api/v1/nope/secret-token')).toBe('/api/v1/*/*');
    expect(router.shape('/api/v1/')).toBe('/api/v1');
    expect(router.shape('/')).toBe('/');
    expect(router.match('GET', '/')).toEqual({ kind: 'not-found' });
    for (const bad of ['', 'api/v1', '/api//v1', `/${'x'.repeat(2048)}`]) {
      expect(router.shape(bad), bad).toBe('(unroutable)');
    }
  });
});

describe('route specificity', () => {
  test('a literal segment is matched before a parameter at the same position whatever the registration order', () => {
    const byId = route('/api/v1/users/:id', 'getUser');
    const me = route('/api/v1/users/me', 'getMe');
    for (const order of [
      [byId, me],
      [me, byId],
    ]) {
      const router = createRouter(order);
      expect(router.match('GET', '/api/v1/users/me')).toMatchObject({
        kind: 'matched',
        route: me,
        params: {},
      });
      expect(router.match('GET', '/api/v1/users/42')).toMatchObject({
        kind: 'matched',
        route: byId,
        params: { id: '42' },
      });
      expect(router.routes).toEqual(order); // the declaration order is what the router reports
    }
  });

  test('the first differing position decides, deeper parameters notwithstanding, and the wrong-method pattern is the most specific one', () => {
    const literalFirst = route('/api/v1/a/b/:y', 'literalFirst');
    const paramFirst = route('/api/v1/a/:x/c', 'paramFirst');
    const router = createRouter([paramFirst, literalFirst]);
    expect(router.match('GET', '/api/v1/a/b/c')).toMatchObject({
      kind: 'matched',
      route: literalFirst,
      params: { y: 'c' },
    });
    expect(router.match('GET', '/api/v1/a/z/c')).toMatchObject({
      kind: 'matched',
      route: paramFirst,
      params: { x: 'z' },
    });
    expect(router.match('GET', '/api/v1/a/b/d')).toMatchObject({
      kind: 'matched',
      route: literalFirst,
      params: { y: 'd' },
    });
    expect(router.match('POST', '/api/v1/a/b/c')).toMatchObject({
      kind: 'method-not-allowed',
      pattern: '/api/v1/a/b/:y',
    });
  });
});

test('privateBodyFields names body fields, on an idempotent route with a json body only', () => {
  const input: RouteInput = {
    method: 'POST',
    path: '/api/v1/things',
    operationId: 'createThing',
    auth: 'authenticated',
    idempotency: 'required',
    body: 'json',
    access,
    privateBodyFields: ['email'],
    handle: ok,
  };
  expect(defineRoute(input).privateBodyFields).toEqual(['email']);
  for (const wrong of [
    { ...input, idempotency: 'none' as const },
    { ...input, body: 'none' as const },
    { ...input, privateBodyFields: [] },
    { ...input, privateBodyFields: [''] },
  ]) {
    expect(() => defineRoute(wrong)).toThrow(/privateBodyFields/);
  }
});

describe('defineRoute serializationRetries (FIX-FUL-002)', () => {
  const idempotent: RouteInput = {
    method: 'POST',
    path: '/api/v1/things',
    operationId: 'createThing',
    auth: 'authenticated',
    idempotency: 'required',
    body: 'json',
    access,
    handle: ok,
  };

  test('is 0 by default and may be set to 1 or 2 on an idempotent route', () => {
    expect(defineRoute(idempotent).serializationRetries).toBe(0);
    expect(defineRoute({ ...idempotent, serializationRetries: 2 }).serializationRetries).toBe(2);
  });

  test('more than two, a negative or a non-integer count is refused', () => {
    for (const value of [3, -1, 1.5, Number.NaN, '2' as unknown as number]) {
      expect(() => defineRoute({ ...idempotent, serializationRetries: value })).toThrow(TypeError);
    }
  });

  test('a route that is not idempotent cannot opt in (re-running its work is not known to be safe)', () => {
    expect(() =>
      defineRoute({ ...idempotent, idempotency: 'none', serializationRetries: 1 }),
    ).toThrow(/idempotent/);
  });
});
