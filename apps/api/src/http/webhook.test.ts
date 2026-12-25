import { DENY_ALL_AUTHORIZER } from '@fixora/platform-auth';
import type {
  Database,
  QueryParam,
  QueryResult,
  QueryRow,
  Transaction,
} from '@fixora/platform-database';
import { type MemorySink, createLogger, createMemorySink } from '@fixora/platform-observability';
import {
  TEST_SIGNATURE_HEADER,
  createTestWebhookVerifier,
  signTestWebhook,
} from '@fixora/platform-webhooks/testing';
import { afterEach, describe, expect, test } from 'vitest';

import { UNSELECTED_PROVIDER } from './authentication.js';
import { createRequestListener } from './pipeline.js';
import {
  type ApiRequest,
  type RouteHandler,
  type RouteInput,
  createRouter,
  defineRoute,
} from './router.js';
import { type ApiServer, createApiServer } from './server.js';

/**
 * Webhook routes end to end over `node:http` (FIX-API-005, decisions D3 to D8) with an in-memory
 * stand-in for the receipt table; the real-database behaviour, concurrency included, is the
 * integration suite's.
 */
function fakeDatabase() {
  const rows = new Map<string, string>();
  let transactions = 0;
  const database = {
    async transaction<T>(fn: (tx: Transaction) => Promise<T>): Promise<T> {
      transactions += 1;
      const pending = new Map(rows);
      const tx: Transaction = {
        query<Row extends QueryRow = QueryRow>(sql: string, params: readonly QueryParam[] = []) {
          const [operation, key, hash] = params as string[];
          const id = `${operation ?? ''}|${key ?? ''}`;
          let out: Record<string, unknown>[] = [];
          let count = 0;
          if (sql.startsWith('INSERT')) {
            if (!pending.has(id)) {
              pending.set(id, hash ?? '');
              count = 1;
            }
          } else if (sql.startsWith('SELECT request_hash')) {
            const hash = pending.get(id);
            out = hash === undefined ? [] : [{ request_hash: hash }];
            count = out.length;
          } else if (sql.includes('pg_try_advisory_xact_lock')) {
            out = [{ locked: true }];
            count = 1;
          } else if (sql.startsWith('DELETE')) {
            count = pending.delete(id) ? 1 : 0;
          }
          return Promise.resolve({ rows: out, rowCount: count } as unknown as QueryResult<Row>);
        },
      };
      const value = await fn(tx); // a throw discards `pending`: the rollback
      rows.clear();
      for (const [key, hash] of pending) rows.set(key, hash);
      return value;
    },
  } as unknown as Database;
  return { database, rows, transactions: () => transactions };
}

const identity = {
  service_name: 'fixora-api',
  service_version: 'test',
  environment: 'development',
} as const;
const SECRET = 'webhook-test-secret';
const open: ApiServer[] = [];
afterEach(async () => {
  await Promise.all(open.splice(0).map((server) => server.close(500)));
});

const webhookRoute = (handle: RouteHandler, overrides: Partial<RouteInput> = {}) =>
  defineRoute({
    method: 'POST',
    path: '/webhooks/payments/acme',
    operationId: 'receiveAcmePaymentsWebhook',
    auth: 'signature',
    body: 'raw',
    webhook: {
      namespace: 'payments',
      provider: 'acme',
      verifier: createTestWebhookVerifier({ secret: SECRET }),
    },
    handle,
    ...overrides,
  });

async function start(handler?: (request: ApiRequest) => Promise<void>) {
  const sink: MemorySink = createMemorySink();
  const store = fakeDatabase();
  const seen: ApiRequest[] = [];
  const router = createRouter([
    webhookRoute(async (request) => {
      seen.push(request);
      await handler?.(request);
      return {
        status: 202,
        data: { event_id: request.webhook?.eventId ?? null, duplicate: false },
      };
    }),
  ]);
  const server = createApiServer({
    router,
    logger: createLogger({ identity, sink }),
    provider: UNSELECTED_PROVIDER,
    authorizer: DENY_ALL_AUTHORIZER,
    settings: { bodyLimitBytes: 1024, requestTimeoutMs: 2000 },
    database: store.database,
  });
  const address = await server.listen(0, '127.0.0.1');
  open.push(server);
  const post = (body: string, headers: Record<string, string> = {}) =>
    fetch(`http://127.0.0.1:${String(address.port)}/webhooks/payments/acme`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        [TEST_SIGNATURE_HEADER]: signTestWebhook(SECRET, body),
        ...headers,
      },
      body,
    });
  const lines = () => sink.records.filter((record) => record.message === 'api request');
  return { post, seen, store, sink, lines };
}

const event = (id: string, extra: Record<string, unknown> = {}) =>
  JSON.stringify({ id, type: 'payment.captured', data: { amount_minor: 100, ...extra } });

describe('webhook route declarations (D3)', () => {
  const ok = (): Promise<{ status: 204 }> => Promise.resolve({ status: 204 });

  test('a signature route is a POST with a raw body at exactly its namespace and provider path', () => {
    const route = webhookRoute(ok);
    expect(route.auth).toBe('signature');
    expect(route.webhook?.source).toBe('payments.acme');
    const refused: Partial<RouteInput>[] = [
      { method: 'PUT' },
      { body: 'json' },
      { body: 'none' },
      { path: '/webhooks/payments/other' },
      { path: '/webhooks/payments/:provider' },
      { webhook: undefined } as unknown as Partial<RouteInput>,
      { webhook: { namespace: 'payments', provider: 'acme', verifier: {} as never } },
      {
        webhook: {
          namespace: 'billing' as never,
          provider: 'acme',
          verifier: createTestWebhookVerifier({ secret: 'x' }),
        },
      },
      { idempotency: 'required' },
    ];
    for (const overrides of refused)
      expect(() => webhookRoute(ok, overrides), JSON.stringify(overrides)).toThrow(TypeError);
  });

  test('every route under /webhooks is a signature route, and raw bodies and webhook options are for them only', () => {
    const plain = { method: 'POST', operationId: 'x', auth: 'anonymous', handle: ok } as const;
    expect(() => defineRoute({ ...plain, path: '/webhooks/payments/acme' })).toThrow(/signature/);
    expect(() => defineRoute({ ...plain, path: '/api/v1/things', body: 'raw' })).toThrow(/raw/);
    expect(() =>
      defineRoute({
        ...plain,
        path: '/api/v1/things',
        webhook: {
          namespace: 'payments',
          provider: 'acme',
          verifier: createTestWebhookVerifier({ secret: 'x' }),
        },
      }),
    ).toThrow(/webhook/);
  });

  test('createRouter applies the same rules to a route that did not come from defineRoute', () => {
    const anonymous = defineRoute({
      method: 'POST',
      path: '/api/v1/things',
      operationId: 'x',
      auth: 'anonymous',
      handle: ok,
    });
    const webhook = webhookRoute(ok);
    for (const forged of [
      { ...anonymous, path: '/webhooks/payments/acme' },
      { ...webhook, body: 'none' },
      { ...webhook, method: 'PUT' },
      { ...webhook, webhook: { ...webhook.webhook, source: 'payments.other' } },
      {
        ...webhook,
        webhook: { namespace: 'payments', provider: 'acme', verifier: webhook.webhook?.verifier },
      },
    ])
      expect(() => createRouter([forged as never]), JSON.stringify(Object.keys(forged))).toThrow(
        TypeError,
      );
  });

  test('a router with a webhook route needs the pipeline database', () => {
    expect(() =>
      createRequestListener({
        router: createRouter([webhookRoute(ok)]),
        logger: createLogger({ identity, sink: createMemorySink() }),
        provider: UNSELECTED_PROVIDER,
        authorizer: DENY_ALL_AUTHORIZER,
        settings: { bodyLimitBytes: 1024, requestTimeoutMs: 1000 },
      }),
    ).toThrow(/database/);
  });
});

describe('webhook deliveries (AC-01)', () => {
  test('a verified delivery reaches the handler once, normalised, in the receipt transaction, as anonymous', async () => {
    const h = await start();
    const response = await h.post(event('evt_1'), { authorization: 'Basic cHJvdmlkZXI6c2VjcmV0' });
    expect(response.status).toBe(202);
    expect(await response.json()).toMatchObject({ data: { event_id: 'evt_1', duplicate: false } });
    expect(h.seen).toHaveLength(1);
    expect(h.seen[0]?.webhook).toEqual({
      eventId: 'evt_1',
      eventType: 'payment.captured',
      payload: { amount_minor: 100 },
    });
    expect(h.seen[0]?.transaction).toBeDefined();
    expect(h.seen[0]?.principal.kind).toBe('anonymous'); // the provider's Authorization header is not a Fixora credential
    expect(h.seen[0]?.body).toBeUndefined();
    expect([...h.store.rows.keys()]).toEqual(['webhook:payments.acme|evt_1']);
    expect(h.lines().map((line) => line.webhook)).toEqual(['accepted']);
  });

  test('a missing, wrong or other-secret signature, or a tampered body, is 401 and records and runs nothing', async () => {
    const h = await start();
    const body = event('evt_2');
    for (const headers of [
      { [TEST_SIGNATURE_HEADER]: '' },
      { [TEST_SIGNATURE_HEADER]: 'f'.repeat(64) },
      { [TEST_SIGNATURE_HEADER]: signTestWebhook('other-secret', body) },
      { [TEST_SIGNATURE_HEADER]: signTestWebhook(SECRET, `${body} `) },
    ]) {
      const response = await h.post(body, headers);
      expect(response.status).toBe(401);
      expect(await response.json()).toMatchObject({
        error: { code: 'WEBHOOK_SIGNATURE_INVALID', retryable: false },
      });
    }
    expect(h.seen).toEqual([]);
    expect(h.store.transactions()).toBe(0);
    const logged = JSON.stringify(h.sink.records);
    expect(logged).not.toContain(signTestWebhook('other-secret', body));
    expect(logged).not.toContain('payment.captured');
  });

  test('a verified body without a usable event id is 400 WEBHOOK_PAYLOAD_INVALID; any media type reaches the verifier', async () => {
    const h = await start();
    const noId = await h.post(JSON.stringify({ type: 'payment.captured' }));
    expect(await noId.json()).toMatchObject({ error: { code: 'WEBHOOK_PAYLOAD_INVALID' } });
    const form = await h.post('a=1&b=2', { 'content-type': 'application/x-www-form-urlencoded' });
    expect(form.status).toBe(400);
    expect(await form.json()).toMatchObject({ error: { code: 'WEBHOOK_PAYLOAD_INVALID' } }); // not API_UNSUPPORTED_MEDIA_TYPE
    expect(h.seen).toEqual([]);
  });

  test('a repeated delivery is 202 duplicate without running the handler; a re-signed changed body is logged as such', async () => {
    const h = await start();
    await h.post(event('evt_3'));
    const again = await h.post(event('evt_3'));
    expect(again.status).toBe(202);
    expect(await again.json()).toMatchObject({ data: { event_id: 'evt_3', duplicate: true } });
    const changed = await h.post(event('evt_3', { amount_minor: 999 }));
    expect(await changed.json()).toMatchObject({ data: { duplicate: true } });
    expect(h.seen).toHaveLength(1);
    expect(h.lines().map((line) => line.webhook)).toEqual([
      'accepted',
      'duplicate',
      'duplicate-differs',
    ]);
  });

  test('a failing handler is a 500 the provider retries; the receipt is rolled back so the retry applies', async () => {
    let fail = true;
    const h = await start(() => {
      if (fail) {
        fail = false;
        return Promise.reject(new Error('domain failed'));
      }
      return Promise.resolve();
    });
    expect((await h.post(event('evt_4'))).status).toBe(500);
    expect(h.store.rows.size).toBe(0);
    const retry = await h.post(event('evt_4'));
    expect(retry.status).toBe(202);
    expect(await retry.json()).toMatchObject({ data: { duplicate: false } });
    expect(h.seen).toHaveLength(2);
  });

  test('a body over the limit is refused before verification', async () => {
    const h = await start();
    const response = await h.post(event('evt_5', { pad: 'x'.repeat(2000) }));
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: { code: 'API_BODY_TOO_LARGE' } });
    expect(h.seen).toEqual([]);
  });
});

describe('webhook after-commit steps (FIX-COM-006 final check m5)', () => {
  async function serve(hook: () => Promise<void>) {
    const store = fakeDatabase();
    const server = createApiServer({
      router: createRouter([
        webhookRoute((request) => {
          request.afterCommit?.(hook);
          return Promise.resolve({ status: 202, data: { event_id: 'x', duplicate: false } });
        }),
      ]),
      logger: createLogger({ identity, sink: createMemorySink() }),
      provider: UNSELECTED_PROVIDER,
      authorizer: DENY_ALL_AUTHORIZER,
      settings: { bodyLimitBytes: 1024, requestTimeoutMs: 2000 },
      database: store.database,
    });
    const address = await server.listen(0, '127.0.0.1');
    const post = (body: string) =>
      fetch(`http://127.0.0.1:${String(address.port)}/webhooks/payments/acme`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          [TEST_SIGNATURE_HEADER]: signTestWebhook(SECRET, body),
        },
        body,
      });
    return { server, post };
  }

  test('a graceful shutdown waits for a running step', async () => {
    let finished = false;
    const { server, post } = await serve(
      () =>
        new Promise<void>((resolve) => {
          setTimeout(() => {
            finished = true;
            resolve();
          }, 200);
        }),
    );
    expect((await post(event('evt_drain'))).status).toBe(202);
    await server.close(2000);
    expect(finished).toBe(true);
  });

  test('the wait is bounded by the grace period', async () => {
    const { server, post } = await serve(() => new Promise<void>(() => undefined));
    expect((await post(event('evt_hang'))).status).toBe(202);
    const started = Date.now();
    await server.close(150);
    expect(Date.now() - started).toBeLessThan(1500);
  });
});
