import {
  type AuthenticationProvider,
  type Principal,
  authenticate,
  requireAuthenticated,
} from '@fixora/platform-auth';
import {
  type AuthProviderObservers,
  type StytchConfig,
  createStytchAuthenticationProvider,
} from '@fixora/platform-auth-stytch';

import type { RouteAuth } from './router.js';

export const UNSELECTED_PROVIDER_NAME = 'unselected';

/**
 * The provider the bootstrap composes until the identity vendor is selected (FIX-API-001, decision
 * D5; Architecture Constitution section 33 keeps that choice open). It verifies nothing: every
 * presented credential makes `authenticate` fail closed with `AUTH_PROVIDER_UNAVAILABLE` (503,
 * retryable), and a request without a credential is anonymous as always. It is not a test fake: it
 * can never say `authenticated`, lives in the deployable and is replaced by the real adapter of the
 * requirement that selects the vendor.
 */
export const UNSELECTED_PROVIDER: AuthenticationProvider = Object.freeze({
  name: UNSELECTED_PROVIDER_NAME,
  verify(): Promise<never> {
    return Promise.reject(
      new Error('no identity provider is selected (Architecture Constitution section 33)'),
    );
  },
});

/**
 * The one provider the bootstrap composes (FIX-HO-001, decision D5), chosen by `AUTH_PROVIDER` of
 * the `stytch` section from a closed set: `UNSELECTED_PROVIDER` itself while it is `unselected`, or
 * the Stytch adapter while it is `stytch`. The adapter refuses to be created when a Stytch key is
 * missing, so a misconfigured process fails at start-up rather than on the first credential.
 * The logger and the telemetry are required, so no composition can leave a failing provider silent
 * (G-PROD-006-4). `fetch` is for tests only.
 */
export function selectAuthenticationProvider(
  config: StytchConfig,
  options: Required<AuthProviderObservers> & {
    readonly fetch?: typeof fetch;
    readonly appEnv?: string;
  },
): AuthenticationProvider {
  if (config.AUTH_PROVIDER === 'unselected') return UNSELECTED_PROVIDER;
  return createStytchAuthenticationProvider({
    config,
    logger: options.logger,
    telemetry: options.telemetry,
    ...(options.appEnv === undefined ? {} : { appEnv: options.appEnv }),
    ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
  });
}

/**
 * The authentication step of every request (decision D5): `authenticate` with the raw
 * `Authorization` header and the one composed provider (no credential is anonymous; presented
 * material is verified or refused, never degraded to anonymous), then `requireAuthenticated` when
 * the route demands an identity. Every refusal is an `AppError` of FIX-PLAT-004 and travels to the
 * client through the standard envelope.
 */
export async function authenticateRequest(
  authorization: string | undefined,
  auth: RouteAuth,
  provider: AuthenticationProvider,
): Promise<Principal> {
  const principal = await authenticate({ authorization }, { provider });
  return auth === 'authenticated' ? requireAuthenticated(principal) : principal;
}
