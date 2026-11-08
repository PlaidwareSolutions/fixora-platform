/**
 * @fixora/domain-customer-identity - the cross-domain facade (`contracts/public.ts`, entry `.`).
 *
 * FIX-ID-002 decision D5 (ADR-0011 T2, ADR-0012 R10; AC-11): the queries other modules and the
 * composition root need, each reading on its own connection and transaction. Nothing here accepts,
 * returns or joins a caller's `Transaction`, and nothing names a role or household-role key:
 * consumers ask for permissions through the `Authorizer`, and a household role would cross as an
 * opaque string. The architecture suite holds both (`ARCH_FACADE_TRANSACTION`,
 * `ARCH_FACADE_ROLE_KEY`). The commands are not here: they run in the request transaction and are
 * reached through the composition-root entry `./application` only.
 *
 * - `resolveActor`: the internal actor behind a verified `(provider, subject)` (D4), for the
 *   pipeline's `ActorResolver`. An unmapped or erased principal is `unregistered`; a failed lookup
 *   rejects with its own code and never degrades to `unregistered`.
 * - `getPropertyAccess`: the property ids a user may access (ADR-0011 R1), from current data with no
 *   cache, so a revocation takes effect on the next request.
 * - `getEffectiveConsent`: the effective status of each of the five consent types on the user's
 *   account scope (FD-14 statement 1), `NOT_GRANTED` where no record exists (fail closed).
 * - `isSoleActivePlatformHolder(userId, permissionKey)` (FIX-ID-005 D9; ADR-0010 PE-19,
 *   OD-0010-1): whether the user is the only `ACTIVE` user holding a platform-scope permission; the
 *   FIX-RISK-005 approval route injects it. It names no role.
 * - `getOrganizationMemberships(userId)` (FIX-ID-007; specification section 8): the organization ids
 *   where the user has an active membership, for the port FIX-SUP-002 declares. It names no role.
 *
 * `createCustomerIdentityAuthorizer({ database, telemetry })` (FIX-ID-005 D2) is the domain's
 * implementation of the `@fixora/platform-auth` `Authorizer` port, composed by the `apps/api`
 * bootstrap in place of `DENY_ALL_AUTHORIZER`; it reads the same data on its own transaction.
 */
import type { Database } from '@fixora/platform-database';
import { isRecord } from '@fixora/shared-types';

import {
  type IdentityAuthorizerOptions,
  PLATFORM_STAFF_WITHHELD_KEYS,
  createIdentityAuthorizer,
  isSoleActivePlatformHolder,
} from '../application/queries/authorizer.js';
import { getEffectiveConsent } from '../application/queries/consents.js';
import { resolveActor } from '../application/queries/current-user.js';
import { getOrganizationMemberships } from '../application/queries/organization.js';
import { getPropertyAccess } from '../application/queries/property-access.js';

/** The internal actor behind a verified identity; `status` is the account status as a string. */
export type CustomerIdentityActor =
  | { readonly kind: 'user'; readonly id: string; readonly status: string }
  | { readonly kind: 'unregistered' };

export interface PropertyAccessView {
  readonly userId: string;
  /** Distinct, in uuid order. */
  readonly propertyIds: readonly string[];
}

export interface EffectiveConsentView {
  readonly userId: string;
  readonly consents: readonly {
    readonly consentType: string;
    readonly scope: string;
    /** `GRANTED`, `WITHDRAWN` or `NOT_GRANTED`. */
    readonly status: string;
  }[];
}

export interface OrganizationMembershipsView {
  readonly userId: string;
  /**
   * The ids of the organizations (`supply.contractors.id`) where the user has an active membership,
   * in membership order. Role keys never cross this facade (ADR-0012 R10); an empty list means the
   * user acts for nobody (FIX-ID-007; FIX-SUP-002 reads it as a decider's scope).
   */
  readonly organizationIds: readonly string[];
}

export interface CustomerIdentityFacade {
  resolveActor(provider: string, subject: string): Promise<CustomerIdentityActor>;
  getPropertyAccess(userId: string): Promise<PropertyAccessView>;
  getEffectiveConsent(userId: string): Promise<EffectiveConsentView>;
  isSoleActivePlatformHolder(userId: string, permissionKey: string): Promise<boolean>;
  /** `GetOrganizationMemberships` for another domain (FIX-ID-007): organization ids only, no role key. */
  getOrganizationMemberships(userId: string): Promise<OrganizationMembershipsView>;
}

export interface CustomerIdentityFacadeOptions {
  /** The handle every facade query opens its own transaction on. */
  readonly database: Database;
}

export function createCustomerIdentityFacade(
  options: CustomerIdentityFacadeOptions,
): CustomerIdentityFacade {
  if (!isRecord(options)) {
    throw new TypeError('createCustomerIdentityFacade: options must be an object');
  }
  const { database } = options;
  if (!isRecord(database) || typeof database.transaction !== 'function') {
    throw new TypeError('createCustomerIdentityFacade: database must be a Database');
  }
  return Object.freeze({
    resolveActor: (provider: string, subject: string) =>
      resolveActor(database, { provider, subject }),
    async getPropertyAccess(userId: string): Promise<PropertyAccessView> {
      const access = await getPropertyAccess(database, userId);
      return Object.freeze({ userId, propertyIds: access.property_ids });
    },
    isSoleActivePlatformHolder: (userId: string, permissionKey: string) =>
      isSoleActivePlatformHolder(database, userId, permissionKey),
    async getOrganizationMemberships(userId: string): Promise<OrganizationMembershipsView> {
      const memberships = await getOrganizationMemberships(database, userId);
      return Object.freeze({
        userId: memberships.user_id,
        organizationIds: Object.freeze(memberships.memberships.map((m) => m.organization_id)),
      });
    },
    async getEffectiveConsent(userId: string): Promise<EffectiveConsentView> {
      const effective = await getEffectiveConsent(database, userId);
      return Object.freeze({
        userId,
        consents: Object.freeze(
          effective.consents.map((consent) =>
            Object.freeze({
              consentType: consent.consent_type,
              scope: consent.scope,
              status: consent.status,
            }),
          ),
        ),
      });
    },
  });
}

export type CustomerIdentityAuthorizerOptions = IdentityAuthorizerOptions;

/**
 * FIX-SEC-004 HIGH review M-C (interim): the permission keys the Authorizer no longer allows through
 * a `platform`-scope staff role (R17 (b)); exported so the API's staff-route guard can assert that no
 * `/manage` route declares one.
 */
export const STAFF_WITHHELD_PERMISSION_KEYS: ReadonlySet<string> = PLATFORM_STAFF_WITHHELD_KEYS;

/** The Customer & Identity `Authorizer` (FIX-ID-005 D2), for the composition root. */
export function createCustomerIdentityAuthorizer(options: CustomerIdentityAuthorizerOptions) {
  return createIdentityAuthorizer(options);
}
