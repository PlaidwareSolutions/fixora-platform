import type { Transaction } from '@fixora/platform-database';

/**
 * The Property access aggregate (FIX-ID-001, decision D5): explicit grants of one property to one
 * grantee, a household or a user (ADR-0012 R14), in `identity.property_access_grants`. Possession of
 * a property id grants nothing (specification section 6, invariant 2). The property id is a Home
 * Intelligence id held without a foreign key (Data Architecture section 10).
 */

export const GRANTEE_TYPES = Object.freeze(['household', 'user'] as const);

export type GranteeType = (typeof GRANTEE_TYPES)[number];

export type Grantee =
  | { readonly type: 'household'; readonly householdId: string }
  | { readonly type: 'user'; readonly userId: string };

export interface PropertyAccessGrant {
  readonly id: string;
  readonly propertyId: string;
  readonly grantee: Grantee;
  readonly grantedAt: Date;
  /** Set when the grant ends; a revoked grant grants nothing. */
  readonly revokedAt: Date | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface NewPropertyAccessGrant {
  readonly propertyId: string;
  readonly grantee: Grantee;
}

/** `already-active`: an active grant of that property to that grantee existed; its id. */
export interface GrantOutcome {
  readonly outcome: 'granted' | 'already-active';
  readonly id: string;
}

export type RevokeOutcome = 'revoked' | 'already-revoked' | 'not-found';

/** The Property access repository; the same conventions as the User account repository. */
export interface PropertyAccessRepository {
  grantAccess(tx: Transaction, input: NewPropertyAccessGrant): Promise<GrantOutcome>;
  revokeAccess(tx: Transaction, grantId: string): Promise<RevokeOutcome>;
  loadGrant(tx: Transaction, grantId: string): Promise<PropertyAccessGrant | undefined>;
  /** The id of the active grant of a property to a grantee, `undefined` when none (FIX-ID-004 D9). */
  findActiveGrant(
    tx: Transaction,
    propertyId: string,
    grantee: Grantee,
  ): Promise<string | undefined>;
  /** The active grants of one property, oldest first. */
  listActiveGrants(tx: Transaction, propertyId: string): Promise<readonly PropertyAccessGrant[]>;
}
