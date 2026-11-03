/**
 * The E2E authoriser of FIX-HO-001 (plan D14): it stands in for FIX-ID-005's `Authorizer` in the
 * browser end-to-end composition only, granting by **fixture profile** the FIX-ID-002 self-service
 * keys, the household-role keys through membership (OD-ID-005-01, as `reading-authorizer.ts`) and the
 * FIX-HOME-002 and FIX-HOME-006 homeowner keys. It reads current data on every decision. Test-only:
 * excluded from the deployable build; the re-proof against the real `Authorizer` is FIX-HO-001's
 * merge condition. FIX-HO-002 and FIX-HO-003 may append profiles (plan D19), never change one.
 */
import {
  type CustomerIdentityApplication,
  IDENTITY_ERRORS,
} from '@fixora/domain-customer-identity/application';
import type {
  AuthorizationDecision,
  AuthorizationRequest,
  Authorizer,
} from '@fixora/platform-auth';
import { AppError, isAppError } from '@fixora/platform-errors';

import type { ActorResolver } from '../http/actor.js';
import { HOUSEHOLD_ROLE_KEYS } from './reading-authorizer.js';

/** The fixture profiles a test principal is minted with. */
export const E2E_PROFILES = Object.freeze([
  'homeowner',
  'homeowner-unverified',
  'no-permissions',
  // may read its context but is refused registration (review finding I: no automatic retry loop)
  'registration-denied',
] as const);
export type E2eProfile = (typeof E2E_PROFILES)[number];

export function isE2eProfile(value: unknown): value is E2eProfile {
  return typeof value === 'string' && (E2E_PROFILES as readonly string[]).includes(value);
}

const HOUSEHOLD_NOT_FOUND = IDENTITY_ERRORS.find(
  (entry) => entry.code === 'IDENTITY_HOUSEHOLD_NOT_FOUND',
);

/**
 * A household the caller holds no membership in answers exactly as a missing one (AC-07: another
 * household's identifier shows the same state as a missing household, so no existence oracle). The
 * authoriser throws the domain's not-found error, which `authorize` propagates as 404.
 */
function concealedHousehold(): AppError {
  if (HOUSEHOLD_NOT_FOUND === undefined)
    throw new Error('the domain declares no IDENTITY_HOUSEHOLD_NOT_FOUND');
  return new AppError(HOUSEHOLD_NOT_FOUND);
}

const ALLOW: AuthorizationDecision = Object.freeze({ kind: 'allow' });
const DENY: AuthorizationDecision = Object.freeze({ kind: 'deny' });

const UNREGISTERED_KEYS: ReadonlySet<string> = new Set(['account.register', 'account.read']);

/** FIX-ID-002's homeowner self-service keys (its plan section 1.2.2), on the user's own account. */
const SELF_KEYS: ReadonlySet<string> = new Set([
  'account.read',
  'permission.list',
  'property-access.list',
  'consent.read',
  'consent.grant',
  'consent.withdraw',
  'terms.accept',
  'communication-preference.read',
  'communication-preference.update',
  'account.close',
  'household.create',
]);

/** FIX-HOME-002 and FIX-HOME-006 keys a homeowner holds without a property resource. */
const HOME_PLATFORM_KEYS: ReadonlySet<string> = new Set([
  'property.list',
  'property.create',
  'serviceability.check',
  'waitlist.read',
  'waitlist.join',
  'waitlist.leave',
]);

/** FIX-HOME-002 keys on a property the user holds access to (FIX-HO-002/HO-003 may refine by profile). */
const PROPERTY_KEYS: ReadonlySet<string> = new Set([
  'property.read',
  'property.update',
  'property.activate',
  'property.archive',
  'equipment.write',
  'fact.dispute',
]);

export interface E2eAuthorizerDeps {
  readonly resolver: ActorResolver;
  readonly application: CustomerIdentityApplication;
  readonly propertyAccess: (userId: string) => Promise<readonly string[]>;
  /** The profile a provider subject was minted with; `undefined` for an unknown subject. */
  readonly profileOf: (subject: string) => E2eProfile | undefined;
}

export function createE2eAuthorizer(deps: E2eAuthorizerDeps): Authorizer {
  return Object.freeze({
    name: 'e2e-test-authorizer',
    async decide(request: AuthorizationRequest): Promise<AuthorizationDecision> {
      const profile = deps.profileOf(request.principal.identity.subject);
      if (profile === undefined || profile === 'no-permissions') return DENY;
      const key = request.permission.key;
      const resource = request.resource;
      const actor = await deps.resolver.resolve(
        request.principal.identity,
        new AbortController().signal,
      );
      if (actor.kind !== 'user') {
        if (profile === 'registration-denied' && key === 'account.register') return DENY;
        return UNREGISTERED_KEYS.has(key) ? ALLOW : DENY;
      }
      if (SELF_KEYS.has(key) || HOME_PLATFORM_KEYS.has(key)) {
        if (resource === undefined || (resource.type === 'user' && resource.id === actor.id))
          return ALLOW;
        if (resource.type === 'user') return DENY; // never another user's account
      }
      if (resource?.type === 'household') {
        let role: string | undefined;
        try {
          const { members } = await deps.application.queries.listHouseholdMembers(resource.id);
          role = members.find((member) => member.user_id === actor.id)?.household_role;
        } catch (error) {
          if (isAppError(error) && error.code === 'IDENTITY_HOUSEHOLD_NOT_FOUND')
            throw concealedHousehold();
          throw error;
        }
        if (role === undefined) throw concealedHousehold(); // a foreign household reads as missing
        return HOUSEHOLD_ROLE_KEYS[role]?.includes(key) === true ? ALLOW : DENY;
      }
      if (resource?.type === 'property' && PROPERTY_KEYS.has(key)) {
        const properties = await deps.propertyAccess(actor.id);
        return properties.includes(resource.id) ? ALLOW : DENY;
      }
      return DENY;
    },
  });
}
