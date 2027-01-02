import { randomUUID } from 'node:crypto';

import type { Database } from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
  recordTransactionWrites,
} from '@fixora/platform-database/testing';
import { readAuditEvents } from '@fixora/platform-audit/testing';
import { readOutboxEvents } from '@fixora/platform-outbox/testing';
import { runWithContext } from '@fixora/platform-observability';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  type Harness,
  createHarness,
  userAt,
  valueOf,
} from '../commands/application-integration.test-support.js';
import { connectTestDatabase } from '../../infrastructure/repositories/identity.test-support.js';

/**
 * FIX-ID-009 staff administration reads against a real PostgreSQL (plan decisions D-6 to D-9;
 * founder round 23, OD-W8-06 option A): the user and role-assignment reads answer identifiers,
 * status and assignments only; a contact address appears only in the reveal; every read writes
 * exactly one audit row naming counts and filters, never an address; an unknown user and a bad
 * filter write nothing. Each test uses fresh addresses, so a scan finds only its own runs.
 */

const USER_KEYS = [
  'created_at',
  'erased',
  'role_assignments',
  'status',
  'status_changed_at',
  'user_id',
  'version',
];

describe('FIX-ID-009 staff administration reads', () => {
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  let harness: Harness | undefined;
  const h = (): Harness => {
    if (harness === undefined) throw new Error('harness not initialised');
    return harness;
  };
  const db = (): Database => {
    if (database === undefined) throw new Error('database not initialised');
    return database;
  };
  const as = (userId: string) => ({ type: 'user' as const, userId });
  const sql = <Row extends Record<string, unknown>>(
    text: string,
    params: readonly unknown[] = [],
  ) => db().transaction(async (tx) => [...(await tx.query<Row>(text, params as never)).rows]);
  const newAddress = () => `person-${randomUUID()}@example.test`;
  /** The audit rows of the staff reads and role changes `actor` wrote (registration rows aside). */
  const auditsOf = async (actor: string) =>
    (await readAuditEvents(db(), { actorId: actor })).filter((entry) =>
      /^identity\.(user\.(list|read|find_by_email|contact_reveal)|role_assignment\.list|role_change\.)/.test(
        entry.action,
      ),
    );
  const rejection = async (promise: Promise<unknown>) => {
    try {
      await promise;
    } catch (error) {
      return error as { readonly code?: string; readonly details?: unknown };
    }
    throw new Error('expected a rejection');
  };
  const staff = async (): Promise<string> => {
    const user = await userAt(h(), 'ACTIVE');
    await sql(
      "INSERT INTO identity.role_assignments (user_id, role_id, scope_type) SELECT $1, id, 'platform' FROM identity.roles WHERE key = 'platform_admin' RETURNING id",
      [user.userId],
    );
    return user.userId;
  };
  const personWithAddress = async (address: string): Promise<string> => {
    const user = await userAt(h(), 'ACTIVE');
    valueOf(
      await h().run((tx) =>
        h().app.commands.setContactAddress(tx, {
          actor: as(user.userId),
          channel: 'email',
          body: { address },
        }),
      ),
    );
    return user.userId;
  };

  /** The staff reads run inside a request, whose correlation their audit row carries. */
  const inRequest = async <T>(read: () => Promise<T>): Promise<T> =>
    runWithContext({ correlation_id: randomUUID(), request_id: `request-${randomUUID()}` }, read);

  beforeAll(async () => {
    database = connectTestDatabase();
    admin = createDatabaseTestAdmin(database, {
      applyBundledMigrations: true,
      tables: BUNDLED_MIGRATION_TABLES,
      functions: BUNDLED_MIGRATION_FUNCTIONS,
    });
    await admin.assertDedicated();
    await admin.tearDown();
    await admin.setUp();
    harness = createHarness(recordTransactionWrites(database));
  });
  afterAll(async () => {
    try {
      await admin?.tearDown();
    } finally {
      await database?.close();
    }
  });

  test('D-6, D-9: ListUsers and GetUser answer identifiers, status and active assignments only, one audit row each', async () => {
    const reader = await staff();
    const address = newAddress();
    const person = await personWithAddress(address);
    const { app } = h();

    const listed = await inRequest(() =>
      app.queries.listUsers({ actor: as(reader), role_key: 'platform_admin' }),
    );
    expect(listed.users.map((user) => user.user_id)).toContain(reader);
    expect(listed.users.map((user) => user.user_id)).not.toContain(person);
    for (const user of listed.users) {
      expect(Object.keys(user).sort()).toEqual(USER_KEYS);
      expect(user.role_assignments.map((assignment) => assignment.role_key)).toContain(
        'platform_admin',
      );
    }

    const read = await inRequest(() => app.queries.getUser({ actor: as(reader), userId: person }));
    expect(Object.keys(read).sort()).toEqual(USER_KEYS);
    expect(read).toMatchObject({ user_id: person, status: 'ACTIVE', erased: false });
    expect(read.role_assignments.map((assignment) => Object.keys(assignment).sort())).toEqual([
      ['assigned_at', 'role_assignment_id', 'role_key', 'role_kind', 'scope'],
    ]);
    expect(read.role_assignments[0]).toMatchObject({
      role_key: 'homeowner',
      role_kind: 'customer',
      scope: { type: 'platform' },
    });
    // no address in either answer
    expect(JSON.stringify([listed, read])).not.toContain(address);

    const audits = await auditsOf(reader);
    expect(audits.map((entry) => [entry.action, entry.resource_type, entry.resource_id])).toEqual([
      ['identity.user.list', null, null],
      ['identity.user.read', 'user', person],
    ]);
    expect(audits[0]?.after_summary).toEqual({
      count: listed.users.length,
      status: null,
      role_key: 'platform_admin',
    });
    expect(JSON.stringify(audits)).not.toContain(address);
  });

  test('D-6: pages are keyset pages by id; a bad filter, limit or cursor and an unknown user write nothing', async () => {
    const reader = await staff();
    await userAt(h(), 'ACTIVE');
    await userAt(h(), 'ACTIVE');
    const { app } = h();
    const first = await inRequest(() =>
      app.queries.listUsers({ actor: as(reader), status: 'ACTIVE', limit: '2' }),
    );
    expect(first.users).toHaveLength(2);
    expect(first.next_after).toBe(first.users[1]?.user_id);
    const next = await inRequest(() =>
      app.queries.listUsers({
        actor: as(reader),
        status: 'ACTIVE',
        limit: '2',
        after: first.next_after,
      }),
    );
    expect(next.users.map((user) => user.user_id)).not.toContain(first.users[0]?.user_id);
    expect(next.users.every((user) => user.user_id > (first.next_after ?? ''))).toBe(true);
    const before = (await auditsOf(reader)).length;
    for (const [input, field] of [
      [{ limit: '0' }, 'limit'],
      [{ limit: '51' }, 'limit'],
      [{ limit: 'x' }, 'limit'],
      [{ status: 'GONE' }, 'status'],
      [{ role_key: 'Not A Key' }, 'role_key'],
      [{ after: 'nope' }, 'after'],
    ] as const) {
      const refused = await rejection(
        inRequest(() => app.queries.listUsers({ actor: as(reader), ...input })),
      );
      expect([refused.code, refused.details]).toEqual([
        'IDENTITY_REQUEST_INVALID',
        { fields: [field] },
      ]);
    }
    expect(
      (
        await rejection(
          inRequest(() => app.queries.getUser({ actor: as(reader), userId: randomUUID() })),
        )
      ).code,
    ).toBe('IDENTITY_USER_NOT_FOUND');
    expect(
      (
        await rejection(
          app.queries.revealUserContactDetails({
            actor: as(reader),
            userId: randomUUID(),
            body: { reason: 'Checking a case' },
          }),
        )
      ).code,
    ).toBe('IDENTITY_USER_NOT_FOUND');
    expect((await auditsOf(reader)).length).toBe(before);
  });

  test('D-7, G-ID-009-6: FindUsersByEmail matches a verified stored address exactly and answers no address; the audit row holds a count', async () => {
    const reader = await staff();
    const address = newAddress();
    const person = await personWithAddress(address);
    const { app } = h();
    const unverified = await inRequest(() =>
      app.queries.findUsersByEmail({ actor: as(reader), body: { email: address } }),
    );
    expect(unverified.users).toEqual([]);
    expect(
      await sql(
        "UPDATE identity.contact_addresses SET state = 'VERIFIED', verified_at = now(), version = version + 1 WHERE user_id = $1 AND state = 'UNVERIFIED' RETURNING id",
        [person],
      ),
    ).toHaveLength(1);
    await personWithAddress(address);
    const found = await inRequest(() =>
      app.queries.findUsersByEmail({
        actor: as(reader),
        body: { email: address },
      }),
    );
    expect(found.users.map((user) => user.user_id)).toEqual([person]);
    expect(Object.keys(found.users[0] ?? {}).sort()).toEqual(USER_KEYS);
    expect(JSON.stringify(found)).not.toContain(address);
    const other = await inRequest(() =>
      app.queries.findUsersByEmail({
        actor: as(reader),
        body: { email: address.toUpperCase() },
      }),
    );
    expect(other.users).toEqual([]);
    for (const body of [{}, { email: 'a b@x.test' }, { email: address, extra: 1 }, 'text']) {
      expect(
        (
          await rejection(
            inRequest(() => app.queries.findUsersByEmail({ actor: as(reader), body })),
          )
        ).code,
      ).toBe('IDENTITY_REQUEST_INVALID');
    }
    const audits = await auditsOf(reader);
    expect(audits.map((entry) => [entry.action, entry.after_summary])).toEqual([
      ['identity.user.find_by_email', { count: 0, user_ids: [] }],
      // review m-4: the matched internal ids (FD-14 statement 3), never the address
      ['identity.user.find_by_email', { count: 1, user_ids: [person] }],
      ['identity.user.find_by_email', { count: 0, user_ids: [] }],
    ]);
    expect(JSON.stringify(audits)).not.toContain(address);
    expect(JSON.stringify(audits).toLowerCase()).not.toContain(address.toLowerCase());
    expect(JSON.stringify(h().sink.records)).not.toContain(address);
  });

  test('D-8, D-9 (founder round 33): the reveal alone answers the address, and writes exactly one audit row that names no address and holds the reason', async () => {
    const reader = await staff();
    const address = newAddress();
    const person = await personWithAddress(address);
    const { app } = h();
    // every audit row the reader wrote, registration included (the whole-table count is the API suite's)
    const auditRows = async () => (await readAuditEvents(db(), { actorId: reader })).length;
    const before = await auditRows();
    // founder round 33 (OD-ID-009-02 point 2): no reason, a blank one, an over-long one or another
    // field is refused before anything is read or written
    const REQUIRED = 'IDENTITY_REASON_REQUIRED';
    const INVALID = 'IDENTITY_REQUEST_INVALID';
    for (const [body, code] of [
      [undefined, REQUIRED],
      [{}, REQUIRED],
      [{ reason: '   ' }, REQUIRED],
      [{ reason: 'x'.repeat(501) }, REQUIRED],
      [{ reason: 7 }, REQUIRED],
      [{ reason: 'ok', extra: 1 }, INVALID],
      ['text', INVALID],
    ] as const) {
      const refused = await rejection(
        inRequest(() =>
          app.queries.revealUserContactDetails({ actor: as(reader), userId: person, body }),
        ),
      );
      expect(refused.code, JSON.stringify(body)).toBe(code);
    }
    expect(await auditRows()).toBe(before);
    const reason = `Case follow-up ${randomUUID()}`;
    h().sink.clear();
    const revealed = await inRequest(() =>
      app.queries.revealUserContactDetails({
        actor: as(reader),
        userId: person,
        body: { reason },
      }),
    );
    expect(revealed).toEqual({
      user_id: person,
      contact_addresses: [{ channel: 'email', address, state: 'UNVERIFIED', verified_at: null }],
    });
    expect(await auditRows()).toBe(before + 1);
    const [entry] = await auditsOf(reader);
    expect(entry).toMatchObject({
      action: 'identity.user.contact_reveal',
      resource_type: 'user',
      resource_id: person,
      after_summary: { channels: 1 },
      reason,
    });
    expect(JSON.stringify(entry)).not.toContain(address);
    expect(JSON.stringify(h().sink.records)).not.toContain(address);
    // the reason is in the audit row only: no log line and no outbox row holds it
    expect(JSON.stringify(h().sink.records)).not.toContain(reason);
    // the reveal writes no event; the person's outbox rows (through the platform helper) hold no
    // reason (the API suite checks the whole outbox table)
    expect(JSON.stringify(await readOutboxEvents(db(), { aggregateId: person }))).not.toContain(
      reason,
    );
    // a person without an address answers an empty list
    const bare = (await userAt(h(), 'ACTIVE')).userId;
    expect(
      (
        await inRequest(() =>
          app.queries.revealUserContactDetails({
            actor: as(reader),
            userId: bare,
            body: { reason: 'No address on file' },
          }),
        )
      ).contact_addresses,
    ).toEqual([]);
  });

  test('D-6: ListRoleAssignments answers active assignments by default and ended ones on request; ListRoleChangeRequests by status', async () => {
    const reader = await staff();
    const person = (await userAt(h(), 'ACTIVE')).userId;
    await sql(
      "INSERT INTO identity.role_assignments (user_id, role_id, scope_type) SELECT $1, id, 'platform' FROM identity.roles WHERE key = 'ops_agent' RETURNING id",
      [person],
    );
    await sql(
      "UPDATE identity.role_assignments SET revoked_at = now() WHERE user_id = $1 AND role_id = (SELECT id FROM identity.roles WHERE key = 'ops_agent') RETURNING id",
      [person],
    );
    const { app } = h();
    const active = await inRequest(() =>
      app.queries.listRoleAssignments({ actor: as(reader), user_id: person }),
    );
    expect(active.role_assignments.map((row) => [row.role_key, row.revoked_at])).toEqual([
      ['homeowner', null],
    ]);
    const all = await inRequest(() =>
      app.queries.listRoleAssignments({
        actor: as(reader),
        user_id: person,
        include_revoked: 'true',
      }),
    );
    expect(all.role_assignments.map((row) => row.role_key).sort()).toEqual([
      'homeowner',
      'ops_agent',
    ]);
    expect(Object.keys(all.role_assignments[0] ?? {}).sort()).toEqual([
      'assigned_at',
      'revoked_at',
      'role_assignment_id',
      'role_key',
      'role_kind',
      'scope',
      'user_id',
    ]);
    const proposed = valueOf(
      await h().run((tx) =>
        app.commands.proposeRoleChange(tx, {
          actor: as(reader),
          body: { kind: 'assign', user_id: person, role_key: 'ops_agent', reason: 'r' },
        }),
      ),
    ).data;
    const open = await inRequest(() =>
      app.queries.listRoleChangeRequests({
        actor: as(reader),
        status: 'PROPOSED',
      }),
    );
    expect(open.role_change_requests.map((row) => row.role_change_request_id)).toContain(
      proposed.role_change_request_id,
    );
    const done = await inRequest(() =>
      app.queries.listRoleChangeRequests({
        actor: as(reader),
        status: 'APPROVED',
      }),
    );
    expect(done.role_change_requests.map((row) => row.role_change_request_id)).not.toContain(
      proposed.role_change_request_id,
    );
    const actions = (await auditsOf(reader)).map((entry) => entry.action);
    expect(actions).toEqual([
      'identity.role_assignment.list',
      'identity.role_assignment.list',
      'identity.role_change.propose',
      'identity.role_change.list',
      'identity.role_change.list',
    ]);
  });
});
