/**
 * The one rule the five onboarding step policies share (founder round 9, OD-W3-10; FIX-SUP-003
 * decision D-4: "a person's attestation recorded as a governed policy"). A step is confirmed by an
 * independent staff member through its staff route, and that confirmation satisfies the step only
 * while the active version of the step's policy says a staff attestation is accepted. The switch is
 * a value of a policy version, approved and activated through Trust & Risk per environment; code
 * holds no default. With no active version the evaluation fails closed and the step goes nowhere.
 *
 * This decides nothing about a technician's licences, insurance or skills: those are the
 * requirement set of `trust-risk.technician-compliance`, checked at activation.
 */
export const ATTESTATION_REASONS = Object.freeze({
  accepted: 'STAFF_ATTESTATION_ACCEPTED',
  notAccepted: 'STAFF_ATTESTATION_NOT_ACCEPTED',
} as const);

export function attestationOutcome(accepted: boolean): {
  readonly outcome: 'allow' | 'deny';
  readonly reasons: readonly string[];
} {
  return accepted
    ? { outcome: 'allow', reasons: [ATTESTATION_REASONS.accepted] }
    : { outcome: 'deny', reasons: [ATTESTATION_REASONS.notAccepted] };
}
