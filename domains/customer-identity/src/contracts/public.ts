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
 * - `getEffectiveConsent`: the effective status of each FD-14 consent type on the user's
 *   account scope (FD-14 statement 1), `NOT_GRANTED` where no record exists (fail closed).
 * - `mayUseVoiceInput(userId)` (FIX-ID-010 D-7): may this person's speech be sent now? True only for
 *   an `ACTIVE` account whose latest `voice_input` record is a grant of the wording that is current;
 *   without a current wording always false. Read before every send, never cached; a failed read
 *   rejects, and the caller treats that as no.
 * - `isSoleActivePlatformHolder(userId, permissionKey)` (FIX-ID-005 D9; ADR-0010 PE-19,
 *   OD-0010-1): whether the user is the only `ACTIVE` user holding a platform-scope permission; the
 *   FIX-RISK-005 approval route injects it. It names no role.
 * - `getOrganizationMemberships(userId)` (FIX-ID-007; specification section 8): the organization ids
 *   where the user has an active membership, for the port FIX-SUP-002 declares. It names no role.
 * - `getContactFacts(userId, { channel, topic })` (FIX-ENG-002; amendment of 2026-11-25): the
 *   consent and preference that decide whether a notice may reach the user on a channel under a
 *   topic, for the `ContactFacts` port Engagement declares. Read at decision time; never cached.
 * - `userExists(userId)` (FIX-RISK-005, amendment of 2027-01-02): whether an account has this id, in
 *   any status; the place-hold route asks it. A failed read rejects.
 * - `getDeliveryAddress(actor, userId, { channel })` (FIX-ID-008 plan D-5): the verified address of
 *   an `ACTIVE` account on a channel, or `null` ("no address", whatever the reason), for the address
 *   port FIX-ENG-006 declares. Only Engagement's two delivery actors may call it; any other actor is a
 *   `TypeError` before any statement. Read at delivery time; never cached, never logged.
 *
 * `createCustomerIdentityAuthorizer({ database, telemetry })` (FIX-ID-005 D2) is the domain's
 * implementation of the `@fixora/platform-auth` `Authorizer` port, composed by the `apps/api`
 * bootstrap in place of `DENY_ALL_AUTHORIZER`; it reads the same data on its own transaction.
 */
import type { Database } from '@fixora/platform-database';
import { isRecord } from '@fixora/shared-types';

import {
  type IdentityAuthorizerOptions,
  createIdentityAuthorizer,
  isSoleActivePlatformHolder,
} from '../application/queries/authorizer.js';
import { getContactFacts } from '../application/queries/contact-facts.js';
import { getDeliveryAddress } from '../application/queries/contact-addresses.js';
import { assertWordingVersion } from '../application/commands/command-support.js';
import { getEffectiveConsent, mayUseVoiceInput } from '../application/queries/consents.js';
import { resolveActor } from '../application/queries/current-user.js';
import {
  getOrganizationMemberships,
  listOrganizationAdministrators,
} from '../application/queries/organization.js';
import { getPropertyAccess } from '../application/queries/property-access.js';
import { userExists } from '../application/queries/user-exists.js';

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

/**
 * `GetContactFacts` (FIX-ENG-002 D-5): consent `GRANTED` (a recorded consent), `NOT_REQUIRED` (the in-app basis, OD-ENG-002-01: no consent is claimed), `NOT_GRANTED` or `UNDECIDED` (counsel has
 * not answered for the channel, OD-W7-12); preference `ENABLED`, `DISABLED` or `NOT_SET`.
 */
export interface ContactFactsView {
  readonly userId: string;
  readonly channel: string;
  readonly topic: string;
  readonly consent: string;
  readonly preference: string;
}

/**
 * `GetDeliveryAddress` (FIX-ID-008 D-5): `address` is the verified address of an `ACTIVE` account on
 * the channel, or `null` for every other case. Personal data: the caller uses it for one delivery and
 * keeps no copy (Engagement invariant 1), and never logs it.
 */
export interface DeliveryAddressView {
  readonly userId: string;
  readonly channel: string;
  readonly address: string | null;
}

/** A registered system actor, by its registry `actor_id`. */
export interface FacadeSystemActor {
  readonly type: 'system';
  readonly id: string;
}

export interface CustomerIdentityFacade {
  resolveActor(provider: string, subject: string): Promise<CustomerIdentityActor>;
  getPropertyAccess(userId: string): Promise<PropertyAccessView>;
  /**
   * `UserExists`: whether an account has this id, in any status, for the place-hold route
   * (FIX-RISK-005, amendment of 2027-01-02). Nothing else of the person.
   */
  userExists(userId: string): Promise<boolean>;
  getEffectiveConsent(userId: string): Promise<EffectiveConsentView>;
  /** `MayUseVoiceInput` (FIX-ID-010 D-7), asked before every send of a person's speech. */
  mayUseVoiceInput(userId: string): Promise<boolean>;
  isSoleActivePlatformHolder(userId: string, permissionKey: string): Promise<boolean>;
  /** `GetOrganizationMemberships` for another domain (FIX-ID-007): organization ids only, no role key. */
  getOrganizationMemberships(userId: string): Promise<OrganizationMembershipsView>;
  /**
   * `ListOrganizationAdministrators` for Engagement (FIX-CON-013 Part 3): the user ids of who administers this
   * company now, no role key. Read when a notice is written, never kept.
   */
  listOrganizationAdministrators(organizationId: string): Promise<readonly string[]>;
  /** `GetContactFacts` for Engagement (FIX-ENG-002): channel and topic keys as Customer & Identity stores them. */
  getContactFacts(
    userId: string,
    request: { readonly channel: string; readonly topic: string },
  ): Promise<ContactFactsView>;
  /** `GetDeliveryAddress` for Engagement's delivery actors only (FIX-ID-008). */
  getDeliveryAddress(
    actor: FacadeSystemActor,
    userId: string,
    request: { readonly channel: string },
  ): Promise<DeliveryAddressView>;
}

export interface CustomerIdentityFacadeOptions {
  /** The handle every facade query opens its own transaction on. */
  readonly database: Database;
  /**
   * FIX-ID-010 D-4: the version of the current wording of the `voice_input` consent. Absent, which is
   * every composition that ships, the consent cannot be granted and voice input is not offered. No
   * environment variable supplies it: opening it is a reviewed change with counsel's wording.
   */
  readonly voiceInputWordingVersion?: string;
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
  const voiceInputWordingVersion = assertWordingVersion(options.voiceInputWordingVersion);
  return Object.freeze({
    resolveActor: (provider: string, subject: string) =>
      resolveActor(database, { provider, subject }),
    async getPropertyAccess(userId: string): Promise<PropertyAccessView> {
      const access = await getPropertyAccess(database, userId);
      return Object.freeze({ userId, propertyIds: access.property_ids });
    },
    userExists: (userId: string) => userExists(database, userId),
    mayUseVoiceInput: (userId: string) =>
      mayUseVoiceInput(database, userId, voiceInputWordingVersion),
    isSoleActivePlatformHolder: (userId: string, permissionKey: string) =>
      isSoleActivePlatformHolder(database, userId, permissionKey),
    async getOrganizationMemberships(userId: string): Promise<OrganizationMembershipsView> {
      const memberships = await getOrganizationMemberships(database, userId);
      return Object.freeze({
        userId: memberships.user_id,
        organizationIds: Object.freeze(memberships.memberships.map((m) => m.organization_id)),
      });
    },
    listOrganizationAdministrators: (organizationId: string) =>
      listOrganizationAdministrators(database, organizationId),
    async getContactFacts(
      userId: string,
      request: { readonly channel: string; readonly topic: string },
    ): Promise<ContactFactsView> {
      const facts = await getContactFacts(database, userId, request);
      return Object.freeze({
        userId,
        channel: request.channel,
        topic: request.topic,
        consent: facts.consent,
        preference: facts.preference,
      });
    },
    async getDeliveryAddress(
      actor: FacadeSystemActor,
      userId: string,
      request: { readonly channel: string },
    ): Promise<DeliveryAddressView> {
      const answer = await getDeliveryAddress(database, actor, userId, request);
      return Object.freeze({ userId, channel: request.channel, address: answer.address });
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

/** The Customer & Identity `Authorizer` (FIX-ID-005 D2), for the composition root. */
export function createCustomerIdentityAuthorizer(options: CustomerIdentityAuthorizerOptions) {
  return createIdentityAuthorizer(options);
}
