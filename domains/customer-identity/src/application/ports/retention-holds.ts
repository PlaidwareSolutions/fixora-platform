import { AppError } from '@fixora/platform-errors';
import { POLICY_UNRESOLVED } from '@fixora/platform-policy';

/**
 * The retention-hold port (FIX-ID-004 decision D11; ADR-0011 S2, S6, P1). Retired as a check: since
 * FIX-ID-006 Part B (ADR-0017, which answered OD-RISK-002-04) an erasure starts as an intent that
 * Trust & Risk's own consumer, `trust-risk.identity-deletion-requested`, clears or vetoes after
 * reading the holds in its own schema. Nothing in this domain calls the port any more:
 * `createCustomerIdentityWorker` accepts it and ignores it, so that no caller had to change, and no
 * deployable passes one.
 *
 * Its meaning is unchanged for whoever still implements it: the answer is read when asked and never
 * cached, and a rejection of any kind means "do not delete".
 */
export interface RetentionHoldPort {
  /** Whether the subject is under an active legal or claim hold. Rejects when unknown. */
  isHeld(subject: { readonly type: 'user'; readonly id: string }): Promise<boolean>;
}

export function isRetentionHoldPort(value: unknown): value is RetentionHoldPort {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { isHeld?: unknown }).isHeld === 'function'
  );
}

/** The decision this port waited for (D11); ADR-0017 answered it. */
export const HOLD_PROTOCOL_DECISION = 'OD-RISK-002-04';

/**
 * The port's fail-closed stand-in: every answer is "unknown" (`POLICY_UNRESOLVED`). No deployable
 * wires it since FIX-ID-006 Part B; tests that still pass a hold port use it.
 */
export const UNRESOLVED_RETENTION_HOLDS: RetentionHoldPort = Object.freeze({
  isHeld: () =>
    Promise.reject(
      new AppError(POLICY_UNRESOLVED, { details: { decision: HOLD_PROTOCOL_DECISION } }),
    ),
});
