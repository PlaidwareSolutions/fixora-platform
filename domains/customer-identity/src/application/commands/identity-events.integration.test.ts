import { randomUUID } from 'node:crypto';

import { isAppError } from '@fixora/platform-errors';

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
import { SYSTEM_ACTORS, systemActorId } from '@fixora/platform-events';
import { createOutbox } from '@fixora/platform-outbox';
import { type OutboxEventRow, readOutboxEvents } from '@fixora/platform-outbox/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { IDENTITY, TEST_SYSTEM_ACTORS, TEST_SYSTEM_ACTOR_ID } from './application.test-support.js';
import {
  type Harness,
  TEST_SYSTEM,
  EVENT_CONTRACTS,
  createHarness,
  newIdentity,
  userAt,
  valueOf,
} from './application-integration.test-support.js';
import {
  UNRESOLVED_RETENTION_HOLDS,
  createCustomerIdentityApplication,
  createCustomerIdentityWorker,
} from '../../contracts/application.js';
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

/** A customer platform role of this suite only (FIX-ID-009: staff roles need a second person). */
const FIXTURE_ROLE = 'fixture_events_role';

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
    // FIX-ID-009 (OD-W8-04 B): a staff role is changed only through a proposal and a second
    // person, so the one-person AssignRole and RevokeRole are exercised with a customer role
    await database.transaction((tx) =>
      tx.query(
        "INSERT INTO identity.roles (key, kind, scope_type) VALUES ($1, 'customer', 'platform')",
        [FIXTURE_ROLE],
      ),
    );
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
          body: { role_key: FIXTURE_ROLE, scope: { type: 'platform' }, reason: 'On call' },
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
      role_key: FIXTURE_ROLE,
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

  test('FIX-ID-005 D8: registration appends USER_REGISTERED as the user and ROLE_ASSIGNED as the registration system actor, in one transaction', async () => {
    const app = h().app;
    const identity = newIdentity();
    const registered = await inRequest((tx) => app.commands.registerUser(tx, { identity }));
    const userId = registered.value.data.user_id;
    const [assignment] = (
      await db().transaction((tx) =>
        tx.query<{ id: string }>('SELECT id FROM identity.role_assignments WHERE user_id = $1', [
          userId,
        ]),
      )
    ).rows;
    expect(assignment).toBeDefined();
    const registrationActor = systemActorId('customer-identity.registration', SYSTEM_ACTORS);
    const [userEvent] = await rows(userId);
    expectEvent(userEvent, {
      type: 'user_registered',
      aggregate: 'User',
      actor: { type: 'user', id: userId },
      correlation: registered.correlation,
    });
    const roleEvents = await rows(assignment?.id ?? '');
    expect(roleEvents).toHaveLength(1);
    expectEvent(roleEvents[0], {
      type: 'role_assigned',
      aggregate: 'RoleAssignment',
      actor: { type: 'system', id: registrationActor },
      correlation: registered.correlation,
    });
    expect(roleEvents[0]?.payload_json).toMatchObject({
      role_assignment_id: assignment?.id,
      user_id: userId,
      role_key: 'homeowner',
      scope_type: 'platform',
      scope_id: null,
    });
    // a repeat registration of the same principal appends nothing more
    await inRequest((tx) => app.commands.registerUser(tx, { identity }));
    expect(await rows(userId)).toHaveLength(1);
    expect(await rows(assignment?.id ?? '')).toHaveLength(1);
  });

  test('FIX-ENG-008 D-6: a referral reference of the right shape rides on USER_REGISTERED v2 and nowhere else; any other value gives exactly the sign-up a person with none gets', async () => {
    const app = h().app;
    const reference = 'Ab3_-'.repeat(5) + 'Zz';
    const signUp = async (referralReference?: unknown) => {
      const identity = newIdentity();
      const registered = await inRequest((tx) =>
        app.commands.registerUser(tx, {
          identity,
          ...(referralReference === undefined ? {} : { referralReference }),
        }),
      );
      const userId = registered.value.data.user_id;
      const [event] = await rows(userId);
      return { registered, userId, event };
    };
    const plain = await signUp();
    expect(plain.event?.event_version).toBe(2);
    expect(Object.keys(plain.event?.payload_json ?? {}).sort()).toEqual([
      'account_status',
      'user_id',
      'user_version',
    ]);
    const referred = await signUp(reference);
    expect(referred.registered.value.outcome).toBe('created');
    expect(referred.event?.payload_json).toEqual({
      user_id: referred.userId,
      account_status: 'PENDING_VERIFICATION',
      user_version: 1,
      referral_reference: reference,
    });
    // the same answer shape as a sign-up with none
    expect(Object.keys(referred.registered.value.data).sort()).toEqual(
      Object.keys(plain.registered.value.data).sort(),
    );
    // kept nowhere else in Customer & Identity: no column of any identity table, no audit row
    const found = await db().transaction(async (tx) => {
      const tables = await tx.query<{ t: string }>(
        "SELECT table_name AS t FROM information_schema.tables WHERE table_schema = 'identity' AND table_type = 'BASE TABLE'",
      );
      const hits: string[] = [];
      for (const { t } of tables.rows) {
        const r = await tx.query<{ n: string }>(
          `SELECT count(*) AS n FROM identity.${t} x WHERE x::text LIKE '%' || $1 || '%'`,
          [reference],
        );
        if (Number(r.rows[0]?.n) > 0) hits.push(t);
      }
      const audit = await tx.query<{ n: string }>(
        "SELECT count(*) AS n FROM platform.audit_events a WHERE a::text LIKE '%' || $1 || '%'",
        [reference],
      );
      return { hits, audit: Number(audit.rows[0]?.n) };
    });
    expect(found).toEqual({ hits: [], audit: 0 });
    // a value of the wrong shape never fails or changes a sign-up
    for (const bad of [
      '',
      'short',
      `${reference}A`,
      `${reference.slice(0, 26)}!`,
      ` ${reference.slice(1)}`,
      42,
      null,
      { reference },
      [reference],
      "' OR 1=1 --",
    ]) {
      const got = await signUp(bad);
      expect(got.registered.value.outcome, JSON.stringify(bad)).toBe('created');
      expect(got.event?.payload_json, JSON.stringify(bad)).toEqual({
        user_id: got.userId,
        account_status: 'PENDING_VERIFICATION',
        user_version: 1,
      });
    }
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

  /** A fingerprint of every Customer & Identity table, the audit log and the outbox: any change shows. */
  async function fingerprint(): Promise<string> {
    const tables = await db().transaction((tx) =>
      tx.query<{ table_name: string }>(
        "SELECT table_name FROM information_schema.tables WHERE table_schema = 'identity' AND table_type = 'BASE TABLE' ORDER BY table_name",
      ),
    );
    const names = [
      ...tables.rows.map((row) => `identity.${row.table_name}`),
      'platform.audit_events',
      'platform.outbox_events',
    ];
    const parts: string[] = [];
    for (const name of names) {
      const result = await db().transaction((tx) =>
        tx.query<{ h: string }>(
          `SELECT md5(coalesce(string_agg(x::text, '|' ORDER BY x::text), '')) AS h FROM ${name} x`,
        ),
      );
      parts.push(`${name}=${result.rows[0]?.h ?? ''}`);
    }
    return parts.join('\n');
  }
  const countOf = async (tx: Transaction, table: string): Promise<number> =>
    Number((await tx.query<{ n: string }>(`SELECT count(*)::text AS n FROM ${table}`)).rows[0]?.n);

  test('AC-02: for every command family a failure after the append leaves no state, audit row or outbox row', async () => {
    const app = h().app;
    const operatorActor = as(operator);
    interface Case {
      readonly name: string;
      readonly prepare: () => Promise<(tx: Transaction) => Promise<unknown>>;
    }
    const cases: readonly Case[] = [
      {
        name: 'verifyUser',
        prepare: async () => {
          const u = await userAt(h(), 'PENDING_VERIFICATION');
          return (tx) =>
            app.commands.verifyUser(tx, {
              actor: TEST_SYSTEM,
              userId: u.userId,
              expectedVersion: u.version,
            });
        },
      },
      {
        name: 'suspendUser',
        prepare: async () => {
          const u = await userAt(h(), 'ACTIVE');
          return (tx) =>
            app.commands.suspendUser(tx, {
              actor: operatorActor,
              userId: u.userId,
              body: { expected_version: u.version, reason: 'Fixture suspension' },
            });
        },
      },
      {
        name: 'reinstateUser',
        prepare: async () => {
          const u = await userAt(h(), 'SUSPENDED', operator);
          return (tx) =>
            app.commands.reinstateUser(tx, {
              actor: operatorActor,
              userId: u.userId,
              body: { expected_version: u.version, reason: 'Fixture reinstatement' },
            });
        },
      },
      {
        name: 'closeOwnAccount',
        prepare: async () => {
          const u = await userAt(h(), 'ACTIVE');
          return (tx) =>
            app.commands.closeOwnAccount(tx, {
              actor: as(u.userId),
              body: { expected_version: u.version },
            });
        },
      },
      {
        name: 'grantConsent',
        prepare: async () => {
          const u = await userAt(h(), 'ACTIVE');
          return (tx) =>
            app.commands.grantConsent(tx, { actor: as(u.userId), consentType: 'marketing' });
        },
      },
      {
        name: 'withdrawConsent',
        prepare: async () => {
          const u = await userAt(h(), 'ACTIVE');
          valueOf(
            await h().run((tx) =>
              app.commands.grantConsent(tx, { actor: as(u.userId), consentType: 'marketing' }),
            ),
          );
          return (tx) =>
            app.commands.withdrawConsent(tx, { actor: as(u.userId), consentType: 'marketing' });
        },
      },
      {
        name: 'acceptTerms',
        prepare: async () => {
          const u = await userAt(h(), 'ACTIVE');
          return (tx) =>
            app.commands.acceptTerms(tx, {
              actor: as(u.userId),
              body: { document_type: 'terms_of_service', version: '2026.11' },
            });
        },
      },
      {
        name: 'updateCommunicationPreference',
        prepare: async () => {
          const u = await userAt(h(), 'ACTIVE');
          valueOf(
            await h().run((tx) =>
              app.commands.grantConsent(tx, { actor: as(u.userId), consentType: 'marketing' }),
            ),
          );
          return (tx) =>
            app.commands.updateCommunicationPreference(tx, {
              actor: as(u.userId),
              channel: 'email',
              topic: 'marketing',
              body: { enabled: true },
            });
        },
      },
      {
        name: 'assignRole',
        prepare: async () => {
          const u = await userAt(h(), 'ACTIVE');
          return (tx) =>
            app.commands.assignRole(tx, {
              actor: operatorActor,
              userId: u.userId,
              body: { role_key: FIXTURE_ROLE, scope: { type: 'platform' }, reason: 'On call' },
            });
        },
      },
      {
        name: 'revokeRole',
        prepare: async () => {
          const u = await userAt(h(), 'ACTIVE');
          const assigned = valueOf(
            await h().run((tx) =>
              app.commands.assignRole(tx, {
                actor: operatorActor,
                userId: u.userId,
                body: {
                  role_key: FIXTURE_ROLE,
                  scope: { type: 'platform' },
                  reason: 'On call',
                },
              }),
            ),
          );
          return (tx) =>
            app.commands.revokeRole(tx, {
              actor: operatorActor,
              assignmentId: assigned.aggregateId,
              body: { reason: 'Rotation' },
            });
        },
      },
      {
        name: 'grantPropertyAccess',
        prepare: async () => {
          const u = await userAt(h(), 'ACTIVE');
          const household = valueOf(
            await h().run((tx) => app.commands.createHousehold(tx, { actor: as(u.userId) })),
          );
          return (tx) =>
            app.commands.grantPropertyAccess(tx, {
              actor: operatorActor,
              body: {
                property_id: randomUUID(),
                grantee_type: 'household',
                grantee_id: household.data.household_id,
              },
            });
        },
      },
      {
        name: 'revokePropertyAccess',
        prepare: async () => {
          const u = await userAt(h(), 'ACTIVE');
          const household = valueOf(
            await h().run((tx) => app.commands.createHousehold(tx, { actor: as(u.userId) })),
          );
          const granted = valueOf(
            await h().run((tx) =>
              app.commands.grantPropertyAccess(tx, {
                actor: operatorActor,
                body: {
                  property_id: randomUUID(),
                  grantee_type: 'household',
                  grantee_id: household.data.household_id,
                },
              }),
            ),
          );
          return (tx) =>
            app.commands.revokePropertyAccess(tx, {
              actor: as(u.userId),
              grantId: granted.aggregateId,
            });
        },
      },
    ];
    for (const entry of cases) {
      const command = await entry.prepare();
      const before = await fingerprint();
      let appended = false;
      await expect(
        inRequest(async (tx) => {
          const auditsBefore = await countOf(tx, 'platform.audit_events');
          const outboxBefore = await countOf(tx, 'platform.outbox_events');
          await command(tx);
          // not vacuous: the command did write its audit row and its event before the fault
          appended =
            (await countOf(tx, 'platform.audit_events')) > auditsBefore &&
            (await countOf(tx, 'platform.outbox_events')) > outboxBefore;
          throw new Error(`fault after the append (${entry.name})`);
        }),
      ).rejects.toThrow(`fault after the append (${entry.name})`);
      expect(appended, `${entry.name} appended an audit row and an event`).toBe(true);
      expect(await fingerprint(), `${entry.name} left state behind`).toBe(before);
    }
  });

  test('AC-02: the deletion workflow appends USER_DELETION_DUE with its audit row, and a fault after the append rolls both back', async () => {
    const closed = await userAt(h(), 'CLOSED');
    // closing opened the deletion request (counsel round 14), which is what makes the user due
    let sawAppend = false;
    // a database whose transactions fail after the outbox insert, as a lost connection would
    const faulting = {
      transaction: <T>(fn: (tx: Transaction) => Promise<T>): Promise<T> =>
        db().transaction(async (tx) => {
          const proxied: Transaction = {
            query: (sql: string, params?: never) => {
              if (/insert into platform\.outbox_events/i.test(sql)) sawAppend = true;
              return tx.query(sql, params);
            },
          };
          const value = await fn(proxied);
          if (sawAppend) throw new Error('fault after the append');
          return value;
        }),
    } as unknown as Database;
    const worker = createCustomerIdentityWorker({
      database: faulting,
      logger: createLogger({ identity: IDENTITY, sink: createMemorySink() }),
      telemetry: NOOP_TELEMETRY,
      outbox: createOutbox({ contracts: EVENT_CONTRACTS }),
      retentionHolds: UNRESOLVED_RETENTION_HOLDS,
      accountDeletion: { intervalMs: 3_600_000, runBoundMs: 60_000 },
      fixtureDeletionRule: { delayMs: 0 },
    });
    const before = await fingerprint();
    const result = await runWithContext({ correlation_id: randomUUID() }, () =>
      worker.accountDeletionJob.run({
        signal: new AbortController().signal,
        correlationId: randomUUID(),
        runBoundMs: 60_000,
        boundReached: () => false,
      }),
    );
    expect(sawAppend).toBe(true);
    expect(result.summary).toMatchObject({ published: 0 });
    expect((result.summary as { failed: number }).failed).toBeGreaterThanOrEqual(1);
    expect(await fingerprint()).toBe(before);
    expect(
      (await rows(closed.userId)).filter((row) => row.event_type.endsWith('user_deletion_due')),
    ).toEqual([]);
  });

  test('AC-09: against the production actor registry only customer-identity.property-created may grant property access as a system actor', async () => {
    // no `systemActors` override: the production runtime reads SYSTEM_ACTORS itself
    const production = createCustomerIdentityApplication({
      database: db(),
      logger: createLogger({ identity: IDENTITY, sink: createMemorySink() }),
      telemetry: NOOP_TELEMETRY,
      outbox: createOutbox({ contracts: EVENT_CONTRACTS }),
    });
    const user = await userAt(h(), 'ACTIVE');
    const household = valueOf(
      await h().run((tx) => h().app.commands.createHousehold(tx, { actor: as(user.userId) })),
    );
    const passed: string[] = [];
    expect(SYSTEM_ACTORS.entries.length).toBeGreaterThan(1);
    for (const entry of SYSTEM_ACTORS.entries) {
      try {
        await runWithContext({ correlation_id: randomUUID() }, () =>
          db().transaction((tx) =>
            production.commands.grantPropertyAccessAsSystem(tx, {
              actor: { type: 'system', id: entry.actor_id },
              propertyId: randomUUID(),
              grantee: { type: 'household', householdId: household.data.household_id },
            }),
          ),
        );
        passed.push(entry.key);
      } catch (error) {
        expect(isAppError(error) || error instanceof TypeError, entry.key).toBe(true);
      }
    }
    expect(passed).toEqual(['customer-identity.property-created']);
    expect(systemActorId('customer-identity.property-created')).toBe(
      SYSTEM_ACTORS.entries.find((e) => e.key === 'customer-identity.property-created')?.actor_id,
    );
  });

  test('G: a schema-valid upper-case uuid in either consumer is applied, not retried to exhaustion', async () => {
    const worker = createCustomerIdentityWorker({
      database: db(),
      logger: createLogger({ identity: IDENTITY, sink: createMemorySink() }),
      telemetry: NOOP_TELEMETRY,
      outbox: createOutbox({ contracts: EVENT_CONTRACTS }),
      accountDeletion: { intervalMs: 3_600_000, runBoundMs: 60_000 },
    });
    const consumerOf = (name: string) => {
      const found = worker.consumers.find((c) => c.name === name);
      if (found === undefined) throw new Error(`no consumer ${name}`);
      return found;
    };
    const envelope = (payload: Record<string, unknown>) =>
      ({ event_id: randomUUID(), payload }) as never;
    const owner = await userAt(h(), 'ACTIVE');
    const household = valueOf(
      await h().run((tx) => h().app.commands.createHousehold(tx, { actor: as(owner.userId) })),
    );
    const propertyId = randomUUID();
    const outcome = await runWithContext({ correlation_id: randomUUID() }, () =>
      db().transaction((tx) =>
        consumerOf('customer-identity.property-created').handle(
          tx,
          envelope({
            property_id: propertyId.toUpperCase(),
            household_id: household.data.household_id.toUpperCase(),
          }),
        ),
      ),
    );
    expect(outcome).toBe('applied');
    const grant = await db().transaction((tx) =>
      tx.query('SELECT 1 FROM identity.property_access_grants WHERE property_id = $1', [
        propertyId,
      ]),
    );
    expect(grant.rows).toHaveLength(1);
    const gone = await userAt(h(), 'CLOSED');
    // the workflow marks the request DUE before it publishes USER_DELETION_DUE
    await db().transaction((tx) =>
      tx.query(
        "UPDATE identity.deletion_requests SET state = 'DUE', due_at = now() WHERE user_id = $1",
        [gone.userId],
      ),
    );
    const recorded = await runWithContext({ correlation_id: randomUUID() }, () =>
      db().transaction((tx) =>
        consumerOf('customer-identity.deletion-due').handle(
          tx,
          envelope({
            user_id: gone.userId.toUpperCase(),
            effective_at: new Date().toISOString(),
          }),
        ),
      ),
    );
    expect(recorded).toBe('applied');
    const intents = await db().transaction((tx) =>
      tx.query('SELECT 1 FROM identity.deletion_intents WHERE user_id = $1', [gone.userId]),
    );
    expect(intents.rows).toHaveLength(1);
  });
});
