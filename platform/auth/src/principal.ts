import { isRecord } from '@fixora/shared-types';

import type { AuthenticationFacts } from './provider.js';

/**
 * Implementation safety bounds on the two identity fields, protecting every downstream consumer
 * (log context, audit rows, lookups) from unbounded input. They are not business, security or API
 * policy: no source fixes a grammar for a provider label or a provider subject.
 */
export const MAX_PROVIDER_NAME_LENGTH = 64;
export const MAX_SUBJECT_LENGTH = 256;

/** A provider label: letters, digits, `.`, `_` and `-`, starting with a letter or digit. */
const PROVIDER_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** A subject carries no control character; everything else is the provider's to define. */
const CONTROL_CHARACTER = /\p{Cc}/u;

/**
 * The verified external identity, as **authentication integration metadata** (Architecture
 * Constitution section 14.3): the adapter that verified the credential and the provider's own
 * stable identifier for the authenticated party. It is **not** Fixora's business or user identity.
 * Mapping it to an internal actor or user identifier is owned by the Customer & Identity domain
 * (`AuthIdentityReference`, its specification sections 1 and 6.1) and arrives with that domain's
 * foundation work, FIX-ID-001; nothing here performs or anticipates that mapping. Business rules
 * must not branch on `provider`.
 */
export interface AuthIdentity {
  /** The label the verifying adapter declares, for example `fake` for the test provider. */
  readonly provider: string;
  /** The provider's stable identifier for the authenticated party, verbatim. */
  readonly subject: string;
}

/** No credential was presented. An explicit value, never `undefined`, so no handler can forget the case. */
export interface AnonymousPrincipal {
  readonly kind: 'anonymous';
}

/** A credential was presented and the provider verified it. */
export interface AuthenticatedPrincipal {
  readonly kind: 'authenticated';
  readonly identity: AuthIdentity;
  /**
   * ADR-0014: when and how the session was authenticated, as the provider reported it. Absent when
   * the provider did not say. Authentication metadata only, never identity or authority; the one
   * thing it may decide is recency and factor strength of a route that declares them.
   */
  readonly authentication?: AuthenticationFacts;
}

/**
 * The normalised authentication context a handler receives (FIX-PLAT-004 AC-01). A closed
 * discriminated union: anonymous or authenticated, nothing else. It carries no roles, permissions,
 * policy, claims, internal actor identifier or credential, and of the session only the closed
 * `authentication` facts of ADR-0014 (time, factor kinds, email verified); authorisation is
 * FIX-PLAT-005 and is never implied by this type (Constitution section 16).
 */
export type Principal = AnonymousPrincipal | AuthenticatedPrincipal;

/** The one anonymous principal. */
export const ANONYMOUS: AnonymousPrincipal = Object.freeze({ kind: 'anonymous' });

export function isProviderName(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= MAX_PROVIDER_NAME_LENGTH &&
    PROVIDER_NAME.test(value)
  );
}

export function isSubject(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.trim() !== '' &&
    value.length <= MAX_SUBJECT_LENGTH &&
    !CONTROL_CHARACTER.test(value)
  );
}

export function isAuthIdentity(value: unknown): value is AuthIdentity {
  return isRecord(value) && isProviderName(value.provider) && isSubject(value.subject);
}

/**
 * Builds an authenticated principal from a verified identity. Validation failures are programming
 * errors of the caller (an adapter returned a label or subject outside the bounds) and fail fast
 * with a `TypeError` that never repeats the offending value. The result and its identity are
 * frozen copies: nothing else on the input is carried along.
 */
export function authenticatedPrincipal(
  identity: AuthIdentity,
  authentication?: AuthenticationFacts,
): AuthenticatedPrincipal {
  if (!isRecord(identity)) {
    throw new TypeError('authenticatedPrincipal: identity must be an object');
  }
  if (!isProviderName(identity.provider)) {
    throw new TypeError(
      `authenticatedPrincipal: identity.provider must be letters, digits, ".", "_" or "-" of at most ${String(MAX_PROVIDER_NAME_LENGTH)} characters`,
    );
  }
  if (!isSubject(identity.subject)) {
    throw new TypeError(
      `authenticatedPrincipal: identity.subject must be non-blank text without control characters of at most ${String(MAX_SUBJECT_LENGTH)} characters`,
    );
  }
  return Object.freeze({
    kind: 'authenticated',
    identity: Object.freeze({ provider: identity.provider, subject: identity.subject }),
    ...(authentication === undefined ? {} : { authentication }),
  });
}

/** Runtime guard for a JavaScript caller or an unsafe cast; a TypeScript caller is checked by the type. */
export function isPrincipal(value: unknown): value is Principal {
  if (!isRecord(value)) return false;
  if (value.kind === 'anonymous') return true;
  return value.kind === 'authenticated' && isAuthIdentity(value.identity);
}

export function isAuthenticatedPrincipal(
  principal: Principal,
): principal is AuthenticatedPrincipal {
  return principal.kind === 'authenticated';
}
