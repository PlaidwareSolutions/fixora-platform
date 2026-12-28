import { isRecord } from '@fixora/shared-types';

import type { AuthCredential } from './credential.js';
import { isSubject } from './principal.js';

/**
 * The closed verdict a provider returns for a presented credential (FIX-PLAT-004 approved port
 * model). Three outcomes and no other: the credential is verified and names a subject; it is not
 * valid; it was valid once and has expired. Operational failure is **not** a verdict: an adapter
 * that cannot reach or trust its provider throws, and `authenticate` turns that into the
 * controlled `AUTH_PROVIDER_UNAVAILABLE` path. Nothing of a vendor's response object travels
 * through this type.
 */
export type AuthenticationVerdict =
  | {
      readonly kind: 'authenticated';
      readonly subject: string;
      /** ADR-0014 decision 1: absent when the adapter cannot tell; absent means "not recent". */
      readonly authentication?: AuthenticationFacts;
    }
  | { readonly kind: 'invalid' }
  | { readonly kind: 'expired' };

/**
 * ADR-0014 decision 1: the closed set of sign-in factor kinds an adapter maps its vendor's factors
 * to. Vendor names never pass the adapter.
 */
export const AUTH_FACTORS = Object.freeze([
  'email_code',
  'password',
  'passkey',
  'oauth',
  'totp',
  'other',
] as const);
export type AuthFactor = (typeof AUTH_FACTORS)[number];

/**
 * ADR-0014 decision 1: what the provider says about how and when the session was authenticated.
 * `authenticatedAt` is the latest factor time (ISO 8601 UTC, `Z`), `factors` the distinct factor
 * kinds, `emailVerified` whether the provider verified the person's email address, and the optional
 * `sessionStartedAt` when the session began (amendment of 2026-11-07). Authentication
 * metadata only: no business rule may treat it as identity or authority.
 */
export interface AuthenticationFacts {
  readonly authenticatedAt: string;
  readonly factors: readonly AuthFactor[];
  readonly emailVerified: boolean;
  /**
   * ADR-0014 amendment of 2026-11-07: when the provider session began (ISO 8601 UTC, `Z`). Not the
   * latest factor time: a re-authentication does not move it. Absent when the adapter cannot tell;
   * absent means "older than any limit" (FIX-SEC-004).
   */
  readonly sessionStartedAt?: string;
  /**
   * ADR-0014 amendment of 2026-11-27: the one address the provider verified for this person, as the
   * provider spells it. Absent whenever the adapter cannot name exactly one; absent means "no proven
   * address". Personal data: it lives on the principal for the length of the request and is never
   * logged, stored, put on an event or an error.
   */
  readonly verifiedEmail?: string;
}

/** The longest address a verdict may carry (the bound of a stored contact address). */
export const MAX_VERIFIED_EMAIL_LENGTH = 254;

/** Text of 3 to 254 characters with one `@` inside and no whitespace or control character. */
export function isVerifiedEmail(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length >= 3 &&
    value.length <= MAX_VERIFIED_EMAIL_LENGTH &&
    /^[^\s\p{Cc}@]+@[^\s\p{Cc}@]+$/u.test(value)
  );
}

const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/;

/**
 * Reads provider-returned facts into a frozen copy, or `undefined` when they are not exactly the
 * closed shape (a timestamp that does not parse, an unknown factor, a stray key). Never throws.
 */
const isIsoUtc = (value: unknown): value is string =>
  typeof value === 'string' && ISO_UTC.test(value) && !Number.isNaN(Date.parse(value));

export function readAuthenticationFacts(value: unknown): AuthenticationFacts | undefined {
  try {
    if (!isRecord(value)) return undefined;
    const withStart = 'sessionStartedAt' in value;
    const withEmail = 'verifiedEmail' in value;
    if (
      !hasExactKeys(value, [
        'authenticatedAt',
        'factors',
        'emailVerified',
        ...(withStart ? ['sessionStartedAt'] : []),
        ...(withEmail ? ['verifiedEmail'] : []),
      ])
    ) {
      return undefined;
    }
    const { authenticatedAt, factors, emailVerified, sessionStartedAt, verifiedEmail } = value;
    if (
      !isIsoUtc(authenticatedAt) ||
      (withStart && !isIsoUtc(sessionStartedAt)) ||
      typeof emailVerified !== 'boolean' ||
      // an address is proven or it is not there
      (withEmail && (!emailVerified || !isVerifiedEmail(verifiedEmail))) ||
      !Array.isArray(factors) ||
      factors.length > AUTH_FACTORS.length
    ) {
      return undefined;
    }
    const kinds: AuthFactor[] = [];
    for (const factor of factors as unknown[]) {
      if (typeof factor !== 'string' || !(AUTH_FACTORS as readonly string[]).includes(factor)) {
        return undefined;
      }
      if (!kinds.includes(factor as AuthFactor)) kinds.push(factor as AuthFactor);
    }
    return Object.freeze({
      authenticatedAt,
      factors: Object.freeze(kinds),
      emailVerified,
      ...(typeof sessionStartedAt === 'string' ? { sessionStartedAt } : {}),
      ...(typeof verifiedEmail === 'string' ? { verifiedEmail } : {}),
    });
  } catch {
    return undefined;
  }
}

const INVALID: AuthenticationVerdict = Object.freeze({ kind: 'invalid' });
const EXPIRED: AuthenticationVerdict = Object.freeze({ kind: 'expired' });

function hasExactKeys(value: Record<string, unknown>, expected: readonly string[]): boolean {
  const keys = Object.keys(value);
  return keys.length === expected.length && expected.every((key) => keys.includes(key));
}

/**
 * Reads a value a provider returned as a verdict, or `undefined` when it is not exactly one. An
 * adapter is the one place a vendor SDK is allowed, so its output is not trusted by its type:
 * the value must be a plain object whose own keys are exactly `kind`, or `kind` and `subject` (and
 * optionally the closed `authentication` facts of ADR-0014) for `authenticated`, and the subject must satisfy the identity bounds. Each property is read once
 * and a fresh frozen verdict is returned, so nothing else the adapter attached (a raw vendor
 * response, an echoed credential) survives, and a property that changes between reads cannot
 * slip through. Never throws: a hostile value counts as "not a verdict".
 */
export function readVerdict(value: unknown): AuthenticationVerdict | undefined {
  try {
    if (!isRecord(value)) return undefined;
    const kind: unknown = value.kind;
    if (kind === 'invalid' || kind === 'expired') {
      if (!hasExactKeys(value, ['kind'])) return undefined;
      return kind === 'invalid' ? INVALID : EXPIRED;
    }
    if (kind !== 'authenticated') return undefined;
    const withFacts = hasExactKeys(value, ['kind', 'subject', 'authentication']);
    if (!withFacts && !hasExactKeys(value, ['kind', 'subject'])) return undefined;
    const subject: unknown = value.subject;
    if (!isSubject(subject)) return undefined;
    if (!withFacts) return Object.freeze({ kind: 'authenticated', subject });
    const authentication = readAuthenticationFacts(value.authentication);
    if (authentication === undefined) return undefined;
    return Object.freeze({ kind: 'authenticated', subject, authentication });
  } catch {
    return undefined;
  }
}

/** True when `value` is exactly one of the three verdicts (see `readVerdict`). */
export function isAuthenticationVerdict(value: unknown): value is AuthenticationVerdict {
  return readVerdict(value) !== undefined;
}

/**
 * The authentication provider port (Architecture Constitution section 14; Initial Deployment
 * Specification sections 27 and 72, "auth adapter interfaces"). One adapter per vendor implements
 * it behind this boundary; the identity vendor itself is an unresolved decision (Constitution
 * section 33) and no adapter exists in this requirement. The process bootstrap creates one
 * provider and injects it; there is no registry, default instance or discovery here.
 *
 * Contract for an adapter: `name` is the label placed on the resulting principal's identity;
 * `verify` resolves a verdict for the credential and **throws** on any operational failure
 * (network, timeout, misconfiguration, an unexpected vendor response). It must never resolve
 * `authenticated` for a credential it did not verify, and it owns its own expiry check, timeout
 * and retry policy (adapter conventions: FIX-PLAT-008).
 */
export interface AuthenticationProvider {
  readonly name: string;
  verify(credential: AuthCredential): Promise<AuthenticationVerdict>;
}
