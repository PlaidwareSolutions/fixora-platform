import { AppError } from '@fixora/platform-errors';

import {
  AUTH_MULTI_FACTOR_REQUIRED,
  AUTH_RECENT_SIGN_IN_REQUIRED,
  AUTH_SESSION_TOO_OLD,
} from './errors.js';
import type { AuthenticatedPrincipal } from './principal.js';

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

/** The session-age rules a route may declare (`access.sessionAge`); one value today. */
export const SESSION_AGE_RULES = Object.freeze({ staff: STAFF_SESSION_MAX_AGE_MS } as const);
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
  const at = principal.authentication?.authenticatedAt;
  const age = at === undefined ? Number.NaN : options.now.getTime() - Date.parse(at);
  const limit = options.withinMs ?? RECENT_AUTHENTICATION_WINDOW_MS;
  if (!(age >= -CLOCK_SKEW_TOLERANCE_MS && age <= limit))
    throw new AppError(AUTH_RECENT_SIGN_IN_REQUIRED);
}

/**
 * ADR-0014 decision 3: `'multi'` is satisfied when the session shows two distinct factor kinds.
 * A passkey counts as one factor (engineering's default, an open founder decision in the ADR).
 */
export function requireMultiFactor(principal: AuthenticatedPrincipal): void {
  const factors = principal.authentication?.factors ?? [];
  if (new Set(factors).size < 2) {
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
