import { definePolicy } from '@fixora/platform-policy';

import { attestationOutcome } from './staff-attestation.js';

/**
 * The gate of the onboarding step `confirmIdentity`.
 * The person is who they say they are.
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
    step: { type: 'string', enum: ['confirmIdentity'] },
  },
};

export const onboardingIdentityPolicy = definePolicy({
  name: 'supply.onboarding.identity',
  owner: 'marketplace-supply',
  description:
    "Whether an independent staff member's recorded confirmation satisfies the onboarding step confirmIdentity.",
  parameters: { staffAttestationAccepted: 'boolean' },
  reasons: ['STAFF_ATTESTATION_ACCEPTED', 'STAFF_ATTESTATION_NOT_ACCEPTED'],
  evaluate: (_context, values) => attestationOutcome(values.staffAttestationAccepted),
});
