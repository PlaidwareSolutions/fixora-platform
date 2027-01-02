import {
  AUTH_AUTHORIZER_UNAVAILABLE,
  type AllowingGrant,
  type AuthenticatedPrincipal,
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

import {
  ACCOUNT_DELETION_CANCEL,
  ACCOUNT_DELETION_READ,
  ACCOUNT_DELETION_REQUEST,
} from '../commands/account-deletion-request.js';
import { CONSENT_WITHDRAW } from '../commands/consents.js';
import {
  DATA_EXPORT_DOWNLOAD,
  DATA_EXPORT_READ,
  DATA_EXPORT_REQUEST,
} from '../commands/privacy-export.js';
import { CONSENT_READ } from './consents.js';
import { ACCOUNT_READ } from './current-user.js';
import type { Permission } from '../../domain/aggregates/role-catalog.js';
import type { UserStatus } from '../../domain/aggregates/user-account.js';
import { isUuid } from '../../domain/value-objects/identifiers.js';
import {
  type GrantRef,
  authorizationRepository,
} from '../../infrastructure/repositories/authorization-repository.js';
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
 * 2. **Own context** (D3): `account.register`, `account.read` and, since FIX-ID-006, the three
 *    deletion-request keys `account.deletion.request`, `.cancel` and `.read` and (Part C) the three
 *    privacy-export keys `data-export.request`, `.read` and `.download` (closing an account
 *    opens a deletion request, so a `CLOSED` holder must see and cancel it; a `CLOSED` account holds
 *    no other key), the declarations marked `ownContext`, are allowed to every authenticated principal, mapped or not, in every status, on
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
 * **The allow names its grant** (FIX-SEC-004 hand-off H-S1; ADR-0012 note of 2026-11-09): every allow
 * but an own-context one carries `allowedBy` (role key, role kind, scope type) of the grant that
 * allowed it. Where more than one would, the relationship (household, organization membership, or a
 * non-staff platform role) is named before the staff grant, so a staff member's own capability never
 * counts as staff authority and a staff grant is named only when it is what allowed. The pipeline
 * applies the staff factor and session rules to a staff grant on any route (ADR-0014 note of 2026-11-09).
 *
 * **Organization** (FIX-ID-007): a key of resource type `organization` is decided from the
 * request's `organizationId`, which the route resolved from the owning domain's facade: absent or
 * malformed denies; platform staff holding the key are allowed (R17 (b)); otherwise the user needs
 * an active `OrganizationMembership` there and an active assignment of a role linked to the key
 * (R8). A `market` assignment still grants nothing (R9).
 *
 * **Withdrawing and reading one's own consent need no role** (FIX-ID-010, Z-131; ADR-0012 notes of
 * 2026-12-29 and 2027-01-01): the `homeowner` role links both keys, and a person may lose that role
 * after granting. When no grant allows it, `consent.withdraw` or `consent.read` on no resource or on
 * `user:<own id>` is still allowed to a mapped, not erased account whose status passed step 4: never
 * `CLOSED`, and `SUSPENDED` only for withdrawing (R18). Granting keeps needing the role.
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
    'Customer & Identity Authorizer decisions (FIX-ID-005 D14) by permission key and result: allow, deny, strength_refused (an allow through a staff grant that the staff factor and session rule refused, H-S1) or unavailable; the deny rate by permission surfaces a matrix mistake.',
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
  [
    ACCOUNT_REGISTER,
    ACCOUNT_READ,
    ACCOUNT_DELETION_REQUEST,
    ACCOUNT_DELETION_CANCEL,
    ACCOUNT_DELETION_READ,
    DATA_EXPORT_REQUEST,
    DATA_EXPORT_READ,
    DATA_EXPORT_DOWNLOAD,
  ]
    .filter((declared) => declared.ownContext)
    .map((declared) => declared.permission.key),
);

const ALLOW: AuthorizationDecision = Object.freeze({ kind: 'allow' });

/** An allow that names the grant behind it (ADR-0012 note of 2026-11-09). */
function allowedBy(grant: GrantRef): AuthorizationDecision {
  const named: AllowingGrant = Object.freeze({
    role: grant.role,
    roleKind: grant.roleKind,
    scopeType: grant.scopeType,
  });
  return Object.freeze({ kind: 'allow', allowedBy: named });
}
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
  // the membership grant is named first, so a staff member who also holds a partner role in this
  // organization acts as that partner; only when it does not allow does the staff grant (R17 (b))
  const held = await authorizationRepository.organizationRoleGrant(tx, {
    organizationId,
    userId,
    permissionId: permission.id,
  });
  if (held !== undefined) return allowedBy(held);
  const staff = await authorizationRepository.platformRoleGrant(tx, {
    userId,
    permissionId: permission.id,
    staffOnly: true,
  });
  return staff === undefined ? DENY : allowedBy(staff);
}

/**
 * The rule for a key with no resource type, on no resource or the user's own id (R17): an active
 * `platform`-scope assignment of any role linked to the key. A household role grants nothing here.
 * `GetCommunicationPreferences` asks this same rule for `can_enable` (FIX-HO-017 Part 2, plan D-16
 * step 1; review MINOR-1), so the statement and the route cannot differ.
 */
export function ownAccountGrant(
  tx: Transaction,
  userId: string,
  permission: Pick<Permission, 'id'>,
): Promise<GrantRef | undefined> {
  return authorizationRepository.platformRoleGrant(tx, {
    userId,
    permissionId: permission.id,
    staffOnly: false,
  });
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
    const held = await ownAccountGrant(tx, userId, permission);
    return held === undefined ? DENY : allowedBy(held);
  }
  if (permission.resourceType === 'organization') {
    return organizationDecision(tx, userId, permission, resource, organizationId);
  }
  if (resource?.type !== permission.resourceType) return DENY; // R17: a missing or mismatched resource
  if (!isUuid(resource.id)) return DENY; // no identity row has such an id: nothing to relate to
  // R17 (a) first: the relationship the person holds (household role, or a household's grant on the
  // property) is named when it allows; only when it does not does R17 (b) allow through a staff grant,
  // so a staff member's own household is never counted as staff authority
  let held: GrantRef | undefined;
  if (permission.resourceType === 'household') {
    held = await authorizationRepository.householdRoleGrant(tx, {
      householdId: resource.id,
      userId,
      permissionId: permission.id,
    });
  } else if (permission.resourceType === 'property') {
    held = await authorizationRepository.householdPropertyGrant(tx, {
      propertyId: resource.id,
      userId,
      permissionId: permission.id,
    });
  }
  if (held !== undefined) return allowedBy(held);
  // R17 (b): platform scope contains every resource; the decision names the staff grant, so the staff
  // factor and session rules apply whatever route asked (ADR-0014 note of 2026-11-09)
  const staff = await authorizationRepository.platformRoleGrant(tx, {
    userId,
    permissionId: permission.id,
    staffOnly: true,
  });
  return staff === undefined ? DENY : allowedBy(staff); // a user-typed key reaches only (b)
}

/** One's own consents: allowed without a role too (FIX-ID-010, Z-131). */
const OWN_CONSENT_KEYS: ReadonlySet<string> = new Set([
  CONSENT_WITHDRAW.permission.key,
  CONSENT_READ.permission.key,
]);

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
  const decision = await resourceDecision(
    tx,
    resolved.id,
    permission,
    request.resource,
    request.organizationId,
  );
  if (
    decision.kind === 'deny' &&
    OWN_CONSENT_KEYS.has(key) &&
    request.organizationId === undefined &&
    isOwnOrNoResource(request.resource, resolved.id)
  ) {
    return ALLOW;
  }
  return decision;
}

export interface IdentityAuthorizerOptions {
  /** The handle every decision opens its own read transaction on. */
  readonly database: Database;
  /** The FIX-OBS-002 telemetry port for the counter and the histogram (D14). */
  readonly telemetry: Telemetry;
  /**
   * The staff strength rule (ADR-0014 note of 2026-11-09), applied to the decision before it is
   * counted: throws the refusal when the decision allows through a staff grant and the session is not
   * strong enough. The composition passes `requireStaffGrantStrength` bound to its clock; the pipeline
   * applies the same rule again over every authoriser as the floor. With it, a refused allow is counted
   * as `strength_refused`, never as `allow` (H-S1 review m-1).
   */
  readonly staffStrength?: (
    principal: AuthenticatedPrincipal,
    decision: AuthorizationDecision,
  ) => void;
}

/** The `Authorizer` the `apps/api` bootstrap composes (D15). */
export function createIdentityAuthorizer(options: IdentityAuthorizerOptions): Authorizer {
  if (!isRecord(options))
    throw new TypeError('createIdentityAuthorizer: options must be an object');
  const { database, telemetry, staffStrength } = options;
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
      try {
        staffStrength?.(request.principal, decision);
      } catch (refusal) {
        observe(key, 'strength_refused', startedAt, probe);
        throw refusal;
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
