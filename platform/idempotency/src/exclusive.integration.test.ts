import { SecretValue } from '@fixora/platform-config';
import { type Database, createDatabase, databaseSection } from '@fixora/platform-database';
import {
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
  migrationSql,
} from '@fixora/platform-database/testing';
import { createLogger, createMemorySink } from '@fixora/platform-observability';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { runExclusive } from './exclusive.js';
import { forgetHttpRecordsOf } from './http.js';

/**
 * `runExclusive` against a real PostgreSQL (FIX-DIAG-013, O-3), on the dedicated test database named
 * by `DATABASE_URL`, under the shared marker guard; fails closed without it.
 */
function testDatabaseUrl(): string {
  const raw = process.env.DATABASE_URL;
  if (raw === undefined || raw === '') {
    throw new Error(
      'DATABASE_URL must name the dedicated integration-test database; the FIX-DIAG-013 suite fails closed without it',
    );
  }
  const outcome = databaseSection.fields.DATABASE_URL.spec.parse(raw);
  if (!outcome.ok) throw new Error(`DATABASE_URL ${outcome.reason}`);
  return outcome.value;
}

const actor = { provider: 'fake', subject: 'user-1' };
const RUNNING = expect.objectContaining({ code: 'IDEMPOTENCY_REQUEST_IN_PROGRESS' }) as unknown;

describe('runExclusive against a real PostgreSQL (FIX-DIAG-013)', () => {
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  const run = (key: string, work: () => Promise<unknown>, leaseMs = 60_000, who = actor) => {
    if (database === undefined) throw new Error('database not initialised');
    return runExclusive(database, { operationId: 'readThing', key, actor: who, leaseMs }, work);
  };
  const rows = async () =>
    admin?.rows(
      'SELECT status, request_hash, response_snapshot_or_hash FROM platform.idempotency_records',
    );

  beforeAll(async () => {
    database = createDatabase({
      lockWaitMs: 'none',
      config: { DATABASE_URL: new SecretValue(testDatabaseUrl()) },
      logger: createLogger({
        identity: {
          service_name: 'fixora-api',
          service_version: 'test',
          environment: 'development',
        },
        sink: createMemorySink(),
      }),
      pool: { max: 1 }, // work that needed a held connection would never end
    });
    admin = createDatabaseTestAdmin(database, {
      migrations: [migrationSql('0004_idempotency-records.sql')],
      probeTables: [],
      tables: ['platform.idempotency_records'],
    });
    await admin.assertDedicated();
    await admin.tearDown();
    await admin.setUp();
  });
  afterAll(async () => {
    try {
      await admin?.tearDown();
    } finally {
      await database?.close();
    }
  });

  test('a second request with the key is refused while the first runs; another key or caller is not', async () => {
    let ran = 0;
    const work = () => Promise.resolve((ran += 1));
    await run('key-00000201', async () => {
      // the row says only that a request runs: no fingerprint, no answer
      expect(await rows()).toEqual([
        { status: 'in_progress', request_hash: null, response_snapshot_or_hash: null },
      ]);
      await expect(run('key-00000201', work)).rejects.toEqual(RUNNING);
      expect(ran).toBe(0);
      await run('key-00000202', work);
      await run('key-00000201', work, 60_000, { provider: 'fake', subject: 'user-2' });
      expect(ran).toBe(2);
    });
    expect(await rows()).toEqual([]);
  });

  test('nothing is replayed: a repeat runs again, and work that failed gives the key back', async () => {
    let ran = 0;
    const work = () => Promise.resolve((ran += 1));
    expect([await run('key-00000203', work), await run('key-00000203', work)]).toEqual([1, 2]);
    await expect(
      run('key-00000203', () => Promise.reject(new Error('the work failed'))),
    ).rejects.toThrow('the work failed');
    expect(await run('key-00000203', work)).toBe(3);
    expect(await rows()).toEqual([]);
  });

  test('of many at once exactly one runs', async () => {
    let ran = 0;
    let open = (): void => undefined;
    const gate = new Promise<void>((resolve) => (open = resolve));
    const all = Promise.allSettled(
      Array.from({ length: 8 }, () =>
        run('key-00000204', async () => {
          ran += 1;
          await gate;
        }),
      ),
    );
    setTimeout(open, 300);
    const settled = await all;
    expect(ran).toBe(1);
    expect(settled.filter((each) => each.status === 'fulfilled')).toHaveLength(1);
  });

  test("a stopped process's key is taken over when its lease ends, and its late release takes nothing", async () => {
    await run(
      'key-00000205',
      async () => {
        await new Promise((resolve) => setTimeout(resolve, 50));
        // the first has outlived its lease of 1 ms
        await run('key-00000205', async () => {
          expect(await rows()).toHaveLength(1);
        });
        // the same again, still running while the first releases below
        const second = run(
          'key-00000205',
          () => new Promise((resolve) => setTimeout(resolve, 200)),
        );
        await new Promise((resolve) => setTimeout(resolve, 50));
        return { second };
      },
      1,
    ).then(async (value) => {
      const { second } = value as { second: Promise<unknown> };
      expect(await rows()).toHaveLength(1);
      await expect(run('key-00000205', () => Promise.resolve())).rejects.toEqual(RUNNING);
      await second;
    });
    expect(await rows()).toEqual([]);
  });

  test('the erasure of a person covers a key a stopped process left', async () => {
    await run('key-00000206', async () => {
      await database?.transaction((tx) => forgetHttpRecordsOf(tx, [actor]));
      expect(await rows()).toEqual([]);
    });
  });

  test('a key or a lease outside its bounds is a programming error', async () => {
    const work = () => Promise.resolve();
    await expect(run('short', work)).rejects.toThrow(TypeError);
    for (const lease of [0, 1.5, 600_001]) {
      await expect(run('key-00000207', work, lease)).rejects.toThrow(TypeError);
    }
  });
});
