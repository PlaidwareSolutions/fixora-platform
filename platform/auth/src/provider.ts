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
  | { readonly kind: 'authenticated'; readonly subject: string }
  | { readonly kind: 'invalid' }
  | { readonly kind: 'expired' };

const INVALID: AuthenticationVerdict = Object.freeze({ kind: 'invalid' });
const EXPIRED: AuthenticationVerdict = Object.freeze({ kind: 'expired' });

function hasExactKeys(value: Record<string, unknown>, expected: readonly string[]): boolean {
  const keys = Object.keys(value);
  return keys.length === expected.length && expected.every((key) => keys.includes(key));
}

/**
 * Reads a value a provider returned as a verdict, or `undefined` when it is not exactly one. An
 * adapter is the one place a vendor SDK is allowed, so its output is not trusted by its type:
 * the value must be a plain object whose own keys are exactly `kind`, or `kind` and `subject` for
 * `authenticated`, and the subject must satisfy the identity bounds. Each property is read once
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
    if (kind !== 'authenticated' || !hasExactKeys(value, ['kind', 'subject'])) return undefined;
    const subject: unknown = value.subject;
    if (!isSubject(subject)) return undefined;
    return Object.freeze({ kind: 'authenticated', subject });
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
