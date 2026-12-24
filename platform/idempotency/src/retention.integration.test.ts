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
import { systemActorId } from '@fixora/platform-events';
import { createLogger, createMemorySink } from '@fixora/platform-observability';
import { readRetentionCutoff } from '@fixora/platform-retention';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import { actorScope, httpOperation, requestFingerprint, runIdempotent } from './http.js';
import {
  CONSUMER_MARKER_RETENTION,
  HTTP_IDEMPOTENCY_RETENTION,
  WEBHOOK_RECEIPT_RETENTION,
  HTTP_RECORD_WINDOW,
} from './retention.js';
import { receiveOnce } from './webhook.js';
import { EXPIRE_HTTP_LEGACY_SQL, EXPIRE_HTTP_STAMPED_SQL, READ_HTTP_RECORD_SQL } from './sql.js';

/**
 * Real PostgreSQL proof of the HTTP idempotency retention class (FIX-DATA-007 AC-04, AC-05) against
 * the dedicated test database named by `DATABASE_URL`, under the shared marker guard; fails closed
 * without it. Applies `0003`, `0004`, `0005` and `0011` (migration `0011` indexes all three tables).
 * Rows are written at controlled ages relative to the database clock.
 */
function testDatabaseUrl(): string {
  const raw = process.env.DATABASE_URL;
  if (raw === undefined || raw === '') {
    throw new Error(
      'DATABASE_URL must name the dedicated integration-test database; the FIX-DATA-007 suite fails closed without it',
    );
  }
  const outcome = databaseSection.fields.DATABASE_URL.spec.parse(raw);
  if (!outcome.ok) throw new Error(`DATABASE_URL ${outcome.reason}`);
  return outcome.value;
}

const WINDOW = { days: 30 } as const;
const actor = { type: 'system', id: systemActorId('retention-expiry') } as const;
const THIRTY_DAYS_SECONDS = 30 * 24 * 60 * 60;

describe('FIX-DATA-007 HTTP idempotency retention against a real PostgreSQL', () => {
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  const db = (): Database => {
    if (database === undefined) throw new Error('database not initialised');
    return database;
  };
  const ta = (): DatabaseTestAdmin => {
    if (admin === undefined) throw new Error('admin not initialised');
    return admin;
  };
  /** One row at a controlled age; `expires` is SQL relative to now(), or null. */
  const insert = (operation: string, key: string, created: string, expires: string | null) =>
    ta().rows(
      `INSERT INTO platform.idempotency_records (operation, idempotency_key, status, created_at, expires_at) VALUES ($1, $2, 'completed', now() - $3::interval, now() + $4::interval)`,
      [operation, key, created, expires],
    );
  const keys = async () =>
    (
      await ta().rows<{ k: string }>(
        "SELECT operation || '|' || idempotency_key AS k FROM platform.idempotency_records ORDER BY (operation || '|' || idempotency_key) COLLATE \"C\"",
      )
    ).map((row) => row.k);
  /** One job batch: the cutoff read once in the batch transaction, then the operation. */
  const expireOnce = (batchSize: number) =>
    db().transaction(async (tx) => {
      const { asOf, cutoff } = await readRetentionCutoff(tx, WINDOW);
      return HTTP_IDEMPOTENCY_RETENTION.expire(tx, { actor, asOf, cutoff, batchSize });
    });
  const oldest = () =>
    db().transaction(async (tx) => {
      const { asOf, cutoff } = await readRetentionCutoff(tx, WINDOW);
      return { asOf, due: await HTTP_IDEMPOTENCY_RETENTION.oldestOverdue(tx, { asOf, cutoff }) };
    });
  const chicago = (tx: Transaction) =>
    tx.query("SELECT set_config('TimeZone', 'America/Chicago', true)");

  beforeAll(async () => {
    database = createDatabase({
      config: { DATABASE_URL: new SecretValue(testDatabaseUrl()) },
      logger: createLogger({
        identity: {
          service_name: 'fixora-worker',
          service_version: 'test',
          environment: 'development',
        },
        sink: createMemorySink(),
      }),
    });
    admin = createDatabaseTestAdmin(database, {
      migrations: [
        migrationSql('0003_outbox-events.sql'),
        migrationSql('0004_idempotency-records.sql'),
        migrationSql('0005_outbox-dispatch.sql'),
        migrationSql('0011_platform-retention.sql'),
      ],
      tables: [
        'platform.scheduled_jobs',
        'platform.job_failures',
        'platform.idempotency_records',
        'platform.outbox_events',
      ],
      functions: ['platform.outbox_events_event_immutable()'],
    });
    await admin.assertDedicated();
    await admin.tearDown();
    await admin.setUp();
  });

  beforeEach(async () => {
    await ta().rows('DELETE FROM platform.idempotency_records');
  });

  afterAll(async () => {
    try {
      await admin?.tearDown();
    } finally {
      await database?.close();
    }
  });

  test('AC-04: an http: record past expires_at is deleted, a younger one kept; consumer and webhook markers are never touched', async () => {
    await insert('http:createThing', 'past', '31 days', '-1 day');
    await insert('http:createThing', 'young', '1 day', '29 days');
    await insert('event-consumer:billing.sync', 'old-null', '2 years', null);
    await insert('webhook:payments.fake', 'old-null', '2 years', null);
    // as a later activation would stamp them: still never deleted or counted by this class
    await insert('event-consumer:billing.sync', 'stamped-past', '2 years', '-1 year');
    await insert('webhook:payments.fake', 'stamped-past', '2 years', '-1 year');

    expect(await expireOnce(100)).toEqual({ deleted: 1 });
    expect(await keys()).toEqual([
      'event-consumer:billing.sync|old-null',
      'event-consumer:billing.sync|stamped-past',
      'http:createThing|young',
      'webhook:payments.fake|old-null',
      'webhook:payments.fake|stamped-past',
    ]);
    expect((await oldest()).due).toBeNull();
    // deleting again with the same cutoff deletes nothing
    expect(await expireOnce(100)).toEqual({ deleted: 0 });
    const markers = await ta().rows<{ n: string }>(
      "SELECT count(*)::text AS n FROM platform.idempotency_records WHERE operation NOT LIKE 'http:%'",
    );
    expect(markers[0]?.n).toBe('4');
  });

  test('FIX-ID-004 D13: CONSUMER_MARKER_RETENTION deletes only stamped event-consumer markers past their expiry', async () => {
    await insert('event-consumer:billing.sync', 'stamped-past', '31 days', '-1 day');
    await insert('event-consumer:billing.sync', 'stamped-young', '1 day', '29 days');
    await insert('event-consumer:billing.sync', 'old-null', '2 years', null);
    await insert('http:createThing', 'past', '31 days', '-1 day');
    await insert('webhook:payments.fake', 'stamped-past', '2 years', '-1 year');
    const expire = () =>
      db().transaction(async (tx) => {
        const { asOf, cutoff } = await readRetentionCutoff(tx, WINDOW);
        return {
          overdue: await CONSUMER_MARKER_RETENTION.oldestOverdue(tx, { asOf, cutoff }),
          result: await CONSUMER_MARKER_RETENTION.expire(tx, {
            actor,
            asOf,
            cutoff,
            batchSize: 100,
          }),
        };
      });
    const first = await expire();
    expect(first.overdue).toBeInstanceOf(Date);
    expect(first.result).toEqual({ deleted: 1 });
    expect(await keys()).toEqual([
      'event-consumer:billing.sync|old-null',
      'event-consumer:billing.sync|stamped-young',
      'http:createThing|past',
      'webhook:payments.fake|stamped-past',
    ]);
    expect(await expire()).toEqual({ overdue: null, result: { deleted: 0 } });
    await expect(
      db().transaction(async (tx) => {
        const { asOf, cutoff } = await readRetentionCutoff(tx, WINDOW);
        return CONSUMER_MARKER_RETENTION.expire(tx, {
          actor: { type: 'system', id: systemActorId('customer-identity.property-created') },
          asOf,
          cutoff,
          batchSize: 1,
        });
      }),
    ).rejects.toBeInstanceOf(TypeError);
  });

  test('G-COM-006-2: WEBHOOK_RECEIPT_RETENTION deletes only stamped payment receipts past their expiry', async () => {
    await insert('webhook:payments.fake', 'stamped-past', '31 days', '-1 day');
    await insert('webhook:payments.fake', 'stamped-past-2', '32 days', '-2 days');
    await insert('webhook:payments.fake', 'stamped-young', '1 day', '29 days');
    await insert('webhook:payments.fake', 'old-null', '2 years', null);
    await insert('webhook:messaging.resend', 'stamped-past', '2 years', '-1 year');
    await insert('webhook:integrations.partner', 'stamped-past', '2 years', '-1 year');
    await insert('event-consumer:billing.sync', 'stamped-past', '31 days', '-1 day');
    await insert('http:createThing', 'past', '31 days', '-1 day');
    const expire = (batchSize: number, by = actor) =>
      db().transaction(async (tx) => {
        const { asOf, cutoff } = await readRetentionCutoff(tx, WINDOW);
        return {
          overdue: await WEBHOOK_RECEIPT_RETENTION.oldestOverdue(tx, { asOf, cutoff }),
          result: await WEBHOOK_RECEIPT_RETENTION.expire(tx, {
            actor: by,
            asOf,
            cutoff,
            batchSize,
          }),
        };
      });
    const first = await expire(1);
    expect(first.overdue).toBeInstanceOf(Date);
    expect(first.result).toEqual({ deleted: 1 });
    expect((await expire(100)).result).toEqual({ deleted: 1 });
    expect(await expire(100)).toEqual({ overdue: null, result: { deleted: 0 } });
    expect(await keys()).toEqual([
      'event-consumer:billing.sync|stamped-past',
      'http:createThing|past',
      'webhook:integrations.partner|stamped-past',
      'webhook:messaging.resend|stamped-past',
      'webhook:payments.fake|old-null',
      'webhook:payments.fake|stamped-young',
    ]);
    await expect(
      expire(1, { type: 'system', id: systemActorId('customer-identity.property-created') }),
    ).rejects.toBeInstanceOf(TypeError);
  });

  test('G-COM-006-2: a payment receipt is stamped 30 days (720 hours) ahead, also in a non-UTC session; an email or partner receipt is not', async () => {
    const receive = (source: string) =>
      db().transaction(async (tx) => {
        await chicago(tx);
        return receiveOnce(tx, { source, eventId: 'evt_stamp', fingerprint: 'a'.repeat(64) }, () =>
          Promise.resolve('done'),
        );
      });
    for (const source of ['payments.fake', 'messaging.resend', 'integrations.partner']) {
      expect(await receive(source)).toMatchObject({ outcome: 'applied' });
    }
    expect(
      await ta().rows(
        "SELECT operation, extract(epoch FROM expires_at - created_at)::int AS seconds FROM platform.idempotency_records WHERE idempotency_key = 'evt_stamp' ORDER BY operation",
      ),
    ).toEqual([
      { operation: 'webhook:integrations.partner', seconds: null },
      { operation: 'webhook:messaging.resend', seconds: null },
      { operation: 'webhook:payments.fake', seconds: 720 * 3600 },
    ]);
  });

  test('AC-05: a claim stamps expires_at exactly 30 days (720 hours) after creation, also in a non-UTC session', async () => {
    const fingerprint = requestFingerprint({
      method: 'POST',
      operationId: 'createThing',
      params: {},
      query: [],
      body: { a: 1 },
    });
    const who = { provider: 'fake', subject: 'user-1' };
    for (const key of ['key-00000501', 'key-00000502']) {
      await db().transaction(async (tx) => {
        if (key === 'key-00000502') await chicago(tx);
        return runIdempotent(tx, { operationId: 'createThing', key, actor: who, fingerprint }, () =>
          Promise.resolve({ status: 201 }),
        );
      });
    }
    const rows = await ta().rows<{ key: string; seconds: number }>(
      'SELECT idempotency_key AS key, extract(epoch FROM expires_at - created_at)::int AS seconds FROM platform.idempotency_records ORDER BY idempotency_key COLLATE "C"',
    );
    expect(rows).toEqual([
      { key: `${actorScope(who)}:key-00000501`, seconds: THIRTY_DAYS_SECONDS },
      { key: `${actorScope(who)}:key-00000502`, seconds: THIRTY_DAYS_SECONDS },
    ]);
    expect(httpOperation('createThing')).toBe('http:createThing');
    expect(HTTP_RECORD_WINDOW).toEqual({ years: 0, days: 30 });
  });

  test('AC-05: records written before FIX-DATA-007 (null expires_at) expire 30 days after creation', async () => {
    await insert('http:createThing', 'legacy-31', '31 days', null);
    await insert('http:createThing', 'legacy-29', '29 days', null);
    const before = await oldest();
    expect(before.due).not.toBeNull();
    // the 31-day record became due one day ago
    expect(before.asOf.getTime() - (before.due?.getTime() ?? 0)).toBeGreaterThanOrEqual(
      24 * 60 * 60 * 1000 - 1000,
    );
    expect(await expireOnce(100)).toEqual({ deleted: 1 });
    expect(await keys()).toEqual(['http:createThing|legacy-29']);
    expect((await oldest()).due).toBeNull();
  });

  test('batches are bounded: stamped records first, then legacy ones, until nothing is left', async () => {
    for (let i = 1; i <= 5; i += 1) {
      await insert('http:createThing', `stamped-${String(i)}`, '40 days', `-${String(i)} days`);
    }
    await insert('http:createThing', 'legacy-1', '35 days', null);
    await insert('http:createThing', 'legacy-2', '36 days', null);
    expect(await expireOnce(3)).toEqual({ deleted: 3 });
    expect(await expireOnce(3)).toEqual({ deleted: 3 });
    expect(await keys()).toEqual(['http:createThing|legacy-1']);
    expect(await expireOnce(3)).toEqual({ deleted: 1 });
    expect(await expireOnce(3)).toEqual({ deleted: 0 });
  });

  test('D3: in a session in America/Chicago the expired flag and the job cutoff agree on exactly 720 hours', async () => {
    await db().transaction(async (tx) => {
      await chicago(tx);
      await tx.query(
        "INSERT INTO platform.idempotency_records (operation, idempotency_key, status, created_at) VALUES ('http:createThing', 'at-boundary', 'completed', now() - interval '720 hours'), ('http:createThing', 'one-ms-past', 'completed', now() - interval '720 hours' - interval '1 millisecond'), ('http:createThing', 'one-second-inside', 'completed', now() - interval '720 hours' + interval '1 second')",
      );
      const flag = async (key: string) =>
        (
          await tx.query<{ expired: boolean }>(READ_HTTP_RECORD_SQL, [
            'http:createThing',
            key,
            HTTP_RECORD_WINDOW?.years ?? null,
            HTTP_RECORD_WINDOW?.days ?? null,
          ])
        ).rows[0]?.expired;
      expect(await flag('at-boundary')).toBe(true);
      expect(await flag('one-ms-past')).toBe(true);
      expect(await flag('one-second-inside')).toBe(false);
      const { asOf, cutoff } = await readRetentionCutoff(tx, WINDOW);
      expect(asOf.getTime() - cutoff.getTime()).toBe(THIRTY_DAYS_SECONDS * 1000);
      // A Date carries milliseconds, the database microseconds: the cutoff the job passes is never
      // later than the database's, so a record still inside its window is never deleted. The record
      // exactly at the boundary is expired for runIdempotent at once and deleted by a later batch.
      await tx.query(
        "DELETE FROM platform.idempotency_records WHERE idempotency_key = 'at-boundary'",
      );
      expect(
        await HTTP_IDEMPOTENCY_RETENTION.expire(tx, { actor, asOf, cutoff, batchSize: 10 }),
      ).toEqual({ deleted: 1 });
      const left = await tx.query<{ key: string }>(
        'SELECT idempotency_key AS key FROM platform.idempotency_records',
      );
      expect(left.rows).toEqual([{ key: 'one-second-inside' }]);
    });
  });

  test('both delete scans are served by their partial index', async () => {
    const plan = async (sql: string, params: readonly (string | number)[]) =>
      db().transaction(async (tx) => {
        await tx.query("SELECT set_config('enable_seqscan', 'off', true)");
        const result = await tx.query<{ 'QUERY PLAN': unknown }>(
          `EXPLAIN (FORMAT JSON) ${sql}`,
          params,
        );
        return JSON.stringify(result.rows[0]?.['QUERY PLAN']);
      });
    // Under a C-collation database (a bytewise locale) PostgreSQL may serve `operation LIKE
    // 'http:%'` from the primary key's (operation, idempotency_key) btree as a prefix range, and it
    // may judge that cheaper on a small table. Under the en_US collation family that CI and Railway
    // use, LIKE cannot use that btree, so the partial index is the only index path. Either way no
    // sequential scan serves the delete, which is the property this test protects.
    const bytewise = await db().transaction(async (tx) => {
      const result = await tx.query<{ datcollate: string }>(
        'SELECT datcollate FROM pg_database WHERE datname = current_database()',
      );
      return ['C', 'POSIX'].includes(result.rows[0]?.datcollate ?? '');
    });
    const servedBy = (planText: string, partialIndex: string) => {
      expect(planText).not.toContain('"Seq Scan"');
      const indexes = bytewise ? [partialIndex, 'idempotency_records_pkey'] : [partialIndex];
      expect(indexes.some((index) => planText.includes(index))).toBe(true);
    };
    const now = new Date().toISOString();
    servedBy(await plan(EXPIRE_HTTP_STAMPED_SQL, [now, 10]), 'idempotency_records_expires_idx');
    servedBy(
      await plan(EXPIRE_HTTP_LEGACY_SQL, [now, 10]),
      'idempotency_records_http_unexpired_idx',
    );
  });
});
