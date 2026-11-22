import { definePolicy } from '@fixora/platform-policy';

import { attestationOutcome } from './staff-attestation.js';

/**
 * The gate of the onboarding step `passSandboxTest`.
 * OD-W3-10: the sandbox test, by attestation in the pilot.
 *
 * Structure only: whether a staff member's recorded confirmation satisfies the step is a parameter
 * of a policy version (see `staff-attestation.ts`). The context carries identifiers and the step,
 * nothing else (PE-25).
 */
export const contextSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['technician_id', 'contractor_id', 'step'],
  properties: {
    technician_id: { type: 'string', format: 'uuid' },
    contractor_id: { type: 'string', format: 'uuid' },
    step: { type: 'string', enum: ['passSandboxTest'] },
  },
};

export const onboardingSandboxPolicy = definePolicy({
  name: 'supply.onboarding.sandbox',
  owner: 'marketplace-supply',
  description:
    "Whether an independent staff member's recorded confirmation satisfies the onboarding step passSandboxTest.",
  parameters: { staffAttestationAccepted: 'boolean' },
  reasons: ['STAFF_ATTESTATION_ACCEPTED', 'STAFF_ATTESTATION_NOT_ACCEPTED'],
  evaluate: (_context, values) => attestationOutcome(values.staffAttestationAccepted),
});
