import { AppError } from '@fixora/platform-errors';
import { isRecord } from '@fixora/shared-types';

import { parseAuthorizationHeader } from './credential.js';
import {
  AUTH_CREDENTIAL_EXPIRED,
  AUTH_CREDENTIAL_INVALID,
  AUTH_PROVIDER_UNAVAILABLE,
  AUTH_REQUIRED,
} from './errors.js';
import {
  ANONYMOUS,
  type AuthenticatedPrincipal,
  type Principal,
  authenticatedPrincipal,
  isPrincipal,
  isProviderName,
} from './principal.js';
import { type AuthenticationProvider, readVerdict } from './provider.js';

export interface AuthenticateInput {
  /**
   * The raw `Authorization` header value as the framework presents it; `undefined` or `null`
   * when the header was not sent. How a framework exposes a repeated header is its concern; a
   * non-string value is treated as malformed material.
   */
  readonly authorization?: unknown;
}

export interface AuthenticateDependencies {
  /** The one provider the process bootstrap composed. Nothing here selects or discovers one. */
  readonly provider: AuthenticationProvider;
}

/** A JavaScript identifier-like class name, or the plain type; never a message or a value. */
const SAFE_NAME = /^[A-Za-z_$][\w$]{0,63}$/;

function describeThrown(value: unknown): string {
  try {
    if (value instanceof Error && SAFE_NAME.test(value.name)) return value.name;
  } catch {
    // a hostile value whose prototype inspection throws is described by its type alone
  }
  return typeof value;
}

/**
 * The controlled failure path for an adapter fault. The adapter's thrown value or returned object
 * is deliberately **not** carried on the error (FIX-PLAT-004 approved amendment: an auth error
 * contains no raw exception or provider payload), because either may echo the credential; what
 * remains is the provider's label and the class name of what was thrown. An adapter that wants its
 * failure diagnosed records it on its own side before throwing.
 */
function providerUnavailable(provider: AuthenticationProvider, reason: string): AppError {
  return new AppError(AUTH_PROVIDER_UNAVAILABLE, {
    cause: new Error(`authentication provider "${provider.name}" ${reason}`),
  });
}

/** Runtime guard for a JavaScript caller or an unsafe cast; a TypeScript caller is checked by the type. */
function isProvider(value: unknown): value is AuthenticationProvider {
  return isRecord(value) && isProviderName(value.name) && typeof value.verify === 'function';
}

/**
 * Turns an inbound credential into the normalised principal, and nothing more: parse the header,
 * ask the injected provider, map the closed verdict. No HTTP types, response, session, cookie,
 * cache, lookup, retry or log is involved; the handler that calls this and the request log line
 * belong to FIX-API-001.
 *
 * - no credential -> `ANONYMOUS` (whether the route may be used anonymously is the handler's
 *   decision; see `requireAuthenticated`);
 * - malformed or unsupported material -> `AUTH_CREDENTIAL_INVALID`, without consulting the
 *   provider; presented material never degrades to anonymous;
 * - the provider throws, or returns anything that is not a verdict -> `AUTH_PROVIDER_UNAVAILABLE`
 *   (fail closed, retryable); never anonymous, never authenticated;
 * - verdict `invalid` -> `AUTH_CREDENTIAL_INVALID`; `expired` -> `AUTH_CREDENTIAL_EXPIRED`;
 * - verdict `authenticated` -> a frozen principal carrying the provider's label and the subject.
 *
 * The credential value appears on no returned or thrown object. A programming error (no provider,
 * a non-object input) fails fast with a `TypeError`. Stateless: concurrent calls share nothing.
 */
export async function authenticate(
  input: AuthenticateInput,
  deps: AuthenticateDependencies,
): Promise<Principal> {
  if (!isRecord(input)) throw new TypeError('authenticate: input must be an object');
  if (!isRecord(deps)) throw new TypeError('authenticate: deps must be an object');
  const provider: unknown = deps.provider;
  if (!isProvider(provider)) {
    throw new TypeError(
      'authenticate: deps.provider must be an AuthenticationProvider with a valid name and a verify function',
    );
  }

  const parsed = parseAuthorizationHeader(input.authorization);
  if (parsed.kind === 'absent') return ANONYMOUS;
  if (parsed.kind === 'malformed') throw new AppError(AUTH_CREDENTIAL_INVALID);

  let returned: unknown;
  try {
    returned = await provider.verify(parsed.credential);
  } catch (thrown) {
    throw providerUnavailable(
      provider,
      `threw ${describeThrown(thrown)} while verifying a credential`,
    );
  }
  const verdict = readVerdict(returned);
  if (verdict === undefined) {
    throw providerUnavailable(provider, 'returned a value that is not an authentication verdict');
  }
  switch (verdict.kind) {
    case 'invalid':
      throw new AppError(AUTH_CREDENTIAL_INVALID);
    case 'expired':
      throw new AppError(AUTH_CREDENTIAL_EXPIRED);
    case 'authenticated':
      return authenticatedPrincipal(
        { provider: provider.name, subject: verdict.subject },
        verdict.authentication,
      );
  }
}

/**
 * The narrow guard for a handler that needs an identity: returns the authenticated principal,
 * or throws `AUTH_REQUIRED` for the anonymous one. Authentication only: it knows no role,
 * permission or policy (FIX-PLAT-005).
 */
export function requireAuthenticated(principal: Principal): AuthenticatedPrincipal {
  if (!isPrincipal(principal)) {
    throw new TypeError('requireAuthenticated: principal must be a Principal');
  }
  if (principal.kind === 'anonymous') throw new AppError(AUTH_REQUIRED);
  return principal;
}
