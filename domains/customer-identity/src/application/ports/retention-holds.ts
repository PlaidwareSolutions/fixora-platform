import { AppError } from '@fixora/platform-errors';
import { POLICY_UNRESOLVED } from '@fixora/platform-policy';

/**
 * The retention-hold port (FIX-ID-004 decision D11; ADR-0011 S2, S6, P1 and "Account deletion"):
 * what the account-deletion consumer asks before it erases a user's personal data, in Customer &
 * Identity's own vocabulary. The composition root implements it over Trust & Risk's
 * `GetRetentionHolds` facade on the decision pool, and the manifest declares it (`ports`). The
 * answer is read at decision time and never cached. A rejection, of any kind, means "do not
 * delete": the consumer rethrows and the job is retried (S6).
 *
 * OD-RISK-002-04 (hand-off H-15 of FIX-RISK-002) is open: the facade's answer is a snapshot with no
 * check-then-act guarantee, and which protocol binds a deleting consumer is an ADR-0011 amendment.
 * Until it is decided the production compositions wire `UNRESOLVED_RETENTION_HOLDS`, which always
 * rejects, so no production deletion can happen even if a deletion event existed (OD-0011-2 keeps
 * the workflow from publishing one); the real adapter is composed in tests only.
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

/** The decision that keeps the production hold port fail-closed (D11). */
export const HOLD_PROTOCOL_DECISION = 'OD-RISK-002-04';

/**
 * The production hold port until OD-RISK-002-04 is decided: every answer is "unknown", so the
 * consumer deletes nothing (`POLICY_UNRESOLVED`; the runner retries it like any failure, then records it).
 */
export const UNRESOLVED_RETENTION_HOLDS: RetentionHoldPort = Object.freeze({
  isHeld: () =>
    Promise.reject(
      new AppError(POLICY_UNRESOLVED, { details: { decision: HOLD_PROTOCOL_DECISION } }),
    ),
});
