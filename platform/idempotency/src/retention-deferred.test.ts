import type { QueryParam, QueryResult, QueryRow, Transaction } from '@fixora/platform-database';
import type * as Retention from '@fixora/platform-retention';
import { describe, expect, test, vi } from 'vitest';

/**
 * The requirement's Ops Fallback (FIX-DATA-007): stopping expiry for a class is a reviewed registry
 * change marking it deferred with a reason. This file simulates exactly that change for
 * `http-idempotency-key` (and nothing else), so the package must still load and request-time expiry
 * must stop with it.
 */
vi.mock('@fixora/platform-retention', async (importOriginal) => {
  const actual = await importOriginal<typeof Retention>();
  const registry: Retention.RetentionRegistry = Object.freeze(
    actual.RETENTION_CLASSES.map((entry) =>
      entry.id === 'http-idempotency-key'
        ? Object.freeze({
            id: entry.id,
            owner: entry.owner,
            table: entry.table,
            classification: entry.classification,
            description: entry.description,
            status: 'deferred' as const,
            reason: 'Expiry of HTTP keys stopped by a reviewed registry change (unit test).',
            blockedBy: 'the unit test that simulates the Ops Fallback',
          })
        : entry,
    ),
  );
  return {
    ...actual,
    RETENTION_CLASSES: registry,
    activeRetentionClasses: (list: Retention.RetentionRegistry = registry) =>
      actual.activeRetentionClasses(list),
    activeRetentionClass: (id: string, list: Retention.RetentionRegistry = registry) =>
      actual.activeRetentionClass(id, list),
  };
});

const fingerprint = 'a'.repeat(64);
const input = {
  operationId: 'createThing',
  key: 'key-00000001',
  actor: { provider: 'fake', subject: 'user-1' },
  fingerprint,
};

describe('http-idempotency-key deferred by a registry change (FIX-DATA-007 Ops Fallback)', () => {
  // 20 s: both tests import the package entry under the full battery's CPU contention,
  // which can exceed the 5 s default on a loaded machine.
  test('the package entry point still loads and keeps its exports', async () => {
    const entry = await import('./index.js');
    expect(typeof entry.runIdempotent).toBe('function');
    expect(typeof entry.HTTP_IDEMPOTENCY_RETENTION.expire).toBe('function');
  }, 20_000);

  test('request-time expiry stops: a record flagged expired is still replayed, and a claim stamps no expires_at', async () => {
    const { runIdempotent } = await import('./http.js');
    const calls: { sql: string; params: readonly QueryParam[] }[] = [];
    const completed = {
      request_hash: fingerprint,
      status: 'completed',
      response_snapshot_or_hash: JSON.stringify({ status: 201 }),
      expired: true,
    };
    const tx = (rows: Record<string, unknown>[]): Transaction => ({
      query<Row extends QueryRow = QueryRow>(sql: string, params: readonly QueryParam[] = []) {
        calls.push({ sql, params });
        const result = sql.includes('pg_try_advisory_xact_lock')
          ? [{ locked: true }]
          : sql.startsWith('SELECT request_hash')
            ? rows
            : [];
        return Promise.resolve({ rows: result, rowCount: 1 } as unknown as QueryResult<Row>);
      },
    });

    let runs = 0;
    const handle = () => {
      runs += 1;
      return Promise.resolve({ status: 201 });
    };
    expect(await runIdempotent(tx([completed]), input, handle)).toEqual({
      outcome: 'replayed',
      result: { status: 201 },
    });
    expect(runs).toBe(0);
    expect(calls.map((call) => call.sql.split(' ')[0])).toEqual(['SELECT']);

    calls.length = 0;
    expect(await runIdempotent(tx([]), input, handle)).toMatchObject({ outcome: 'applied' });
    expect(runs).toBe(1);
    const claim = calls.find((call) => call.sql.startsWith('INSERT'));
    // a null window makes the stamped expires_at null: the record is kept, as before FIX-DATA-007
    expect(claim?.params.slice(4)).toEqual([null, null]);
    for (const call of calls.filter((c) => c.sql.startsWith('SELECT request_hash'))) {
      expect(call.params.slice(2)).toEqual([null, null]);
    }
  }, 20_000);
});
