import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  type IdentityApi,
  type Principal,
  activeUser,
  sessionAs,
  startIdentityApi,
} from './test-support/identity-api.js';

/**
 * FIX-PLAT-009 over the real pipeline, PostgreSQL and the real Customer & Identity `Authorizer`
 * (plan section 3):
 *
 * - AC-1: a `platform_admin` reads audit events and job failures, paged and filtered; each read
 *   writes exactly one audit row in its own transaction; a read whose audit row cannot be written
 *   returns no rows and leaves nothing.
 * - AC-2: anonymous (401), a registered user with no role, a homeowner, a technician and an
 *   `ops_agent` (403), and a `platform_admin` signed in with one factor (staff rules) are refused,
 *   and none of them writes an audit row.
 * - AC-3: neither path accepts a write method; `job_failures` is unchanged by every read.
 * - Privacy: a stored reason, summaries and a non-uuid resource id holding an e-mail address, a
 *   phone number, a street address, a card-like number and a bearer token never leave through the
 *   response or the read's own audit row.
 */

const AUDIT = '/api/v1/manage/audit';
const FAILURES = '/api/v1/manage/job-failures';
const SECRETS = [
  'jane.doe@example.com',
  '+1 713 555 0100',
  '1234 Elm Street, Richmond TX 77406',
  '4111 1111 1111 1111',
  'Bearer eyJhbGciOiJIUzI1NiJ9.secret-token',
];

describe('FIX-PLAT-009 the staff reads of platform records', () => {
  let api: IdentityApi | undefined;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };
  let admin: Principal;
  let adminId = '';
  let nobody: Principal;
  let homeowner: Principal;
  let technician: Principal;
  let opsAgent: Principal;
  let subject = '';

  const readAudit = (principal: Principal | undefined, query = '') =>
    a().call({
      operationId: 'listAuditEvents',
      method: 'GET',
      path: `${AUDIT}${query}`,
      ...(principal === undefined ? {} : { principal }),
    });
  const readFailures = (principal: Principal | undefined, query = '') =>
    a().call({
      operationId: 'listJobFailures',
      method: 'GET',
      path: `${FAILURES}${query}`,
      ...(principal === undefined ? {} : { principal }),
    });
  const readRows = (actorId: string) =>
    a().admin.rows<{ action: string; after_summary: unknown; resource_type: string | null }>(
      "SELECT action, after_summary, resource_type FROM platform.audit_events WHERE actor_id = $1 AND action IN ('audit-event.list', 'job-failure.list') ORDER BY occurred_at, audit_id",
      [actorId],
    );
  const allReadRows = async () =>
    Number(
      (
        await a().admin.rows<{ n: string }>(
          "SELECT count(*)::text AS n FROM platform.audit_events WHERE action IN ('audit-event.list', 'job-failure.list')",
        )
      )[0]?.n,
    );
  const failureSnapshot = () => a().admin.rows('SELECT * FROM platform.job_failures ORDER BY id');

  async function assignRole(userId: string, roleKey: string): Promise<void> {
    await a().admin.rows(
      "INSERT INTO identity.role_assignments (user_id, role_id, scope_type) SELECT $1, r.id, 'platform' FROM identity.roles r WHERE r.key = $2 AND NOT EXISTS (SELECT 1 FROM identity.role_assignments x WHERE x.user_id = $1 AND x.role_id = r.id AND x.revoked_at IS NULL) RETURNING id",
      [userId, roleKey],
    );
  }

  beforeAll(async () => {
    api = await startIdentityApi({
      // the same people signed in with one factor kind: the staff rules refuse them
      sessions: {
        'one-factor': {
          authenticatedAt: new Date().toISOString(),
          factors: ['email_code'],
          emailVerified: false,
          sessionStartedAt: new Date().toISOString(),
        },
      },
    });
    const first = await activeUser(a());
    admin = first.principal;
    adminId = first.userId;
    await assignRole(adminId, 'platform_admin');
    nobody = (await activeUser(a())).principal;
    const owner = await activeUser(a());
    homeowner = owner.principal;
    await assignRole(owner.userId, 'homeowner');
    // a technician: an organization-scoped role needs an active membership first (ADR-0012 R8)
    const tech = await activeUser(a());
    technician = tech.principal;
    const organizationId = randomUUID();
    await a().admin.rows(
      'INSERT INTO identity.organization_memberships (organization_id, user_id) VALUES ($1, $2) RETURNING id',
      [organizationId, tech.userId],
    );
    await a().admin.rows(
      "INSERT INTO identity.role_assignments (user_id, role_id, scope_type, scope_id) SELECT $1, id, 'organization', $2 FROM identity.roles WHERE key = 'technician' RETURNING id",
      [tech.userId, organizationId],
    );
    // OD-W8-03 B: ops_agent is a platform-scope staff role. FIX-ID-009 seeds it; until then this
    // suite creates it in the test database (no permission links), so the refusal is real either way
    const agent = await activeUser(a());
    opsAgent = agent.principal;
    await a().admin.rows(
      "INSERT INTO identity.roles (key, kind, scope_type) VALUES ('ops_agent', 'staff', 'platform') ON CONFLICT (key) DO NOTHING RETURNING id",
    );
    await assignRole(agent.userId, 'ops_agent');

    // fixtures: audit rows as the owner writes them, one holding sensitive free text
    subject = randomUUID();
    const insert = (
      action: string,
      resourceType: string | null,
      resourceId: string | null,
      reason: string | null,
      summary: unknown,
      seconds: number,
    ) =>
      a().admin.rows(
        `INSERT INTO platform.audit_events (actor_type, actor_id, action, resource_type, resource_id, before_summary, after_summary, reason, request_id, correlation_id, occurred_at)
         VALUES ('user', $1, $2, $3, $4, $5::jsonb, $5::jsonb, $6, $7, $8, timestamptz '2026-01-01T00:00:00Z' + make_interval(secs => $9)) RETURNING audit_id`,
        [
          adminId,
          action,
          resourceType,
          resourceId,
          summary === null ? null : JSON.stringify(summary),
          reason,
          randomUUID(),
          randomUUID(),
          seconds,
        ],
      );
    await insert(
      'fixture.sensitive',
      'work_order',
      subject,
      SECRETS.join(' | '),
      { note: SECRETS },
      1,
    );
    await insert('fixture.sensitive', 'risk_queue', SECRETS[0] ?? '', SECRETS[1] ?? '', null, 2);
    for (let n = 0; n < 55; n += 1)
      await insert('fixture.bulk', 'claim', randomUUID(), null, null, 10 + n);
    await a().admin.rows(
      `INSERT INTO platform.job_failures (job_type, job_id, entity_type, entity_id, last_error_code, attempt_count, first_failed_at, last_failed_at, correlation_id)
       VALUES ('outbox-dispatch', $1, 'DiagnosticCase', $2, 'QUEUE_PUBLISH_FAILED', 5, now(), now(), $3),
              ('retention-expiry', 'resolved-job-failure', NULL, NULL, 'DATABASE_UNAVAILABLE', 1, now(), now() - interval '1 hour', $4) RETURNING id`,
      [randomUUID(), subject, randomUUID(), randomUUID()],
    );
    a().authorizer.useReal();
  });

  afterAll(async () => {
    await api?.close();
  });

  test('AC-2: anonymous, no role, a homeowner, a technician and an ops_agent are refused on both routes, and nothing is audited', async () => {
    const before = await allReadRows();
    expect((await readAudit(undefined)).status).toBe(401);
    expect((await readFailures(undefined)).status).toBe(401);
    for (const principal of [nobody, homeowner, technician, opsAgent]) {
      const audit = await readAudit(principal);
      expect([audit.status, audit.code]).toEqual([403, 'AUTH_FORBIDDEN']);
      const failures = await readFailures(principal);
      expect([failures.status, failures.code]).toEqual([403, 'AUTH_FORBIDDEN']);
    }
    expect(await allReadRows()).toBe(before);
  });

  test('AC-2: a platform_admin signed in with one factor kind is refused by the staff rules, nothing audited', async () => {
    const before = await allReadRows();
    const oneFactor = sessionAs(admin, 'one-factor');
    expect((await readAudit(oneFactor)).code).toBe('AUTH_MULTI_FACTOR_REQUIRED');
    expect((await readFailures(oneFactor)).code).toBe('AUTH_MULTI_FACTOR_REQUIRED');
    expect(await allReadRows()).toBe(before);
  });

  test('AC-1 and privacy: the audit read returns identifiers only, never the free text, and writes one audit row naming the filters', async () => {
    const before = (await readRows(adminId)).length;
    const result = await readAudit(admin, '?action=fixture.sensitive');
    expect(result.status).toBe(200);
    const events = result.data.audit_events as Record<string, unknown>[];
    expect(events.map((event) => event.resource_type)).toEqual(['risk_queue', 'work_order']);
    expect(events[1]).toMatchObject({
      actor_type: 'user',
      actor_id: adminId,
      action: 'fixture.sensitive',
      resource_id: subject,
      reason_recorded: true,
      before_recorded: true,
      after_recorded: true,
      withheld: [],
    });
    expect(events[0]).toMatchObject({ resource_id: null, withheld: ['resource_id'] });
    const text = JSON.stringify(result.body);
    for (const secret of SECRETS) expect(text).not.toContain(secret);
    expect(text).not.toContain('note');
    const rows = await readRows(adminId);
    expect(rows).toHaveLength(before + 1);
    expect(rows.at(-1)).toEqual({
      action: 'audit-event.list',
      resource_type: null,
      after_summary: { filters: { action: 'fixture.sensitive' }, returned: 2, more: false },
    });
    for (const secret of SECRETS) expect(JSON.stringify(rows.at(-1))).not.toContain(secret);
  });

  test('AC-1: filters by resource and pages across the bound, one audit row per page', async () => {
    const bySubject = await readAudit(admin, `?resource_type=work_order&resource_id=${subject}`);
    expect((bySubject.data.audit_events as unknown[]).length).toBe(1);
    const before = (await readRows(adminId)).length;
    const first = await readAudit(admin, '?action=fixture.bulk');
    const firstEvents = first.data.audit_events as { audit_id: string }[];
    expect(firstEvents).toHaveLength(50);
    expect(typeof first.data.next_after).toBe('string');
    const second = await readAudit(
      admin,
      `?action=fixture.bulk&after=${String(first.data.next_after)}`,
    );
    const secondEvents = second.data.audit_events as { audit_id: string }[];
    expect(secondEvents).toHaveLength(5);
    expect(second.data.next_after).toBeNull();
    expect(new Set([...firstEvents, ...secondEvents].map((event) => event.audit_id)).size).toBe(55);
    expect((await readRows(adminId)).length).toBe(before + 2);
    const empty = await readAudit(admin, `?after=${randomUUID()}`);
    expect(empty.data).toEqual({ audit_events: [], next_after: null });
  });

  test('AC-1: the job-failure read shows identifiers, codes and times, withholds a non-uuid job id, filters, audits, and changes no failure', async () => {
    const snapshot = await failureSnapshot();
    const before = (await readRows(adminId)).length;
    const all = await readFailures(admin);
    expect(all.status).toBe(200);
    const failures = all.data.job_failures as Record<string, unknown>[];
    expect(failures.map((row) => row.job_type)).toEqual(['outbox-dispatch', 'retention-expiry']);
    expect(failures[0]).toMatchObject({
      entity_type: 'DiagnosticCase',
      entity_id: subject,
      last_error_code: 'QUEUE_PUBLISH_FAILED',
      attempt_count: 5,
      status: 'open',
      withheld: [],
    });
    expect(failures[1]).toMatchObject({ job_id: null, withheld: ['job_id'] });
    const narrowed = await readFailures(admin, `?entity_type=DiagnosticCase&entity_id=${subject}`);
    expect((narrowed.data.job_failures as unknown[]).length).toBe(1);
    const resolved = await readFailures(admin, '?status=resolved');
    expect(resolved.data.job_failures).toEqual([]);
    const rows = await readRows(adminId);
    expect(rows.slice(before).map((row) => row.action)).toEqual([
      'job-failure.list',
      'job-failure.list',
      'job-failure.list',
    ]);
    expect(rows.at(-1)?.after_summary).toEqual({
      filters: { status: 'resolved' },
      returned: 0,
      more: false,
    });
    expect(await failureSnapshot()).toEqual(snapshot);
  });

  test('a malformed or unknown query parameter is refused before anything is read or written', async () => {
    const before = await allReadRows();
    for (const [query, fields] of [
      ['?actor_id=someone', ['actor_id']],
      ['?resource_type=work_order', ['resource_id', 'resource_type']],
      [
        '?occurred_from=2026-02-01T00:00:00Z&occurred_before=2026-01-01T00:00:00Z',
        ['occurred_before', 'occurred_from'],
      ],
      ['?reason=x', ['query']],
      // review round item 1: inherited names are unknown parameters, not a 500
      ['?constructor=x', ['query']],
      ['?toString=x', ['query']],
      ['?__proto__=x', ['query']],
      // review round item 2: an instant that names no real moment is refused, not rolled over
      ['?occurred_from=2026-02-30T00:00:00Z', ['occurred_from']],
      ['?occurred_before=2026-01-01T24:00:00Z', ['occurred_before']],
      ['?action=a.b&action=c.d', ['action']],
    ] as const) {
      const result = await readAudit(admin, query);
      expect([result.status, result.code], query).toEqual([400, 'PLATFORM_RECORD_QUERY_INVALID']);
      expect((result.body.error as { details: unknown }).details, query).toEqual({ fields });
    }
    for (const query of [
      '?status=parked',
      '?constructor=x',
      '?__proto__=x',
      '?failed_from=2026-02-30T00:00:00Z',
    ]) {
      const failures = await readFailures(admin, query);
      expect([failures.status, failures.code], query).toEqual([
        400,
        'PLATFORM_RECORD_QUERY_INVALID',
      ]);
    }
    expect(await allReadRows()).toBe(before);
  });

  test('D-6: a read whose audit row cannot be written returns no rows, and nothing is recorded', async () => {
    const before = await allReadRows();
    a().faults.onStatement((sql) => {
      if (sql.startsWith('INSERT INTO platform.audit_events'))
        throw new Error('audit write refused');
    });
    try {
      const audit = await readAudit(admin);
      expect(audit.status).toBe(500);
      expect(audit.body.data).toBeUndefined();
      const failures = await readFailures(admin);
      expect(failures.status).toBe(500);
      expect(failures.body.data).toBeUndefined();
    } finally {
      a().faults.onStatement(undefined);
    }
    expect(await allReadRows()).toBe(before);
  });

  test('AC-3: neither path accepts a write method', async () => {
    for (const path of [AUDIT, FAILURES]) {
      for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
        const response = await fetch(`${a().base}${path}`, {
          method,
          headers: { authorization: `Bearer ${admin.token}` },
        });
        const body = (await response.json()) as { error?: { code?: string } };
        // the API answers a wrong method 400 API_METHOD_NOT_ALLOWED (FIX-API-001; the body code is authoritative)
        expect([response.status, body.error?.code], `${method} ${path}`).toEqual([
          400,
          'API_METHOD_NOT_ALLOWED',
        ]);
        expect((body.error as { details?: unknown } | undefined)?.details).toEqual({
          allowed: ['GET'],
        });
      }
    }
  });

  test('D-9: the read indexes exist', async () => {
    const indexes = await a().admin.rows<{ indexname: string }>(
      "SELECT indexname FROM pg_indexes WHERE schemaname = 'platform' AND indexname IN ('audit_events_occurred_idx', 'audit_events_actor_idx', 'audit_events_resource_idx', 'job_failures_last_failed_idx') ORDER BY indexname",
    );
    expect(indexes.map((row) => row.indexname)).toEqual([
      'audit_events_actor_idx',
      'audit_events_occurred_idx',
      'audit_events_resource_idx',
      'job_failures_last_failed_idx',
    ]);
  });
});
