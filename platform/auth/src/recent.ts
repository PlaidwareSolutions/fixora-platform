import { AppError } from '@fixora/platform-errors';

import { AUTH_MULTI_FACTOR_REQUIRED, AUTH_RECENT_SIGN_IN_REQUIRED } from './errors.js';
import type { AuthenticatedPrincipal } from './principal.js';

/**
 * ADR-0014 decision 2: the window within which a person must have authenticated before a
 * step-up-protected action. 15 minutes is the founder's decision (OD-HO-001-04 item 6); this is
 * the one place it is declared.
 */
export const RECENT_AUTHENTICATION_WINDOW_MS = 15 * 60 * 1000;

export interface RecentAuthenticationOptions {
  /** The current time; the pipeline passes its clock. */
  readonly now: Date;
  /** Defaults to `RECENT_AUTHENTICATION_WINDOW_MS`. */
  readonly withinMs?: number;
}

/**
 * Throws `AUTH_RECENT_SIGN_IN_REQUIRED` unless the provider reported an authentication time within
 * the window. Fail closed: a principal with no `authentication` facts, a time in the future beyond
 * the window's tolerance of zero, or an unreadable time is not recent.
 */
export function requireRecentAuthentication(
  principal: AuthenticatedPrincipal,
  options: RecentAuthenticationOptions,
): void {
  const at = principal.authentication?.authenticatedAt;
  const age = at === undefined ? Number.NaN : options.now.getTime() - Date.parse(at);
  const limit = options.withinMs ?? RECENT_AUTHENTICATION_WINDOW_MS;
  if (!(age >= 0 && age <= limit)) throw new AppError(AUTH_RECENT_SIGN_IN_REQUIRED);
}

/**
 * ADR-0014 decision 3: `'multi'` is satisfied when the session shows two distinct factor kinds.
 * A passkey counts as one factor (engineering's default, an open founder decision in the ADR).
 */
export function requireFactors(principal: AuthenticatedPrincipal, required: 'multi'): void {
  const factors = principal.authentication?.factors ?? [];
  if (required === 'multi' && new Set(factors).size < 2) {
    throw new AppError(AUTH_MULTI_FACTOR_REQUIRED);
  }
}
