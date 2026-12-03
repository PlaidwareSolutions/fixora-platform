/**
 * @fixora/platform-auth/staff-session (FIX-SEC-005): the staff backend-for-frontend of ADR-0013
 * option C. The vendor-neutral server sign-in port, the session cookie, the origin check, the
 * server-side session store and the framework-neutral layer a staff application's Next.js server
 * composes. Server-only; logs nothing; names no vendor.
 */
export { clearedCookie, readCookie, sessionCookie } from './staff-session/cookie.js';
export { applicationOrigin, sameOriginRequest } from './staff-session/origin.js';
export {
  MAX_PENDING_ENTRIES,
  MAX_SESSION_ENTRIES,
  createSessionStore,
  storeDigest,
} from './staff-session/store.js';
export { createRedisSessionStore } from './staff-session/redis-store.js';
export type { RedisSessionStoreOptions, SessionKv } from './staff-session/redis-store.js';
export type {
  PendingEntry,
  SessionEntry,
  SessionStore,
  SessionStoreLike,
  SessionStoreOptions,
  StoreEntry,
} from './staff-session/store.js';
export {
  BEARER_RENEW_MS,
  MAX_FORWARDED_BODY_BYTES,
  MAX_UPSTREAM_BODY_BYTES,
  MAX_SESSION_BODY_BYTES,
  PENDING_SIGN_IN_MS,
  SESSION_PATH,
  UPSTREAM_TIMEOUT_MS,
  createStaffSessionLayer,
} from './staff-session/layer.js';
export type {
  ForwardedOperation,
  StaffSessionLayer,
  StaffSessionLayerOptions,
} from './staff-session/layer.js';
export type {
  ProviderSession,
  RefreshOutcome,
  SendEmailCodeOutcome,
  ServerEnrolment,
  ServerSecondFactorStatus,
  ServerSignInFailure,
  ServerSignInFailureReason,
  ServerSignInProvider,
  SessionOutcome,
  StartEnrolmentServerOutcome,
} from './staff-session/port.js';
