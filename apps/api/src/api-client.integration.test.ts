import { createApiClient, isUuid, runCommand } from '@fixora/api-client';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  type IdentityApi,
  SELF_SERVICE_KEYS,
  activeUser,
  rowCounts,
  selfGrants,
  startIdentityApi,
} from './test-support/identity-api.js';

/**
 * FIX-HO-001 AC-02 and AC-09 through the generated client against the real pipeline and PostgreSQL
 * (the FIX-ID-002 test composition: fake provider, switchable authoriser). Review findings J and K:
 * before this suite both were proven only with a scripted `fetch`.
 */
describe('FIX-HO-001 @fixora/api-client against the API', () => {
  let api: IdentityApi | undefined;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };
  beforeAll(async () => {
    api = await startIdentityApi();
  });
  afterAll(async () => {
    await api?.close();
  });

  const IDENTITY = { app: 'homeowner-web', version: 'test', buildId: 'test' };

  test('AC-02: the correlation id the client sends is echoed by the API, with a fresh request id', async () => {
    const user = await activeUser(a());
    a().authorizer.allow(selfGrants(user.principal, user.userId, SELF_SERVICE_KEYS));
    const echoed: (string | null)[] = [];
    const client = createApiClient({
      baseUrl: a().base,
      client: IDENTITY,
      credential: () => user.principal.token,
      fetch: async (url, init) => {
        const response = await fetch(url, init);
        echoed.push(response.headers.get('x-correlation-id'));
        return response;
      },
    });
    const correlationId = crypto.randomUUID();
    const result = await client.call('getCurrentUserContext', { correlationId });
    expect(result.ok).toBe(true);
    expect(echoed).toEqual([correlationId]);
    expect(result.ok && result.correlationId).toBe(correlationId);
    expect(result.ok && isUuid(result.requestId)).toBe(true);
  });

  test('AC-09: a household creation timed out after the server committed is retried with the same key and yields one household', async () => {
    const user = await activeUser(a());
    a().authorizer.allow(selfGrants(user.principal, user.userId, SELF_SERVICE_KEYS));
    const keys: string[] = [];
    let attempts = 0;
    const client = createApiClient({
      baseUrl: a().base,
      client: IDENTITY,
      credential: () => user.principal.token,
      timeoutMs: 1_000,
      // the first answer is withheld until the client's deadline aborts it: the server has
      // committed, the client sees a timeout
      fetch: async (url, init) => {
        attempts += 1;
        keys.push(new Headers(init?.headers).get('idempotency-key') ?? '');
        const { signal, ...rest } = init ?? {};
        const response = await fetch(url, rest);
        if (attempts === 1) {
          await new Promise<never>((_resolve, reject) => {
            signal?.addEventListener('abort', () => {
              reject(new Error('aborted by the client deadline'));
            });
          });
        }
        return response;
      },
    });
    const before = await rowCounts(a().admin);
    const outcome = await runCommand(
      (intent) =>
        client.call('createHousehold', {
          idempotencyKey: intent.idempotencyKey,
          correlationId: intent.correlationId,
        }),
      { sleep: () => Promise.resolve() },
    );
    expect(outcome.ok && outcome.replayed).toBe(true);
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBe(keys[1]);
    const context = await client.call('getCurrentUserContext', {});
    expect(context.ok && context.data.households).toHaveLength(1);
    const after = await rowCounts(a().admin);
    expect(after.idempotency - before.idempotency).toBe(1);
  });
});
