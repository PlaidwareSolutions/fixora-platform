/**
 * @fixora/platform-auth (FIX-PLAT-004).
 *
 * The replaceable authentication-provider boundary and the normalised auth context for the
 * backend deployables, server-only, provider-neutral and framework-neutral. A bootstrap composes
 * one `AuthenticationProvider` adapter and the request handler (FIX-API-001) calls `authenticate`
 * with the `Authorization` header value; the handler receives a `Principal` that is either
 * anonymous or authenticated, with the verified external identity as integration metadata and no
 * vendor type anywhere. Nothing here selects a vendor, reads configuration, logs, persists, caches,
 * authorises, or knows an HTTP framework. The deterministic test provider lives on the separate
 * `@fixora/platform-auth/testing` entry and is never exported from here.
 */
export {
  ANONYMOUS,
  MAX_PROVIDER_NAME_LENGTH,
  MAX_SUBJECT_LENGTH,
  authenticatedPrincipal,
  isAuthIdentity,
  isAuthenticatedPrincipal,
  isPrincipal,
} from './principal.js';
export type {
  AnonymousPrincipal,
  AuthIdentity,
  AuthenticatedPrincipal,
  Principal,
} from './principal.js';
export {
  BearerCredential,
  MAX_AUTHORIZATION_HEADER_LENGTH,
  parseAuthorizationHeader,
} from './credential.js';
export type { AuthCredential, ParsedAuthorization } from './credential.js';
export { isAuthenticationVerdict } from './provider.js';
export type { AuthenticationProvider, AuthenticationVerdict } from './provider.js';
export {
  AUTH_CREDENTIAL_EXPIRED,
  AUTH_CREDENTIAL_INVALID,
  AUTH_ERRORS,
  AUTH_PROVIDER_UNAVAILABLE,
  AUTH_REQUIRED,
} from './errors.js';
export { authenticate, requireAuthenticated } from './authenticate.js';
export type { AuthenticateDependencies, AuthenticateInput } from './authenticate.js';
