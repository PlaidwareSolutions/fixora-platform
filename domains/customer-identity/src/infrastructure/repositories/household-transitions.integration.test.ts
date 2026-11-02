import type { Database, Transaction } from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
} from '@fixora/platform-database/testing';
import { isAppError } from '@fixora/platform-errors';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import type { HouseholdRole } from '../../domain/aggregates/household.js';
import { runCloseAccount, runSuspendUser } from './account-transitions.js';
import { UPDATE_HOUSEHOLD_SQL, householdRepository as households } from './household-repository.js';
import {
  runAcceptHouseholdInvitation,
  runExpireHouseholdInvitation,
  runMarkInvitationSent,
  runRevokeHouseholdInvitation,
} from './household-transitions.js';
import {
  SYSTEM_ACTOR,
  appRejection,
  connectTestDatabase,
  constraintOf,
  contend,
  createActiveAccount,
  householdOwnedBy,
  inOneDay,
  newId,
  sentInvitation,
  userActor,
} from './identity.test-support.js';
import { write } from './sql.js';
import {
  LOCK_USERS_FOR_CHANGE_SQL,
  LOCK_USERS_FOR_SHARE_SQL,
  userAccountRepository as users,
} from './user-account-repository.js';

/**
 * FIX-ID-003 Household runners and the R20 closure against a real PostgreSQL (decisions D3, D4,
 * D6, D8): AC-08, AC-12 and AC-14. Every test creates its own users and households.
 */

describe('FIX-ID-003 Household runners against a real PostgreSQL', () => {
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
  const newUser = async (): Promise<string> =>
    (await inTx((tx) => createActiveAccount(tx))).user.id;
  const versionOf = async (userId: string): Promise<number> =>
    (await inTx((tx) => users.loadAccount(tx, userId)))?.user.version ?? 0;
  const accept = (
    householdId: string,
    invitationId: string,
    acceptorUserId: string,
    householdRole: HouseholdRole = 'member',
  ) =>
    inTx((tx) =>
      runAcceptHouseholdInvitation(tx, {
        householdId,
        invitationId,
        acceptorUserId,
        householdRole,
        now: new Date(),
      }),
    );
  /** Invites and accepts `userId` into the household through the runner. */
  const join = async (
    householdId: string,
    inviterId: string,
    userId: string,
    role: HouseholdRole = 'member',
  ) => {
    const invitationId = await inTx((tx) => sentInvitation(tx, householdId, inviterId));
    const result = await accept(householdId, invitationId, userId, role);
    if (result.outcome !== 'changed') throw new Error('fixture acceptance refused');
    return result.state.membershipId;
  };
  const active = (householdId: string) =>
    adm().rows<{ user_id: string; household_role: string }>(
      'SELECT user_id, household_role FROM identity.household_members WHERE household_id = $1 AND ended_at IS NULL ORDER BY started_at, id',
      [householdId],
    );
  const close = async (userId: string) =>
    inTx(async (tx) =>
      runCloseAccount(tx, {
        actor: userActor(userId),
        userId,
        expectedVersion: (await users.loadAccount(tx, userId))?.user.version ?? 0,
      }),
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
  });

  afterAll(async () => {
    try {
      await admin?.tearDown();
    } finally {
      await database?.close();
    }
  });

  describe('AC-08: acceptance', () => {
    test('an invitation is accepted once, by a non-member, and the household version moves', async () => {
      const owner = await newUser();
      const guest = await newUser();
      const householdId = await inTx((tx) => householdOwnedBy(tx, owner));
      const invitationId = await inTx((tx) => sentInvitation(tx, householdId, owner));
      const first = await accept(householdId, invitationId, guest);
      expect(first.outcome).toBe('changed');
      if (first.outcome !== 'changed') return;
      expect(first.state.invitation).toMatchObject({ status: 'ACCEPTED', acceptedByUserId: guest });
      expect(first.state.householdVersion).toBe(2);
      const second = await accept(householdId, invitationId, await newUser());
      expect(second.outcome === 'refused' && [second.error.code, second.alreadyInState]).toEqual([
        'IDENTITY_TRANSITION_NOT_ALLOWED',
        true,
      ]);
      // an active member cannot accept another invitation of the same household
      const again = await inTx((tx) => sentInvitation(tx, householdId, owner));
      const member = await accept(householdId, again, guest);
      expect(member.outcome === 'refused' && member.error.code).toBe('IDENTITY_ALREADY_MEMBER');
      expect((await active(householdId)).map((row) => row.user_id)).toEqual([owner, guest]);
    });

    test('acceptance after EXPIRED or REVOKED, or of a CREATED invitation, is refused', async () => {
      const owner = await newUser();
      const householdId = await inTx((tx) => householdOwnedBy(tx, owner));
      const revokedId = await inTx((tx) => sentInvitation(tx, householdId, owner));
      const revoked = await inTx((tx) =>
        runRevokeHouseholdInvitation(tx, {
          actor: userActor(owner),
          householdId,
          invitationId: revokedId,
          now: new Date(),
        }),
      );
      expect(revoked.outcome).toBe('changed');
      const expiredId = await inTx(async (tx) => {
        const invitation = await households.addInvitation(tx, {
          householdId,
          invitedByUserId: owner,
          expiresAt: inOneDay(),
        });
        const sent = await runMarkInvitationSent(tx, {
          householdId,
          invitationId: invitation.id,
          now: new Date(),
        });
        if (sent.outcome !== 'changed') throw new Error('fixture send refused');
        return invitation.id;
      });
      const early = await inTx((tx) =>
        runExpireHouseholdInvitation(tx, { householdId, invitationId: expiredId, now: new Date() }),
      );
      expect(early.outcome === 'refused' && early.error.code).toBe(
        'IDENTITY_INVITATION_NOT_EXPIRED',
      );
      const expired = await inTx((tx) =>
        runExpireHouseholdInvitation(tx, {
          householdId,
          invitationId: expiredId,
          now: inOneDay(inOneDay()),
        }),
      );
      expect(expired.outcome).toBe('changed');
      const created = await inTx((tx) =>
        households.addInvitation(tx, {
          householdId,
          invitedByUserId: owner,
          expiresAt: inOneDay(),
        }),
      );
      for (const [invitationId, state] of [
        [revokedId, 'REVOKED'],
        [expiredId, 'EXPIRED'],
        [created.id, 'CREATED'],
      ] as const) {
        const result = await accept(householdId, invitationId, await newUser());
        expect(result.outcome === 'refused' && result.error.details).toEqual({
          machine: 'household_invitation',
          operation: 'AcceptHouseholdInvitation',
          current_state: state,
        });
      }
      const unknown = await accept(householdId, newId(), await newUser());
      expect(unknown.outcome === 'refused' && unknown.error.details).toMatchObject({
        current_state: 'none',
      });
      expect((await active(householdId)).map((row) => row.user_id)).toEqual([owner]);
    });

    test('acceptance into a household with no active owner, or by a restricted account, is refused', async () => {
      const owner = await newUser();
      const householdId = await inTx((tx) => householdOwnedBy(tx, owner));
      const invitationId = await inTx((tx) => sentInvitation(tx, householdId, owner));
      const suspended = await newUser();
      await inTx((tx) =>
        runSuspendUser(tx, { actor: SYSTEM_ACTOR, userId: suspended, expectedVersion: 2 }),
      );
      const bySuspended = await accept(householdId, invitationId, suspended);
      expect(bySuspended.outcome === 'refused' && bySuspended.error.details).toEqual({
        operation: 'AcceptHouseholdInvitation',
        account_status: 'SUSPENDED',
      });
      // the lone owner closes: the household is left without members, and its invitation cannot re-open it
      expect((await close(owner)).outcome).toBe('changed');
      expect(await active(householdId)).toEqual([]);
      const ownerless = await accept(householdId, invitationId, await newUser());
      expect(ownerless.outcome === 'refused' && ownerless.error.code).toBe(
        'IDENTITY_HOUSEHOLD_OWNER_REQUIRED',
      );
      // by direct SQL the backstop refuses a member row into the ownerless household, translated
      const error = await appRejection(
        inTx((tx) =>
          write(
            tx,
            "INSERT INTO identity.household_members (household_id, user_id, household_role) VALUES ($1, $2, 'member')",
            [householdId, owner],
          ),
        ),
      );
      expect([error.code, constraintOf(error)]).toEqual([
        'IDENTITY_HOUSEHOLD_OWNER_REQUIRED',
        'household_members_owner_check',
      ]);
    });

    test('two concurrent acceptances of one invitation at one household version: one commits', async () => {
      const owner = await newUser();
      const [a, b] = [await newUser(), await newUser()];
      const householdId = await inTx((tx) => householdOwnedBy(tx, owner));
      const invitationId = await inTx((tx) => sentInvitation(tx, householdId, owner));
      const input = (acceptorUserId: string) => ({
        householdId,
        invitationId,
        acceptorUserId,
        householdRole: 'member' as const,
        now: new Date(),
      });
      const [first, second] = await contend(
        db(),
        (tx) => runAcceptHouseholdInvitation(tx, input(a)),
        (tx) => runAcceptHouseholdInvitation(tx, input(b)),
        (sql) => sql === UPDATE_HOUSEHOLD_SQL,
      );
      expect(first.ok && first.value.outcome).toBe('changed');
      expect(!second.ok && isAppError(second.error) && second.error.code).toBe(
        'IDENTITY_HOUSEHOLD_VERSION_CONFLICT',
      );
      expect((await active(householdId)).map((row) => row.user_id)).toEqual([owner, a]);
    });

    test("an acceptance racing the acceptor's CloseAccount leaves no active membership of a CLOSED user, in either order", async () => {
      for (const acceptFirst of [true, false]) {
        const owner = await newUser();
        const guest = await newUser();
        const householdId = await inTx((tx) => householdOwnedBy(tx, owner));
        const invitationId = await inTx((tx) => sentInvitation(tx, householdId, owner));
        const acceptance = (tx: Transaction) =>
          runAcceptHouseholdInvitation(tx, {
            householdId,
            invitationId,
            acceptorUserId: guest,
            householdRole: 'member',
            now: new Date(),
          });
        const closure = (tx: Transaction) =>
          runCloseAccount(tx, { actor: userActor(guest), userId: guest, expectedVersion: 2 });
        if (acceptFirst) {
          const [accepted, closed] = await contend(
            db(),
            acceptance,
            closure,
            (sql) => sql === LOCK_USERS_FOR_CHANGE_SQL,
          );
          expect(accepted.ok && accepted.value.outcome).toBe('changed');
          expect(
            closed.ok && closed.value.outcome === 'changed' && closed.value.state.endedMemberships,
          ).toHaveLength(1);
        } else {
          const [closed, accepted] = await contend(
            db(),
            closure,
            acceptance,
            (sql) => sql === LOCK_USERS_FOR_SHARE_SQL,
          );
          expect(closed.ok && closed.value.outcome).toBe('changed');
          expect(
            accepted.ok && accepted.value.outcome === 'refused' && accepted.value.error.code,
          ).toBe('IDENTITY_ACCOUNT_RESTRICTED');
        }
        expect((await inTx((tx) => users.loadAccount(tx, guest)))?.user.status).toBe('CLOSED');
        expect((await active(householdId)).map((row) => row.user_id)).toEqual([owner]);
      }
    });
  });

  describe('AC-12 and AC-14: household roles and the R20 closure', () => {
    test('an acceptance as owner gives a second owner; either owner may then close without a promotion', async () => {
      const owner = await newUser();
      const coOwner = await newUser();
      const householdId = await inTx((tx) => householdOwnedBy(tx, owner));
      await join(householdId, owner, coOwner, 'owner');
      expect(await active(householdId)).toEqual([
        { user_id: owner, household_role: 'owner' },
        { user_id: coOwner, household_role: 'owner' },
      ]);
      const closed = await close(owner);
      expect(closed.outcome === 'changed' && closed.state.promotions).toEqual([]);
      expect(await active(householdId)).toEqual([{ user_id: coOwner, household_role: 'owner' }]);
    });

    test.each([2, 3])(
      'the last owner of a %i-member household closes: the earliest member is promoted and the owner leaves, in one transaction',
      async (size) => {
        const owner = await newUser();
        const householdId = await inTx((tx) => householdOwnedBy(tx, owner));
        const others: string[] = [];
        for (let index = 1; index < size; index += 1) {
          const userId = await newUser();
          await join(householdId, owner, userId);
          others.push(userId);
        }
        const before = await inTx((tx) => households.loadHousehold(tx, householdId));
        const closed = await close(owner);
        expect(closed.outcome).toBe('changed');
        if (closed.outcome !== 'changed') return;
        const earliest = others[0] ?? '';
        expect(closed.state.promotions).toEqual([
          { householdId, memberId: expect.any(String) as string, userId: earliest },
        ]);
        expect(closed.state.endedMemberships).toHaveLength(1);
        expect(await active(householdId)).toEqual([
          { user_id: earliest, household_role: 'owner' },
          ...others.slice(1).map((userId) => ({ user_id: userId, household_role: 'member' })),
        ]);
        const after = await inTx((tx) => households.loadHousehold(tx, householdId));
        expect(after?.household.version).toBe((before?.household.version ?? 0) + 1);
      },
    );

    test('a SUSPENDED earliest member is promoted (D4 literal reading of R20)', async () => {
      const owner = await newUser();
      const member = await newUser();
      const householdId = await inTx((tx) => householdOwnedBy(tx, owner));
      await join(householdId, owner, member);
      await inTx(async (tx) =>
        runSuspendUser(tx, {
          actor: SYSTEM_ACTOR,
          userId: member,
          expectedVersion: (await users.loadAccount(tx, member))?.user.version ?? 0,
        }),
      );
      const closed = await close(owner);
      expect(closed.outcome === 'changed' && closed.state.promotions.map((p) => p.userId)).toEqual([
        member,
      ]);
      expect(await active(householdId)).toEqual([{ user_id: member, household_role: 'owner' }]);
    });

    test('alone, the owner closes and the household is left without members', async () => {
      const owner = await newUser();
      const householdId = await inTx((tx) => householdOwnedBy(tx, owner));
      const closed = await close(owner);
      expect(closed.outcome === 'changed' && closed.state.promotions).toEqual([]);
      expect(await active(householdId)).toEqual([]);
    });

    test('the backstop refuses ending the last owner by direct SQL while a member remains', async () => {
      const owner = await newUser();
      const householdId = await inTx((tx) => householdOwnedBy(tx, owner));
      await join(householdId, owner, await newUser());
      const error = await appRejection(
        inTx(async (tx) => {
          // the owner's account closed first, so household_members_transition_check lets it end
          await write(tx, "UPDATE identity.users SET status = 'CLOSED' WHERE id = $1", [owner]);
          return write(
            tx,
            "UPDATE identity.household_members SET ended_at = now() WHERE household_id = $1 AND household_role = 'owner'",
            [householdId],
          );
        }),
      );
      expect([error.code, constraintOf(error)]).toEqual([
        'IDENTITY_HOUSEHOLD_OWNER_REQUIRED',
        'household_members_owner_check',
      ]);
    });

    test('AC-14: of two members started within one millisecond, the earlier is promoted even with the higher id', async () => {
      const owner = await newUser();
      const [earlier, later] = [await newUser(), await newUser()];
      const householdId = await inTx((tx) => householdOwnedBy(tx, owner));
      const suffix = newId().slice(1);
      const [lowId, highId] = [`0${suffix}`, `f${suffix}`];
      const insert =
        'INSERT INTO identity.household_members (id, household_id, user_id, household_role, started_at) VALUES ($1, $2, $3, $4, $5::timestamptz)';
      await adm().rows(insert, [
        highId,
        householdId,
        earlier,
        'member',
        '2026-11-01 10:00:00.000100+00',
      ]);
      await adm().rows(insert, [
        lowId,
        householdId,
        later,
        'member',
        '2026-11-01 10:00:00.000900+00',
      ]);
      const candidates = await inTx((tx) => households.listPromotionCandidates(tx, householdId));
      expect(
        candidates
          .filter((c) => c.userId !== owner)
          .map((c) => [c.id, c.startedAtMicros % 1_000_000n]),
      ).toEqual([
        [highId, 100n],
        [lowId, 900n],
      ]);
      const closed = await close(owner);
      expect(closed.outcome === 'changed' && closed.state.promotions).toEqual([
        { householdId, memberId: highId, userId: earlier },
      ]);
    });

    test('a fired backstop rolls the whole unit of work back, with no partial row', async () => {
      const owner = await newUser();
      const householdId = await inTx((tx) => householdOwnedBy(tx, owner));
      const version = await versionOf(owner);
      const error = await appRejection(
        inTx(async (tx) => {
          const closed = await runCloseAccount(tx, {
            actor: userActor(owner),
            userId: owner,
            expectedVersion: version,
          });
          expect(closed.outcome).toBe('changed');
          // a direct reopening of the ended membership fires household_members_lifecycle_check
          await write(
            tx,
            'UPDATE identity.household_members SET ended_at = NULL WHERE household_id = $1',
            [householdId],
          );
        }),
      );
      expect([error.code, constraintOf(error)]).toEqual([
        'IDENTITY_TRANSITION_NOT_ALLOWED',
        'household_members_lifecycle_check',
      ]);
      // nothing of the closure survived: the account, the membership and the household version
      expect(await inTx((tx) => users.loadAccount(tx, owner))).toMatchObject({
        user: { status: 'ACTIVE', version },
      });
      expect(await active(householdId)).toEqual([{ user_id: owner, household_role: 'owner' }]);
      expect(
        (await inTx((tx) => households.loadHousehold(tx, householdId)))?.household.version,
      ).toBe(1);
    });
  });
});
