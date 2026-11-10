import { AppError } from '@fixora/platform-errors';

import { AUTH_AUTHORIZER_UNAVAILABLE } from './authorization-errors.js';
import type { AuthorizationDecision, AuthorizationRequest, Authorizer } from './authorizer.js';
import { isStaffGrant, readDecision } from './authorizer.js';
import { type AuthenticatedPrincipal, authenticatedPrincipal } from './principal.js';
import { readAuthenticationFacts } from './provider.js';
import { requireMultiFactor, requireSessionWithin } from './recent.js';

export interface StaffGrantStrengthOptions {
  /** The current time; the pipeline passes its clock, so the session age is exact in a test. */
  readonly now: () => Date;
}

/**
 * The staff strength rule over one decision (ADR-0014 note of 2026-11-09): when `decision` is an
 * allow through a staff grant, throws `AUTH_SESSION_TOO_OLD` or `AUTH_MULTI_FACTOR_REQUIRED` unless
 * the principal's session shows the staff age and factors. Any other decision passes. Pure: the
 * Customer & Identity Authorizer calls it before it counts a decision, and the wrapper below calls it
 * again as the floor under every authoriser.
 */
export function requireStaffGrantStrength(
  principal: AuthenticatedPrincipal,
  decision: AuthorizationDecision,
  now: Date,
): void {
  if (decision.kind === 'allow' && isStaffGrant(decision.allowedBy)) {
    requireSessionWithin(principal, { now });
    requireMultiFactor(principal);
  }
}

/**
 * ADR-0014 note of 2026-11-09 (FIX-SEC-004 hand-off H-S1): staff strength follows the **allowing
 * grant**, not the route. Wraps an `Authorizer` so that a decision which is `allow` **through a staff
 * grant** (`allowedBy.roleKind === 'staff'`) is returned only when the principal's session shows what
 * a staff action needs: a session no older than the staff limit, then two distinct counted factor
 * kinds including an authenticator kind (the same two helpers the `/manage` routes use). Otherwise it
 * throws the helper's `AppError` (`AUTH_SESSION_TOO_OLD`, `AUTH_MULTI_FACTOR_REQUIRED`), which
 * `authorize` passes on unchanged, so the person is told what to do and nothing runs.
 *
 * It is mechanical on purpose: there is no per-route opt-in, so a permission a staff role shares with
 * a homeowner or partner role, today's eleven and every future one, is covered the moment it is
 * allowed through the staff grant, on any route, in any handler that authorises. A decision allowed
 * through a customer or partner grant (or an own-context allow that names none) is returned
 * untouched, so no requirement lands on a homeowner or partner. A deny, and the inner authoriser's
 * own failures, pass through unchanged. The wrapper decides nothing itself and never allows what the
 * inner authoriser did not.
 */
export function enforceStaffGrantStrength(
  inner: Authorizer,
  options: StaffGrantStrengthOptions,
): Authorizer {
  return Object.freeze({
    name: inner.name,
    async decide(request: AuthorizationRequest): Promise<AuthorizationDecision> {
      // read once, before the inner authoriser runs: the facts as the provider reported them, so a
      // hostile or buggy authoriser that mutates the request's facts changes nothing here
      const facts = readAuthenticationFacts(request.principal.authentication);
      const principal = authenticatedPrincipal(request.principal.identity, facts);
      const returned: unknown = await inner.decide(request);
      // read once: what is checked and handed on is this frozen copy, never the original object, so a
      // stateful value cannot show one face to the check and another to `authorize`; a value that is
      // not a decision is the fail-closed path right here
      const decision = readDecision(returned);
      if (decision === undefined) {
        throw new AppError(AUTH_AUTHORIZER_UNAVAILABLE, {
          cause: new Error(`authorizer "${inner.name}" returned a value that is not a decision`),
        });
      }
      requireStaffGrantStrength(principal, decision, options.now());
      return decision;
    },
  });
}
