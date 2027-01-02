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
import { AFTER_REFUSAL_MS } from './pipeline.js';
import { createRouter, defineRoute } from './router.js';
import { type ApiServer, createApiServer } from './server.js';

/** G-COM-005-10: the opt-in `afterRefusal` step, for what must outlive a refused request. */
const identity = {
  service_name: 'fixora-api',
  service_version: 'test',
  environment: 'development',
} as const;
const open: ApiServer[] = [];
afterEach(async () => {
  await Promise.all(open.splice(0).map((server) => server.close(500)));
});

interface Options {
  readonly transactional: boolean;
  readonly work: () => Promise<void>;
  readonly step?: () => Promise<void>;
  readonly requestTimeoutMs?: number;
}

async function start({ transactional, work, step, requestTimeoutMs = 150 }: Options) {
  const seen: string[] = [];
  const handled = async () => {
    await work();
    return { status: 200 as const, data: {} };
  };
  const database = {
    // what matters here is when it ends: the handler itself is not reached without a real one
    transaction: async () => {
      seen.push('transaction');
      try {
        await work();
      } finally {
        seen.push('rolled back');
      }
      throw new Error('unreachable');
    },
  } as unknown as Database;
  const sink = createMemorySink();
  const server = createApiServer({
    router: createRouter([
      defineRoute({
        method: 'POST',
        path: '/api/v1/things/:thingId',
        operationId: 'createThing',
        auth: 'authenticated',
        access: TEST_ROUTE_ACCESS,
        body: 'json',
        errors: [API_BODY_TOO_LARGE],
        ...(transactional ? { idempotency: 'required' as const } : {}),
        afterRefusal: async (request, failure) => {
          seen.push(
            `after ${String(request.params.thingId)} ${(failure as AppError).code}${
              request.transaction === undefined ? '' : ' in a transaction'
            }`,
          );
          await step?.();
        },
        handle: handled,
      }),
    ]),
    logger: createLogger({ identity, sink }),
    provider: createFakeAuthenticationProvider({
      credentials: { 'token-1': { subject: 'user-1' } },
    }),
    authorizer: TEST_ROUTE_AUTHORIZER,
    actorResolver: createStubActorResolver(),
    settings: { bodyLimitBytes: 1024, requestTimeoutMs },
    database,
  });
  const address = await server.listen(0, '127.0.0.1');
  open.push(server);
  const response = await fetch(`http://127.0.0.1:${String(address.port)}/api/v1/things/t-1`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: 'Bearer token-1',
      ...(transactional ? { 'idempotency-key': 'key-00000001' } : {}),
    },
    body: '{}',
  });
  const { error } = (await response.json()) as { readonly error?: { readonly code: string } };
  return {
    seen,
    code: error?.code,
    status: response.status,
    log: () => JSON.stringify(sink.records),
  };
}

const refuse = () => Promise.reject(new AppError(API_BODY_TOO_LARGE));
const REFUSED = `after t-1 ${API_BODY_TOO_LARGE.code}`;

describe('afterRefusal (G-COM-005-10)', () => {
  test('runs once, when the transaction of the refused work has ended, and holds none', async () => {
    const h = await start({ transactional: true, work: refuse });
    expect(h.seen).toEqual(['transaction', 'rolled back', REFUSED]);
    expect(h.code).toBe(API_BODY_TOO_LARGE.code);
  });

  test('runs for a route without a request transaction too, and never after a success', async () => {
    const refused = await start({ transactional: false, work: refuse });
    expect([refused.seen, refused.code]).toEqual([[REFUSED], API_BODY_TOO_LARGE.code]);
    const worked = await start({ transactional: false, work: () => Promise.resolve() });
    expect([worked.seen, worked.status]).toEqual([[], 200]);
  });

  test('its own failure is logged, and the answer is still the refusal', async () => {
    for (const transactional of [true, false]) {
      const h = await start({
        transactional,
        work: refuse,
        step: () => Promise.reject(new Error('the database is gone')),
      });
      expect(h.code).toBe(API_BODY_TOO_LARGE.code);
      expect(h.log()).toContain('api after-refusal step failed');
    }
  });

  test('a step that never ends keeps nobody from the refusal: it is given up within its own limit', async () => {
    for (const transactional of [true, false]) {
      const never = {
        transactional,
        work: refuse,
        step: () => new Promise<never>(() => undefined),
      };
      // the deadline is near: the refusal is still answered before it
      const near = await start({ ...never, requestTimeoutMs: 1_000 });
      expect([near.status, near.code]).toEqual([400, API_BODY_TOO_LARGE.code]);
      expect(near.log()).toContain('api after-refusal step failed');
      // it is far away: two seconds
      const from = performance.now();
      const far = await start({ ...never, requestTimeoutMs: 20_000 });
      expect([far.status, far.code]).toEqual([400, API_BODY_TOO_LARGE.code]);
      expect(performance.now() - from).toBeLessThan(AFTER_REFUSAL_MS + 2_000);
    }
  }, 15_000);

  test('a refusal that comes after the deadline has it as well', async () => {
    const h = await start({
      transactional: true,
      work: () => new Promise((_, reject) => setTimeout(() => void refuse().catch(reject), 300)),
    });
    expect(h.status).toBe(503);
    await expect.poll(() => h.seen).toEqual(['transaction', 'rolled back', REFUSED]);
  });

  test('a route that only reads, or has no signed-in caller, cannot have it; it must be a function', () => {
    const base = {
      path: '/api/v1/things',
      operationId: 'createThing',
      auth: 'authenticated' as const,
      access: TEST_ROUTE_ACCESS,
      handle: () => Promise.resolve({ status: 204 as const }),
    };
    const afterRefusal = () => Promise.resolve();
    expect(() => defineRoute({ ...base, method: 'GET', afterRefusal })).toThrow(
      /changes something/,
    );
    expect(() =>
      defineRoute({
        ...base,
        method: 'POST',
        body: 'json',
        auth: 'anonymous',
        access: undefined,
        afterRefusal,
      } as never),
    ).toThrow(/changes something/);
    expect(() =>
      defineRoute({ ...base, method: 'POST', body: 'json', afterRefusal: 'no' as never }),
    ).toThrow(/must be a function/);
  });
});
