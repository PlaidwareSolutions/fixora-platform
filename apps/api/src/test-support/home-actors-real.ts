/**
 * Provider B of the FIX-HOME-005 matrix (plan D2), kept apart from `home-actors.ts` because its
 * fixtures write the `identity` role tables the way FIX-ID-005's own suites do; the role-name scan of
 * `home-policy-review.test.ts` still covers it (no role is named, roles are found by the permission
 * they hold). Test-only: excluded from the build.
 */
import { randomUUID } from 'node:crypto';

import {
  ALL_HOME_KEYS,
  type ActorKind,
  type HomeActor,
  type HomeActorProvider,
  type HomeActors,
} from './home-actors.js';
import { grantHousehold, homeowner } from './home-api.js';
import { type IdentityApi, type Principal, activeUser } from './identity-api.js';

/**
 * Provider B (plan D2): the real Customer & Identity `Authorizer` (`api.authorizer.useReal()`),
 * with every actor set up as data, never by role name (ADR-0012 R10): the owner by creating a
 * household; the member by a `household_members` row whose household role holds `property.read` but
 * not `property.archive`; the admin by a platform assignment of the staff role that holds
 * `user.reinstate` (the first-administrator fixture of FIX-ID-005); the stranger as registered (the
 * automatic `homeowner` assignment gives it the self-service keys); the `marketOnly` holder by a
 * market-scoped staff role linked to every Home key, assigned at a market id, with the automatic
 * `homeowner` assignment revoked so the market assignment is the only one it holds (R9: it grants
 * nothing in Wave 1).
 */
export const realActorProvider: HomeActorProvider = Object.freeze({
  name: 'provider B (the real Customer & Identity authoriser)',
  async setUp(api: IdentityApi): Promise<HomeActors> {
    const owner = await homeowner(api);
    const member = await activeUser(api);
    const stranger = await activeUser(api);
    const marketOnly = await activeUser(api);
    const admin = await activeUser(api);
    const [memberRole] = await api.admin.rows<{ household_role: string }>(
      `SELECT h.household_role FROM identity.household_role_permissions h
         JOIN identity.permissions p ON p.id = h.permission_id
        GROUP BY h.household_role
       HAVING bool_or(p.key = 'property.read') AND NOT bool_or(p.key = 'property.archive')`,
    );
    if (memberRole === undefined) throw new Error('no household role reads but cannot archive');
    await api.admin.rows(
      'INSERT INTO identity.household_members (household_id, user_id, household_role) VALUES ($1, $2, $3) RETURNING id',
      [owner.householdId, member.userId, memberRole.household_role],
    );
    const assignStaff = (userId: string) =>
      api.admin.rows(
        `INSERT INTO identity.role_assignments (user_id, role_id, scope_type)
         SELECT $1, r.id, 'platform' FROM identity.roles r
           JOIN identity.role_permissions rp ON rp.role_id = r.id
           JOIN identity.permissions p ON p.id = rp.permission_id
          WHERE p.key = 'user.reinstate' AND r.kind = 'staff' AND r.scope_type = 'platform'
         RETURNING id`,
        [userId],
      );
    await assignStaff(admin.userId);
    const [marketRole] = await api.admin.rows<{ id: string }>(
      `INSERT INTO identity.roles (key, kind, scope_type) VALUES ($1, 'staff', 'market') RETURNING id`,
      [`fixture_market_${randomUUID().slice(0, 8)}`],
    );
    if (marketRole === undefined) throw new Error('market fixture role not created');
    await api.admin.rows(
      `INSERT INTO identity.role_permissions (role_id, permission_id)
       SELECT $1, id FROM identity.permissions WHERE key = ANY($2::text[]) RETURNING role_id`,
      [marketRole.id, ALL_HOME_KEYS],
    );
    await api.admin.rows(
      `INSERT INTO identity.role_assignments (user_id, role_id, scope_type, scope_id)
       VALUES ($1, $2, 'market', $3) RETURNING id`,
      [marketOnly.userId, marketRole.id, randomUUID()],
    );
    await api.admin.rows(
      `UPDATE identity.role_assignments SET revoked_at = now()
        WHERE user_id = $1 AND scope_type = 'platform' AND revoked_at IS NULL RETURNING id`,
      [marketOnly.userId],
    );
    const actor = (
      kind: ActorKind,
      user: { readonly principal: Principal; readonly userId: string } | undefined,
    ): HomeActor => Object.freeze({ kind, principal: user?.principal, userId: user?.userId });
    const actors: Record<ActorKind, HomeActor> = {
      anonymous: actor('anonymous', undefined),
      stranger: actor('stranger', stranger),
      marketOnly: actor('marketOnly', marketOnly),
      member: actor('member', member),
      owner: actor('owner', owner),
      admin: actor('admin', admin),
    };
    const apply = (): void => {
      api.authorizer.useReal();
    };
    apply();
    return Object.freeze({
      provider: realActorProvider.name,
      provesRoles: true,
      actors: Object.freeze(actors),
      householdId: owner.householdId,
      async relate(propertyId: string) {
        await grantHousehold(api, propertyId, owner.householdId);
      },
      apply,
      // review m-5: the admin's staff assignment plus a membership of the owner's household
      async staffHouseholdMember() {
        const both = await activeUser(api);
        await assignStaff(both.userId);
        await api.admin.rows(
          'INSERT INTO identity.household_members (household_id, user_id, household_role) VALUES ($1, $2, $3) RETURNING id',
          [owner.householdId, both.userId, memberRole.household_role],
        );
        return both;
      },
      market: {
        async activeScopes() {
          const rows = await api.admin.rows<{ scope_type: string }>(
            'SELECT scope_type FROM identity.role_assignments WHERE user_id = $1 AND revoked_at IS NULL',
            [marketOnly.userId],
          );
          return rows.map((row) => row.scope_type);
        },
        async withHomeowner() {
          const both = await activeUser(api);
          await api.admin.rows(
            `INSERT INTO identity.role_assignments (user_id, role_id, scope_type, scope_id)
             VALUES ($1, $2, 'market', $3) RETURNING id`,
            [both.userId, marketRole.id, randomUUID()],
          );
          return both;
        },
      },
    });
  },
});
