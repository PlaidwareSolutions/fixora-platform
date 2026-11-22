/**
 * The port to Trust & Risk for the onboarding step gates (ADR-0011 S2, S3; FIX-SUP-002 decisions D2
 * and D5). The composition adapter calls `EvaluatePolicy` with the named policy and a context of
 * identifiers and facts only. The five policies are declared in `src/policies/` (FIX-VS-003 Part 2b,
 * OD-W3-10): structure only, so until a version of a step's policy is approved and activated in an
 * environment the gate of that step is undetermined, which fails closed to a person.
 */

/** The steps that take a policy gate, and the name of the policy behind each (names, not values). */
export const GATED_STEPS = Object.freeze([
  'confirmIdentity',
  'confirmDocuments',
  'completeTraining',
  'passSandboxTest',
  'approveTechnician',
] as const);
export type GatedStep = (typeof GATED_STEPS)[number];

export const STEP_POLICY_NAMES: Readonly<Record<GatedStep, string>> = Object.freeze({
  confirmIdentity: 'supply.onboarding.identity.staff-attestation',
  confirmDocuments: 'supply.onboarding.documents.staff-attestation',
  completeTraining: 'supply.onboarding.training.staff-attestation',
  passSandboxTest: 'supply.onboarding.sandbox.staff-attestation',
  approveTechnician: 'supply.onboarding.approval.staff-attestation',
});

/**
 * The manual path that stands in for Commerce until it ships (founder round 8, W3-C5): its gate is
 * built from the recorded confirmation, so it has no policy to ask. The name and version identify
 * the rule (a recorded confirmation by a person with authority), not a threshold.
 */
export const PAYMENT_MANUAL_POLICY_NAME = 'supply.onboarding.payment-readiness.manual';
export const PAYMENT_MANUAL_POLICY_VERSION = 1;

export interface StepGateRequest {
  readonly step: GatedStep;
  readonly policyName: string;
  readonly technicianId: string;
  readonly contractorId: string;
  /** The staff user asking; the adapter passes it as the evaluation's actor. */
  readonly actorUserId: string;
  /** A fresh uuid per run of the handler (ADR-0011 S3). */
  readonly operationId: string;
}

export interface StepGateAnswer {
  readonly policyName: string;
  /** The policy version as a positive integer (the adapter parses Trust & Risk's `v<n>`). */
  readonly policyVersion: number;
  readonly outcome: 'allow' | 'deny' | 'review';
  readonly reasonCodes: readonly string[];
}

export interface StepGatePort {
  evaluate(request: StepGateRequest): Promise<StepGateAnswer>;
}
