import { definePermission } from '@fixora/platform-auth';
import {
  createFakeAuthenticationProvider,
  createFakeAuthorizer,
} from '@fixora/platform-auth/testing';
import { DATABASE_UNAVAILABLE, type Database } from '@fixora/platform-database';
import { AppError, defineError } from '@fixora/platform-errors';
import {
  type MemorySink,
  createLogger,
  createMemorySink,
  getContext,
} from '@fixora/platform-observability';
import { createMemoryRedisStore } from '@fixora/platform-queues/testing';
import { createRateLimiter } from '@fixora/platform-security';
import { createLocalStatusNotifier } from '@fixora/platform-realtime';
import { afterEach, describe, expect, test } from 'vitest';

import {
  type StubActorResolver,
  createStubActorResolver,
  testActorId,
} from '../test-support/access.js';
import type { ActorResolver } from './actor.js';
import { createRequestListener } from './pipeline.js';
import { type RouteDefinition, createRouter, defineRoute } from './router.js';
import { type ApiServer, createApiServer } from './server.js';

/**
 * The route access declaration and the actor step end to end over `node:http` (FIX-ID-002,
 * decisions D3 and D4; ADR-0011 S5; AC-03, AC-04 and AC-15 at the pipeline level): authorisation
 * runs after the body and before any transaction or handler, an unregistered principal is refused
 * before anything is read, a failed lookup never degrades the request, and the actor reaches the
 * handler, the ambient context and the log line.
 */
const identity = {
  service_name: 'fixora-api',
  service_version: 'test',
  environment: 'development',
} as const;
const THING_READ = definePermission({
  key: 'test.thing.read',
  owner: 'FIX-ID-002',
  description: 'Read a test thing',
});
const THING_UPDATE = definePermission({
  key: 'test.thing.update',
  owner: 'FIX-ID-002',
  description: 'Update a test thing',
});
const ME_READ = definePermission({
  key: 'test.me.read',
  owner: 'FIX-ID-002',
  description: 'Read the caller context',
});
const THING_NOT_FOUND = defineError({
  code: 'TEST_THING_NOT_FOUND',
  category: 'NOT_FOUND',
  status: 404,
  retryable: false,
  message: 'No such thing.',
  owner: 'FIX-ID-002',
});
const TOKENS = {
  'token-1': { subject: 'user-1' },
  'token-2': { subject: 'user-2' },
  'token-new': { subject: 'newcomer' },
};
const USER_1 = testActorId({ provider: 'fake', subject: 'user-1' });
const BUCKET = 'things-write';

const open: ApiServer[] = [];
afterEach(async () => {
  await Promise.all(open.splice(0).map((server) => server.close(500)));
});

interface Harness {
  readonly request: (path: string, init?: RequestInit) => Promise<Response>;
  readonly calls: string[];
  readonly seen: Record<string, unknown>[];
  readonly resolver: StubActorResolver;
  readonly authorizer: ReturnType<typeof createFakeAuthorizer>;
  readonly transactions: () => number;
  readonly sink: MemorySink;
  readonly lines: () => Record<string, unknown>[];
}

async function start(options: { resolver?: ActorResolver; requestTimeoutMs?: number } = {}) {
  const calls: string[] = [];
  const seen: Record<string, unknown>[] = [];
  let transactions = 0;
  const database = {
    transaction: async <T>(fn: (tx: never) => Promise<T>): Promise<T> => {
      transactions += 1;
      return fn({ query: () => Promise.reject(new Error('no statement expected')) } as never);
    },
  } as unknown as Database;
  const routes: RouteDefinition[] = [
    defineRoute({
      method: 'GET',
      path: '/api/v1/things/:id',
      operationId: 'getThing',
      auth: 'authenticated',
      access: {
        permission: THING_READ,
        resource: async (request) => {
          calls.push('resource');
          seen.push({ resourceActor: request.actor });
          await Promise.resolve();
          if (request.params.id === 'missing') throw new AppError(THING_NOT_FOUND);
          if (request.params.id === 'slow') {
            await new Promise((resolve) => setTimeout(resolve, 400));
          }
          return { type: 'thing', id: request.params.id ?? '' };
        },
      },
      errors: [THING_NOT_FOUND],
      handle: (request) => {
        calls.push('getThing');
        seen.push({
          actor: request.actor,
          contextActor: request.context.actor_id,
          ambientActor: getContext()?.actor_id,
        });
        return Promise.resolve({ data: { id: request.params.id ?? null } });
      },
    }),
    defineRoute({
      method: 'POST',
      path: '/api/v1/things/:id/update',
      operationId: 'updateThing',
      auth: 'authenticated',
      body: 'json',
      idempotency: 'required',
      rateLimit: { bucket: BUCKET },
      access: {
        permission: THING_UPDATE,
        resource: (request) => {
          calls.push('resource');
          seen.push({ body: request.body });
          return { type: 'thing', id: request.params.id ?? '' };
        },
      },
      handle: () => {
        calls.push('updateThing');
        return Promise.resolve({ data: { updated: true } });
      },
    }),
    defineRoute({
      method: 'GET',
      path: '/api/v1/me',
      operationId: 'getMe',
      auth: 'authenticated',
      access: { permission: ME_READ, allowUnregistered: true },
      handle: (request) => {
        calls.push('getMe');
        return Promise.resolve({ data: { registered: request.actor?.kind === 'user' } });
      },
    }),
    defineRoute({
      method: 'GET',
      path: '/api/v1/open',
      operationId: 'getOpen',
      auth: 'anonymous',
      handle: () => {
        calls.push('getOpen');
        return Promise.resolve({ data: { open: true } });
      },
    }),
    defineRoute({
      method: 'GET',
      path: '/api/v1/things/:id/events',
      operationId: 'watchThing',
      auth: 'authenticated',
      stream: {
        permission: THING_READ,
        resource: (request) => ({ type: 'thing', id: request.params.id ?? '' }),
        notifier: createLocalStatusNotifier(),
      },
    }),
  ];
  const sink = createMemorySink();
  const resolver =
    (options.resolver as StubActorResolver | undefined) ??
    createStubActorResolver({ unregistered: ['newcomer'] });
  const authorizer = createFakeAuthorizer({
    grants: [
      {
        provider: 'fake',
        subject: 'user-1',
        permission: 'test.thing.read',
        resource: { type: 'thing', id: 't-1' },
      },
      {
        provider: 'fake',
        subject: 'user-1',
        permission: 'test.thing.read',
        resource: { type: 'thing', id: 'slow' },
      },
      {
        provider: 'fake',
        subject: 'user-1',
        permission: 'test.thing.update',
        resource: { type: 'thing', id: 't-1' },
      },
      { provider: 'fake', subject: 'user-1', permission: 'test.me.read' },
      { provider: 'fake', subject: 'newcomer', permission: 'test.me.read' },
      {
        provider: 'fake',
        subject: 'newcomer',
        permission: 'test.thing.read',
        resource: { type: 'thing', id: 't-1' },
      },
    ],
  });
  const server = createApiServer({
    router: createRouter(routes),
    logger: createLogger({ identity, sink }),
    provider: createFakeAuthenticationProvider({ credentials: TOKENS }),
    authorizer,
    actorResolver: resolver,
    database,
    rateLimiter: createRateLimiter({
      store: createMemoryRedisStore({ now: () => 1_000_000 }),
      environment: 'development',
      rules: { [BUCKET]: { limit: 2, windowMs: 60_000 } },
    }),
    settings: {
      bodyLimitBytes: 1024,
      requestTimeoutMs: options.requestTimeoutMs ?? 2000,
      stream: { heartbeatMs: 1000, maxLifetimeMs: 2000, maxStreams: 2 },
    },
  });
  const address = await server.listen(0, '127.0.0.1');
  open.push(server);
  const base = `http://127.0.0.1:${String(address.port)}`;
  const harness: Harness = {
    request: (path, init = {}) => fetch(`${base}${path}`, init),
    calls,
    seen,
    resolver,
    authorizer,
    transactions: () => transactions,
    sink,
    lines: () => sink.records.filter((record) => record.message === 'api request'),
  };
  return harness;
}

const bearer = (token: string): Record<string, string> => ({ authorization: `Bearer ${token}` });
const codeOf = async (response: Response): Promise<unknown> =>
  ((await response.json()) as { error: { code: unknown } }).error.code;
const update = (token: string, id: string, key = 'key-0000000001'): RequestInit => ({
  method: 'POST',
  headers: { ...bearer(token), 'content-type': 'application/json', 'idempotency-key': key },
  body: JSON.stringify({ name: 'x' }),
});

describe('route access (ADR-0011 S5; FIX-ID-002 D3; AC-15)', () => {
  test('an allowed request reaches the handler with its actor, in the ambient context and on the log line, never the subject', async () => {
    const h = await start();
    const answer = await h.request('/api/v1/things/t-1', { headers: bearer('token-1') });
    expect(answer.status).toBe(200);
    expect(h.calls).toEqual(['resource', 'getThing']);
    const actor = { kind: 'user', id: USER_1, status: 'ACTIVE' };
    expect(h.seen).toEqual([
      { resourceActor: actor },
      { actor, contextActor: USER_1, ambientActor: USER_1 },
    ]);
    const line = h.lines().at(-1);
    expect(line).toMatchObject({ status: 200, actor_id: USER_1, auth_provider: 'fake' });
    expect(line?.auth_subject).toBeUndefined();
    expect(JSON.stringify(h.lines())).not.toContain('user-1');
  });

  test('a denied request answers 403 and the handler never runs; a replay is authorised again before any transaction', async () => {
    const h = await start();
    const denied = await h.request('/api/v1/things/t-2', { headers: bearer('token-1') });
    expect(denied.status).toBe(403);
    expect(await codeOf(denied)).toBe('AUTH_FORBIDDEN');
    const other = await h.request('/api/v1/things/t-1/update', update('token-2', 't-1'));
    expect(other.status).toBe(403);
    expect(await codeOf(other)).toBe('AUTH_FORBIDDEN');
    expect(h.calls).toEqual(['resource', 'resource']);
    expect(h.transactions()).toBe(0);
    // the resource function sees the parsed body: authorisation follows the body (S5)
    expect(h.seen.at(-1)).toEqual({ body: { name: 'x' } });
    expect(h.lines().at(-1)).toMatchObject({ status: 403, error_code: 'AUTH_FORBIDDEN' });
  });

  test('an authoriser that cannot decide answers 503, retryable, and nothing runs', async () => {
    const h = await start();
    h.authorizer.setUnavailable(new Error('authoriser down'));
    const answer = await h.request('/api/v1/things/t-1/update', update('token-1', 't-1'));
    expect(answer.status).toBe(503);
    expect(await answer.json()).toMatchObject({
      error: { code: 'AUTH_AUTHORIZER_UNAVAILABLE', retryable: true },
    });
    expect(h.calls).toEqual(['resource']);
    expect(h.transactions()).toBe(0);
  });

  test("a resource function's own refusal answers its code and the authoriser is never consulted; one that outlives the deadline answers the timeout", async () => {
    const h = await start({ requestTimeoutMs: 200 });
    const missing = await h.request('/api/v1/things/missing', { headers: bearer('token-1') });
    expect(missing.status).toBe(404);
    expect(await codeOf(missing)).toBe('TEST_THING_NOT_FOUND');
    expect(h.authorizer.decisionCount).toBe(0);
    const slow = await h.request('/api/v1/things/slow', { headers: bearer('token-1') });
    expect(slow.status).toBe(503);
    expect(await codeOf(slow)).toBe('API_REQUEST_TIMEOUT');
    expect(h.calls).not.toContain('getThing');
  });

  test('an anonymous route resolves no actor and authorises nothing', async () => {
    const h = await start();
    const answer = await h.request('/api/v1/open');
    expect(answer.status).toBe(200);
    expect(h.resolver.calls).toBe(0);
    expect(h.authorizer.decisionCount).toBe(0);
    expect(h.lines().at(-1)?.actor_id).toBeUndefined();
  });
});

describe('the actor step (FIX-ID-002 D4; AC-03, AC-04)', () => {
  test('an unregistered principal is refused with API_ACTOR_NOT_REGISTERED before the key, the body, the resource or the authoriser', async () => {
    const h = await start();
    const read = await h.request('/api/v1/things/t-1', { headers: bearer('token-new') });
    expect(read.status).toBe(403);
    expect(await codeOf(read)).toBe('API_ACTOR_NOT_REGISTERED');
    // no idempotency key and a malformed body: the actor step answers first
    const write = await h.request('/api/v1/things/t-1/update', {
      method: 'POST',
      headers: { ...bearer('token-new'), 'content-type': 'application/json' },
      body: '{',
    });
    expect(await codeOf(write)).toBe('API_ACTOR_NOT_REGISTERED');
    const stream = await h.request('/api/v1/things/t-1/events', { headers: bearer('token-new') });
    expect(await codeOf(stream)).toBe('API_ACTOR_NOT_REGISTERED');
    expect(h.calls).toEqual([]);
    expect(h.authorizer.decisionCount).toBe(0);
    expect(h.transactions()).toBe(0);
    expect(h.lines().at(-1)).toMatchObject({ status: 403, actor: 'unregistered' });
  });

  test('a route that allows an unregistered principal is authorised and reaches the handler without an actor id', async () => {
    const h = await start();
    const newcomer = await h.request('/api/v1/me', { headers: bearer('token-new') });
    expect(newcomer.status).toBe(200);
    expect(await newcomer.json()).toMatchObject({ data: { registered: false } });
    const registered = await h.request('/api/v1/me', { headers: bearer('token-1') });
    expect(await registered.json()).toMatchObject({ data: { registered: true } });
    expect(h.authorizer.decisionCount).toBe(2);
    expect(h.lines().map((line) => [line.actor, line.actor_id])).toEqual([
      ['unregistered', undefined],
      [undefined, USER_1],
    ]);
  });

  test('a lookup that fails refuses the request with its own retryable code, never as anonymous or unregistered', async () => {
    const resolver = createStubActorResolver();
    const h = await start({ resolver });
    resolver.setUnavailable(new AppError(DATABASE_UNAVAILABLE));
    const unavailable = await h.request('/api/v1/me', { headers: bearer('token-1') });
    expect(unavailable.status).toBe(503);
    expect(await unavailable.json()).toMatchObject({
      error: { code: 'DATABASE_UNAVAILABLE', retryable: true },
    });
    resolver.setUnavailable(new Error('driver detail'));
    const broken = await h.request('/api/v1/me', { headers: bearer('token-1') });
    expect(broken.status).toBe(500);
    expect(await codeOf(broken)).toBe('INTERNAL_UNEXPECTED');
    expect(h.calls).toEqual([]);
    expect(h.authorizer.decisionCount).toBe(0);
    expect(h.lines().every((line) => line.actor === undefined && line.actor_id === undefined)).toBe(
      true,
    );
  });

  test('an answer that is not an actor is the resolver fault (500), never unregistered', async () => {
    for (const answer of [
      { kind: 'user', id: 'not-a-uuid', status: 'ACTIVE' },
      { kind: 'user', id: USER_1, status: 'active' },
      { kind: 'admin' },
      null,
    ]) {
      const h = await start({ resolver: { resolve: () => Promise.resolve(answer as never) } });
      const response = await h.request('/api/v1/me', { headers: bearer('token-1') });
      expect(response.status, JSON.stringify(answer)).toBe(500);
      expect(h.calls).toEqual([]);
    }
  });

  test('a rate-limited request resolves no actor: the limit is counted first (FIX-SEC-002)', async () => {
    const h = await start();
    await h.request('/api/v1/things/t-1/update', update('token-1', 't-1', 'key-0000000011'));
    await h.request('/api/v1/things/t-1/update', update('token-1', 't-1', 'key-0000000012'));
    const before = h.resolver.calls;
    const limited = await h.request(
      '/api/v1/things/t-1/update',
      update('token-1', 't-1', 'key-0000000013'),
    );
    expect(limited.status).toBe(429);
    expect(h.resolver.calls).toBe(before);
  });

  test('a listener with an authenticated route needs an actor resolver', () => {
    const route = defineRoute({
      method: 'GET',
      path: '/api/v1/me',
      operationId: 'getMe',
      auth: 'authenticated',
      access: { permission: ME_READ },
      handle: () => Promise.resolve({ status: 204 }),
    });
    const deps = {
      router: createRouter([route]),
      logger: createLogger({ identity, sink: createMemorySink() }),
      provider: createFakeAuthenticationProvider({ credentials: {} }),
      authorizer: createFakeAuthorizer({ grants: [] }),
      settings: { bodyLimitBytes: 1024, requestTimeoutMs: 1000 },
    };
    expect(() => createRequestListener(deps)).toThrow(/needs deps\.actorResolver/);
    expect(() => createRequestListener({ ...deps, actorResolver: {} as never })).toThrow(
      /needs deps\.actorResolver/,
    );
    expect(() =>
      createRequestListener({ ...deps, actorResolver: createStubActorResolver() }),
    ).not.toThrow();
  });
});
