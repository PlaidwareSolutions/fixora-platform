import {
  bookingBlocksContextSchema,
  bookingBlocksPolicy,
  eligibilityFreshnessContextSchema,
  eligibilityFreshnessPolicy,
  matchingContextSchema,
  matchingPolicy,
  schedulingContextSchema,
  schedulingPolicy,
  unreachedHomeownerContextSchema,
  unreachedHomeownerPolicy,
} from '@fixora/domain-marketplace-fulfillment/application';
import type { DeclaredPolicyEntry } from '@fixora/domain-trust-risk';

/**
 * The Marketplace Fulfillment policy definitions this deployable hands to Trust & Risk (FIX-FUL-002;
 * ADR-0010 PE-17). Kept in a module of its own because a module imports at most one domain's
 * application entry (`ARCH_ROUTE_SINGLE_APPLICATION`); `policy-definitions.ts` spreads this list.
 */
export const FULFILLMENT_POLICY_DEFINITIONS: readonly DeclaredPolicyEntry[] = Object.freeze([
  { definition: matchingPolicy, contextSchema: matchingContextSchema },
  { definition: schedulingPolicy, contextSchema: schedulingContextSchema },
  { definition: eligibilityFreshnessPolicy, contextSchema: eligibilityFreshnessContextSchema },
  // FIX-FUL-006: the homeowner's booking blocks (OD-W4-17), a policy of its own (plan D-1)
  { definition: bookingBlocksPolicy, contextSchema: bookingBlocksContextSchema },
  // G-FUL-002-1, Q7a: when staff may close a job whose homeowner cannot be reached
  { definition: unreachedHomeownerPolicy, contextSchema: unreachedHomeownerContextSchema },
]);
