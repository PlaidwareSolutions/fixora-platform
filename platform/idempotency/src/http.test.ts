import type { QueryParam, QueryResult, QueryRow, Transaction } from '@fixora/platform-database';
import { isAppError } from '@fixora/platform-errors';
import { describe, expect, test } from 'vitest';

import {
  actorScope,
  canonicalJson,
  forgetHttpRecordsOf,
  isIdempotencyKey,
  requestFingerprint,
  requireIdempotencyKey,
  runIdempotent,
} from './http.js';
import { IDEMPOTENCY_ERRORS } from './http-errors.js';
import { FORGET_HTTP_RECORDS_OF_SQL } from './sql.js';

/** An in-memory stand-in for the records table and the advisory locks, enough for the protocol. */
function fakeStore() {
  const rows = new Map<string, Record<string, unknown>>();
  const locks = new Set<string>();
  const statements: string[] = [];
  const tx = (): Transaction => ({
    query<Row extends QueryRow = QueryRow>(sql: string, params: readonly QueryParam[] = []) {
      statements.push(sql.split(' ')[0] ?? '');
      const [a, b, c, d] = params as string[];
      let result: Record<string, unknown>[] = [];
      if (sql.includes('pg_try_advisory_xact_lock')) {
        const locked = !locks.has(a ?? '');
        result = [{ locked }];
      } else if (sql.startsWith('SELECT request_hash')) {
        const row = rows.get(`${a ?? ''}|${b ?? ''}`);
        result = row === undefined ? [] : [row];
      } else if (sql.startsWith('INSERT')) {
        if (rows.has(`${a ?? ''}|${b ?? ''}`)) {
          return Promise.reject(new Error('duplicate key value violates unique constraint'));
        }
        rows.set(`${a ?? ''}|${b ?? ''}`, {
          actor_id: c,
          request_hash: d,
          status: 'in_progress',
          response_snapshot_or_hash: null,
        });
      } else if (sql.startsWith('DELETE')) {
        rows.delete(`${a ?? ''}|${b ?? ''}`);
      } else if (sql.startsWith('UPDATE')) {
        const row = rows.get(`${a ?? ''}|${b ?? ''}`);
        if (row !== undefined)
          Object.assign(row, { status: 'completed', response_snapshot_or_hash: c });
      }
      return Promise.resolve({
        rows: result,
        rowCount: result.length,
      } as unknown as QueryResult<Row>);
    },
  });
  return { rows, locks, statements, tx };
}

const actor = { provider: 'fake', subject: 'user-1' };
const fingerprint = requestFingerprint({
  method: 'POST',
  operationId: 'createThing',
  params: {},
  query: [],
  body: { name: 'a' },
});
const input = { operationId: 'createThing', key: 'key-00000001', actor, fingerprint };
const code = async (promise: Promise<unknown>): Promise<string> => {
  try {
    await promise;
  } catch (error) {
    if (isAppError(error)) return error.code;
    throw error;
  }
  return 'resolved';
};

describe('the key grammar', () => {
  test('accepts 8 to 128 safe characters starting with a letter or digit, a uuid among them', () => {
    for (const ok of [
      'key-0001',
      'f47ac10b-58cc-4372-a567-0e02b2c3d479',
      `a${'b'.repeat(127)}`,
      'A1.b_c:d-e',
    ]) {
      expect(isIdempotencyKey(ok), ok).toBe(true);
    }
    for (const bad of [
      'short',
      '-leading-dash',
      'has space x',
      `a${'b'.repeat(128)}`,
      'emoji-🙂-key',
      '',
      7,
    ]) {
      expect(isIdempotencyKey(bad), String(bad)).toBe(false);
    }
  });

  test('requireIdempotencyKey: absent or blank is KEY_REQUIRED, ill-formed is KEY_INVALID, never echoing the value', async () => {
    expect(await code(Promise.resolve().then(() => requireIdempotencyKey(undefined)))).toBe(
      'IDEMPOTENCY_KEY_REQUIRED',
    );
    expect(await code(Promise.resolve().then(() => requireIdempotencyKey('  ')))).toBe(
      'IDEMPOTENCY_KEY_REQUIRED',
    );
    try {
      requireIdempotencyKey('bad key secret');
    } catch (error) {
      expect(isAppError(error) && error.code).toBe('IDEMPOTENCY_KEY_INVALID');
      expect(JSON.stringify(error)).not.toContain('secret');
    }
    expect(requireIdempotencyKey('key-00000001')).toBe('key-00000001');
  });

  test('four definitions owned by FIX-API-003 with the D7 categories and statuses', () => {
    expect(
      IDEMPOTENCY_ERRORS.map((d) => [d.code, d.category, d.status, d.retryable, d.owner]),
    ).toEqual([
      ['IDEMPOTENCY_KEY_REQUIRED', 'VALIDATION', 400, false, 'FIX-API-003'],
      ['IDEMPOTENCY_KEY_INVALID', 'VALIDATION', 400, false, 'FIX-API-003'],
      ['IDEMPOTENCY_KEY_REUSED', 'CONFLICT', 409, false, 'FIX-API-003'],
      ['IDEMPOTENCY_REQUEST_IN_PROGRESS', 'CONFLICT', 409, true, 'FIX-API-003'],
    ]);
  });
});

describe('the request fingerprint', () => {
  test('is the same for the same request whatever the key or query order, and differs for any material change', () => {
    const base = {
      method: 'POST',
      operationId: 'createThing',
      params: { id: '1' },
      query: [
        ['a', '1'],
        ['b', '2'],
      ] as [string, string][],
      body: { x: 1, y: [1, 2] },
    };
    const same = requestFingerprint({
      ...base,
      query: [
        ['b', '2'],
        ['a', '1'],
      ],
      body: { y: [1, 2], x: 1 },
    });
    expect(requestFingerprint(base)).toBe(same);
    expect(requestFingerprint(base)).toMatch(/^[0-9a-f]{64}$/);
    for (const changed of [
      { ...base, method: 'PUT' },
      { ...base, operationId: 'other' },
      { ...base, params: { id: '2' } },
      { ...base, query: [['a', '1']] as [string, string][] },
      { ...base, body: { x: 2, y: [1, 2] } },
      { ...base, body: { x: 1, y: [2, 1] } },
    ]) {
      expect(requestFingerprint(changed)).not.toBe(requestFingerprint(base));
    }
    expect(canonicalJson({ b: 1, a: { d: 2, c: undefined } })).toBe('{"a":{"d":2},"b":1}');
  });

  test('scopes keys by verified identity', () => {
    expect(actorScope(actor)).toMatch(/^[0-9a-f]{32}$/);
    expect(actorScope(actor)).not.toBe(actorScope({ provider: 'fake', subject: 'user-2' }));
    expect(actorScope(actor)).not.toBe(actorScope({ provider: 'other', subject: 'user-1' }));
  });
});

describe('runIdempotent', () => {
  test('the first execution runs the handler and stores its result; the same request replays it without running the handler', async () => {
    const store = fakeStore();
    let runs = 0;
    const handle = () => {
      runs += 1;
      return Promise.resolve({ status: 201, data: { id: 'thing-1' } });
    };
    expect(await runIdempotent(store.tx(), input, handle)).toEqual({
      outcome: 'applied',
      result: { status: 201, data: { id: 'thing-1' } },
    });
    expect(await runIdempotent(store.tx(), input, handle)).toEqual({
      outcome: 'replayed',
      result: { status: 201, data: { id: 'thing-1' } },
    });
    expect(runs).toBe(1);
    const [row] = [...store.rows.values()];
    expect(row).toMatchObject({
      actor_id: 'fake:user-1',
      request_hash: fingerprint,
      status: 'completed',
    });
    expect([...store.rows.keys()][0]).toBe(`http:createThing|${actorScope(actor)}:key-00000001`);
  });

  test('another fingerprint is KEY_REUSED; another caller with the same key is independent', async () => {
    const store = fakeStore();
    const handle = () => Promise.resolve({ status: 204 });
    await runIdempotent(store.tx(), input, handle);
    const other = requestFingerprint({
      method: 'POST',
      operationId: 'createThing',
      params: {},
      query: [],
      body: { name: 'b' },
    });
    expect(await code(runIdempotent(store.tx(), { ...input, fingerprint: other }, handle))).toBe(
      'IDEMPOTENCY_KEY_REUSED',
    );
    expect(
      await runIdempotent(
        store.tx(),
        { ...input, actor: { provider: 'fake', subject: 'user-2' } },
        handle,
      ),
    ).toMatchObject({ outcome: 'applied' });
    expect(await runIdempotent(store.tx(), input, handle)).toEqual({
      outcome: 'replayed',
      result: { status: 204 },
    });
  });

  test('a key locked by a concurrent execution is IN_PROGRESS at once, and nothing else runs', async () => {
    const store = fakeStore();
    store.locks.add(`http:createThing\n${actorScope(actor)}:key-00000001`);
    let runs = 0;
    expect(
      await code(
        runIdempotent(store.tx(), input, () => {
          runs += 1;
          return Promise.resolve({ status: 200 });
        }),
      ),
    ).toBe('IDEMPOTENCY_REQUEST_IN_PROGRESS');
    expect(runs).toBe(0);
    expect(store.statements).toEqual(['SELECT', 'SELECT']); // the record read, then the lock tried
  });

  test('a handler error propagates unchanged and stores no completed result; a non-success result is a programming error', async () => {
    const store = fakeStore();
    const boom = new Error('handler failed');
    await expect(runIdempotent(store.tx(), input, () => Promise.reject(boom))).rejects.toBe(boom);
    expect([...store.rows.values()].some((row) => row.status === 'completed')).toBe(false); // the caller's rollback removes the claim
    const nonSuccess = fakeStore();
    await expect(
      runIdempotent(nonSuccess.tx(), input, () => Promise.resolve({ status: 400 })),
    ).rejects.toThrow(TypeError);
    expect(nonSuccess.statements.slice(-2)).toEqual(['INSERT', 'DELETE']); // the claim is released
    expect(nonSuccess.rows.size).toBe(0);
  });

  test('refuses programming errors before any statement', async () => {
    const store = fakeStore();
    const ok = () => Promise.resolve({ status: 200 });
    for (const bad of [
      [{} as never, input],
      [store.tx(), { ...input, key: 'bad' }],
      [store.tx(), { ...input, operationId: '' }],
      [store.tx(), { ...input, fingerprint: 'x' }],
      [store.tx(), { ...input, actor: { provider: 'fake' } as never }],
    ] as const) {
      await expect(runIdempotent(bad[0], bad[1], ok)).rejects.toThrow(TypeError);
    }
    expect(store.statements).toEqual([]);
  });
});

describe('runIdempotent, release and stale records', () => {
  test('a handler error releases the claim, so a caller that swallows it commits no in-progress record', async () => {
    const store = fakeStore();
    const statementsBefore = store.statements.length;
    await expect(
      runIdempotent(store.tx(), input, () => Promise.reject(new Error('x'))),
    ).rejects.toThrow('x');
    expect(store.statements.slice(statementsBefore)).toEqual([
      'SELECT',
      'SELECT',
      'SELECT',
      'INSERT',
      'DELETE',
    ]);
  });

  test('a committed record that is not completed is stale: it is released and the request executes', async () => {
    const store = fakeStore();
    store.rows.set(`http:createThing|${actorScope(actor)}:key-00000001`, {
      request_hash: fingerprint,
      status: 'failed',
      response_snapshot_or_hash: null,
    });
    let runs = 0;
    const outcome = await runIdempotent(store.tx(), input, () => {
      runs += 1;
      return Promise.resolve({ status: 201, data: { id: 'x' } });
    });
    expect(outcome).toMatchObject({ outcome: 'applied' });
    expect(runs).toBe(1);
    expect(store.statements).toEqual(['SELECT', 'SELECT', 'SELECT', 'DELETE', 'INSERT', 'UPDATE']); // released, then claimed
  });

  test('a stale record with another fingerprint is still KEY_REUSED', async () => {
    const store = fakeStore();
    store.rows.set(`http:createThing|${actorScope(actor)}:key-00000001`, {
      request_hash: 'f'.repeat(64),
      status: 'in_progress',
      response_snapshot_or_hash: null,
    });
    expect(
      await code(runIdempotent(store.tx(), input, () => Promise.resolve({ status: 200 }))),
    ).toBe('IDEMPOTENCY_KEY_REUSED');
  });
});

describe('runIdempotent, a completed record is answered without the lock', () => {
  test('a replay of a completed key succeeds even while another transaction holds its lock', async () => {
    const store = fakeStore();
    await runIdempotent(store.tx(), input, () =>
      Promise.resolve({ status: 201, data: { id: 'x' } }),
    );
    store.locks.add(`http:createThing\n${actorScope(actor)}:key-00000001`);
    expect(
      await runIdempotent(store.tx(), input, () => Promise.reject(new Error('must not run'))),
    ).toEqual({
      outcome: 'replayed',
      result: { status: 201, data: { id: 'x' } },
    });
    const other = requestFingerprint({
      method: 'POST',
      operationId: 'createThing',
      params: {},
      query: [],
      body: { name: 'b' },
    });
    expect(
      await code(
        runIdempotent(store.tx(), { ...input, fingerprint: other }, () =>
          Promise.resolve({ status: 201 }),
        ),
      ),
    ).toBe('IDEMPOTENCY_KEY_REUSED');
  });
});

describe('runIdempotent, the 30-day window (FIX-DATA-007 D5)', () => {
  const other = requestFingerprint({
    method: 'POST',
    operationId: 'createThing',
    params: {},
    query: [],
    body: { name: 'b' },
  });
  const expire = (store: ReturnType<typeof fakeStore>) => {
    for (const row of store.rows.values()) Object.assign(row, { expired: true });
  };

  test('AC-06: an expired completed record with another fingerprint runs as a first request and is replaced', async () => {
    const store = fakeStore();
    await runIdempotent(store.tx(), input, () => Promise.resolve({ status: 201 }));
    expire(store);
    store.statements.length = 0;
    let runs = 0;
    const outcome = await runIdempotent(store.tx(), { ...input, fingerprint: other }, () => {
      runs += 1;
      return Promise.resolve({ status: 201, data: { second: true } });
    });
    expect(outcome).toEqual({
      outcome: 'applied',
      result: { status: 201, data: { second: true } },
    });
    expect(runs).toBe(1);
    // read, lock, read under the lock, release the expired record, claim, complete
    expect(store.statements).toEqual(['SELECT', 'SELECT', 'SELECT', 'DELETE', 'INSERT', 'UPDATE']);
    expect([...store.rows.values()]).toEqual([
      expect.objectContaining({ request_hash: other, status: 'completed' }),
    ]);
    expect([...store.rows.values()][0]).not.toHaveProperty('expired');
  });

  test('AC-06: an expired record with the same fingerprint runs again rather than replaying', async () => {
    const store = fakeStore();
    let runs = 0;
    const handle = () => {
      runs += 1;
      return Promise.resolve({ status: 201 });
    };
    await runIdempotent(store.tx(), input, handle);
    expire(store);
    expect(await runIdempotent(store.tx(), input, handle)).toEqual({
      outcome: 'applied',
      result: { status: 201 },
    });
    expect(runs).toBe(2);
    // within the window the next call replays again
    expect(await runIdempotent(store.tx(), input, handle)).toMatchObject({ outcome: 'replayed' });
    expect(runs).toBe(2);
  });

  test('an expired record is never replayed on the unlocked path: a concurrent holder of the key means in progress', async () => {
    const store = fakeStore();
    await runIdempotent(store.tx(), input, () => Promise.resolve({ status: 201 }));
    expire(store);
    store.locks.add(`http:createThing\n${actorScope(actor)}:key-00000001`);
    expect(
      await code(runIdempotent(store.tx(), input, () => Promise.resolve({ status: 201 }))),
    ).toBe('IDEMPOTENCY_REQUEST_IN_PROGRESS');
  });

  test('the read and the claim bind the registry window (0 years, 30 days); no window is in the SQL', async () => {
    const calls: { sql: string; params: readonly QueryParam[] }[] = [];
    const tx: Transaction = {
      query<Row extends QueryRow = QueryRow>(sql: string, params: readonly QueryParam[] = []) {
        calls.push({ sql, params });
        const rows = sql.includes('pg_try_advisory_xact_lock') ? [{ locked: true }] : [];
        return Promise.resolve({ rows, rowCount: 1 } as unknown as QueryResult<Row>);
      },
    };
    await runIdempotent(tx, input, () => Promise.resolve({ status: 201 }));
    const read = calls.filter((call) => call.sql.startsWith('SELECT request_hash'));
    const claim = calls.find((call) => call.sql.startsWith('INSERT'));
    expect(read).toHaveLength(2);
    for (const call of read) expect(call.params.slice(2)).toEqual([0, 30]);
    expect(claim?.params.slice(4)).toEqual([0, 30]);
    for (const call of calls) expect(call.sql).not.toMatch(/interval '|30 days|720/);
    expect(read[0]?.sql).toContain(
      "COALESCE(expires_at, (created_at AT TIME ZONE 'UTC' + make_interval(years => $3::int, days => $4::int)) AT TIME ZONE 'UTC') <= now() AS expired",
    );
    expect(claim?.sql).toContain(
      "(now() AT TIME ZONE 'UTC' + make_interval(years => $5::int, days => $6::int)) AT TIME ZONE 'UTC'",
    );
  });
});

describe('forgetHttpRecordsOf (FIX-ID-008, G-ID-008-1)', () => {
  const recorder = () => {
    const sent: { sql: string; params: readonly QueryParam[] }[] = [];
    const tx: Transaction = {
      query<Row extends QueryRow = QueryRow>(sql: string, params: readonly QueryParam[] = []) {
        sent.push({ sql, params });
        return Promise.resolve({ rows: [], rowCount: 2 } as unknown as QueryResult<Row>);
      },
    };
    return { sent, tx };
  };

  test('one statement over the http namespace, keyed by the provider:subject text the claim stores', async () => {
    const { sent, tx } = recorder();
    expect(
      await forgetHttpRecordsOf(tx, [actor, { provider: 'fake', subject: 'user-2' }, actor]),
    ).toBe(2);
    expect(sent).toEqual([
      { sql: FORGET_HTTP_RECORDS_OF_SQL, params: [['fake:user-1', 'fake:user-2']] },
    ]);
    expect(FORGET_HTTP_RECORDS_OF_SQL).toMatch(/operation LIKE 'http:%'/);
    expect(FORGET_HTTP_RECORDS_OF_SQL).toMatch(/^DELETE FROM platform\.idempotency_records /);
  });

  test('an empty list sends nothing; a bad argument is a TypeError before any statement', async () => {
    const { sent, tx } = recorder();
    expect(await forgetHttpRecordsOf(tx, [])).toBe(0);
    await expect(forgetHttpRecordsOf({} as never, [actor])).rejects.toThrow(TypeError);
    await expect(forgetHttpRecordsOf(tx, [{ provider: 'fake' }] as never)).rejects.toThrow(
      TypeError,
    );
    await expect(forgetHttpRecordsOf(tx, actor as never)).rejects.toThrow(TypeError);
    expect(sent).toEqual([]);
  });
});
