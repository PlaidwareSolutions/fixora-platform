import {
  payoutReleaseContextSchema,
  payoutReleasePolicy,
  platformFeeContextSchema,
  platformFeePolicy,
  refundContextSchema,
  refundPolicy,
} from '@fixora/domain-commerce/application';
import type { DeclaredPolicyEntry } from '@fixora/domain-trust-risk';

/**
 * The Commerce policy definitions this deployable hands to Trust & Risk (FIX-COM-002 D-11, D-12;
 * OD-W6-05, OD-W6-06; ADR-0010 PE-17), the same as `fixora-api` declares, so the policy jobs know
 * every version the API may author. Kept in a module of its own because a module imports at most one
 * domain's application entry (`ARCH_ROUTE_SINGLE_APPLICATION`). Declaring them opens nothing: with
 * no active version, capture and refund stay refused.
 */
export const COMMERCE_POLICY_DEFINITIONS: readonly DeclaredPolicyEntry[] = Object.freeze([
  { definition: platformFeePolicy, contextSchema: platformFeeContextSchema },
  { definition: refundPolicy, contextSchema: refundContextSchema },
  { definition: payoutReleasePolicy, contextSchema: payoutReleaseContextSchema },
]);
