import { defineError } from '@fixora/platform-errors';

const OWNER = 'FIX-PLAT-005';

/**
 * The two stable authorisation errors (FIX-PLAT-005). No error category is specific to
 * authorisation and the category list is closed, so the denial sits in `AUTH` beside the
 * authentication codes of FIX-PLAT-004, and the outage follows `DATABASE_UNAVAILABLE` for an
 * in-process dependency (`INTERNAL`, 503, retryable). An anonymous principal reuses
 * `AUTH_REQUIRED`. A policy denial is FIX-PLAT-006's and uses its own `POLICY` codes; hiding a
 * resource as 404 is the owning handler's decision. Neither code carries per-occurrence `details`:
 * the permission, the resource and the principal never reach a client through them.
 */

/** An authenticated principal asked for a permission and the authoriser denied it (API & Contract Specification section 7, 403). */
export const AUTH_FORBIDDEN = defineError({
  code: 'AUTH_FORBIDDEN',
  category: 'AUTH',
  status: 403,
  retryable: false,
  message: 'You do not have permission to perform this action.',
  owner: OWNER,
});

/**
 * The authoriser could not give a decision: it threw something that is not an application error,
 * or returned something that is not a decision. Authorisation fails closed (Architecture
 * Constitution section 23) and the client may retry; the thrown value is never carried on this
 * error (see `authorize`).
 */
export const AUTH_AUTHORIZER_UNAVAILABLE = defineError({
  code: 'AUTH_AUTHORIZER_UNAVAILABLE',
  category: 'INTERNAL',
  status: 503,
  retryable: true,
  message: 'Authorization could not be completed.',
  owner: OWNER,
});

/** Every error definition FIX-PLAT-005 owns, for a bootstrap's catalog composition. */
export const AUTHORIZATION_ERRORS = Object.freeze([
  AUTH_FORBIDDEN,
  AUTH_AUTHORIZER_UNAVAILABLE,
] as const);
