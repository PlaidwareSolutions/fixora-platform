import { readAuditEvents } from '@fixora/platform-audit/testing';
import type { Database } from '@fixora/platform-database';
import { SYSTEM_ACTORS, systemActorId } from '@fixora/platform-events';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  type RecordingDatabase,
  assertSingleDomainWrites,
  createDatabaseTestAdmin,
  recordTransactionWrites,
} from '@fixora/platform-database/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  type Harness,
  createHarness,
  newIdentity,
  userAt,
  valueOf,
} from './application-integration.test-support.js';
import {
  REGISTRATION_ASSIGNMENT_REASON,
  REGISTRATION_ROLE_KEY,
  REGISTRATION_SYSTEM_ACTOR_KEY,
} from './register-user.js';
import { createCustomerIdentityFacade } from '../../contracts/public.js';
import { connectTestDatabase } from '../../infrastructure/repositories/identity.test-support.js';
import { userAccountRepository } from '../../infrastructure/repositories/user-account-repository.js';

/**
 * FIX-ID-002 `RegisterUser`, actor resolution and the current-user context against a real
 * PostgreSQL (decisions D4, D7, D15, D16; AC-02, AC-03, AC-10, AC-14): one transaction writes the
 * user, its identity reference, its profile and one audit row and, since FIX-ID-005 (D8,
 * OD-ID-002-03), the automatic homeowner assignment and its own audit row, in the `identity`
 * schema plus the platform audit table only (ADR-0011 T1); a second registration of the principal
 * writes nothing; two concurrent registrations of one principal create one user. Fresh identities
 * per test; ordered text comparisons use COLLATE "C".
 */

describe('FIX-ID-002 RegisterUser and actor resolution against a real PostgreSQL', () => {
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  let recording: RecordingDatabase | undefined;
  let harness: Harness | undefined;
  const h = (): Harness => {
    if (harness === undefined) throw new Error('harness not initialised');
    return harness;
  };
  const db = (): Database => {
    if (database === undefined) throw new Error('database not initialised');
    return database;
  };
  const count = async (sql: string, params: readonly string[]): Promise<number> =>
    db().transaction(async (tx) =>
      Number((await tx.query<{ n: string }>(sql, params)).rows[0]?.n ?? '0'),
    );
  const mappedUsers = (subject: string) =>
    count(
      'SELECT count(*)::text AS n FROM identity.auth_identity_references WHERE provider = $1 AND subject = $2',
      ['test-provider', subject],
    );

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
    recording = recordTransactionWrites(database);
    harness = createHarness(recording);
  });

  afterAll(async () => {
    try {
      await admin?.tearDown();
    } finally {
      await database?.close();
    }
  });

  test('AC-02, AC-10; FIX-ID-005 D8: one transaction writes user, reference, profile, the automatic homeowner assignment and one audit row per change; no household', async () => {
    const identity = newIdentity();
    const ran = await h().run((tx) => h().app.commands.registerUser(tx, { identity }));
    const result = valueOf(ran);
    expect(result.outcome).toBe('created');
    expect(result.data).toMatchObject({ account_status: 'PENDING_VERIFICATION', version: 1 });
    expect(ran.tables).toEqual([
      'identity.auth_identity_references',
      'identity.role_assignments',
      'identity.user_profiles',
      'identity.users',
      'platform.audit_events',
      'platform.outbox_events',
    ]);
    assertSingleDomainWrites(recording?.writes ?? [], { domain: 'identity' });
    const userId = result.data.user_id;
    // OD-ID-002-03: exactly one active platform-scope assignment, of the registration role
    const assignments = await db().transaction(
      async (tx) =>
        (
          await tx.query<{ id: string; role_key: string; scope_type: string; scope_id: null }>(
            'SELECT ra.id, r.key AS role_key, ra.scope_type, ra.scope_id FROM identity.role_assignments ra JOIN identity.roles r ON r.id = ra.role_id WHERE ra.user_id = $1 AND ra.revoked_at IS NULL',
            [userId],
          )
        ).rows,
    );
    expect(assignments).toHaveLength(1);
    const [assignment] = assignments;
    expect(assignment).toMatchObject({
      role_key: REGISTRATION_ROLE_KEY,
      scope_type: 'platform',
      scope_id: null,
    });
    expect(
      await count('SELECT count(*)::text AS n FROM identity.household_members WHERE user_id = $1', [
        userId,
      ]),
    ).toBe(0);
    const audit = await readAuditEvents(db(), { actorId: userId });
    expect(
      audit.map((row) => [row.actor_type, row.action, row.resource_type, row.resource_id]),
    ).toEqual([['user', 'identity.user.register', 'user', userId]]);
    // the assignment's row names the registered system actor and the fixed reason (D8)
    const actorId = systemActorId(REGISTRATION_SYSTEM_ACTOR_KEY, SYSTEM_ACTORS);
    const system = (await readAuditEvents(db(), { actorId })).filter(
      (row) => row.resource_id === assignment?.id,
    );
    expect(
      system.map((row) => [row.actor_type, row.action, row.resource_type, row.reason]),
    ).toEqual([
      [
        'system',
        'identity.role_assignment.assign',
        'role_assignment',
        REGISTRATION_ASSIGNMENT_REASON,
      ],
    ]);
    // the facts FIX-ID-004 appends after USER_REGISTERED
    expect(result.event?.eventType).toBe('USER_REGISTERED');
    expect(result.additionalEvents).toEqual([
      {
        eventType: 'ROLE_ASSIGNED',
        aggregateType: 'role_assignment',
        aggregateId: assignment?.id,
        facts: {
          role_assignment_id: assignment?.id,
          user_id: userId,
          role_key: REGISTRATION_ROLE_KEY,
          scope_type: 'platform',
          scope_id: null,
        },
      },
    ]);
    // AC-03: no audit column holds the provider subject
    expect(JSON.stringify([...audit, ...system])).not.toContain(identity.subject);
  });

  test('AC-02: a second registration of the principal returns the existing user and writes nothing', async () => {
    const identity = newIdentity();
    const first = valueOf(await h().run((tx) => h().app.commands.registerUser(tx, { identity })));
    const second = await h().run((tx) => h().app.commands.registerUser(tx, { identity }));
    expect(valueOf(second)).toMatchObject({
      outcome: 'unchanged',
      data: first.data,
      event: null,
    });
    expect(second.tables).toEqual([]);
    expect(valueOf(second).additionalEvents).toBeUndefined();
    expect(await readAuditEvents(db(), { actorId: first.data.user_id })).toHaveLength(1);
  });

  test('D7: concurrent registrations of one principal serialise on the advisory lock and create one user', async () => {
    const identity = newIdentity();
    const results = await Promise.all(
      [0, 1, 2].map(() => h().run((tx) => h().app.commands.registerUser(tx, { identity }))),
    );
    const values = results.map(valueOf);
    expect(values.map((value) => value.outcome).sort()).toEqual([
      'created',
      'unchanged',
      'unchanged',
    ]);
    expect(new Set(values.map((value) => value.data.user_id)).size).toBe(1);
    expect(await mappedUsers(identity.subject)).toBe(1);
  });

  test('D4: the facade resolves mapped, unmapped and closed principals; GET /me reads current data', async () => {
    const facade = createCustomerIdentityFacade({ database: db() });
    const unknown = newIdentity();
    expect(await facade.resolveActor(unknown.provider, unknown.subject)).toEqual({
      kind: 'unregistered',
    });
    expect(await h().app.queries.getCurrentUserContext(unknown)).toEqual({ registered: false });
    const active = await userAt(h(), 'ACTIVE');
    expect(await facade.resolveActor(active.identity.provider, active.identity.subject)).toEqual({
      kind: 'user',
      id: active.userId,
      status: 'ACTIVE',
    });
    const closed = await userAt(h(), 'CLOSED');
    expect(await facade.resolveActor(closed.identity.provider, closed.identity.subject)).toEqual({
      kind: 'user',
      id: closed.userId,
      status: 'CLOSED',
    });
    expect(await h().app.queries.getCurrentUserContext(active.identity)).toEqual({
      registered: true,
      user_id: active.userId,
      account_status: 'ACTIVE',
      version: active.version,
      households: [],
      permissions: (await h().app.queries.getPermissions(active.userId)).permissions,
    });
    // FIX-ID-005 D8: the automatic homeowner assignment lists the self-service keys
    const { permissions } = await h().app.queries.getPermissions(active.userId);
    expect(permissions).toContain('account.close');
    expect(permissions).toContain('consent.read');
  });

  test('D4: an erased user resolves as unregistered', async () => {
    const pending = await userAt(h(), 'PENDING_VERIFICATION');
    // the FIX-ID-004 deletion path is the only caller in production; the repository is used directly here
    await db().transaction((tx) => userAccountRepository.erasePersonalData(tx, pending.userId));
    const facade = createCustomerIdentityFacade({ database: db() });
    expect(await facade.resolveActor(pending.identity.provider, pending.identity.subject)).toEqual({
      kind: 'unregistered',
    });
    // the erased principal may register again as a new user
    const again = valueOf(
      await h().run((tx) => h().app.commands.registerUser(tx, { identity: pending.identity })),
    );
    expect(again.outcome).toBe('created');
    expect(again.data.user_id).not.toBe(pending.userId);
  });
});
