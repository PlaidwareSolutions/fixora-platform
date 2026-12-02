import type { DeliveryChannel } from '../../domain/value-objects/vocabulary.js';

/**
 * The promotional contact policy port (FIX-ENG-007 plan D-4 step 5; OD-W9-05; manifest port
 * `PromotionalContactPolicy`, provider trust-risk, operation `EvaluatePolicy`). Frequency, quiet
 * hours and any gap after a visit or complaint are a versioned Trust & Risk policy with founder
 * values; none exists. The port is read at decision time, inside the per-recipient lock, and its
 * answer is passed to the recheck as received: a decision record (`PERMIT` or `DENY`), `null`
 * (undecided, which refuses) or anything else (unknown, which refuses). A rejection is the port
 * being unavailable: nothing is written and the job retries next run (ADR-0011 S6). Which counts and
 * windows the policy reads are defined by the requirement that decides OD-W9-05 (hand-off H-6).
 */
export interface PromotionalPolicyRequest {
  readonly userId: string;
  readonly channel: DeliveryChannel;
  readonly notificationId: string;
}

export interface PromotionalContactPolicyPort {
  evaluate(request: PromotionalPolicyRequest): Promise<unknown>;
}

/** The only implementation while OD-W9-05 is open: no policy version exists, so `null`. */
export const NO_PROMOTIONAL_CONTACT_POLICY: PromotionalContactPolicyPort = Object.freeze({
  evaluate: () => Promise.resolve(null),
});
