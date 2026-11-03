import { type PermissionDefinition, definePermission } from '@fixora/platform-auth';

/**
 * The Home Intelligence permission declarations (FIX-HOME-002 decisions D2 and D3; ADR-0012 R11,
 * R16, R17), in the FIX-ID-002 D2 form. Each command or query module declares the permissions of
 * its own operations with `declareHomePermission`, owner `home-intelligence`, and the application
 * entry exports them as one frozen list (`HOME_PERMISSIONS`). Beside the `platform/auth` definition
 * a declaration carries what its `identity.permissions` row (migration `identity-home-permissions`,
 * a Customer & Identity migration under R11) holds: the R17 resource type. No Home key carries the
 * R18 recovery mark. Which roles and household roles hold a key is decided by the Customer &
 * Identity `Authorizer` (R19), never here; the domain checks no permission and branches on no role.
 */

export const PERMISSION_OWNER = 'home-intelligence';

/** The R17 resource types the Wave 1 Home declarations use. */
export type HomeResourceType = 'household' | 'property';

export interface HomePermission {
  /** The `definePermission` result a route's `access` declaration names. */
  readonly permission: PermissionDefinition;
  /** The R17 resource type of the row, or `null` for none. */
  readonly resourceType: HomeResourceType | null;
}

export function declareHomePermission(input: {
  readonly key: string;
  readonly description: string;
  readonly resourceType?: HomeResourceType;
}): HomePermission {
  return Object.freeze({
    permission: definePermission({
      key: input.key,
      owner: PERMISSION_OWNER,
      description: input.description,
    }),
    resourceType: input.resourceType ?? null,
  });
}
