import { definePolicy } from '@fixora/platform-policy';

/**
 * The staff-attestation gate of the onboarding step `completeTraining`: whether a staff member's recorded
 * confirmation satisfies the step is a parameter of a policy version, never a constant of code.
 * With no active version the evaluation fails closed. The context carries identifiers and the step.
 */
export const contextSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['technician_id', 'contractor_id', 'step'],
  properties: {
    technician_id: { type: 'string', format: 'uuid' },
    contractor_id: { type: 'string', format: 'uuid' },
    step: { type: 'string', enum: ['completeTraining'] },
  },
};

export const onboardingTrainingPolicy = definePolicy({
  name: 'supply.onboarding.training.staff-attestation',
  owner: 'marketplace-supply',
  description:
    "Whether a staff member's recorded confirmation satisfies the onboarding step completeTraining.",
  parameters: { staffAttestationAccepted: 'boolean' },
  reasons: ['STAFF_ATTESTATION_ACCEPTED', 'STAFF_ATTESTATION_NOT_ACCEPTED'],
  evaluate: (_context, values) =>
    values.staffAttestationAccepted
      ? { outcome: 'allow', reasons: ['STAFF_ATTESTATION_ACCEPTED'] }
      : { outcome: 'deny', reasons: ['STAFF_ATTESTATION_NOT_ACCEPTED'] },
});
