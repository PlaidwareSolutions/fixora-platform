import { createFakeAuthenticationProvider } from '@fixora/platform-auth/testing';
import type {
  Database,
  QueryParam,
  QueryResult,
  QueryRow,
  Transaction,
} from '@fixora/platform-database';
import { type ErrorDefinition, defineError } from '@fixora/platform-errors';
import { type MemorySink, createLogger, createMemorySink } from '@fixora/platform-observability';
import type { JsonValue } from '@fixora/shared-types';
import { afterEach, describe, expect, test } from 'vitest';

import {
  TEST_ROUTE_ACCESS,
  TEST_ROUTE_AUTHORIZER,
  createStubActorResolver,
} from '../test-support/access.js';
import { type ApiResponse, createRouter, defineRoute } from './router.js';
import { type ApiServer, createApiServer } from './server.js';

/**
 * Idempotent routes end to end over `node:http` (FIX-API-003, decisions D2, D3, D5 and D8) with an
 * in-memory stand-in for the records table: the real-database behaviour, concurrency included, is
 * the integration suite's.
 */
function fakeDatabase() {
  const rows = new Map<string, Record<string, unknown>>();
  const locks = new Set<string>();
  let transactions = 0;
  const database = {
    async transaction<T>(fn: (tx: Transaction) => Promise<T>): Promise<T> {
      transactions += 1;
      const pending = new Map<string, Record<string, unknown>>();
      const held: string[] = [];
      const tx: Transaction = {
        query<Row extends QueryRow = QueryRow>(sql: string, params: readonly QueryParam[] = []) {
          const [a, b, c, d] = params as string[];
          const id = `${a ?? ''}|${b ?? ''}`;
          let out: Record<string, unknown>[] = [];
          if (sql.includes('pg_try_advisory_xact_lock')) {
            const locked = !locks.has(a ?? '');
            if (locked) {
              locks.add(a ?? '');
              held.push(a ?? '');
            }
            out = [{ locked }];
          } else if (sql.startsWith('SELECT request_hash')) {
            const row = pending.get(id) ?? rows.get(id);
            out = row === undefined ? [] : [row];
          } else if (sql.startsWith('INSERT')) {
            pending.set(id, {
              actor_id: c,
              request_hash: d,
              status: 'in_progress',
              response_snapshot_or_hash: null,
            });
          } else if (sql.startsWith('UPDATE')) {
            Object.assign(pending.get(id) ?? {}, {
              status: 'completed',
              response_snapshot_or_hash: c,
            });
          }
          return Promise.resolve({
            rows: out,
            rowCount: out.length,
          } as unknown as QueryResult<Row>);
        },
      };
      try {
        const value = await fn(tx);
        for (const [id, row] of pending) rows.set(id, row); // commit
        return value;
      } finally {
        for (const lock of held) locks.delete(lock); // the lock ends with the transaction
      }
    },
  } as unknown as Database;
  return { database, rows, locks, transactions: () => transactions };
}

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
  handler: (body: unknown) => Promise<ApiResponse>,
  idempotency: 'required' | 'none' = 'required',
) {
  const sink: MemorySink = createMemorySink();
  const store = fakeDatabase();
  const effects: unknown[] = [];
  const router = createRouter([
    defineRoute({
      method: 'POST',
      path: '/api/v1/things',
      operationId: 'createThing',
      auth: 'authenticated',
      access: TEST_ROUTE_ACCESS,
      body: 'json',
      idempotency,
      handle: async (request) => {
        if (idempotency === 'required') expect(request.transaction).toBeDefined();
        effects.push(request.body);
        return handler(request.body);
      },
    }),
  ]);
  const server = createApiServer({
    router,
    logger: createLogger({ identity, sink }),
    provider: createFakeAuthenticationProvider({
      credentials: { 'token-1': { subject: 'user-1' }, 'token-2': { subject: 'user-2' } },
    }),
    authorizer: TEST_ROUTE_AUTHORIZER,
    actorResolver: createStubActorResolver(),
    settings: { bodyLimitBytes: 1024, requestTimeoutMs: 2000 },
    database: store.database,
  });
  const address = await server.listen(0, '127.0.0.1');
  open.push(server);
  const post = (headers: Record<string, string>, body: unknown) =>
    fetch(`http://127.0.0.1:${String(address.port)}/api/v1/things`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer token-1', ...headers },
      body: JSON.stringify(body),
    });
  const lines = () => sink.records.filter((record) => record.message === 'api request');
  return { post, effects, store, sink, lines };
}

const created = (body: unknown) =>
  Promise.resolve({ status: 201 as const, data: { echo: body as JsonValue } });

describe('one-time response fields (FIX-ID-007: `once`, never stored)', () => {
  test('the first answer carries the field, the stored record and the replay do not', async () => {
    const h = await start(() =>
      Promise.resolve({ status: 201 as const, data: { id: 'x' }, once: { link: 'secret-link' } }),
    );
    const first = await h.post({ 'idempotency-key': 'key-00000010' }, { a: 1 });
    expect(((await first.json()) as { data: unknown }).data).toEqual({
      id: 'x',
      link: 'secret-link',
    });
    const replay = await h.post({ 'idempotency-key': 'key-00000010' }, { a: 1 });
    expect(replay.headers.get('idempotency-replayed')).toBe('true');
    expect(((await replay.json()) as { data: unknown }).data).toEqual({ id: 'x' });
    expect(JSON.stringify([...h.store.rows.values()])).not.toContain('secret-link');
    expect(JSON.stringify(h.sink.records)).not.toContain('secret-link');
  });

  test('a route without an idempotency record that returns one is a 500 and the field is not sent', async () => {
    // a programming-error guard: it runs after the handler, so it cannot be enforced before the
    // handler's effects; such a route has no stored record to leak the field into either
    const h = await start(
      () =>
        Promise.resolve({ status: 200 as const, data: { id: 'x' }, once: { link: 'secret-link' } }),
      'none',
    );
    const answered = await h.post({}, { a: 1 });
    expect(answered.status).toBe(500);
    expect(JSON.stringify(await answered.json())).not.toContain('secret-link');
  });

  test('a field beside data that is not an object is a 500, and the replay carries no field', async () => {
    const h = await start(() =>
      Promise.resolve({ status: 201 as const, data: ['x'], once: { link: 'secret-link' } }),
    );
    const first = await h.post({ 'idempotency-key': 'key-00000011' }, { a: 1 });
    expect(first.status).toBe(500);
    expect(JSON.stringify(await first.json())).not.toContain('secret-link');
    const replay = await h.post({ 'idempotency-key': 'key-00000011' }, { a: 1 });
    expect(JSON.stringify(await replay.json())).not.toContain('secret-link');
  });
});

describe('idempotent routes', () => {
  test('a missing or ill-formed key is refused before the handler runs', async () => {
    const h = await start(created);
    const missing = await h.post({}, { a: 1 });
    expect(missing.status).toBe(400);
    expect(await missing.json()).toMatchObject({ error: { code: 'IDEMPOTENCY_KEY_REQUIRED' } });
    const bad = await h.post({ 'idempotency-key': 'bad key' }, { a: 1 });
    expect(await bad.json()).toMatchObject({ error: { code: 'IDEMPOTENCY_KEY_INVALID' } });
    expect(h.effects).toEqual([]);
  });

  test('the same key and request replays the committed result with Idempotency-Replayed and runs the handler once (AC-01)', async () => {
    const h = await start(created);
    const first = await h.post({ 'idempotency-key': 'key-00000001' }, { a: 1 });
    expect(first.status).toBe(201);
    expect(first.headers.get('idempotency-replayed')).toBeNull();
    const firstBody = (await first.json()) as { data: unknown; meta: { request_id: string } };
    const second = await h.post({ 'idempotency-key': 'key-00000001' }, { a: 1 });
    expect(second.status).toBe(201);
    expect(second.headers.get('idempotency-replayed')).toBe('true');
    const secondBody = (await second.json()) as { data: unknown; meta: { request_id: string } };
    expect(secondBody.data).toEqual(firstBody.data);
    expect(secondBody.meta.request_id).not.toBe(firstBody.meta.request_id); // the replay answers under its own identifiers
    expect(h.effects).toHaveLength(1);
    expect(h.lines().map((line) => line.idempotency)).toEqual(['applied', 'replayed']);
    expect(JSON.stringify(h.sink.records)).not.toContain('key-00000001');
  });

  test('the same key with a different request is KEY_REUSED (AC-01); another caller with the same key is independent', async () => {
    const h = await start(created);
    await h.post({ 'idempotency-key': 'key-00000002' }, { a: 1 });
    const reused = await h.post({ 'idempotency-key': 'key-00000002' }, { a: 2 });
    expect(reused.status).toBe(409);
    expect(await reused.json()).toMatchObject({
      error: { code: 'IDEMPOTENCY_KEY_REUSED', retryable: false },
    });
    const otherCaller = await h.post(
      { 'idempotency-key': 'key-00000002', authorization: 'Bearer token-2' },
      { a: 2 },
    );
    expect(otherCaller.status).toBe(201);
    expect(h.effects).toEqual([{ a: 1 }, { a: 2 }]);
  });

  test('a handler failure stores nothing, so a retry executes again', async () => {
    let fail = true;
    const h = await start((body) =>
      fail ? Promise.reject(new Error('transient')) : created(body),
    );
    const failed = await h.post({ 'idempotency-key': 'key-00000003' }, { a: 1 });
    expect(failed.status).toBe(500);
    fail = false;
    const retried = await h.post({ 'idempotency-key': 'key-00000003' }, { a: 1 });
    expect(retried.status).toBe(201);
    expect(retried.headers.get('idempotency-replayed')).toBeNull();
    expect(h.effects).toHaveLength(2);
  });

  test('a concurrent request with the same key is IN_PROGRESS at once, without waiting', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const h = await start(async (body) => {
      await gate;
      return created(body);
    });
    const first = h.post({ 'idempotency-key': 'key-00000004' }, { a: 1 });
    while (h.store.locks.size === 0) await new Promise((resolve) => setTimeout(resolve, 5));
    const concurrent = await h.post({ 'idempotency-key': 'key-00000004' }, { a: 1 });
    expect(concurrent.status).toBe(409);
    expect(await concurrent.json()).toMatchObject({
      error: { code: 'IDEMPOTENCY_REQUEST_IN_PROGRESS', retryable: true },
    });
    release();
    expect((await first).status).toBe(201);
    expect(h.effects).toHaveLength(1);
  });

  test('a 204 result replays as an empty 204 with Idempotency-Replayed', async () => {
    const h = await start(() => Promise.resolve({ status: 204 as const }));
    const first = await h.post({ 'idempotency-key': 'key-00000005' }, { a: 1 });
    expect(first.status).toBe(204);
    const again = await h.post({ 'idempotency-key': 'key-00000005' }, { a: 1 });
    expect(again.status).toBe(204);
    expect(again.headers.get('idempotency-replayed')).toBe('true');
    expect(await again.text()).toBe('');
    expect(h.effects).toHaveLength(1);
  });

  test('a router with an idempotent route needs a database', () => {
    const router = createRouter([
      defineRoute({
        method: 'POST',
        path: '/api/v1/x',
        operationId: 'x',
        auth: 'authenticated',
        access: TEST_ROUTE_ACCESS,
        idempotency: 'required',
        handle: () => Promise.resolve({ status: 204 }),
      }),
    ]);
    expect(() =>
      createApiServer({
        router,
        logger: createLogger({ identity, sink: createMemorySink() }),
        provider: createFakeAuthenticationProvider({ credentials: {} }),
        authorizer: TEST_ROUTE_AUTHORIZER,
        actorResolver: createStubActorResolver(),
        settings: { bodyLimitBytes: 1024, requestTimeoutMs: 1000 },
      }),
    ).toThrow(/needs deps.database/);
  });

  test('FIX-DIAG-013: a paid outside call has to end inside the request deadline', () => {
    const build = (outsideCallTimeoutMs: number) =>
      createApiServer({
        router: createRouter([
          defineRoute({
            method: 'POST',
            path: '/api/v1/things',
            operationId: 'readThing',
            auth: 'authenticated',
            access: TEST_ROUTE_ACCESS,
            idempotency: 'exclusive',
            outsideCallTimeoutMs,
            handle: () => Promise.resolve({ status: 204 }),
          }),
        ]),
        logger: createLogger({ identity, sink: createMemorySink() }),
        provider: createFakeAuthenticationProvider({ credentials: {} }),
        authorizer: TEST_ROUTE_AUTHORIZER,
        actorResolver: createStubActorResolver(),
        database: { transaction: () => Promise.reject(new Error('unused')) } as never,
        settings: { bodyLimitBytes: 1024, requestTimeoutMs: 1000 },
      });
    expect(() => build(999)).not.toThrow();
    for (const limit of [1000, 1001]) {
      expect(() => build(limit)).toThrow(/readThing must end inside the request deadline/);
    }
  });

  test('FIX-DIAG-013: after a paid call every failure is the declared one, which must be one no client repeats', async () => {
    const failure = (status: 429 | 502 | 503, retryable: boolean) =>
      defineError({
        code: 'THING_READ_FAILED',
        category: 'PROVIDER',
        status,
        retryable,
        message: 'no',
        owner: 'FIX-DIAG-013',
      });
    const paid: string[] = [];
    const answerOf = async (definition: ErrorDefinition) => {
      const server = createApiServer({
        router: createRouter([
          defineRoute({
            method: 'POST',
            path: '/api/v1/things',
            operationId: 'readThing',
            auth: 'authenticated',
            access: TEST_ROUTE_ACCESS,
            idempotency: 'exclusive',
            handle: (request) => {
              request.answerFailuresWith?.(definition);
              paid.push(String(definition.status));
              return Promise.reject(new Error('anything'));
            },
          }),
        ]),
        logger: createLogger({ identity, sink: createMemorySink() }),
        provider: createFakeAuthenticationProvider({
          credentials: { 'token-1': { subject: 'user-1' } },
        }),
        authorizer: TEST_ROUTE_AUTHORIZER,
        actorResolver: createStubActorResolver(),
        database: {
          transaction: (work: (tx: unknown) => unknown) =>
            work({ query: () => Promise.resolve({ rows: [{ lease: 'l' }], rowCount: 1 }) }),
        } as never,
        settings: { bodyLimitBytes: 1024, requestTimeoutMs: 2000 },
      });
      open.push(server);
      const { port } = await server.listen(0, '127.0.0.1');
      const response = await fetch(`http://127.0.0.1:${String(port)}/api/v1/things`, {
        method: 'POST',
        headers: { authorization: 'Bearer token-1', 'idempotency-key': 'key-of-the-press-1' },
      });
      const { error } = (await response.json()) as { error: { code: string } };
      return [response.status, error.code];
    };
    expect(await answerOf(failure(502, false))).toEqual([502, 'THING_READ_FAILED']);
    // refused as a programming error, before the call is paid for
    for (const wrong of [failure(502, true), failure(503, false), failure(429, false)]) {
      expect((await answerOf(wrong))[0]).toBe(500);
    }
    expect(paid).toEqual(['502']);
  });

  test('FIX-DIAG-013: a request leaves the bound when its work has settled, not when the deadline answered', async () => {
    const steps: string[] = [];
    const work = Promise.withResolvers<undefined>();
    const server = createApiServer({
      router: createRouter([
        defineRoute({
          method: 'POST',
          path: '/api/v1/things',
          operationId: 'readThing',
          auth: 'authenticated',
          access: TEST_ROUTE_ACCESS,
          idempotency: 'exclusive',
          body: 'json',
          beforeBody: () => {
            steps.push('checked');
            return Promise.resolve();
          },
          admission: () => {
            steps.push('entered');
            return () => steps.push('left');
          },
          handle: async (request) => {
            steps.push(JSON.stringify(request.body));
            await work.promise;
            return { status: 204 };
          },
        }),
      ]),
      logger: createLogger({ identity, sink: createMemorySink() }),
      provider: createFakeAuthenticationProvider({
        credentials: { 'token-1': { subject: 'user-1' } },
      }),
      authorizer: TEST_ROUTE_AUTHORIZER,
      actorResolver: createStubActorResolver(),
      database: {
        transaction: (inside: (tx: unknown) => unknown) =>
          inside({ query: () => Promise.resolve({ rows: [{ lease: 'l' }], rowCount: 1 }) }),
      } as never,
      settings: { bodyLimitBytes: 1024, requestTimeoutMs: 300 },
    });
    open.push(server);
    const { port } = await server.listen(0, '127.0.0.1');
    const send = (body: string) =>
      fetch(`http://127.0.0.1:${String(port)}/api/v1/things`, {
        method: 'POST',
        body,
        headers: {
          authorization: 'Bearer token-1',
          'idempotency-key': 'key-of-the-press-1',
          'content-type': 'application/json',
        },
      });
    expect((await send('{"a":1}')).status).toBe(503);
    expect(steps).toEqual(['checked', 'entered', '{"a":1}']);
    work.resolve(undefined);
    await expect.poll(() => steps.at(-1)).toBe('left');
    // a body that cannot be read leaves too
    steps.length = 0;
    expect((await send('{')).status).toBe(400);
    expect(steps).toEqual(['checked', 'entered', 'left']);
  });
});
