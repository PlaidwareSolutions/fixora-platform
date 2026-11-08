import { type PermissionDefinition, definePermission } from '@fixora/platform-auth';

/**
 * The Customer & Identity permission declarations (FIX-ID-002 decision D2; ADR-0012 R11, R16 to
 * R18). Each command or query module declares the permissions of its own operations with
 * `declareIdentityPermission`, owner `customer-identity`, and the application entry exports them as
 * one frozen list (`IDENTITY_PERMISSIONS`). Next to the `platform/auth` definition a declaration
 * carries what its `identity.permissions` row (migration `identity-application`) holds: the resource type (R17;
 * none or exactly one) and the R18 recovery mark. A test holds every declaration equal to its row
 * (AC-16). Which roles hold which key is FIX-ID-005's matrix (migration `identity-authorization-matrix`),
 * never declared here; the `ownContext` mark is the one authorisation fact a declaration carries.
 */

export const PERMISSION_OWNER = 'customer-identity';

/** The resource types of R17 the Wave 1 declarations use. */
export type IdentityResourceType = 'household' | 'organization' | 'property' | 'user';

export interface IdentityPermission {
  /** The `definePermission` result a route's `access` declaration names. */
  readonly permission: PermissionDefinition;
  /** The R17 resource type of the row, or `null` for none. */
  readonly resourceType: IdentityResourceType | null;
  /** The R18 recovery mark of the row. */
  readonly recoveryAllowed: boolean;
  /**
   * FIX-ID-005 D3: an own-context key, allowed by the `Authorizer` to every authenticated principal,
   * mapped or not, in every account status, on no resource or on the principal's own `user` id
   * (registration and reading one's own context). The routes that allow an unregistered principal
   * are exactly these keys (held equal by the API composition test).
   */
  readonly ownContext: boolean;
}

export function declareIdentityPermission(input: {
  readonly key: string;
  readonly description: string;
  readonly resourceType?: IdentityResourceType;
  readonly recoveryAllowed?: boolean;
  readonly ownContext?: boolean;
}): IdentityPermission {
  return Object.freeze({
    permission: definePermission({
      key: input.key,
      owner: PERMISSION_OWNER,
      description: input.description,
    }),
    resourceType: input.resourceType ?? null,
    recoveryAllowed: input.recoveryAllowed ?? false,
    ownContext: input.ownContext ?? false,
  });
}
