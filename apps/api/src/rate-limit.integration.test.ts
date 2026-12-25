import { createHash, randomUUID } from 'node:crypto';

import { createFakeAuthenticationProvider } from '@fixora/platform-auth/testing';
import { SecretValue } from '@fixora/platform-config';
import { createLogger, createMemorySink } from '@fixora/platform-observability';
import { type RedisStore, createRedisStore, redisKey, redisSection } from '@fixora/platform-queues';
import { createRateLimiter } from '@fixora/platform-security';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  TEST_ROUTE_ACCESS,
  TEST_ROUTE_AUTHORIZER,
  createStubActorResolver,
} from './test-support/access.js';
import { parseCorsOrigins } from './http/cors.js';
import { createRouter, defineRoute } from './http/router.js';
import { type ApiServer, createApiServer } from './http/server.js';

/**
 * The API's rate-limit step against the Redis named by `REDIS_URL` (FIX-SEC-002, decisions D10 to
 * D13): two API listeners, each with its own connection and limiter, stand in for two replicas and
 * count one caller together. Fails closed without the variable or the server; nothing is skipped.
 * Counters live under this run's own bucket and are deleted afterwards; nothing is flushed.
 */
const UNSET =
  'REDIS_URL must name a Redis server (redis://...); the fixora-api rate-limit suite fails closed without it';

function redisUrl(): string {
  const raw = process.env.REDIS_URL;
  if (raw === undefined || raw === '') throw new Error(UNSET);
  const outcome = redisSection.fields.REDIS_URL.spec.parse(raw);
  if (!outcome.ok) throw new Error(`REDIS_URL ${outcome.reason}; ${UNSET}`);
  return outcome.value;
}

const identity = {
  service_name: 'fixora-api',
  service_version: 'test',
  environment: 'development',
} as const;
const BUCKET = `api-sec002-${randomUUID().slice(0, 8)}`;
const APP = 'https://app.fixora.invalid';
const LIMIT = 5;

/** The key the limiter writes for the one caller, computed independently of it. */
const CALLER_KEY = redisKey('development', {
  purpose: 'rate-limit',
  entity: BUCKET,
  id: createHash('sha256').update('fake\0user-1').digest('hex'),
});

describe('fixora-api rate limit against a real Redis (two replicas)', () => {
  const stores: RedisStore[] = [];
  const servers: ApiServer[] = [];
  const bases: string[] = [];
  let handled = 0;

  beforeAll(async () => {
    const logger = createLogger({ identity, sink: createMemorySink() });
    for (let replica = 0; replica < 2; replica += 1) {
      const store = createRedisStore({
        config: { REDIS_URL: new SecretValue(redisUrl()) },
        logger,
      });
      stores.push(store);
      await store.ping(); // unreachable server: rejects here, explicitly
      const server = createApiServer({
        router: createRouter([
          defineRoute({
            method: 'POST',
            path: '/api/v1/notes',
            operationId: 'createNote',
            auth: 'authenticated',
            access: TEST_ROUTE_ACCESS,
            rateLimit: { bucket: BUCKET },
            handle: () => {
              handled += 1;
              return Promise.resolve({ status: 201, data: { replica } });
            },
          }),
        ]),
        logger,
        provider: createFakeAuthenticationProvider({
          credentials: { 'token-1': { subject: 'user-1' } },
        }),
        authorizer: TEST_ROUTE_AUTHORIZER,
        actorResolver: createStubActorResolver(),
        rateLimiter: createRateLimiter({
          store,
          environment: 'development',
          rules: { [BUCKET]: { limit: LIMIT, windowMs: 30_000 } },
        }),
        settings: {
          bodyLimitBytes: 1024,
          requestTimeoutMs: 5000,
          cors: parseCorsOrigins(APP, 'development'),
        },
      });
      const address = await server.listen(0, '127.0.0.1');
      servers.push(server);
      bases.push(`http://127.0.0.1:${String(address.port)}`);
    }
  });

  afterAll(async () => {
    try {
      await Promise.all(servers.map((server) => server.close(500)));
      await stores[0]?.delete(CALLER_KEY);
    } finally {
      for (const store of stores) await store.close();
    }
  });

  test('requests spread over both replicas share one window: the limit holds in total, the rest are 429 with Retry-After, and no handler runs past the limit', async () => {
    const responses = await Promise.all(
      Array.from({ length: 2 * LIMIT }, (_, i) =>
        fetch(`${bases[i % 2] ?? ''}/api/v1/notes`, {
          method: 'POST',
          headers: { origin: APP, authorization: 'Bearer token-1' },
        }),
      ),
    );
    const statuses = responses.map((response) => response.status);
    expect(statuses.filter((status) => status === 201)).toHaveLength(LIMIT);
    const limited = responses.filter((response) => response.status === 429);
    expect(limited).toHaveLength(LIMIT);
    for (const response of limited) {
      const seconds = Number(response.headers.get('retry-after'));
      expect(Number.isInteger(seconds) && seconds >= 1 && seconds <= 30).toBe(true);
      expect(response.headers.get('access-control-allow-origin')).toBe(APP);
      expect(await response.json()).toMatchObject({ error: { code: 'RATE_LIMITED' } });
    }
    expect(handled).toBe(LIMIT);
    expect(await stores[0]?.get(CALLER_KEY)).toBe(String(2 * LIMIT));
  });
});
