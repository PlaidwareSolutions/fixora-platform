import type { AuthIdentity } from '@fixora/platform-auth';
import { recordAuditEvent } from '@fixora/platform-audit';
import { readAuditEvents } from '@fixora/platform-audit/testing';
import type { Database, Transaction } from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
} from '@fixora/platform-database/testing';
import { isAppError } from '@fixora/platform-errors';
import { runWithContext } from '@fixora/platform-observability';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { runRevokeRole } from './access-transitions.js';
import {
  runCloseAccount,
  runReinstateUser,
  runSuspendUser,
  runVerifyUser,
} from './account-transitions.js';
import {
  runGrantConsent,
  runSetCommunicationPreference,
  runWithdrawConsent,
} from './consent-transitions.js';
import {
  SYSTEM_ACTOR,
  appRejection,
  connectTestDatabase,
  constraintOf,
  contend,
  createActiveAccount,
  householdOwnedBy,
  newId,
  recordingTransaction,
  userActor,
} from './identity.test-support.js';
import { householdRepository } from './household-repository.js';
import { roleCatalogRepository } from './role-catalog-repository.js';
import {
  LOCK_USERS_FOR_CHANGE_SQL,
  userAccountRepository as users,
} from './user-account-repository.js';

/**
 * FIX-ID-003 Account runners against a real PostgreSQL (decisions D1, D3, D8, D10): AC-02, AC-06,
 * AC-07, AC-10 and AC-13. Every test creates its own users under fresh ids and asserts only over
 * them.
 */

const MEDIA = (userId: string) => ({
  userId,
  consentType: 'media_capture' as const,
  scope: 'homeowner_account',
  householdId: null,
});

describe('FIX-ID-003 Account transition runners against a real PostgreSQL', () => {
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  const db = (): Database => {
    if (database === undefined) throw new Error('database not initialised');
    return database;
  };
  const inTx = <T>(fn: (tx: Transaction) => Promise<T>): Promise<T> => db().transaction(fn);
  const statusOf = async (userId: string) =>
    (await inTx((tx) => users.loadAccount(tx, userId)))?.user;
  /** An account moved along D1 from PENDING_VERIFICATION through the runners; returns its id. */
  const accountAt = async (status: 'PENDING_VERIFICATION' | 'ACTIVE' | 'SUSPENDED' | 'CLOSED') => {
    const created = await inTx((tx) => users.createAccount(tx, { status: 'PENDING_VERIFICATION' }));
    const id = created.user.id;
    type Step = (
      tx: Transaction,
      input: { actor: typeof SYSTEM_ACTOR; userId: string; expectedVersion: number },
    ) => Promise<{ readonly outcome: string }>;
    const steps: readonly Step[] = {
      PENDING_VERIFICATION: [],
      ACTIVE: [runVerifyUser],
      SUSPENDED: [runVerifyUser, runSuspendUser],
      CLOSED: [runCloseAccount],
    }[status];
    for (const step of steps) {
      const version = (await statusOf(id))?.version ?? 0;
      const result = await inTx((tx) =>
        step(tx, { actor: SYSTEM_ACTOR, userId: id, expectedVersion: version }),
      );
      if (result.outcome !== 'changed') throw new Error('fixture transition refused');
    }
    return id;
  };
  const versionOf = async (userId: string): Promise<number> =>
    (await statusOf(userId))?.version ?? 0;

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
  });

  afterAll(async () => {
    try {
      await admin?.tearDown();
    } finally {
      await database?.close();
    }
  });

  test('D1: each account runner moves along the table and saves at the version read', async () => {
    const id = await accountAt('PENDING_VERIFICATION');
    const verified = await inTx((tx) =>
      runVerifyUser(tx, { actor: SYSTEM_ACTOR, userId: id, expectedVersion: 1 }),
    );
    expect(
      verified.outcome === 'changed' && [verified.state.status, verified.state.version],
    ).toEqual(['ACTIVE', 2]);
    const suspended = await inTx((tx) =>
      runSuspendUser(tx, { actor: SYSTEM_ACTOR, userId: id, expectedVersion: 2 }),
    );
    expect(suspended.outcome === 'changed' && suspended.state.status).toBe('SUSPENDED');
    expect((await statusOf(id))?.status).toBe('SUSPENDED');
  });

  test('AC-02: every account runner on a CLOSED account is refused and writes nothing', async () => {
    const id = await accountAt('CLOSED');
    const version = await versionOf(id);
    const input = { actor: SYSTEM_ACTOR, userId: id, expectedVersion: version };
    for (const result of [
      await inTx((tx) => runVerifyUser(tx, input)),
      await inTx((tx) => runSuspendUser(tx, input)),
      await inTx((tx) => runReinstateUser(tx, { ...input, reason: 'appeal upheld' })),
      await inTx((tx) => runCloseAccount(tx, input)),
    ]) {
      expect(result.outcome === 'refused' && result.error.code).toBe(
        'IDENTITY_TRANSITION_NOT_ALLOWED',
      );
    }
    expect(await statusOf(id)).toMatchObject({ status: 'CLOSED', version });
  });

  test("AC-02: a CLOSED user's direct save is refused by users_status_transition_check and translated", async () => {
    const id = await accountAt('CLOSED');
    const user = await statusOf(id);
    if (user === undefined) throw new Error('fixture user missing');
    const error = await appRejection(
      inTx((tx) => users.saveAccount(tx, { ...user, status: 'ACTIVE' })),
    );
    expect(error.code).toBe('IDENTITY_TRANSITION_NOT_ALLOWED');
    expect(error.details).toBeUndefined();
    expect(constraintOf(error)).toBe('users_status_transition_check');
    expect((await statusOf(id))?.status).toBe('CLOSED');
  });

  test("AC-02: a CLOSED user's remaining role assignment is revoked through the runner", async () => {
    const id = await accountAt('ACTIVE');
    const assignment = await inTx(async (tx) => {
      const homeowner = await roleCatalogRepository.findRoleByKey(tx, 'homeowner');
      if (homeowner === undefined) throw new Error('seeded role missing');
      return roleCatalogRepository.assignRole(tx, {
        userId: id,
        roleId: homeowner.id,
        scope: { type: 'platform' },
      });
    });
    await inTx((tx) =>
      runCloseAccount(tx, { actor: userActor(id), userId: id, expectedVersion: 2 }),
    );
    const revoked = await inTx((tx) =>
      runRevokeRole(tx, { actor: SYSTEM_ACTOR, assignmentId: assignment.id }),
    );
    expect(revoked.outcome).toBe('changed');
    expect(await inTx((tx) => roleCatalogRepository.listActiveAssignments(tx, id))).toEqual([]);
  });

  test('AC-06: a SUSPENDED user may close the account and withdraw consent, and is refused other mutations', async () => {
    const id = await accountAt('ACTIVE');
    await inTx((tx) => runGrantConsent(tx, { actor: userActor(id), key: MEDIA(id) }));
    await inTx((tx) => runSuspendUser(tx, { actor: SYSTEM_ACTOR, userId: id, expectedVersion: 2 }));
    const actor = userActor(id);
    const grant = await inTx((tx) =>
      runGrantConsent(tx, { actor, key: { ...MEDIA(id), consentType: 'audio_narration' } }),
    );
    expect(grant.outcome === 'refused' && grant.error.details).toEqual({
      operation: 'GrantConsent',
      account_status: 'SUSPENDED',
    });
    const preference = await inTx((tx) =>
      runSetCommunicationPreference(tx, {
        actor,
        userId: id,
        channel: 'email',
        topic: 'service_updates',
        enabled: true,
      }),
    );
    expect(preference.outcome === 'refused' && preference.error.code).toBe(
      'IDENTITY_ACCOUNT_RESTRICTED',
    );
    const withdrawn = await inTx((tx) => runWithdrawConsent(tx, { actor, key: MEDIA(id) }));
    expect(withdrawn.outcome).toBe('changed');
    const closed = await inTx((tx) =>
      runCloseAccount(tx, { actor, userId: id, expectedVersion: 3 }),
    );
    expect(closed.outcome === 'changed' && closed.state.user.status).toBe('CLOSED');
  });

  test("AC-06/AC-13: an admin reinstates a SUSPENDED user with a reason, and revokes a suspended user's role", async () => {
    const adminId = await accountAt('ACTIVE');
    const id = await accountAt('SUSPENDED');
    const assignment = await inTx(async (tx) => {
      const role = await roleCatalogRepository.findRoleByKey(tx, 'platform_admin');
      if (role === undefined) throw new Error('seeded role missing');
      return roleCatalogRepository.assignRole(tx, {
        userId: id,
        roleId: role.id,
        scope: { type: 'platform' },
      });
    });
    const revoked = await inTx((tx) =>
      runRevokeRole(tx, { actor: userActor(adminId), assignmentId: assignment.id }),
    );
    expect(revoked.outcome).toBe('changed');
    const blank = await inTx((tx) =>
      runReinstateUser(tx, {
        actor: userActor(adminId),
        userId: id,
        expectedVersion: 3,
        reason: ' ',
      }),
    );
    expect(blank.outcome === 'refused' && blank.error.code).toBe('IDENTITY_REASON_REQUIRED');
    const reinstated = await inTx((tx) =>
      runReinstateUser(tx, {
        actor: userActor(adminId),
        userId: id,
        expectedVersion: 3,
        reason: 'appeal upheld',
      }),
    );
    expect(reinstated.outcome === 'changed' && reinstated.state.status).toBe('ACTIVE');
    // a SUSPENDED actor cannot reinstate anyone (invariant 5)
    const other = await accountAt('SUSPENDED');
    const bySuspended = await inTx((tx) =>
      runReinstateUser(tx, {
        actor: userActor(other),
        userId: other,
        expectedVersion: 3,
        reason: 'self',
      }),
    );
    expect(bySuspended.outcome === 'refused' && bySuspended.error.code).toBe(
      'IDENTITY_ACCOUNT_RESTRICTED',
    );
  });

  test('AC-07: closure keeps the identity reference, the profile and the audit rows, and issues no DELETE', async () => {
    const id = await accountAt('ACTIVE');
    const identity: AuthIdentity = { provider: 'fake', subject: `fixture|close|${newId()}` };
    await inTx((tx) => users.addIdentityReference(tx, id, identity));
    await runWithContext({ correlation_id: 'fixture-close-correlation' }, () =>
      inTx((tx) =>
        recordAuditEvent(tx, {
          actor: { type: 'user', id },
          action: 'fixture.account.touch',
          resource: { type: 'user', id },
          after: { status: 'ACTIVE' },
        }),
      ),
    );
    const auditBefore = await readAuditEvents(db(), { actorId: id });
    expect(auditBefore).toHaveLength(1);
    const before = await inTx((tx) => users.loadAccount(tx, id));

    const statements: string[] = [];
    const result = await inTx((tx) =>
      runCloseAccount(recordingTransaction(tx, statements), {
        actor: userActor(id),
        userId: id,
        expectedVersion: 2,
      }),
    );
    expect(result.outcome).toBe('changed');
    expect(statements.length).toBeGreaterThan(0);
    for (const sql of statements) expect(sql).not.toMatch(/\bDELETE\b/i);

    const after = await inTx((tx) => users.loadAccount(tx, id));
    expect(after?.user).toMatchObject({ status: 'CLOSED', erasedAt: null });
    expect(after?.profile).toEqual(before?.profile);
    expect(after?.identities).toEqual(before?.identities);
    expect(await inTx((tx) => users.findUserIdByIdentity(tx, identity))).toEqual({
      mapped: true,
      userId: id,
    });
    expect(await readAuditEvents(db(), { actorId: id })).toEqual(auditBefore);
  });

  test('AC-10: two connections transition one account at the same version; exactly one commits', async () => {
    const id = await accountAt('ACTIVE');
    const input = { actor: SYSTEM_ACTOR, userId: id, expectedVersion: 2 };
    const [suspend, close] = await contend(
      db(),
      (tx) => runSuspendUser(tx, input),
      (tx) => runCloseAccount(tx, input),
      (sql) => sql === LOCK_USERS_FOR_CHANGE_SQL,
    );
    expect(suspend.ok && suspend.value.outcome).toBe('changed');
    expect(close.ok).toBe(false);
    if (close.ok) return;
    expect(isAppError(close.error) && [close.error.code, close.error.details]).toEqual([
      'IDENTITY_USER_VERSION_CONFLICT',
      { current_version: 3 },
    ]);
    // the loser wrote nothing
    expect(await statusOf(id)).toMatchObject({ status: 'SUSPENDED', version: 3 });
  });

  test('AC-10: a stale expected version is a conflict before anything is written', async () => {
    const id = await accountAt('ACTIVE');
    const error = await appRejection(
      inTx((tx) => runSuspendUser(tx, { actor: SYSTEM_ACTOR, userId: id, expectedVersion: 1 })),
    );
    expect([error.code, error.details]).toEqual([
      'IDENTITY_USER_VERSION_CONFLICT',
      { current_version: 2 },
    ]);
    const missing = await appRejection(
      inTx((tx) =>
        runSuspendUser(tx, { actor: SYSTEM_ACTOR, userId: newId(), expectedVersion: 1 }),
      ),
    );
    expect(missing.code).toBe('IDENTITY_USER_NOT_FOUND');
  });

  test('createActiveAccount still yields an ACTIVE account at version 2', async () => {
    const account = await inTx((tx) => createActiveAccount(tx));
    expect([account.user.status, account.user.version]).toEqual(['ACTIVE', 2]);
  });

  describe('review fixes', () => {
    test("invariant 5: a SUSPENDED or PENDING_VERIFICATION account's exceptions cover its own account only", async () => {
      const suspended = await accountAt('SUSPENDED');
      const pending = await accountAt('PENDING_VERIFICATION');
      const victim = await accountAt('ACTIVE');
      await inTx((tx) => runGrantConsent(tx, { actor: userActor(victim), key: MEDIA(victim) }));
      const version = await versionOf(victim);
      for (const [actorId, status] of [
        [suspended, 'SUSPENDED'],
        [pending, 'PENDING_VERIFICATION'],
      ] as const) {
        const actor = userActor(actorId);
        const close = await inTx((tx) =>
          runCloseAccount(tx, { actor, userId: victim, expectedVersion: version }),
        );
        const withdraw = await inTx((tx) => runWithdrawConsent(tx, { actor, key: MEDIA(victim) }));
        for (const [result, operation] of [
          [close, 'CloseAccount'],
          [withdraw, 'WithdrawConsent'],
        ] as const) {
          expect(result.outcome === 'refused' && [result.error.code, result.error.details]).toEqual(
            ['IDENTITY_ACCOUNT_RESTRICTED', { operation, account_status: status }],
          );
        }
      }
      const grant = await inTx((tx) =>
        runGrantConsent(tx, {
          actor: userActor(pending),
          key: { ...MEDIA(victim), consentType: 'audio_narration' },
        }),
      );
      expect(grant.outcome === 'refused' && grant.error.code).toBe('IDENTITY_ACCOUNT_RESTRICTED');
      expect(await statusOf(victim)).toMatchObject({ status: 'ACTIVE', version });
      expect(
        await inTx((tx) => runWithdrawConsent(tx, { actor: SYSTEM_ACTOR, key: MEDIA(victim) })),
      ).toMatchObject({ outcome: 'changed' });
    });

    test('D3 1b: closure never promotes a CLOSED member; the closure is refused and writes nothing', async () => {
      const owner = await accountAt('ACTIVE');
      const member = await accountAt('ACTIVE');
      const householdId = await inTx((tx) => householdOwnedBy(tx, owner));
      await inTx((tx) =>
        householdRepository.addMember(tx, { householdId, userId: member, householdRole: 'member' }),
      );
      // the member's account closed outside the runner, its membership left active
      const memberUser = await statusOf(member);
      if (memberUser === undefined) throw new Error('member not readable');
      await inTx((tx) => users.saveAccount(tx, { ...memberUser, status: 'CLOSED' }));
      const version = await versionOf(owner);
      const closed = await inTx((tx) =>
        runCloseAccount(tx, { actor: userActor(owner), userId: owner, expectedVersion: version }),
      );
      expect(closed.outcome === 'refused' && [closed.error.code, closed.error.details]).toEqual([
        'IDENTITY_ACCOUNT_RESTRICTED',
        { operation: 'PromoteMember', account_status: 'CLOSED' },
      ]);
      expect(await statusOf(owner)).toMatchObject({ status: 'ACTIVE', version });
      const rows = await inTx(
        async (tx) =>
          (
            await tx.query<{ user_id: string; household_role: string }>(
              'SELECT user_id, household_role FROM identity.household_members WHERE household_id = $1 AND ended_at IS NULL ORDER BY household_role COLLATE "C"',
              [householdId],
            )
          ).rows,
      );
      expect(rows).toEqual([
        { user_id: member, household_role: 'member' },
        { user_id: owner, household_role: 'owner' },
      ]);
    });
  });
});
