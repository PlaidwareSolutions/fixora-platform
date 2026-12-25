import { readFileSync, readdirSync } from 'node:fs';
import { type Socket, createConnection } from 'node:net';
import { join, resolve } from 'node:path';

import type { AuthenticationProvider } from '@fixora/platform-auth';
import {
  type FakeAuthenticationProvider,
  createFakeAuthenticationProvider,
} from '@fixora/platform-auth/testing';
import type { Database } from '@fixora/platform-database';
import { AppError, defineError } from '@fixora/platform-errors';
import {
  type MemorySink,
  createLogger,
  createMemorySink,
  getContext,
} from '@fixora/platform-observability';
import type { RedisStore } from '@fixora/platform-queues';
import { createMemoryRedisStore } from '@fixora/platform-queues/testing';
import { type RateLimiter, createRateLimiter } from '@fixora/platform-security';
import type { JsonValue } from '@fixora/shared-types';
import { afterEach, describe, expect, test } from 'vitest';

import {
  TEST_ROUTE_ACCESS,
  TEST_ROUTE_AUTHORIZER,
  createStubActorResolver,
  testActorId,
} from '../test-support/access.js';
import { UNSELECTED_PROVIDER } from './authentication.js';
import { parseCorsOrigins } from './cors.js';
import { type PipelineSettings, createRequestListener } from './pipeline.js';
import { type RouteDefinition, createRouter, defineRoute } from './router.js';
import { type ApiServer, createApiServer } from './server.js';

/**
 * The pipeline end to end over `node:http` (FIX-API-001, decision D9): an in-process server on an
 * ephemeral port, real requests through `fetch` and raw sockets, the FIX-PLAT-004 test provider, a
 * memory sink for the log line.
 */
const TEST_CONFLICT = defineError({
  code: 'TEST_THING_CONFLICT',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'The thing changed before this request was processed.',
  owner: 'FIX-API-001',
});
const identity = {
  service_name: 'fixora-api',
  service_version: 'test',
  environment: 'development',
} as const;
const TOKENS = {
  'valid-token': { subject: 'user-1' },
  'expired-token': { subject: 'user-2', expired: true },
};
const USER_1_ACTOR = testActorId({ provider: 'fake', subject: 'user-1' });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const id = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const sequence = (): (() => string) => {
  let n = 0;
  return () => {
    n += 1;
    return id(n);
  };
};
const json = (response: Response): Promise<unknown> => response.json();
const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

/** The slow route tells a test when its handler has started, so a test never relies on a fixed delay. */
let slowStarted: (() => void) | undefined;
const whenSlowStarts = (): Promise<void> =>
  new Promise((resolve) => {
    slowStarted = resolve;
  });

const routes: RouteDefinition[] = [
  defineRoute({
    method: 'GET',
    path: '/api/v1/things/:id',
    operationId: 'getThing',
    auth: 'anonymous',
    handle: (request) =>
      Promise.resolve({
        data: {
          id: request.params.id ?? null,
          q: request.query.get('q'),
          ambient: getContext()?.request_id ?? null,
          principal: request.principal.kind,
        },
      }),
  }),
  defineRoute({
    method: 'POST',
    path: '/api/v1/things',
    operationId: 'createThing',
    auth: 'authenticated',
    access: TEST_ROUTE_ACCESS,
    body: 'json',
    handle: (request) =>
      Promise.resolve({
        status: 201,
        data: {
          received: request.body as JsonValue,
          subject:
            request.principal.kind === 'authenticated' ? request.principal.identity.subject : null,
        },
      }),
  }),
  defineRoute({
    method: 'DELETE',
    path: '/api/v1/things/:id',
    operationId: 'deleteThing',
    auth: 'authenticated',
    access: TEST_ROUTE_ACCESS,
    handle: () => Promise.resolve({ status: 204 }),
  }),
  defineRoute({
    method: 'POST',
    path: '/api/v1/ping',
    operationId: 'ping',
    auth: 'anonymous',
    handle: (request) =>
      Promise.resolve({ data: { body: request.body === undefined ? 'ignored' : 'read' } }),
  }),
  defineRoute({
    method: 'POST',
    path: '/api/v1/echo',
    operationId: 'echo',
    auth: 'anonymous',
    body: 'json',
    handle: (request) => Promise.resolve({ data: { received: request.body as JsonValue } }),
  }),
  defineRoute({
    method: 'GET',
    path: '/api/v1/conflict',
    operationId: 'conflict',
    auth: 'anonymous',
    handle: () => Promise.reject(new AppError(TEST_CONFLICT, { details: { current_version: 3 } })),
  }),
  defineRoute({
    method: 'GET',
    path: '/api/v1/crash',
    operationId: 'crash',
    auth: 'anonymous',
    handle: () => Promise.reject(new TypeError('secret detail of the crash')),
  }),
  defineRoute({
    method: 'GET',
    path: '/api/v1/odd',
    operationId: 'odd',
    auth: 'anonymous',
    // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- a handler that throws a string is the case under test
    handle: () => Promise.reject('oops'),
  }),
  defineRoute({
    method: 'GET',
    path: '/api/v1/hostile',
    operationId: 'hostile',
    auth: 'anonymous',
    // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- a value String() cannot convert is the case under test
    handle: () => Promise.reject(Object.create(null) as never),
  }),
  defineRoute({
    method: 'GET',
    path: '/api/v1/slow',
    operationId: 'slow',
    auth: 'anonymous',
    handle: () => {
      slowStarted?.();
      return new Promise((resolve) => {
        setTimeout(() => {
          resolve({ data: 'late' });
        }, 300);
      });
    },
  }),
  defineRoute({
    method: 'GET',
    path: '/api/v1/unserialisable',
    operationId: 'unserialisable',
    auth: 'anonymous',
    handle: () => Promise.resolve({ data: { big: BigInt(1) } as never }),
  }),
];

interface Harness {
  readonly base: string;
  readonly port: number;
  readonly sink: MemorySink;
  readonly provider: FakeAuthenticationProvider;
  readonly server: ApiServer;
  requestLines(): readonly Record<string, unknown>[];
}

const open: ApiServer[] = [];
afterEach(async () => {
  await Promise.all(open.splice(0).map((server) => server.close(500)));
});

async function start(
  options: {
    settings?: Partial<PipelineSettings>;
    provider?: AuthenticationProvider;
    level?: 'debug' | 'info';
  } = {},
): Promise<Harness> {
  const sink = createMemorySink();
  const provider = createFakeAuthenticationProvider({ credentials: TOKENS });
  const logger = createLogger({ identity, sink, level: options.level ?? 'info' });
  const server = createApiServer({
    router: createRouter(routes),
    logger,
    provider: options.provider ?? provider,
    authorizer: TEST_ROUTE_AUTHORIZER,
    actorResolver: createStubActorResolver(),
    settings: { bodyLimitBytes: 1024, requestTimeoutMs: 2000, ...options.settings },
    generateId: sequence(),
  });
  const address = await server.listen(0, '127.0.0.1');
  open.push(server);
  return {
    base: `http://127.0.0.1:${String(address.port)}`,
    port: address.port,
    sink,
    provider,
    server,
    requestLines: () => sink.records.filter((record) => record.message === 'api request'),
  };
}

/** A raw client socket, so a test controls framing, pipelining and disconnects byte by byte. */
function connect(port: number): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const socket = createConnection({ host: '127.0.0.1', port }, () => {
      socket.on('error', () => undefined); // a reset after we are done is not a test failure
      resolve(socket);
    });
    socket.once('error', reject);
  });
}
/** Everything the server sends within `ms`. */
function collectFor(socket: Socket, ms: number): Promise<string> {
  return new Promise((resolve) => {
    let data = '';
    const onData = (piece: Buffer | string): void => {
      data += String(piece);
    };
    socket.on('data', onData);
    setTimeout(() => {
      socket.off('data', onData);
      resolve(data);
    }, ms);
  });
}
const statuses = (answer: string): string[] =>
  [...answer.matchAll(/HTTP\/1\.1 (\d{3})/g)].map((m) => m[1] ?? '');
const chunk = (text: string): string => `${text.length.toString(16)}\r\n${text}\r\n`;
const head = (lines: readonly string[]): string => `${lines.join('\r\n')}\r\n\r\n`;
const authJsonPost = (extra: readonly string[]): string =>
  head([
    'POST /api/v1/things HTTP/1.1',
    'Host: localhost',
    'Authorization: Bearer valid-token',
    'Content-Type: application/json',
    ...extra,
  ]);
const GET_THING = head(['GET /api/v1/things/1 HTTP/1.1', 'Host: localhost']);

describe('the API server end to end', () => {
  test('answers a matched route with the envelope, generated identifiers echoed, the ambient context, JSON and no-store; logs one line with the route pattern and the well-formed client fields', async () => {
    const h = await start();
    const response = await fetch(`${h.base}/api/v1/things/a%20b?q=1`, {
      headers: {
        'x-fixora-client': 'homeowner-web',
        'x-fixora-client-version': '1.0.0',
        'x-fixora-build-id': 'bad build',
      },
    });
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('application/json; charset=utf-8');
    expect(response.headers.get('cache-control')).toBe('no-store');
    const requestId = response.headers.get('x-request-id');
    const correlationId = response.headers.get('x-correlation-id');
    expect(requestId).toBe(id(1));
    expect(correlationId).toBe(id(2));
    expect(await json(response)).toEqual({
      data: { id: 'a b', q: '1', ambient: requestId, principal: 'anonymous' },
      meta: { request_id: requestId, correlation_id: correlationId },
    });
    const [line] = h.requestLines();
    expect(h.requestLines()).toHaveLength(1);
    expect(line).toMatchObject({
      level: 'info',
      operation_id: 'getThing',
      route: '/api/v1/things/:id',
      method: 'GET',
      status: 200,
      auth: 'anonymous',
      client_app: 'homeowner-web',
      client_version: '1.0.0',
      request_id: requestId,
      correlation_id: correlationId,
      service_name: 'fixora-api',
    });
    expect(line?.client_build_id).toBeUndefined();
    expect(line?.path).toBeUndefined();
    expect(typeof line?.duration_ms).toBe('number');
    expect(JSON.stringify(h.sink.records)).not.toContain('a%20b');
  });

  test('accepts uuid identifiers lower-cased, replaces a non-uuid one and logs the replacement by header name only', async () => {
    const h = await start({ level: 'debug' });
    const response = await fetch(`${h.base}/api/v1/things/1`, {
      headers: {
        'x-request-id': 'AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA',
        'x-correlation-id': 'trace-abc',
      },
    });
    expect(response.headers.get('x-request-id')).toBe('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
    expect(response.headers.get('x-correlation-id')).toBe(id(1));
    const replaced = h.sink.records.find(
      (record) => record.message === 'request identifiers replaced',
    );
    expect(replaced).toMatchObject({
      level: 'debug',
      replaced: ['x-correlation-id'],
      request_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    });
    expect(JSON.stringify(h.sink.records)).not.toContain('trace-abc');
  });

  test('answers an unknown path with API_ROUTE_NOT_FOUND (identifiers echoed, path logged by shape only) and a wrong method, OPTIONS included, with API_METHOD_NOT_ALLOWED (route pattern logged)', async () => {
    const h = await start();
    const missing = await fetch(`${h.base}/api/v1/nope/${'x'.repeat(200)}`, {
      headers: {
        'x-request-id': 'BBBBBBBB-BBBB-4BBB-8BBB-BBBBBBBBBBBB',
        'x-correlation-id': id(9),
      },
    });
    expect(missing.status).toBe(404);
    expect(missing.headers.get('x-request-id')).toBe('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb');
    expect(missing.headers.get('x-correlation-id')).toBe(id(9));
    expect(await json(missing)).toEqual({
      error: {
        code: 'API_ROUTE_NOT_FOUND',
        message: 'No resource exists at this path.',
        retryable: false,
      },
      meta: { request_id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', correlation_id: id(9) },
    });
    const wrong = await fetch(`${h.base}/api/v1/things/4b7c9f2e-1111-4111-8111-111111111111`, {
      method: 'PATCH',
    });
    expect(wrong.status).toBe(400);
    expect(await json(wrong)).toMatchObject({
      error: {
        code: 'API_METHOD_NOT_ALLOWED',
        retryable: false,
        details: { allowed: ['GET', 'DELETE'] },
      },
    });
    const options = await fetch(`${h.base}/api/v1/things/1`, { method: 'OPTIONS' });
    expect(options.status).toBe(400);
    expect(options.headers.get('x-request-id')).toMatch(UUID);
    expect(await json(options)).toMatchObject({ error: { code: 'API_METHOD_NOT_ALLOWED' } });
    const [notFound, notAllowed] = h.requestLines();
    expect(notFound).toMatchObject({
      level: 'info',
      status: 404,
      error_code: 'API_ROUTE_NOT_FOUND',
      method: 'GET',
      path: '/api/v1/*/*',
    });
    expect(notFound?.operation_id).toBeUndefined();
    expect(notAllowed).toMatchObject({
      level: 'info',
      status: 400,
      error_code: 'API_METHOD_NOT_ALLOWED',
      method: 'PATCH',
      route: '/api/v1/things/:id',
    });
    expect(notAllowed?.path).toBeUndefined();
    expect(notAllowed?.operation_id).toBeUndefined();
    const text = JSON.stringify(h.sink.records);
    expect(text).not.toContain('xxxx');
    expect(text).not.toContain('4b7c9f2e');
  });

  test('authenticates every request with the composed provider: anonymous allowed, missing credential refused on an authenticated route, presented material verified, expired, invalid or unavailable, never degraded', async () => {
    const h = await start();
    const post = (headers: Record<string, string>, body = '{"name":"thing"}'): Promise<Response> =>
      fetch(`${h.base}/api/v1/things`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        body,
      });
    const anonymous = await post({});
    expect(anonymous.status).toBe(401);
    expect(await json(anonymous)).toMatchObject({ error: { code: 'AUTH_REQUIRED' } });
    expect(h.provider.verificationCount).toBe(0);

    const created = await post({ authorization: 'Bearer valid-token' });
    expect(created.status).toBe(201);
    expect(await json(created)).toMatchObject({
      data: { received: { name: 'thing' }, subject: 'user-1' },
    });
    expect(h.requestLines().at(-1)).toMatchObject({
      status: 201,
      operation_id: 'createThing',
      auth: 'authenticated',
      auth_provider: 'fake',
      actor_id: USER_1_ACTOR,
    });
    expect(h.requestLines().at(-1)?.auth_subject).toBeUndefined();

    const invalid = await post({ authorization: 'Bearer nope' });
    expect(invalid.status).toBe(401);
    expect(await json(invalid)).toMatchObject({ error: { code: 'AUTH_CREDENTIAL_INVALID' } });
    const expired = await post({ authorization: 'Bearer expired-token' });
    expect(await json(expired)).toMatchObject({ error: { code: 'AUTH_CREDENTIAL_EXPIRED' } });
    const consulted = h.provider.verificationCount;
    const basic = await post({ authorization: 'Basic dXNlcjpwYXNz' });
    expect(await json(basic)).toMatchObject({ error: { code: 'AUTH_CREDENTIAL_INVALID' } });
    expect(h.provider.verificationCount).toBe(consulted); // malformed material never reaches the provider

    const presentedOnAnonymousRoute = await fetch(`${h.base}/api/v1/things/1`, {
      headers: { authorization: 'Bearer nope' },
    });
    expect(presentedOnAnonymousRoute.status).toBe(401);

    h.provider.setUnavailable(new Error('idp down'));
    const unavailable = await post({ authorization: 'Bearer valid-token' });
    expect(unavailable.status).toBe(503);
    expect(await json(unavailable)).toMatchObject({
      error: { code: 'AUTH_PROVIDER_UNAVAILABLE', retryable: true },
    });
    expect(h.requestLines().at(-1)).toMatchObject({
      level: 'warn',
      status: 503,
      error_code: 'AUTH_PROVIDER_UNAVAILABLE',
    });

    const text = JSON.stringify(h.sink.records);
    for (const secret of [
      'valid-token',
      'expired-token',
      'dXNlcjpwYXNz',
      'idp down',
      '"name":"thing"',
    ]) {
      expect(text).not.toContain(secret);
    }
  });

  test('the unselected provider fails closed: an anonymous request proceeds, any credential is AUTH_PROVIDER_UNAVAILABLE', async () => {
    const h = await start({ provider: UNSELECTED_PROVIDER });
    expect((await fetch(`${h.base}/api/v1/things/1`)).status).toBe(200);
    const credentialed = await fetch(`${h.base}/api/v1/things/1`, {
      headers: { authorization: 'Bearer anything' },
    });
    expect(credentialed.status).toBe(503);
    expect(await json(credentialed)).toMatchObject({
      error: { code: 'AUTH_PROVIDER_UNAVAILABLE', retryable: true },
    });
    expect(h.requestLines().at(-1)).toMatchObject({ level: 'warn', status: 503 });
    expect(h.requestLines().at(-1)?.auth).toBeUndefined();
  });

  test('reads a JSON body under the limit and refuses the wrong media type, an empty, malformed or declared-oversized body; a route without a body ignores one', async () => {
    const h = await start();
    const post = (
      headers: Record<string, string>,
      body?: string,
      path = '/api/v1/things',
    ): Promise<Response> =>
      fetch(`${h.base}${path}`, {
        method: 'POST',
        headers: { authorization: 'Bearer valid-token', ...headers },
        ...(body === undefined ? {} : { body }),
      });
    const code = async (response: Response): Promise<unknown> =>
      ((await json(response)) as { error: { code: string; details?: unknown } }).error;

    expect(await code(await post({ 'content-type': 'text/plain' }, 'hello'))).toMatchObject({
      code: 'API_UNSUPPORTED_MEDIA_TYPE',
    });
    expect(
      await code(await post({ 'content-type': 'application/json; charset=latin1' }, '{}')),
    ).toMatchObject({
      code: 'API_UNSUPPORTED_MEDIA_TYPE',
    });
    expect(await code(await post({}))).toMatchObject({
      code: 'API_BODY_INVALID_JSON',
      details: { reason: 'empty' },
    });
    expect(await code(await post({ 'content-type': 'application/json' }, ''))).toMatchObject({
      code: 'API_BODY_INVALID_JSON',
      details: { reason: 'empty' },
    });
    expect(await code(await post({ 'content-type': 'application/json' }, '   '))).toMatchObject({
      code: 'API_BODY_INVALID_JSON',
      details: { reason: 'empty' },
    });
    expect(await code(await post({ 'content-type': 'application/json' }, '{"a":'))).toMatchObject({
      code: 'API_BODY_INVALID_JSON',
      details: { reason: 'malformed' },
    });
    const declared = await post(
      { 'content-type': 'application/json' },
      `{"pad":"${'x'.repeat(2000)}"}`,
    );
    expect(declared.status).toBe(400);
    expect(await code(declared)).toMatchObject({
      code: 'API_BODY_TOO_LARGE',
      details: { limit_bytes: 1024 },
    });

    const ok = await post({ 'content-type': 'application/json; charset=UTF-8' }, '{"name":"ok"}');
    expect(ok.status).toBe(201);
    expect(ok.headers.get('connection')).toBe('keep-alive');
    const tolerated = await post({ 'content-type': 'application/json;' }, '{"name":"ok"}');
    expect(tolerated.status).toBe(201);
    const ignored = await post(
      { 'content-type': 'application/json' },
      '{"ignored":true}',
      '/api/v1/ping',
    );
    expect(await json(ignored)).toMatchObject({ data: { body: 'ignored' } });
    expect(h.requestLines().every((line) => line.operation_id !== undefined)).toBe(true);
    expect(JSON.stringify(h.sink.records)).not.toContain('xxxx');
  });

  test('enforces the body limit while the body streams, drains the refused remainder and keeps the connection usable for the next request', async () => {
    const h = await start();
    const socket = await connect(h.port);
    socket.write(
      authJsonPost(['Transfer-Encoding: chunked']) +
        chunk('z'.repeat(700)) +
        chunk('z'.repeat(700)),
    );
    const early = await collectFor(socket, 600); // the body is still open: no terminating chunk was sent
    expect(statuses(early)).toEqual(['400']);
    expect(early).toContain('API_BODY_TOO_LARGE');
    expect(early.toLowerCase()).toContain('connection: keep-alive');
    socket.write(chunk('z'.repeat(10)) + '0\r\n\r\n' + GET_THING);
    const later = await collectFor(socket, 600);
    expect(statuses(later)).toEqual(['200']);
    socket.destroy();
    expect(h.requestLines().map((line) => line.status)).toEqual([400, 200]);
  });

  test('a declared oversize is refused before a byte is read and the connection stays framed for a pipelined request', async () => {
    const h = await start();
    const socket = await connect(h.port);
    socket.write(authJsonPost(['Content-Length: 2000']) + 'y'.repeat(2000) + GET_THING);
    const answer = await collectFor(socket, 800);
    socket.destroy();
    expect(statuses(answer)).toEqual(['400', '200']);
    expect(answer).toContain('API_BODY_TOO_LARGE');
  });

  test('translates any thrown value into the standard envelope: an AppError with its details, a TypeError, a string, a value String() cannot convert and an unserialisable result as INTERNAL_UNEXPECTED without their internals', async () => {
    const h = await start();
    const conflict = await fetch(`${h.base}/api/v1/conflict`);
    expect(conflict.status).toBe(409);
    expect(await json(conflict)).toEqual({
      error: {
        code: 'TEST_THING_CONFLICT',
        message: 'The thing changed before this request was processed.',
        retryable: false,
        details: { current_version: 3 },
      },
      meta: {
        request_id: conflict.headers.get('x-request-id'),
        correlation_id: conflict.headers.get('x-correlation-id'),
      },
    });
    for (const path of [
      '/api/v1/crash',
      '/api/v1/odd',
      '/api/v1/hostile',
      '/api/v1/unserialisable',
    ]) {
      const response = await fetch(`${h.base}${path}`);
      expect(response.status, path).toBe(500);
      expect(await json(response)).toMatchObject({
        error: {
          code: 'INTERNAL_UNEXPECTED',
          message: 'An unexpected error occurred.',
          retryable: false,
        },
      });
      expect(h.requestLines().at(-1)).toMatchObject({
        level: 'error',
        status: 500,
        error_code: 'INTERNAL_UNEXPECTED',
      });
    }
    expect(h.requestLines()[0]).toMatchObject({
      level: 'info',
      status: 409,
      error_code: 'TEST_THING_CONFLICT',
    });
    const text = JSON.stringify(h.sink.records);
    expect(text).not.toContain('secret detail');
    expect(text).not.toContain('oops');
  });

  test('answers a request that outlives the deadline with API_REQUEST_TIMEOUT, discards the late result and logs the request once', async () => {
    const h = await start({ settings: { requestTimeoutMs: 100 } });
    const startedAt = performance.now();
    const response = await fetch(`${h.base}/api/v1/slow`);
    expect(response.status).toBe(503);
    expect(performance.now() - startedAt).toBeLessThan(1500);
    expect(await json(response)).toMatchObject({
      error: { code: 'API_REQUEST_TIMEOUT', retryable: true },
    });
    await sleep(350); // the handler's late result settles here
    expect(h.requestLines()).toHaveLength(1);
    expect(h.requestLines()[0]).toMatchObject({
      level: 'warn',
      status: 503,
      error_code: 'API_REQUEST_TIMEOUT',
      operation_id: 'slow',
    });
  });

  test('a body that stalls past the deadline is answered API_REQUEST_TIMEOUT and drained once it arrives, so the connection stays usable', async () => {
    const h = await start({ settings: { requestTimeoutMs: 100 } });
    const socket = await connect(h.port);
    socket.write(authJsonPost(['Transfer-Encoding: chunked']) + chunk('{"a":'));
    const early = await collectFor(socket, 500);
    expect(statuses(early)).toEqual(['503']);
    expect(early).toContain('API_REQUEST_TIMEOUT');
    socket.write(chunk('1}') + '0\r\n\r\n' + GET_THING);
    const later = await collectFor(socket, 500);
    expect(statuses(later)).toEqual(['200']);
    socket.destroy();
    expect(h.requestLines().map((line) => line.status)).toEqual([503, 200]);
  });

  test('answers 204 with no body and the echoed headers', async () => {
    const h = await start();
    const response = await fetch(`${h.base}/api/v1/things/7`, {
      method: 'DELETE',
      headers: { authorization: 'Bearer valid-token' },
    });
    expect(response.status).toBe(204);
    expect(response.headers.get('x-request-id')).toMatch(UUID);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('content-type')).toBeNull();
    expect(await response.text()).toBe('');
    expect(h.requestLines()[0]).toMatchObject({
      status: 204,
      operation_id: 'deleteThing',
      actor_id: USER_1_ACTOR,
    });
  });

  test('HEAD is answered by the GET route without a body and logged as HEAD', async () => {
    const h = await start();
    const get = await fetch(`${h.base}/api/v1/things/1`);
    const headResponse = await fetch(`${h.base}/api/v1/things/1`, { method: 'HEAD' });
    expect(headResponse.status).toBe(200);
    expect(headResponse.headers.get('content-length')).toBe(get.headers.get('content-length'));
    expect(headResponse.headers.get('content-type')).toBe('application/json; charset=utf-8');
    expect(await headResponse.text()).toBe('');
    expect(h.requestLines().at(-1)).toMatchObject({
      method: 'HEAD',
      operation_id: 'getThing',
      status: 200,
    });
  });

  test('a request-target that is not the origin form matches no route and is logged as unroutable, never rewritten', async () => {
    const h = await start();
    const socket = await connect(h.port);
    socket.write(head(['GET //evil.example/api/v1/things/1 HTTP/1.1', 'Host: localhost']));
    const answer = await collectFor(socket, 500);
    socket.destroy();
    expect(statuses(answer)).toEqual(['404']);
    expect(h.requestLines()[0]).toMatchObject({ status: 404, path: '(unroutable)' });
    expect(JSON.stringify(h.sink.records)).not.toContain('evil.example');
  });

  test('refuses a request the parser cannot read with the parser status (400 malformed, 431 header overflow) and logs the parser code only', async () => {
    const h = await start();
    const garbage = await connect(h.port);
    garbage.write('GARBAGE\r\n\r\n');
    const refused = await collectFor(garbage, 400);
    garbage.destroy();
    expect(refused.startsWith('HTTP/1.1 400 Bad Request')).toBe(true);
    const overflow = await connect(h.port);
    overflow.write(
      `GET /api/v1 HTTP/1.1\r\nHost: localhost\r\nX-Big: ${'a'.repeat(20000)}\r\n\r\n`,
    );
    const tooLarge = await collectFor(overflow, 400);
    overflow.destroy();
    expect(tooLarge.startsWith('HTTP/1.1 431 ')).toBe(true);
    const lines = h.sink.records.filter(
      (record) => record.message === 'malformed http request refused',
    );
    expect(lines.map((record) => record.reason)).toEqual([
      'HPE_INVALID_METHOD',
      'HPE_HEADER_OVERFLOW',
    ]);
    expect(lines.every((record) => record.level === 'warn')).toBe(true);
    expect(JSON.stringify(h.sink.records)).not.toContain('GARBAGE');
    expect(JSON.stringify(h.sink.records)).not.toContain('aaaa');
    expect(h.requestLines()).toHaveLength(0);
  });

  test('a client that leaves mid-handler or mid-body is logged as disconnected at information level, never as a server failure', async () => {
    const h = await start();
    const started = whenSlowStarts();
    const handlerSocket = await connect(h.port);
    handlerSocket.write(head(['GET /api/v1/slow HTTP/1.1', 'Host: localhost']));
    await started;
    handlerSocket.destroy();
    const bodySocket = await connect(h.port);
    bodySocket.write(authJsonPost(['Content-Length: 100']) + '{"partial":');
    await sleep(50);
    bodySocket.destroy();
    await sleep(450);
    const lines = h.requestLines();
    expect(lines).toHaveLength(2);
    const midHandler = lines.find((line) => line.operation_id === 'slow');
    const midBody = lines.find((line) => line.operation_id === 'createThing');
    expect(midHandler).toMatchObject({ level: 'info', client_disconnected: true });
    expect(midBody).toMatchObject({ level: 'info', status: 0, client_disconnected: true });
    expect(midBody?.error_code).toBeUndefined();
    expect(h.sink.records.some((record) => record.level === 'error')).toBe(false);
  });

  test('listens once; close converges as soon as the in-flight request finishes, well before the grace cutoff; a second close is a no-op; connections are then refused', async () => {
    const h = await start();
    await expect(h.server.listen(0, '127.0.0.1')).rejects.toThrow(TypeError);
    expect(h.server.listening).toBe(true);
    const started = whenSlowStarts();
    const inFlight = fetch(`${h.base}/api/v1/slow`);
    await started;
    const closingAt = performance.now();
    await h.server.close(5000);
    expect(performance.now() - closingAt).toBeLessThan(1500); // the handler takes 300 ms; the grace is 5 s
    expect(h.server.listening).toBe(false);
    const response = await inFlight;
    expect(response.status).toBe(200);
    expect(await json(response)).toMatchObject({ data: 'late' });
    await h.server.close(10);
    await expect(fetch(`${h.base}/api/v1/things/1`)).rejects.toThrow();
  });
});

/**
 * Where a server listens. A port bound on every address can also be held by another local program on
 * `127.0.0.1`, which then answers what a test sends there: the cause of the random 404s of this
 * suite on a busy machine. The deployed process still accepts on every address.
 */
describe('the listening address', () => {
  const bare = (): ApiServer =>
    createApiServer({
      router: createRouter([]),
      logger: createLogger({ identity, sink: createMemorySink() }),
      provider: UNSELECTED_PROVIDER,
      authorizer: TEST_ROUTE_AUTHORIZER,
      actorResolver: createStubActorResolver(),
      settings: { bodyLimitBytes: 64, requestTimeoutMs: 200 },
    });

  test('without a host the server accepts on every address, as deployed', async () => {
    const server = bare();
    try {
      expect(['::', '0.0.0.0']).toContain((await server.listen(0)).address); // deployed form
    } finally {
      await server.close(10);
    }
  });

  test('on 127.0.0.1 a port another server holds there is refused, never shared', async () => {
    const [first, second] = [bare(), bare()];
    try {
      const { address, port } = await first.listen(0, '127.0.0.1');
      expect(address).toBe('127.0.0.1');
      await expect(second.listen(port, '127.0.0.1')).rejects.toMatchObject({ code: 'EADDRINUSE' });
    } finally {
      await first.close(10);
      await second.close(10);
    }
  });

  test('every test server of the API listens on 127.0.0.1 only', () => {
    const root = resolve(import.meta.dirname, '..');
    const found: string[] = [];
    let seen = 0;
    for (const file of readdirSync(root, { recursive: true, encoding: 'utf8' })) {
      if (!/\.test\.ts$|^test-support[\\/].*\.ts$/.test(file)) continue;
      for (const line of readFileSync(join(root, file), 'utf8').split('\n')) {
        if (!/\.listen\(\S/.test(line) || line.includes('storage.listen(')) continue;
        seen += 1;
        if (!line.includes("'127.0.0.1'") && !line.includes('// deployed form'))
          found.push(`${file}: ${line.trim()}`);
      }
    }
    expect(seen).toBeGreaterThan(30);
    expect(found).toEqual([]);
  });
});

/**
 * The cross-origin policy and the rate limit end to end (FIX-SEC-002, decisions D7, D9, D12 and D13):
 * one allowed origin, a fake identity provider, the real limiter over the in-memory Redis port, and a
 * handler spy so a refused request is shown never to reach its handler.
 */
describe('the cross-origin policy and the rate limit end to end (FIX-SEC-002)', () => {
  const APP = 'https://app.fixora.invalid';
  const EVIL = 'https://evil.fixora.invalid';
  const BUCKET = 'notes-write';
  const EDGE_TOKENS = { 'token-1': { subject: 'user-1' }, 'token-2': { subject: 'user-2' } };
  /** No route here reaches the database: the idempotent route is refused before its transaction. */
  const UNUSED_DATABASE = {
    transaction: () => Promise.reject(new Error('the database must not be reached')),
  } as unknown as Database;

  function edgeRoutes(calls: string[]): RouteDefinition[] {
    const handled =
      (name: string, status: 200 | 201 = 200) =>
      () => {
        calls.push(name);
        return Promise.resolve({ status, data: { handled: name } });
      };
    return [
      defineRoute({
        method: 'GET',
        path: '/api/v1/notes/:id',
        operationId: 'getNote',
        auth: 'authenticated',
        access: TEST_ROUTE_ACCESS,
        handle: handled('getNote'),
      }),
      defineRoute({
        method: 'POST',
        path: '/api/v1/notes',
        operationId: 'createNote',
        auth: 'authenticated',
        access: TEST_ROUTE_ACCESS,
        body: 'json',
        rateLimit: { bucket: BUCKET },
        handle: handled('createNote', 201),
      }),
      defineRoute({
        method: 'PUT',
        path: '/api/v1/notes/:id',
        operationId: 'replaceNote',
        auth: 'authenticated',
        access: TEST_ROUTE_ACCESS,
        body: 'json',
        idempotency: 'required',
        rateLimit: { bucket: BUCKET },
        handle: handled('replaceNote'),
      }),
      defineRoute({
        method: 'GET',
        path: '/health/live',
        operationId: 'getHealthLive',
        auth: 'anonymous',
        probe: true,
        handle: handled('getHealthLive'),
      }),
    ];
  }

  async function startEdge(
    options: {
      store?: RedisStore;
      requestTimeoutMs?: number;
      generateId?: () => string;
    } = {},
  ) {
    const sink = createMemorySink();
    const calls: string[] = [];
    const provider = createFakeAuthenticationProvider({ credentials: EDGE_TOKENS });
    const store = options.store ?? createMemoryRedisStore({ now: () => 1_000_000 });
    const server = createApiServer({
      router: createRouter(edgeRoutes(calls)),
      logger: createLogger({ identity, sink, level: 'debug' }),
      provider,
      authorizer: TEST_ROUTE_AUTHORIZER,
      actorResolver: createStubActorResolver(),
      database: UNUSED_DATABASE,
      rateLimiter: createRateLimiter({
        store,
        environment: 'development',
        rules: { [BUCKET]: { limit: 1, windowMs: 60_000 } },
      }),
      settings: {
        bodyLimitBytes: 1024,
        requestTimeoutMs: options.requestTimeoutMs ?? 2000,
        cors: parseCorsOrigins(APP, 'development'),
      },
      generateId: options.generateId ?? sequence(),
    });
    const address = await server.listen(0, '127.0.0.1');
    open.push(server);
    const base = `http://127.0.0.1:${String(address.port)}`;
    return {
      calls,
      provider,
      sink,
      request: (path: string, init: RequestInit = {}) => fetch(`${base}${path}`, init),
      lines: () => sink.records.filter((record) => record.message === 'api request'),
    };
  }

  const preflight = (origin: string, method: string, requested?: string): RequestInit => ({
    method: 'OPTIONS',
    headers: {
      origin,
      'access-control-request-method': method,
      ...(requested === undefined ? {} : { 'access-control-request-headers': requested }),
    },
  });
  const errorOf = async (response: Response): Promise<unknown> =>
    ((await json(response)) as { error: unknown }).error;

  test('a preflight from an allowed origin is answered 204 before authentication, with the path methods and the requested headers, no credentials and no max-age', async () => {
    const h = await startEdge();
    const answer = await h.request(
      '/api/v1/notes',
      preflight(APP, 'POST', 'Authorization, Content-Type, X-Fixora-Client'),
    );
    expect(answer.status).toBe(204);
    expect(answer.headers.get('access-control-allow-origin')).toBe(APP);
    expect(answer.headers.get('access-control-allow-methods')).toBe('POST');
    expect(answer.headers.get('access-control-allow-headers')).toBe(
      'authorization, content-type, x-fixora-client',
    );
    expect(answer.headers.get('vary')).toBe(
      'Origin, Access-Control-Request-Method, Access-Control-Request-Headers',
    );
    expect(answer.headers.get('access-control-allow-credentials')).toBeNull();
    expect(answer.headers.get('access-control-max-age')).toBeNull();
    expect(answer.headers.get('x-request-id')).toMatch(UUID);
    expect(answer.headers.get('cache-control')).toBe('no-store');
    expect(await answer.text()).toBe('');
    const item = await h.request('/api/v1/notes/7', preflight(APP, 'PUT', 'idempotency-key'));
    expect(item.status).toBe(204);
    expect(item.headers.get('access-control-allow-methods')).toBe('GET, HEAD, PUT');
    expect(h.provider.verificationCount).toBe(0);
    expect(h.calls).toEqual([]);
    expect(h.lines()[0]).toMatchObject({
      level: 'info',
      method: 'OPTIONS',
      status: 204,
      route: '/api/v1/notes',
      cors: 'preflight-allowed',
    });
    expect(JSON.stringify(h.sink.records)).not.toContain('fixora.invalid');
  });

  test('a refused preflight carries no Access-Control-Allow-Origin: 403 for the origin, 400 for the method or the headers, 404 for an unknown path', async () => {
    const h = await startEdge();
    const origin = await h.request('/api/v1/notes', preflight(EVIL, 'POST'));
    expect(origin.status).toBe(403);
    expect(await errorOf(origin)).toEqual({
      code: 'API_CORS_ORIGIN_NOT_ALLOWED',
      message: 'This origin may not call the API from a browser.',
      retryable: false,
    });
    const method = await h.request('/api/v1/notes', preflight(APP, 'DELETE'));
    expect(method.status).toBe(400);
    expect(await errorOf(method)).toMatchObject({
      code: 'API_CORS_PREFLIGHT_REFUSED',
      details: { reason: 'method' },
    });
    const headers = await h.request('/api/v1/notes', preflight(APP, 'POST', 'x-custom, cookie'));
    expect(headers.status).toBe(400);
    expect(await errorOf(headers)).toMatchObject({
      code: 'API_CORS_PREFLIGHT_REFUSED',
      details: { reason: 'headers' },
    });
    const missing = await h.request('/api/v1/nowhere', preflight(APP, 'GET'));
    expect(missing.status).toBe(404);
    expect(await errorOf(missing)).toMatchObject({ code: 'API_ROUTE_NOT_FOUND' });
    for (const response of [origin, method, headers, missing]) {
      expect(response.headers.get('access-control-allow-origin')).toBeNull();
      expect(response.headers.get('access-control-allow-methods')).toBeNull();
      expect(response.headers.get('vary')).toContain('Origin');
      expect(response.headers.get('x-request-id')).toMatch(UUID);
    }
    expect(h.lines().map((line) => line.cors)).toEqual([
      'preflight-refused:origin',
      'preflight-refused:method',
      'preflight-refused:headers',
      'preflight-refused:not-found',
    ]);
    expect(h.calls).toEqual([]);
    expect(JSON.stringify(h.sink.records)).not.toContain('fixora.invalid');
  });

  test('OPTIONS outside /api/v1 and a non-preflight OPTIONS keep their answers, and /health carries no CORS header', async () => {
    const h = await startEdge();
    const health = await h.request('/health/live', preflight(APP, 'GET'));
    expect(health.status).toBe(400);
    expect(await errorOf(health)).toMatchObject({ code: 'API_METHOD_NOT_ALLOWED' });
    const webhooks = await h.request('/webhooks/payments/acme', preflight(EVIL, 'POST'));
    expect(webhooks.status).toBe(404);
    expect(await errorOf(webhooks)).toMatchObject({ code: 'API_ROUTE_NOT_FOUND' });
    const live = await h.request('/health/live', { headers: { origin: APP } });
    expect(live.status).toBe(200);
    for (const response of [health, webhooks, live]) {
      expect(response.headers.get('access-control-allow-origin')).toBeNull();
      expect(response.headers.get('vary')).toBeNull();
    }
    const plain = await h.request('/api/v1/notes/1', { method: 'OPTIONS' });
    expect(plain.status).toBe(400);
    expect(await errorOf(plain)).toMatchObject({
      code: 'API_METHOD_NOT_ALLOWED',
      details: { allowed: ['GET', 'PUT'] },
    });
    expect(plain.headers.get('vary')).toBe('Origin');
    expect(plain.headers.get('access-control-allow-origin')).toBeNull();
    expect(h.lines().every((line) => line.cors === undefined)).toBe(true);
  });

  test('an actual request from the allowed origin reads its answer, success or failure; another origin, or none, is served without CORS headers and still authenticated (D7)', async () => {
    const h = await startEdge();
    const exposed = 'x-request-id, x-correlation-id, idempotency-replayed, retry-after';
    const ok = await h.request('/api/v1/notes/1', {
      headers: { origin: APP, authorization: 'Bearer token-1' },
    });
    expect(ok.status).toBe(200);
    const refused = await h.request('/api/v1/notes/1', { headers: { origin: APP } });
    expect(refused.status).toBe(401);
    expect(await errorOf(refused)).toMatchObject({ code: 'AUTH_REQUIRED' });
    for (const response of [ok, refused]) {
      expect(response.headers.get('access-control-allow-origin')).toBe(APP);
      expect(response.headers.get('access-control-expose-headers')).toBe(exposed);
      expect(response.headers.get('vary')).toBe('Origin');
      expect(response.headers.get('access-control-allow-credentials')).toBeNull();
    }
    const evilAnonymous = await h.request('/api/v1/notes/1', { headers: { origin: EVIL } });
    expect(evilAnonymous.status).toBe(401);
    const evilCredentialed = await h.request('/api/v1/notes/1', {
      headers: { origin: EVIL, authorization: 'Bearer token-1' },
    });
    expect(evilCredentialed.status).toBe(200); // the origin is not a gate: the browser simply cannot read it
    const noOrigin = await h.request('/api/v1/notes/1', {
      headers: { authorization: 'Bearer token-1' },
    });
    expect(noOrigin.status).toBe(200);
    for (const response of [evilAnonymous, evilCredentialed, noOrigin]) {
      expect(response.headers.get('access-control-allow-origin')).toBeNull();
      expect(response.headers.get('access-control-expose-headers')).toBeNull();
      expect(response.headers.get('vary')).toBe('Origin');
    }
    expect(h.lines().map((line) => line.cors)).toEqual([
      'applied',
      'applied',
      undefined,
      undefined,
      undefined,
    ]);
    expect(JSON.stringify(h.sink.records)).not.toContain('fixora.invalid');
  });

  test('edge headers carry no authority: cf-* identity, access and Turnstile headers never authenticate a request (AC-01, D7)', async () => {
    const h = await startEdge();
    const edge = {
      'cf-connecting-ip': '203.0.113.7',
      'cf-access-jwt-assertion': 'token-1',
      'cf-access-authenticated-user-email': 'owner@fixora.invalid',
      'cf-turnstile-response': 'token-1',
      'x-forwarded-for': '203.0.113.7',
    };
    const anonymous = await h.request('/api/v1/notes/1', { headers: { origin: APP, ...edge } });
    expect(anonymous.status).toBe(401);
    expect(await errorOf(anonymous)).toMatchObject({ code: 'AUTH_REQUIRED' });
    expect(anonymous.headers.get('access-control-allow-origin')).toBe(APP);
    const invalid = await h.request('/api/v1/notes/1', {
      headers: { ...edge, authorization: 'Bearer forged' },
    });
    expect(invalid.status).toBe(401);
    expect(await errorOf(invalid)).toMatchObject({ code: 'AUTH_CREDENTIAL_INVALID' });
    const limited = await h.request('/api/v1/notes', {
      method: 'POST',
      headers: { ...edge, 'content-type': 'application/json' },
      body: '{}',
    });
    expect(limited.status).toBe(401); // a rate-limited route authenticates first; edge headers do not count
    expect(h.calls).toEqual([]);
    const text = JSON.stringify(h.sink.records);
    for (const leaked of ['203.0.113.7', 'owner@fixora.invalid'])
      expect(text).not.toContain(leaked);
  });

  test('a limited request is 429 RATE_LIMITED with Retry-After, before its idempotency key or body is read, and its handler never runs; another identity still counts on its own', async () => {
    const h = await startEdge();
    const post = (token: string, body = '{"text":"a"}') =>
      h.request('/api/v1/notes', {
        method: 'POST',
        headers: {
          origin: APP,
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
        },
        body,
      });
    expect((await post('token-1')).status).toBe(201);
    const limited = await post('token-1');
    expect(limited.status).toBe(429);
    expect(limited.headers.get('retry-after')).toBe('60');
    expect(limited.headers.get('access-control-allow-origin')).toBe(APP);
    expect(limited.headers.get('access-control-expose-headers')).toContain('retry-after');
    expect(await errorOf(limited)).toEqual({
      code: 'RATE_LIMITED',
      message: 'Too many requests. Retry after the time the Retry-After header gives.',
      retryable: true,
    });
    // the same bucket on an idempotent route: refused before the missing key and the malformed body
    const unkeyed = await h.request('/api/v1/notes/1', {
      method: 'PUT',
      headers: { authorization: 'Bearer token-1', 'content-type': 'application/json' },
      body: '{"broken":',
    });
    expect(unkeyed.status).toBe(429);
    expect(await errorOf(unkeyed)).toMatchObject({ code: 'RATE_LIMITED' });
    expect(unkeyed.headers.get('retry-after')).toBe('60');
    expect(unkeyed.headers.get('access-control-allow-origin')).toBeNull();
    const oversized = await post('token-1', `{"pad":"${'x'.repeat(4000)}"}`);
    expect(oversized.status).toBe(429);
    expect(h.calls).toEqual(['createNote']);
    expect((await post('token-2')).status).toBe(201);
    expect(h.calls).toEqual(['createNote', 'createNote']);
    const lines = h.lines();
    expect(lines.map((line) => [line.status, line.level, line.rate_limit])).toEqual([
      [201, 'info', undefined],
      [429, 'info', 'limited'],
      [429, 'info', 'limited'],
      [429, 'info', 'limited'],
      [201, 'info', undefined],
    ]);
    expect(lines[1]).toMatchObject({ error_code: 'RATE_LIMITED', operation_id: 'createNote' });
    const text = JSON.stringify(h.sink.records);
    expect(text).not.toContain('rate-limit:');
    expect(text).not.toContain('xxxx');
  });

  test('fails closed: a store that rejects is 503 RATE_LIMIT_UNAVAILABLE, one that hangs is the request timeout, and the handler never runs (D13)', async () => {
    const failing = (incrementWithTtl: RedisStore['incrementWithTtl']): RedisStore => ({
      ...createMemoryRedisStore(),
      incrementWithTtl,
    });
    const rejecting = await startEdge({
      store: failing(() => Promise.reject(new Error('connection to redis at 10.0.0.9 refused'))),
    });
    const hanging = await startEdge({
      store: failing(() => new Promise(() => undefined)),
      requestTimeoutMs: 150,
    });
    const send = (h: typeof rejecting) =>
      h.request('/api/v1/notes', {
        method: 'POST',
        headers: {
          origin: APP,
          authorization: 'Bearer token-1',
          'content-type': 'application/json',
        },
        body: '{}',
      });
    const refused = await send(rejecting);
    expect(refused.status).toBe(503);
    expect(await errorOf(refused)).toEqual({
      code: 'RATE_LIMIT_UNAVAILABLE',
      message: 'The request could not be checked against its rate limit. Retry later.',
      retryable: true,
    });
    expect(refused.headers.get('access-control-allow-origin')).toBe(APP);
    expect(refused.headers.get('retry-after')).toBeNull();
    expect(rejecting.lines()[0]).toMatchObject({
      level: 'warn',
      status: 503,
      error_code: 'RATE_LIMIT_UNAVAILABLE',
      rate_limit: 'unavailable',
    });
    expect(JSON.stringify(rejecting.sink.records)).not.toContain('10.0.0.9');
    // the deadline keeps its own answer: the time may have gone to authentication, not to Redis
    const timedOut = await send(hanging);
    expect(await errorOf(timedOut)).toMatchObject({ code: 'API_REQUEST_TIMEOUT' });
    expect(timedOut.headers.get('access-control-allow-origin')).toBe(APP);
    expect(hanging.lines()[0]).not.toHaveProperty('rate_limit');
    for (const h of [rejecting, hanging]) expect(h.calls).toEqual([]);
  });

  test('an answer of the outer catch carries the CORS headers too', async () => {
    const h = await startEdge({
      generateId: () => {
        throw new Error('identifier generator broke');
      },
    });
    const response = await h.request('/api/v1/notes/1', { headers: { origin: APP } });
    expect(response.status).toBe(500);
    expect(await errorOf(response)).toMatchObject({ code: 'INTERNAL_UNEXPECTED' });
    expect(response.headers.get('access-control-allow-origin')).toBe(APP);
    expect(response.headers.get('vary')).toBe('Origin');
    expect(
      h.sink.records.find((record) => record.message === 'api request pipeline failed'),
    ).toMatchObject({ level: 'error', status: 500 });
  });

  test('a listener refuses a rate-limited route without a limiter, or whose limiter has no rule for its bucket (D12)', () => {
    const base = {
      router: createRouter(edgeRoutes([])),
      logger: createLogger({ identity, sink: createMemorySink() }),
      provider: createFakeAuthenticationProvider({ credentials: {} }),
      authorizer: TEST_ROUTE_AUTHORIZER,
      actorResolver: createStubActorResolver(),
      database: UNUSED_DATABASE,
      settings: { bodyLimitBytes: 1024, requestTimeoutMs: 1000 },
    };
    expect(() => createRequestListener(base)).toThrow(/needs deps\.rateLimiter/);
    const other: RateLimiter = createRateLimiter({
      store: createMemoryRedisStore(),
      environment: 'development',
      rules: { 'other-bucket': { limit: 1, windowMs: 1000 } },
    });
    expect(() => createRequestListener({ ...base, rateLimiter: other })).toThrow(
      /route createNote counts against a bucket the rate limiter has no rule for/,
    );
    expect(() =>
      createRequestListener({
        ...base,
        settings: { ...base.settings, cors: { origins: ['*'] } as never },
        rateLimiter: createRateLimiter({
          store: createMemoryRedisStore(),
          environment: 'development',
          rules: { [BUCKET]: { limit: 1, windowMs: 1000 } },
        }),
      }),
    ).toThrow(/settings\.cors must come from parseCorsOrigins/);
  });
});
