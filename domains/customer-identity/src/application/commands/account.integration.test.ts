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
import { isAppError } from '@fixora/platform-errors';
import { runWithContext } from '@fixora/platform-observability';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  type Harness,
  TEST_SYSTEM,
  codeOf,
  createHarness,
  userAt,
  valueOf,
} from './application-integration.test-support.js';
import { TEST_SYSTEM_ACTOR_ID } from './application.test-support.js';
import {
  UPDATE_HOUSEHOLD_SQL,
  householdRepository,
} from '../../infrastructure/repositories/household-repository.js';
import {
  LOCK_USERS_FOR_CHANGE_SQL,
  userAccountRepository,
} from '../../infrastructure/repositories/user-account-repository.js';
import {
  connectTestDatabase,
  contend,
} from '../../infrastructure/repositories/identity.test-support.js';

/**
 * FIX-ID-002 Account commands against a real PostgreSQL (decisions D6, D7, D8, D10, D15): AC-05
 * (stale versions), AC-07 (closure deletes nothing; a closed account is refused every mutation,
 * repeats included), AC-08 (suspended and pending limits; `CreateHousehold` racing the creator's
 * closure), AC-10 (each command writes `identity` plus platform audit only), AC-18 (`ReinstateUser`)
 * and AC-19 (the last owner's closure promotes the earliest member). Fresh users per test.
 */

describe('FIX-ID-002 Account commands against a real PostgreSQL', () => {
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
  const t1 = (): void => {
    assertSingleDomainWrites(recording?.writes ?? [], { domain: 'identity' });
  };
  const account = async (userId: string) =>
    (await db().transaction((tx) => userAccountRepository.loadAccount(tx, userId)))?.user;
  const as = (userId: string) => ({ type: 'user' as const, userId });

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

  test('D10: VerifyUser by the listed test system actor writes the user and one audit row', async () => {
    const pending = await userAt(h(), 'PENDING_VERIFICATION');
    const ran = await h().run((tx) =>
      h().app.commands.verifyUser(tx, {
        actor: TEST_SYSTEM,
        userId: pending.userId,
        expectedVersion: pending.version,
      }),
    );
    expect(valueOf(ran).data.account_status).toBe('ACTIVE');
    expect(ran.tables).toEqual([
      'identity.users',
      'platform.audit_events',
      'platform.outbox_events',
    ]);
    t1();
    const audit = await readAuditEvents(db(), { actorId: TEST_SYSTEM_ACTOR_ID });
    expect(
      audit.filter((row) => row.resource_id === pending.userId).map((row) => row.action),
    ).toEqual(['identity.user.verify']);
  });

  test('AC-05: a stale expected_version answers VERSION_CONFLICT with the current version and changes nothing', async () => {
    const target = await userAt(h(), 'ACTIVE');
    const stale = target.version - 1;
    const commands = [
      (tx: Transaction) =>
        h().app.commands.suspendUser(tx, {
          actor: as(operator),
          userId: target.userId,
          body: { expected_version: stale, reason: 'r' },
        }),
      (tx: Transaction) =>
        h().app.commands.closeUserAccount(tx, {
          actor: as(operator),
          userId: target.userId,
          body: { expected_version: stale, reason: 'r' },
        }),
      (tx: Transaction) =>
        h().app.commands.closeOwnAccount(tx, {
          actor: as(target.userId),
          body: { expected_version: stale },
        }),
    ];
    for (const command of commands) {
      const ran = await h().run(command);
      expect(ran.ok).toBe(false);
      if (!ran.ok && isAppError(ran.error)) {
        expect([ran.error.code, ran.error.status, ran.error.details]).toEqual([
          'VERSION_CONFLICT',
          409,
          { current_version: target.version },
        ]);
      }
    }
    expect(await account(target.userId)).toMatchObject({
      status: 'ACTIVE',
      version: target.version,
    });
  });

  test('AC-07: closure sets CLOSED, deletes nothing, and the closed account is refused every mutation, repeats included', async () => {
    const target = await userAt(h(), 'ACTIVE');
    valueOf(
      await h().run((tx) =>
        h().app.commands.grantConsent(tx, { actor: as(target.userId), consentType: 'marketing' }),
      ),
    );
    const before = await db().transaction((tx) =>
      userAccountRepository.loadAccount(tx, target.userId),
    );
    const auditBefore = await readAuditEvents(db(), { actorId: target.userId });
    const closed = await h().run((tx) =>
      h().app.commands.closeOwnAccount(tx, {
        actor: as(target.userId),
        body: { expected_version: target.version },
      }),
    );
    expect(valueOf(closed).data).toMatchObject({ account_status: 'CLOSED', promotions: [] });
    t1();
    const after = await db().transaction((tx) =>
      userAccountRepository.loadAccount(tx, target.userId),
    );
    expect(after?.profile).toEqual(before?.profile);
    expect(after?.identities).toEqual(before?.identities);
    const auditAfter = await readAuditEvents(db(), { actorId: target.userId });
    expect(auditAfter.slice(0, auditBefore.length)).toEqual(auditBefore);
    expect(
      auditAfter
        .slice(-2)
        .map((row) => row.action)
        .sort(),
    ).toEqual(['identity.deletion_request.request', 'identity.user.close']);
    const version = valueOf(closed).data.version;
    const refusals = await Promise.all([
      h().run((tx) =>
        h().app.commands.grantConsent(tx, { actor: as(target.userId), consentType: 'marketing' }),
      ),
      h().run((tx) =>
        h().app.commands.closeOwnAccount(tx, {
          actor: as(target.userId),
          body: { expected_version: version },
        }),
      ),
      h().run((tx) => h().app.commands.createHousehold(tx, { actor: as(target.userId) })),
      h().run((tx) =>
        h().app.commands.acceptTerms(tx, {
          actor: as(target.userId),
          body: { document_type: 'terms_of_service', version: 'v1' },
        }),
      ),
      h().run((tx) =>
        h().app.commands.updateCommunicationPreference(tx, {
          actor: as(target.userId),
          channel: 'email',
          topic: 'marketing',
          body: { enabled: false },
        }),
      ),
    ]);
    expect(refusals.map(codeOf)).toEqual([
      'IDENTITY_ACCOUNT_RESTRICTED',
      'IDENTITY_TRANSITION_NOT_ALLOWED',
      'IDENTITY_ACCOUNT_RESTRICTED',
      'IDENTITY_ACCOUNT_RESTRICTED',
      'IDENTITY_ACCOUNT_RESTRICTED',
    ]);
    expect(await readAuditEvents(db(), { actorId: target.userId })).toHaveLength(auditAfter.length);
  });

  test('AC-08: a suspended account may close and withdraw a consent, and is refused the rest, repeats included', async () => {
    const target = await userAt(h(), 'ACTIVE');
    valueOf(
      await h().run((tx) =>
        h().app.commands.grantConsent(tx, {
          actor: as(target.userId),
          consentType: 'media_capture',
        }),
      ),
    );
    const suspended = valueOf(
      await h().run((tx) =>
        h().app.commands.suspendUser(tx, {
          actor: as(operator),
          userId: target.userId,
          body: { expected_version: target.version, reason: 'Fraud review' },
        }),
      ),
    );
    t1();
    const refused = [
      await h().run((tx) =>
        h().app.commands.grantConsent(tx, {
          actor: as(target.userId),
          consentType: 'media_capture',
        }),
      ),
      await h().run((tx) =>
        h().app.commands.grantConsent(tx, { actor: as(target.userId), consentType: 'waitlist' }),
      ),
      await h().run((tx) => h().app.commands.createHousehold(tx, { actor: as(target.userId) })),
      await h().run((tx) =>
        h().app.commands.acceptTerms(tx, {
          actor: as(target.userId),
          body: { document_type: 'privacy_policy', version: 'v2' },
        }),
      ),
    ];
    expect(refused.map(codeOf)).toEqual([
      'IDENTITY_ACCOUNT_RESTRICTED',
      'IDENTITY_ACCOUNT_RESTRICTED',
      'IDENTITY_ACCOUNT_RESTRICTED',
      'IDENTITY_ACCOUNT_RESTRICTED',
    ]);
    const withdrawn = await h().run((tx) =>
      h().app.commands.withdrawConsent(tx, {
        actor: as(target.userId),
        consentType: 'media_capture',
      }),
    );
    expect(valueOf(withdrawn).data.status).toBe('WITHDRAWN');
    t1();
    const closed = await h().run((tx) =>
      h().app.commands.closeOwnAccount(tx, {
        actor: as(target.userId),
        body: { expected_version: suspended.data.version },
      }),
    );
    expect(valueOf(closed).data.account_status).toBe('CLOSED');
  });

  test('AC-08: a pending account may accept terms, grant and withdraw consents and close; it may not create a household', async () => {
    const pending = await userAt(h(), 'PENDING_VERIFICATION');
    const actor = as(pending.userId);
    expect(
      valueOf(
        await h().run((tx) =>
          h().app.commands.acceptTerms(tx, {
            actor,
            body: { document_type: 'terms_of_service', version: '2026-11-01' },
          }),
        ),
      ).data.document_type,
    ).toBe('terms_of_service');
    valueOf(
      await h().run((tx) => h().app.commands.grantConsent(tx, { actor, consentType: 'waitlist' })),
    );
    valueOf(
      await h().run((tx) =>
        h().app.commands.withdrawConsent(tx, { actor, consentType: 'waitlist' }),
      ),
    );
    expect(codeOf(await h().run((tx) => h().app.commands.createHousehold(tx, { actor })))).toBe(
      'IDENTITY_ACCOUNT_RESTRICTED',
    );
    const closed = await h().run((tx) =>
      h().app.commands.closeOwnAccount(tx, { actor, body: { expected_version: pending.version } }),
    );
    expect(valueOf(closed).data.account_status).toBe('CLOSED');
  });

  test('AC-08: CreateHousehold racing the creator closure never leaves a CLOSED user as an active owner', async () => {
    for (const closeFirst of [true, false]) {
      const creator = await userAt(h(), 'ACTIVE');
      const ctx = { correlation_id: randomUUID() };
      const create = () => (tx: Transaction) =>
        runWithContext(ctx, () =>
          h().app.commands.createHousehold(tx, { actor: as(creator.userId) }),
        );
      const close = () => (tx: Transaction) =>
        runWithContext(ctx, () =>
          h().app.commands.closeOwnAccount(tx, {
            actor: as(creator.userId),
            body: { expected_version: creator.version },
          }),
        );
      if (closeFirst) {
        await contend(db(), close(), create(), (sql) => sql.includes('FOR SHARE'));
      } else {
        await contend(db(), create(), close(), (sql) => sql === LOCK_USERS_FOR_CHANGE_SQL);
      }
      const owners = await db().transaction(
        async (tx) =>
          (
            await tx.query<{ n: string }>(
              "SELECT count(*)::text AS n FROM identity.household_members m JOIN identity.users u ON u.id = m.user_id WHERE m.user_id = $1 AND m.ended_at IS NULL AND m.household_role = 'owner' AND u.status = 'CLOSED'",
              [creator.userId],
            )
          ).rows[0]?.n,
      );
      expect(owners).toBe('0');
      expect((await account(creator.userId))?.status).toBe('CLOSED');
    }
  });

  test('AC-18: ReinstateUser returns SUSPENDED to ACTIVE with its reason; any other state is refused', async () => {
    const target = await userAt(h(), 'SUSPENDED', operator);
    const ran = await h().run((tx) =>
      h().app.commands.reinstateUser(tx, {
        actor: as(operator),
        userId: target.userId,
        body: { expected_version: target.version, reason: 'Review cleared' },
      }),
    );
    expect(valueOf(ran).data.account_status).toBe('ACTIVE');
    expect(ran.tables).toEqual([
      'identity.users',
      'platform.audit_events',
      'platform.outbox_events',
    ]);
    t1();
    const audit = (await readAuditEvents(db(), { actorId: operator })).filter(
      (row) => row.action === 'identity.user.reinstate' && row.resource_id === target.userId,
    );
    expect(audit.map((row) => row.reason)).toEqual(['Review cleared']);
    const active = valueOf(ran).data.version;
    const pending = await userAt(h(), 'PENDING_VERIFICATION');
    const closed = await userAt(h(), 'CLOSED');
    for (const [userId, version] of [
      [target.userId, active],
      [pending.userId, pending.version],
      [closed.userId, closed.version],
    ] as const) {
      expect(
        codeOf(
          await h().run((tx) =>
            h().app.commands.reinstateUser(tx, {
              actor: as(operator),
              userId,
              body: { expected_version: version, reason: 'Again' },
            }),
          ),
        ),
      ).toBe('IDENTITY_TRANSITION_NOT_ALLOWED');
    }
  });

  test('AC-19: the last owner closure promotes the earliest member in the same transaction; two owners promote nobody', async () => {
    const owner = await userAt(h(), 'ACTIVE');
    const first = await userAt(h(), 'ACTIVE');
    const second = await userAt(h(), 'ACTIVE');
    const created = valueOf(
      await h().run((tx) => h().app.commands.createHousehold(tx, { actor: as(owner.userId) })),
    );
    const householdId = created.data.household_id;
    // invitations fail closed in Wave 1 (AC-13): the fixture adds members through the repository
    const firstMember = await db().transaction((tx) =>
      householdRepository.addMember(tx, {
        householdId,
        userId: first.userId,
        householdRole: 'member',
      }),
    );
    await db().transaction((tx) =>
      householdRepository.addMember(tx, {
        householdId,
        userId: second.userId,
        householdRole: 'member',
      }),
    );
    const closed = await h().run((tx) =>
      h().app.commands.closeOwnAccount(tx, {
        actor: as(owner.userId),
        body: { expected_version: owner.version },
      }),
    );
    expect(valueOf(closed).data.promotions).toEqual([
      { household_id: householdId, household_member_id: firstMember.id, user_id: first.userId },
    ]);
    expect(closed.tables).toEqual([
      'identity.deletion_requests',
      'identity.household_members',
      'identity.households',
      'identity.users',
      'platform.audit_events',
      'platform.outbox_events',
    ]);
    t1();
    const audit = (await readAuditEvents(db(), { actorId: owner.userId })).find(
      (row) => row.action === 'identity.user.close',
    );
    expect(audit?.after_summary).toMatchObject({
      promotions: [{ household_id: householdId, user_id: first.userId }],
    });
    const members = await h().app.queries.listHouseholdMembers(householdId);
    expect(members.members.map((member) => [member.user_id, member.household_role])).toEqual([
      [first.userId, 'owner'],
      [second.userId, 'member'],
    ]);

    // two owners: the closure of one promotes nobody
    const coOwner = await userAt(h(), 'ACTIVE');
    const ownerA = await userAt(h(), 'ACTIVE');
    const shared = valueOf(
      await h().run((tx) => h().app.commands.createHousehold(tx, { actor: as(ownerA.userId) })),
    ).data.household_id;
    await db().transaction((tx) =>
      householdRepository.addMember(tx, {
        householdId: shared,
        userId: coOwner.userId,
        householdRole: 'owner',
      }),
    );
    const closedA = valueOf(
      await h().run((tx) =>
        h().app.commands.closeOwnAccount(tx, {
          actor: as(ownerA.userId),
          body: { expected_version: ownerA.version },
        }),
      ),
    );
    expect(closedA.data.promotions).toEqual([]);
  });

  test('AC-05: two owners closing at once: the household conflict answers VERSION_CONFLICT with the user version; a retry succeeds', async () => {
    const ownerA = await userAt(h(), 'ACTIVE');
    const ownerB = await userAt(h(), 'ACTIVE');
    const householdId = valueOf(
      await h().run((tx) => h().app.commands.createHousehold(tx, { actor: as(ownerA.userId) })),
    ).data.household_id;
    await db().transaction((tx) =>
      householdRepository.addMember(tx, {
        householdId,
        userId: ownerB.userId,
        householdRole: 'owner',
      }),
    );
    const ctx = { correlation_id: randomUUID() };
    const closeOf = (owner: { userId: string; version: number }) => (tx: Transaction) =>
      runWithContext(ctx, () =>
        h().app.commands.closeOwnAccount(tx, {
          actor: as(owner.userId),
          body: { expected_version: owner.version },
        }),
      );
    const [a, b] = await contend(
      db(),
      closeOf(ownerA),
      closeOf(ownerB),
      (sql) => sql === UPDATE_HOUSEHOLD_SQL,
    );
    expect(a.ok).toBe(true);
    expect(b.ok).toBe(false);
    if (!b.ok && isAppError(b.error)) {
      expect([b.error.code, b.error.details]).toEqual([
        'VERSION_CONFLICT',
        { current_version: ownerB.version },
      ]);
    }
    expect((await account(ownerB.userId))?.version).toBe(ownerB.version);
    const retry = await h().run(closeOf(ownerB));
    expect(valueOf(retry).data.account_status).toBe('CLOSED');
  });
});
