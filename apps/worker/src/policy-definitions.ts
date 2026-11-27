import {
  safetyCheckContextSchema,
  safetyCheckPolicy,
} from '@fixora/domain-diagnosis-ai/application';
import {
  type DeclaredPolicyEntry,
  deletionVetoWindowContextSchema,
  deletionVetoWindowPolicy,
  complaintCategoriesContextSchema,
  complaintCategoriesPolicy,
  incidentReasonsContextSchema,
  incidentReasonsPolicy,
  claimOutcomesContextSchema,
  claimOutcomesPolicy,
  technicianComplianceContextSchema,
  technicianCompliancePolicy,
} from '@fixora/domain-trust-risk';

/**
 * The code policy definitions this deployable hands to Trust & Risk (ADR-0010 PE-17 and
 * Consequences; FIX-RISK-002 decision D7). The bootstrap passes the list through
 * `createDeclaredPolicies` at startup, so an invalid entry stops `fixora-worker` from starting.
 *
 * Wave 1 declared no business policy (founder decisions OD-0011-1 and OD-HOME-006-01). The list now
 * holds the Diagnosis safety check and Trust & Risk's technician compliance policy (FIX-RISK-013),
 * which declare structure only: every value is a policy version's. To add one: the declaring domain writes the definition with `definePolicy` in its
 * `src/policies/`, exports it with its `contextSchema` from its public contract, commits
 * `contracts/schemas/policy-context/<name>.schema.json` and the snapshot entry in
 * `contracts/schemas/policy-definitions.json` (both checked by `pnpm test:architecture`), and the
 * entry `{ definition, contextSchema }` is appended here and in the other deployable's list, so
 * both composition roots declare the same set.
 */
export const POLICY_DEFINITIONS: readonly DeclaredPolicyEntry[] = Object.freeze([
  { definition: safetyCheckPolicy, contextSchema: safetyCheckContextSchema },
  // FIX-RISK-013 D-2: the requirement set of Supply's eligibility, as data of a versioned policy
  // FIX-DIAG-008 (ADR-0017): the veto window of the deletion protocol, a value of a version only
  { definition: deletionVetoWindowPolicy, contextSchema: deletionVetoWindowContextSchema },
  { definition: technicianCompliancePolicy, contextSchema: technicianComplianceContextSchema },
  // FIX-RISK-007 D-2 (OD-W5-14): the incident reason list, the value of an approved version only
  { definition: incidentReasonsPolicy, contextSchema: incidentReasonsContextSchema },
  // FIX-RISK-008 D-3 (OD-W6-15): the complaint category list, the value of an approved version only
  { definition: complaintCategoriesPolicy, contextSchema: complaintCategoriesContextSchema },
  // FIX-RISK-009 D-3 (OD-W6-16): the claim outcome list, the value of an approved version only
  { definition: claimOutcomesPolicy, contextSchema: claimOutcomesContextSchema },
]);
