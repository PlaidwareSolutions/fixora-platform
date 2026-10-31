import { request as httpRequest } from 'node:http';
import { createConnection } from 'node:net';

import { type AuthenticationProvider, DENY_ALL_AUTHORIZER } from '@fixora/platform-auth';
import {
  type FakeAuthenticationProvider,
  createFakeAuthenticationProvider,
} from '@fixora/platform-auth/testing';
import { AppError, defineError } from '@fixora/platform-errors';
import {
  type MemorySink,
  createLogger,
  createMemorySink,
  getContext,
} from '@fixora/platform-observability';
import type { JsonValue } from '@fixora/shared-types';
import { afterEach, describe, expect, test } from 'vitest';

import { UNSELECTED_PROVIDER } from './authentication.js';
import type { PipelineSettings } from './pipeline.js';
import { type RouteDefinition, createRouter, defineRoute } from './router.js';
import { type ApiServer, createApiServer } from './server.js';

/**
 * The pipeline end to end over `node:http` (FIX-API-001, decision D9): an in-process server on an
 * ephemeral port, real requests, the FIX-PLAT-004 test provider, a memory sink for the log line.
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
    path: '/api/v1/slow',
    operationId: 'slow',
    auth: 'anonymous',
    handle: () =>
      new Promise((resolve) => {
        setTimeout(() => {
          resolve({ data: 'late' });
        }, 300);
      }),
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
    authorizer: DENY_ALL_AUTHORIZER,
    settings: { bodyLimitBytes: 1024, requestTimeoutMs: 2000, ...options.settings },
    generateId: sequence(),
  });
  const address = await server.listen(0);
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

function chunkedPost(
  port: number,
  path: string,
  chunks: readonly string[],
  headers: Record<string, string>,
): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const request = httpRequest(
      {
        host: '127.0.0.1',
        port,
        path,
        method: 'POST',
        headers: { ...headers, 'content-type': 'application/json', 'transfer-encoding': 'chunked' },
      },
      (response) => {
        let body = '';
        response.setEncoding('utf8');
        response.on('data', (chunk: string) => {
          body += chunk;
        });
        response.on('end', () => {
          resolve({ status: response.statusCode ?? 0, body });
        });
      },
    );
    request.on('error', reject);
    let index = 0;
    const writeNext = (): void => {
      const chunk = chunks[index];
      index += 1;
      if (chunk === undefined) {
        request.end();
        return;
      }
      request.write(chunk, writeNext);
    };
    writeNext();
  });
}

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

  test('accepts uuid identifiers lower-cased, replaces a non-uuid one and logs the replacement by name only', async () => {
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
      replaced: ['correlation_id'],
      request_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    });
    expect(JSON.stringify(h.sink.records)).not.toContain('trace-abc');
  });

  test('answers an unknown path with API_ROUTE_NOT_FOUND and a wrong method with API_METHOD_NOT_ALLOWED, identifiers echoed, logging the bounded path only when nothing matched', async () => {
    const h = await start();
    const missing = await fetch(`${h.base}/api/v1/nope/${'x'.repeat(200)}`);
    expect(missing.status).toBe(404);
    expect(missing.headers.get('x-request-id')).toMatch(UUID);
    expect(await json(missing)).toEqual({
      error: {
        code: 'API_ROUTE_NOT_FOUND',
        message: 'No resource exists at this path.',
        retryable: false,
      },
      meta: {
        request_id: missing.headers.get('x-request-id'),
        correlation_id: missing.headers.get('x-correlation-id'),
      },
    });
    const wrong = await fetch(`${h.base}/api/v1/things/1`, { method: 'PATCH' });
    expect(wrong.status).toBe(400);
    expect(await json(wrong)).toMatchObject({
      error: {
        code: 'API_METHOD_NOT_ALLOWED',
        retryable: false,
        details: { allowed: ['GET', 'DELETE'] },
      },
    });
    const head = await fetch(`${h.base}/api/v1/things/1`, { method: 'HEAD' });
    expect(head.status).toBe(400);
    expect(head.headers.get('x-request-id')).toMatch(UUID);
    const [notFound, notAllowed] = h.requestLines();
    expect(notFound).toMatchObject({
      level: 'info',
      status: 404,
      error_code: 'API_ROUTE_NOT_FOUND',
      method: 'GET',
    });
    expect((notFound?.path as string).length).toBe(128);
    expect(notFound?.operation_id).toBeUndefined();
    expect(notAllowed).toMatchObject({
      level: 'info',
      status: 400,
      error_code: 'API_METHOD_NOT_ALLOWED',
      method: 'PATCH',
      path: '/api/v1/things/1',
    });
    expect(notAllowed?.operation_id).toBeUndefined(); // no one route owns a path that several routes share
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
      auth_subject: 'user-1',
    });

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

  test('reads a JSON body under the limit and refuses the wrong media type, an empty, malformed or oversized body, declared or streamed; a route without a body ignores one', async () => {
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

    const streamed = await chunkedPost(
      h.port,
      '/api/v1/things',
      [`{"pad":"${'y'.repeat(600)}`, 'y'.repeat(600), '"}'],
      { authorization: 'Bearer valid-token' },
    );
    expect(streamed.status).toBe(400);
    expect(JSON.parse(streamed.body)).toMatchObject({
      error: { code: 'API_BODY_TOO_LARGE', details: { limit_bytes: 1024 } },
    });

    const ok = await post({ 'content-type': 'application/json; charset=UTF-8' }, '{"name":"ok"}');
    expect(ok.status).toBe(201);
    const ignored = await post(
      { 'content-type': 'application/json' },
      '{"ignored":true}',
      '/api/v1/ping',
    );
    expect(await json(ignored)).toMatchObject({ data: { body: 'ignored' } });
    expect(h.requestLines().every((line) => line.operation_id !== undefined)).toBe(true);
    expect(JSON.stringify(h.sink.records)).not.toContain('yyyy');
  });

  test('translates any thrown value into the standard envelope: an AppError with its details, a TypeError, a string and an unserialisable result as INTERNAL_UNEXPECTED without their internals', async () => {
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
    for (const path of ['/api/v1/crash', '/api/v1/odd', '/api/v1/unserialisable']) {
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
    await new Promise((resolve) => setTimeout(resolve, 350)); // the handler's late result settles here
    expect(h.requestLines()).toHaveLength(1);
    expect(h.requestLines()[0]).toMatchObject({
      level: 'warn',
      status: 503,
      error_code: 'API_REQUEST_TIMEOUT',
      operation_id: 'slow',
    });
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
      auth_subject: 'user-1',
    });
  });

  test('refuses a request the parser cannot read with the protocol 400 and logs the parser code only', async () => {
    const h = await start();
    const answer = await new Promise<string>((resolve, reject) => {
      let data = '';
      const socket = createConnection({ host: '127.0.0.1', port: h.port }, () => {
        socket.write('GARBAGE\r\n\r\n');
      });
      socket.setEncoding('utf8');
      socket.on('data', (chunk: string) => {
        data += chunk;
      });
      socket.on('close', () => {
        resolve(data);
      });
      socket.on('error', reject);
    });
    expect(answer.startsWith('HTTP/1.1 400 Bad Request')).toBe(true);
    const refused = h.sink.records.find(
      (record) => record.message === 'malformed http request refused',
    );
    expect(refused).toMatchObject({ level: 'warn' });
    expect(refused?.reason).toMatch(/^HPE_/);
    expect(JSON.stringify(h.sink.records)).not.toContain('GARBAGE');
    expect(h.requestLines()).toHaveLength(0);
  });

  test('listens once, finishes an in-flight request on close, then refuses connections; a second close is a no-op', async () => {
    const h = await start();
    await expect(h.server.listen(0)).rejects.toThrow(TypeError);
    expect(h.server.listening).toBe(true);
    const inFlight = fetch(`${h.base}/api/v1/slow`);
    await new Promise((resolve) => setTimeout(resolve, 30));
    await h.server.close(1500);
    expect(h.server.listening).toBe(false);
    const response = await inFlight;
    expect(response.status).toBe(200);
    expect(await json(response)).toMatchObject({ data: 'late' });
    await h.server.close(10);
    await expect(fetch(`${h.base}/api/v1/things/1`)).rejects.toThrow();
  });
});
