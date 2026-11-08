import {
  AUTH_AUTHORIZER_UNAVAILABLE,
  type AuthorizationDecision,
  type AuthorizationRequest,
  type AuthorizationResource,
  type Authorizer,
} from '@fixora/platform-auth';
import type { Database, Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';
import {
  type Counter,
  type Histogram,
  type Telemetry,
  defineCounter,
  defineHistogram,
} from '@fixora/platform-observability';
import { isRecord } from '@fixora/shared-types';

import { ACCOUNT_READ } from './current-user.js';
import type { Permission } from '../../domain/aggregates/role-catalog.js';
import type { UserStatus } from '../../domain/aggregates/user-account.js';
import { isUuid } from '../../domain/value-objects/identifiers.js';
import { authorizationRepository } from '../../infrastructure/repositories/authorization-repository.js';
import { userAccountRepository } from '../../infrastructure/repositories/user-account-repository.js';
import { ACCOUNT_REGISTER } from '../commands/register-user.js';

/**
 * The Customer & Identity `Authorizer` (FIX-ID-005 decisions D2 to D4 and D14; FIX-PLAT-005 port;
 * ADR-0012 R1, R9, R14, R16 to R20; ADR-0011 S5, S6, R2). Every decision is read from current
 * `identity` rows in one transaction of its own, opened by the pipeline before any request
 * transaction (ADR-0011 P1 is not engaged), and nothing is cached, so a revocation applies on the
 * next request. In order:
 *
 * 1. The principal is resolved through `AuthIdentityReference` to its User; an unmapped or erased
 *    principal is unmapped. Nothing in provider claims is read: the request carries provider and
 *    subject only (R1).
 * 2. **Own context** (D3): `account.register` and `account.read`, the declarations marked
 *    `ownContext`, are allowed to every authenticated principal, mapped or not, in every status, on
 *    no resource or on `user:<own id>`. An unmapped principal is allowed nothing else.
 * 3. The `identity.permissions` row of the key; no row denies (an undeclared key grants nothing).
 * 4. **Account status** (D3; R18): a `CLOSED` user is denied everything else; a `SUSPENDED` user is
 *    denied everything else unless the row carries the recovery mark (`account.close`,
 *    `consent.withdraw`); `PENDING_VERIFICATION` is treated like `ACTIVE` here (R18 names two
 *    statuses; the FIX-ID-003 actor rule keeps the pending limits in the commands).
 * 5. **Resource** (D4; R9, R14, R17): a key with no resource type is allowed on no resource or on
 *    `user:<own id>` when an active `platform`-scope assignment links a role to it; on another
 *    user's id or any other resource (`market:<id>`) it is denied. A key with a resource type needs
 *    a resource of exactly that type and is allowed through an active `platform`-scope assignment
 *    of a `staff` role linked to it (R17 (b)), or, for `household`, the user's active membership
 *    whose household role is linked to it, or, for `property`, an active household grant on the
 *    property held by a household the user is an active member of with such a role (R17 (a)). A
 *    grant to a user directly grants nothing in Wave 1 (reading R-D); a `user`-typed key is reached
 *    only through (b).
 *
 * **Organization** (FIX-ID-007): a key of resource type `organization` is decided from the
 * request's `organizationId`, which the route resolved from the owning domain's facade: absent or
 * malformed denies; platform staff holding the key are allowed (R17 (b)); otherwise the user needs
 * an active `OrganizationMembership` there and an active assignment of a role linked to the key
 * (R8). A `market` assignment still grants nothing (R9).
 *
 * Any failure (a database error, a malformed row) is thrown as `AUTH_AUTHORIZER_UNAVAILABLE`, so
 * `authorize` answers 503 with that code and nothing is written (ADR-0011 S6). Nothing is logged
 * per decision and no subject enters a label; the outcome counter and duration histogram go
 * through the telemetry port.
 */

export const AUTHORIZER_NAME = 'customer-identity';

/** The outcome counter (D14): allow, deny and unavailable by permission key. */
export const IDENTITY_AUTHORIZATION_DECISIONS = defineCounter({
  name: 'identity.authorization.decisions',
  unit: '1',
  description:
    'Customer & Identity Authorizer decisions (FIX-ID-005 D14) by permission key and result: allow, deny or unavailable; the deny rate by permission surfaces a matrix mistake.',
  labels: ['permission', 'result'],
});

/**
 * The 404-rule visibility probes (FIX-ID-005 review R2): a request carrying `purpose: 'visibility'`
 * is counted here and never in the decisions counter, so a probe's deny (a `platform_admin`
 * revoking a grant is first asked `household.read`) cannot mask a real matrix regression. An
 * outage during a probe still counts as `unavailable` in the decisions counter.
 */
export const IDENTITY_AUTHORIZATION_VISIBILITY_CHECKS = defineCounter({
  name: 'identity.authorization.visibility_checks',
  unit: '1',
  description:
    'Customer & Identity Authorizer 404-rule visibility probes (FIX-ID-005 review R2) by permission key and result: allow or deny; kept apart from the decisions counter.',
  labels: ['permission', 'result'],
});

/** The decision latency (D14), in milliseconds, by result. */
export const IDENTITY_AUTHORIZATION_DURATION = defineHistogram({
  name: 'identity.authorization.duration_ms',
  unit: 'ms',
  description:
    'Customer & Identity Authorizer decision duration (FIX-ID-005 D14): the read transaction behind one decision.',
  labels: ['result'],
});

/** The own-context keys (D3): the declarations marked `ownContext`, never literals. */
export const OWN_CONTEXT_PERMISSION_KEYS: ReadonlySet<string> = new Set(
  [ACCOUNT_REGISTER, ACCOUNT_READ]
    .filter((declared) => declared.ownContext)
    .map((declared) => declared.permission.key),
);

/**
 * Interim hardening (FIX-SEC-004 HIGH review M-C; lead ruling 2026-11-07, interim, founder visibility
 * next round; ADR-0012 note of 2026-11-07 on R17 (b)): the property write keys a `platform`-scope
 * `staff` role no longer reaches through R17 (b). Their routes are homeowner routes, which do not
 * declare the staff factor and session rules, so a staff grant there would act with one factor and a
 * session of up to 30 days. Reads stay; `property-access.grant` (a `/manage` route under the staff
 * rules) stays. A staff member who is also a household member keeps what (a) gives them. Reversed by
 * grant-aware authorisation (FIX-SEC-004 hand-off H-S1). No `/manage` route may declare one of these
 * keys (`apps/api/src/staff-routes.test.ts`).
 */
export const PLATFORM_STAFF_WITHHELD_KEYS: ReadonlySet<string> = new Set([
  'property.create',
  'property.update',
  'property.activate',
  'property.archive',
  'equipment.write',
  'fact.dispute',
  'property-access.revoke',
]);

const ALLOW: AuthorizationDecision = Object.freeze({ kind: 'allow' });
const DENY: AuthorizationDecision = Object.freeze({ kind: 'deny' });

type Resolved =
  | { readonly kind: 'unmapped' }
  | { readonly kind: 'user'; readonly id: string; readonly status: UserStatus };

async function resolve(tx: Transaction, request: AuthorizationRequest): Promise<Resolved> {
  const lookup = await userAccountRepository.findUserIdByIdentity(tx, request.principal.identity);
  if (!lookup.mapped) return { kind: 'unmapped' };
  const account = await userAccountRepository.loadAccount(tx, lookup.userId);
  if (account?.user.erasedAt !== null) return { kind: 'unmapped' };
  return { kind: 'user', id: account.user.id, status: account.user.status };
}

/** The resource is the acting user's own account, or absent. */
function isOwnOrNoResource(resource: AuthorizationResource | undefined, userId?: string): boolean {
  if (resource === undefined) return true;
  return resource.type === 'user' && resource.id === userId;
}

/**
 * An `organization`-typed key (FIX-ID-007; ADR-0012 R8 and the R9 amendment of 2026-11-07,
 * mechanism (a)): decided from `request.organizationId`, which the route resolved from the Supply
 * facade. Absent, malformed, or contradicted by a resource naming another organization: deny (a
 * failed or empty resolution denies). Platform staff holding the key through a `platform` assignment
 * are allowed on any organization (R17 (b)); everyone else needs an active membership there and an
 * active assignment of a role linked to the key (R8). Nothing here reads the `supply` schema, and
 * the id is a claim of the route that grants nothing by itself.
 */
async function organizationDecision(
  tx: Transaction,
  userId: string,
  permission: Permission,
  resource: AuthorizationResource | undefined,
  organizationId: string | undefined,
): Promise<AuthorizationDecision> {
  if (organizationId === undefined || !isUuid(organizationId)) return DENY;
  if (
    resource !== undefined &&
    (resource.type !== 'organization' || resource.id !== organizationId)
  ) {
    return DENY;
  }
  if (
    await authorizationRepository.platformRoleHoldsPermission(tx, {
      userId,
      permissionId: permission.id,
      staffOnly: true,
    })
  ) {
    return ALLOW;
  }
  const held = await authorizationRepository.organizationRoleHoldsPermission(tx, {
    organizationId,
    userId,
    permissionId: permission.id,
  });
  return held ? ALLOW : DENY;
}

async function resourceDecision(
  tx: Transaction,
  userId: string,
  permission: Permission,
  resource: AuthorizationResource | undefined,
  organizationId: string | undefined,
): Promise<AuthorizationDecision> {
  // an organization id beside a key that is not organization-typed is a route that mixes the two
  // scopes: denied, never silently ignored (FIX-ID-007 review; Supply routes must use
  // organization-typed keys with no resource or an organization resource)
  if (organizationId !== undefined && permission.resourceType !== 'organization') return DENY;
  if (permission.resourceType === null) {
    if (!isOwnOrNoResource(resource, userId)) return DENY; // another user's account, or R9
    const held = await authorizationRepository.platformRoleHoldsPermission(tx, {
      userId,
      permissionId: permission.id,
      staffOnly: false,
    });
    return held ? ALLOW : DENY;
  }
  if (permission.resourceType === 'organization') {
    return organizationDecision(tx, userId, permission, resource, organizationId);
  }
  if (resource?.type !== permission.resourceType) return DENY; // R17: a missing or mismatched resource
  if (!isUuid(resource.id)) return DENY; // no identity row has such an id: nothing to relate to
  if (
    !PLATFORM_STAFF_WITHHELD_KEYS.has(permission.key) &&
    (await authorizationRepository.platformRoleHoldsPermission(tx, {
      userId,
      permissionId: permission.id,
      staffOnly: true,
    }))
  ) {
    return ALLOW; // R17 (b): platform scope contains every resource, but the withheld keys (M-C)
  }
  if (permission.resourceType === 'household') {
    const held = await authorizationRepository.householdRoleHoldsPermission(tx, {
      householdId: resource.id,
      userId,
      permissionId: permission.id,
    });
    return held ? ALLOW : DENY;
  }
  if (permission.resourceType === 'property') {
    const held = await authorizationRepository.householdGrantHoldsPermission(tx, {
      propertyId: resource.id,
      userId,
      permissionId: permission.id,
    });
    return held ? ALLOW : DENY;
  }
  return DENY; // a user-typed key, or a type no relationship expresses: (b) only
}

/** One decision over current rows, in the given transaction (D2 to D4). */
export async function decideInTransaction(
  tx: Transaction,
  request: AuthorizationRequest,
): Promise<AuthorizationDecision> {
  const key = request.permission.key;
  const resolved = await resolve(tx, request);
  const userId = resolved.kind === 'user' ? resolved.id : undefined;
  if (OWN_CONTEXT_PERMISSION_KEYS.has(key)) {
    return isOwnOrNoResource(request.resource, userId) ? ALLOW : DENY;
  }
  if (resolved.kind !== 'user') return DENY;
  const permission = await authorizationRepository.findPermission(tx, key);
  if (permission === undefined) return DENY;
  if (resolved.status === 'CLOSED') return DENY;
  if (resolved.status === 'SUSPENDED' && !permission.recoveryAllowed) return DENY;
  return resourceDecision(tx, resolved.id, permission, request.resource, request.organizationId);
}

export interface IdentityAuthorizerOptions {
  /** The handle every decision opens its own read transaction on. */
  readonly database: Database;
  /** The FIX-OBS-002 telemetry port for the counter and the histogram (D14). */
  readonly telemetry: Telemetry;
}

/** The `Authorizer` the `apps/api` bootstrap composes (D15). */
export function createIdentityAuthorizer(options: IdentityAuthorizerOptions): Authorizer {
  if (!isRecord(options))
    throw new TypeError('createIdentityAuthorizer: options must be an object');
  const { database, telemetry } = options;
  if (!isRecord(database) || typeof database.transaction !== 'function') {
    throw new TypeError('createIdentityAuthorizer: database must be a Database');
  }
  if (!isRecord(telemetry) || typeof telemetry.counter !== 'function') {
    throw new TypeError('createIdentityAuthorizer: telemetry must be a Telemetry');
  }
  const decisions: Counter = telemetry.counter(IDENTITY_AUTHORIZATION_DECISIONS);
  const visibility: Counter = telemetry.counter(IDENTITY_AUTHORIZATION_VISIBILITY_CHECKS);
  const duration: Histogram = telemetry.histogram(IDENTITY_AUTHORIZATION_DURATION);
  const observe = (permission: string, result: string, startedAt: number, probe: boolean): void => {
    try {
      if (probe && result !== 'unavailable') {
        visibility.add(1, { permission, result });
        return;
      }
      decisions.add(1, { permission, result });
      duration.record(performance.now() - startedAt, { result });
    } catch {
      // telemetry never changes a decision
    }
  };
  return Object.freeze({
    name: AUTHORIZER_NAME,
    async decide(request: AuthorizationRequest): Promise<AuthorizationDecision> {
      const startedAt = performance.now();
      const key = request.permission.key;
      // the hint never reaches the decision itself (decideInTransaction ignores it)
      const probe = request.purpose === 'visibility';
      let decision: AuthorizationDecision;
      try {
        decision = await database.transaction((tx) => decideInTransaction(tx, request));
      } catch (error) {
        observe(key, 'unavailable', startedAt, probe);
        // S6: the Authorizer cannot read its data; authorize answers 503 with this code
        throw new AppError(AUTH_AUTHORIZER_UNAVAILABLE, { cause: error });
      }
      observe(key, decision.kind, startedAt, probe);
      return decision;
    },
  });
}

/**
 * The sole-holder facade query (D9; ADR-0010 PE-19, OD-0010-1): true when `userId` is `ACTIVE`,
 * holds `permissionKey` through an active `platform`-scope assignment and `RolePermission`, and is
 * the only `ACTIVE` user who does; `SUSPENDED`, `CLOSED`, erased and revoked holders are ignored.
 * False for an unknown key or user. Takes and returns no role key (R10) and no transaction (T2).
 */
export async function isSoleActivePlatformHolder(
  database: Database,
  userId: string,
  permissionKey: string,
): Promise<boolean> {
  if (!isUuid(userId) || typeof permissionKey !== 'string' || permissionKey === '') return false;
  const holders = await database.transaction((tx) =>
    authorizationRepository.countActivePlatformHolders(tx, { userId, permissionKey }),
  );
  return holders.holders === 1 && holders.includesUser;
}
