import type { RetentionHoldPort } from '@fixora/domain-customer-identity/application';
import type { TrustRiskFacade } from '@fixora/domain-trust-risk';

/**
 * The composition-root adapter of Customer & Identity's retention-hold port (FIX-ID-004 D11;
 * ADR-0011 S2, P1) over Trust & Risk's `GetRetentionHolds` facade, which reads in its own
 * transaction on the pool it was built with (the decision pool, so a consumer holding its
 * transaction never waits on its own pool). A rejection passes through: the consumer treats it as
 * "do not delete" (S6).
 *
 * Not composed in production yet: OD-RISK-002-04 (the check-then-act protocol a deleting consumer
 * needs; FIX-RISK-002 hand-off H-15) is open, so `startWorker` wires `UNRESOLVED_RETENTION_HOLDS`.
 * The worker's integration suite composes this adapter to prove the deletion path against a real
 * hold.
 */
export function createRetentionHoldAdapter(
  facade: Pick<TrustRiskFacade, 'getRetentionHolds'>,
): RetentionHoldPort {
  if (typeof facade !== 'object' || typeof facade.getRetentionHolds !== 'function') {
    throw new TypeError('createRetentionHoldAdapter: facade must offer getRetentionHolds');
  }
  return Object.freeze({
    async isHeld(subject: { readonly type: 'user'; readonly id: string }) {
      const answer = await facade.getRetentionHolds({ subject });
      return answer.held;
    },
  });
}
