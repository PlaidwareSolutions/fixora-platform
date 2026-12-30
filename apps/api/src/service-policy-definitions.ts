import {
  completionEvidenceContextSchema,
  completionEvidencePolicy,
  minimumJobPriceContextSchema,
  minimumJobPricePolicy,
  wrongMinimumJobPriceValues,
} from '@fixora/domain-service-execution/application';
import type { DeclaredPolicyEntry } from '@fixora/domain-trust-risk';

/**
 * The Service Execution policy definitions this deployable hands to Trust & Risk (FIX-SVC-002 review
 * M4; OD-W5-08; ADR-0010 PE-17): the completion evidence conditions. Kept in a module of its own
 * because a module imports at most one domain's application entry (`ARCH_ROUTE_SINGLE_APPLICATION`);
 * the bootstrap spreads this list beside `POLICY_DEFINITIONS`. Declaring it opens nothing: with no
 * active version completion stays refused.
 */
export const SERVICE_POLICY_DEFINITIONS: readonly DeclaredPolicyEntry[] = Object.freeze([
  { definition: completionEvidencePolicy, contextSchema: completionEvidenceContextSchema },
  // G-SVC-006-1 (OD-W6-05): with no active version no price is accepted
  // C-10: the price check passes the trade of the job, so a version may be for one trade
  {
    definition: minimumJobPricePolicy,
    contextSchema: minimumJobPriceContextSchema,
    tradeScopes: true,
    // FIX-MGMT-008: a minimum of zero or less is never validated, approved or activated
    wrongValues: wrongMinimumJobPriceValues,
  },
]);
