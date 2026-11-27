import { createFakeAuthenticationProvider } from '@fixora/platform-auth/testing';
import type {
  Database,
  QueryParam,
  QueryResult,
  QueryRow,
  Transaction,
} from '@fixora/platform-database';
import { type MemorySink, createLogger, createMemorySink } from '@fixora/platform-observability';
import type { JsonValue } from '@fixora/shared-types';
import { afterEach, describe, expect, test } from 'vitest';

import {
  TEST_ROUTE_ACCESS,
  TEST_ROUTE_AUTHORIZER,
  createStubActorResolver,
} from '../test-support/access.js';
import { type ApiRequest, type ApiResponse, createRouter, defineRoute } from './router.js';
import { type ApiServer, createApiServer } from './server.js';

/**
 * FIX-COM-002 review M1: the opt-in `afterReplay` step of an idempotent route. A first attempt that
 * outlives the request deadline still commits, but its after-commit hooks never run; the client's
 * retry with the same key is answered from the record (the handler does not run), and only a route
 * that declared `afterReplay` then re-runs its own idempotent follow-up. A route without it is
 * unchanged.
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

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function start(options: { readonly afterReplay?: boolean; readonly slowMs: number }) {
  const store = fakeDatabase();
  const hooks: string[] = [];
  const replays: { body: unknown; data: unknown }[] = [];
  const router = createRouter([
    defineRoute({
      method: 'POST',
      path: '/api/v1/things',
      operationId: 'createThing',
      auth: 'authenticated',
      access: TEST_ROUTE_ACCESS,
      body: 'json',
      idempotency: 'required',
      ...(options.afterReplay === true
        ? {
            afterReplay: (request: ApiRequest, data: JsonValue) => {
              replays.push({ body: request.body, data });
            },
          }
        : {}),
      handle: async (request) => {
        request.afterCommit?.(() => {
          hooks.push('after-commit');
        });
        await wait(options.slowMs);
        return { status: 202 as const, data: { request: { operation_id: 'op-1' } } };
      },
    }),
  ]);
  const server = createApiServer({
    router,
    logger: createLogger({ identity, sink: createMemorySink() }),
    provider: createFakeAuthenticationProvider({
      credentials: { 'token-1': { subject: 'user-1' } },
    }),
    authorizer: TEST_ROUTE_AUTHORIZER,
    actorResolver: createStubActorResolver(),
    settings: { bodyLimitBytes: 1024, requestTimeoutMs: 150 },
    database: store.database,
  });
  const address = await server.listen(0);
  open.push(server);
  const post = (key: string, body: unknown) =>
    fetch(`http://127.0.0.1:${String(address.port)}/api/v1/things`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: 'Bearer token-1',
        'idempotency-key': key,
      },
      body: JSON.stringify(body),
    });
  return { post, hooks, replays };
}

describe('afterReplay (FIX-COM-002 review M1)', () => {
  test('a first attempt past its deadline commits without its hooks; the replay runs the route step once per replay', async () => {
    const h = await start({ afterReplay: true, slowMs: 300 });
    const first = await h.post('key-00000001', { payment_method_reference: 'pm_1' });
    expect(first.status).toBe(503);
    await wait(400); // the late transaction commits
    expect(h.hooks).toEqual([]); // the deadline dropped the after-commit step
    const replay = await h.post('key-00000001', { payment_method_reference: 'pm_1' });
    expect(replay.status).toBe(202);
    expect(replay.headers.get('idempotency-replayed')).toBe('true');
    await wait(50);
    expect(h.replays).toEqual([
      { body: { payment_method_reference: 'pm_1' }, data: { request: { operation_id: 'op-1' } } },
    ]);
    expect(h.hooks).toEqual([]);
  });

  test('an applied attempt runs its after-commit hook and no replay step; a route without afterReplay runs nothing on a replay', async () => {
    const withStep = await start({ afterReplay: true, slowMs: 0 });
    expect((await withStep.post('key-00000002', { a: 1 })).status).toBe(202);
    await wait(50);
    expect(withStep.hooks).toEqual(['after-commit']);
    expect(withStep.replays).toEqual([]);
    const without = await start({ slowMs: 0 });
    await without.post('key-00000003', { a: 1 });
    const replay = await without.post('key-00000003', { a: 1 });
    expect(replay.headers.get('idempotency-replayed')).toBe('true');
    await wait(50);
    expect(without.hooks).toEqual(['after-commit']);
    expect(without.replays).toEqual([]);
  });

  test('afterReplay is refused on a route that is not idempotent, and must be a function', () => {
    const base = {
      method: 'POST' as const,
      path: '/api/v1/things',
      operationId: 'createThing',
      auth: 'authenticated' as const,
      access: TEST_ROUTE_ACCESS,
      body: 'json' as const,
      handle: () => Promise.resolve({ status: 204 as const }),
    };
    expect(() => defineRoute({ ...base, afterReplay: () => undefined })).toThrow(
      /idempotent route/,
    );
    expect(() =>
      defineRoute({ ...base, idempotency: 'required', afterReplay: 'no' as never }),
    ).toThrow(/must be a function/);
  });
});
