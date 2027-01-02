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
export { AUTH_FACTORS, isAuthenticationVerdict, readAuthenticationFacts } from './provider.js';
export type {
  AuthFactor,
  AuthenticationFacts,
  AuthenticationProvider,
  AuthenticationVerdict,
} from './provider.js';
export {
  AUTHENTICATOR_FACTORS,
  CLOCK_SKEW_TOLERANCE_MS,
  COUNTED_FACTORS,
  RECENT_AUTHENTICATION_WINDOW_MS,
  SESSION_AGE_RULES,
  STAFF_SESSION_MAX_AGE_MS,
  TECHNICIAN_SESSION_MAX_AGE_MS,
  requireMultiFactor,
  requireRecentAuthentication,
  requireRecentAuthenticationAt,
  requireSessionWithin,
} from './recent.js';
export type { RecentAuthenticationOptions, SessionAgeOptions, SessionAgeRule } from './recent.js';
export {
  AUTH_CREDENTIAL_EXPIRED,
  AUTH_CREDENTIAL_INVALID,
  AUTH_ERRORS,
  AUTH_MULTI_FACTOR_REQUIRED,
  AUTH_PROVIDER_UNAVAILABLE,
  AUTH_RECENT_SIGN_IN_REQUIRED,
  AUTH_REQUIRED,
  AUTH_SESSION_TOO_OLD,
  AUTH_SIGN_IN_REPORT_INVALID,
} from './errors.js';
export {
  BROWSER_SIGN_IN_ALERTS,
  BROWSER_SIGN_IN_APPS,
  BROWSER_SIGN_IN_FAILURES,
  BROWSER_SIGN_IN_STEPS,
  readBrowserSignInReport,
} from './browser-sign-in.js';
export type {
  BrowserSignInAlert,
  BrowserSignInApp,
  BrowserSignInFailure,
  BrowserSignInReport,
  BrowserSignInStep,
} from './browser-sign-in.js';
export { authenticate, requireAuthenticated } from './authenticate.js';
export type { AuthenticateDependencies, AuthenticateInput } from './authenticate.js';

/*
 * Authorisation (FIX-PLAT-005): deny-by-default, server-side primitives on top of the principal.
 * Declared permissions, the `Authorizer` port that the Customer & Identity domain implements later,
 * the deny-all default and `authorize`. No role, business permission or authorisation data lives
 * here; the deterministic test authoriser is on the `./testing` entry only.
 */
export {
  MAX_PERMISSION_KEY_LENGTH,
  definePermission,
  isPermissionDefinition,
} from './permission.js';
export type { PermissionDefinition } from './permission.js';
export {
  DENY_ALL_AUTHORIZER,
  MAX_RESOURCE_ID_LENGTH,
  MAX_RESOURCE_TYPE_LENGTH,
  isAuthorizationDecision,
  isAuthorizationPurpose,
  isStaffGrant,
  readAllowingGrant,
} from './authorizer.js';
export { enforceStaffGrantStrength, requireStaffGrantStrength } from './staff-grant.js';
export type { StaffGrantStrengthOptions } from './staff-grant.js';
export type {
  AllowingGrant,
  AllowingRoleKind,
  AuthorizationDecision,
  AuthorizationPurpose,
  AuthorizationRequest,
  AuthorizationResource,
  Authorizer,
} from './authorizer.js';
export {
  AUTHORIZATION_ERRORS,
  AUTH_AUTHORIZER_UNAVAILABLE,
  AUTH_FORBIDDEN,
} from './authorization-errors.js';
export { authorize } from './authorize.js';
export type { AuthorizeDependencies, AuthorizeInput, AuthorizedAction } from './authorize.js';
