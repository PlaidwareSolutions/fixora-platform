import type { Database, Transaction } from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
} from '@fixora/platform-database/testing';
import { isAppError } from '@fixora/platform-errors';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  INSERT_MEMBER_SQL,
  UPDATE_HOUSEHOLD_SQL,
  householdRepository as repository,
} from './household-repository.js';
import {
  appRejection,
  connectTestDatabase,
  constraintOf,
  contend,
  createActiveAccount,
  insideOlderTransaction,
  newId,
} from './identity.test-support.js';
import { userAccountRepository } from './user-account-repository.js';

/**
 * The Household repository against a real PostgreSQL (FIX-ID-001 AC-08, D11 and the failure test
 * "a forced constraint violation rolls the whole transaction back"). Every test creates its own
 * households and users under fresh ids and asserts only over them.
 */

describe('FIX-ID-001 HouseholdRepository against a real PostgreSQL', () => {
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
  const inTx = <T>(fn: (tx: Transaction) => Promise<T>): Promise<T> => db().transaction(fn);
  const createUser = async (): Promise<string> =>
    (await inTx((tx) => createActiveAccount(tx))).user.id;
  /** FIX-ID-003: a membership ends only once its account is CLOSED (household_members_transition_check). */
  const createClosedUser = async (): Promise<string> =>
    inTx(async (tx) => {
      const account = await createActiveAccount(tx);
      await userAccountRepository.saveAccount(tx, { ...account.user, status: 'CLOSED' });
      return account.user.id;
    });
  const createHousehold = async () => inTx((tx) => repository.createHousehold(tx));
  const activeMemberships = async (householdId: string, userId: string): Promise<number> =>
    (
      await adm().rows<{ n: number }>(
        'SELECT count(*)::int AS n FROM identity.household_members WHERE household_id = $1 AND user_id = $2 AND ended_at IS NULL',
        [householdId, userId],
      )
    )[0]?.n ?? -1;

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

  test('createHousehold, members and invitations round-trip through loadHousehold', async () => {
    const id = newId();
    const [owner, member] = [await createUser(), await createUser()];
    const household = await inTx((tx) => repository.createHousehold(tx, { id }));
    expect(household).toMatchObject({ id, version: 1 });
    const added = await inTx(async (tx) => [
      await repository.addMember(tx, { householdId: id, userId: owner, householdRole: 'owner' }),
      await repository.addMember(tx, { householdId: id, userId: member, householdRole: 'member' }),
    ]);
    expect(added.map((outcome) => outcome.outcome)).toEqual(['added', 'added']);
    const invitation = await inTx((tx) =>
      repository.addInvitation(tx, { householdId: id, invitedByUserId: owner }),
    );
    expect(invitation).toMatchObject({ status: 'CREATED', expiresAt: null, sentAt: null });
    const sentAt = new Date(invitation.createdAt.getTime() + 1000);
    const sent = await inTx((tx) =>
      repository.saveInvitation(tx, { ...invitation, status: 'SENT', sentAt }),
    );
    expect(sent).toMatchObject({ id: invitation.id, status: 'SENT', sentAt });
    const loaded = await inTx((tx) => repository.loadHousehold(tx, id));
    expect(loaded?.household).toEqual(household);
    // one transaction gave both the same started_at, so the R20 order falls back to the id
    const byId = [...added].sort((a, b) => (a.id < b.id ? -1 : 1)).map((outcome) => outcome.id);
    expect(loaded?.members.map((m) => m.id)).toEqual(byId);
    expect(
      Object.fromEntries(
        loaded?.members.map((m) => [m.userId, [m.householdRole, m.endedAt]]) ?? [],
      ),
    ).toEqual({ [owner]: ['owner', null], [member]: ['member', null] });
    expect(loaded?.invitations).toEqual([sent]);
    expect(await inTx((tx) => repository.loadHousehold(tx, newId()))).toBeUndefined();
    expect(
      await inTx((tx) => repository.saveInvitation(tx, { ...invitation, id: newId() })),
    ).toBeUndefined();
  });

  test('endMembership closes an active membership once; the user can then be added again', async () => {
    const household = await createHousehold();
    const userId = await createClosedUser();
    // the household's only member is its owner (household_members_owner_check, FIX-ID-003)
    const first = await inTx((tx) =>
      repository.addMember(tx, { householdId: household.id, userId, householdRole: 'owner' }),
    );
    expect(await inTx((tx) => repository.endMembership(tx, first.id))).toBe('ended');
    expect(await inTx((tx) => repository.endMembership(tx, first.id))).toBe('already-ended');
    expect(await inTx((tx) => repository.endMembership(tx, newId()))).toBe('not-found');
    const again = await inTx((tx) =>
      repository.addMember(tx, { householdId: household.id, userId, householdRole: 'owner' }),
    );
    expect(again.outcome).toBe('added');
    expect(again.id).not.toBe(first.id);
    expect(await activeMemberships(household.id, userId)).toBe(1);
  });

  test('endMembership ends a membership committed after its own transaction began, at no earlier than its start', async () => {
    const household = await createHousehold();
    const userId = await createClosedUser();
    const { olderNow, created, result } = await insideOlderTransaction(
      db(),
      () =>
        inTx((tx) =>
          repository.addMember(tx, { householdId: household.id, userId, householdRole: 'owner' }),
        ),
      (tx, added) => repository.endMembership(tx, added.id),
    );
    expect(result).toBe('ended');
    const [row] = await adm().rows<{ started_at: Date; ended_at: Date | null }>(
      'SELECT started_at, ended_at FROM identity.household_members WHERE id = $1',
      [created.id],
    );
    // the membership is younger than the ending transaction, so now() alone would precede it
    expect(row?.started_at.getTime()).toBeGreaterThan(olderNow.getTime());
    expect(row?.ended_at).toEqual(row?.started_at);
  });

  test('promoteMemberToOwner promotes an active member only; an owner row and an unknown id are not promoted', async () => {
    const household = await createHousehold();
    const [owner, member] = [await createUser(), await createUser()];
    const ownerRow = await inTx((tx) =>
      repository.addMember(tx, {
        householdId: household.id,
        userId: owner,
        householdRole: 'owner',
      }),
    );
    const memberRow = await inTx((tx) =>
      repository.addMember(tx, {
        householdId: household.id,
        userId: member,
        householdRole: 'member',
      }),
    );
    expect(await inTx((tx) => repository.promoteMemberToOwner(tx, ownerRow.id))).toBe(
      'not-promotable',
    );
    expect(await inTx((tx) => repository.promoteMemberToOwner(tx, newId()))).toBe('not-promotable');
    expect(await inTx((tx) => repository.promoteMemberToOwner(tx, memberRow.id))).toBe('promoted');
    const roles = await adm().rows<{ user_id: string; household_role: string }>(
      'SELECT user_id, household_role FROM identity.household_members WHERE household_id = $1 AND ended_at IS NULL',
      [household.id],
    );
    expect(Object.fromEntries(roles.map((row) => [row.user_id, row.household_role]))).toEqual({
      [owner]: 'owner',
      [member]: 'owner',
    });
  });

  test('D11: a duplicate active membership is the outcome already-active, not an error', async () => {
    const household = await createHousehold();
    const userId = await createUser();
    const input = { householdId: household.id, userId, householdRole: 'owner' } as const;
    const first = await inTx((tx) => repository.addMember(tx, input));
    expect(
      await inTx((tx) => repository.addMember(tx, { ...input, householdRole: 'member' })),
    ).toEqual({ outcome: 'already-active', id: first.id });
  });

  test('D11: two concurrent addMember calls for one user and household both commit; one active membership exists', async () => {
    const household = await createHousehold();
    const userId = await createUser();
    const input = { householdId: household.id, userId, householdRole: 'owner' } as const;
    const [first, second] = await contend(
      db(),
      (tx) => repository.addMember(tx, input),
      (tx) => repository.addMember(tx, input),
      (sql) => sql === INSERT_MEMBER_SQL,
    );
    if (!first.ok || !second.ok) throw new Error('both membership inserts must commit');
    expect(first.value.outcome).toBe('added');
    expect(second.value).toEqual({ outcome: 'already-active', id: first.value.id });
    expect(await activeMemberships(household.id, userId)).toBe(1);
  });

  test('AC-08: two concurrent saves of one household at the same version: exactly one commits, the other conflicts', async () => {
    const household = await createHousehold();
    const [first, second] = await contend(
      db(),
      (tx) => repository.saveHousehold(tx, household),
      (tx) => repository.saveHousehold(tx, household),
      (sql) => sql === UPDATE_HOUSEHOLD_SQL,
    );
    expect(first).toEqual({ ok: true, value: 2 });
    expect(second.ok).toBe(false);
    if (second.ok || !isAppError(second.error)) throw new Error('expected an AppError');
    expect(second.error.code).toBe('IDENTITY_HOUSEHOLD_VERSION_CONFLICT');
    expect(second.error.details).toEqual({ current_version: 2 });
    expect(
      (await inTx((tx) => repository.loadHousehold(tx, household.id)))?.household.version,
    ).toBe(2);
  });

  test('saveHousehold: a stale version conflicts and an absent household is not found', async () => {
    const household = await createHousehold();
    expect(await inTx((tx) => repository.saveHousehold(tx, household))).toBe(2);
    const stale = await appRejection(inTx((tx) => repository.saveHousehold(tx, household)));
    expect(stale.code).toBe('IDENTITY_HOUSEHOLD_VERSION_CONFLICT');
    const absent = await appRejection(
      inTx((tx) => repository.saveHousehold(tx, { ...household, id: newId() })),
    );
    expect(absent.code).toBe('IDENTITY_HOUSEHOLD_NOT_FOUND');
  });

  test('failure test: a forced constraint violation inside a save rolls the whole transaction back, with no partial row', async () => {
    const householdId = newId();
    const error = await appRejection(
      inTx(async (tx) => {
        await repository.createHousehold(tx, { id: householdId });
        // a user id that exists nowhere: the membership's foreign key refuses it
        await repository.addMember(tx, { householdId, userId: newId(), householdRole: 'owner' });
      }),
    );
    expect(error.code).toBe('IDENTITY_WRITE_REJECTED');
    expect(constraintOf(error)).toBe('household_members_user_id_fkey');
    expect(await inTx((tx) => repository.loadHousehold(tx, householdId))).toBeUndefined();
  });
});
