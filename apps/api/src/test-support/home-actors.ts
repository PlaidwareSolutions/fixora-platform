/**
 * The actor providers of the FIX-HOME-005 authorization matrix (plan decision D2): one interface
 * the route-table suite `home-matrix.integration.test.ts` runs its cells through, so the same cases
 * run first against the test authoriser (provider A, now) and then against the composed Customer &
 * Identity `Authorizer` (provider B, once FIX-ID-005 merges) without rewriting a case.
 *
 * The six actor kinds of the plan's section 1.2.1: `anonymous` (no credential), `stranger` (an
 * `ACTIVE` user related to nothing under test), `marketOnly` (a user holding only a `market`
 * assignment, which grants nothing in Wave 1: ADR-0012 R9), `member` and `owner` (household roles on
 * the property's household: R20, OD-ID-005-01, OD-HOME-002-01) and `admin` (R17 (b)).
 *
 * **Provider A** sets real users and a real household up through the identity application and
 * decides through `allowanceAuthorizer`, whose key sets are built from the domain's permission
 * declarations (`HOME_PERMISSIONS`, `HOME_GEOGRAPHY_PERMISSIONS`), never from a role name (ADR-0012
 * R10). Under provider A `marketOnly` holds no key at all, so it is a stand-in that proves the cells
 * but not the scope mechanics; `member` holds the member's keys on the owner's household and its
 * properties, without being a member of the household in `identity`. Both are proved by provider B
 * (`provesRoles`), and the completion report marks those cells "partly met until FIX-ID-005".
 * Test-only: excluded from the build.
 */
import { randomUUID } from 'node:crypto';

import {
  GEOGRAPHY_MANAGE,
  GEOGRAPHY_READ,
  HOME_GEOGRAPHY_PERMISSIONS,
  HOME_PERMISSIONS,
  type HomePermission,
  WAITLIST_READ_DEMAND,
} from '@fixora/domain-home-intelligence/application';

import { MEMBER_KEYS, allowanceAuthorizer, grantHousehold, homeowner } from './home-api.js';
import { type IdentityApi, type Principal, activeUser } from './identity-api.js';

/** The actor kinds of the matrix, in the column order of the plan's section 1.2.1. */
export type ActorKind = 'anonymous' | 'stranger' | 'marketOnly' | 'member' | 'owner' | 'admin';

export const ACTOR_KINDS: readonly ActorKind[] = Object.freeze([
  'anonymous',
  'stranger',
  'marketOnly',
  'member',
  'owner',
  'admin',
]);

export interface HomeActor {
  readonly kind: ActorKind;
  /** No principal for `anonymous`. */
  readonly principal: Principal | undefined;
  /** The internal user id; none for `anonymous`. */
  readonly userId: string | undefined;
}

export interface HomeActors {
  /** The provider's name, for test titles. */
  readonly provider: string;
  /**
   * Whether the decisions come from the real Customer & Identity `Authorizer`, so the household-role,
   * the `market`-scope and the real-outage cells are proved (provider B), not only their answers.
   */
  readonly provesRoles: boolean;
  readonly actors: Readonly<Record<ActorKind, HomeActor>>;
  /** The owner's household, the resource of `property.create` (ADR-0011 "Property creation"). */
  readonly householdId: string;
  /** Relates a property to the owner's household, so the owner and the member may reach it. */
  relate(propertyId: string): Promise<void>;
  /** Installs this provider's authoriser on the API again (after a test switched it). */
  apply(): void;
}

export interface HomeActorProvider {
  readonly name: string;
  setUp(api: IdentityApi): Promise<HomeActors>;
}

const keysOf = (permissions: readonly HomePermission[]): string[] =>
  permissions.map((declared) => declared.permission.key);

/** The management keys of FIX-HOME-006 (`platform_admin` only in Wave 1; R9, R12). */
const MANAGEMENT = new Set(keysOf([GEOGRAPHY_READ, GEOGRAPHY_MANAGE, WAITLIST_READ_DEMAND]));

/** Every Home key a homeowner holds without a resource: the serviceability check and the waitlist. */
export const SELF_SERVICE_HOME_KEYS: readonly string[] = Object.freeze(
  keysOf(HOME_GEOGRAPHY_PERMISSIONS).filter((key) => !MANAGEMENT.has(key)),
);

/** Every Home key with no R17 resource type (allowed without a resource). */
const UNBOUND_PROPERTY_KEYS: readonly string[] = Object.freeze(
  HOME_PERMISSIONS.filter((declared) => declared.resourceType === null).map(
    (declared) => declared.permission.key,
  ),
);

/** Every Home Intelligence key (FIX-HOME-002 and FIX-HOME-006 declarations). */
export const ALL_HOME_KEYS: readonly string[] = Object.freeze([
  ...keysOf(HOME_PERMISSIONS),
  ...keysOf(HOME_GEOGRAPHY_PERMISSIONS),
]);

/**
 * Provider A (plan D2): real users and a real household, decisions from `allowanceAuthorizer` over
 * key sets built from the permission declarations. The owner holds every property key on its
 * household and its properties; the member the member's keys (OD-ID-005-01) on the same ids; the
 * stranger the unbound keys every homeowner holds; the admin every Home key on any resource; the
 * `marketOnly` holder nothing (R9).
 */
export const allowanceActorProvider: HomeActorProvider = Object.freeze({
  name: 'provider A (test authoriser from the permission declarations)',
  async setUp(api: IdentityApi): Promise<HomeActors> {
    const owner = await homeowner(api);
    const member = await activeUser(api);
    const stranger = await activeUser(api);
    const marketOnly = await activeUser(api);
    const admin = await activeUser(api);
    // read live by the authoriser, so a property related later is reachable at once
    const ownerResources: string[] = [owner.householdId];
    const memberResources: string[] = [owner.householdId];
    const authorizer = allowanceAuthorizer([
      {
        principal: owner.principal,
        keys: [...keysOf(HOME_PERMISSIONS), ...SELF_SERVICE_HOME_KEYS],
        resources: ownerResources,
      },
      {
        principal: member.principal,
        keys: [...MEMBER_KEYS, ...SELF_SERVICE_HOME_KEYS],
        resources: memberResources,
      },
      {
        principal: stranger.principal,
        keys: [...UNBOUND_PROPERTY_KEYS, ...SELF_SERVICE_HOME_KEYS],
        resources: [],
      },
      { principal: admin.principal, keys: ALL_HOME_KEYS },
    ]);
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
      api.authorizer.use(authorizer);
    };
    apply();
    return Object.freeze({
      provider: allowanceActorProvider.name,
      provesRoles: false,
      actors: Object.freeze(actors),
      householdId: owner.householdId,
      async relate(propertyId: string) {
        await grantHousehold(api, propertyId, owner.householdId);
        ownerResources.push(propertyId);
        memberResources.push(propertyId);
      },
      apply,
    });
  },
});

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
    await api.admin.rows(
      `INSERT INTO identity.role_assignments (user_id, role_id, scope_type)
       SELECT $1, r.id, 'platform' FROM identity.roles r
         JOIN identity.role_permissions rp ON rp.role_id = r.id
         JOIN identity.permissions p ON p.id = rp.permission_id
        WHERE p.key = 'user.reinstate' AND r.kind = 'staff' AND r.scope_type = 'platform'
       RETURNING id`,
      [admin.userId],
    );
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
    });
  },
});

/** The providers the matrix runs under, one switch (plan D2). */
export const HOME_ACTOR_PROVIDERS: readonly HomeActorProvider[] = Object.freeze([
  allowanceActorProvider,
  realActorProvider,
]);
