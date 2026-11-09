import type { EligibilityRequirementsPort } from '@fixora/domain-marketplace-supply/application';
import { type ComplianceRequirementsReader, isRequirementSet } from '@fixora/domain-trust-risk';

/**
 * Over Trust & Risk's requirement-set reader (FIX-RISK-013 D-5, D-6, D-10), the worker's side of the
 * requirement set `EligibilityRecalculation` evaluates with. The same mapping as `fixora-api`'s
 * (`apps/api/src/composition/supply.ts`), because one deployable may not import another's source and
 * Supply may not read `risk` tables, so both read the same Trust & Risk operation and cannot diverge:
 * only a published `REQUIREMENT_SET` becomes `EligibilityRequirements`; no active policy, a pending
 * value, an empty list, any other answer and a rejection are `null` (not eligible).
 */
export function createRequirementsPort(
  reader: Pick<ComplianceRequirementsReader, 'requirementsFor'>,
): EligibilityRequirementsPort {
  return Object.freeze({
    async requirementsFor(subject: Parameters<EligibilityRequirementsPort['requirementsFor']>[0]) {
      try {
        const answer: unknown = await reader.requirementsFor({
          technicianId: subject.technicianId,
        });
        if (!isRequirementSet(answer)) return null;
        return Object.freeze({
          policyName: answer.policyName,
          policyVersion: answer.policyVersion,
          requiredCredentialCodes: Object.freeze([...answer.requiredCredentialCodes]),
          requiredSkillIds: Object.freeze([...answer.requiredSkillIds]),
        });
      } catch {
        return null;
      }
    },
  });
}
