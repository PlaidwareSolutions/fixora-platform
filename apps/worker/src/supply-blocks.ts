import type { EligibilityBlockPort } from '@fixora/domain-marketplace-supply/application';
import type { EligibilityBlockStateReader } from '@fixora/domain-trust-risk';

/**
 * Over Trust & Risk's eligibility block reader (FIX-RISK-010 D-9, D-14), the worker's side of the
 * block feed `EligibilityRecalculation` evaluates with. The same mapping as `fixora-api`'s
 * (`apps/api/src/composition/supply.ts`), because one deployable may not import another's source
 * and Supply may not read `risk` tables, so both read the same Trust & Risk operation and cannot
 * diverge: a technician is blocked when an `ACTIVE` block names the technician or its contractor;
 * only `CLEAR` is clear; `BLOCKED` and `UNKNOWN` stay what they are; a rejection is `UNKNOWN`.
 */
export function createEligibilityBlockPort(
  reader: Pick<EligibilityBlockStateReader, 'stateOf'>,
): EligibilityBlockPort {
  return Object.freeze({
    async blockStateOf(subject: Parameters<EligibilityBlockPort['blockStateOf']>[0]) {
      try {
        const { state } = await reader.stateOf({
          subjects: [
            { type: 'technician', id: subject.technicianId },
            { type: 'contractor', id: subject.contractorId },
          ],
        });
        return state === 'CLEAR' || state === 'BLOCKED' ? state : ('UNKNOWN' as const);
      } catch {
        return 'UNKNOWN' as const;
      }
    },
  });
}
