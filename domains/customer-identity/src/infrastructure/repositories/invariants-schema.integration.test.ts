import type { Database, QueryParam, QueryResult, Transaction } from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
} from '@fixora/platform-database/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  appRejection,
  connectTestDatabase,
  constraintOf,
  contend,
  newId,
} from './identity.test-support.js';
import { identityErrorForConstraint, write } from './sql.js';

/**
 * FIX-ID-003 decision D6 against a real PostgreSQL: the database backstop of `0012` refuses, by
 * direct SQL, every change the D1 state machines and the section 6 invariants forbid, and a valid
 * change next to each refusal is stored. Every refusal runs through the repositories' `write`, so it
 * surfaces as the domain code D10 maps the backstop's constraint to, with that constraint name on
 * its cause. The D1 tables are spelled
 * out here independently of the domain module, so the trigger and the domain cannot drift together.
 * Every test creates its own rows under fresh ids and asserts only over them. Only behaviour that
 * PostgreSQL 16 and 18 share is relied on (FIX-ID-001 D15).
 */

const USER_STATUSES = ['PENDING_VERIFICATION', 'ACTIVE', 'SUSPENDED', 'CLOSED'] as const;
type UserStatus = (typeof USER_STATUSES)[number];

/** D1, account: the allowed (from, to) pairs. */
const ACCOUNT_PAIRS: ReadonlySet<string> = new Set([
  'PENDING_VERIFICATION>ACTIVE',
  'ACTIVE>SUSPENDED',
  'SUSPENDED>ACTIVE',
  'PENDING_VERIFICATION>CLOSED',
  'ACTIVE>CLOSED',
  'SUSPENDED>CLOSED',
]);

/** How a test reaches each account status from PENDING_VERIFICATION, along allowed pairs only. */
const ACCOUNT_PATH: Readonly<Record<UserStatus, readonly UserStatus[]>> = {
  PENDING_VERIFICATION: [],
  ACTIVE: ['ACTIVE'],
  SUSPENDED: ['ACTIVE', 'SUSPENDED'],
  CLOSED: ['CLOSED'],
};

const INVITATION_STATUSES = ['CREATED', 'SENT', 'ACCEPTED', 'EXPIRED', 'REVOKED'] as const;
type InvitationStatus = (typeof INVITATION_STATUSES)[number];

/** D1, invitation: the allowed (from, to) pairs. */
const INVITATION_PAIRS: ReadonlySet<string> = new Set([
  'CREATED>SENT',
  'SENT>ACCEPTED',
  'SENT>EXPIRED',
  'CREATED>REVOKED',
  'SENT>REVOKED',
]);

const INVITATION_PATH: Readonly<Record<InvitationStatus, readonly InvitationStatus[]>> = {
  CREATED: [],
  SENT: ['SENT'],
  ACCEPTED: ['SENT', 'ACCEPTED'],
  EXPIRED: ['SENT', 'EXPIRED'],
  REVOKED: ['REVOKED'],
};

const pairs = <S extends string>(states: readonly S[]) =>
  states.flatMap((from) => states.map((to) => ({ from, to })));

const INSERT_USER_SQL =
  "INSERT INTO identity.users (id, status) VALUES (COALESCE($1::uuid, gen_random_uuid()), COALESCE($2, 'PENDING_VERIFICATION')) RETURNING id";
const SET_USER_STATUS_SQL = 'UPDATE identity.users SET status = $2 WHERE id = $1';
const USER_STATUS_SQL = 'SELECT status FROM identity.users WHERE id = $1';

const INSERT_HOUSEHOLD_SQL = 'INSERT INTO identity.households DEFAULT VALUES RETURNING id';
const INSERT_INVITATION_SQL =
  "INSERT INTO identity.household_invitations (household_id, invited_by_user_id, status, sent_at) VALUES ($1, $2, COALESCE($3, 'CREATED'), $4) RETURNING id";
// moves an invitation to $2 with the timestamps household_invitations_timestamps_check expects of it
const MOVE_INVITATION_SQL = `UPDATE identity.household_invitations SET
  status = $2::text,
  sent_at = CASE WHEN $2::text IN ('SENT', 'ACCEPTED', 'EXPIRED') THEN COALESCE(sent_at, now())
                 WHEN $2::text = 'REVOKED' THEN sent_at END,
  accepted_at = CASE WHEN $2::text = 'ACCEPTED' THEN COALESCE(accepted_at, now()) END,
  accepted_by_user_id = CASE WHEN $2::text = 'ACCEPTED' THEN $3::uuid END,
  revoked_at = CASE WHEN $2::text = 'REVOKED' THEN COALESCE(revoked_at, now()) END
  WHERE id = $1`;
const INVITATION_STATUS_SQL = 'SELECT status FROM identity.household_invitations WHERE id = $1';

const INSERT_MEMBER_SQL =
  'INSERT INTO identity.household_members (household_id, user_id, household_role) VALUES ($1, $2, $3) RETURNING id';

const INSERT_CONSENT_SQL =
  "INSERT INTO identity.consents (user_id, consent_type, scope, household_id, status) VALUES ($1, 'marketing', $2, $3, $4)";
const UPSERT_PREFERENCE_SQL =
  'INSERT INTO identity.communication_preferences (user_id, channel, topic, enabled) VALUES ($1, $2, $3, $4) ON CONFLICT (user_id, channel, topic) DO UPDATE SET enabled = EXCLUDED.enabled RETURNING id';
const PREFERENCES_SQL =
  'SELECT channel, topic, enabled FROM identity.communication_preferences WHERE user_id = $1 ORDER BY channel COLLATE "C", topic COLLATE "C"';

describe('FIX-ID-003 D6: the identity backstop against a real PostgreSQL', () => {
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  const db = (): Database => {
    if (database === undefined) throw new Error('database not initialised');
    return database;
  };
  const adm = (): DatabaseTestAdmin => {
    if (admin === undefined) throw new Error('admin not initialised');
    return admin;
  };
  const fixture = { inviterId: '', homeownerRoleId: '' };

  /** One statement in its own transaction, through the repositories' `write`. */
  const run = (sql: string, params: readonly QueryParam[] = []): Promise<QueryResult> =>
    db().transaction((tx) => write(tx, sql, params));
  const idOf = async (sql: string, params: readonly QueryParam[] = []): Promise<string> => {
    const id: unknown = (await run(sql, params)).rows[0]?.id;
    if (typeof id !== 'string') throw new Error('the fixture insert returned no id');
    return id;
  };
  /**
   * The statement is refused with `constraint` on the cause of the domain code D10 maps it to
   * (`IDENTITY_WRITE_REJECTED` for a constraint outside the map), with no details.
   */
  const refusedBy = async (
    constraint: string,
    work: (tx: Transaction) => Promise<unknown>,
  ): Promise<void> => {
    const error = await appRejection(db().transaction(work));
    expect(error.code).toBe(identityErrorForConstraint(constraint).code);
    expect(error.details).toBeUndefined();
    expect(constraintOf(error)).toBe(constraint);
  };
  const refused = (constraint: string, sql: string, params: readonly QueryParam[] = []) =>
    refusedBy(constraint, (tx) => write(tx, sql, params));
  const one = async (sql: string, params: readonly QueryParam[]): Promise<unknown> =>
    (await adm().rows<{ value: unknown }>(sql, params))[0];

  const newUser = (): Promise<string> => idOf(INSERT_USER_SQL, [null, null]);
  const userAt = async (status: UserStatus): Promise<string> => {
    const id = await newUser();
    for (const step of ACCOUNT_PATH[status]) await run(SET_USER_STATUS_SQL, [id, step]);
    return id;
  };
  const newHousehold = (): Promise<string> => idOf(INSERT_HOUSEHOLD_SQL);
  const invitationAt = async (status: InvitationStatus): Promise<string> => {
    const id = await idOf(INSERT_INVITATION_SQL, [
      await newHousehold(),
      fixture.inviterId,
      null,
      null,
    ]);
    for (const step of INVITATION_PATH[status]) {
      await run(MOVE_INVITATION_SQL, [id, step, fixture.inviterId]);
    }
    return id;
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
    fixture.inviterId = await newUser();
    fixture.homeownerRoleId = await idOf("SELECT id FROM identity.roles WHERE key = 'homeowner'");
  });

  afterAll(async () => {
    try {
      await admin?.tearDown();
    } finally {
      await database?.close();
    }
  });

  describe('users_status_transition_check (account machine, D1)', () => {
    test('an account is inserted only as PENDING_VERIFICATION', async () => {
      for (const status of ['ACTIVE', 'SUSPENDED', 'CLOSED']) {
        await refused('users_status_transition_check', INSERT_USER_SQL, [newId(), status]);
      }
      const id = newId();
      await run(INSERT_USER_SQL, [id, 'PENDING_VERIFICATION']);
      expect(await one(USER_STATUS_SQL, [id])).toEqual({ status: 'PENDING_VERIFICATION' });
    });

    test.each(pairs(USER_STATUSES))(
      'UPDATE $from -> $to is stored exactly when D1 allows it or the status is unchanged',
      async ({ from, to }) => {
        const id = await userAt(from);
        if (from === to || ACCOUNT_PAIRS.has(`${from}>${to}`)) {
          expect((await run(SET_USER_STATUS_SQL, [id, to])).rowCount).toBe(1);
          expect(await one(USER_STATUS_SQL, [id])).toEqual({ status: to });
        } else {
          await refused('users_status_transition_check', SET_USER_STATUS_SQL, [id, to]);
          expect(await one(USER_STATUS_SQL, [id])).toEqual({ status: from });
        }
      },
    );

    test('a value outside the closed set still reaches users_status_check, on insert and update', async () => {
      await refused('users_status_check', INSERT_USER_SQL, [newId(), 'DELETED']);
      await refused('users_status_check', SET_USER_STATUS_SQL, [await newUser(), 'DELETED']);
    });

    test('an update that keeps a CLOSED status (as erasure does) passes', async () => {
      const id = await userAt('CLOSED');
      const result = await run(
        'UPDATE identity.users SET erased_at = now(), version = version + 1 WHERE id = $1',
        [id],
      );
      expect(result.rowCount).toBe(1);
    });

    test('a fired backstop rolls the whole unit of work back, with no partial row', async () => {
      const id = newId();
      await refusedBy('users_status_transition_check', async (tx) => {
        await write(tx, INSERT_USER_SQL, [id, 'PENDING_VERIFICATION']);
        await write(tx, SET_USER_STATUS_SQL, [id, 'SUSPENDED']);
      });
      expect(await adm().rows(USER_STATUS_SQL, [id])).toEqual([]);
    });
  });

  describe('household_invitations_status_transition_check (invitation machine, D1)', () => {
    test('an invitation is inserted only as CREATED', async () => {
      const household = await newHousehold();
      for (const status of ['SENT', 'ACCEPTED', 'EXPIRED', 'REVOKED']) {
        await refused('household_invitations_status_transition_check', INSERT_INVITATION_SQL, [
          household,
          fixture.inviterId,
          status,
          null,
        ]);
      }
      const id = await idOf(INSERT_INVITATION_SQL, [household, fixture.inviterId, 'CREATED', null]);
      expect(await one(INVITATION_STATUS_SQL, [id])).toEqual({ status: 'CREATED' });
    });

    test.each(pairs(INVITATION_STATUSES))(
      'UPDATE $from -> $to is stored exactly when D1 allows it or the status is unchanged',
      async ({ from, to }) => {
        const id = await invitationAt(from);
        const params = [id, to, fixture.inviterId];
        if (from === to || INVITATION_PAIRS.has(`${from}>${to}`)) {
          expect((await run(MOVE_INVITATION_SQL, params)).rowCount).toBe(1);
          expect(await one(INVITATION_STATUS_SQL, [id])).toEqual({ status: to });
        } else {
          await refused(
            'household_invitations_status_transition_check',
            MOVE_INVITATION_SQL,
            params,
          );
          expect(await one(INVITATION_STATUS_SQL, [id])).toEqual({ status: from });
        }
      },
    );

    test('a value outside the closed set still reaches household_invitations_status_check', async () => {
      await refused('household_invitations_status_check', INSERT_INVITATION_SQL, [
        await newHousehold(),
        fixture.inviterId,
        'PENDING',
        null,
      ]);
    });
  });

  describe('household_invitations_timestamps_check', () => {
    const SET_SQL = (assignments: string) =>
      `UPDATE identity.household_invitations SET ${assignments} WHERE id = $1`;

    test.each([
      {
        case: 'a CREATED invitation with sent_at',
        from: 'CREATED',
        set: 'sent_at = now()',
      },
      { case: 'SENT without sent_at', from: 'CREATED', set: "status = 'SENT'" },
      {
        case: 'ACCEPTED without accepted_by_user_id',
        from: 'SENT',
        set: "status = 'ACCEPTED', accepted_at = now()",
      },
      {
        case: 'ACCEPTED without accepted_at',
        from: 'SENT',
        set: "status = 'ACCEPTED', accepted_by_user_id = invited_by_user_id",
      },
      { case: 'EXPIRED without sent_at', from: 'SENT', set: "status = 'EXPIRED', sent_at = NULL" },
      { case: 'REVOKED without revoked_at', from: 'CREATED', set: "status = 'REVOKED'" },
      { case: 'a SENT invitation with revoked_at', from: 'SENT', set: 'revoked_at = now()' },
      {
        case: 'a SENT invitation with accepted_by_user_id',
        from: 'SENT',
        set: 'accepted_by_user_id = invited_by_user_id',
      },
    ] as const)('$case is refused', async ({ from, set }) => {
      await refused('household_invitations_timestamps_check', SET_SQL(set), [
        await invitationAt(from),
      ]);
    });

    test('an insert as CREATED with sent_at is refused; consistent timestamps are stored', async () => {
      await refused('household_invitations_timestamps_check', INSERT_INVITATION_SQL, [
        await newHousehold(),
        fixture.inviterId,
        'CREATED',
        new Date(),
      ]);
      // a revocation keeps whatever sent_at it had: none from CREATED, the send time from SENT
      const fromCreated = await invitationAt('REVOKED');
      const fromSent = await invitationAt('SENT');
      await run(MOVE_INVITATION_SQL, [fromSent, 'REVOKED', null]);
      const rows = await adm().rows<{ id: string; sent: boolean; revoked: boolean }>(
        'SELECT id, sent_at IS NOT NULL AS sent, revoked_at IS NOT NULL AS revoked FROM identity.household_invitations WHERE id = ANY($1::uuid[])',
        [[fromCreated, fromSent]],
      );
      expect(Object.fromEntries(rows.map((row) => [row.id, [row.sent, row.revoked]]))).toEqual({
        [fromCreated]: [false, true],
        [fromSent]: [true, true],
      });
    });
  });

  describe('<table>_lifecycle_check: inserted active, the end time fixed once set', () => {
    interface LifecycleCase {
      readonly table: string;
      readonly column: string;
      readonly start: string;
      /** Inserts one row with the end column set to `$end` (null for an active row). */
      readonly insert: (end: Date | null) => Promise<{ sql: string; params: QueryParam[] }>;
    }
    const CASES: readonly LifecycleCase[] = [
      {
        table: 'household_members',
        column: 'ended_at',
        start: 'started_at',
        // the household's only member is its owner, so household_members_owner_check stays quiet;
        // its account is CLOSED, so household_members_transition_check lets the membership end
        insert: async (end) => ({
          sql: "INSERT INTO identity.household_members (household_id, user_id, household_role, ended_at) VALUES ($1, $2, 'owner', $3) RETURNING id",
          params: [await newHousehold(), await userAt('CLOSED'), end],
        }),
      },
      {
        table: 'property_access_grants',
        column: 'revoked_at',
        start: 'granted_at',
        insert: async (end) => ({
          sql: "INSERT INTO identity.property_access_grants (property_id, grantee_type, user_id, revoked_at) VALUES ($1, 'user', $2, $3) RETURNING id",
          params: [newId(), await newUser(), end],
        }),
      },
      {
        table: 'role_assignments',
        column: 'revoked_at',
        start: 'assigned_at',
        insert: async (end) => ({
          sql: "INSERT INTO identity.role_assignments (user_id, role_id, scope_type, revoked_at) VALUES ($1, $2, 'platform', $3) RETURNING id",
          params: [await newUser(), fixture.homeownerRoleId, end],
        }),
      },
    ];

    test.each(CASES)(
      '$table $column: an ended insert, a second end and a reopening are refused; one end is stored',
      async ({ table, column, start, insert }) => {
        const constraint = `${table}_lifecycle_check`;
        const ended = await insert(new Date());
        await refused(constraint, ended.sql, ended.params);
        const active = await insert(null);
        const id = await idOf(active.sql, active.params);
        const end = `UPDATE identity.${table} SET ${column} = GREATEST(now(), ${start}) WHERE id = $1`;
        expect((await run(end, [id])).rowCount).toBe(1);
        await refused(
          constraint,
          `UPDATE identity.${table} SET ${column} = ${column} + interval '1 second' WHERE id = $1`,
          [id],
        );
        await refused(constraint, `UPDATE identity.${table} SET ${column} = NULL WHERE id = $1`, [
          id,
        ]);
        // any other column of an ended row may still change
        expect(
          (await run(`UPDATE identity.${table} SET updated_at = now() WHERE id = $1`, [id]))
            .rowCount,
        ).toBe(1);
        const [row] = await adm().rows<{ ended: boolean }>(
          `SELECT ${column} IS NOT NULL AS ended FROM identity.${table} WHERE id = $1`,
          [id],
        );
        expect(row).toEqual({ ended: true });
      },
    );
  });

  describe('household_members_owner_check (ADR-0012 R20)', () => {
    const ROLE_SQL = 'UPDATE identity.household_members SET household_role = $2 WHERE id = $1';
    const END_SQL =
      'UPDATE identity.household_members SET ended_at = GREATEST(now(), started_at) WHERE id = $1';

    test('a member row inserted into a household with no active owner is refused; after an owner it is stored', async () => {
      const household = await newHousehold();
      await refused('household_members_owner_check', INSERT_MEMBER_SQL, [
        household,
        await newUser(),
        'member',
      ]);
      await run(INSERT_MEMBER_SQL, [household, await newUser(), 'owner']);
      expect((await run(INSERT_MEMBER_SQL, [household, await newUser(), 'member'])).rowCount).toBe(
        1,
      );
    });

    test('ending the last active owner while a member remains is refused; a demotion never passes', async () => {
      const household = await newHousehold();
      // a closed account, so household_members_transition_check lets its membership end
      const owner = await idOf(INSERT_MEMBER_SQL, [household, await userAt('CLOSED'), 'owner']);
      const member = await idOf(INSERT_MEMBER_SQL, [household, await newUser(), 'member']);
      await refused('household_members_owner_check', END_SQL, [owner]);
      await refused('household_members_transition_check', ROLE_SQL, [owner, 'member']);
      // R20 closure order: promote first, then end, in one transaction
      await db().transaction(async (tx) => {
        await write(tx, ROLE_SQL, [member, 'owner']);
        await write(tx, END_SQL, [owner]);
      });
      const rows = await adm().rows<{ id: string; household_role: string; active: boolean }>(
        'SELECT id, household_role, ended_at IS NULL AS active FROM identity.household_members WHERE household_id = $1',
        [household],
      );
      expect(
        Object.fromEntries(rows.map((row) => [row.id, [row.household_role, row.active]])),
      ).toEqual({
        [owner]: ['owner', false],
        [member]: ['owner', true],
      });
    });

    test('a sole owner alone may not be demoted, may leave the household empty, and one of two owners may end', async () => {
      const alone = await newHousehold();
      const sole = await idOf(INSERT_MEMBER_SQL, [alone, await userAt('CLOSED'), 'owner']);
      await refused('household_members_transition_check', ROLE_SQL, [sole, 'member']);
      expect((await run(END_SQL, [sole])).rowCount).toBe(1);

      const shared = await newHousehold();
      const first = await idOf(INSERT_MEMBER_SQL, [shared, await userAt('CLOSED'), 'owner']);
      await run(INSERT_MEMBER_SQL, [shared, await newUser(), 'owner']);
      await run(INSERT_MEMBER_SQL, [shared, await newUser(), 'member']);
      expect((await run(END_SQL, [first])).rowCount).toBe(1);
    });
  });

  describe('marketing consent and preferences (invariant 4, D7)', () => {
    const consent = (
      userId: string,
      status: string,
      scope = 'homeowner_account',
      household: string | null = null,
    ) => run(INSERT_CONSENT_SQL, [userId, scope, household, status]);
    const preference = (userId: string, channel: string, topic: string, enabled: boolean) =>
      run(UPSERT_PREFERENCE_SQL, [userId, channel, topic, enabled]);

    test('an enabled marketing preference needs the latest account marketing record GRANTED', async () => {
      const constraint = 'communication_preferences_marketing_consent_check';
      const user = await newUser();
      // no record at all
      await refused(constraint, UPSERT_PREFERENCE_SQL, [user, 'email', 'marketing', true]);
      // a household- or property-scoped grant does not enable an account-level channel
      await consent(user, 'GRANTED', `property:${newId()}`);
      await consent(user, 'GRANTED', 'homeowner_account', await newHousehold());
      await refused(constraint, UPSERT_PREFERENCE_SQL, [user, 'email', 'marketing', true]);
      // disabled marketing and enabled non-marketing topics never need the consent
      await preference(user, 'email', 'marketing', false);
      await preference(user, 'email', 'service_updates', true);
      // the account grant enables; enabling by update is checked as well
      await consent(user, 'GRANTED');
      expect((await preference(user, 'email', 'marketing', true)).rowCount).toBe(1);
      expect((await preference(user, 'sms', 'marketing', true)).rowCount).toBe(1);
      expect(await adm().rows(PREFERENCES_SQL, [user])).toEqual([
        { channel: 'email', topic: 'marketing', enabled: true },
        { channel: 'email', topic: 'service_updates', enabled: true },
        { channel: 'sms', topic: 'marketing', enabled: true },
      ]);
    });

    test('an update that enables a marketing preference after a withdrawal is refused', async () => {
      const user = await newUser();
      await consent(user, 'GRANTED');
      await consent(user, 'WITHDRAWN');
      await preference(user, 'email', 'marketing', false);
      await refused(
        'communication_preferences_marketing_consent_check',
        'UPDATE identity.communication_preferences SET enabled = true WHERE user_id = $1',
        [user],
      );
      // granted again (a new record), enabling is stored
      await consent(user, 'GRANTED');
      expect(
        (
          await run(
            'UPDATE identity.communication_preferences SET enabled = true WHERE user_id = $1',
            [user],
          )
        ).rowCount,
      ).toBe(1);
    });

    test('a WITHDRAWN marketing record appended by direct SQL is stored and disables every marketing preference', async () => {
      const user = await newUser();
      await consent(user, 'GRANTED');
      await preference(user, 'email', 'marketing', true);
      await preference(user, 'sms', 'marketing', true);
      await preference(user, 'email', 'service_updates', true);
      expect((await consent(user, 'WITHDRAWN')).rowCount).toBe(1);
      expect(await adm().rows(PREFERENCES_SQL, [user])).toEqual([
        { channel: 'email', topic: 'marketing', enabled: false },
        { channel: 'email', topic: 'service_updates', enabled: true },
        { channel: 'sms', topic: 'marketing', enabled: false },
      ]);
      const records = await adm().rows<{ status: string }>(
        "SELECT status FROM identity.consents WHERE user_id = $1 AND consent_type = 'marketing' ORDER BY seq",
        [user],
      );
      expect(records.map((record) => record.status)).toEqual(['GRANTED', 'WITHDRAWN']);
    });

    test('a scoped marketing withdrawal disables too, and a withdrawal with nothing enabled is still stored', async () => {
      const user = await newUser();
      await consent(user, 'GRANTED');
      await preference(user, 'email', 'marketing', true);
      expect((await consent(user, 'WITHDRAWN', `property:${newId()}`)).rowCount).toBe(1);
      expect(await adm().rows(PREFERENCES_SQL, [user])).toEqual([
        { channel: 'email', topic: 'marketing', enabled: false },
      ]);
      const bare = await newUser();
      expect((await consent(bare, 'WITHDRAWN')).rowCount).toBe(1);
    });

    test('a withdrawal of another consent type leaves marketing preferences alone', async () => {
      const user = await newUser();
      await consent(user, 'GRANTED');
      await preference(user, 'email', 'marketing', true);
      await run(
        "INSERT INTO identity.consents (user_id, consent_type, scope, status) VALUES ($1, 'media_capture', 'homeowner_account', 'WITHDRAWN')",
        [user],
      );
      expect(await adm().rows(PREFERENCES_SQL, [user])).toEqual([
        { channel: 'email', topic: 'marketing', enabled: true },
      ]);
    });
  });

  describe('auth_identity_references never change (invariant 1)', () => {
    test('an UPDATE is refused and the row is unchanged; an insert and a delete (erasure) still work', async () => {
      const user = await newUser();
      const other = await newUser();
      const subject = `subject-${newId()}`;
      const id = await idOf(
        "INSERT INTO identity.auth_identity_references (user_id, provider, subject) VALUES ($1, 'fake', $2) RETURNING id",
        [user, subject],
      );
      for (const set of ['user_id = $2', "subject = 'moved-' || $2"]) {
        const error = await appRejection(
          run(`UPDATE identity.auth_identity_references SET ${set} WHERE id = $1`, [id, other]),
        );
        expect(error.code).toBe('IDENTITY_WRITE_REJECTED');
        expect(error.details).toBeUndefined();
      }
      expect(
        await adm().rows(
          'SELECT user_id, subject FROM identity.auth_identity_references WHERE id = $1',
          [id],
        ),
      ).toEqual([{ user_id: user, subject }]);
      expect(
        (await run('DELETE FROM identity.auth_identity_references WHERE id = $1', [id])).rowCount,
      ).toBe(1);
    });
  });

  describe('role_assignments_organization_membership_check (ADR-0012 R8; 0030 replaces the 0012 blanket refusal)', () => {
    const roleOf = (kind: string, scopeType: string) =>
      idOf('INSERT INTO identity.roles (key, kind, scope_type) VALUES ($1, $2, $3) RETURNING id', [
        `fixture_${newId().slice(0, 8)}`,
        kind,
        scopeType,
      ]);
    const ASSIGN_SQL =
      'INSERT INTO identity.role_assignments (user_id, role_id, scope_type, scope_id) VALUES ($1, $2, $3, $4)';

    test('an organization-scoped assignment with no active membership is refused; a market-scoped one is stored', async () => {
      const organizationRole = await roleOf('partner', 'organization');
      await refused('role_assignments_organization_membership_check', ASSIGN_SQL, [
        await newUser(),
        organizationRole,
        'organization',
        newId(),
      ]);
      const marketRole = await roleOf('staff', 'market');
      expect(
        (await run(ASSIGN_SQL, [await newUser(), marketRole, 'market', newId()])).rowCount,
      ).toBe(1);
    });
  });

  describe('review fixes: deletes, the membership machine and concurrent owner changes', () => {
    const END_SQL =
      'UPDATE identity.household_members SET ended_at = GREATEST(now(), started_at) WHERE id = $1';
    const ROLE_SQL = 'UPDATE identity.household_members SET household_role = $2 WHERE id = $1';
    const ROWS_SQL =
      'SELECT user_id, household_role FROM identity.household_members WHERE household_id = $1 AND ended_at IS NULL ORDER BY household_role COLLATE "C"';

    test.each([
      { table: 'household_members', column: 'ended_at', start: 'started_at' },
      { table: 'property_access_grants', column: 'revoked_at', start: 'granted_at' },
      { table: 'role_assignments', column: 'revoked_at', start: 'assigned_at' },
    ])(
      '$table: DELETE and TRUNCATE are refused; an active and an ended row both remain',
      async ({ table, column, start }) => {
        const constraint = `${table}_lifecycle_check`;
        const insert = {
          household_members: async () =>
            idOf(INSERT_MEMBER_SQL, [await newHousehold(), await userAt('CLOSED'), 'owner']),
          property_access_grants: async () =>
            idOf(
              "INSERT INTO identity.property_access_grants (property_id, grantee_type, user_id) VALUES ($1, 'user', $2) RETURNING id",
              [newId(), await newUser()],
            ),
          role_assignments: async () =>
            idOf(
              "INSERT INTO identity.role_assignments (user_id, role_id, scope_type) VALUES ($1, $2, 'platform') RETURNING id",
              [await newUser(), fixture.homeownerRoleId],
            ),
        }[table];
        if (insert === undefined) throw new Error(`no fixture for ${table}`);
        const active = await insert();
        const ended = await insert();
        await run(
          `UPDATE identity.${table} SET ${column} = GREATEST(now(), ${start}) WHERE id = $1`,
          [ended],
        );
        for (const id of [active, ended]) {
          await refused(constraint, `DELETE FROM identity.${table} WHERE id = $1`, [id]);
        }
        await refused(constraint, `TRUNCATE identity.${table}`);
        const left = await adm().rows<{ id: string }>(
          `SELECT id FROM identity.${table} WHERE id = ANY($1::uuid[])`,
          [[active, ended]],
        );
        expect(left).toHaveLength(2);
      },
    );

    test('household_members_transition_check: an owner is never demoted, even with another owner left', async () => {
      const household = await newHousehold();
      const first = await idOf(INSERT_MEMBER_SQL, [household, await newUser(), 'owner']);
      await run(INSERT_MEMBER_SQL, [household, await newUser(), 'owner']);
      await refused('household_members_transition_check', ROLE_SQL, [first, 'member']);
      const [row] = await adm().rows<{ household_role: string }>(
        'SELECT household_role FROM identity.household_members WHERE id = $1',
        [first],
      );
      expect(row).toEqual({ household_role: 'owner' });
    });

    test('household_members_transition_check: a membership ends only once its account is CLOSED', async () => {
      const household = await newHousehold();
      const open = await newUser();
      const openOwner = await idOf(INSERT_MEMBER_SQL, [household, open, 'owner']);
      await refused('household_members_transition_check', END_SQL, [openOwner]);
      await run(SET_USER_STATUS_SQL, [open, 'CLOSED']);
      expect((await run(END_SQL, [openOwner])).rowCount).toBe(1);
    });

    test('household_members_transition_check: no promotion of a CLOSED account and no role change of an ended row', async () => {
      const household = await newHousehold();
      await run(INSERT_MEMBER_SQL, [household, await newUser(), 'owner']);
      const closedMember = await idOf(INSERT_MEMBER_SQL, [
        household,
        await userAt('CLOSED'),
        'member',
      ]);
      await refused('household_members_transition_check', ROLE_SQL, [closedMember, 'owner']);
      const endedMember = await idOf(INSERT_MEMBER_SQL, [
        household,
        await userAt('CLOSED'),
        'member',
      ]);
      await run(END_SQL, [endedMember]);
      await refused('household_members_transition_check', ROLE_SQL, [endedMember, 'owner']);
      const openMember = await idOf(INSERT_MEMBER_SQL, [household, await newUser(), 'member']);
      expect((await run(ROLE_SQL, [openMember, 'owner'])).rowCount).toBe(1);
    });

    test('household_members_owner_check: two owners leaving concurrently cannot leave a member without an owner', async () => {
      const household = await newHousehold();
      const [a, b, c] = [await newUser(), await newUser(), await newUser()];
      const rowA = await idOf(INSERT_MEMBER_SQL, [household, a, 'owner']);
      const rowB = await idOf(INSERT_MEMBER_SQL, [household, b, 'owner']);
      await run(INSERT_MEMBER_SQL, [household, c, 'member']);
      // each closes its account and ends its membership by direct SQL, the way D1 allows
      const leave = (userId: string, rowId: string) => async (tx: Transaction) => {
        await write(tx, SET_USER_STATUS_SQL, [userId, 'CLOSED']);
        await write(tx, END_SQL, [rowId]);
      };
      const [first, second] = await contend(
        db(),
        leave(a, rowA),
        leave(b, rowB),
        (sql) => sql === END_SQL,
      );
      expect(first.ok).toBe(true);
      expect(second.ok).toBe(false);
      if (!second.ok) {
        expect(constraintOf(second.error)).toBe('household_members_owner_check');
      }
      expect(await adm().rows(ROWS_SQL, [household])).toEqual([
        { user_id: c, household_role: 'member' },
        { user_id: b, household_role: 'owner' },
      ]);
    });
  });

  test('the backstop objects exist under their D6 names', async () => {
    const triggers = await adm().rows<{ name: string }>(
      'SELECT t.tgname AS name FROM pg_catalog.pg_trigger t JOIN pg_catalog.pg_class c ON c.oid = t.tgrelid JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = \'identity\' AND NOT t.tgisinternal ORDER BY t.tgname COLLATE "C"',
    );
    expect(triggers.map((row) => row.name)).toEqual([
      'auth_identity_references_reject_update',
      'communication_preferences_marketing_consent_guard',
      'consents_marketing_withdrawal_disable',
      'consents_reject_truncate',
      'consents_reject_update_delete',
      // 0073_identity-contact-addresses.sql (FIX-ID-008)
      'contact_addresses_guard_update',
      'deletion_intents_guard_update',
      'deletion_intents_reject_delete',
      'deletion_intents_reject_truncate',
      'deletion_requests_guard_update',
      'deletion_requests_reject_delete',
      'deletion_requests_reject_truncate',
      'export_requests_guard_update',
      'export_requests_reject_delete',
      'export_requests_reject_truncate',
      'household_invitations_status_guard',
      'household_members_lifecycle_guard',
      'household_members_lifecycle_reject_truncate',
      'household_members_owner_check',
      'household_members_transition_guard',
      'organization_invitations_reject_delete',
      'organization_invitations_reject_truncate',
      'organization_invitations_status_guard',
      'organization_memberships_end_guard',
      'organization_memberships_lifecycle_guard',
      'organization_memberships_lifecycle_reject_truncate',
      'property_access_grants_lifecycle_guard',
      'property_access_grants_lifecycle_reject_truncate',
      'role_assignments_admin_last_guard',
      'role_assignments_lifecycle_guard',
      'role_assignments_lifecycle_reject_truncate',
      'role_assignments_organization_guard',
      // FIX-ID-009's identity-role-change-requests migration
      'role_change_requests_guard_update',
      'role_change_requests_reject_truncate',
      'terms_acceptances_reject_truncate',
      'terms_acceptances_reject_update_delete',
      'users_status_guard',
    ]);
    const checks = await adm().rows<{ name: string }>(
      'SELECT conname AS name FROM pg_catalog.pg_constraint WHERE conname = ANY($1::text[]) ORDER BY conname COLLATE "C"',
      [
        [
          'household_invitations_timestamps_check',
          // 0030 drops this one: the rule of R8 is the membership trigger instead
          'role_assignments_scope_type_organization_check',
        ],
      ],
    );
    expect(checks.map((row) => row.name)).toEqual(['household_invitations_timestamps_check']);
  });
});
