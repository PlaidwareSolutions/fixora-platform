import { describe, expect, test } from 'vitest';

import { GATED_STEPS, STEP_POLICY_NAMES } from '../application/ports/step-gate.js';
import {
  contextSchema as approvalContext,
  onboardingApprovalPolicy,
} from './onboarding-approval.js';
import {
  contextSchema as documentsContext,
  onboardingDocumentsPolicy,
} from './onboarding-documents.js';
import {
  contextSchema as identityContext,
  onboardingIdentityPolicy,
} from './onboarding-identity.js';
import { contextSchema as sandboxContext, onboardingSandboxPolicy } from './onboarding-sandbox.js';
import {
  contextSchema as trainingContext,
  onboardingTrainingPolicy,
} from './onboarding-training.js';
import { attestationOutcome } from './staff-attestation.js';

const DECLARED = [
  { step: 'confirmIdentity', policy: onboardingIdentityPolicy, context: identityContext },
  { step: 'confirmDocuments', policy: onboardingDocumentsPolicy, context: documentsContext },
  { step: 'completeTraining', policy: onboardingTrainingPolicy, context: trainingContext },
  { step: 'passSandboxTest', policy: onboardingSandboxPolicy, context: sandboxContext },
  { step: 'approveTechnician', policy: onboardingApprovalPolicy, context: approvalContext },
] as const;

describe('the onboarding step policies (OD-W3-10)', () => {
  test('one policy per gated step, under the name the step gate asks for, owned by Supply', () => {
    expect(DECLARED.map((entry) => entry.step)).toEqual([...GATED_STEPS]);
    for (const { step, policy } of DECLARED) {
      expect(policy.name).toBe(STEP_POLICY_NAMES[step]);
      expect(policy.owner).toBe('marketplace-supply');
      expect(policy.parameters).toEqual({ staffAttestationAccepted: 'boolean' });
    }
  });

  test('the context of each policy is the identifiers the adapter sends and that step alone', () => {
    for (const { step, context } of DECLARED) {
      expect(context.additionalProperties).toBe(false);
      expect([...context.required].sort()).toEqual(['contractor_id', 'step', 'technician_id']);
      expect(context.properties.step.enum).toEqual([step]);
    }
  });

  test('a version decides: accepted allows, not accepted denies, each with its reason', () => {
    expect(attestationOutcome(true)).toEqual({
      outcome: 'allow',
      reasons: ['STAFF_ATTESTATION_ACCEPTED'],
    });
    expect(attestationOutcome(false)).toEqual({
      outcome: 'deny',
      reasons: ['STAFF_ATTESTATION_NOT_ACCEPTED'],
    });
    for (const { policy } of DECLARED) {
      expect(policy.evaluate({}, { staffAttestationAccepted: true }).outcome).toBe('allow');
      expect(policy.evaluate({}, { staffAttestationAccepted: false }).outcome).toBe('deny');
    }
  });
});
