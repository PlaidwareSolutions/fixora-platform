import { DENY_ALL_AUTHORIZER } from '@fixora/platform-auth';
import { createFakeAuthenticationProvider } from '@fixora/platform-auth/testing';
import type { Database } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';
import { createLogger, createMemorySink } from '@fixora/platform-observability';
import { afterEach, describe, expect, test } from 'vitest';

import {
  TEST_ROUTE_ACCESS,
  TEST_ROUTE_AUTHORIZER,
  createStubActorResolver,
} from '../test-support/access.js';
import { API_BODY_TOO_LARGE } from './errors.js';
import { type ApiRequest, createRouter, defineRoute } from './router.js';
import { type ApiServer, createApiServer } from './server.js';

/**
 * G-COM-002-7: the opt-in `beforeTransaction` step of an idempotent route. It asks a provider something
 * the handler then reads, so it runs before any transaction is open and only for a caller who may act.
 */
const identity = {
  service_name: 'fixora-api',
  service_version: 'test',
  environment: 'development',
} as const;
const open: ApiServer[] = [];
afterEach(async () => {
  await Promise.all(open.splice(0).map((server) => server.close(500)));
});

async function start(
  step: (request: ApiRequest) => Promise<void>,
  options: { readonly denied?: boolean } = {},
) {
  const seen: string[] = [];
  const database = {
    transaction: () => {
      seen.push('transaction');
      return Promise.reject(new Error('this test needs no answer of the handler'));
    },
  } as unknown as Database;
  const server = createApiServer({
    router: createRouter([
      defineRoute({
        method: 'POST',
        path: '/api/v1/things/:thingId',
        operationId: 'createThing',
        auth: 'authenticated',
        access: TEST_ROUTE_ACCESS,
        body: 'json',
        idempotency: 'required',
        beforeTransaction: async (request) => {
          seen.push(`asked ${String(request.params.thingId)}`);
          await step(request);
        },
        handle: () => Promise.resolve({ status: 202 as const, data: {} }),
      }),
    ]),
    logger: createLogger({ identity, sink: createMemorySink() }),
    provider: createFakeAuthenticationProvider({
      credentials: { 'token-1': { subject: 'user-1' } },
    }),
    authorizer: options.denied === true ? DENY_ALL_AUTHORIZER : TEST_ROUTE_AUTHORIZER,
    actorResolver: createStubActorResolver(),
    settings: { bodyLimitBytes: 1024, requestTimeoutMs: 150 },
    database,
  });
  const address = await server.listen(0, '127.0.0.1');
  open.push(server);
  const post = (headers: Record<string, string> = {}) =>
    fetch(`http://127.0.0.1:${String(address.port)}/api/v1/things/t-1`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: 'Bearer token-1',
        'idempotency-key': 'key-00000001',
        ...headers,
      },
      body: '{}',
    });
  return { seen, post };
}

describe('beforeTransaction (G-COM-002-7)', () => {
  test('runs once, before the transaction is opened', async () => {
    const h = await start(() => Promise.resolve());
    await h.post();
    expect(h.seen).toEqual(['asked t-1', 'transaction']);
  });

  test('its refusal answers the request and opens no transaction', async () => {
    const h = await start(() => Promise.reject(new AppError(API_BODY_TOO_LARGE)));
    expect((await h.post()).status).toBeGreaterThanOrEqual(400);
    expect(h.seen).toEqual(['asked t-1']);
  });

  test('it is held to the deadline of the request, and its signal says so', async () => {
    let aborted = false;
    const h = await start(
      (request) =>
        new Promise((resolve) => {
          request.signal?.addEventListener('abort', () => {
            aborted = true;
            resolve();
          });
        }),
    );
    expect((await h.post()).status).toBe(503);
    expect(aborted).toBe(true);
    expect(h.seen).toEqual(['asked t-1']);
  });

  test('a caller who is not signed in or may not act never reaches it', async () => {
    const h = await start(() => Promise.resolve());
    expect((await h.post({ authorization: 'Bearer nobody' })).status).toBe(401);
    expect(h.seen).toEqual([]);
    const denied = await start(() => Promise.resolve(), { denied: true });
    expect((await denied.post()).status).toBe(403);
    expect(denied.seen).toEqual([]);
  });

  test('it is refused on a route that is not idempotent, and must be a function', () => {
    const base = {
      method: 'POST' as const,
      path: '/api/v1/things',
      operationId: 'createThing',
      auth: 'authenticated' as const,
      access: TEST_ROUTE_ACCESS,
      body: 'json' as const,
      handle: () => Promise.resolve({ status: 204 as const }),
    };
    expect(() => defineRoute({ ...base, beforeTransaction: () => Promise.resolve() })).toThrow(
      /idempotent route/,
    );
    expect(() =>
      defineRoute({ ...base, idempotency: 'required', beforeTransaction: 'no' as never }),
    ).toThrow(/must be a function/);
  });
});
