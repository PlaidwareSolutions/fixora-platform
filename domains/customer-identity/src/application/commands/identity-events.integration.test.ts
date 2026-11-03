import { randomUUID } from 'node:crypto';

import { readAuditEvents } from '@fixora/platform-audit/testing';
import type { Database, Transaction } from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  type RecordingDatabase,
  assertSingleDomainWrites,
  createDatabaseTestAdmin,
  recordTransactionWrites,
} from '@fixora/platform-database/testing';
import {
  NOOP_TELEMETRY,
  createLogger,
  createMemorySink,
  runWithContext,
} from '@fixora/platform-observability';
import { type OutboxEventRow, readOutboxEvents } from '@fixora/platform-outbox/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { IDENTITY, TEST_SYSTEM_ACTORS, TEST_SYSTEM_ACTOR_ID } from './application.test-support.js';
import {
  type Harness,
  TEST_SYSTEM,
  createHarness,
  newIdentity,
  userAt,
  valueOf,
} from './application-integration.test-support.js';
import { createCustomerIdentityApplication } from '../../contracts/application.js';
import { householdRepository } from '../../infrastructure/repositories/household-repository.js';
import { connectTestDatabase } from '../../infrastructure/repositories/identity.test-support.js';

/**
 * FIX-ID-004 AC-02 (decisions D1, D3, D6): each FIX-ID-002 command family appends its events through
 * the real outbox in the command's own transaction, with the mapped type, the aggregate, the acting
 * actor and the unit of work's correlation; the closure's promotions and the consent withdrawal's
 * disabled preferences are their own events; a repeat (`unchanged`) appends nothing; a failure after
 * the append rolls the state change, the audit row and the outbox row back together; and an append
 * the contracts refuse fails the command with nothing written. T1 holds for every transaction.
 */

describe('FIX-ID-004 Customer & Identity events against a real PostgreSQL', () => {
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  let recording: RecordingDatabase | undefined;
  let harness: Harness | undefined;
  let operator = '';
  const h = (): Harness => {
    if (harness === undefined) throw new Error('harness not initialised');
    return harness;
  };
  const db = (): Database => {
    if (database === undefined) throw new Error('database not initialised');
    return database;
  };
  const as = (userId: string) => ({ type: 'user' as const, userId });
  const rows = (aggregateId: string): Promise<readonly OutboxEventRow[]> =>
    readOutboxEvents(db(), { aggregateId });
  /** Runs one command under a known uuid correlation and returns it with the value. */
  const inRequest = async <T>(
    fn: (tx: Transaction) => Promise<T>,
  ): Promise<{ readonly value: T; readonly correlation: string }> => {
    const correlation = randomUUID();
    if (recording === undefined) throw new Error('recording not initialised');
    const records = recording;
    const value = await runWithContext({ correlation_id: correlation }, () =>
      records.transaction(fn),
    );
    return { value, correlation };
  };
  const expectEvent = (
    row: OutboxEventRow | undefined,
    expected: {
      readonly type: string;
      readonly aggregate: string;
      readonly actor: { readonly type: string; readonly id: string };
      readonly correlation: string;
    },
  ): void => {
    expect(row?.event_type).toBe(`fixora.customer_identity.${expected.type}`);
    expect(row?.aggregate_type).toBe(expected.aggregate);
    expect([row?.actor_type, row?.actor_id]).toEqual([expected.actor.type, expected.actor.id]);
    expect(row?.correlation_id).toBe(expected.correlation);
    expect(row?.causation_id).toBeNull();
    expect(row?.market_id).toBeNull();
    expect((row?.metadata_json as { producer?: string } | undefined)?.producer).toBe(
      'customer-identity',
    );
  };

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
    operator = (await userAt(harness, 'ACTIVE')).userId;
  });

  afterAll(async () => {
    try {
      await admin?.tearDown();
    } finally {
      await database?.close();
    }
  });

  test('account commands: registration, verification, suspension, reinstatement and closure each append one event', async () => {
    const app = h().app;
    const registered = await inRequest((tx) =>
      app.commands.registerUser(tx, { identity: newIdentity() }),
    );
    const userId = registered.value.data.user_id;
    let version = registered.value.data.version;
    const verified = await inRequest((tx) =>
      app.commands.verifyUser(tx, { actor: TEST_SYSTEM, userId, expectedVersion: version }),
    );
    version = verified.value.data.version;
    const suspended = await inRequest((tx) =>
      app.commands.suspendUser(tx, {
        actor: as(operator),
        userId,
        body: { expected_version: version, reason: 'Fixture suspension' },
      }),
    );
    version = suspended.value.data.version;
    const reinstated = await inRequest((tx) =>
      app.commands.reinstateUser(tx, {
        actor: as(operator),
        userId,
        body: { expected_version: version, reason: 'Fixture reinstatement' },
      }),
    );
    version = reinstated.value.data.version;
    const closed = await inRequest((tx) =>
      app.commands.closeOwnAccount(tx, { actor: as(userId), body: { expected_version: version } }),
    );
    const events = await rows(userId);
    expect(events.map((row) => row.event_type.split('.')[2])).toEqual([
      'user_registered',
      'user_verified',
      'user_suspended',
      'user_reinstated',
      'user_closed',
    ]);
    expectEvent(events[0], {
      type: 'user_registered',
      aggregate: 'User',
      actor: { type: 'user', id: userId },
      correlation: registered.correlation,
    });
    expectEvent(events[1], {
      type: 'user_verified',
      aggregate: 'User',
      actor: { type: 'system', id: TEST_SYSTEM_ACTOR_ID },
      correlation: verified.correlation,
    });
    expectEvent(events[2], {
      type: 'user_suspended',
      aggregate: 'User',
      actor: { type: 'user', id: operator },
      correlation: suspended.correlation,
    });
    expectEvent(events[4], {
      type: 'user_closed',
      aggregate: 'User',
      actor: { type: 'user', id: userId },
      correlation: closed.correlation,
    });
    expect(events[0]?.payload_json).toEqual({
      user_id: userId,
      account_status: 'PENDING_VERIFICATION',
      user_version: 1,
    });
    expect(events[3]?.payload_json).toEqual({
      user_id: userId,
      account_status: 'ACTIVE',
      user_version: reinstated.value.data.version,
    });
    expect(events[4]?.payload_json).toEqual({
      user_id: userId,
      account_status: 'CLOSED',
      user_version: closed.value.data.version,
      ended_memberships: [],
      promotions: [],
    });
    // the audit row and the outbox row of one command share the correlation
    const audits = await readAuditEvents(db(), { actorId: userId });
    expect(audits.at(-1)?.correlation_id).toBe(closed.correlation);
    assertSingleDomainWrites(recording?.writes ?? [], { domain: 'identity' });
  });

  test('a last owner closure appends USER_CLOSED and one HOUSEHOLD_OWNER_PROMOTED in its transaction (R20)', async () => {
    const app = h().app;
    const owner = await userAt(h(), 'ACTIVE');
    const member = await userAt(h(), 'ACTIVE');
    const household = valueOf(
      await h().run((tx) => app.commands.createHousehold(tx, { actor: as(owner.userId) })),
    );
    const householdId = household.data.household_id;
    const created = await rows(householdId);
    expect(created.map((row) => row.event_type)).toEqual([
      'fixora.customer_identity.household_created',
    ]);
    expect(created[0]?.payload_json).toEqual({
      household_id: householdId,
      created_by_user_id: owner.userId,
      household_member_id: household.data.household_member_id,
      household_role: 'owner',
    });
    // invitations fail closed in Wave 1: the fixture adds the member through the repository
    const memberRow = await db().transaction((tx) =>
      householdRepository.addMember(tx, {
        householdId,
        userId: member.userId,
        householdRole: 'member',
      }),
    );
    const closed = await inRequest((tx) =>
      app.commands.closeOwnAccount(tx, {
        actor: as(owner.userId),
        body: { expected_version: owner.version },
      }),
    );
    const promoted = (await rows(householdId)).filter((row) =>
      row.event_type.endsWith('household_owner_promoted'),
    );
    expect(promoted).toHaveLength(1);
    expectEvent(promoted[0], {
      type: 'household_owner_promoted',
      aggregate: 'Household',
      actor: { type: 'user', id: owner.userId },
      correlation: closed.correlation,
    });
    expect(promoted[0]?.payload_json).toEqual({
      household_id: householdId,
      household_member_id: memberRow.id,
      user_id: member.userId,
      household_role: 'owner',
      closed_user_id: owner.userId,
    });
    const closure = (await rows(owner.userId)).at(-1);
    expect(closure?.payload_json).toMatchObject({
      promotions: [
        { household_id: householdId, household_member_id: memberRow.id, user_id: member.userId },
      ],
    });
  });

  test('consents, terms and preferences: the withdrawal disables the preference as its own event; a repeat appends nothing', async () => {
    const app = h().app;
    const user = await userAt(h(), 'ACTIVE');
    const granted = await inRequest((tx) =>
      app.commands.grantConsent(tx, {
        actor: as(user.userId),
        consentType: 'marketing',
        body: { policy_or_terms_version: 'Privacy notice v2' },
      }),
    );
    const repeat = await inRequest((tx) =>
      app.commands.grantConsent(tx, { actor: as(user.userId), consentType: 'marketing' }),
    );
    expect(repeat.value.outcome).toBe('unchanged');
    await inRequest((tx) =>
      app.commands.updateCommunicationPreference(tx, {
        actor: as(user.userId),
        channel: 'email',
        topic: 'marketing',
        body: { enabled: true },
      }),
    );
    const withdrawn = await inRequest((tx) =>
      app.commands.withdrawConsent(tx, { actor: as(user.userId), consentType: 'marketing' }),
    );
    const terms = await inRequest((tx) =>
      app.commands.acceptTerms(tx, {
        actor: as(user.userId),
        body: { document_type: 'terms_of_service', version: '2026.11' },
      }),
    );
    const consentEvents = (await rows(granted.value.event?.aggregateId ?? '')).concat(
      await rows(withdrawn.value.event?.aggregateId ?? ''),
    );
    expect(consentEvents.map((row) => row.event_type.split('.')[2])).toEqual([
      'consent_granted',
      'consent_withdrawn',
    ]);
    expect(consentEvents[0]?.payload_json).toEqual({
      user_id: user.userId,
      household_id: null,
      consent_type: 'marketing',
      scope: 'homeowner_account',
      status: 'granted',
      policy_or_terms_version: 'Privacy notice v2',
      effective_at: expect.any(String) as unknown,
    });
    expectEvent(consentEvents[1], {
      type: 'consent_withdrawn',
      aggregate: 'Consent',
      actor: { type: 'user', id: user.userId },
      correlation: withdrawn.correlation,
    });
    const preferenceId = withdrawn.value.additionalEvents?.[0]?.aggregateId ?? '';
    const preference = await rows(preferenceId);
    expect(preference.map((row) => row.payload_json)).toEqual([
      { user_id: user.userId, channel: 'email', topic: 'marketing', enabled: true },
      { user_id: user.userId, channel: 'email', topic: 'marketing', enabled: false },
    ]);
    expect(preference[1]?.correlation_id).toBe(withdrawn.correlation);
    const accepted = await rows(terms.value.aggregateId);
    expect(accepted[0]?.payload_json).toEqual({
      user_id: user.userId,
      terms_acceptance_id: terms.value.aggregateId,
      document_type: 'terms_of_service',
      terms_version: '2026.11',
      accepted_at: terms.value.data.accepted_at,
    });
  });

  test('roles and property access: assignment and revocation name the role and scope; grants name the household', async () => {
    const app = h().app;
    const user = await userAt(h(), 'ACTIVE');
    const assigned = valueOf(
      await h().run((tx) =>
        app.commands.assignRole(tx, {
          actor: as(operator),
          userId: user.userId,
          body: { role_key: 'platform_admin', scope: { type: 'platform' }, reason: 'On call' },
        }),
      ),
    );
    valueOf(
      await h().run((tx) =>
        app.commands.revokeRole(tx, {
          actor: as(operator),
          assignmentId: assigned.aggregateId,
          body: { reason: 'Rotation' },
        }),
      ),
    );
    const roleEvents = await rows(assigned.aggregateId);
    const roleFacts = {
      role_assignment_id: assigned.aggregateId,
      user_id: user.userId,
      role_key: 'platform_admin',
      scope_type: 'platform',
      scope_id: null,
    };
    expect(roleEvents.map((row) => [row.event_type.split('.')[2], row.payload_json])).toEqual([
      ['role_assigned', roleFacts],
      ['role_revoked', roleFacts],
    ]);
    const household = valueOf(
      await h().run((tx) => app.commands.createHousehold(tx, { actor: as(user.userId) })),
    );
    const propertyId = randomUUID();
    const granted = valueOf(
      await h().run((tx) =>
        app.commands.grantPropertyAccess(tx, {
          actor: as(operator),
          body: {
            property_id: propertyId,
            grantee_type: 'household',
            grantee_id: household.data.household_id,
          },
        }),
      ),
    );
    // the system path's repeat of the active grant is unchanged and appends nothing (D9)
    const repeat = valueOf(
      await h().run((tx) =>
        app.commands.grantPropertyAccessAsSystem(tx, {
          actor: TEST_SYSTEM,
          propertyId,
          grantee: { type: 'household', householdId: household.data.household_id },
        }),
      ),
    );
    expect(repeat.outcome).toBe('unchanged');
    expect(repeat.aggregateId).toBe(granted.aggregateId);
    // the management route's repeat is still refused
    const refused = await h().run((tx) =>
      app.commands.grantPropertyAccess(tx, {
        actor: as(operator),
        body: {
          property_id: propertyId,
          grantee_type: 'household',
          grantee_id: household.data.household_id,
        },
      }),
    );
    expect(refused.ok).toBe(false);
    valueOf(
      await h().run((tx) =>
        app.commands.revokePropertyAccess(tx, {
          actor: as(user.userId),
          grantId: granted.aggregateId,
        }),
      ),
    );
    const access = {
      property_access_grant_id: granted.aggregateId,
      property_id: propertyId,
      grantee_type: 'household',
      grantee_id: household.data.household_id,
    };
    expect(
      (await rows(granted.aggregateId)).map((row) => [
        row.event_type.split('.')[2],
        row.payload_json,
      ]),
    ).toEqual([
      ['property_access_granted', access],
      ['property_access_revoked', access],
    ]);
  });

  test('a failure after the append rolls the state change, the audit row and the outbox row back together', async () => {
    const app = h().app;
    const identity = newIdentity();
    let attempted: string | undefined;
    await expect(
      inRequest(async (tx) => {
        const result = await app.commands.registerUser(tx, { identity });
        attempted = result.data.user_id;
        throw new Error('fault after the append');
      }),
    ).rejects.toThrow('fault after the append');
    expect(attempted).toBeDefined();
    expect(await rows(attempted ?? '')).toEqual([]);
    expect(await readAuditEvents(db(), { actorId: attempted ?? '' })).toEqual([]);
    const user = await db().transaction((tx) =>
      tx.query('SELECT id FROM identity.users WHERE id = $1', [attempted ?? '']),
    );
    expect(user.rows).toEqual([]);
  });

  test('an event the contracts refuse fails the command, and nothing of it commits', async () => {
    // an application whose outbox refuses every append, as an unregistered event would be refused
    const refusing = createCustomerIdentityApplication({
      database: db(),
      logger: createLogger({ identity: IDENTITY, sink: createMemorySink() }),
      telemetry: NOOP_TELEMETRY,
      outbox: { append: () => Promise.reject(new Error('EVENT_CONTRACT_VIOLATION (fixture)')) },
      systemActors: TEST_SYSTEM_ACTORS,
    });
    const user = await userAt(h(), 'ACTIVE');
    await expect(
      inRequest((tx) => refusing.commands.createHousehold(tx, { actor: as(user.userId) })),
    ).rejects.toThrow('EVENT_CONTRACT_VIOLATION (fixture)');
    const households = await db().transaction((tx) =>
      tx.query(
        "SELECT household_id FROM identity.household_members WHERE user_id = $1 AND household_role = 'owner'",
        [user.userId],
      ),
    );
    expect(households.rows).toEqual([]);
  });
});
