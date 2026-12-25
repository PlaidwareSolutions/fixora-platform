import { DENY_ALL_AUTHORIZER } from '@fixora/platform-auth';
import { createFakeAuthenticationProvider } from '@fixora/platform-auth/testing';
import { createLogger, createMemorySink } from '@fixora/platform-observability';
import { afterEach, describe, expect, test } from 'vitest';

import { createRouter, defineRoute } from './router.js';
import { type ApiServer, createApiServer } from './server.js';

/** A versioned command end to end over `node:http` (FIX-API-004, decision D4). */
const identity = {
  service_name: 'fixora-api',
  service_version: 'test',
  environment: 'development',
} as const;
const open: ApiServer[] = [];
afterEach(async () => {
  await Promise.all(open.splice(0).map((server) => server.close(500)));
});

async function start() {
  const seen: (number | undefined)[] = [];
  const server = createApiServer({
    router: createRouter([
      defineRoute({
        method: 'PATCH',
        path: '/api/v1/things/:id',
        operationId: 'renameThing',
        auth: 'anonymous',
        body: 'json',
        concurrency: 'expected-version',
        handle: (request) => {
          seen.push(request.expectedVersion);
          return Promise.resolve({ data: { version: (request.expectedVersion ?? 0) + 1 } });
        },
      }),
    ]),
    logger: createLogger({ identity, sink: createMemorySink() }),
    provider: createFakeAuthenticationProvider({ credentials: {} }),
    authorizer: DENY_ALL_AUTHORIZER,
    settings: { bodyLimitBytes: 1024, requestTimeoutMs: 2000 },
  });
  const address = await server.listen(0, '127.0.0.1');
  open.push(server);
  const patch = (body: unknown) =>
    fetch(`http://127.0.0.1:${String(address.port)}/api/v1/things/t1`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  return { patch, seen };
}

const code = async (response: Response): Promise<unknown> =>
  ((await response.json()) as { error: { code: string } }).error.code;

describe('versioned commands', () => {
  test('the expected version reaches the handler as request.expectedVersion', async () => {
    const h = await start();
    const answer = await h.patch({ name: 'x', expected_version: 7 });
    expect(answer.status).toBe(200);
    expect(await answer.json()).toMatchObject({ data: { version: 8 } });
    expect(h.seen).toEqual([7]);
  });

  test('a missing expected_version is EXPECTED_VERSION_REQUIRED and an ill-formed one EXPECTED_VERSION_INVALID, before the handler', async () => {
    const h = await start();
    for (const body of [{ name: 'x' }, { expected_version: null }, ['not', 'an', 'object']]) {
      const answer = await h.patch(body);
      expect(answer.status).toBe(400);
      expect(await code(answer)).toBe('EXPECTED_VERSION_REQUIRED');
    }
    for (const value of [0, -2, 1.5, '3', true]) {
      const answer = await h.patch({ expected_version: value });
      expect(await code(answer)).toBe('EXPECTED_VERSION_INVALID');
    }
    expect(h.seen).toEqual([]);
  });
});
