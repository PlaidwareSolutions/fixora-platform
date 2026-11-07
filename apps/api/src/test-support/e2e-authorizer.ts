/**
 * The E2E authoriser of FIX-HO-001 (plan D14), after the re-proof against FIX-ID-005: the browser
 * end-to-end composition decides **every request with the real Customer & Identity `Authorizer`**
 * (`composeCustomerIdentity(...).authorizer`). This wrapper adds only fault injection for the two
 * fixture profiles whose point is a refusal the real authoriser cannot be driven to by profile alone
 * (it allows `account.register` and `account.read` to every authenticated principal, and a freshly
 * registered account holds the `homeowner` role): `no-permissions` is denied everything, and
 * `registration-denied` is denied `account.register` only. Every other profile is the real
 * authoriser's decision, unchanged. Test-only: excluded from the deployable build. FIX-HO-002 and
 * FIX-HO-003 may append profiles (plan D19), never change one.
 */
import type {
  AuthorizationDecision,
  AuthorizationRequest,
  Authorizer,
} from '@fixora/platform-auth';

/** The fixture profiles a test principal is minted with. */
export const E2E_PROFILES = Object.freeze([
  'homeowner',
  'homeowner-unverified',
  'no-permissions',
  // may read its context but is refused registration (review finding I: no automatic retry loop)
  'registration-denied',
  // FIX-HO-002 D11: a staff principal; the control server gives its registered user the platform_admin
  // role (`POST /principals/:token/platform-admin`) and the real authoriser decides every request
  'platform-admin',
  // FIX-SEC-004: a homeowner who signed in with two factors, so a staff route's factor and age rules
  // pass and the real authoriser's own refusal is reached (the authoriser decides as for `homeowner`)
  'homeowner-two-factor',
] as const);
export type E2eProfile = (typeof E2E_PROFILES)[number];

export function isE2eProfile(value: unknown): value is E2eProfile {
  return typeof value === 'string' && (E2E_PROFILES as readonly string[]).includes(value);
}

const DENY: AuthorizationDecision = Object.freeze({ kind: 'deny' });

export interface E2eAuthorizerDeps {
  /** The Customer & Identity `Authorizer` the deployable composes; decides every non-injected request. */
  readonly real: Authorizer;
  /** The profile a provider subject was minted with; `undefined` for an unknown subject. */
  readonly profileOf: (subject: string) => E2eProfile | undefined;
}

export function createE2eAuthorizer(deps: E2eAuthorizerDeps): Authorizer {
  return Object.freeze({
    name: deps.real.name,
    decide(request: AuthorizationRequest): Promise<AuthorizationDecision> {
      const profile = deps.profileOf(request.principal.identity.subject);
      if (profile === undefined || profile === 'no-permissions') return Promise.resolve(DENY);
      if (profile === 'registration-denied' && request.permission.key === 'account.register') {
        return Promise.resolve(DENY);
      }
      return deps.real.decide(request);
    },
  });
}
