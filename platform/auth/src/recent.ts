import { AppError } from '@fixora/platform-errors';

import {
  AUTH_MULTI_FACTOR_REQUIRED,
  AUTH_RECENT_SIGN_IN_REQUIRED,
  AUTH_SESSION_TOO_OLD,
} from './errors.js';
import type { AuthenticatedPrincipal } from './principal.js';
import type { AuthFactor } from './provider.js';

/**
 * ADR-0014 decision 2: the window within which a person must have authenticated before a
 * step-up-protected action. 15 minutes is the founder's decision (OD-HO-001-04 item 6); this is
 * the one place it is declared.
 */
export const RECENT_AUTHENTICATION_WINDOW_MS = 15 * 60 * 1000;

/**
 * ADR-0014 amendment of 2026-11-07 (FIX-SEC-004): the longest a staff session may have lasted since
 * the provider started it. 8 hours is the founder's decision (OD-HO-001-04 item 7, "staff up to 8
 * hours"); this is the one place it is declared.
 */
export const STAFF_SESSION_MAX_AGE_MS = 8 * 60 * 60 * 1000;

/**
 * ADR-0014 amendment note of 2026-11-09 (founder round 10, decision 3): the longest a technician
 * session may have lasted since the provider started it, enforced on the technician self routes.
 * 12 hours (720 minutes) is the founder's decision (OD-HO-001-04 item 7); the technician client
 * requests the same value (`TECHNICIAN_SESSION_MINUTES`). This is the one place the server's limit
 * is declared.
 */
export const TECHNICIAN_SESSION_MAX_AGE_MS = 12 * 60 * 60 * 1000;

/** The session-age rules a route may declare (`access.sessionAge`): `staff` and `technician`. */
export const SESSION_AGE_RULES = Object.freeze({
  staff: STAFF_SESSION_MAX_AGE_MS,
  technician: TECHNICIAN_SESSION_MAX_AGE_MS,
} as const);
export type SessionAgeRule = keyof typeof SESSION_AGE_RULES;

/**
 * How far in the future a provider's authentication time may be and still count as now: the clock
 * difference between the provider and this process. A larger future time, and a time that does not
 * parse, are refused.
 */
export const CLOCK_SKEW_TOLERANCE_MS = 60 * 1000;

export interface RecentAuthenticationOptions {
  /** The current time; the pipeline passes its clock. */
  readonly now: Date;
  /** Defaults to `RECENT_AUTHENTICATION_WINDOW_MS`. */
  readonly withinMs?: number;
}

/**
 * Throws `AUTH_RECENT_SIGN_IN_REQUIRED` unless the provider reported an authentication time within
 * the window. Fail closed: a principal with no `authentication` facts, a time in the future beyond
 * `CLOCK_SKEW_TOLERANCE_MS`, or an unreadable time is not recent.
 */
export function requireRecentAuthentication(
  principal: AuthenticatedPrincipal,
  options: RecentAuthenticationOptions,
): void {
  requireRecentAuthenticationAt(principal.authentication?.authenticatedAt, options);
}

/**
 * The same rule over a bare authentication time (FIX-RISK-012 D-6): a command that re-checks the
 * sign-in a route passed in uses this, so the window, the skew and the fail-closed reading have one
 * home. Throws `AUTH_RECENT_SIGN_IN_REQUIRED` unless `at` is an ISO 8601 time within the window.
 */
export function requireRecentAuthenticationAt(
  at: string | undefined,
  options: RecentAuthenticationOptions,
): void {
  const age = typeof at !== 'string' ? Number.NaN : options.now.getTime() - Date.parse(at);
  const limit = options.withinMs ?? RECENT_AUTHENTICATION_WINDOW_MS;
  if (!(age >= -CLOCK_SKEW_TOLERANCE_MS && age <= limit))
    throw new AppError(AUTH_RECENT_SIGN_IN_REQUIRED);
}

/**
 * The factor kinds that count toward `'multi'`. `other` (a vendor factor the adapter could not name)
 * never counts: an unknown factor is not evidence of a second factor (FIX-SEC-004 HIGH review M-A).
 */
export const COUNTED_FACTORS: readonly AuthFactor[] = Object.freeze([
  'email_code',
  'password',
  'passkey',
  'oauth',
  'totp',
]);

/**
 * The authenticator kinds: a factor bound to a device the person holds (an authenticator-app code,
 * or a passkey). `'multi'` needs at least one (FIX-SEC-004 HIGH review M-B, lead ruling 2026-11-07,
 * founder ratification queued; ADR-0014 decision 3 note of 2026-11-07).
 */
export const AUTHENTICATOR_FACTORS: readonly AuthFactor[] = Object.freeze(['totp', 'passkey']);

/**
 * ADR-0014 decision 3, as tightened on 2026-11-07: `'multi'` is satisfied when the session shows two
 * distinct counted factor kinds, at least one of them an authenticator kind. So an email code plus a
 * TOTP code, or a passkey plus an email code, pass; an email code plus a password, an email code
 * plus OAuth, a passkey alone and anything involving only `other` are refused. A passkey still counts
 * as one factor (engineering's default, an open founder decision in the ADR).
 */
export function requireMultiFactor(principal: AuthenticatedPrincipal): void {
  const kinds = new Set(
    (principal.authentication?.factors ?? []).filter((factor) => COUNTED_FACTORS.includes(factor)),
  );
  const authenticator = AUTHENTICATOR_FACTORS.some((factor) => kinds.has(factor));
  if (kinds.size < 2 || !authenticator) {
    throw new AppError(AUTH_MULTI_FACTOR_REQUIRED);
  }
}

export interface SessionAgeOptions {
  /** The current time; the pipeline passes its clock. */
  readonly now: Date;
  /** Defaults to `STAFF_SESSION_MAX_AGE_MS`. */
  readonly maxAgeMs?: number;
}

/**
 * ADR-0014 amendment of 2026-11-07: throws `AUTH_SESSION_TOO_OLD` unless the provider reported a
 * session start no longer ago than the limit. Fail closed: no `sessionStartedAt`, a start in the
 * future beyond `CLOCK_SKEW_TOLERANCE_MS`, or an unreadable time is too old. A session exactly at the
 * limit passes. A later factor (`authenticatedAt`) never moves the start.
 */
export function requireSessionWithin(
  principal: AuthenticatedPrincipal,
  options: SessionAgeOptions,
): void {
  const at = principal.authentication?.sessionStartedAt;
  const age = at === undefined ? Number.NaN : options.now.getTime() - Date.parse(at);
  const limit = options.maxAgeMs ?? STAFF_SESSION_MAX_AGE_MS;
  if (!(age >= -CLOCK_SKEW_TOLERANCE_MS && age <= limit)) throw new AppError(AUTH_SESSION_TOO_OLD);
}
