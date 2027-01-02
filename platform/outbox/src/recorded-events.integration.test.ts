import { randomUUID } from 'node:crypto';

import { SecretValue } from '@fixora/platform-config';
import { type Database, createDatabase, databaseSection } from '@fixora/platform-database';
import {
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
  migrationSql,
} from '@fixora/platform-database/testing';
import { createLogger, createMemorySink } from '@fixora/platform-observability';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import { readNewestRecordedEventOfTypes, readRecordedEventsOfTypes } from './recorded-events.js';

/**
 * Real PostgreSQL proof of the FIX-INT-004 replay read (plan D-6) against the dedicated test
 * database named by `DATABASE_URL`, under the shared marker guard; fails closed without it. Rows are
 * written at controlled instants (some sharing a millisecond, differing below it); the order, the
 * type filter, the keyset and the head are checked on the real statements, and the read changes no
 * row.
 */
function testDatabaseUrl(): string {
  const raw = process.env.DATABASE_URL;
  if (raw === undefined || raw === '') {
    throw new Error(
      'DATABASE_URL must name the dedicated integration-test database; the FIX-INT-004 recorded-events read suite fails closed without it',
    );
  }
  const outcome = databaseSection.fields.DATABASE_URL.spec.parse(raw);
  if (!outcome.ok) throw new Error(`DATABASE_URL ${outcome.reason}`);
  return outcome.value;
}

const ID = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const A = 'fixora.diagnosis_ai.safety_escalated';
const B = 'fixora.marketplace_fulfillment.job_offered';
const OTHER = 'fixora.trust_risk.claim_closed';
const MARKET = randomUUID();

describe('FIX-INT-004 D-6: readRecordedEventsOfTypes over PostgreSQL', () => {
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  const db = (): Database => {
    if (database === undefined) throw new Error('database not open');
    return database;
  };
  const adm = (): DatabaseTestAdmin => {
    if (admin === undefined) throw new Error('admin not ready');
    return admin;
  };

  /** A row at `2026-12-01T10:00:00Z` plus `micros`, published or not. */
  const insert = (
    n: number,
    eventType: string,
    micros: number,
    change: { readonly published?: boolean; readonly marketId?: string | null } = {},
  ) =>
    adm().rows(
      `INSERT INTO platform.outbox_events (id, event_type, event_version, aggregate_type, aggregate_id, payload_json, metadata_json, occurred_at, recorded_at, correlation_id, causation_id, market_id, actor_type, actor_id, published_at)
       VALUES ($1, $2, 1, 'Probe', $3, '{"user_id":"never read"}', '{}',
               timestamptz '2026-12-01T10:00:00Z' + make_interval(secs => $4::double precision / 1000000),
               timestamptz '2026-12-02T10:00:00Z', $5, NULL, $6, 'user', $7,
               CASE WHEN $8 THEN timestamptz '2026-12-02T10:00:01Z' END) RETURNING id`,
      [
        ID(n),
        eventType,
        randomUUID(),
        micros,
        randomUUID(),
        change.marketId ?? null,
        randomUUID(),
        change.published ?? true,
      ],
    );
  const read = (options: Parameters<typeof readRecordedEventsOfTypes>[1]) =>
    db().transaction((tx) => readRecordedEventsOfTypes(tx, options));
  const snapshot = () => adm().rows('SELECT * FROM platform.outbox_events ORDER BY id');

  beforeAll(async () => {
    database = createDatabase({
      lockWaitMs: 'none',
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
        migrationSql('0005_outbox-dispatch.sql'),
        migrationSql('0022_outbox-redispatch.sql'),
      ],
      tables: ['platform.job_failures', 'platform.outbox_events'],
      functions: ['platform.outbox_events_event_immutable()'],
    });
    await admin.assertDedicated();
    await admin.tearDown();
    await admin.setUp();
  });

  beforeEach(async () => {
    await adm().rows('DELETE FROM platform.outbox_events');
  });

  afterAll(async () => {
    try {
      await admin?.tearDown();
    } finally {
      await database?.close();
    }
  });

  test('source order is the instant to the millisecond, then the id; other types are left out; an unpublished row is read; nothing changes', async () => {
    // 5 and 2 share a millisecond (they differ below it): the id decides, as a Date can resume
    await insert(5, A, 2_000_100);
    await insert(2, B, 2_000_900, { marketId: MARKET });
    await insert(9, A, 1_000_000, { published: false });
    await insert(7, OTHER, 500_000);
    await insert(1, B, 3_000_000);
    const before = await snapshot();
    const all = await read({ eventTypes: [A, B], limit: 10 });
    expect(all.map((e) => e.eventId)).toEqual([ID(9), ID(2), ID(5), ID(1)]);
    expect(all[1]).toEqual({
      eventId: ID(2),
      eventType: B,
      occurredAt: new Date('2026-12-01T10:00:02.000Z'),
      marketId: MARKET,
    });
    expect(Object.keys(all[0] ?? {}).sort()).toEqual([
      'eventId',
      'eventType',
      'marketId',
      'occurredAt',
    ]);
    expect((await read({ eventTypes: [A], limit: 10 })).map((e) => e.eventId)).toEqual([
      ID(9),
      ID(5),
    ]);
    expect(await snapshot()).toEqual(before);
  });

  test('paging by the returned position visits every row once, with no gap inside a shared millisecond', async () => {
    await insert(5, A, 2_000_100);
    await insert(2, B, 2_000_900);
    await insert(3, A, 2_000_500);
    await insert(9, A, 1_000_000);
    await insert(1, B, 3_000_000);
    const seen: string[] = [];
    let after: { occurredAt: Date; eventId: string } | undefined;
    for (;;) {
      const page = await read({
        eventTypes: [A, B],
        limit: 2,
        ...(after === undefined ? {} : { after }),
      });
      seen.push(...page.map((e) => e.eventId));
      const last = page.at(-1);
      if (last === undefined || page.length < 2) break;
      after = { occurredAt: last.occurredAt, eventId: last.eventId };
    }
    expect(seen).toEqual([ID(9), ID(2), ID(3), ID(5), ID(1)]);
  });

  test('the head is the last row of the source order, and undefined with no row of the types', async () => {
    const head = () =>
      db().transaction((tx) => readNewestRecordedEventOfTypes(tx, { eventTypes: [A, B] }));
    expect(await head()).toBeUndefined();
    await insert(7, OTHER, 9_000_000);
    expect(await head()).toBeUndefined();
    await insert(5, A, 2_000_100);
    await insert(2, B, 2_000_900);
    expect(await head()).toEqual({
      eventId: ID(5),
      occurredAt: new Date('2026-12-01T10:00:02.000Z'),
    });
    const all = await read({ eventTypes: [A, B], limit: 10 });
    expect(all.at(-1)?.eventId).toBe((await head())?.eventId);
  });
});
