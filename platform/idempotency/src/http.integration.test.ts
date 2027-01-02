import { SecretValue } from '@fixora/platform-config';
import {
  type Database,
  type Transaction,
  createDatabase,
  databaseSection,
} from '@fixora/platform-database';
import {
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
  migrationSql,
} from '@fixora/platform-database/testing';
import { isAppError } from '@fixora/platform-errors';
import { createLogger, createMemorySink } from '@fixora/platform-observability';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { actorScope, forgetHttpRecordsOf, requestFingerprint, runIdempotent } from './http.js';
import { CLAIM_HTTP_RECORD_SQL, READ_HTTP_RECORD_SQL } from './sql.js';

/**
 * Real PostgreSQL proof of FIX-API-003 (AC-01, AC-03) against the dedicated test database named by
 * `DATABASE_URL`, under the shared marker guard; fails closed without it. The probe table stands for a
 * route's business effect, written in the same transaction as the idempotency record.
 */
function testDatabaseUrl(): string {
  const raw = process.env.DATABASE_URL;
  if (raw === undefined || raw === '') {
    throw new Error(
      'DATABASE_URL must name the dedicated integration-test database; the FIX-API-003 suite fails closed without it',
    );
  }
  const outcome = databaseSection.fields.DATABASE_URL.spec.parse(raw);
  if (!outcome.ok) throw new Error(`DATABASE_URL ${outcome.reason}`);
  return outcome.value;
}

const PROBE = 'operations.api003_probe_effect';
const actor = { provider: 'fake', subject: 'user-1' };
const fingerprintOf = (body: unknown) =>
  requestFingerprint({ method: 'POST', operationId: 'createThing', params: {}, query: [], body });
const codeOf = async (promise: Promise<unknown>): Promise<string> => {
  try {
    await promise;
  } catch (error) {
    if (isAppError(error)) return error.code;
    throw error;
  }
  return 'resolved';
};

describe('FIX-API-003 HTTP idempotency against a real PostgreSQL', () => {
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  const db = (): Database => {
    if (database === undefined) throw new Error('database not initialised');
    return database;
  };
  const effects = async (key: string) =>
    (
      await admin?.rows<{ n: string }>(
        `SELECT count(*)::text AS n FROM ${PROBE} WHERE request_key = $1`,
        [key],
      )
    )?.[0]?.n;
  const write = (tx: Transaction, key: string, body: string) =>
    tx.query(
      `INSERT INTO ${PROBE} (id, request_key, body) VALUES (gen_random_uuid()::text, $1, $2)`,
      [key, body],
    );
  const execute = (
    key: string,
    body: string,
    gate?: Promise<void>,
    who = actor,
    started?: () => void,
  ) =>
    db().transaction((tx) =>
      runIdempotent(
        tx,
        { operationId: 'createThing', key, actor: who, fingerprint: fingerprintOf({ body }) },
        async () => {
          await write(tx, key, body);
          started?.();
          if (gate !== undefined) await gate;
          return { status: 201, data: { body } };
        },
      ),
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
    });
    admin = createDatabaseTestAdmin(database, {
      migrations: [migrationSql('0004_idempotency-records.sql')],
      probeTables: [
        {
          name: PROBE,
          columns: 'id text PRIMARY KEY, request_key text NOT NULL, body text NOT NULL',
        },
      ],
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

  test('AC-01: the same key and request replays the committed result; one effect, one completed record', async () => {
    expect(await execute('key-00000101', 'a')).toEqual({
      outcome: 'applied',
      result: { status: 201, data: { body: 'a' } },
    });
    expect(await execute('key-00000101', 'a')).toEqual({
      outcome: 'replayed',
      result: { status: 201, data: { body: 'a' } },
    });
    expect(await effects('key-00000101')).toBe('1');
    // FIX-DATA-007 changed this FIX-API-003 expectation deliberately: expires_at was null ("unlimited
    // for now", FIX-API-003 D6); FD-14 statement 8 sets 30 days from creation (FIX-DATA-007 D5).
    const records = await admin?.rows<Record<string, unknown>>(
      'SELECT actor_id, status, request_hash, extract(epoch FROM expires_at - created_at)::int AS window_seconds FROM platform.idempotency_records WHERE operation = $1 AND idempotency_key = $2',
      ['http:createThing', `${actorScope(actor)}:key-00000101`],
    );
    expect(records).toEqual([
      {
        actor_id: 'fake:user-1',
        status: 'completed',
        request_hash: fingerprintOf({ body: 'a' }),
        window_seconds: 30 * 24 * 60 * 60,
      },
    ]);
  });

  test('AC-01: the same key with a different request is refused and changes nothing; another caller is independent', async () => {
    await execute('key-00000102', 'a');
    expect(await codeOf(execute('key-00000102', 'b'))).toBe('IDEMPOTENCY_KEY_REUSED');
    expect(await effects('key-00000102')).toBe('1');
    expect(
      await execute('key-00000102', 'b', undefined, { provider: 'fake', subject: 'user-2' }),
    ).toMatchObject({ outcome: 'applied' });
  });

  test('AC-03: a concurrent request with the same key is IN_PROGRESS at once and the first commits one effect', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let started: () => void = () => undefined;
    const running = new Promise<void>((resolve) => {
      started = resolve;
    });
    const first = execute('key-00000103', 'a', gate, actor, started);
    await running; // the first holds the lock and its uncommitted record
    const startedAt = performance.now();
    expect(await codeOf(execute('key-00000103', 'a'))).toBe('IDEMPOTENCY_REQUEST_IN_PROGRESS');
    expect(performance.now() - startedAt).toBeLessThan(1000); // answered, not blocked on the first
    release();
    expect(await first).toMatchObject({ outcome: 'applied' });
    expect(await execute('key-00000103', 'a')).toMatchObject({ outcome: 'replayed' });
    expect(await effects('key-00000103')).toBe('1');
  });

  test('AC-03: a failed handler rolls back its effect and its record, so a retry executes again', async () => {
    const failing = db().transaction((tx) =>
      runIdempotent(
        tx,
        {
          operationId: 'createThing',
          key: 'key-00000104',
          actor,
          fingerprint: fingerprintOf({ body: 'a' }),
        },
        async () => {
          await write(tx, 'key-00000104', 'a');
          throw new Error('handler failed');
        },
      ),
    );
    await expect(failing).rejects.toThrow('handler failed');
    expect(await effects('key-00000104')).toBe('0');
    expect(await execute('key-00000104', 'a')).toMatchObject({ outcome: 'applied' });
    expect(await effects('key-00000104')).toBe('1');
  });

  test('a committed record that is not completed is stale: the same request executes; parallel replays of a completed key all replay', async () => {
    await admin?.rows(
      "INSERT INTO platform.idempotency_records (operation, idempotency_key, actor_id, request_hash, status) VALUES ('http:createThing', $1, 'fake:user-1', $2, 'in_progress')",
      [`${actorScope(actor)}:key-00000105`, fingerprintOf({ body: 'a' })],
    );
    expect(await execute('key-00000105', 'a')).toMatchObject({ outcome: 'applied' });
    const replays = await Promise.all([1, 2, 3, 4].map(() => execute('key-00000105', 'a')));
    expect(replays.map((r) => r.outcome)).toEqual(['replayed', 'replayed', 'replayed', 'replayed']);
    expect(await effects('key-00000105')).toBe('1');
  });

  /** Moves a record's clock back: `expires` SQL relative to now(), or null for a pre-FIX-DATA-007 record. */
  const age = (key: string, created: string, expires: string | null) =>
    admin?.rows(
      'UPDATE platform.idempotency_records SET created_at = now() - $3::interval, expires_at = now() + $4::interval WHERE operation = $1 AND idempotency_key = $2',
      ['http:createThing', `${actorScope(actor)}:${key}`, created, expires],
    );
  const record = async (key: string) =>
    (
      await admin?.rows<{ request_hash: string; live: boolean }>(
        'SELECT request_hash, expires_at > now() AS live FROM platform.idempotency_records WHERE operation = $1 AND idempotency_key = $2',
        ['http:createThing', `${actorScope(actor)}:${key}`],
      )
    )?.[0];

  test('FIX-DATA-007 AC-06: a completed record past expires_at with another request runs as a first request and is replaced', async () => {
    await execute('key-00000601', 'a');
    await age('key-00000601', '31 days', '-1 day');
    expect(await execute('key-00000601', 'b')).toEqual({
      outcome: 'applied',
      result: { status: 201, data: { body: 'b' } },
    });
    expect(await effects('key-00000601')).toBe('2');
    expect(await record('key-00000601')).toEqual({
      request_hash: fingerprintOf({ body: 'b' }),
      live: true,
    });
    // inside the new window the key behaves as before: replay and conflict
    expect(await execute('key-00000601', 'b')).toMatchObject({ outcome: 'replayed' });
    expect(await codeOf(execute('key-00000601', 'a'))).toBe('IDEMPOTENCY_KEY_REUSED');
  });

  test('FIX-DATA-007 AC-06: an expired record with the same request runs again rather than replaying', async () => {
    await execute('key-00000602', 'a');
    await age('key-00000602', '30 days 1 minute', '-1 minute');
    expect(await execute('key-00000602', 'a')).toMatchObject({ outcome: 'applied' });
    expect(await effects('key-00000602')).toBe('2');
    expect(await execute('key-00000602', 'a')).toMatchObject({ outcome: 'replayed' });
    expect(await effects('key-00000602')).toBe('2');
  });

  test('FIX-DATA-007 AC-06: a record written before FIX-DATA-007 expires 30 days after creation, and is honoured until then', async () => {
    await execute('key-00000603', 'a');
    await age('key-00000603', '29 days', null);
    expect(await execute('key-00000603', 'a')).toMatchObject({ outcome: 'replayed' });
    expect(await codeOf(execute('key-00000603', 'b'))).toBe('IDEMPOTENCY_KEY_REUSED');
    await age('key-00000603', '31 days', null);
    expect(await execute('key-00000603', 'b')).toMatchObject({ outcome: 'applied' });
    expect(await effects('key-00000603')).toBe('2');
    expect(await record('key-00000603')).toEqual({
      request_hash: fingerprintOf({ body: 'b' }),
      live: true,
    });
  });

  test('FIX-DATA-007 Ops Fallback: with the class deferred (a null window) the claim stamps no expires_at and the read flags nothing expired', async () => {
    const operation = 'http:deferredWindow';
    const read = await db().transaction(async (tx) => {
      await tx.query(CLAIM_HTTP_RECORD_SQL, [
        operation,
        'key-00000604',
        'fake:user-1',
        fingerprintOf({ body: 'a' }),
        null,
        null,
      ]);
      return (
        await tx.query<{ expired: boolean | null }>(READ_HTTP_RECORD_SQL, [
          operation,
          'key-00000604',
          null,
          null,
        ])
      ).rows[0];
    });
    expect(read).toEqual(expect.objectContaining({ expired: null }));
    expect(
      await admin?.rows<{ stamped: boolean }>(
        'SELECT expires_at IS NOT NULL AS stamped FROM platform.idempotency_records WHERE operation = $1',
        [operation],
      ),
    ).toEqual([{ stamped: false }]);
  });

  test('FIX-ID-008 G-ID-008-1: forgetHttpRecordsOf deletes the actor’s HTTP records only; another caller’s and other namespaces stay', async () => {
    const gone = { provider: 'fake', subject: 'forget-me' };
    const kept = { provider: 'fake', subject: 'keep-me' };
    await execute('key-00000701', 'a', undefined, gone);
    await execute('key-00000702', 'b', undefined, gone);
    await execute('key-00000703', 'c', undefined, kept);
    // a consumer marker carrying the same actor text is outside the http namespace
    await admin?.rows(
      "INSERT INTO platform.idempotency_records (operation, idempotency_key, actor_id, status) VALUES ('event-consumer:fixture', 'event-0701', 'fake:forget-me', 'completed')",
    );
    const count = (actorId: string) =>
      admin?.rows<{ n: number }>(
        'SELECT count(*)::int AS n FROM platform.idempotency_records WHERE actor_id = $1',
        [actorId],
      );
    expect(await count('fake:forget-me')).toEqual([{ n: 3 }]);
    expect(await db().transaction((tx) => forgetHttpRecordsOf(tx, [gone]))).toBe(2);
    expect(
      await admin?.rows(
        "SELECT operation FROM platform.idempotency_records WHERE actor_id = 'fake:forget-me'",
      ),
    ).toEqual([{ operation: 'event-consumer:fixture' }]);
    expect(await count('fake:keep-me')).toEqual([{ n: 1 }]);
    // the key is free again for that identity: a new request runs as a first request
    expect(await execute('key-00000701', 'z', undefined, gone)).toMatchObject({
      outcome: 'applied',
    });
  });
});
