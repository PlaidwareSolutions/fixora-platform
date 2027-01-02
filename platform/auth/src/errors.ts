import { defineError } from '@fixora/platform-errors';

const OWNER = 'FIX-PLAT-004';

/**
 * The four stable authentication errors (FIX-PLAT-004), declared the way every platform capability
 * declares its codes (FIX-PLAT-003): an explicit category, status, retryability, fixed public
 * message and owner. The `AUTH_` spelling follows the capability-prefix convention of the existing
 * `DATABASE_*` codes; the category is the declared property and is never read from the code text.
 * None carries per-occurrence `details`: an authentication failure has nothing safe to tell a
 * client beyond its code, and a credential, provider payload or raw exception never enters one.
 */

/** A handler requires an authenticated principal and the request presented no credential. */
export const AUTH_REQUIRED = defineError({
  code: 'AUTH_REQUIRED',
  category: 'AUTH',
  status: 401,
  retryable: false,
  message: 'Authentication is required.',
  owner: OWNER,
});

/**
 * Authentication material was presented and cannot be accepted: it is malformed, uses a scheme
 * this requirement does not support, or the provider rejected it. One code for all three, so a
 * client learns nothing about which.
 */
export const AUTH_CREDENTIAL_INVALID = defineError({
  code: 'AUTH_CREDENTIAL_INVALID',
  category: 'AUTH',
  status: 401,
  retryable: false,
  message: 'The credential is not valid.',
  owner: OWNER,
});

/**
 * The provider recognised the credential and reports it expired. Distinct from invalid so a client
 * can re-authenticate explicitly (Client & Experience Architecture Standard section 5).
 */
export const AUTH_CREDENTIAL_EXPIRED = defineError({
  code: 'AUTH_CREDENTIAL_EXPIRED',
  category: 'AUTH',
  status: 401,
  retryable: false,
  message: 'The credential has expired.',
  owner: OWNER,
});

/**
 * The provider could not give a verdict: the adapter threw, or returned something that is not a
 * verdict. Authentication fails closed (Architecture Constitution section 23) and the client may
 * retry; the adapter's failure is never carried on this error (see `authenticate`).
 */
export const AUTH_PROVIDER_UNAVAILABLE = defineError({
  code: 'AUTH_PROVIDER_UNAVAILABLE',
  category: 'PROVIDER',
  status: 503,
  retryable: true,
  message: 'The identity provider is temporarily unavailable.',
  owner: OWNER,
});

const ADR_OWNER = 'FIX-HO-001';

/**
 * ADR-0014 decision 2: the route requires a sign-in within the recent-authentication window and the
 * session's last authentication is older, or the provider did not say. Not retryable without a fresh
 * sign-in; the client shows "sign in again to continue" and returns to the action.
 */
export const AUTH_RECENT_SIGN_IN_REQUIRED = defineError({
  code: 'AUTH_RECENT_SIGN_IN_REQUIRED',
  category: 'AUTH',
  status: 401,
  retryable: false,
  message: 'A recent sign-in is required for this action.',
  owner: ADR_OWNER,
});

/**
 * ADR-0014 decision 3: the route requires more than one distinct sign-in factor kind (staff MFA) and
 * the session shows fewer.
 */
export const AUTH_MULTI_FACTOR_REQUIRED = defineError({
  code: 'AUTH_MULTI_FACTOR_REQUIRED',
  category: 'AUTH',
  status: 401,
  retryable: false,
  message: 'A second sign-in factor is required for this action.',
  owner: ADR_OWNER,
});

/**
 * ADR-0014 amendment of 2026-11-07 (FIX-SEC-004): the route limits how long ago the session began
 * (the staff 8 hours) and this session is older, or the provider did not say when it began. Not
 * retryable without a fresh sign-in: a new factor on the same session does not cure it.
 */
export const AUTH_SESSION_TOO_OLD = defineError({
  code: 'AUTH_SESSION_TOO_OLD',
  category: 'AUTH',
  status: 401,
  retryable: false,
  message: 'The session is older than this action allows; sign in again.',
  owner: 'FIX-SEC-004',
});

/** G-PROD-006-4: a report of a failed browser sign-in that is not three words of the closed lists. */
export const AUTH_SIGN_IN_REPORT_INVALID = defineError({
  code: 'AUTH_SIGN_IN_REPORT_INVALID',
  category: 'VALIDATION',
  status: 400,
  retryable: false,
  message: 'The report is not one of the listed values.',
  owner: 'FIX-PROD-006',
});

/** Every error definition this package owns, for a bootstrap's catalog composition. */
export const AUTH_ERRORS = Object.freeze([
  AUTH_REQUIRED,
  AUTH_CREDENTIAL_INVALID,
  AUTH_CREDENTIAL_EXPIRED,
  AUTH_PROVIDER_UNAVAILABLE,
  AUTH_RECENT_SIGN_IN_REQUIRED,
  AUTH_MULTI_FACTOR_REQUIRED,
  AUTH_SESSION_TOO_OLD,
  AUTH_SIGN_IN_REPORT_INVALID,
] as const);
