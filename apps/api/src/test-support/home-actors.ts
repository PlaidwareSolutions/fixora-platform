/**
 * The actor providers of the FIX-HOME-005 authorization matrix (plan decision D2): one interface
 * the route-table suite `home-matrix.integration.test.ts` runs its cells through, so the same cases
 * run first against the test authoriser (provider A) and against the composed Customer &
 * Identity `Authorizer` (provider B) without rewriting a case.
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
 * (`provesRoles`), and the completion report records them proved.
 * Test-only: excluded from the build.
 */
import {
  GEOGRAPHY_MANAGE,
  GEOGRAPHY_READ,
  HOME_GEOGRAPHY_PERMISSIONS,
  HOME_PERMISSIONS,
  type HomePermission,
  WAITLIST_READ_DEMAND,
} from '@fixora/domain-home-intelligence/application';

import {
  CUSTOMER_GRANT,
  MEMBER_KEYS,
  STAFF_GRANT,
  allowanceAuthorizer,
  grantHousehold,
  homeowner,
} from './home-api.js';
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
  /**
   * Provider B only: the scope types of the `marketOnly` holder's active role assignments, and a
   * second user holding the same market assignment beside the automatic `homeowner` one.
   */
  readonly market?: {
    activeScopes(): Promise<readonly string[]>;
    withHomeowner(): Promise<{ readonly principal: Principal; readonly userId: string }>;
  };
  /**
   * Provider B only (FIX-HOME-009 review m-5): a new user holding the admin's platform staff
   * assignment who is also a member of the owner's household, set up as data.
   */
  readonly staffHouseholdMember?: () => Promise<{
    readonly principal: Principal;
    readonly userId: string;
  }>;
}

export interface HomeActorProvider {
  readonly name: string;
  setUp(api: IdentityApi): Promise<HomeActors>;
}

export const keysOf = (permissions: readonly HomePermission[]): string[] =>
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
 * stranger the unbound keys every homeowner holds; the admin every Home key on any resource (the
 * withholding of FIX-SEC-004 M-C is retired: the staff factor rule follows the grant, H-S1); the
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
        // review m-4: named as a household grant, as the real Authorizer names it
        allowedBy: CUSTOMER_GRANT,
      },
      {
        principal: member.principal,
        keys: [...MEMBER_KEYS, ...SELF_SERVICE_HOME_KEYS],
        resources: memberResources,
        allowedBy: CUSTOMER_GRANT,
      },
      {
        principal: stranger.principal,
        keys: [...UNBOUND_PROPERTY_KEYS, ...SELF_SERVICE_HOME_KEYS],
        resources: [],
      },
      // every Home key on any resource through platform scope, as the real Authorizer decides
      // (ADR-0012 R17 (b); the interim withholding of 2026-11-07 retired by the note of 2026-11-09)
      // named as a staff grant, as the real Authorizer names it (FIX-HOME-009 review M-1)
      {
        principal: admin.principal,
        keys: ALL_HOME_KEYS,
        allowedBy: STAFF_GRANT,
      },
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
