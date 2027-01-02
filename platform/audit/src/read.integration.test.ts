import { SecretValue } from '@fixora/platform-config';
import { type Database, createDatabase, databaseSection } from '@fixora/platform-database';
import {
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
  migrationSql,
} from '@fixora/platform-database/testing';
import { createLogger, createMemorySink } from '@fixora/platform-observability';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import { PLATFORM_READ_PAGE_LIMIT, listAuditEventPage } from './read.js';

/**
 * Real PostgreSQL proof of the FIX-PLAT-009 audit read port (plan D-1, D-2, D-4, D-5) against the
 * dedicated test database named by `DATABASE_URL`, under the shared marker guard; fails closed
 * without it. Applies `0002`. Rows are inserted as the table owner with controlled times, so the
 * order, the filters, the keyset and the field rules are checked on the real statement; the free
 * text of a row never appears in what the port returns, and the read changes no row.
 */
function testDatabaseUrl(): string {
  const raw = process.env.DATABASE_URL;
  if (raw === undefined || raw === '') {
    throw new Error(
      'DATABASE_URL must name the dedicated integration-test database; the FIX-PLAT-009 audit read suite fails closed without it',
    );
  }
  const outcome = databaseSection.fields.DATABASE_URL.spec.parse(raw);
  if (!outcome.ok) throw new Error(`DATABASE_URL ${outcome.reason}`);
  return outcome.value;
}

const ID = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const ACTOR_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ACTOR_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const SECRETS = [
  'jane.doe@example.com',
  '+1 713 555 0100',
  '1234 Elm Street, Richmond TX 77406',
  '4111 1111 1111 1111',
  'Bearer eyJhbGciOiJIUzI1NiJ9.secret',
];

describe('FIX-PLAT-009 listAuditEventPage over PostgreSQL', () => {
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

  /** One row at `base + seconds`, as the owner writes it (the append-only triggers allow INSERT). */
  const insert = (
    n: number,
    seconds: number,
    change: {
      readonly actor?: string;
      readonly action?: string;
      readonly resourceType?: string | null;
      readonly resourceId?: string | null;
      readonly reason?: string | null;
      readonly summary?: unknown;
    } = {},
  ) =>
    adm().rows(
      `INSERT INTO platform.audit_events (audit_id, actor_type, actor_id, action, resource_type, resource_id, before_summary, after_summary, reason, request_id, correlation_id, occurred_at)
       VALUES ($1, 'user', $2, $3, $4, $5, $6::jsonb, $6::jsonb, $7, $8, $9, timestamptz '2026-11-28T12:00:00Z' + make_interval(secs => $10)) RETURNING audit_id`,
      [
        ID(n),
        change.actor ?? ACTOR_A,
        change.action ?? 'case.close',
        change.resourceType === undefined ? 'work_order' : change.resourceType,
        change.resourceId === undefined ? ID(1000 + n) : change.resourceId,
        change.summary === undefined ? null : JSON.stringify(change.summary),
        change.reason ?? null,
        ID(2000 + n),
        ID(3000 + n),
        seconds,
      ],
    );
  const page = (query: Parameters<typeof listAuditEventPage>[1]) =>
    db().transaction((tx) => listAuditEventPage(tx, query));
  const count = async () =>
    Number(
      (await adm().rows<{ n: string }>('SELECT count(*)::text AS n FROM platform.audit_events'))[0]
        ?.n,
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
      migrations: [migrationSql('0002_audit-events.sql')],
      tables: ['platform.audit_events'],
      functions: ['platform.audit_events_append_only()'],
    });
    await admin.assertDedicated();
    await admin.tearDown();
    await admin.setUp();
  });

  beforeEach(async () => {
    // the table is append-only even for its owner; a fresh table per test is the only clean slate
    await adm().tearDown();
    await adm().setUp();
  });

  afterAll(async () => {
    try {
      await admin?.tearDown();
    } finally {
      await database?.close();
    }
  });

  test('newest first; free text never returned, only whether it was recorded; the read changes no row', async () => {
    await insert(1, 1);
    await insert(2, 2, { reason: SECRETS.join(' / '), summary: { note: SECRETS } });
    await insert(3, 2);
    const before = await count();
    const result = await page({});
    expect(result.rows.map((row) => row.auditId)).toEqual([ID(3), ID(2), ID(1)]);
    const [, second] = result.rows;
    expect(second).toMatchObject({
      reasonRecorded: true,
      beforeRecorded: true,
      afterRecorded: true,
      actorId: ACTOR_A,
      resourceType: 'work_order',
      resourceId: ID(1002),
      correlationId: ID(3002),
      occurredAt: '2026-11-28T12:00:02.000Z',
      withheld: [],
    });
    expect(result.rows[0]).toMatchObject({ reasonRecorded: false, beforeRecorded: false });
    const text = JSON.stringify(result);
    for (const secret of SECRETS) expect(text).not.toContain(secret);
    expect(text).not.toContain('note');
    expect(await count()).toBe(before);
  });

  test('a resource id that is not a uuid is withheld; the type stays', async () => {
    await insert(1, 1, { resourceType: 'risk_queue', resourceId: 'jane.doe@example.com' });
    const [row] = (await page({})).rows;
    expect(row).toMatchObject({
      resourceType: 'risk_queue',
      resourceId: null,
      withheld: ['resource_id'],
    });
    expect(JSON.stringify(row)).not.toContain('jane.doe');
  });

  test('each filter narrows exactly; the time window is from inclusive, before exclusive', async () => {
    await insert(1, 1, { actor: ACTOR_A, action: 'case.close', resourceId: ID(500) });
    await insert(2, 2, { actor: ACTOR_B, action: 'case.open', resourceId: ID(500) });
    await insert(3, 3, { actor: ACTOR_B, action: 'case.close', resourceId: ID(501) });
    await insert(4, 4, {
      actor: ACTOR_A,
      action: 'case.close',
      resourceType: 'claim',
      resourceId: ID(500),
    });
    const ids = async (query: Parameters<typeof listAuditEventPage>[1]) =>
      (await page(query)).rows.map((row) => row.auditId);
    expect(await ids({ actorId: ACTOR_B })).toEqual([ID(3), ID(2)]);
    expect(await ids({ action: 'case.close' })).toEqual([ID(4), ID(3), ID(1)]);
    expect(await ids({ resource: { type: 'work_order', id: ID(500) } })).toEqual([ID(2), ID(1)]);
    expect(
      await ids({
        occurredFrom: new Date('2026-11-28T12:00:02Z'),
        occurredBefore: new Date('2026-11-28T12:00:04Z'),
      }),
    ).toEqual([ID(3), ID(2)]);
    expect(
      await ids({
        actorId: ACTOR_A,
        action: 'case.close',
        resource: { type: 'claim', id: ID(500) },
      }),
    ).toEqual([ID(4)]);
  });

  test('keyset paging walks every row once across the bound, ties broken by id; an unknown cursor is an empty page', async () => {
    const total = PLATFORM_READ_PAGE_LIMIT + 7;
    // two rows per second, so the order needs the id tie-break
    for (let n = 1; n <= total; n += 1) await insert(n, Math.ceil(n / 2));
    const first = await page({});
    expect(first.rows).toHaveLength(PLATFORM_READ_PAGE_LIMIT);
    expect(first.nextAfter).not.toBeNull();
    const second = await page({ after: first.nextAfter ?? '' });
    expect(second.rows).toHaveLength(7);
    expect(second.nextAfter).toBeNull();
    const walked = [...first.rows, ...second.rows].map((row) => row.auditId);
    expect(new Set(walked).size).toBe(total);
    expect(walked).toEqual(Array.from({ length: total }, (_, i) => ID(total - i)));
    expect((await page({ after: ID(99_999) })).rows).toEqual([]);
  });
});
